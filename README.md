# Nord Pool LT price watcher

A static site showing the Lithuanian Nord Pool day-ahead price in 15-minute
slots. It applies a supplier margin (for example an Ignitis exchange-price
plan), ESO distribution fees and VAT to show the final per-kWh price.

- **Data:** the Elering public API (`dashboard.elering.ee/api/nps/price`). It's free
  and needs no key. It sends no CORS headers, so the browser can't call it directly.
  A GitHub Actions job fetches it instead.
- **Hosting:** GitHub Pages, deployed by `.github/workflows/deploy.yml`. The job runs
  every 20 minutes from 11:00 to 14:59 UTC, when the next day's prices appear,
  and every 3 hours otherwise. It also runs on every push and can be started by hand.

## Setup

1. Create a GitHub repo and push this folder to `main`.
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Under **Actions**, run "Update prices & deploy site" once, or just push.
4. Edit `public/config.json` with your tariffs. This sets the defaults for everyone;
   each visitor can also override them in the page's Settings panel.

| Setting | Meaning |
|---|---|
| `supplierMargin` | Ignitis margin, €/kWh. Excludes VAT unless `supplierMarginIncludesVat` is true |
| `distribution.mode` | `one-zone` or `two-zone` |
| `distribution.oneZone` / `day` / `night` | ESO fees, €/kWh **incl. VAT** |
| `billing` | `15min`, or `hourly` if your plan bills on the hourly average |
| `twoZoneSchedule` | Hours when the day rate applies (winter 7–23, summer 8–24, weekends at night rate) |

Formula: `(NordPool €/MWh ÷ 1000 + margin) × (1 + VAT) + distribution fee`.
Fixed monthly fees are not included.

## Local development

```sh
node scripts/fetch-prices.mjs      # writes public/data/prices.json
python3 -m http.server -d public 8000
```

Note: GitHub disables scheduled workflows after 60 days with no repo activity.
Re-enable them from the Actions tab if that happens.
