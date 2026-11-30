// Pre-BiS checklist Worker.
// Serves the page and class data from the static assets in public/ (ASSETS binding),
// the Forever item database (built from WoWSims and cached in the ITEM_CACHE KV
// namespace), and a small sync API keyed to the visitor's Cloudflare Access identity.
// The identity is only trusted after the Access JWT is verified against the team's
// signing keys and the application's AUD tag.

const STATE_MAX_BYTES = 64 * 1024;
const CERT_TTL_MS = 60 * 60 * 1000;
let certCache = { keys: null, fetchedAt: 0, team: null };

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
};

// URL path -> KV key. Only these paths are served.
function assetKey(pathname) {
  if (pathname === "/" || pathname === "/index.html") return "index.html";
  if (pathname === "/app.js" || pathname === "/app.css" || pathname === "/favicon.svg") return pathname.slice(1);
  if (pathname === "/data/classes.json") return "data/classes.json";
  if (pathname === "/data/extras.json") return "data/extras.json";
  const m = pathname.match(/^\/data\/classes\/([a-z0-9-]{1,32})\.json$/);
  if (m) return "data/classes/" + m[1] + ".json";
  return null;
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, SECURITY_HEADERS),
  });
}

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

function teamOrigin(env) {
  let t = String(env.ACCESS_TEAM_DOMAIN || "").trim().replace(/\/+$/, "");
  if (!t) return "";
  if (!/^https:\/\//.test(t)) t = "https://" + t;
  try {
    if (!/\.cloudflareaccess\.com$/.test(new URL(t).hostname)) return "";
  } catch (e) {
    return "";
  }
  return t;
}

async function getKeys(team) {
  const now = Date.now();
  if (certCache.keys && certCache.team === team && now - certCache.fetchedAt < CERT_TTL_MS) return certCache.keys;
  const res = await fetch(team + "/cdn-cgi/access/certs");
  if (!res.ok) throw new Error("certs_fetch_failed");
  const body = await res.json();
  certCache = { keys: body.keys || [], fetchedAt: now, team: team };
  return certCache.keys;
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const bits = part.trim().split("=");
    if (bits[0] === name) return bits.slice(1).join("=");
  }
  return null;
}

// Returns { email } or { error, status }.
async function identify(request, env) {
  const team = teamOrigin(env);
  const aud = String(env.ACCESS_AUD || "").trim();
  if (!team || !aud) return { error: "sync_not_configured", status: 503 };

  const token = request.headers.get("Cf-Access-Jwt-Assertion") || readCookie(request, "CF_Authorization");
  if (!token) return { error: "not_signed_in", status: 401 };

  const parts = token.split(".");
  if (parts.length !== 3) return { error: "bad_token", status: 401 };
  let header, payload;
  try {
    header = b64urlToJson(parts[0]);
    payload = b64urlToJson(parts[1]);
  } catch (e) {
    return { error: "bad_token", status: 401 };
  }
  if (header.alg !== "RS256") return { error: "bad_token", status: 401 };

  let keys;
  try {
    keys = await getKeys(team);
  } catch (e) {
    return { error: "certs_unavailable", status: 503 };
  }
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    certCache.fetchedAt = 0; // keys may have rotated
    try {
      keys = await getKeys(team);
    } catch (e) {
      return { error: "certs_unavailable", status: 503 };
    }
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) return { error: "bad_token", status: 401 };

  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1]),
  );
  if (!ok) return { error: "bad_token", status: 401 };

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return { error: "bad_token", status: 401 };
  if (typeof payload.exp !== "number" || payload.exp < now - 30) return { error: "expired", status: 401 };
  if (typeof payload.nbf === "number" && payload.nbf > now + 30) return { error: "bad_token", status: 401 };
  if (payload.iss && payload.iss !== team) return { error: "bad_token", status: 401 };
  if (!payload.email || typeof payload.email !== "string") return { error: "no_email", status: 401 };
  return { email: payload.email.toLowerCase() };
}

// ---------- Forever item database ----------
// Built once from a pinned commit of the WoWSims Forever database (public, MIT),
// checked against a known hash, then cached in KV in a compact form.
const ITEMDB_COMMIT = "5aab57ade3a7313207393c1ec9a77de845492b80";
const ITEMDB_SHA256 = "cd6a82a49d107eeb311b3a4b77374f23869417e5b2abeea0fef45b5b3797d1ce";
const ITEMDB_SRC = "https://raw.githubusercontent.com/wowsims/forever/" + ITEMDB_COMMIT + "/assets/database/db.json";
const ITEMDB_KEY = "itemdb:" + ITEMDB_COMMIT.slice(0, 8);

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Row: [id, name, quality, type, hand, weaponType, rangedType, reqLvl, ilvl, stats, dps, speed, classes, sources, effects, setName]
function compactItemDb(db) {
  const npcs = new Map((db.npcs || []).map((n) => [n.id, n.name]));
  const zones = new Map((db.zones || []).map((z) => [z.id, z.name]));
  const factions = new Map((db.factions || []).map((f) => [f.id, f.name]));
  const items = [];
  for (const it of db.items || []) {
    const so = it.scalingOptions && it.scalingOptions["0"];
    if (!so || !it.type) continue;
    const src = [];
    for (const s of it.sources || []) {
      if (s.drop) src.push(["d", npcs.get(s.drop.npcId) || s.drop.npcName || "", zones.get(s.drop.zoneId) || ""]);
      else if (s.quest) src.push(["q", s.quest.name || "", zones.get(s.quest.zoneId) || ""]);
      else if (s.soldBy) src.push(["v", s.soldBy.npcName || npcs.get(s.soldBy.npcId) || "", zones.get(s.soldBy.zoneId) || ""]);
      else if (s.crafted) src.push(["c", s.crafted.profession || 0]);
      else if (s.rep) src.push(["r", factions.get(s.rep.repFactionId) || "", s.rep.repLevel || 0]);
      else if (s.pvp) src.push(["p"]);
    }
    items.push([
      it.id, it.name, it.quality || 0, it.type, it.handType || 0, it.weaponType || 0, it.rangedWeaponType || 0,
      it.reqLvl || 0, so.ilvl || 0, so.stats || {}, so.unroundedDps ? Math.round(so.unroundedDps * 10) / 10 : 0,
      it.weaponSpeed || 0, it.classAllowlist || 0, src.slice(0, 4), (it.itemEffects || []).length ? 1 : 0, it.setName || "",
    ]);
  }
  return JSON.stringify({ v: ITEMDB_COMMIT.slice(0, 8), items: items });
}

async function itemDb(env) {
  const cached = await env.ITEM_CACHE.get(ITEMDB_KEY, { cacheTtl: 3600 });
  if (cached) return cached;
  const res = await fetch(ITEMDB_SRC);
  if (!res.ok) throw new Error("itemdb_fetch_" + res.status);
  const text = await res.text();
  if ((await sha256Hex(text)) !== ITEMDB_SHA256) throw new Error("itemdb_hash_mismatch");
  const compact = compactItemDb(JSON.parse(text));
  await env.ITEM_CACHE.put(ITEMDB_KEY, compact);
  return compact;
}

// ---------- single-item fallback from Wowhead's Forever tooltip data ----------
// For items the WoWSims data doesn't have (Blizzard hides some). Fixed host, numeric
// IDs only; results are cached in KV. Percentages become Forever ratings.
const TOOLTIP_HOST = "https://nether.wowhead.com/tooltip/item/";
const RATING_PER_PCT = { 17: 10, 18: 14, 19: 10, 23: 5, 25: 12, 26: 15 };
const SLOT_WORDS = [
  ["Two-Hand", 13, 4], ["One-Hand", 13, 2], ["Main Hand", 13, 1], ["Off Hand", 13, 3], ["Held In Off-hand", 13, 3],
  ["Head", 1], ["Neck", 2], ["Shoulder", 3], ["Back", 4], ["Chest", 5], ["Wrist", 6], ["Hands", 7], ["Waist", 8],
  ["Legs", 9], ["Feet", 10], ["Finger", 11], ["Trinket", 12], ["Ranged", 14], ["Relic", 14], ["Thrown", 14],
];
const PRIMARY = { Strength: 0, Agility: 1, Stamina: 2, Intellect: 3, Spirit: 13 };
const SCHOOL_DMG = { Arcane: 6, Fire: 7, Frost: 8, Holy: 9, Nature: 10, Shadow: 11 };
const SCHOOL_RES = { Arcane: 32, Fire: 33, Frost: 34, Nature: 35, Shadow: 36 };
const RATING_WORDS = { "Spell Power": 5, "Critical Strike": 18, "Hit": 17, "Haste": 19, "Defense": 22, "Dodge": 25, "Parry": 26, "Expertise": 21, "Attack Power": 14 };

function tooltipLines(html) {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(tr|td|th|div|table|p)>/gi, "\n")
    .replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function parseTooltip(id, j) {
  const lines = tooltipLines(j.tooltip || "");
  const stats = {};
  const add = (k, v) => { stats[k] = Math.round(((stats[k] || 0) + v) * 10) / 10; };
  const effects = [];
  let type = 0, hand = 0, req = 0, ilvl = 0, dps = 0, speed = 0, shield = false;
  for (const line of lines) {
    let m;
    if (!type) for (const w of SLOT_WORDS) if (line.endsWith(w[0])) { type = w[1]; hand = w[2] || 0; break; }
    if (line === "Shield") shield = true;
    if ((m = /^Item Level (\d+)/.exec(line))) ilvl = Number(m[1]);
    else if ((m = /^Requires Level (\d+)/.exec(line))) req = Number(m[1]);
    else if ((m = /^(\d+) Armor$/.exec(line))) add(27, Number(m[1]));
    else if ((m = /^(\d+) Block$/.exec(line))) add(24, Number(m[1]));
    else if ((m = /^\+(\d+) (Strength|Agility|Stamina|Intellect|Spirit)$/.exec(line))) add(PRIMARY[m[2]], Number(m[1]));
    else if ((m = /^\+(\d+) (Arcane|Fire|Frost|Nature|Shadow) Resistance$/.exec(line))) add(SCHOOL_RES[m[2]], Number(m[1]));
    else if ((m = /\(([\d.]+) damage per second\)/.exec(line))) dps = Number(m[1]);
    else if ((m = /^Speed ([\d.]+)/.exec(line))) speed = Number(m[1]);
    else if (/^(Equip|Chance on hit|Use):/.test(line)) {
      const t = line.replace(/^Equip: /, "");
      if (/ against | when fighting /i.test(t)) effects.push(line.slice(0, 200));
      else if ((m = /damage and healing done by magical spells and effects by up to (\d+)/.exec(t))) { add(4, Number(m[1])); add(5, Number(m[1])); }
      else if ((m = /damage done by (Arcane|Fire|Frost|Holy|Nature|Shadow) spells and effects by up to (\d+)/.exec(t))) add(SCHOOL_DMG[m[1]], Number(m[2]));
      else if ((m = /healing done by spells and effects by up to (\d+)/.exec(t))) add(4, Number(m[1]));
      else if ((m = /chance to get a critical strike(?: with spells)? by ([\d.]+)%/.exec(t))) add(18, Number(m[1]) * RATING_PER_PCT[18]);
      else if ((m = /chance to hit(?: with spells)? by ([\d.]+)%/.exec(t))) add(17, Number(m[1]) * RATING_PER_PCT[17]);
      else if ((m = /chance to dodge an attack by ([\d.]+)%/.exec(t))) add(25, Number(m[1]) * RATING_PER_PCT[25]);
      else if ((m = /chance to parry an attack by ([\d.]+)%/.exec(t))) add(26, Number(m[1]) * RATING_PER_PCT[26]);
      else if ((m = /chance to block attacks with a shield by ([\d.]+)%/.exec(t))) add(23, Number(m[1]) * RATING_PER_PCT[23]);
      else if ((m = /block value of your shield by (\d+)/.exec(t))) add(24, Number(m[1]));
      else if ((m = /^Increased Defense \+(\d+)/.exec(t))) add(22, Number(m[1]));
      else if ((m = /^\+(\d+) Attack Power in Cat/.exec(t))) add(16, Number(m[1]));
      else if ((m = /^\+(\d+) ranged Attack Power/i.exec(t))) add(15, Number(m[1]));
      else if ((m = /^\+(\d+) Attack Power/.exec(t))) add(14, Number(m[1]));
      else if ((m = /Restores (\d+) mana per 5 sec/.exec(t))) add(31, Number(m[1]));
      else if ((m = /magical resistances of your spell targets by (\d+)/.exec(t))) add(12, Number(m[1]));
      else if ((m = /^\+(\d+) (Spell Power|Critical Strike|Hit|Haste|Defense|Dodge|Parry|Expertise|Attack Power)\.?$/.exec(t))) add(RATING_WORDS[m[2]], Number(m[1]));
      else effects.push(line.slice(0, 200));
    }
  }
  if (type === 13 && shield) hand = 3;
  if (!type) return null;
  return [id, String(j.name || "Item " + id).slice(0, 80), Number(j.quality) || 0, type, hand, shield ? 7 : 0, 0, req, ilvl, stats, dps, speed, 0,
    [["w", "Wowhead tooltip data"]], effects.length ? 1 : 0, "", effects.slice(0, 6)];
}

async function lookupItem(env, id) {
  const key = "itemx:v1:" + id;
  const cached = await env.ITEM_CACHE.get(key, { type: "json", cacheTtl: 3600 });
  if (cached) return cached;
  const res = await fetch(TOOLTIP_HOST + id + "?dataEnv=16&locale=0", { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  let j = null;
  try { j = await res.json(); } catch (e) { return null; }
  if (!j || !j.name || !j.tooltip) return null;
  const row = parseTooltip(id, j);
  if (!row) return null;
  await env.ITEM_CACHE.put(key, JSON.stringify(row), { expirationTtl: 7 * 24 * 3600 });
  return row;
}

const ID_RE = /^[a-z0-9-]{1,32}$/;
const ITEM_RE = /^[a-z0-9-]{1,80}$/;
const SLOT_RE = /^[a-z0-9]{1,16}$/;
const PICK_RE = /^[a-z0-9-]{1,32}:[a-z0-9-]{1,32}$/;
const REP_LEVELS = ["Unknown", "Hated", "Hostile", "Unfriendly", "Neutral", "Friendly", "Honored", "Revered", "Exalted"];

// Keep only the fields the app uses, with bounded sizes.
function sanitize(input) {
  if (!input || typeof input !== "object") return null;
  const out = { v: 1, updatedAt: Number(input.updatedAt) || Date.now(), currentClass: null, classes: {} };
  if (typeof input.currentClass === "string" && ID_RE.test(input.currentClass)) out.currentClass = input.currentClass;
  if (typeof input.view === "string" && ID_RE.test(input.view)) out.view = input.view;
  if (Array.isArray(input.party)) out.party = input.party.filter((p) => typeof p === "string" && PICK_RE.test(p)).slice(0, 10);
  out.reps = {};
  if (input.reps && typeof input.reps === "object") {
    for (const [f, lv] of Object.entries(input.reps).slice(0, 20)) {
      if (ID_RE.test(f) && Number.isInteger(lv) && lv >= 0 && lv < REP_LEVELS.length) out.reps[f] = lv;
    }
  }
  const classes = input.classes && typeof input.classes === "object" ? input.classes : {};
  for (const [cid, c] of Object.entries(classes).slice(0, 40)) {
    if (!ID_RE.test(cid) || !c || typeof c !== "object") continue;
    const ticks = Array.isArray(c.ticks) ? c.ticks.filter((t) => typeof t === "string" && ITEM_RE.test(t)).slice(0, 1000) : [];
    const entry = {
      ticks: Array.from(new Set(ticks)),
      spec: typeof c.spec === "string" && (c.spec === "all" || ID_RE.test(c.spec)) ? c.spec : "all",
      hideCollected: c.hideCollected === true,
    };
    if (Array.isArray(c.tiers)) entry.tiers = c.tiers.filter((t) => typeof t === "string" && t.length <= 16).slice(0, 8);
    entry.showEpics = c.showEpics === true;
    entry.onlyReachable = c.onlyReachable !== false;
    const lvl = Number(c.maxLevel);
    entry.maxLevel = Number.isInteger(lvl) && lvl >= 0 && lvl <= 60 ? lvl : 0;
    if (typeof c.calcSpec === "string" && ID_RE.test(c.calcSpec)) entry.calcSpec = c.calcSpec;
    entry.worn = {};
    if (c.worn && typeof c.worn === "object") {
      for (const [slot, id] of Object.entries(c.worn).slice(0, 24)) {
        if (SLOT_RE.test(slot) && Number.isInteger(id) && id > 0 && id < 10000000) entry.worn[slot] = id;
      }
    }
    entry.weights = {};
    if (c.weights && typeof c.weights === "object") {
      for (const [spec, w] of Object.entries(c.weights).slice(0, 8)) {
        if (!ID_RE.test(spec) || !w || typeof w !== "object") continue;
        const clean = {};
        for (const [k, v] of Object.entries(w).slice(0, 48)) {
          const n = Number(v);
          if (/^(\d{1,2}|dps)$/.test(k) && Number.isFinite(n) && Math.abs(n) <= 1000) clean[k] = Math.round(n * 1000) / 1000;
        }
        entry.weights[spec] = clean;
      }
    }
    out.classes[cid] = entry;
  }
  return out;
}

async function handleApi(request, env, url) {
  if (url.pathname === "/api/whoami" && request.method === "GET") {
    const who = await identify(request, env);
    if (who.error) return json({ error: who.error }, who.status);
    return json({ email: who.email });
  }

  if (url.pathname === "/api/item" && request.method === "GET") {
    const who = await identify(request, env);
    if (who.error) return json({ error: who.error }, who.status);
    const id = Number(url.searchParams.get("id"));
    if (!Number.isInteger(id) || id < 1 || id > 9999999) return json({ error: "bad_id" }, 400);
    const row = await lookupItem(env, id);
    return row ? json({ item: row }) : json({ error: "not_found" }, 404);
  }

  if (url.pathname === "/api/state") {
    const who = await identify(request, env);
    if (who.error) return json({ error: who.error }, who.status);
    const key = "state:v1:" + who.email;

    if (request.method === "GET") {
      const stored = await env.PREBIS_STATE.get(key, "json");
      return json({ email: who.email, state: stored || null });
    }

    if (request.method === "PUT") {
      if (!(request.headers.get("Content-Type") || "").startsWith("application/json")) return json({ error: "bad_content_type" }, 415);
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return json({ error: "bad_origin" }, 403);
      const text = await request.text();
      if (text.length > STATE_MAX_BYTES) return json({ error: "too_large" }, 413);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        return json({ error: "bad_json" }, 400);
      }
      const clean = sanitize(parsed);
      if (!clean) return json({ error: "bad_state" }, 400);
      await env.PREBIS_STATE.put(key, JSON.stringify(clean));
      return json({ ok: true, updatedAt: clean.updatedAt });
    }
    return json({ error: "method_not_allowed" }, 405);
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return json({ error: "server_error" }, 500);
      }
    }
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    if (url.pathname === "/data/itemdb.json") {
      try {
        const body = await itemDb(env);
        return new Response(request.method === "HEAD" ? null : body, {
          headers: Object.assign({ "Content-Type": CONTENT_TYPES.json, "Cache-Control": "private, max-age=604800" }, SECURITY_HEADERS),
        });
      } catch (err) {
        return json({ error: "itemdb_unavailable", detail: String(err && err.message || err).slice(0, 80) }, 503);
      }
    }
    const key = assetKey(url.pathname);
    const asset = key ? await env.ASSETS.fetch(new Request(new URL("/" + key, url.origin), { method: "GET" })) : null;
    if (!asset || !asset.ok) return new Response("Not found", { status: 404, headers: SECURITY_HEADERS });
    const ext = key.split(".").pop();
    return new Response(request.method === "HEAD" ? null : asset.body, {
      headers: Object.assign(
        { "Content-Type": CONTENT_TYPES[ext] || "text/plain; charset=utf-8", "Cache-Control": "no-cache" },
        SECURITY_HEADERS,
      ),
    });
  },
};
