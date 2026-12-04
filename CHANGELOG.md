# Changelog – Notifikátor videohry.tv

## v0.13 – 4.12.2026
- Keď eshop dočasne odmietne stiahnutie exportu (napr. HTTP 403 v noci), kontrola počká 25 s a skúsi to znova (spolu 3 pokusy).
- Ak ani potom neuspeje, beh skončí len upozornením (nie chybou) a skúsi sa o 10 minút; chybou skončí až keď eshop odmieta dlhšie ako hodinu (čas začiatku výpadku v docs/data/vypadok.json, po obnovení sa zmaže).

## v0.12 – 3.12.2026
- Odstránené tlačidlo 🔄 pri „Čo pribudlo“ (zoznam sa obnovuje sám pri otvorení aplikácie).

## v0.11 – 3.12.2026
- Tmavý vzhľad (čierne pozadie), menšia hlavička a karta Notifikácie.
- Tlačidlo „Nahlásiť chybu“: text do 1000 znakov, nepovinný kontakt, overenie Cloudflare Turnstile; príde e-mailom s predmetom „Chyba notifikácie #N“ (číslovanie vo Workeri), max 5 hlásení za hodinu z jednej IP.
- Nové secrets: TURNSTILE_SITEKEY, TURNSTILE_SECRET, RESEND_API_KEY, REPORT_EMAIL (bez nich je tlačidlo skryté).

## v0.10 – 3.12.2026
- Oprava čiernej obrazovky na iPhone po aktualizácii: aplikácia sa už sama neobnovuje počas otvárania.
- Aplikácia sa otvára hneď z telefónu (nečaká na GitHub); nová verzia sa stiahne na pozadí a použije pri ďalšom otvorení, prípadne ťuknutím na lištu „Nová verzia…“.

## v0.09 – 3.12.2026
- Položka, ktorá už nie je v exporte eshopu, má v zozname červené „vypredané“ a nedá sa na ňu kliknúť (keď sa vráti, odkaz sa obnoví).

## v0.08 – 3.12.2026
- Položky s „(V)“ v názve sa vynechajú – žiadna notifikácia ani v zozname.
- Zoznam „Čo pribudlo“ bez skladového čísla; ťuknutím na položku sa otvorí na eshope (vyhľadávanie, ako v Kontrole chýb v názvoch hier).
- Zoznam po dňoch: najnovšie hore, rozbalený len dnešný deň, ostatné dni sa dajú rozbaliť (s počtom položiek).

## v0.07 – 3.12.2026
- Kontrolu skladu spúšťa každých 10 minút časovač v Cloudflare Workeri (plánovanie GitHubu nespúšťalo). Nový secret GH_DISPATCH_TOKEN.

## v0.06 – 3.12.2026
- Plán kontroly znova zaregistrovaný (automatické kontroly sa nespúšťali); čas posunutý na x:04, x:14 … mimo preťaženej celej hodiny.

## v0.05 – 2.12.2026
- Sťahovanie exportu sa predstaví ako prehliadač (na žiadosť; eshop vracal HTTP 403).

## v0.04 – 2.12.2026
- Chyby kontroly sa zobrazia priamo v súhrne behu (Annotations), pri HTTP chybe aj jej číslo.
- GitHub akcie na novšie verzie (koniec Node.js 20).

## v0.03 – 2.12.2026
- Oprava nasadenia Cloudflare: adresa Workera sa uloží pre aplikáciu (krok zlyhal na neuloženom wrangler.toml).

## v0.02 – 2.12.2026
- Verejná aplikácia pre každého: po ťuknutí na „Zapnúť“ sa telefón uloží sám (bez kódu zariadenia).
- Cloudflare Worker (worker/) ukladá telefóny; nasadzuje sa automaticky z GitHubu.
- Tlačidlo „Vypnúť“; neplatné telefóny sa pri odosielaní samy odstránia.
- Secrets PUSH_SUB_* zrušené.

## v0.01 – 2.12.2026
- Prvá verzia: aplikácia na plochu (Android aj iPhone), push notifikácie.
- Kontrola skladu cez GitHub Actions každých 10 minút (export XLSX/CSV/XML so skladovým číslom a názvom).
- Zoznam „Čo pribudlo“ v aplikácii, hľadanie, zvýraznenie nových od poslednej návštevy.
- Automatická aktualizácia aplikácie aj na ploche (service worker).
- Odkaz na eshop len v GitHub Secrets; v repozitári len odtlačky (HMAC) stavu skladu.
