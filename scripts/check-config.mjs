// Validates public/config.json and prints the resolved tariff history.
// Run: node scripts/check-config.mjs   (exits 1 on problems; used in CI)

import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePeriods, toSettings, validateConfig } from "../public/tariffs.js";

const path = resolve(dirname(fileURLToPath(import.meta.url)), "../public/config.json");
const config = JSON.parse(await readFile(path, "utf8"));

const errs = validateConfig(config);
if (errs.length) {
  console.error("config.json problems:\n - " + errs.join("\n - "));
  process.exit(1);
}

const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Vilnius" });
console.table(resolvePeriods(config).map((p) => {
  const s = toSettings(p);
  return {
    validFrom: p.validFrom,
    active: p.validFrom <= today ? "" : "future",
    vat: s.vat,
    margin: s.supplierMargin,
    marginInclVat: s.supplierMarginIncludesVat,
    billing: s.billing,
    dist: s.distMode === "one-zone" ? `one-zone ${s.oneZone.toFixed(7)}` : `day ${s.day} / night ${s.night}`,
  };
}));
console.log("config.json OK");
