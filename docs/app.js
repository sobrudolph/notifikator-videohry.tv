/* Notifikátor videohry.tv – aplikácia */
const VERZIA = "0.11"; // pri každej zmene zvýšiť aj v sw.js (tým sa aplikácia na ploche sama aktualizuje)
const $ = (id) => document.getElementById(id);
const CFG = window.NOTIF_CONFIG || {};

// GitHub Pages: https://MENO.github.io/REPO/  → odvodíme repozitár pre odkazy a stav kontroly
const GH = (() => {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return null;
  const repo = location.pathname.split("/").filter(Boolean)[0];
  return repo ? { owner: m[1], repo } : null;
})();

$("verzia").textContent = "v" + VERZIA;

/* ------------------------------------------------ aktualizácie aplikácie */
let reg = null;
if ("serviceWorker" in navigator) {
  // Nová verzia: stránku NEobnovujeme sama (na iPhone z plochy to robilo čiernu obrazovku).
  // Ukáže sa lišta – ťuknutím sa načíta hneď, inak sa použije pri ďalšom otvorení.
  const malKontrolora = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!malKontrolora) return; // prvá inštalácia → netreba nič
    $("aktualizacia").hidden = false;
  });
  $("aktualizacia").addEventListener("click", () => location.reload());
  navigator.serviceWorker.register("sw.js").then((r) => {
    reg = r;
    pripravNotifikacie();
  }).catch(() => pripravNotifikacie());
} else {
  pripravNotifikacie();
}

/* ------------------------------------------------ notifikácie */
const jeIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const naPloche = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function b64uNaBajty(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

function nastavStav(text, tlacidlo, vypnut = false) {
  $("notif-stav").textContent = text;
  const btn = $("notif-zapnut");
  btn.hidden = !tlacidlo;
  if (tlacidlo) btn.textContent = tlacidlo;
  $("notif-vypnut").hidden = !vypnut;
}

// Adresa Cloudflare Workera (ukladá telefóny so zapnutými notifikáciami)
let workerUrl = null;
async function dajWorker() {
  if (workerUrl) return workerUrl;
  const r = await fetch("data/worker.json?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error("Služba notifikácií ešte nie je pripravená.");
  workerUrl = ((await r.json()).url || "").replace(/\/$/, "");
  if (!workerUrl) throw new Error("Služba notifikácií ešte nie je pripravená.");
  return workerUrl;
}

const ULOZENY = "notif-zaregistrovane";
async function zaregistruj(sub, vynutit) {
  const json = JSON.stringify(sub);
  let posledne = "";
  try { posledne = localStorage.getItem(ULOZENY) || ""; } catch {}
  if (!vynutit && posledne === sub.endpoint) return; // už je uložený, zbytočne neposielať
  const r = await fetch((await dajWorker()) + "/subscribe", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: json,
  });
  if (!r.ok) throw new Error("Uloženie zlyhalo (" + r.status + ").");
  try { localStorage.setItem(ULOZENY, sub.endpoint); } catch {}
}

async function pripravNotifikacie() {
  if (jeIOS && !naPloche) {
    $("ios-plocha").hidden = false;
    nastavStav("Na iPhone ich zapneš až z ikonky na ploche.", null);
    return;
  }
  if (!("Notification" in window) || !("PushManager" in window) || !reg) {
    nastavStav("Tento prehliadač notifikácie nepodporuje.", null);
    return;
  }
  if (Notification.permission === "denied") {
    nastavStav("Notifikácie sú zablokované v nastaveniach telefónu/prehliadača.", null);
    return;
  }
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === "granted") {
    nastavStav("Zapnuté ✔", null, true);
    zaregistruj(sub, false).catch(() => {}); // poistka, ak sa telefónu zmenila adresa
  } else {
    nastavStav("Vypnuté – zapni si upozornenia na nový tovar.", "Zapnúť");
  }
}

$("notif-zapnut").addEventListener("click", async () => {
  const btn = $("notif-zapnut");
  btn.disabled = true;
  try {
    const p = await Notification.requestPermission();
    if (p !== "granted") return pripravNotifikacie();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64uNaBajty(CFG.vapidPublicKey),
    });
    await zaregistruj(sub, true);
    nastavStav("Zapnuté ✔", null, true);
  } catch (e) {
    nastavStav("Zapnutie zlyhalo: " + (e && e.message ? e.message : e), "Skúsiť znova");
  } finally {
    btn.disabled = false;
  }
});

$("notif-vypnut").addEventListener("click", async () => {
  try {
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      fetch((await dajWorker()) + "/unsubscribe", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {});
      await sub.unsubscribe();
    }
    try { localStorage.removeItem(ULOZENY); } catch {}
  } catch {}
  pripravNotifikacie();
});

/* ------------------------------------------------ zoznam novniek */
let novinky = [];
const ULOZ_KLUC = "notif-naposledy-videne";
let naposledyVidene = (() => { try { return localStorage.getItem(ULOZ_KLUC) || ""; } catch { return ""; } })();

const fmtDen = new Intl.DateTimeFormat("sk-SK", { weekday: "long", day: "numeric", month: "numeric", year: "numeric" });
const fmtCas = new Intl.DateTimeFormat("sk-SK", { hour: "2-digit", minute: "2-digit" });

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Odkaz na produkt cez vyhľadávanie na eshope (ako v module Kontrola chýb v názvoch hier)
const ESHOP_HLADAT = "https://www.videohry.tv/vyhladavanie/?string=";
const otvoreneDni = new Set(); // dni, ktoré si používateľ ručne rozbalil / zbalil
const zbaleneDni = new Set();

function vykresli() {
  const q = $("hladat").value.trim().toLowerCase();
  const zoz = (q ? novinky.filter((n) => n.nazov.toLowerCase().includes(q)) : novinky)
    .filter((n) => !/\(v\)/i.test(n.nazov)); // „(V)“ sa nezobrazuje nikdy
  if (!zoz.length) {
    $("zoznam").innerHTML = `<p class="tlmene">${q ? "Nič sa nenašlo." : "Zatiaľ nič nepribudlo. Keď niečo pribudne, príde notifikácia a zobrazí sa to tu."}</p>`;
    return;
  }
  const dnes = fmtDen.format(new Date());
  const dni = [];
  for (const n of zoz) {
    const d = new Date(n.cas);
    const dText = fmtDen.format(d);
    if (!dni.length || dni[dni.length - 1].den !== dText) dni.push({ den: dText, polozky: [] });
    dni[dni.length - 1].polozky.push({ n, d });
  }
  let html = "";
  for (const { den, polozky } of dni) {
    const otvoreny = q ? true : otvoreneDni.has(den) ? true : zbaleneDni.has(den) ? false : den === dnes;
    html += `<details class="den-blok" data-den="${esc(den)}"${otvoreny ? " open" : ""}>` +
      `<summary class="den">${esc(den === dnes ? "Dnes – " + den : den)} <span class="pocet">${polozky.length}</span></summary>`;
    for (const { n, d } of polozky) {
      const nova = naposledyVidene && n.cas > naposledyVidene;
      const bodka = nova ? '<span class="bodka" title="Nové"></span>' : "";
      if (n.vypredane) {
        // už nie je na eshope → nedá sa kliknúť
        html += `<div class="polozka vypredane">${bodka}<span class="nazov">${esc(n.nazov)}` +
          ` <span class="vypredane-text">vypredané</span></span><span class="cas">${fmtCas.format(d)}</span></div>`;
      } else {
        html += `<a class="polozka${nova ? " nova" : ""}" href="${ESHOP_HLADAT}${encodeURIComponent(n.kod)}" target="_blank" rel="noopener">` +
          `${bodka}<span class="nazov">${esc(n.nazov)}</span><span class="cas">${fmtCas.format(d)}</span>` +
          `<span class="sipka" aria-hidden="true">›</span></a>`;
      }
    }
    html += `</details>`;
  }
  $("zoznam").innerHTML = html;
  for (const el of $("zoznam").querySelectorAll("details")) {
    el.addEventListener("toggle", () => {
      if (q) return;
      const den = el.dataset.den;
      if (el.open) { otvoreneDni.add(den); zbaleneDni.delete(den); }
      else { zbaleneDni.add(den); otvoreneDni.delete(den); }
    });
  }
}

async function nacitajNovinky() {
  try {
    const r = await fetch("data/novinky.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    const d = await r.json();
    novinky = (d.novinky || []).sort((a, b) => (a.cas < b.cas ? 1 : -1));
    vykresli();
    // zapamätať si, čo už používateľ videl (zvýraznenie ostane do ďalšieho otvorenia)
    if (novinky[0]) { try { localStorage.setItem(ULOZ_KLUC, novinky[0].cas); } catch {} }
    if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch {
    $("zoznam").innerHTML = '<p class="tlmene">Zoznam sa nepodarilo načítať. Skús 🔄.</p>';
  }
}

function predChvilou(d) {
  const min = Math.round((Date.now() - d.getTime()) / 60000);
  if (min < 1) return "práve teraz";
  if (min < 60) return `pred ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `pred ${h} h`;
  return fmtDen.format(d) + " " + fmtCas.format(d);
}

async function nacitajKontrolu() {
  if (!GH) { $("kontrola").textContent = "Lokálny náhľad"; return; }
  try {
    const r = await fetch(`https://api.github.com/repos/${GH.owner}/${GH.repo}/actions/workflows/kontrola.yml/runs?per_page=1&exclude_pull_requests=true`, { cache: "no-store" });
    const run = (await r.json()).workflow_runs?.[0];
    if (!run) { $("kontrola").textContent = "Kontrola ešte nebežala"; return; }
    const ok = run.conclusion === "success" ? "✔" : run.status !== "completed" ? "⏳" : "⚠ chyba";
    $("kontrola").textContent = `Posledná kontrola: ${predChvilou(new Date(run.updated_at))} ${ok}`;
  } catch {
    $("kontrola").textContent = "";
  }
}

function obnov() {
  nacitajNovinky();
  nacitajKontrolu();
  if (reg) reg.update().catch(() => {});
}

/* ------------------------------------------------ nahlásiť chybu */
// Captcha = Cloudflare Turnstile; e-mail posiela Worker (adresa príjemcu je len vo Workeri, nie tu).
let nastaveniaChyby = null; // { turnstile: "site key" } z Workera
let captchaId = null;
let captchaToken = "";

async function pripravNahlasenie() {
  try {
    const r = await fetch((await dajWorker()) + "/config", { cache: "no-store" });
    const d = await r.json();
    if (d.hlasenie && d.turnstile) { nastaveniaChyby = d; $("nahlasit").hidden = false; }
  } catch {}
}

function nacitajTurnstile() {
  if (window.turnstile) return Promise.resolve();
  return new Promise((ok, chyba) => {
    const sc = document.createElement("script");
    sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    sc.async = true; sc.onload = ok; sc.onerror = () => chyba(new Error("Overenie sa nenačítalo."));
    document.head.appendChild(sc);
  });
}

function vysledokChyby(text, typ) {
  const el = $("chyba-vysledok");
  el.hidden = !text; el.textContent = text || ""; el.className = "vysledok" + (typ ? " " + typ : "");
}

async function otvorChybu() {
  vysledokChyby("");
  $("okno-chyba").hidden = false;
  $("chyba-odoslat").disabled = true;
  try {
    await nacitajTurnstile();
    captchaToken = "";
    if (captchaId !== null) window.turnstile.reset(captchaId);
    else captchaId = window.turnstile.render("#chyba-captcha", {
      sitekey: nastaveniaChyby.turnstile, theme: "dark", language: "sk",
      callback: (t) => { captchaToken = t; $("chyba-odoslat").disabled = false; },
      "expired-callback": () => { captchaToken = ""; $("chyba-odoslat").disabled = true; },
      "error-callback": () => { captchaToken = ""; $("chyba-odoslat").disabled = true; },
    });
  } catch (e) {
    vysledokChyby(e.message || "Overenie sa nenačítalo.", "chyba");
  }
}

function zavriChybu() { $("okno-chyba").hidden = true; }

$("nahlasit").addEventListener("click", otvorChybu);
$("chyba-zavriet").addEventListener("click", zavriChybu);
$("chyba-zrusit").addEventListener("click", zavriChybu);
$("chyba-text").addEventListener("input", () => { $("chyba-pocet").textContent = $("chyba-text").value.length; });

$("form-chyba").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chyba-text").value.trim();
  if (text.length < 5) return vysledokChyby("Napíš prosím aspoň pár slov.", "chyba");
  if (!captchaToken) return vysledokChyby("Počkaj na overenie, že nie si robot.", "chyba");
  const btn = $("chyba-odoslat");
  btn.disabled = true; btn.textContent = "Odosielam…";
  try {
    const r = await fetch((await dajWorker()) + "/report", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text, kontakt: $("chyba-kontakt").value.trim(), token: captchaToken,
        verzia: VERZIA, zariadenie: navigator.userAgent.slice(0, 200),
        plocha: naPloche, notifikacie: ("Notification" in window) ? Notification.permission : "nie",
      }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.chyba || "Odoslanie zlyhalo.");
    vysledokChyby(`Ďakujeme, hlásenie #${d.cislo} bolo odoslané.`, "ok");
    $("chyba-text").value = ""; $("chyba-kontakt").value = ""; $("chyba-pocet").textContent = "0";
    setTimeout(zavriChybu, 2500);
  } catch (err) {
    vysledokChyby(err.message || "Odoslanie zlyhalo.", "chyba");
  } finally {
    btn.textContent = "Odoslať";
    captchaToken = "";
    if (captchaId !== null && window.turnstile) window.turnstile.reset(captchaId); // token platí len raz
  }
});
pripravNahlasenie();

$("hladat").addEventListener("input", vykresli);
$("obnovit").addEventListener("click", obnov);
document.addEventListener("visibilitychange", () => { if (!document.hidden) obnov(); });
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data === "novinky") obnov(); });
obnov();
