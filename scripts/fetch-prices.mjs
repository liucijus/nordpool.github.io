// Fetches recent Nord Pool day-ahead prices for Lithuania (15-min resolution)
// and writes public/data/prices.json for the live view.
// Run: node scripts/fetch-prices.mjs   (Node 18+, no dependencies)

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchPrices } from "./elering.mjs";

const AREA = "lt";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../public/data/prices.json");

const DAY = 24 * 3600 * 1000;
const now = Date.now();
// Wide window: from 2 days ago up to 2 days ahead. Covers "yesterday",
// "today" and "tomorrow" in Vilnius time regardless of DST.
const start = new Date(Math.floor((now - 2 * DAY) / DAY) * DAY);
const end = new Date(Math.ceil((now + 2 * DAY) / DAY) * DAY);

const prices = await fetchPrices(AREA, start, end);
if (!prices.length) {
  console.error("No prices returned");
  process.exit(1);
}

const out = {
  source: "Nord Pool day-ahead via Elering dashboard API",
  area: AREA.toUpperCase(),
  unit: "EUR/MWh",
  resolutionMinutes: 15,
  updated: new Date().toISOString(),
  prices,
};

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(out));
const last = new Date(prices.at(-1).t * 1000).toISOString();
console.log(`Wrote ${prices.length} slots to ${OUT} (last slot starts ${last})`);
