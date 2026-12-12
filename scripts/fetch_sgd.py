"""Fetch free public SGD rates data (+ USD SOFR / UST linkage) and news into data/sgd.json.

Run by the "Refresh data" GitHub Action (manual trigger only), next to the KRW fetcher.
Sources (no keys needed):
  MAS statistics  - SGS benchmark yields (daily), SORA and compounded SORA
  NY Fed          - SOFR, SOFR 30/90/180-day averages
  US Treasury     - daily par yield curve
  Yahoo Finance   - USDSGD, STI, FX crosses for an S$NEER proxy
  Google News RSS - headlines
Optional: data/manual/sgd_swaps.csv for SORA OIS, USD SOFR OIS and USDSGD forward points.
"""
import csv, datetime as dt, email.utils, html, io, json, math, os, re, time, traceback
import urllib.parse, xml.etree.ElementTree as ET
import requests

ROOT = os.path.join(os.path.dirname(__file__), "..")
OUT = os.path.join(ROOT, "data", "sgd.json")
MANUAL = os.path.join(ROOT, "data", "manual", "sgd_swaps.csv")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
TODAY = dt.date.today()
START = TODAY - dt.timedelta(days=int(os.environ.get("HISTORY_DAYS", "1100")))
log, series = [], {}
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}


def note(src, ok, msg):
    log.append({"source": src, "ok": ok, "msg": str(msg)[:400]})
    print(("OK  " if ok else "ERR ") + src + ": " + str(msg)[:400], flush=True)


def put(key, label, unit, source, kind, pts):
    pts = sorted({d: v for d, v in pts if v is not None and d >= START.isoformat()}.items())
    if len(pts) < 5:
        raise ValueError(f"only {len(pts)} points")
    series[key] = {"label": label, "unit": unit, "source": source, "kind": kind,
                   "data": [[d, round(float(v), 5)] for d, v in pts]}
    note(f"{key} <- {source}", True, f"{len(pts)} pts, last {pts[-1]}")


def attempt(name, fn):
    try:
        fn()
    except Exception as e:
        note(name, False, f"{type(e).__name__}: {e}")
        traceback.print_exc()


def num(x):
    x = (x or "").strip()
    try:
        return float(x)
    except ValueError:
        return None

# ---------------------------------------------------------------- MAS statistics (ASP.NET forms, CSV download)
P = "ctl00$ContentPlaceHolder1$"


def form_state(h):
    d = {}
    for m in re.finditer(r'<input[^>]*type="hidden"[^>]*>', h):
        n, v = re.search(r'name="([^"]+)"', m.group(0)), re.search(r'value="([^"]*)"', m.group(0))
        if n:
            d[n.group(1)] = html.unescape(v.group(1)) if v else ""
    for m in re.finditer(r'<select name="([^"]+)"[^>]*>(.*?)</select>', h, re.S):
        s = re.search(r'<option selected="selected" value="([^"]*)"', m.group(2))
        if s:
            d[m.group(1)] = s.group(1)
    return d


def mas_sections(text):
    """MAS CSVs: repeated header rows, then rows 'YYYY,Mon,DD,v1,...' with year/month carried forward."""
    out, hdr, y, mo = {}, None, None, None
    for row in csv.reader(io.StringIO(text)):
        if len(row) < 4:
            continue
        if not row[2].strip().isdigit():
            if any(c.strip() and num(c) is None for c in row[3:]):
                hdr = row   # a header row (first cell may be blank)
            continue
        if hdr is None:
            continue
        if row[0].strip():
            y = int(row[0][:4])
        if row[1].strip():
            mo = MONTHS.get(row[1].strip()[:3])
        if not (y and mo):
            continue
        d = dt.date(y, mo, int(row[2])).isoformat()
        for name, v in zip(hdr[3:], row[3:]):
            val = num(v)
            if name and val is not None:
                out.setdefault(name.strip(), []).append((d, val))
    return out


def mas_period(d):
    d.update({P + "StartYearDropDownList": str(START.year), P + "StartMonthDropDownList": str(START.month),
              P + "EndYearDropDownList": str(TODAY.year), P + "EndMonthDropDownList": str(TODAY.month)})


def mas_sgs():
    u = "https://eservices.mas.gov.sg/statistics/fdanet/BenchmarkPricesAndYields.aspx"
    s = requests.Session(); s.headers.update(UA)
    d = form_state(s.get(u, timeout=90).text)
    d.update({"__EVENTTARGET": P + "FrequencyDropDownList", "__EVENTARGUMENT": "", P + "FrequencyDropDownList": "D"})
    d = form_state(s.post(u, data=d, timeout=90).text)
    mas_period(d)
    d.update({"__EVENTTARGET": "", P + "FrequencyDropDownList": "D", P + "DownloadButton": "Download"})
    for k in ["SixMonthTreasuryBillYield", "OneYearTreasuryBillYield", "TwoYearBondYield", "FiveYearBondYield",
              "TenYearBondYield", "FifteenYearBondYield", "TwentyYearBondYield", "ThirtyYearBondYield", "FiftyYearBondYield"]:
        d[P + k + "CheckBox"] = "on"
    r = s.post(u, data=d, timeout=180)
    r.raise_for_status()
    if "csv" not in r.headers.get("content-type", ""):
        raise RuntimeError(f"unexpected {r.headers.get('content-type')}: {r.text[:200]}")
    secs = mas_sections(r.text)
    want = {"6-Month T-Bill": "SGS6M", "1-Year T-Bill": "SGS1Y", "2-Year Bond": "SGS2Y", "5-Year Bond": "SGS5Y",
            "10-Year Bond": "SGS10Y", "15-Year Bond": "SGS15Y", "20-Year Bond": "SGS20Y", "30-Year Bond": "SGS30Y",
            "50-Year Bond": "SGS50Y"}
    for name, pts in secs.items():
        for frag, key in want.items():
            if name.endswith(" " + frag + " Yield"):   # exact tenor: "15-Year" must not match "5-Year"
                lab = key.replace("SGS", "SGS ") + (" bill" if key in ("SGS6M", "SGS1Y") else "")
                attempt(f"mas {key}", lambda key=key, lab=lab, pts=pts: put(key, lab, "%",
                        "MAS: SGS benchmark issues, avg buying rates of dealers", "live", pts))


def mas_sora():
    u = "https://eservices.mas.gov.sg/statistics/dir/DomesticInterestRates.aspx"
    s = requests.Session(); s.headers.update(UA)
    d = form_state(s.get(u, timeout=90).text)
    mas_period(d)
    for i in [13, 14, 15, 16, 17]:
        d[P + f"ColumnsCheckBoxList${i}"] = "on"
    d[P + "Button2"] = "Download"
    r = s.post(u, data=d, timeout=180)
    r.raise_for_status()
    if "csv" not in r.headers.get("content-type", ""):
        raise RuntimeError(f"unexpected {r.headers.get('content-type')}: {r.text[:200]}")
    secs = mas_sections(r.text)
    for name, key, lab in [("SORA", "SORA", "SORA (overnight)"), ("Compound SORA - 1 month", "SORA1M", "Compounded SORA 1M"),
                           ("Compound SORA - 3 month", "SORA3M", "Compounded SORA 3M"),
                           ("Compound SORA - 6 month", "SORA6M", "Compounded SORA 6M")]:
        if name in secs:
            attempt(f"mas {key}", lambda key=key, lab=lab, name=name: put(key, lab, "%", "MAS: domestic interest rates (SORA value date)", "live", secs[name]))
        else:
            note(f"mas {key}", False, f"column '{name}' not in download; got {list(secs)}")

# ---------------------------------------------------------------- NY Fed SOFR
def nyfed():
    base = "https://markets.newyorkfed.org/api/rates/secured"
    p = {"startDate": START.isoformat(), "endDate": TODAY.isoformat()}
    rows = requests.get(f"{base}/sofr/search.json", params=p, timeout=60).json()["refRates"]
    put("SOFR", "SOFR (overnight)", "%", "NY Fed (SOFR)", "live", [(r["effectiveDate"], r["percentRate"]) for r in rows])
    rows = requests.get(f"{base}/sofrai/search.json", params=p, timeout=60).json()["refRates"]
    for fld, key, lab in [("average30day", "SOFR30", "SOFR 30D avg"), ("average90day", "SOFR90", "SOFR 90D avg"),
                          ("average180day", "SOFR180", "SOFR 180D avg")]:
        attempt(f"nyfed {key}", lambda fld=fld, key=key, lab=lab: put(key, lab, "%", "NY Fed (SOFR averages)", "live",
                [(r["effectiveDate"], r.get(fld)) for r in rows]))

# ---------------------------------------------------------------- US Treasury par curve
def treasury():
    cols = {"3 Mo": "UST3M", "1 Yr": "UST1Y", "2 Yr": "UST2Y", "5 Yr": "UST5Y", "10 Yr": "UST10Y", "20 Yr": "UST20Y", "30 Yr": "UST30Y"}
    acc = {k: [] for k in cols.values()}
    for y in range(START.year, TODAY.year + 1):
        u = (f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{y}/all"
             f"?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
        r = requests.get(u, headers=UA, timeout=60)
        r.raise_for_status()
        for row in csv.DictReader(io.StringIO(r.text)):
            m, d_, yy = row["Date"].split("/")
            d = f"{yy}-{m}-{d_}"
            for c, k in cols.items():
                v = num(row.get(c))
                if v is not None:
                    acc[k].append((d, v))
    for k, pts in acc.items():
        attempt(f"ust {k}", lambda k=k, pts=pts: put(k, k.replace("UST", "UST "), "%", "US Treasury par yield curve", "live", pts))

# ---------------------------------------------------------------- Yahoo
def yahoo(symbol):
    url = f"https://query2.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}"
    p = {"period1": int(time.mktime(START.timetuple())), "period2": int(time.time()), "interval": "1d"}
    r = requests.get(url, params=p, headers=UA, timeout=30)
    r.raise_for_status()
    res = r.json()["chart"]["result"][0]
    ts, cl = res["timestamp"], res["indicators"]["quote"][0]["close"]
    tz = res["meta"].get("gmtoffset", 0)
    return [(dt.datetime.utcfromtimestamp(t + tz).date().isoformat(), c) for t, c in zip(ts, cl) if c]

# Illustrative S$NEER proxy basket. MAS does not publish the basket or a daily S$NEER; these weights are
# rough trade-share guesses, so treat the level as a proxy and use it for direction / correlation only.
NEER_W = {"USD": .20, "CNY": .18, "MYR": .12, "EUR": .12, "JPY": .07, "IDR": .05, "TWD": .05, "KRW": .05,
          "AUD": .05, "THB": .04, "INR": .04, "HKD": .03}


def yahoo_all():
    for key, sym, label, unit in [("USDSGD", "SGD=X", "USDSGD", "SGD"), ("STI", "^STI", "STI", "index")]:
        attempt(f"yahoo {sym}", lambda key=key, sym=sym, label=label, unit=unit: put(key, label, unit, f"Yahoo Finance ({sym})", "live", yahoo(sym)))
    if "USDSGD" not in series:
        return
    def neer():
        usdsgd = dict(series["USDSGD"]["data"])
        legs = {"USD": {d: 1.0 for d in usdsgd}}
        for c in NEER_W:
            if c == "USD":
                continue
            try:
                legs[c] = dict(yahoo(f"{c}=X"))   # USDxxx
            except Exception as e:
                note(f"neer leg {c}", False, e)
        w = {c: NEER_W[c] for c in legs}
        tw = sum(w.values())
        dates = sorted(d for d in usdsgd if all(d in legs[c] for c in legs))
        base = None
        pts = []
        for d in dates:
            # xxx per SGD = USDxxx / USDSGD; higher = stronger SGD
            v = math.exp(sum(w[c] / tw * math.log(legs[c][d] / usdsgd[d]) for c in legs))
            base = base or v
            pts.append((d, 100 * v / base))
        put("NEER", "S$NEER proxy", "index", f"Proxy: geometric basket of {len(legs)} currencies vs SGD, illustrative weights, rebased to 100", "proxy", pts)
    attempt("neer proxy", neer)

# ---------------------------------------------------------------- manual swaps / forwards
def manual():
    if not os.path.exists(MANUAL):
        raise RuntimeError("no data/manual/sgd_swaps.csv")
    with open(MANUAL, newline="") as f:
        rows = list(csv.DictReader(f))
    cols = [c for c in (rows[0] if rows else {}) if c.lower() != "date"]
    for c in cols:
        pts = [(r["date"], num(r[c])) for r in rows]
        k = c.upper().strip()
        attempt(f"manual {k}", lambda k=k, pts=pts: put(k, k, "pips" if k.startswith("FWDPTS") else "%",
                "Your uploaded file (data/manual/sgd_swaps.csv)", "manual", pts))

# ---------------------------------------------------------------- news
NEWS_QUERIES = [
    ("MAS & FX", "\"Monetary Authority of Singapore\" OR \"Singapore dollar\" OR USDSGD OR S$NEER", "sg"),
    ("Rates", "\"Singapore government securities\" OR SORA OR \"Singapore bonds\" OR \"SGS bond\"", "sg"),
    ("Macro", "Singapore inflation OR GDP OR exports OR \"core inflation\" OR MTI", "sg"),
    ("Fed & SOFR", "\"Federal Reserve\" rates OR SOFR OR \"Treasury yields\"", "us"),
]
SG = re.compile(r"singapore|\bsgd\b|\bs\$|\bmas\b|sora|\bsgs\b|\bsti\b", re.I)
US = re.compile(r"\bfed\b|federal reserve|sofr|treasur|powell|fomc|rate cut|rate hike|yields?", re.I)


def news():
    items, seen = [], set()
    for tag, q, flt in NEWS_QUERIES:
        try:
            r = requests.get("https://news.google.com/rss/search",
                             params={"q": q + " when:7d", "hl": "en-SG", "gl": "SG", "ceid": "SG:en"}, headers=UA, timeout=20)
            root = ET.fromstring(r.content)
            n = 0
            for it in root.iter("item"):
                title = html.unescape(it.findtext("title") or "")
                src = it.findtext("source") or ""
                if src and title.endswith(" - " + src):
                    title = title[: -len(src) - 3]
                if not (SG if flt == "sg" else US).search(title):
                    continue
                key = re.sub(r"\W", "", title.lower())[:60]
                if key in seen:
                    continue
                seen.add(key)
                pub = it.findtext("pubDate")
                ts = email.utils.parsedate_to_datetime(pub).isoformat() if pub else None
                items.append({"tag": tag, "title": title, "source": src, "url": it.findtext("link"), "time": ts})
                n += 1
                if n >= 12:
                    break
            note(f"news {tag}", True, f"{n} items")
        except Exception as e:
            note(f"news {tag}", False, e)
    items.sort(key=lambda x: x["time"] or "", reverse=True)
    return items[:48]


if __name__ == "__main__":
    attempt("mas sgs", mas_sgs)
    attempt("mas sora", mas_sora)
    attempt("nyfed", nyfed)
    attempt("treasury", treasury)
    yahoo_all()
    attempt("manual", manual)
    out = {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
           "series": series, "news": news(), "log": log}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", OUT, os.path.getsize(OUT), "bytes;", "series:", sorted(series))
