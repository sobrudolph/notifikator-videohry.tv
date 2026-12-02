# Notifikátor videohry.tv

Upozorní notifikáciou na telefóne, keď na sklade **videohry.tv** niečo pribudne, a v aplikácii vypíše zoznam toho, čo pribudlo.

- Aplikácia: `https://<github-meno>.github.io/notifikator-videohry-tv/` – pridať na plochu (Android aj iPhone).
- Kontrola beží na GitHube (Actions) každých ~10 minút.

## Bezpečnosť – odkaz na eshop
Živý odkaz na export **nie je nikde v repozitári**. Je uložený len ako GitHub Secret `ESHOP_URL`,
ktorý nikto okrem vlastníka nevidí, nedostane sa do forkov a v logoch GitHub automaticky zakryje (`***`).
Program ho nikdy nevypisuje (ani pri chybe). V repozitári je len:
- `docs/data/stav.json` – odtlačky (HMAC) skladových čísel, nedá sa z nich vyčítať sklad,
- `docs/data/novinky.json` – čo pribudlo (skladové číslo + názov) pre zobrazenie v aplikácii.

## Nastavenie (raz)
V repozitári: **Settings → Secrets and variables → Actions → New repository secret**

| Name | Secret |
|---|---|
| `ESHOP_URL` | živý odkaz na export (code, name) |
| `VAPID_PRIVATE_KEY` | tajný kľúč notifikácií (zo súboru `_TAJNE_NEZVEREJNOVAT/VAPID_PRIVATE_KEY.txt`) |
| `PUSH_SUB_<ZARIADENIE>` | kód zariadenia z aplikácie (každý telefón zvlášť, napr. `PUSH_SUB_IPHONE`) |

**Settings → Pages:** Source = *Deploy from a branch*, Branch = `main`, priečinok `/docs`.

## Telefón
1. Otvor odkaz na aplikáciu.
2. **iPhone:** Zdieľať → Pridať na plochu → otvoriť z plochy. **Android:** menu ⋮ → Pridať na plochu / Inštalovať.
3. Zapnúť notifikácie → Kopírovať kód → pridať ako secret `PUSH_SUB_…`.
4. Test: **Actions → Kontrola skladu → Run workflow** a zaškrtnúť „Len poslať testovaciu notifikáciu“.

## Aktualizácie
Pri zmene aplikácie sa zvýši `VERZIA` v `docs/app.js` aj `docs/sw.js`. Telefón si novú verziu stiahne
sám pri ďalšom otvorení (aj z ikonky na ploche) a aplikácia sa obnoví.

## Poznámky
- Prvé spustenie len uloží východiskový stav (bez notifikácie).
- Ak export zlyhá alebo je podozrivo malý, stav sa nemení (aby nechodili falošné notifikácie).
- GitHub plánované spúšťanie môže meškať o pár minút.
