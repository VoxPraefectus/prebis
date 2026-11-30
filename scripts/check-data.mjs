// Validates the class data in public/data and the curated extras.
//   npm run check
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const SLOT_ORDER = [
  "Head", "Neck", "Shoulders", "Back", "Chest", "Wrists", "Hands", "Waist", "Legs", "Feet",
  "Ring", "Trinket", "Two-hand", "Staff", "Main hand", "Off hand", "Shield", "Wand", "Relic",
];
const TIERS = ["Best", "Realistic", "Alt", "Hand-in"];
const COLUMNS = ["slot", "item", "picks", "source", "type", "available", "notes", "skill"];

const slug = (s) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const errors = [];
const { order } = JSON.parse(read("public/data/classes.json"));
const classes = order.map((cid) => {
  const raw = JSON.parse(read(`public/data/classes/${cid}.json`));
  const where = (msg) => errors.push(`${cid}: ${msg}`);
  if (raw.id !== cid) where(`id "${raw.id}" doesn't match file name`);
  if (!/^#[0-9a-f]{6}$/i.test(raw.color || "")) where("color must be #rrggbb");
  if (JSON.stringify(raw.columns) !== JSON.stringify(COLUMNS)) where(`columns must be ${COLUMNS.join(", ")}`);
  const specIds = new Set((raw.specs || []).map((s) => s.id));
  if (!specIds.size) where("needs at least one spec");
  const seen = new Set();
  const items = (raw.items || []).map((row, i) => {
    const [slot, name, picks, source, type, available, notes, skill] = row;
    const at = `item ${i + 1} (${name})`;
    if (row.length !== COLUMNS.length && row.length !== COLUMNS.length - 1) where(`${at}: expected ${COLUMNS.length} columns (skill may be left off)`);
    if (!SLOT_ORDER.includes(slot)) where(`${at}: unknown slot "${slot}"`);
    if (!picks || typeof picks !== "object" || !Object.keys(picks).length) where(`${at}: picks must name at least one spec`);
    for (const [sid, tier] of Object.entries(picks || {})) {
      if (!specIds.has(sid)) where(`${at}: unknown spec "${sid}"`);
      if (!TIERS.includes(tier)) where(`${at}: unknown tier "${tier}"`);
    }
    const id = slug(name);
    if (seen.has(id)) where(`${at}: duplicate item`);
    seen.add(id);
    return { id, slot, name, picks, source, type, available: String(available ?? ""), notes: notes || "", skill: skill || "" };
  });
  return {
    id: raw.id, name: raw.name, color: raw.color, faction: raw.faction, specs: raw.specs,
    items, info: raw.info || [], sources: raw.sources || [],
  };
});

// Extras must point at real classes, specs and items.
const extras = JSON.parse(read("public/data/extras.json"));
const byId = Object.fromEntries(classes.map((c) => [c.id, c]));
const allNames = new Set(classes.flatMap((c) => c.items.map((i) => i.name)));
for (const [cid, specs] of Object.entries(extras.weights || {})) {
  if (!byId[cid]) { errors.push(`extras.weights: unknown class ${cid}`); continue; }
  for (const sid of Object.keys(specs)) if (!byId[cid].specs.some((s) => s.id === sid)) errors.push(`extras.weights.${cid}: unknown spec ${sid}`);
}
for (const [cid, list] of Object.entries(extras.choices || {})) {
  const names = new Set((byId[cid] ? byId[cid].items : []).map((i) => i.name));
  for (const c of list) {
    if (!c.options.includes(c.pick)) errors.push(`extras.choices.${cid}: pick "${c.pick}" isn't one of the options`);
    if (!names.has(c.pick)) errors.push(`extras.choices.${cid}: pick "${c.pick}" isn't on the ${cid} list`);
  }
}
for (const name of Object.keys(extras.chains || {})) if (!allNames.has(name)) errors.push(`extras.chains: "${name}" isn't on any list`);
for (const cid of Object.keys(extras.notes || {})) if (!byId[cid]) errors.push(`extras.notes: unknown class ${cid}`);

if (errors.length) {
  console.error("Data errors:\n  " + errors.join("\n  "));
  process.exit(1);
}
console.log("Data OK: " + classes.map((c) => `${c.name} ${c.items.length} items`).join(", "));

