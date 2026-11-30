"use strict";

(() => {
  const STORAGE_KEY = "prebis:v1";
  const TIERS = ["Best", "Realistic", "Alt", "Hand-in"];
  const SLOT_ORDER = [
    "Head", "Neck", "Shoulders", "Back", "Chest", "Wrists", "Hands", "Waist", "Legs", "Feet",
    "Ring", "Trinket", "Two-hand", "Staff", "Main hand", "Off hand", "Shield", "Wand", "Relic",
  ];
  const VIEWS = [["list", "Checklist"], ["dungeons", "Dungeons"], ["gear", "Gear"], ["t05", "T0.5"], ["reps", "Reps"], ["notes", "Notes"]];
  const PUSH_DELAY_MS = 700;
  const NEXT_UP_OFF_AT = 55;
  const CLASS_NUM = { warrior: 1, paladin: 2, hunter: 3, rogue: 4, priest: 5, shaman: 7, mage: 8, warlock: 9, druid: 11 };
  const REP_LEVELS = ["Not set", "Hated", "Hostile", "Unfriendly", "Neutral", "Friendly", "Honored", "Revered", "Exalted"];
  const STAT_NAMES = {
    0: "Strength", 1: "Agility", 2: "Stamina", 3: "Intellect", 4: "Healing", 5: "Spell damage", 6: "Arcane damage",
    7: "Fire damage", 8: "Frost damage", 9: "Holy damage", 10: "Nature damage", 11: "Shadow damage", 12: "Spell penetration",
    13: "Spirit", 14: "Attack power", 15: "Ranged attack power", 16: "Feral attack power", 17: "Hit rating", 18: "Crit rating",
    19: "Haste rating", 20: "Armour pen", 21: "Expertise", 22: "Defense", 23: "Block rating", 24: "Block value",
    25: "Dodge rating", 26: "Parry rating", 27: "Armour", 28: "Bonus armour", 29: "Health", 30: "Mana", 31: "Mp5",
    32: "Arcane resistance", 33: "Fire resistance", 34: "Frost resistance", 35: "Nature resistance", 36: "Shadow resistance",
    dps: "Weapon DPS",
  };
  // Worn-gear slots and which list slots feed them.
  const GEAR_SLOTS = [
    ["head", "Head"], ["neck", "Neck"], ["shoulders", "Shoulders"], ["back", "Back"], ["chest", "Chest"], ["wrists", "Wrists"],
    ["hands", "Hands"], ["waist", "Waist"], ["legs", "Legs"], ["feet", "Feet"], ["ring1", "Ring 1"], ["ring2", "Ring 2"],
    ["trinket1", "Trinket 1"], ["trinket2", "Trinket 2"], ["mainhand", "Main hand"], ["offhand", "Off hand"], ["ranged", "Ranged / relic"],
  ];
  const TYPE_SLOT = { 1: "head", 2: "neck", 3: "shoulders", 4: "back", 5: "chest", 6: "wrists", 7: "hands", 8: "waist", 9: "legs", 10: "feet", 11: "ring", 12: "trinket", 14: "ranged" };
  // Dungeons in rough level order; the regex finds them in a source line.
  const DUNGEONS = [
    ["Razorfen Downs", /Razorfen Downs/, "37–46"],
    ["Zul'Farrak", /Zul'Farrak/, "44–54"],
    ["Maraudon", /Maraudon/, "46–55"],
    ["The Drowned City", /Drowned City/, "~40"],
    ["Sunken Temple", /Sunken Temple|Atal'Hakkar/, "50–56"],
    ["Blackrock Depths", /Blackrock Depths|\bBRD\b/, "52–60"],
    ["Lower Blackrock Spire", /LBRS|Lower Blackrock/, "55–60"],
    ["Blackmaw Hold", /Blackmaw Hold/, "55+"],
    ["Alcaz Prison", /Alcaz Prison/, "58+"],
    ["Dire Maul East", /Dire Maul East/, "55–60"],
    ["Dire Maul West", /Dire Maul West/, "57–60"],
    ["Dire Maul North", /Dire Maul North/, "57–60"],
    ["Dire Maul", /Dire Maul/, "55–60"],
    ["The Shaper's Terrace", /Shaper's Terrace/, "58+"],
    ["Upper Blackrock Spire", /UBRS|Upper Blackrock/, "58–60"],
    ["Blackrock Spire", /Blackrock Spire/, "55–60"],
    ["Scholomance", /Scholomance/, "58–60"],
    ["Stratholme", /Stratholme/, "58–60"],
  ];
  // T0 hand-in slot names per T0.5 stage.
  const STAGE_SLOT_KEYS = { Wrists: "wrists", Hands: "hands", Waist: "waist", Shoulders: "shoulders", Legs: "legs", Feet: "feet", Head: "head", Chest: "chest" };

  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "style") for (const [sk, sv] of Object.entries(v)) node.style.setProperty(sk, sv);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  };
  const slug = (s) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const tierClass = (t) => "t-" + t.toLowerCase();
  const fmt = (n) => (Math.round(n * 10) / 10).toString();

  let DATA = null;
  let EXTRAS = null;
  let IDB = null; // { byId: Map, byName: Map }
  let state = null;
  const ui = { search: "", view: "list", collapsed: new Set(), calcQuery: "", calcItem: null, slotQuery: {}, openSlot: null };
  const sync = { mode: "pending", email: null, timer: null, inflight: false, dirty: false };

  // ---------- data ----------
  async function getJSON(path) {
    const res = await fetch(path, { credentials: "same-origin" });
    if (!res.ok) throw new Error("load failed: " + path);
    return res.json();
  }

  function normaliseClass(raw) {
    const items = raw.items.map((row) => ({
      id: slug(row[1]), slot: row[0], name: row[1], picks: row[2],
      source: row[3] || "", type: row[4] || "", available: String(row[5] || ""), notes: row[6] || "",
      skill: row[7] || "", epic: row[4] === "World epic BoE",
    }));
    return { id: raw.id, name: raw.name, color: raw.color, specs: raw.specs, items: items, sources: raw.sources || [] };
  }

  async function loadData() {
    const index = await getJSON("/data/classes.json");
    const parts = await Promise.all([getJSON("/data/extras.json")].concat(index.order.map((id) => getJSON("/data/classes/" + id + ".json"))));
    EXTRAS = parts[0];
    return { classes: parts.slice(1).map(normaliseClass) };
  }

  // Item database: [id, name, quality, type, hand, weaponType, rangedType, reqLvl, ilvl, stats, dps, speed, classes, sources, effects, setName]
  function rowToItem(r) {
    return {
      id: r[0], name: r[1], q: r[2], type: r[3], hand: r[4], wtype: r[5], rtype: r[6], req: r[7], ilvl: r[8],
      stats: r[9] || {}, dps: r[10] || 0, speed: r[11] || 0, classes: r[12] || 0, src: r[13] || [], effects: !!r[14], set: r[15] || "",
      effectText: r[16] || [],
    };
  }

  async function loadItemDb() {
    try {
      const res = await fetch("/data/itemdb.json?v=5aab57ad", { credentials: "same-origin" });
      if (!res.ok) throw new Error("itemdb " + res.status);
      const j = await res.json();
      const byId = new Map();
      const byName = new Map();
      for (const r of j.items) {
        const it = rowToItem(r);
        byId.set(it.id, it);
        const k = it.name.toLowerCase();
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(it);
      }
      IDB = { byId: byId, byName: byName, list: Array.from(byId.values()) };
      renderAll();
      fetchMissingWorn();
    } catch (e) {
      IDB = { error: true };
      renderAll();
    }
  }

  // The list item's database record: class-specific version first, then highest item level.
  function dbFor(item, cls) {
    if (!IDB || !IDB.byName) return null;
    if (item._db !== undefined) return item._db;
    const hits = IDB.byName.get(item.name.toLowerCase()) || [];
    const cn = CLASS_NUM[cls.id];
    const usable = hits.filter((h) => !h.classes || h.classes.indexOf(cn) >= 0);
    const pool = usable.length ? usable : hits;
    item._db = pool.slice().sort((a, b) => b.ilvl - a.ilvl)[0] || null;
    return item._db;
  }

  // ---------- items not in the Forever data: Wowhead tooltip fallback via the Worker ----------
  const lookups = new Map();
  function addToDb(it) {
    if (!IDB || !IDB.byId || IDB.byId.has(it.id)) return;
    IDB.byId.set(it.id, it);
    IDB.list.push(it);
    const k = it.name.toLowerCase();
    if (!IDB.byName.has(k)) IDB.byName.set(k, []);
    IDB.byName.get(k).push(it);
  }
  function fetchItem(id) {
    if (lookups.has(id)) return lookups.get(id);
    const p = fetch("/api/item?id=" + id, { credentials: "same-origin", redirect: "manual", headers: { Accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : null))
      .then((j) => { if (j && j.item) { const it = rowToItem(j.item); addToDb(it); return it; } return null; })
      .catch(() => null);
    lookups.set(id, p);
    return p;
  }
  function fetchMissingWorn() {
    if (!IDB || !IDB.byId) return;
    const ids = new Set();
    for (const cs of Object.values(state.classes || {})) for (const id of Object.values(cs.worn || {})) if (!IDB.byId.has(id)) ids.add(id);
    if (!ids.size) return;
    Promise.all(Array.from(ids).map(fetchItem)).then(() => renderAll());
  }

  // ---------- tooltips (drawn from the Forever data, not Wowhead) ----------
  const ARMOR_TYPES = ["", "Cloth", "Leather", "Mail", "Plate"];
  const WEAPON_TYPES = ["", "Axe", "Dagger", "Fist Weapon", "Mace", "Held In Off-hand", "Polearm", "Shield", "Staff", "Sword"];
  const RANGED_TYPES = ["", "Bow", "Crossbow", "Gun", "Thrown", "Wand", "Idol", "Libram", "Totem", "Sigil"];
  const SLOT_NAMES = { 1: "Head", 2: "Neck", 3: "Shoulder", 4: "Back", 5: "Chest", 6: "Wrist", 7: "Hands", 8: "Waist", 9: "Legs", 10: "Feet", 11: "Finger", 12: "Trinket", 14: "Ranged" };
  const HAND_NAMES = ["", "Main Hand", "One-Hand", "Off Hand", "Two-Hand"];
  const PRIMARY_KEYS = ["0", "1", "2", "3", "13"];
  function slotLine(it) {
    if (it.type === 13) return [HAND_NAMES[it.hand] || "Weapon", it.wtype === 7 ? "Shield" : (WEAPON_TYPES[it.wtype] || "")];
    if (it.type === 14) return [SLOT_NAMES[14], RANGED_TYPES[it.rtype] || ""];
    return [SLOT_NAMES[it.type] || "", it.type <= 10 && it.type !== 2 && it.type !== 4 ? "" : ""];
  }
  function sourceText(it) {
    const s = it.src[0];
    if (!s) return "";
    if (s[0] === "d") return "Drop: " + [s[1], s[2]].filter(Boolean).join(", ");
    if (s[0] === "q") return "Quest: " + s[1];
    if (s[0] === "v") return "Vendor: " + [s[1], s[2]].filter(Boolean).join(", ");
    if (s[0] === "r") return "Reputation: " + s[1];
    if (s[0] === "c") return "Crafted";
    if (s[0] === "w") return "From Wowhead's Forever tooltip";
    return "";
  }
  function tooltipFor(it) {
    const sl = slotLine(it);
    const lines = [el("div", { class: "tip-name q" + it.q, text: it.name })];
    if (it.ilvl) lines.push(el("div", { class: "tip-ilvl", text: "Item Level " + it.ilvl }));
    lines.push(el("div", { class: "tip-row" }, el("span", { text: sl[0] }), el("span", { text: sl[1] })));
    if (it.type === 13 && it.dps) lines.push(el("div", { class: "tip-row" }, el("span", { text: fmt(it.dps) + " damage per second" }), el("span", { text: it.speed ? "Speed " + it.speed.toFixed(2) : "" })));
    if (it.stats[27]) lines.push(el("div", { text: it.stats[27] + " Armor" }));
    if (it.stats[24] && it.wtype === 7) lines.push(el("div", { text: it.stats[24] + " Block" }));
    for (const k of PRIMARY_KEYS) if (it.stats[k]) lines.push(el("div", { text: "+" + it.stats[k] + " " + STAT_NAMES[k] }));
    for (const k of ["32", "33", "34", "35", "36"]) if (it.stats[k]) lines.push(el("div", { text: "+" + it.stats[k] + " " + STAT_NAMES[k] }));
    if (it.req) lines.push(el("div", { text: "Requires Level " + it.req }));
    for (const [k, v] of Object.entries(it.stats)) {
      if (PRIMARY_KEYS.indexOf(k) >= 0 || Number(k) >= 27 || k === "4" || (k === "24" && it.wtype === 7)) continue;
      if (k === "5" && it.stats[4] === v) { lines.push(el("div", { class: "tip-eq", text: "Equip: +" + v + " spell damage and healing" })); continue; }
      lines.push(el("div", { class: "tip-eq", text: "Equip: +" + v + " " + STAT_NAMES[k] }));
    }
    if (it.stats[4] && it.stats[5] !== it.stats[4]) lines.push(el("div", { class: "tip-eq", text: "Equip: +" + it.stats[4] + " healing" }));
    if (it.stats[31]) lines.push(el("div", { class: "tip-eq", text: "Equip: Restores " + it.stats[31] + " mana per 5 sec." }));
    if (it.effectText.length) for (const t of it.effectText) lines.push(el("div", { class: "tip-eq", text: t }));
    else if (it.effects) lines.push(el("div", { class: "tip-eq", text: "Has an equip, use or proc effect (click for Wowhead)." }));
    if (it.set) lines.push(el("div", { class: "tip-set", text: it.set }));
    const src = sourceText(it);
    if (src) lines.push(el("div", { class: "tip-src", text: src }));
    return lines;
  }
  let tipEl = null;
  function setupTooltips() {
    tipEl = el("div", { class: "tip", hidden: true, role: "tooltip" });
    document.body.append(tipEl);
    const place = (e) => {
      const pad = 16;
      const r = tipEl.getBoundingClientRect();
      let x = e.clientX + pad, y = e.clientY + pad;
      if (x + r.width > window.innerWidth - 8) x = Math.max(8, e.clientX - r.width - pad);
      if (y + r.height > window.innerHeight - 8) y = Math.max(8, window.innerHeight - r.height - 8);
      tipEl.style.setProperty("left", x + "px");
      tipEl.style.setProperty("top", y + "px");
    };
    document.addEventListener("mouseover", (e) => {
      const a = e.target.closest && e.target.closest("[data-item]");
      if (!a || !IDB || !IDB.byId) return;
      const it = IDB.byId.get(Number(a.getAttribute("data-item")));
      if (!it) return;
      tipEl.replaceChildren(...tooltipFor(it));
      tipEl.hidden = false;
      place(e);
    });
    document.addEventListener("mousemove", (e) => { if (!tipEl.hidden) place(e); });
    document.addEventListener("mouseout", (e) => {
      const a = e.target.closest && e.target.closest("[data-item]");
      if (a && !a.contains(e.relatedTarget)) tipEl.hidden = true;
    });
    document.addEventListener("scroll", () => { tipEl.hidden = true; }, true);
  }
  const refreshTooltips = () => { if (tipEl) tipEl.hidden = true; };
  function itemLink(name, dbItem, extraClass) {
    const q = dbItem ? "q" + dbItem.q : "q3";
    if (!dbItem) return el("span", { class: "iname " + q + (extraClass ? " " + extraClass : ""), text: name });
    return el("a", {
      class: "iname " + q + (extraClass ? " " + extraClass : ""), text: name, "data-item": String(dbItem.id),
      href: "https://www.wowhead.com/forever/item=" + dbItem.id, target: "_blank", rel: "noopener noreferrer",
    });
  }

  // ---------- state ----------
  function blankState() {
    return { v: 1, updatedAt: 0, currentClass: null, classes: {}, party: [], reps: {}, view: "list" };
  }
  function loadLocal() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.v === 1) return Object.assign(blankState(), parsed);
      }
    } catch (e) { /* storage unavailable */ }
    return blankState();
  }
  function saveLocal() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  function classState(cid) {
    if (!state.classes[cid]) state.classes[cid] = {};
    const cs = state.classes[cid];
    if (!Array.isArray(cs.ticks)) cs.ticks = [];
    if (!cs.spec) cs.spec = "all";
    if (!Array.isArray(cs.tiers)) cs.tiers = TIERS.slice();
    if (typeof cs.showEpics !== "boolean") cs.showEpics = false;
    if (typeof cs.onlyReachable !== "boolean") cs.onlyReachable = true;
    if (typeof cs.maxLevel !== "number") cs.maxLevel = 0;
    if (!cs.worn || typeof cs.worn !== "object") cs.worn = {};
    if (!cs.weights || typeof cs.weights !== "object") cs.weights = {};
    return cs;
  }
  const currentClass = () => DATA.classes.find((c) => c.id === state.currentClass) || DATA.classes[0];
  const classById = (id) => DATA.classes.find((c) => c.id === id);
  function changed() {
    state.updatedAt = Date.now();
    saveLocal();
    schedulePush();
  }

  // ---------- sync ----------
  function setSync(mode, text) {
    sync.mode = mode;
    const box = $("sync");
    box.dataset.state = mode;
    box.querySelector(".sync-text").textContent = text;
    box.title = text;
  }
  function localOnlyText(reason) {
    if (reason === "sync_not_configured") return "Saved in this browser (sync not set up yet)";
    if (reason === "expired") return "Sign-in expired: reload to sync";
    if (reason === "offline") return "Offline: saved in this browser";
    return "Saved in this browser";
  }
  async function api(method, body) {
    const headers = { Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    const res = await fetch("/api/state", {
      method: method, credentials: "same-origin", redirect: "manual", headers: headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.type === "opaqueredirect" || res.status === 0) return { ok: false, reason: "expired" };
    let payload = null;
    try { payload = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) return { ok: false, reason: (payload && payload.error) || "http_" + res.status };
    return { ok: true, payload: payload };
  }
  const syncedText = () => "Synced · " + (sync.email || "saved");
  async function pull() {
    if (sync.inflight || sync.dirty) return;
    sync.inflight = true;
    let pushAfter = false;
    try {
      const r = await api("GET");
      if (!r.ok) {
        setSync(r.reason === "expired" ? "error" : "local", localOnlyText(r.reason));
        return;
      }
      sync.email = r.payload.email;
      const remote = r.payload.state;
      const localAt = Number(state.updatedAt || 0);
      if (remote && Number(remote.updatedAt) > localAt) {
        state = Object.assign(blankState(), remote);
        if (state.view) ui.view = state.view;
        saveLocal();
        renderAll();
        setSync("synced", syncedText());
      } else if (!remote || localAt > Number(remote.updatedAt || 0)) {
        pushAfter = true;
      } else {
        setSync("synced", syncedText());
      }
    } catch (e) {
      setSync("local", localOnlyText("offline"));
    } finally {
      sync.inflight = false;
    }
    if (pushAfter) await push();
  }
  function schedulePush() {
    sync.dirty = true;
    if (sync.mode === "synced" || sync.mode === "saving") setSync("saving", "Saving…");
    clearTimeout(sync.timer);
    sync.timer = setTimeout(push, PUSH_DELAY_MS);
  }
  async function push() {
    if (sync.inflight) { schedulePush(); return; }
    if (sync.mode === "local" && !sync.email) { sync.dirty = false; return; }
    sync.inflight = true;
    try {
      const r = await api("PUT", state);
      if (r.ok) {
        sync.dirty = false;
        setSync("synced", syncedText());
      } else {
        setSync(r.reason === "expired" ? "error" : "local", localOnlyText(r.reason));
      }
    } catch (e) {
      setSync("error", "Couldn't reach the server; saved in this browser");
    } finally {
      sync.inflight = false;
    }
  }

  // ---------- list helpers ----------
  const specName = (cls, sid) => (cls.specs.find((s) => s.id === sid) || {}).name || sid;
  const itemMatchesSpec = (item, spec) => spec === "all" || Object.prototype.hasOwnProperty.call(item.picks, spec);
  const tiersFor = (item, spec) => (spec === "all" ? Object.values(item.picks) : [item.picks[spec]]).filter(Boolean);
  const inScope = (item, cs) => cs.showEpics || !item.epic;
  function availLabel(a) {
    if (!a) return "";
    if (a === "AH") return "Auction house";
    if (a === "Check") return "Level not confirmed";
    return /\d/.test(a) ? "Level " + a : a;
  }
  // "51 (req 42)" -> 42, "~55–60" -> 55, "Any …" -> 0; null when unknown.
  function levelOf(item) {
    const a = item.available;
    const req = /req (\d+)/.exec(a);
    if (req) return Number(req[1]);
    if (/^Any\b/.test(a)) return 0;
    const m = /\d+/.exec(a);
    return m ? Number(m[0]) : null;
  }
  function tierRank(item, spec) {
    const ranks = tiersFor(item, spec).map((t) => TIERS.indexOf(t));
    return ranks.length ? Math.min.apply(null, ranks) : 99;
  }
  function searchHit(item, extra) {
    if (!ui.search) return true;
    const hay = [item.name, item.source, item.type, item.notes, item.slot, item.skill, extra || ""].join(" ").toLowerCase();
    return ui.search.split(/\s+/).every((w) => hay.indexOf(w) >= 0);
  }
  function itemVisible(item, cs, ticks) {
    if (!itemMatchesSpec(item, cs.spec)) return false;
    if (!inScope(item, cs)) return false;
    if (cs.maxLevel && cs.onlyReachable) {
      const lv = levelOf(item);
      if (lv !== null && lv > cs.maxLevel) return false;
    }
    if (!tiersFor(item, cs.spec).some((t) => cs.tiers.includes(t))) return false;
    if (cs.hideCollected && ticks.has(item.id)) return false;
    return searchHit(item);
  }
  function choiceFor(cls, item) {
    for (const c of (EXTRAS.choices[cls.id] || [])) if (c.options.indexOf(item.name) >= 0) return c;
    return null;
  }
  function chainFor(item) {
    if (EXTRAS.chains[item.name]) return EXTRAS.chains[item.name];
    if (item.type === "T0.5 quest") return "Part of the long T0.5 chain; see the T0.5 tab for steps and mats.";
    return null;
  }

  // ---------- scoring ----------
  function calcSpec(cls, cs) {
    if (cs.calcSpec && cls.specs.some((s) => s.id === cs.calcSpec)) return cs.calcSpec;
    if (cs.spec !== "all") return cs.spec;
    return cls.specs[0].id;
  }
  function weightsFor(cls, cs, spec) {
    const base = ((EXTRAS.weights || {})[cls.id] || {})[spec] || {};
    return Object.assign({}, base, (cs.weights || {})[spec] || {});
  }
  const isMelee = (it) => it.type === 13;
  const isTwoHand = (it) => it.type === 13 && it.hand === 4;
  function score(it, w) {
    if (!it) return 0;
    let s = 0;
    for (const [k, v] of Object.entries(it.stats)) if (w[k]) s += w[k] * v;
    if (isMelee(it) && w.dps) s += w.dps * it.dps;
    return s;
  }
  function slotKeysFor(it) {
    if (it.type === 13) return it.hand === 3 ? ["offhand"] : ["mainhand"];
    const s = TYPE_SLOT[it.type];
    if (s === "ring") return ["ring1", "ring2"];
    if (s === "trinket") return ["trinket1", "trinket2"];
    return s ? [s] : [];
  }
  const wornItem = (cs, key) => (IDB && IDB.byId && cs.worn[key] ? IDB.byId.get(cs.worn[key]) || null : null);

  // Compare a candidate with what's worn. Returns { base, cand, pct, replaces:[keys], note, diff }.
  function compare(cls, cs, spec, it) {
    const w = weightsFor(cls, cs, spec);
    const keys = slotKeysFor(it);
    if (!keys.length) return null;
    let replaces = [keys[0]];
    let baseItems = [];
    let note = "";
    if (keys.length === 2) {
      const a = wornItem(cs, keys[0]);
      const b = wornItem(cs, keys[1]);
      if (cs.worn[keys[0]] === it.id || cs.worn[keys[1]] === it.id) {
        replaces = [cs.worn[keys[0]] === it.id ? keys[0] : keys[1]];
        baseItems = [it];
      } else if (!a || !b) {
        replaces = [!a ? keys[0] : keys[1]];
        baseItems = [];
        note = "Fills an empty slot.";
      } else {
        const low = score(a, w) <= score(b, w) ? 0 : 1;
        replaces = [keys[low]];
        baseItems = [low === 0 ? a : b];
        note = "Compared with your weaker one.";
      }
    } else if (isTwoHand(it)) {
      replaces = ["mainhand", "offhand"];
      baseItems = [wornItem(cs, "mainhand"), wornItem(cs, "offhand")].filter(Boolean);
      if (wornItem(cs, "offhand")) note = "Replaces your main hand and off hand.";
    } else if (keys[0] === "offhand") {
      const mh = wornItem(cs, "mainhand");
      if (mh && isTwoHand(mh)) { replaces = ["offhand"]; note = "You're using a two-hander; this needs a one-hand weapon too."; }
      baseItems = [wornItem(cs, "offhand")].filter(Boolean);
    } else if (keys[0] === "mainhand") {
      baseItems = [wornItem(cs, "mainhand")].filter(Boolean);
      const mh = baseItems[0];
      if (mh && isTwoHand(mh)) { replaces = ["mainhand"]; note = "Replaces your two-hander; you'd want an off hand as well."; }
    } else {
      baseItems = [wornItem(cs, keys[0])].filter(Boolean);
    }
    const base = baseItems.reduce((s, x) => s + score(x, w), 0);
    const cand = score(it, w);
    const pct = base > 0 ? ((cand - base) / base) * 100 : (cand > 0 ? Infinity : 0);
    const diff = {};
    for (const x of baseItems) for (const [k, v] of Object.entries(x.stats)) diff[k] = (diff[k] || 0) - v;
    for (const [k, v] of Object.entries(it.stats)) diff[k] = (diff[k] || 0) + v;
    if (isMelee(it) || baseItems.some(isMelee)) {
      diff.dps = (isMelee(it) ? it.dps : 0) - baseItems.filter(isMelee).reduce((s, x) => s + x.dps, 0);
    }
    return { base: base, cand: cand, pct: pct, replaces: replaces, baseItems: baseItems, note: note, diff: diff, weights: w };
  }

  function equip(cls, cs, it) {
    const r = compare(cls, cs, calcSpec(cls, cs), it);
    if (!r) return;
    if (isTwoHand(it)) { cs.worn.mainhand = it.id; delete cs.worn.offhand; }
    else {
      cs.worn[r.replaces[0]] = it.id;
      if (r.replaces[0] === "offhand") { const mh = wornItem(cs, "mainhand"); if (mh && isTwoHand(mh)) delete cs.worn.mainhand; }
    }
    changed();
    renderAll();
  }
  const isWorn = (cs, it) => !!it && Object.values(cs.worn).indexOf(it.id) >= 0;

  // ---------- rendering: chrome ----------
  function renderTabs() {
    const cls = currentClass();
    $("class-tabs").replaceChildren(...DATA.classes.map((c) => el("button", {
      type: "button", class: "class-tab", role: "tab", "aria-selected": String(c.id === cls.id), style: { "--c": c.color },
      onclick: () => { state.currentClass = c.id; ui.calcItem = null; changed(); renderAll(); },
    }, c.name)));
    document.documentElement.style.setProperty("--class", cls.color);
    $("views").replaceChildren(...VIEWS.map(([id, label], i) => el("button", {
      type: "button", class: "view-tab", role: "tab", "aria-selected": String(ui.view === id),
      onclick: () => setView(id),
    }, label, el("kbd", { text: String(i + 1) }))));
  }
  function setView(id) {
    ui.view = id;
    state.view = id;
    saveLocal();
    renderTabs();
    renderView();
  }

  function renderControls() {
    const cls = currentClass();
    const cs = classState(cls.id);
    const specOpts = [["all", "All"]].concat(cls.specs.map((s) => [s.id, s.name]));
    $("spec-chips").replaceChildren(...specOpts.map(([id, name]) => el("button", {
      type: "button", class: "chip", "aria-pressed": String(cs.spec === id),
      onclick: () => { cs.spec = id; changed(); renderAll(); },
    }, name)));
    $("tier-chips").replaceChildren(...TIERS.map((t) => el("button", {
      type: "button", class: "chip " + tierClass(t), "aria-pressed": String(cs.tiers.includes(t)),
      onclick: () => {
        cs.tiers = cs.tiers.includes(t) ? cs.tiers.filter((x) => x !== t) : cs.tiers.concat(t);
        changed(); renderControls(); renderView();
      },
    }, t)));
    $("hide-collected").checked = !!cs.hideCollected;
    $("show-epics").checked = !!cs.showEpics;
    $("only-reachable").checked = !!cs.onlyReachable;
    const lvl = $("max-level");
    if (document.activeElement !== lvl) lvl.value = cs.maxLevel ? String(cs.maxLevel) : "";
    if (document.activeElement !== $("search")) $("search").value = ui.search;
  }

  function progressBar(label, got, total, extra) {
    const pct = total ? Math.round((got / total) * 100) : 0;
    return el("div", { class: "bar " + (extra || "") },
      el("div", { class: "bar-top" }, el("span", { text: label }), el("span", { text: got + " / " + total })),
      el("div", { class: "bar-track" }, el("div", { class: "bar-fill", style: { width: pct + "%" } })));
  }
  function renderSummary() {
    const cls = currentClass();
    const cs = classState(cls.id);
    const ticks = new Set(cs.ticks);
    const blocks = cls.specs.map((s) => {
      const forSpec = cls.items.filter((i) => i.picks[s.id] && inScope(i, cs));
      const best = forSpec.filter((i) => i.picks[s.id] === "Best");
      const real = forSpec.filter((i) => i.picks[s.id] === "Realistic");
      return el("div", {},
        el("h3", { text: s.name }),
        progressBar("Best", best.filter((i) => ticks.has(i.id)).length, best.length),
        progressBar("Realistic", real.filter((i) => ticks.has(i.id)).length, real.length, "realistic"));
    });
    $("summary").replaceChildren(el("h2", { text: "Progress" }), ...blocks);
  }

  function renderNextUp() {
    const cls = currentClass();
    const cs = classState(cls.id);
    const box = $("nextup");
    const lvl = cs.maxLevel;
    if (!lvl) {
      box.replaceChildren(el("h2", { text: "Next up" }), el("p", { class: "muted", text: "Enter your level above to see the next upgrades worth chasing." }));
      return;
    }
    if (lvl >= NEXT_UP_OFF_AT) {
      box.replaceChildren(el("h2", { text: "Next up" }), el("p", { class: "muted", text: "Off from " + NEXT_UP_OFF_AT + ": almost everything is in reach now. Plan runs in the Dungeons tab." }));
      return;
    }
    const ticks = new Set(cs.ticks);
    const pool = cls.items.filter((i) => !ticks.has(i.id) && itemMatchesSpec(i, cs.spec) && inScope(i, cs) && tierRank(i, cs.spec) <= 2 && levelOf(i) !== null);
    const now = pool.filter((i) => levelOf(i) <= lvl).sort((a, b) => tierRank(a, cs.spec) - tierRank(b, cs.spec) || levelOf(b) - levelOf(a)).slice(0, 4);
    const soon = pool.filter((i) => levelOf(i) > lvl).sort((a, b) => levelOf(a) - levelOf(b) || tierRank(a, cs.spec) - tierRank(b, cs.spec)).slice(0, 4);
    const li = (i) => el("li", {}, el("span", {}, itemLink(i.name, dbFor(i, cls)), el("span", { class: "faint", text: " · " + i.slot })), el("span", { class: "nu-lv", text: i.available }));
    box.replaceChildren(
      el("h2", { text: "Next up at " + lvl }),
      el("span", { class: "label", text: "Available now" }),
      now.length ? el("ul", { class: "nu-list" }, now.map(li)) : el("p", { class: "muted", text: "Nothing on the list yet." }),
      el("span", { class: "label", text: "Coming up" }),
      soon.length ? el("ul", { class: "nu-list" }, soon.map(li)) : el("p", { class: "muted", text: "Nothing else before 60." }));
  }

  // ---------- rendering: checklist ----------
  function badgeRow(item, cls, spec) {
    const entries = spec === "all" ? Object.entries(item.picks) : [[spec, item.picks[spec]]];
    return el("span", { class: "badges" }, entries.filter((e) => e[1]).map(([sid, t]) =>
      el("span", { class: "badge " + tierClass(t), text: (cls.specs.length > 1 ? specName(cls, sid) + " · " : "") + t })));
  }
  function renderItem(item, cls, cs, ticks) {
    const got = ticks.has(item.id);
    const db = dbFor(item, cls);
    const extras = [];
    if (db && isWorn(cs, db)) extras.push(el("span", { class: "badge worn", text: "Equipped" }));
    else if (db && Object.keys(cs.worn).length) {
      const r = compare(cls, cs, calcSpec(cls, cs), db);
      if (r && r.baseItems.length && r.pct > 0.5) extras.push(el("span", { class: "badge up", text: "+" + Math.round(r.pct) + "% " + specName(cls, calcSpec(cls, cs)) }));
    }
    const choice = choiceFor(cls, item);
    if (choice && choice.options.length > 1) {
      extras.push(choice.pick === item.name ? el("span", { class: "badge pick", text: "Pick this" }) : el("span", { class: "badge skip", text: "Choose-one" }));
    }
    const chain = chainFor(item);
    return el("div", { class: "item" + (got ? " got" : "") },
      el("input", { type: "checkbox", checked: got, "aria-label": "Collected " + item.name, onchange: (e) => onTick(item, e.target.checked) }),
      el("div", { class: "item-head" }, itemLink(item.name, db), badgeRow(item, cls, cs.spec), extras),
      el("div", { class: "meta" },
        item.skill && item.source === item.type ? null : el("span", { text: item.source }),
        item.skill ? el("span", { class: "skill", text: item.skill }) : el("span", { class: item.epic ? "epic" : "", text: item.type }),
        item.available ? el("span", { class: "lvl", text: availLabel(item.available) }) : null),
      item.notes ? el("div", { class: "note", text: item.notes }) : null,
      chain ? el("div", { class: "warnline", text: chain }) : null,
      choice && choice.options.length > 1 ? el("div", { class: "pickline", text: choice.quest + ": " + (choice.pick === item.name ? "take this. " : "take " + choice.pick + " instead. ") + choice.why }) : null,
      got && db && !isWorn(cs, db) && slotKeysFor(db).length ? el("div", { class: "actions" },
        el("button", { type: "button", class: "btn", onclick: () => equip(cls, cs, db) }, "Equip")) : null);
  }
  function renderList() {
    const cls = currentClass();
    const cs = classState(cls.id);
    const ticks = new Set(cs.ticks);
    const groups = [];
    for (const slot of SLOT_ORDER) {
      const inSpec = cls.items.filter((i) => i.slot === slot && itemMatchesSpec(i, cs.spec) && inScope(i, cs));
      if (!inSpec.length) continue;
      const shown = inSpec.filter((i) => itemVisible(i, cs, ticks)).sort((a, b) => tierRank(a, cs.spec) - tierRank(b, cs.spec));
      if (!shown.length) continue;
      const got = inSpec.filter((i) => ticks.has(i.id)).length;
      const key = cls.id + ":" + slot;
      groups.push(el("details", { class: "slot", open: !ui.collapsed.has(key) || !!ui.search, "data-slot": slot, ontoggle: (e) => {
        if (e.target.open) ui.collapsed.delete(key); else ui.collapsed.add(key);
      } },
        el("summary", {}, slot, el("span", { class: "slot-count" + (got ? " done" : ""), text: got + " / " + inSpec.length + " collected" })),
        el("div", { class: "items two" }, shown.map((i) => renderItem(i, cls, cs, ticks)))));
    }
    const emptyText = cs.maxLevel && cs.onlyReachable ? "Nothing on the list is available by level " + cs.maxLevel + " with these filters." : "Nothing matches these filters.";
    return groups.length ? groups : [el("div", { class: "frame empty", text: emptyText })];
  }
  function onTick(item, checked) {
    const cls = currentClass();
    const cs = classState(cls.id);
    const set = new Set(cs.ticks);
    if (checked) set.add(item.id); else set.delete(item.id);
    cs.ticks = Array.from(set);
    changed();
    renderSummary();
    renderNextUp();
    renderView();
  }

  // ---------- rendering: dungeons ----------
  function dungeonOf(item, db) {
    const src = item.source;
    for (const [name, re, lv] of DUNGEONS) {
      if (re.test(src)) {
        let boss = "Various";
        if (/^Quest|quest:/i.test(src)) boss = "Quest rewards";
        else if (/trash/i.test(src)) boss = "Trash";
        else if (/tribute/i.test(src)) boss = "Tribute run";
        else {
          const first = src.split(/,| \(/)[0].trim();
          if (first && !re.test(first) && first.length < 50) boss = first;
          else if (db) {
            const d = db.src.find((s) => s[0] === "d" && s[1]);
            if (d) boss = d[1];
          }
        }
        return { name: name, lv: lv, boss: boss };
      }
    }
    if (db) {
      const d = db.src.find((s) => s[0] === "d" && DUNGEONS.some((x) => x[0] === s[2] || x[1].test(s[2])));
      if (d) {
        const hit = DUNGEONS.find((x) => x[0] === d[2]) || DUNGEONS.find((x) => x[1].test(d[2]));
        return { name: hit[0], lv: hit[2], boss: d[1] || "Various" };
      }
    }
    return null;
  }
  function partyPicks() {
    const all = [];
    for (const c of DATA.classes) for (const s of c.specs) all.push([c, s]);
    return all;
  }
  function renderDungeons() {
    const party = new Set(state.party && state.party.length ? state.party : [currentClass().id + ":" + currentClass().specs[0].id]);
    const chips = partyPicks().map(([c, s]) => {
      const key = c.id + ":" + s.id;
      return el("button", { type: "button", class: "pchip", style: { "--c": c.color }, "aria-pressed": String(party.has(key)), onclick: () => {
        if (party.has(key)) party.delete(key); else party.add(key);
        state.party = Array.from(party); changed(); renderView();
      } }, c.name + " · " + s.name);
    });
    const groups = new Map();
    for (const key of party) {
      const [cid, sid] = key.split(":");
      const cls = classById(cid);
      if (!cls) continue;
      const cs = classState(cid);
      const ticks = new Set(cs.ticks);
      for (const item of cls.items) {
        const tier = item.picks[sid];
        if (!tier || !inScope(item, cs) || ticks.has(item.id)) continue;
        const db = dbFor(item, cls);
        const d = dungeonOf(item, db);
        if (!d || !searchHit(item, d.boss)) continue;
        if (!groups.has(d.name)) groups.set(d.name, { lv: d.lv, bosses: new Map() });
        const g = groups.get(d.name);
        if (!g.bosses.has(d.boss)) g.bosses.set(d.boss, new Map());
        const b = g.bosses.get(d.boss);
        if (!b.has(item.name)) b.set(item.name, { item: item, db: db, wants: [] });
        b.get(item.name).wants.push({ cls: cls, sid: sid, tier: tier, item: item });
      }
    }
    const order = DUNGEONS.map((d) => d[0]);
    const names = Array.from(groups.keys()).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const blocks = names.map((name) => {
      const g = groups.get(name);
      let count = 0;
      const bossBlocks = Array.from(g.bosses.entries()).map(([boss, items]) => {
        const rows = Array.from(items.values()).sort((a, b) => Math.min.apply(null, a.wants.map((w) => TIERS.indexOf(w.tier))) - Math.min.apply(null, b.wants.map((w) => TIERS.indexOf(w.tier))));
        count += rows.length;
        return el("div", {}, el("div", { class: "boss", text: boss }), rows.map((r) => el("div", { class: "drow" },
          el("div", {}, itemLink(r.item.name, r.db), " ", el("span", { class: "faint", text: r.item.slot })),
          el("div", { class: "who" }, r.wants.map((w) => el("button", {
            type: "button", class: "wchip", style: { "--c": w.cls.color }, title: "Tick as collected for " + w.cls.name,
            onclick: () => { const cs = classState(w.cls.id); cs.ticks = Array.from(new Set(cs.ticks.concat(w.item.id))); changed(); renderSummary(); renderNextUp(); renderView(); },
          }, w.cls.name + " " + specName(w.cls, w.sid) + " · " + w.tier))),
          r.item.source && !r.item.source.startsWith(boss) ? el("div", { class: "meta" }, el("span", { text: r.item.source })) : null)));
      });
      return el("details", { class: "slot dungeon", open: !ui.collapsed.has("d:" + name) || !!ui.search, ontoggle: (e) => {
        if (e.target.open) ui.collapsed.delete("d:" + name); else ui.collapsed.add("d:" + name);
      } }, el("summary", {}, name, el("span", { class: "dlevel", text: g.lv }), el("span", { class: "slot-count", text: count + " wanted" })), bossBlocks);
    });
    return [
      el("div", { class: "frame" }, el("span", { class: "label", text: "Who's in the group" }), el("div", { class: "party" }, chips),
        el("p", { class: "muted", text: "Shows what each picked spec still needs, by dungeon and boss. Items ticked on this login are hidden; tap a name chip when it drops." })),
      blocks.length ? el("div", {}, blocks) : el("div", { class: "frame empty", text: "No dungeon drops left for this group." }),
    ];
  }

  // ---------- rendering: gear calculator ----------
  function queryId(q) {
    const s = q.trim();
    const m = /item=(\d+)/.exec(s) || /^(\d{2,7})$/.exec(s);
    return m ? Number(m[1]) : null;
  }
  function parseItemQuery(q) {
    const s = q.trim();
    const id = queryId(s);
    if (id && IDB && IDB.byId) { const it = IDB.byId.get(id); return it ? [it] : []; }
    if (s.length < 3 || !IDB || !IDB.list) return [];
    const low = s.toLowerCase();
    const cn = CLASS_NUM[currentClass().id];
    return IDB.list.filter((it) => it.q >= 2 && slotKeysFor(it).length && it.name.toLowerCase().indexOf(low) >= 0 && (!it.classes || it.classes.indexOf(cn) >= 0))
      .sort((a, b) => (a.name.toLowerCase() === low ? -1 : 0) - (b.name.toLowerCase() === low ? -1 : 0) || b.ilvl - a.ilvl).slice(0, 8);
  }
  function itemSummary(it) {
    const parts = [];
    for (const [k, v] of Object.entries(it.stats)) if (STAT_NAMES[k] && Number(k) !== 4 && Number(k) < 32) parts.push("+" + v + " " + STAT_NAMES[k]);
    if (isMelee(it) && it.dps) parts.unshift(fmt(it.dps) + " DPS");
    return parts.slice(0, 6).join(", ");
  }
  function finder(key, placeholder, onPick) {
    const q = ui.slotQuery[key] || "";
    const input = el("input", { type: "text", value: q, placeholder: placeholder, "data-finder": key, autocomplete: "off", spellcheck: "false" });
    const list = el("ul", { class: "suggest", hidden: true });
    const hint = (text) => { list.hidden = false; list.replaceChildren(el("li", { class: "hint", text: text })); };
    const update = () => {
      ui.slotQuery[key] = input.value;
      const value = input.value;
      const hits = parseItemQuery(value);
      const id = queryId(value);
      if (!hits.length && id) {
        hint("Not in the Forever data; checking Wowhead…");
        fetchItem(id).then((it) => {
          if (input.value !== value) return;
          if (it) update(); else hint("Wowhead has no Forever item with ID " + id + ".");
        });
        return;
      }
      if (!hits.length && value.trim().length >= 3) {
        hint("No Forever item by that name. Some items are hidden from the game data: paste the item's Wowhead link instead.");
        return;
      }
      list.hidden = !hits.length;
      list.replaceChildren(...hits.map((it) => el("li", {}, el("button", { type: "button", onclick: () => { ui.slotQuery[key] = ""; onPick(it); } },
        el("span", { class: "q" + it.q, text: it.name }), el("small", { text: "ilvl " + it.ilvl + (it.req ? " · req " + it.req : "") + (it.src[0] && it.src[0][0] === "w" ? " · via Wowhead" : "") })))));
    };
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { const hits = parseItemQuery(input.value); if (hits.length) { e.preventDefault(); ui.slotQuery[key] = ""; onPick(hits[0]); } }
      if (e.key === "Escape") { input.blur(); }
    });
    if (q) setTimeout(update, 0);
    return el("div", { class: "finder" }, input, list);
  }
  function renderGear() {
    const cls = currentClass();
    const cs = classState(cls.id);
    if (!IDB) return [el("div", { class: "frame empty", text: "Loading the Forever item database…" })];
    if (IDB.error) return [el("div", { class: "frame empty", text: "Couldn't load the item database. Reload to try again." })];
    const spec = calcSpec(cls, cs);
    const w = weightsFor(cls, cs, spec);
    const specChips = el("div", { class: "chips" }, cls.specs.map((s) => el("button", {
      type: "button", class: "chip", "aria-pressed": String(s.id === spec), onclick: () => { cs.calcSpec = s.id; changed(); renderView(); renderControls(); },
    }, s.name)));

    // Upgrade check
    const checkBox = el("section", { class: "frame" },
      el("h2", { text: "Is it an upgrade?" }),
      el("p", { class: "muted", text: "Paste a Wowhead link, an item ID, or start typing a name." }),
      finder("calc", "e.g. wowhead.com/forever/item=13964 or Witchblade", (it) => { ui.calcItem = it.id; renderView(); }));
    if (ui.calcItem && IDB.byId.get(ui.calcItem)) {
      const it = IDB.byId.get(ui.calcItem);
      checkBox.append(renderVerdict(cls, cs, it));
    }

    // Worn gear
    const slots = GEAR_SLOTS.map(([key, label]) => {
      const it = wornItem(cs, key);
      return el("div", { class: "gslot" },
        el("span", { class: "label", text: label }),
        it ? el("div", { class: "gitem" }, itemLink(it.name, it), el("span", { class: "score", text: fmt(score(it, w)) })) : el("div", { class: "faint", text: "Empty" }),
        it ? el("div", { class: "faint", style: { "font-size": "12px" }, text: itemSummary(it) }) : null,
        ui.openSlot === key
          ? finder("slot:" + key, "Name, ID or Wowhead link", (pick) => { cs.worn[key] = pick.id; ui.openSlot = null; changed(); renderView(); })
          : el("div", { class: "actions" },
            el("button", { type: "button", class: "btn quiet", onclick: () => { ui.openSlot = key; renderView(); setTimeout(() => { const f = document.querySelector("[data-finder='slot:" + key + "']"); if (f) f.focus(); }, 0); } }, it ? "Change" : "Set"),
            it ? el("button", { type: "button", class: "btn quiet", onclick: () => { delete cs.worn[key]; changed(); renderView(); } }, "Clear") : null));
    });
    const total = GEAR_SLOTS.reduce((s, [key]) => s + score(wornItem(cs, key), w), 0);

    // Weights
    const base = ((EXTRAS.weights || {})[cls.id] || {})[spec] || {};
    const keys = Array.from(new Set(Object.keys(base).concat(Object.keys((cs.weights || {})[spec] || {}))));
    const weightBox = el("details", { class: "frame" },
      el("summary", { class: "label", style: { cursor: "pointer" }, text: "Stat weights for " + specName(cls, spec) }),
      el("p", { class: "muted", text: EXTRAS.weightsNote }),
      el("div", { class: "weights" }, keys.map((k) => el("label", {}, STAT_NAMES[k] || k, el("input", {
        type: "number", step: "0.05", value: String(w[k]), onchange: (e) => {
          const n = Number(e.target.value);
          if (!cs.weights[spec]) cs.weights[spec] = {};
          if (Number.isFinite(n)) cs.weights[spec][k] = n;
          changed(); renderView();
        },
      })))),
      el("div", { class: "actions", style: { "margin-top": "8px" } }, el("button", { type: "button", class: "btn quiet", onclick: () => { delete cs.weights[spec]; changed(); renderView(); } }, "Reset to defaults")));

    return [
      el("section", { class: "frame" }, el("span", { class: "label", text: "Score as" }), specChips),
      checkBox,
      el("section", { class: "frame" },
        el("div", { class: "stage-head" }, el("h2", { text: cls.name + " · worn gear" }), el("span", { class: "muted", text: "Total score " + fmt(total) })),
        el("p", { class: "muted", text: "Tick an item on the checklist and press Equip, or set slots here. Saved per login." }),
        el("div", { class: "gear-grid" }, slots)),
      weightBox,
    ];
  }
  function renderVerdict(cls, cs, it) {
    const spec = calcSpec(cls, cs);
    const r = compare(cls, cs, spec, it);
    const box = el("div", {}, el("div", { style: { "margin-top": "10px" } }, itemLink(it.name, it), el("span", { class: "faint", text: "  ilvl " + it.ilvl + (it.req ? " · requires level " + it.req : "") })));
    if (!r) { box.append(el("p", { class: "muted", text: "That item doesn't go in a gear slot." })); return box; }
    let verdict = "Same as what you have";
    let vclass = "same";
    if (!r.baseItems.length && r.cand > 0) { verdict = "Upgrade: fills an empty slot"; vclass = "up"; }
    else if (r.pct > 0.5) { verdict = "Upgrade: +" + fmt(r.pct) + "% for " + specName(cls, spec); vclass = "up"; }
    else if (r.pct < -0.5) { verdict = "Downgrade: " + fmt(r.pct) + "% for " + specName(cls, spec); vclass = "down"; }
    box.append(el("div", { class: "verdict " + vclass, text: verdict }));
    if (r.baseItems.length) box.append(el("p", { class: "muted", text: "Against " + r.baseItems.map((x) => x.name).join(" + ") + ". " + r.note }));
    else if (r.note) box.append(el("p", { class: "muted", text: r.note }));
    const others = cls.specs.filter((s) => s.id !== spec).map((s) => {
      const o = compare(cls, cs, s.id, it);
      return s.name + ": " + (!o.baseItems.length ? "fills a slot" : (o.pct >= 0 ? "+" : "") + fmt(o.pct) + "%");
    });
    if (others.length) box.append(el("p", { class: "muted", text: "Other specs: " + others.join(", ") }));
    const rows = Object.entries(r.diff).filter(([k, v]) => v && STAT_NAMES[k] && k !== "4").sort((a, b) => Math.abs(b[1] * (r.weights[b[0]] || 0)) - Math.abs(a[1] * (r.weights[a[0]] || 0)));
    if (rows.length) box.append(el("table", { class: "diff" }, rows.map(([k, v]) => el("tr", {},
      el("td", { text: STAT_NAMES[k] }),
      el("td", { class: "n " + (v > 0 ? "pos" : "neg"), text: (v > 0 ? "+" : "") + fmt(v) }),
      el("td", { class: "n faint", text: r.weights[k] ? "×" + r.weights[k] : "not weighted" })))));
    if (it.effects) box.append(el("p", { class: "warnline", text: "Has an on-use or proc effect the score doesn't count." }));
    if (!isWorn(cs, it)) box.append(el("div", { class: "actions", style: { "margin-top": "8px" } }, el("button", { type: "button", class: "btn", onclick: () => equip(cls, cs, it) }, "Wear this")));
    return box;
  }

  // ---------- rendering: T0.5 ----------
  function money(lo, hi) {
    const f = (n) => (n >= 100 ? Math.round(n) : fmt(n)) + "g";
    return lo === hi ? f(lo) : f(lo) + "–" + f(hi);
  }
  function renderT05() {
    const cls = currentClass();
    const t = EXTRAS.t05;
    let runLo = 0, runHi = 0;
    const stages = t.stages.map((st, i) => {
      let lo = st.gold[0], hi = st.gold[1];
      const rows = st.mats.map(([name, qty, a, b]) => {
        lo += qty * a; hi += qty * b;
        return el("tr", {}, el("td", { text: name }), el("td", { class: "n", text: "×" + qty }),
          el("td", { class: "n", text: a || b ? money(a, b) + " each" : "farm / quest" }), el("td", { class: "n money", text: a || b ? money(qty * a, qty * b) : "–" }));
      });
      runLo += lo; runHi += hi;
      const pieces = cls.items.filter((it) => it.type === "T0.5 quest" && st.slots.indexOf(it.slot) >= 0);
      return el("section", { class: "frame stage" },
        el("div", { class: "stage-head" }, el("h2", { text: "Stage " + (i + 1) + ": " + st.name }), el("span", { class: "money", text: "≈ " + money(lo, hi) + " · running " + money(runLo, runHi) })),
        el("div", { class: "muted", text: "Turn in: " + st.slots.join(", ") }),
        pieces.length ? el("div", { class: "pieces" }, pieces.map((p) => el("span", {}, itemLink(p.name, dbFor(p, cls)), el("span", { class: "faint", text: " (" + Object.keys(p.picks).map((s) => specName(cls, s)).join("/") + ")" })))) : null,
        el("p", { class: "note", text: "Quests: " + st.quests }),
        st.goldNote ? el("p", { class: "muted", text: "Gold: " + money(st.gold[0], st.gold[1]) + ". " + st.goldNote }) : null,
        rows.length ? el("table", { class: "mats" }, el("tr", {}, el("th", { text: "Material" }), el("th", { text: "Qty" }), el("th", { text: "Est. AH" }), el("th", { text: "Total" })), rows) : null,
        el("p", { class: "muted", text: "Where: " + st.where }));
    });
    return [el("section", { class: "frame" }, el("h2", { text: "Tier 0.5 chain" }), el("p", { class: "note", text: t.intro }), el("p", { class: "muted", text: t.estimate }),
      el("p", { class: "money", text: "Whole chain: about " + money(runLo, runHi) + " plus farmed items" }))].concat(stages);
  }

  // ---------- rendering: reps ----------
  function renderReps() {
    if (!state.reps || typeof state.reps !== "object") state.reps = {};
    const ids = DATA.classes.map((c) => c.id);
    return EXTRAS.reps.map((r) => {
      const cur = state.reps[r.id] || 0;
      return el("section", { class: "frame" },
        el("div", { class: "rep-row" }, el("h2", { text: r.faction, style: { margin: 0 } }),
          el("select", { "aria-label": r.faction + " standing", onchange: (e) => { state.reps[r.id] = Number(e.target.value); changed(); renderView(); } },
            REP_LEVELS.map((name, i) => el("option", { value: String(i), selected: i === cur }, name)))),
        r.unlocks.filter((u) => u.classes.some((c) => ids.indexOf(c) >= 0)).map((u) => {
          const ok = u.level > 0 && cur >= u.level;
          return el("div", { class: "unlock" + (ok ? " ok" : "") }, el("span", { class: "st", text: u.level ? REP_LEVELS[u.level] : "?" }),
            el("span", {}, (ok ? "✓ " : "") + u.what, el("span", { class: "faint", text: "  " + u.classes.map((c) => (classById(c) || {}).name || c).join(", ") })));
        }));
    });
  }

  // ---------- rendering: notes ----------
  function renderNotes() {
    const cls = currentClass();
    const notes = (EXTRAS.notes || {})[cls.id] || [];
    return [
      el("section", { class: "frame" }, el("h2", { text: cls.name + " notes" }),
        el("dl", { class: "notes" }, notes.map(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })]))),
      cls.sources.length ? el("section", { class: "frame sources" }, el("h2", { text: "Sources" }),
        el("ul", {}, cls.sources.map((s) => el("li", {}, el("a", { href: s[1], target: "_blank", rel: "noopener noreferrer", text: s[0] }))))) : null,
    ];
  }

  function renderView() {
    let nodes;
    if (ui.view === "dungeons") nodes = renderDungeons();
    else if (ui.view === "gear") nodes = renderGear();
    else if (ui.view === "t05") nodes = renderT05();
    else if (ui.view === "reps") nodes = renderReps();
    else if (ui.view === "notes") nodes = renderNotes();
    else nodes = renderList();
    $("view-body").replaceChildren(...[].concat(nodes).filter(Boolean));
    refreshTooltips();
  }
  function renderAll() {
    if (!DATA) return;
    renderTabs();
    renderControls();
    renderNextUp();
    renderSummary();
    renderView();
  }

  // ---------- keyboard ----------
  function onKey(e) {
    const tag = (e.target && e.target.tagName) || "";
    const typing = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
    if (e.key === "Escape") {
      if (!$("help").hidden) { $("help").hidden = true; return; }
      if (typing) e.target.blur();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "/") { e.preventDefault(); $("search").focus(); return; }
    if (e.key === "?") { $("help").hidden = !$("help").hidden; return; }
    const n = Number(e.key);
    if (n >= 1 && n <= VIEWS.length) { setView(VIEWS[n - 1][0]); return; }
    if (e.key === "[" || e.key === "]") {
      const i = DATA.classes.indexOf(currentClass());
      const next = DATA.classes[(i + (e.key === "]" ? 1 : DATA.classes.length - 1)) % DATA.classes.length];
      state.currentClass = next.id; ui.calcItem = null; changed(); renderAll(); return;
    }
    if (e.key === "g") {
      e.preventDefault();
      setView("gear");
      setTimeout(() => { const f = document.querySelector("[data-finder='calc']"); if (f) f.focus(); }, 0);
    }
  }

  // ---------- boot ----------
  async function boot() {
    state = loadLocal();
    if (state.view && VIEWS.some((v) => v[0] === state.view)) ui.view = state.view;
    try {
      DATA = await loadData();
    } catch (e) {
      $("view-body").replaceChildren(el("div", { class: "frame empty", text: "Couldn't load the gear data. Try reloading." }));
      setSync("error", "Couldn't load data");
      return;
    }
    if (!DATA.classes.some((c) => c.id === state.currentClass)) state.currentClass = DATA.classes[0].id;
    renderAll();
    setupTooltips();
    loadItemDb();

    $("search").addEventListener("input", (e) => { ui.search = e.target.value.trim().toLowerCase(); renderView(); });
    $("hide-collected").addEventListener("change", (e) => { classState(currentClass().id).hideCollected = e.target.checked; changed(); renderView(); });
    $("show-epics").addEventListener("change", (e) => { classState(currentClass().id).showEpics = e.target.checked; changed(); renderAll(); });
    $("only-reachable").addEventListener("change", (e) => { classState(currentClass().id).onlyReachable = e.target.checked; changed(); renderView(); });
    $("max-level").addEventListener("input", (e) => {
      const n = parseInt(e.target.value, 10);
      classState(currentClass().id).maxLevel = n >= 1 ? Math.min(n, 60) : 0;
      changed(); renderNextUp(); renderView();
    });
    $("help-btn").addEventListener("click", () => { $("help").hidden = !$("help").hidden; });
    $("help").addEventListener("click", (e) => { if (e.target === $("help")) $("help").hidden = true; });
    document.addEventListener("keydown", onKey);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });

    setSync("pending", "Connecting…");
    await pull();
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
