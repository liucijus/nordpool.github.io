// Minimal client for Elering's Nord Pool price API.
const API = "https://dashboard.elering.ee/api/nps/price";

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

/**
 * Prices for one area between two Date objects.
 * Returns [{ t: unix seconds (slot start, UTC), p: EUR/MWh }] sorted by t.
 */
export async function fetchPrices(area, start, end) {
  const url = `${API}?start=${start.toISOString()}&end=${end.toISOString()}`;
  console.log(`Fetching ${url}`);
  const json = await fetchWithRetry(url);
  const rows = json?.data?.[area];
  if (!json?.success || !Array.isArray(rows)) {
    throw new Error("Unexpected response: " + JSON.stringify(json).slice(0, 500));
  }
  return rows
    .filter((r) => Number.isFinite(r.timestamp) && Number.isFinite(r.price))
    .map((r) => ({ t: r.timestamp, p: r.price }))
    .sort((a, b) => a.t - b.t);
}
