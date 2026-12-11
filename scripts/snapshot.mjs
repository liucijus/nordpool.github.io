// Keeps a permanent archive of daily Nord Pool LT prices, one JSON file per month:
//   <dir>/YYYY-MM.json  { month, unit, days: { "YYYY-MM-DD": [{t, p}, ...] } }
//   <dir>/index.json    { updated, firstDay, lastDay, dayCount, months: [...] }
// Only complete days (all 15-min slots of the Vilnius day) are stored; a stored
// day is never rewritten. Missing days from the first tariff date (or
// HISTORY_FROM) up to tomorrow are fetched, so the first run backfills.
//
// Run: node scripts/snapshot.mjs [dir]     (default dir: public/history)

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPrices } from "./elering.mjs";
import { local, addDays, dayStartUtc, slotsInDay } from "../public/time.js";

const AREA = "lt";
const MAX_DAYS_PER_REQUEST = 31;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = resolve(process.argv[2] || join(root, "public/history"));

const readJson = async (path, fallback) => {
  try { return JSON.parse(await readFile(path, "utf8")); } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
};

const config = await readJson(join(root, "public/config.json"), {});
const firstTariff = (config.tariffs || []).map((p) => p.validFrom).sort()[0];
const from = process.env.HISTORY_FROM || firstTariff;
if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "")) throw new Error("No start date: set HISTORY_FROM or add tariffs to config.json");

const today = local(Date.now() / 1000).dateKey;
const until = addDays(today, 1);

// Load existing month files covering the range.
const months = new Map(); // "YYYY-MM" -> month object
const monthOf = (k) => k.slice(0, 7);
for (let k = from; k <= until; k = addDays(k, 1)) {
  const m = monthOf(k);
  if (!months.has(m)) months.set(m, await readJson(join(dir, `${m}.json`), { month: m, unit: "EUR/MWh", days: {} }));
}
const has = (k) => !!months.get(monthOf(k))?.days[k];

// Which days are missing? Group them into contiguous runs for fetching.
const runs = [];
for (let k = from; k <= until; k = addDays(k, 1)) {
  if (has(k)) continue;
  const last = runs.at(-1);
  if (last && addDays(last.to, 1) === k && runs.at(-1).n < MAX_DAYS_PER_REQUEST) { last.to = k; last.n++; }
  else runs.push({ from: k, to: k, n: 1 });
}

const changed = new Set();
const added = [];
for (const run of runs) {
  const start = new Date(dayStartUtc(run.from) * 1000);
  const end = new Date((dayStartUtc(addDays(run.to, 1)) - 1) * 1000);
  const rows = await fetchPrices(AREA, start, end);
  const byDay = new Map();
  for (const r of rows) {
    const k = local(r.t).dateKey;
    if (k < run.from || k > run.to) continue;
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(r);
  }
  for (const [k, slots] of byDay) {
    const expected = slotsInDay(k);
    // Accept full 15-min days, or full hourly days (pre-Oct-2025 data).
    if (slots.length !== expected && slots.length !== expected / 4) {
      console.log(`  ${k}: ${slots.length}/${expected} slots – incomplete, skipping`);
      continue;
    }
    months.get(monthOf(k)).days[k] = slots;
    changed.add(monthOf(k));
    added.push(k);
  }
}

await mkdir(dir, { recursive: true });
for (const m of changed) {
  const mo = months.get(m);
  mo.days = Object.fromEntries(Object.entries(mo.days).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(join(dir, `${m}.json`), JSON.stringify(mo));
}

// Rebuild the index from all month files present (including ones outside the range).
const index = await readJson(join(dir, "index.json"), null) || { months: [] };
const indexExists = !!index.updated;
const allMonths = new Set([...index.months, ...[...months].filter(([, mo]) => Object.keys(mo.days).length).map(([m]) => m)]);
let dayCount = 0, firstDay = null, lastDay = null;
for (const m of [...allMonths].sort()) {
  const mo = months.get(m) || (await readJson(join(dir, `${m}.json`), { days: {} }));
  const keys = Object.keys(mo.days).sort();
  dayCount += keys.length;
  if (keys.length) { firstDay ??= keys[0]; lastDay = keys.at(-1); }
}
const newIndex = { updated: new Date().toISOString(), area: AREA.toUpperCase(), firstDay, lastDay, dayCount, months: [...allMonths].sort() };
// Only touch index.json when something changed, so unchanged runs make no commit.
if (added.length || !indexExists) await writeFile(join(dir, "index.json"), JSON.stringify(newIndex, null, 2) + "\n");

console.log(added.length
  ? `Added ${added.length} day(s): ${added.length > 6 ? `${added[0]} … ${added.at(-1)}` : added.join(", ")}`
  : "No new complete days.");
console.log(`Archive: ${dayCount} days, ${firstDay} → ${lastDay}, ${allMonths.size} month file(s) in ${dir}`);
