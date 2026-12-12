# Rates dashboards

Published with GitHub Pages: `index.html` is a landing page linking `krw.html` (KRW) and `sgd.html` (SGD).

The **Refresh data** action fetches data, commits it, and redeploys the site. It runs on weekdays at 07:30 and 17:30 Singapore time, on any push to main that changes a page, and on demand (Actions tab, Run workflow). One-time setup: Settings > Pages > Source: GitHub Actions.

## KRW

Data is pulled by the **Refresh data** GitHub Action (Actions tab, Run workflow) into `data/krw.json`; `krw.html` renders it.

Optional secrets: `ECOS_API_KEY` (free Bank of Korea ECOS key, full KTB curve). Your own IRS/CCS history can go in `data/manual/irs_ccs.csv` (columns: date,IRS1Y,IRS2Y,...,CCS5Y,...).

## SGD

`sgd.html` renders `data/sgd.json`, written by `scripts/fetch_sgd.py` in the same Refresh data action. Sources: MAS statistics (SGS benchmark yields, SORA and compounded SORA), NY Fed (SOFR and averages), US Treasury par curve, Yahoo (USDSGD, STI, FX crosses for an S$NEER proxy), Google News RSS.

No free source carries SORA OIS, USD SOFR OIS or USDSGD forward points. Paste them in the page, or commit `data/manual/sgd_swaps.csv` (columns: date,OIS2Y,OIS5Y,OIS10Y,USOIS2Y,USOIS5Y,FWDPTS3M,FWDPTS12M,... rates in %, forward points in pips).

## Spread lab, lookback and trade ideas

Both pages load `lab.js`, which runs entirely in the browser on the published JSON:

- **Lookback** (header): 1M to 3Y, All, or custom from/to dates. Mean, SD bands, z-score and percentile in the signal table, the lab, the correlation matrix and the betas all recompute for that window. Z-scores always score today's level against the chosen window, so a past date range answers "how stretched is this versus that regime".
- **Spread lab**: a curve matrix (every tenor pair, coloured by z-score, level, percentile, 1W change or half-life), the most stretched flies, and a builder for any spread, fly, cross-instrument or custom-weight combination of rate series, including pasted IRS/CCS/OIS. Saved spreads live in the browser's local storage.
- **Trade ideas**: every tenor pair and fly on each curve, same-tenor cross-instrument spreads and your saved spreads are backtested with a rolling z-score mean-reversion rule (window, entry, exit, stop, max hold and cost are adjustable). Ideas are live or near-entry spreads with a profitable backtest, de-duplicated by correlation, each with rationale, roll-down, level beta and a plan.

## Refresh from the page

The Refresh button reloads the latest published data. To start a fresh pull from the page, create a fine-grained GitHub token limited to this repository with **Actions: Read and write** only, and paste it in the Refresh dialog. It is stored in that browser's local storage, never in the page or the repo; the page then dispatches the Refresh data workflow, follows the run and reloads when GitHub Pages serves the new file (about 2 to 3 minutes).
