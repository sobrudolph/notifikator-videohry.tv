"""Notifikátor videohry.tv – kontrola, či niečo pribudlo na sklade.

Beží v GitHub Actions. Tajné hodnoty berie len z premenných prostredia
(GitHub Secrets) a NIKDY ich nevypisuje:
  ESHOP_URL           – živý odkaz na export (skladové číslo + názov)
  VAPID_PRIVATE_KEY   – tajný kľúč pre push notifikácie
  ALL_SECRETS         – JSON všetkých secrets; berú sa z neho PUSH_SUB_* (zariadenia)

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
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path

VERZIA = "0.01"
ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "docs" / "data"
STAV = DATA / "stav.json"
NOVINKY = DATA / "novinky.json"
MAX_NOVINIEK = 300          # koľko posledných pribudnutých položiek držať v aplikácii
MAX_V_NOTIFIKACII = 4       # koľko názvov vypísať priamo v notifikácii

KOD_STLPCE = ["code", "kod", "kód", "skladove cislo", "skladové číslo", "skladove_cislo",
              "sku", "product code", "productcode", "katalogove cislo", "catalognumber"]
NAZOV_STLPCE = ["name", "nazov", "názov", "nazov produktu", "názov produktu", "productname",
                "product name", "title", "product"]
SKLAD_STLPCE = ["stock", "amount", "quantity", "qty", "mnozstvo", "množstvo", "sklad",
                "na sklade", "stock amount", "stockamount", "skladom"]


def log(msg: str) -> None:
    print(msg, flush=True)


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
def stiahni(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Notifikator/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    except Exception as e:  # noqa: BLE001 – správu chyby NEvypisujeme, môže obsahovať odkaz
        raise RuntimeError(f"Stiahnutie exportu zlyhalo ({type(e).__name__}).") from None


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
def zariadenia() -> list[tuple[str, dict]]:
    try:
        vsetky = json.loads(os.environ.get("ALL_SECRETS") or "{}")
    except json.JSONDecodeError:
        vsetky = {}
    out = []
    for meno, hodnota in sorted(vsetky.items()):
        if not meno.upper().startswith("PUSH_SUB"):
            continue
        try:
            sub = json.loads(hodnota)
            if sub.get("endpoint") and sub.get("keys"):
                out.append((meno, sub))
            else:
                log(f"⚠ {meno}: nie je platný kód zariadenia.")
        except (json.JSONDecodeError, AttributeError):
            log(f"⚠ {meno}: nie je platný JSON kód zariadenia.")
    return out


def posli_push(nadpis: str, text: str, tag: str) -> None:
    from pywebpush import WebPushException, webpush

    kluc = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
    if not kluc:
        log("⚠ Chýba VAPID_PRIVATE_KEY – notifikácie sa neodošlú.")
        return
    zar = zariadenia()
    if not zar:
        log("⚠ Nie je pridané žiadne zariadenie (secret PUSH_SUB_…).")
        return
    payload = json.dumps({"title": nadpis, "body": text, "tag": tag, "url": "./"}, ensure_ascii=False)
    for meno, sub in zar:
        try:
            webpush(sub, payload, vapid_private_key=kluc,
                    vapid_claims={"sub": "https://videohry.tv"}, ttl=86400, timeout=20)
            log(f"✔ Notifikácia odoslaná: {meno}")
        except WebPushException as e:
            kod = getattr(e.response, "status_code", None)
            if kod in (404, 410):
                log(f"⚠ {meno}: zariadenie už neexistuje (notifikácie vypnuté / appka zmazaná) – secret {meno} zmaž.")
            else:
                log(f"⚠ {meno}: odoslanie zlyhalo (HTTP {kod}).")
        except Exception as e:  # noqa: BLE001
            log(f"⚠ {meno}: odoslanie zlyhalo ({type(e).__name__}).")


# ---------------------------------------------------------------- hlavný beh
def nastav_vystup(meno: str, hodnota: str) -> None:
    gh = os.environ.get("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a", encoding="utf-8") as f:
            f.write(f"{meno}={hodnota}\n")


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
    except Exception as e:  # noqa: BLE001
        log(f"✖ {e}" if isinstance(e, RuntimeError) else f"✖ Export sa nedá prečítať ({type(e).__name__}).")
        return 1
    log(f"Na sklade: {len(polozky)} položiek.")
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

    if not nove and not zmizlo:
        return 0

    zapis_json(STAV, {"verzia": 1, "aktualizovane": teraz, "polozky": sorted(aktualne)})
    nastav_vystup("zmena", "true")

    if nove:
        nove.sort(key=lambda k: polozky[k].lower())
        nov = nacitaj_json(NOVINKY, {"novinky": []})
        zoznam = [{"kod": k, "nazov": polozky[k], "cas": teraz} for k in nove] + nov.get("novinky", [])
        zapis_json(NOVINKY, {"aktualizovane": teraz, "novinky": zoznam[:MAX_NOVINIEK]})

        nadpis = f"Pribudlo na sklade: {len(nove)}" if len(nove) > 1 else "Pribudlo na sklade"
        mena = [polozky[k] for k in nove[:MAX_V_NOTIFIKACII]]
        text = "\n".join(mena)
        if len(nove) > MAX_V_NOTIFIKACII:
            text += f"\n… a ďalších {len(nove) - MAX_V_NOTIFIKACII}"
        posli_push(nadpis, text, "novinky-" + str(int(time.time())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
