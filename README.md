# Rates dashboards

Published with GitHub Pages: `index.html` is a landing page linking `krw.html` (KRW) and `sgd.html` (SGD).

The **Refresh data** action fetches data, commits it, and redeploys the site. It runs on weekdays at 07:30 and 17:30 Singapore time, on any push to main that changes a page, and on demand (Actions tab, Run workflow). One-time setup: Settings > Pages > Source: GitHub Actions.

## KRW

Data is pulled by the **Refresh data** GitHub Action (Actions tab, Run workflow) into `data/krw.json`; `krw.html` renders it.

Optional secrets: `ECOS_API_KEY` (free Bank of Korea ECOS key, full KTB curve). Your own IRS/CCS history can go in `data/manual/irs_ccs.csv` (columns: date,IRS1Y,IRS2Y,...,CCS5Y,...).

## SGD

`sgd.html` renders `data/sgd.json`, written by `scripts/fetch_sgd.py` in the same Refresh data action. Sources: MAS statistics (SGS benchmark yields, SORA and compounded SORA), NY Fed (SOFR and averages), US Treasury par curve, Yahoo (USDSGD, STI, FX crosses for an S$NEER proxy), Google News RSS.

No free source carries SORA OIS, USD SOFR OIS or USDSGD forward points. Paste them in the page, or commit `data/manual/sgd_swaps.csv` (columns: date,OIS2Y,OIS5Y,OIS10Y,USOIS2Y,USOIS5Y,FWDPTS3M,FWDPTS12M,... rates in %, forward points in pips).
