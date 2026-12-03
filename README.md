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

## Ako to funguje
- `docs/` – aplikácia (GitHub Pages), ktorú si hocikto pridá na plochu a zapne notifikácie.
- `worker/` – Cloudflare Worker, ktorý ukladá telefóny so zapnutými notifikáciami (nasadzuje sa sám, workflow *Nasadenie Cloudflare*).
- `checker/` – kontrola skladu (workflow *Kontrola skladu*, každých ~10 min); keď niečo pribudne, pošle notifikáciu všetkým telefónom.

## Nastavenie (raz)
V repozitári: **Settings → Secrets and variables → Actions → New repository secret**

| Name | Secret |
|---|---|
| `ESHOP_URL` | živý odkaz na export (code, name) |
| `VAPID_PRIVATE_KEY` | tajný kľúč notifikácií (zo súboru `_TAJNE_NEZVEREJNOVAT/VAPID_PRIVATE_KEY.txt`) |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token so šablónou *Edit Cloudflare Workers* |
| `CLOUDFLARE_ACCOUNT_ID` | Account ID z Cloudflare |
| `GH_DISPATCH_TOKEN` | GitHub token (len tento repozitár, Actions: Read and write) – časovač v Cloudflare ním každých 10 min spúšťa kontrolu skladu |
| `TURNSTILE_SITEKEY` | Cloudflare Turnstile – Site Key (captcha pri Nahlásiť chybu) |
| `TURNSTILE_SECRET` | Cloudflare Turnstile – Secret Key |
| `RESEND_API_KEY` | Resend API kľúč (odosielanie hlásení e-mailom) |
| `REPORT_EMAIL` | kam prídu hlásenia chýb (e-mail účtu v Resend) |

**Settings → Pages:** Source = *Deploy from a branch*, Branch = `main`, priečinok `/docs`.

Potom **Actions → Nasadenie Cloudflare → Run workflow** (prvé nasadenie Workera).

## Telefón (pre kohokoľvek)
1. Otvoriť aplikáciu.
2. **iPhone:** Zdieľať → Pridať na plochu → otvoriť z plochy. **Android:** menu ⋮ → Inštalovať / Pridať na plochu.
3. Ťuknúť **Zapnúť** – hotovo.

Test: **Actions → Kontrola skladu → Run workflow** a zaškrtnúť „Len poslať testovaciu notifikáciu“ (príde všetkým).

## Aktualizácie
Pri zmene aplikácie sa zvýši `VERZIA` v `docs/app.js` aj `docs/sw.js`. Telefón si novú verziu stiahne
sám pri ďalšom otvorení (aj z ikonky na ploche) a aplikácia sa obnoví.

## Poznámky
- Prvé spustenie len uloží východiskový stav (bez notifikácie).
- Ak export zlyhá alebo je podozrivo malý, stav sa nemení (aby nechodili falošné notifikácie).
- GitHub plánované spúšťanie môže meškať o pár minút.
