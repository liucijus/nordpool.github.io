// Tariff history: config.json holds a list of periods, each with a `validFrom`
// date (Vilnius local, YYYY-MM-DD). A period only needs the fields that changed;
// everything else is inherited from the previous period. Shared by the page
// (app.js) and the CI check (scripts/check-config.mjs).

const META_KEYS = new Set(["validFrom", "source"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (k.startsWith("_")) continue;
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : structuredClone(v);
  }
  return out;
}

// A fee is either a number or an object of named components that are summed
// (e.g. { "transmission": 0.11132, "viap": -0.0005324, "sppd": 0.0002693 }).
export function feeValue(fee) {
  if (typeof fee === "number") return fee;
  if (isObj(fee)) return Object.entries(fee).filter(([k]) => !k.startsWith("_")).reduce((a, [, v]) => a + (+v || 0), 0);
  return 0;
}

/** Named parts of a fee: [{ key, value }]. A plain number is a single unnamed part. */
export function feeComponents(fee) {
  if (isObj(fee)) return Object.entries(fee).filter(([k]) => !k.startsWith("_")).map(([key, v]) => ({ key, value: +v || 0 }));
  return [{ key: null, value: +fee || 0 }];
}

/** Returns periods sorted by date, each fully resolved (inherited fields filled in). */
export function resolvePeriods(config) {
  const list = [...(config.tariffs || [])].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  const resolved = [];
  let acc = { twoZoneSchedule: config.twoZoneSchedule };
  for (const p of list) {
    const patch = Object.fromEntries(Object.entries(p).filter(([k]) => !META_KEYS.has(k)));
    acc = deepMerge(acc, patch);
    resolved.push({ validFrom: p.validFrom, source: p.source || "", ...structuredClone(acc) });
  }
  return resolved;
}

/** The period in force on a given Vilnius date (YYYY-MM-DD), or null if before the first one. */
export function tariffFor(periods, dateKey) {
  let found = null;
  for (const p of periods) if (p.validFrom <= dateKey) found = p; else break;
  return found;
}

/** Flattens a resolved period into the numbers the price formula needs. */
export function toSettings(p) {
  const d = p.distribution || {};
  return {
    vat: +p.vat || 0,
    supplierMargin: +p.supplierMargin || 0,
    supplierMarginIncludesVat: !!p.supplierMarginIncludesVat,
    billing: p.billing || "15min",
    distMode: d.mode || "one-zone",
    oneZone: feeValue(d.oneZone),
    day: feeValue(d.day),
    night: feeValue(d.night),
    twoZoneSchedule: p.twoZoneSchedule,
  };
}

/** Returns a list of problems (empty = OK). */
export function validateConfig(config) {
  const errs = [];
  const list = config.tariffs;
  if (!Array.isArray(list) || !list.length) return ["config.tariffs must be a non-empty array"];
  const seen = new Set();
  list.forEach((p, i) => {
    if (!DATE_RE.test(p.validFrom || "")) errs.push(`tariffs[${i}]: validFrom must be YYYY-MM-DD, got ${JSON.stringify(p.validFrom)}`);
    if (seen.has(p.validFrom)) errs.push(`tariffs[${i}]: duplicate validFrom ${p.validFrom}`);
    seen.add(p.validFrom);
  });
  if (errs.length) return errs;
  const lv = config.priceLevels;
  if (lv && !(Number.isFinite(lv.cheapBelow) && Number.isFinite(lv.expensiveAbove) && lv.cheapBelow <= lv.expensiveAbove)) {
    errs.push("priceLevels: cheapBelow and expensiveAbove must be numbers (EUR/kWh) with cheapBelow <= expensiveAbove");
  }
  for (const p of resolvePeriods(config)) {
    const s = toSettings(p);
    const where = `period from ${p.validFrom}`;
    if (!(s.vat >= 0 && s.vat < 1)) errs.push(`${where}: vat must be a fraction like 0.21`);
    if (!["15min", "hourly"].includes(s.billing)) errs.push(`${where}: billing must be "15min" or "hourly"`);
    if (!["one-zone", "two-zone"].includes(s.distMode)) errs.push(`${where}: distribution.mode must be "one-zone" or "two-zone"`);
    if (s.distMode === "two-zone" && !s.twoZoneSchedule) errs.push(`${where}: two-zone needs twoZoneSchedule`);
    for (const k of ["supplierMargin", "oneZone", "day", "night"]) {
      if (!Number.isFinite(s[k]) || Math.abs(s[k]) > 2) errs.push(`${where}: ${k} looks wrong (${s[k]} €/kWh)`);
    }
  }
  return errs;
}
