// Fetches Nord Pool day-ahead prices for Lithuania (15-min resolution)
// from Elering's public API and writes public/data/prices.json.
// Run: node scripts/fetch-prices.mjs   (Node 18+, no dependencies)

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const AREA = "lt";
const API = "https://dashboard.elering.ee/api/nps/price";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../public/data/prices.json");

const DAY = 24 * 3600 * 1000;
const now = Date.now();
// Wide window: from 2 days ago up to 2 days ahead. Covers "yesterday",
// "today" and "tomorrow" in Vilnius time regardless of DST.
const start = new Date(Math.floor((now - 2 * DAY) / DAY) * DAY);
const end = new Date(Math.ceil((now + 2 * DAY) / DAY) * DAY);

async function fetchWithRetry(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= tries) throw err;
      console.warn(`Attempt ${i} failed (${err.message}), retrying…`);
      await new Promise((r) => setTimeout(r, 5000 * i));
    }
  }
}

const url = `${API}?start=${start.toISOString()}&end=${end.toISOString()}`;
console.log(`Fetching ${url}`);
const json = await fetchWithRetry(url);

const rows = json?.data?.[AREA];
if (!json?.success || !Array.isArray(rows) || rows.length === 0) {
  console.error("Unexpected response:", JSON.stringify(json).slice(0, 500));
  process.exit(1);
}

const prices = rows
  .filter((r) => Number.isFinite(r.timestamp) && Number.isFinite(r.price))
  .map((r) => ({ t: r.timestamp, p: r.price })) // t: unix seconds UTC (slot start), p: EUR/MWh
  .sort((a, b) => a.t - b.t);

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
