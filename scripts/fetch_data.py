"""Fetch free public KRW rates data + news into data/krw.json.

Run by the "Refresh data" GitHub Action (manual trigger only).
Each source is tried independently; failures are logged into the JSON
so the dashboard can show what is live, proxied, or missing.
"""
import csv, datetime as dt, email.utils, html, io, json, os, re, sys, time, traceback
import urllib.parse, xml.etree.ElementTree as ET
import requests

OUT = os.path.join(os.path.dirname(__file__), "..", "data", "krw.json")
MANUAL = os.path.join(os.path.dirname(__file__), "..", "data", "manual", "irs_ccs.csv")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
TODAY = dt.date.today()
START = TODAY - dt.timedelta(days=int(os.environ.get("HISTORY_DAYS", "1100")))
log = []
series = {}   # key -> {"label","unit","source","kind": live|proxy|manual, "data": [[date, value], ...]}


def note(src, ok, msg):
    log.append({"source": src, "ok": ok, "msg": str(msg)[:400]})
    print(("OK  " if ok else "ERR ") + src + ": " + str(msg)[:400], flush=True)


def put(key, label, unit, source, kind, pts):
    pts = sorted({d: v for d, v in pts if v is not None}.items())
    if len(pts) < 5:
        raise ValueError(f"only {len(pts)} points")
    series[key] = {"label": label, "unit": unit, "source": source, "kind": kind,
                   "data": [[d, round(float(v), 4)] for d, v in pts]}
    note(f"{key} <- {source}", True, f"{len(pts)} pts, last {pts[-1]}")


def attempt(name, fn):
    try:
        fn()
    except Exception as e:
        note(name, False, f"{type(e).__name__}: {e}")
        traceback.print_exc()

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

def yahoo_all():
    for key, sym, label, unit in [("USDKRW", "KRW=X", "USDKRW", "KRW"),
                                  ("KOSPI", "^KS11", "KOSPI", "index"),
                                  ("UST10", "^TNX", "UST 10Y yield", "%")]:
        attempt(f"yahoo {sym}", lambda: put(key, label, unit, f"Yahoo Finance ({sym})", "live", yahoo(sym)))

# ---------------------------------------------------------------- ECOS (needs free key)
ECOS_ITEMS = {"KTB1Y": "010190000", "KTB2Y": "010195000", "KTB3Y": "010200000", "KTB5Y": "010200001",
              "KTB10Y": "010210000", "KTB20Y": "010220000", "KTB30Y": "010230000", "CD91": "010502000"}

def ecos():
    key = os.environ.get("ECOS_API_KEY", "").strip()
    if not key:
        raise RuntimeError("no ECOS_API_KEY secret set")
    for k, item in ECOS_ITEMS.items():
        def one(k=k, item=item):
            url = (f"https://ecos.bok.or.kr/api/StatisticSearch/{key}/json/kr/1/5000/817Y002/D/"
                   f"{START:%Y%m%d}/{TODAY:%Y%m%d}/{item}")
            rows = requests.get(url, timeout=60).json()["StatisticSearch"]["row"]
            pts = [(f"{r['TIME'][:4]}-{r['TIME'][4:6]}-{r['TIME'][6:]}", float(r["DATA_VALUE"])) for r in rows]
            put(k, k.replace("KTB", "KTB ") if k != "CD91" else "CD 91D", "%", "Bank of Korea ECOS (KOFIA closing yields)", "live", pts)
        attempt(f"ecos {k}", one)

# ---------------------------------------------------------------- KRX (pykrx) KTB yields
def pykrx_yields():
    from pykrx import bond
    names = {"KTB1Y": "국고채1년", "KTB2Y": "국고채2년", "KTB3Y": "국고채3년", "KTB5Y": "국고채5년",
             "KTB10Y": "국고채10년", "KTB20Y": "국고채20년", "KTB30Y": "국고채30년"}
    for k, nm in names.items():
        if k in series:
            continue
        def one(k=k, nm=nm):
            df = bond.get_otc_treasury_yields(START.strftime("%Y%m%d"), TODAY.strftime("%Y%m%d"), nm)
            col = df.columns[0]
            put(k, k.replace("KTB", "KTB "), "%", "KRX OTC treasury yields (via pykrx)", "live",
                [(d.date().isoformat(), float(v)) for d, v in df[col].items()])
        attempt(f"pykrx {k}", one)

# ---------------------------------------------------------------- Naver (3Y KTB, CD91)
def naver_rate(code, pages=60):
    pts = []
    for p in range(1, pages + 1):
        r = requests.get("https://finance.naver.com/marketindex/interestDailyQuote.naver",
                         params={"marketindexCd": code, "page": p}, headers=UA, timeout=20)
        r.encoding = "euc-kr"
        rows = re.findall(r'<td class="date">\s*([\d.]+)\s*</td>\s*<td class="num">\s*([\d.,]+)', r.text)
        if not rows:
            break
        new = [(d.replace(".", "-"), float(v.replace(",", ""))) for d, v in rows]
        pts += new
        if new[-1][0] < START.isoformat():
            break
    return pts

def naver_all():
    for key, code, label in [("KTB3Y", "IRR_GOVT03Y", "KTB 3Y"), ("CD91", "IRR_CD91", "CD 91D")]:
        if key in series:
            continue
        attempt(f"naver {code}", lambda: put(key, label, "%", f"Naver Finance ({code})", "live", naver_rate(code)))

# ---------------------------------------------------------------- KRX futures (KTB 3Y / 10Y)
KRX_URL = "https://data.krx.co.kr/comm/bldAttendant/getJsonData.cmd"
KRX_HDR = dict(UA, Referer="https://data.krx.co.kr/contents/MDC/MDI/mdiLoader/index.cmd?menuId=MDC0201050101")

def krx_futures():
    prods = {"KTBF3Y": ("KRDRVFUBM3", "KTB 3Y futures"), "KTBF10Y": ("KRDRVFUBMA", "KTB 10Y futures")}
    s = requests.Session()
    s.get("https://data.krx.co.kr/contents/MDC/MDI/mdiLoader/index.cmd?menuId=MDC0201050101", headers=UA, timeout=20)
    out = {k: [] for k in prods}
    d = TODAY
    tried = 0
    while d >= START and tried < 800:
        tried += 1
        if d.weekday() < 5:
            for k, (pid, _) in prods.items():
                r = s.post(KRX_URL, headers=KRX_HDR, timeout=20, data={
                    "bld": "dbms/MDC/STAT/standard/MDCSTAT12501", "locale": "ko_KR", "trdDd": d.strftime("%Y%m%d"),
                    "prodId": pid, "mktTpCd": "T", "rghtTpCd": "T"})
                if tried == 1:
                    print("KRX sample:", r.status_code, r.text[:300])
                rows = r.json().get("output", [])
                best = None
                for row in rows:
                    vol = float(str(row.get("ACC_TRDVOL", "0")).replace(",", "") or 0)
                    px = str(row.get("TDD_CLSPRC", "")).replace(",", "")
                    if px and px != "-" and (best is None or vol > best[0]):
                        best = (vol, float(px))
                if best:
                    out[k].append((d.isoformat(), best[1]))
            if tried == 3 and not any(out.values()):
                raise RuntimeError("KRX returned no futures rows (login likely required)")
        d -= dt.timedelta(days=1)
    for k, (pid, label) in prods.items():
        put(k, label, "price", "KRX derivatives daily close (front month)", "live", out[k])

def futures_proxy():
    """Yield-implied KTB futures price: 5% coupon, semi-annual, 3Y / 10Y notional bond priced off cash KTB yield."""
    def px(y, n):
        r = y / 200.0
        return sum(2.5 / (1 + r) ** i for i in range(1, 2 * n + 1)) + 100 / (1 + r) ** (2 * n)
    for k, src, n, label in [("KTBF3Y", "KTB3Y", 3, "KTB 3Y futures"), ("KTBF10Y", "KTB10Y", 10, "KTB 10Y futures")]:
        if k in series or src not in series:
            continue
        attempt(f"proxy {k}", lambda: put(k, label + " (yield-implied)", "price",
                f"Proxy: 5% coupon {n}Y notional priced off cash {src} yield", "proxy",
                [(d, px(v, n)) for d, v in series[src]["data"]]))

# ---------------------------------------------------------------- manual IRS / CCS
def manual():
    if not os.path.exists(MANUAL):
        raise RuntimeError("no data/manual/irs_ccs.csv")
    with open(MANUAL, newline="") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise RuntimeError("manual file has no rows")
    cols = [c for c in rows[0] if c.lower() != "date"]
    for c in cols:
        pts = [(r["date"], float(r[c])) for r in rows if r.get(c) not in (None, "", "NA")]
        attempt(f"manual {c}", lambda c=c, pts=pts: put(c.upper(), c.upper().replace("IRS", "IRS ").replace("CCS", "CCS "), "%",
                "Your uploaded file (data/manual/irs_ccs.csv)", "manual", pts))

# ---------------------------------------------------------------- news
NEWS_QUERIES = [
    ("FX", "Korean won OR USDKRW OR \"won dollar\""),
    ("BOK", "\"Bank of Korea\" rate OR policy"),
    ("Bonds", "Korea treasury bond yields OR KTB OR \"Korean bonds\""),
    ("Macro", "South Korea inflation OR exports OR GDP"),
]

def news():
    items, seen = [], set()
    for tag, q in NEWS_QUERIES:
        try:
            r = requests.get("https://news.google.com/rss/search",
                             params={"q": q + " when:7d", "hl": "en-US", "gl": "US", "ceid": "US:en"}, headers=UA, timeout=20)
            root = ET.fromstring(r.content)
            n = 0
            for it in root.iter("item"):
                title = html.unescape(it.findtext("title") or "")
                src = it.findtext("source") or ""
                if src and title.endswith(" - " + src):
                    title = title[: -len(src) - 3]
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
    return items[:40]


if __name__ == "__main__":
    yahoo_all()
    attempt("ecos", ecos)
    attempt("pykrx", pykrx_yields)
    naver_all()
    attempt("krx futures", krx_futures)
    futures_proxy()
    attempt("manual", manual)
    out = {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
           "series": series, "news": news(), "log": log}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", OUT, os.path.getsize(OUT), "bytes;", "series:", sorted(series))
