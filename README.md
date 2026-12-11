# Nord Pool LT price watcher

A static site showing the Lithuanian Nord Pool day-ahead price in 15-minute
slots. It applies a supplier margin (for example an Ignitis exchange-price
plan), ESO distribution fees and VAT to show the final per-kWh price.

- **Data:** the Elering public API (`dashboard.elering.ee/api/nps/price`). It's free
  and needs no key. It sends no CORS headers, so the browser can't call it directly.
  A GitHub Actions job fetches it instead.
- **Hosting:** GitHub Pages, deployed by `.github/workflows/deploy.yml`. The job runs
  at **13:50 Vilnius time**, with a **14:30 fallback** that exits early if tomorrow's prices are
  already archived (Nord Pool publishes around 13:45; the schedule uses `timezone: Europe/Vilnius`,
  so DST is handled). No other runs: if tomorrow's prices
  are still missing at 15:30 (`updates.warnAfter` in `config.json`), the page shows a warning
  with a link to run the workflow manually. It also runs on every push and can be started by hand.

## Setup

1. Create a GitHub repo and push this folder to `main`.
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Under **Actions**, run "Update prices & deploy site" once, or just push.
4. Keep `public/config.json` up to date (see below).

## Tariff history (`public/config.json`)

Tariffs are a list of **periods**. Each 15-minute slot is priced with the period
in force on its Vilnius date, so past days keep their old prices when tariffs change.

- Each period has `validFrom` (`YYYY-MM-DD`) and only the fields that **changed**.
  Everything else carries over from the previous period.
- Don't edit or delete past periods. Add a new one, even ahead of time.
  Upcoming periods are marked "upcoming" on the page and take effect automatically.
- A fee can be a number or an object of components that are summed, so one
  component can change without repeating the others.
- `source` is free text recording where the numbers came from.

Example: ESO's 2027 transmission price changes, and later the Ignitis margin changes:

```json
"tariffs": [
  { "validFrom": "2026-01-01", "source": "...", "vat": 0.21, "billing": "15min",
    "supplierMargin": 0.02488, "supplierMarginIncludesVat": true,
    "distribution": { "mode": "one-zone",
      "oneZone": { "transmission": 0.11132, "viap": -0.0005324, "sppd": 0.0002693 } } },
  { "validFrom": "2027-01-01", "source": "ESO 2027 tariffs",
    "distribution": { "oneZone": { "transmission": 0.1180 } } },
  { "validFrom": "2027-04-01", "source": "Ignitis notice", "supplierMargin": 0.0270 }
]
```

| Field | Meaning |
|---|---|
| `supplierMargin` | Ignitis supply price, €/kWh. Excludes VAT unless `supplierMarginIncludesVat` is true |
| `distribution.mode` | `one-zone` or `two-zone` |
| `distribution.oneZone` / `day` / `night` | ESO fees, €/kWh **incl. VAT** (a number or components) |
| `vat` | VAT rate, e.g. `0.21` |
| `billing` | `15min`, or `hourly` if the plan bills on the hourly average |
| `twoZoneSchedule` | Hours when the day rate applies (top level, can be overridden per period) |

`priceLevels` (top level) sets the chart colours: a slot is **green** when the raw Nord
Pool price is below `cheapBelow` and **red** above `expensiveAbove` (€/kWh, before VAT and
fees; defaults are 0.10 and 0.30).

Run `node scripts/check-config.mjs` to validate the file and see the resolved
periods. CI runs the same check and won't deploy a broken config.

Formula: `NordPool €/MWh ÷ 1000 × (1 + VAT) + margin (incl. VAT) + distribution fees (incl. VAT)`.
Fixed monthly fees are not included. The page's "Custom tariffs" panel is a
browser-only override that applies to all dates. It's for trying other plans.

## Price history (`data` branch)

Each workflow run calls `scripts/snapshot.mjs`, which saves every **complete** Vilnius
day of Nord Pool LT prices into a permanent archive:

- It's stored on a separate **`data` branch** (`history/YYYY-MM.json`, about 80 KB per month,
  plus `history/index.json`), so bot commits never touch `main`. The branch is created
  automatically on the first run.
- The first run backfills everything since the first tariff's `validFrom`
  (override with the `HISTORY_FROM` env var). Later runs add only new days. Stored days
  are never rewritten, and a run with nothing new makes no commit.
- Only raw prices are archived. The page applies the tariff that was valid on each
  date, so fixing or adding a tariff period recalculates history correctly.
- The page's **History** section shows daily averages per month and the 15-minute
  chart of any day. Link to a specific day with `?day=YYYY-MM-DD`.

## Install as an app (PWA)

The site is an installable PWA. On Android/Chrome use **Install app** (or menu → *Add to Home
screen*). On iPhone use Safari → Share → *Add to Home Screen*. A service worker (`public/sw.js`)
always tries the network first and falls back to the last loaded prices when offline.
After changing the list of core files, bump `CACHE` in `sw.js`.

## Local development

```sh
node scripts/fetch-prices.mjs      # writes public/data/prices.json
node scripts/snapshot.mjs          # builds/updates the archive in public/history (backfills on first run)
python3 -m http.server -d public 8000
```

Note: GitHub disables scheduled workflows after 60 days with no repo activity.
Re-enable them from the Actions tab if that happens.
