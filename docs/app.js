/* Notifikátor videohry.tv – aplikácia */
const VERZIA = "0.01"; // pri každej zmene zvýšiť aj v sw.js (tým sa aplikácia na ploche sama aktualizuje)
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
  let obnovujem = false;
  const malKontrolora = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!malKontrolora || obnovujem) return; // prvá inštalácia → netreba obnovovať
    obnovujem = true;
    $("aktualizacia").hidden = false;
    location.reload();
  });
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

function nastavStav(text, tlacidlo) {
  $("notif-stav").textContent = text;
  const btn = $("notif-zapnut");
  btn.hidden = !tlacidlo;
  if (tlacidlo) btn.textContent = tlacidlo;
}

function ukazKod(sub) {
  const json = JSON.stringify(sub);
  $("kod").value = json;
  $("kod-zariadenia").hidden = false;
  if (GH) {
    $("odkaz-secret").href = `https://github.com/${GH.owner}/${GH.repo}/settings/secrets/actions/new`;
    $("odkaz-test").href = `https://github.com/${GH.owner}/${GH.repo}/actions/workflows/kontrola.yml`;
  }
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
    nastavStav("Zapnuté ✔ Ak toto zariadenie ešte nie je v GitHube, pridaj jeho kód nižšie.", null);
    ukazKod(sub);
  } else {
    nastavStav("Vypnuté.", "Zapnúť");
  }
}

$("notif-zapnut").addEventListener("click", async () => {
  try {
    const p = await Notification.requestPermission();
    if (p !== "granted") return pripravNotifikacie();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64uNaBajty(CFG.vapidPublicKey),
    });
    ukazKod(sub);
    $("kod-zariadenia").open = true;
    nastavStav("Zapnuté ✔ Teraz pridaj kód zariadenia do GitHubu (návod nižšie).", null);
  } catch (e) {
    nastavStav("Zapnutie zlyhalo: " + (e && e.message ? e.message : e), "Skúsiť znova");
  }
});

$("kopirovat").addEventListener("click", async () => {
  const t = $("kod");
  try {
    await navigator.clipboard.writeText(t.value);
  } catch {
    t.select();
    document.execCommand("copy");
  }
  $("kopirovat").textContent = "✔ Skopírované";
  setTimeout(() => ($("kopirovat").textContent = "📋 Kopírovať kód"), 2000);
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

function vykresli() {
  const q = $("hladat").value.trim().toLowerCase();
  const zoz = q ? novinky.filter((n) => (n.nazov + " " + n.kod).toLowerCase().includes(q)) : novinky;
  if (!zoz.length) {
    $("zoznam").innerHTML = `<p class="tlmene">${q ? "Nič sa nenašlo." : "Zatiaľ nič nepribudlo. Keď niečo pribudne, príde notifikácia a zobrazí sa to tu."}</p>`;
    return;
  }
  let html = "", den = "";
  for (const n of zoz) {
    const d = new Date(n.cas);
    const dText = fmtDen.format(d);
    if (dText !== den) { den = dText; html += `<div class="den">${esc(dText)}</div>`; }
    const nova = naposledyVidene && n.cas > naposledyVidene;
    html += `<div class="polozka${nova ? " nova" : ""}">${nova ? '<span class="bodka" title="Nové"></span>' : ""}` +
      `<span class="nazov">${esc(n.nazov)}</span><span class="kod">${esc(n.kod)}</span>` +
      `<span class="cas">${fmtCas.format(d)}</span></div>`;
  }
  $("zoznam").innerHTML = html;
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

$("hladat").addEventListener("input", vykresli);
$("obnovit").addEventListener("click", obnov);
document.addEventListener("visibilitychange", () => { if (!document.hidden) obnov(); });
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data === "novinky") obnov(); });
obnov();
