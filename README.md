# Pre-BiS Ledger

WoW Forever pre-BiS checklist, dungeon planner and gear calculator for Paladin, Mage and Druid.
Runs as a Cloudflare Worker on `prebis.vox-administratus.net`, behind Cloudflare Access.

## Branches and deploys

- `main` is production. Cloudflare Workers Builds deploys every push to `main`.
- `test` is for work in progress. Pushes there are built and tested but not deployed.
  Merge `test` into `main` (pull request) to ship.
- GitHub Actions runs `npm test` on both branches and on pull requests.

## Layout

```
public/                 served as static assets (only allow-listed paths are reachable)
  index.html app.js app.css favicon.svg
  data/classes.json     class order
  data/classes/<id>.json  one file per class: specs + item rows
  data/extras.json      stat weights, quest picks, chain warnings, reps, T0.5 stages, notes
src/worker.js           routing, security headers, Access JWT check, sync API, item database
scripts/check-data.mjs  validates the data files
scripts/test-worker.mjs Worker tests (assets, Access JWT, sync, tooltip parser)
wrangler.jsonc          the whole Worker config: domain, bindings, vars
```

## Local development

```
npm install
npm test          # data check + Worker tests
npm run dev       # wrangler dev on http://localhost:8787 (sync is refused without an Access token)
```

## Data

Item rows in `public/data/classes/<id>.json` are
`[slot, item, picks, source, type, available, notes, skill]`:

- `picks`: `{ "<specId>": "Best" | "Realistic" | "Alt" | "Hand-in" }`
- `available`: earliest level, e.g. `"52"`, `"48–53"`, `"~57"` (rough), `"51 (req 42)"`, `"Check"`.
  The level filter reads `req N` first, otherwise the first number.
- `type`: `"World epic BoE"` rows only show when the class's "World-drop epics" toggle is on;
  `"T0.5 quest"` rows get the T0.5 chain warning and appear on the T0.5 tab.
- Tick IDs come from item names, so renaming an item un-ticks it.

To add a class: add `public/data/classes/<id>.json`, add the id to `public/data/classes.json`,
add weights/notes to `extras.json` if wanted, then `npm test`.

## Item stats

- `/data/itemdb.json` is built by the Worker from a pinned commit of the
  [WoWSims Forever database](https://github.com/wowsims/forever) (`ITEMDB_COMMIT` and `ITEMDB_SHA256`
  in `src/worker.js`). It's hash-checked, compacted and cached in the `ITEM_CACHE` KV namespace.
  To update it, bump both constants; the first page load after deploy rebuilds it.
- Items WoWSims doesn't have (some are hidden from the game data) can be added in the Gear tab by
  pasting their Wowhead link. `/api/item?id=N` reads Wowhead's Forever tooltip, converts % stats to
  Forever ratings and caches the result for a week.

## Sync

`/api/state` stores each login's state in the `PREBIS_STATE` KV namespace under `state:v1:<email>`.
The email is only trusted after the Access JWT is verified (RS256, team certs, `aud`, `iss`, `exp`, `nbf`).
The server keeps only known fields with bounded sizes; see `sanitize()`.
