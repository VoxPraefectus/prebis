// Local checks for src/worker.js: assets, sync-off behaviour, JWT verification, KV round trip, tooltip parsing.
//   npm test
import worker from "../src/worker.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Stand-in for the static-assets binding: serves files from public/.
const ASSETS = {
  fetch: async (req) => {
    const path = new URL(req.url).pathname;
    try { return new Response(readFileSync(new URL("../public" + path, import.meta.url))); }
    catch (e) { return new Response("nope", { status: 404 }); }
  },
};
const kv = new Map();
const KV = { get: async (k, t) => (kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null), put: async (k, v) => kv.set(k, v) };
const base = "https://prebis.example.net";

// 1. Assets and sync-off
let env = { ASSETS, ITEM_CACHE: KV, PREBIS_STATE: KV, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" };
let r = await worker.fetch(new Request(`${base}/`), env);
assert.equal(r.status, 200);
assert.match(r.headers.get("Content-Security-Policy"), /script-src 'self'/);
r = await worker.fetch(new Request(`${base}/data/classes.json`), env);
assert.deepEqual((await r.json()).order, ["paladin", "mage", "druid"]);
r = await worker.fetch(new Request(`${base}/data/classes/mage.json`), env);
assert.equal((await r.json()).items.length, 94);
r = await worker.fetch(new Request(`${base}/data/classes/../../secret`), env);
assert.equal(r.status, 404);
r = await worker.fetch(new Request(`${base}/state:v1:alex@example.net`), env);
assert.equal(r.status, 404);
r = await worker.fetch(new Request(`${base}/api/state`), env);
assert.equal(r.status, 503);
console.log("assets + sync-off OK");

// 2. JWT verification with a locally generated Access-like key
const team = "https://testteam.cloudflareaccess.com";
const aud = "aud-123";
const { publicKey, privateKey } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => {
  if (String(u) === `${team}/cdn-cgi/access/certs`) return new Response(JSON.stringify({ keys: [jwk] }));
  return realFetch(u);
};
const b64u = (buf) => Buffer.from(buf).toString("base64url");
async function token(claims, signer = privateKey) {
  const h = b64u(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const p = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signer, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}
const now = Math.floor(Date.now() / 1000);
const good = await token({ aud: [aud], email: "Alex@Example.net", exp: now + 600, iat: now, iss: team });
env = { ASSETS, ITEM_CACHE: KV, PREBIS_STATE: KV, ACCESS_TEAM_DOMAIN: "testteam.cloudflareaccess.com", ACCESS_AUD: aud };
const req = (method, tok, body, headers = {}) => new Request(`${base}/api/state`, {
  method, body, headers: { ...(tok ? { "Cf-Access-Jwt-Assertion": tok } : {}), ...(body ? { "Content-Type": "application/json" } : {}), ...headers } });

r = await worker.fetch(req("GET"), env); assert.equal(r.status, 401);
r = await worker.fetch(req("GET", good), env); assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { email: "alex@example.net", state: null });

const wrongAud = await token({ aud: ["other"], email: "a@b.c", exp: now + 600, iss: team });
r = await worker.fetch(req("GET", wrongAud), env); assert.equal(r.status, 401);
const expired = await token({ aud: [aud], email: "a@b.c", exp: now - 600, iss: team });
r = await worker.fetch(req("GET", expired), env); assert.equal(r.status, 401);
const other = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"]);
const forged = await token({ aud: [aud], email: "a@b.c", exp: now + 600, iss: team }, other.privateKey);
r = await worker.fetch(req("GET", forged), env); assert.equal(r.status, 401);
const tampered = good.split(".").map((part, i) => (i === 1 ? b64u(JSON.stringify({ aud: [aud], email: "evil@x.y", exp: now + 600, iss: team })) : part)).join(".");
r = await worker.fetch(req("GET", tampered), env); assert.equal(r.status, 401);
console.log("JWT checks OK (missing, wrong aud, expired, forged, tampered all refused)");

// 3. KV round trip and sanitising
const body = JSON.stringify({ v: 1, updatedAt: 123, currentClass: "mage", classes: { mage: { ticks: ["witchblade", "<script>", "witchblade"], spec: "fire", hideCollected: true }, "BAD ID": { ticks: ["x"] } }, junk: "x".repeat(10) });
r = await worker.fetch(req("PUT", good, body), env); assert.equal(r.status, 200);
r = await worker.fetch(req("PUT", good, body, { Origin: "https://evil.example" }), env); assert.equal(r.status, 403);
r = await worker.fetch(req("PUT", good, "x".repeat(70000)), env); assert.equal(r.status, 413);
r = await worker.fetch(req("GET", good), env);
const saved = (await r.json()).state;
assert.deepEqual(saved.classes, { mage: { ticks: ["witchblade"], spec: "fire", hideCollected: true, showEpics: false, onlyReachable: true, maxLevel: 0, worn: {}, weights: {} } });
assert.equal(saved.junk, undefined);
console.log("KV round trip + sanitising OK");

// 4. Wowhead tooltip fallback parser (Thorn Protecting Girdle, as nether.wowhead.com returns it)
const src = readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const block = src.slice(src.indexOf("const TOOLTIP_HOST"), src.indexOf("async function lookupItem"));
const parseTooltip = new Function(block + "; return parseTooltip;")();
const girdle = '<table><tr><td><b class="q2">Thorn Protecting Girdle</b><span class="q"><br>Item Level <!--ilvl-->36</span><br>Binds when picked up<table width="100%"><tr><td>Waist</td><th><span class="q1">Mail</span></th></tr></table><span><!--amr-->122 Armor</span><br><span><!--stat7-->+8 Stamina</span><br>Durability 35 / 35</td></tr></table><table><tr><td><span class="q2">Equip: +<!--rtg38-->12 Attack Power.</span><br><span class="q2">Equip: +<!--rtg126-->9 Attack Power against Elementals.</span></td></tr></table>';
const row = parseTooltip(279836, { name: "Thorn Protecting Girdle", quality: 2, tooltip: girdle });
assert.equal(row[3], 8);
assert.equal(row[8], 36);
assert.deepEqual(row[9], { 2: 8, 14: 12, 27: 122 });
assert.deepEqual(row[16], ["Equip: +9 Attack Power against Elementals."]);
console.log("tooltip parser OK");
