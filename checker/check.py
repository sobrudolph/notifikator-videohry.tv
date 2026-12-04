"""Notifikátor videohry.tv – kontrola, či niečo pribudlo na sklade.

Beží v GitHub Actions. Tajné hodnoty berie len z premenných prostredia
(GitHub Secrets) a NIKDY ich nevypisuje:
  ESHOP_URL           – živý odkaz na export (skladové číslo + názov)
  VAPID_PRIVATE_KEY   – tajný kľúč pre push notifikácie

Zoznam telefónov (kto si zapol notifikácie) je v Cloudflare Workeri (worker/),
adresa v docs/data/worker.json, prístupový kľúč sa odvodí z VAPID_PRIVATE_KEY.

Do repozitára (verejne) zapisuje:
  docs/data/stav.json     – len HMAC odtlačky položiek (zoznam skladu z nich nevyčítať)
  docs/data/novinky.json  – čo pribudlo (skladové číslo + názov), pre zobrazenie v aplikácii
"""
from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

VERZIA = "0.13"
ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "data"
STAV = DATA / "stav.json"
NOVINKY = DATA / "novinky.json"
MAX_NOVINIEK = 300          # koľko posledných pribudnutých položiek držať v aplikácii
VYNECHAT = "(v)"            # položky s „(V)“ v názve: žiadna notifikácia ani zoznam
MAX_V_NOTIFIKACII = 4       # koľko názvov vypísať priamo v notifikácii
VYPADOK = DATA / "vypadok.json"   # od kedy eshop odmieta stiahnutie (len čas, bez odkazu)
POKUSY = 3                  # koľkokrát skúsiť stiahnuť export
PAUZA_S = 25                # pauza medzi pokusmi (s)
CHYBA_PO_MIN = 60           # až keď eshop odmieta dlhšie ako toto, beh skončí chybou

KOD_STLPCE = ["code", "kod", "kód", "skladove cislo", "skladové číslo", "skladove_cislo",
              "sku", "product code", "productcode", "katalogove cislo", "catalognumber"]
NAZOV_STLPCE = ["name", "nazov", "názov", "nazov produktu", "názov produktu", "productname",
                "product name", "title", "product"]
SKLAD_STLPCE = ["stock", "amount", "quantity", "qty", "mnozstvo", "množstvo", "sklad",
                "na sklade", "stock amount", "stockamount", "skladom"]


def log(msg: str) -> None:
    print(msg, flush=True)
    # chyby a varovania aj do súhrnu behu na GitHube (Annotations) – nikdy neobsahujú odkaz
    if os.environ.get("GITHUB_ACTIONS") and msg[:1] in ("✖", "⚠"):
        print(("::error::" if msg[0] == "✖" else "::warning::") + msg[1:].strip(), flush=True)


def norm(s: str) -> str:
    return (s or "").strip().strip("﻿").strip('"').lower().replace("_", " ")


def najdi(stlpce: list[str], kandidati: list[str]) -> int | None:
    n = [norm(c) for c in stlpce]
    for k in kandidati:
        k = norm(k)
        if k in n:
            return n.index(k)
    return None


def cislo(s) -> float | None:
    try:
        return float(str(s).strip().replace(",", ".").replace(" ", ""))
    except (ValueError, TypeError):
        return None


# ---------------------------------------------------------------- stiahnutie
class DocasnaChyba(RuntimeError):
    """Eshop dočasne odmietol stiahnutie (403/429/5xx, výpadok spojenia) – o 10 min to zvyčajne prejde."""


def stiahni_raz(url: str) -> bytes:
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                      "Chrome/131.0 Safari/537.36",
        "Accept": "*/*",
        "Accept-Language": "sk-SK,sk;q=0.9,cs;q=0.8",
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    except urllib.error.HTTPError as e:  # len číslo chyby, nie odkaz
        trieda = DocasnaChyba if e.code in (403, 408, 425, 429) or e.code >= 500 else RuntimeError
        raise trieda(f"Stiahnutie exportu zlyhalo (HTTP {e.code}).") from None
    except Exception as e:  # noqa: BLE001 – správu chyby NEvypisujeme, môže obsahovať odkaz
        raise DocasnaChyba(f"Stiahnutie exportu zlyhalo ({type(e).__name__}).") from None


def stiahni(url: str) -> bytes:
    """Pri dočasnej chybe skúsi znova (spolu POKUSY-krát, s pauzou PAUZA_S)."""
    for pokus in range(1, POKUSY + 1):
        try:
            return stiahni_raz(url)
        except DocasnaChyba as e:
            if pokus == POKUSY:
                raise
            print(f"{e} Pokus {pokus}/{POKUSY}, skúšam znova o {PAUZA_S} s.", flush=True)
            time.sleep(PAUZA_S)
    raise DocasnaChyba("Stiahnutie exportu zlyhalo.")


def dekoduj(raw: bytes) -> str:
    for enc in ["utf-8-sig", "cp1250", "latin-1"]:
        try:
            return raw.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return raw.decode("utf-8", errors="replace")


# ---------------------------------------------------------------- spracovanie
def parsuj(raw: bytes) -> dict[str, str]:
    """Vráti {skladové číslo: názov} pre položky, ktoré SÚ na sklade."""
    if raw[:2] == b"PK":  # XLSX (ZIP) – formát exportu tovaru zo Shoptetu
        return parsuj_riadky(xlsx_riadky(raw))
    t = dekoduj(raw).lstrip("﻿").lstrip()
    if t.startswith("<"):
        return parsuj_xml(t)
    return parsuj_csv(t)


def parsuj_csv(text: str) -> dict[str, str]:
    prvy = text.splitlines()[0] if text else ""
    oddelovac = max([";", ",", "\t", "|"], key=prvy.count)
    return parsuj_riadky(list(csv.reader(io.StringIO(text), delimiter=oddelovac)))


def xlsx_riadky(raw: bytes) -> list[list[str]]:
    import openpyxl

    wb = openpyxl.load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
    ws = wb.worksheets[0]
    return [["" if v is None else str(v) for v in r] for r in ws.iter_rows(values_only=True)]


def parsuj_riadky(rows: list[list[str]]) -> dict[str, str]:
    if not rows:
        return {}
    hlavicka = rows[0]
    ik, ina, isk = najdi(hlavicka, KOD_STLPCE), najdi(hlavicka, NAZOV_STLPCE), najdi(hlavicka, SKLAD_STLPCE)
    data_rows = rows[1:]
    if ik is None or ina is None:
        # bez rozpoznanej hlavičky: 1. stĺpec = skladové číslo, 2. = názov
        log("Hlavička nerozpoznaná – beriem 1. stĺpec ako skladové číslo a 2. ako názov.")
        ik, ina, isk, data_rows = 0, 1, None, rows
    vysledok: dict[str, str] = {}
    for r in data_rows:
        if len(r) <= max(ik, ina):
            continue
        kod, nazov = r[ik].strip(), r[ina].strip()
        if not kod:
            continue
        if isk is not None and isk < len(r):
            n = cislo(r[isk])
            if n is not None and n <= 0:
                continue
        vysledok[kod] = nazov or kod
    return vysledok


def parsuj_xml(text: str) -> dict[str, str]:
    root = ET.fromstring(text)
    kody = {norm(k) for k in KOD_STLPCE}
    nazvy = {norm(k) for k in NAZOV_STLPCE}
    sklady = {norm(k) for k in SKLAD_STLPCE}
    vysledok: dict[str, str] = {}
    for el in root.iter():
        deti = {norm(c.tag.split("}")[-1]): c for c in el}
        k = next((deti[x] for x in deti if x in kody), None)
        n = next((deti[x] for x in deti if x in nazvy), None)
        if k is None or n is None or not (k.text or "").strip():
            continue
        s = next((deti[x] for x in deti if x in sklady), None)
        if s is not None:
            # Shoptet: <STOCK><AMOUNT>3</AMOUNT></STOCK> alebo priamo <AMOUNT>3</AMOUNT>
            hodnota = s.text if (s.text or "").strip() else next((c.text for c in s if c.text), None)
            v = cislo(hodnota)
            if v is not None and v <= 0:
                continue
        vysledok[k.text.strip()] = (n.text or "").strip() or k.text.strip()
    return vysledok


# ---------------------------------------------------------------- stav
def odtlacok(kluc: bytes, kod: str) -> str:
    return hmac.new(kluc, kod.encode("utf-8"), hashlib.sha256).hexdigest()[:24]


def nacitaj_json(p: Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def zapis_json(p: Path, data) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


# ---------------------------------------------------------------- push
def worker_url() -> str:
    url = (os.environ.get("WORKER_URL") or "").strip()
    if not url:
        url = (nacitaj_json(DATA / "worker.json", {}) or {}).get("url", "")
    return url.rstrip("/")


def worker_token() -> str:
    """Prístupový kľúč k Workerovi – odvodený z VAPID_PRIVATE_KEY (rovnako ako pri nasadení)."""
    kluc = os.environ.get("VAPID_PRIVATE_KEY", "").strip().encode()
    return hmac.new(kluc, b"worker-admin", hashlib.sha256).hexdigest()


def worker(cesta: str, data: dict | None = None) -> dict:
    req = urllib.request.Request(
        worker_url() + cesta,
        data=json.dumps(data).encode() if data is not None else None,
        headers={"Authorization": "Bearer " + worker_token(), "Content-Type": "application/json",
                 "User-Agent": "Notifikator/1.0"},
        method="POST" if data is not None else "GET",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def zariadenia() -> list[dict]:
    if not worker_url():
        log("⚠ Worker ešte nie je nasadený (chýba docs/data/worker.json).")
        return []
    try:
        return worker("/subs").get("subs", [])
    except Exception as e:  # noqa: BLE001
        log(f"⚠ Zoznam telefónov sa nepodarilo načítať ({type(e).__name__}).")
        return []


def posli_push(nadpis: str, text: str, tag: str) -> None:
    from concurrent.futures import ThreadPoolExecutor

    from pywebpush import WebPushException, webpush

    kluc = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
    if not kluc:
        log("⚠ Chýba VAPID_PRIVATE_KEY – notifikácie sa neodošlú.")
        return
    zar = zariadenia()
    if not zar:
        log("Žiadny telefón zatiaľ nemá zapnuté notifikácie.")
        return
    payload = json.dumps({"title": nadpis, "body": text, "tag": tag, "url": "./"}, ensure_ascii=False)

    def jeden(sub: dict) -> str:
        try:
            webpush(sub, payload, vapid_private_key=kluc,
                    vapid_claims={"sub": "https://videohry.tv"}, ttl=86400, timeout=20)
            return "ok"
        except WebPushException as e:
            return "zmazat" if getattr(e.response, "status_code", None) in (404, 410) else "chyba"
        except Exception:  # noqa: BLE001
            return "chyba"

    with ThreadPoolExecutor(max_workers=10) as ex:
        vysledky = list(ex.map(jeden, zar))
    ok = vysledky.count("ok")
    neplatne = [z["endpoint"] for z, v in zip(zar, vysledky) if v == "zmazat"]
    log(f"✔ Notifikácia odoslaná na {ok} z {len(zar)} telefónov"
        + (f", {len(neplatne)} neplatných (vypnuté/zmazané) odstraňujem" if neplatne else "")
        + (f", {vysledky.count('chyba')} zlyhalo" if "chyba" in vysledky else "") + ".")
    if neplatne:
        try:
            worker("/remove", {"endpoints": neplatne})
        except Exception as e:  # noqa: BLE001
            log(f"⚠ Odstránenie neplatných zlyhalo ({type(e).__name__}).")


# ---------------------------------------------------------------- hlavný beh
def nastav_vystup(meno: str, hodnota: str) -> None:
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"{meno}={hodnota}\n")


def docasny_vypadok(sprava: str) -> int:
    """Eshop dočasne odmieta: len upozornenie; chybou skončí až keď to trvá dlhšie ako CHYBA_PO_MIN."""
    teraz = datetime.now(timezone.utc)
    od = None
    try:
        od = datetime.fromisoformat(nacitaj_json(VYPADOK, {}).get("od", ""))
    except (ValueError, TypeError, AttributeError):
        od = None
    if od is None:
        od = teraz
        zapis_json(VYPADOK, {"od": teraz.isoformat(timespec="seconds")})
        nastav_vystup("zmena", "true")
    minut = int((teraz - od).total_seconds() // 60)
    if minut >= CHYBA_PO_MIN:
        log(f"✖ {sprava} Eshop odmieta už {minut} min (aj po {POKUSY} pokusoch).")
        return 1
    log(f"⚠ {sprava} Aj po {POKUSY} pokusoch – skúsim pri ďalšej kontrole (výpadok trvá {minut} min).")
    return 0


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except AttributeError:
        pass
    log(f"Notifikátor videohry.tv – kontrola v{VERZIA}")

    if os.environ.get("TEST_NOTIFIKACIA") == "true":
        posli_push("Notifikátor videohry.tv", "Testovacia notifikácia – všetko funguje ✔", "test")
        return 0

    url = os.environ.get("ESHOP_URL", "").strip()
    if not url:
        log("✖ Chýba secret ESHOP_URL.")
        return 1
    kluc = (os.environ.get("VAPID_PRIVATE_KEY") or "").strip().encode()
    if not kluc:
        log("✖ Chýba secret VAPID_PRIVATE_KEY.")
        return 1

    try:
        polozky = parsuj(stiahni(url))
    except DocasnaChyba as e:
        return docasny_vypadok(str(e))
    except Exception as e:  # noqa: BLE001
        log(f"✖ {e}" if isinstance(e, RuntimeError) else f"✖ Export sa nedá prečítať ({type(e).__name__}).")
        return 1
    if VYPADOK.exists():  # eshop znova odpovedá – záznam o výpadku preč
        VYPADOK.unlink()
        nastav_vystup("zmena", "true")
        log("Eshop znova odpovedá – výpadok skončil.")
    vynechane = [k for k, n in polozky.items() if VYNECHAT in n.lower()]
    for k in vynechane:
        del polozky[k]
    log(f"Na sklade: {len(polozky)} položiek (vynechané s „(V)“: {len(vynechane)}).")
    if not polozky:
        log("✖ Export je prázdny – stav nemením (inak by ďalšie spustenie hlásilo všetko ako nové).")
        return 1

    stav = nacitaj_json(STAV, None)
    teraz = datetime.now(timezone.utc).isoformat(timespec="seconds")
    aktualne = {odtlacok(kluc, k): k for k in polozky}

    if not stav or not stav.get("polozky"):
        zapis_json(STAV, {"verzia": 1, "aktualizovane": teraz, "polozky": sorted(aktualne)})
        if not NOVINKY.exists():
            zapis_json(NOVINKY, {"aktualizovane": teraz, "novinky": []})
        log("Prvé spustenie – uložený východiskový stav, notifikácie až od ďalšej zmeny.")
        nastav_vystup("zmena", "true")
        return 0

    predtym = set(stav["polozky"])
    if len(aktualne) < 0.5 * len(predtym):
        log(f"⚠ Export má podozrivo málo položiek ({len(aktualne)} oproti {len(predtym)}) – stav nemením.")
        return 0

    nove = [aktualne[h] for h in aktualne if h not in predtym]
    zmizlo = len(predtym - set(aktualne))
    log(f"Pribudlo: {len(nove)}, ubudlo: {zmizlo}.")

    nov = nacitaj_json(NOVINKY, {"novinky": []})
    zoznam = [n for n in nov.get("novinky", []) if VYNECHAT not in str(n.get("nazov", "")).lower()]
    if nove:
        nove.sort(key=lambda k: polozky[k].lower())
        nove_kody = set(nove)  # vrátený tovar: staršia položka zo zoznamu preč, ostane len najnovšia
        zoznam = [{"kod": k, "nazov": polozky[k], "cas": teraz} for k in nove] + \
                 [n for n in zoznam if n.get("kod") not in nove_kody]
    # Vypredané = už nie je v exporte (v aplikácii červené „vypredané“, nedá sa kliknúť)
    zmena_zoznamu = bool(nove) or len(zoznam) != len(nov.get("novinky", []))
    for n in zoznam:
        vypredane = n.get("kod") not in polozky
        if bool(n.get("vypredane")) != vypredane:
            zmena_zoznamu = True
        if vypredane:
            n["vypredane"] = True
        else:
            n.pop("vypredane", None)

    if nove or zmizlo:
        zapis_json(STAV, {"verzia": 1, "aktualizovane": teraz, "polozky": sorted(aktualne)})
        nastav_vystup("zmena", "true")
    if zmena_zoznamu:
        zapis_json(NOVINKY, {"aktualizovane": teraz, "novinky": zoznam[:MAX_NOVINIEK]})
        nastav_vystup("zmena", "true")

    if nove:
        nadpis = f"Pribudlo na sklade: {len(nove)}" if len(nove) > 1 else "Pribudlo na sklade"
        mena = [polozky[k] for k in nove[:MAX_V_NOTIFIKACII]]
        text = "\n".join(mena)
        if len(nove) > MAX_V_NOTIFIKACII:
            text += f"\n… a ďalších {len(nove) - MAX_V_NOTIFIKACII}"
        posli_push(nadpis, text, "novinky-" + str(int(time.time())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
