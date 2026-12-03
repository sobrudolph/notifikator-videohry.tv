/* Notifikátor videohry.tv – Cloudflare Worker
 * Ukladá „adresy“ telefónov (push subscription), ktoré si zapli notifikácie.
 *   POST /subscribe     { subscription }   – verejné (z aplikácie)
 *   POST /unsubscribe   { endpoint }       – verejné (z aplikácie)
 *   GET  /subs                              – len kontrola skladu (Authorization: Bearer ADMIN_TOKEN)
 *   POST /remove        { endpoints: [] }  – len kontrola skladu (zmaže neplatné telefóny)
 *   GET  /config                            – verejné: či je zapnuté hlásenie chýb + Turnstile site key
 *   POST /report        { text, token, … } – verejné: hlásenie chyby → e-mail (Resend), číslo #N
 * Časovač (každých 10 min, wrangler.toml [triggers]) spustí na GitHube „Kontrola skladu“
 * – GitHub vlastné plánovanie pre tento repozitár nespúšťal. Token: secret GH_DISPATCH_TOKEN.
 * Odkaz na eshop sem NEPATRÍ – Worker o ňom nevie.
 */
const POVOLENE_PUSH_SERVERY = [
  /^fcm\.googleapis\.com$/,            // Android / Chrome
  /(^|\.)push\.apple\.com$/,           // iPhone / Safari
  /(^|\.)push\.services\.mozilla\.com$/, // Firefox
  /(^|\.)notify\.windows\.com$/,       // Edge
];
const MAX_METADATA = 1000; // KV metadata limit je 1024 B

function cors(env, req) {
  const origin = req.headers.get("Origin") || "";
  const povolene = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = povolene.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : povolene[0] || "null",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status, hlavicky) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...hlavicky },
  });
}

async function kluc(endpoint) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function platnaSubscription(s) {
  if (!s || typeof s.endpoint !== "string" || !s.keys) return null;
  if (typeof s.keys.p256dh !== "string" || typeof s.keys.auth !== "string") return null;
  let u;
  try { u = new URL(s.endpoint); } catch { return null; }
  if (u.protocol !== "https:" || !POVOLENE_PUSH_SERVERY.some((r) => r.test(u.hostname))) return null;
  const cista = { endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
  return JSON.stringify(cista).length <= MAX_METADATA ? cista : null;
}

function spravnyToken(req, env) {
  const t = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.ADMIN_TOKEN || t.length !== env.ADMIN_TOKEN.length) return false;
  let rozdiel = 0;
  for (let i = 0; i < t.length; i++) rozdiel |= t.charCodeAt(i) ^ env.ADMIN_TOKEN.charCodeAt(i);
  return rozdiel === 0;
}

async function telo(req) {
  const text = await req.text();
  if (text.length > 20000) throw new Error("príliš veľké");
  return JSON.parse(text);
}

async function spustiKontrolu(env) {
  if (!env.GH_DISPATCH_TOKEN) { console.log("Chýba GH_DISPATCH_TOKEN – kontrola sa nespustí."); return; }
  const r = await fetch(
    `https://api.github.com/repos/${env.GH_REPO}/actions/workflows/${env.GH_WORKFLOW}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.GH_DISPATCH_TOKEN,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "notifikator-videohry-tv-worker",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: "main" }),
    },
  );
  if (r.status !== 204) console.log("Spustenie kontroly zlyhalo: HTTP " + r.status);
}

/* ------------------------------------------------ hlásenie chýb */
const MAX_TEXT = 1000;
const MAX_KONTAKT = 100;
const LIMIT_ZA_HODINU = 5; // hlásení z jednej IP adresy

function hlasenieZapnute(env) {
  return !!(env.TURNSTILE_SITEKEY && env.TURNSTILE_SECRET && env.RESEND_API_KEY && env.REPORT_EMAIL);
}

async function overCaptchu(env, token, ip) {
  const f = new FormData();
  f.append("secret", env.TURNSTILE_SECRET);
  f.append("response", token);
  if (ip) f.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f });
  const d = await r.json().catch(() => ({}));
  return d.success === true;
}

function cisty(s, max) {
  // bez riadiacich znakov (okrem nového riadku), orezané na max dĺžku
  return String(s || "").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "").trim().slice(0, max);
}

async function hlasenie(req, env, h) {
  if (!hlasenieZapnute(env)) return json({ ok: false, chyba: "Hlásenie chýb ešte nie je zapnuté." }, 503, h);
  const d = await telo(req);
  const text = cisty(d.text, MAX_TEXT);
  const kontakt = cisty(d.kontakt, MAX_KONTAKT).replace(/\n/g, " ");
  if (text.length < 5) return json({ ok: false, chyba: "Text je príliš krátky." }, 400, h);
  if (typeof d.token !== "string" || !d.token) return json({ ok: false, chyba: "Chýba overenie." }, 400, h);

  const ip = req.headers.get("CF-Connecting-IP") || "";
  if (!(await overCaptchu(env, d.token, ip))) {
    return json({ ok: false, chyba: "Overenie, že nie si robot, zlyhalo. Skús znova." }, 403, h);
  }

  // limit počtu hlásení z jednej IP (IP sa neukladá, len jej odtlačok)
  const rlKluc = "rl:" + (await kluc("hlasenie:" + ip)).slice(0, 32);
  const pocet = parseInt((await env.SUBS.get(rlKluc)) || "0", 10);
  if (pocet >= LIMIT_ZA_HODINU) {
    return json({ ok: false, chyba: "Príliš veľa hlásení naraz. Skús to o hodinu." }, 429, h);
  }

  const cislo = parseInt((await env.SUBS.get("meta:hlasenie-cislo")) || "0", 10) + 1;
  const riadky = [
    text,
    "",
    "—",
    "Kontakt: " + (kontakt || "neuvedený"),
    "Verzia aplikácie: " + cisty(d.verzia, 20),
    "Z ikonky na ploche: " + (d.plocha === true ? "áno" : "nie"),
    "Notifikácie: " + cisty(d.notifikacie, 20),
    "Zariadenie: " + cisty(d.zariadenie, 200),
    "Čas: " + new Date().toLocaleString("sk-SK", { timeZone: "Europe/Bratislava" }),
  ];
  const mail = {
    from: env.REPORT_FROM || "Notifikátor videohry.tv <onboarding@resend.dev>",
    to: [env.REPORT_EMAIL],
    subject: "Chyba notifikácie #" + cislo,
    text: riadky.join("\n"),
  };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(kontakt)) mail.reply_to = kontakt;

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(mail),
  });
  if (!r.ok) {
    console.log("Resend zlyhal: HTTP " + r.status + " " + (await r.text()).slice(0, 300));
    return json({ ok: false, chyba: "Odoslanie zlyhalo. Skús to neskôr." }, 502, h);
  }
  await env.SUBS.put("meta:hlasenie-cislo", String(cislo));
  await env.SUBS.put(rlKluc, String(pocet + 1), { expirationTtl: 3600 });
  return json({ ok: true, cislo }, 200, h);
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(spustiKontrolu(env));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    const h = cors(env, req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });

    try {
      if (url.pathname === "/config" && req.method === "GET") {
        const zap = hlasenieZapnute(env);
        return json({ ok: true, hlasenie: zap, turnstile: zap ? env.TURNSTILE_SITEKEY : null }, 200, h);
      }

      if (url.pathname === "/report" && req.method === "POST") return await hlasenie(req, env, h);

      if (url.pathname === "/subscribe" && req.method === "POST") {
        const d = await telo(req);
        const sub = platnaSubscription(d.subscription || d);
        if (!sub) return json({ ok: false, chyba: "neplatná subscription" }, 400, h);
        await env.SUBS.put(await kluc(sub.endpoint), "", { metadata: sub });
        return json({ ok: true }, 200, h);
      }

      if (url.pathname === "/unsubscribe" && req.method === "POST") {
        const d = await telo(req);
        if (typeof d.endpoint !== "string") return json({ ok: false }, 400, h);
        await env.SUBS.delete(await kluc(d.endpoint));
        return json({ ok: true }, 200, h);
      }

      if (url.pathname === "/subs" && req.method === "GET") {
        if (!spravnyToken(req, env)) return json({ ok: false }, 401, {});
        const subs = [];
        let cursor;
        do {
          const r = await env.SUBS.list({ cursor, limit: 1000 });
          for (const k of r.keys) if (k.metadata) subs.push(k.metadata);
          cursor = r.list_complete ? null : r.cursor;
        } while (cursor);
        return json({ ok: true, subs }, 200, {});
      }

      if (url.pathname === "/remove" && req.method === "POST") {
        if (!spravnyToken(req, env)) return json({ ok: false }, 401, {});
        const d = await telo(req);
        const zoznam = Array.isArray(d.endpoints) ? d.endpoints.slice(0, 500) : [];
        for (const e of zoznam) if (typeof e === "string") await env.SUBS.delete(await kluc(e));
        return json({ ok: true, zmazane: zoznam.length }, 200, {});
      }

      if (url.pathname === "/") return json({ ok: true, sluzba: "Notifikátor videohry.tv" }, 200, h);
      return json({ ok: false }, 404, h);
    } catch {
      return json({ ok: false, chyba: "zlá požiadavka" }, 400, h);
    }
  },
};
