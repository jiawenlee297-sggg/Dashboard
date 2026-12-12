# KRW rates dashboard

Data is pulled by the **Refresh data** GitHub Action (Actions tab, Run workflow) into `data/krw.json`; `index.html` renders it.

Optional secrets: `ECOS_API_KEY` (free Bank of Korea ECOS key, full KTB curve). Your own IRS/CCS history can go in `data/manual/irs_ccs.csv` (columns: date,IRS1Y,IRS2Y,...,CCS5Y,...).
