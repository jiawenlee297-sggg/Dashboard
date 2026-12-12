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
ECOS_NAMES = {"KTB1Y": "국고채(1년)", "KTB2Y": "국고채(2년)", "KTB3Y": "국고채(3년)", "KTB5Y": "국고채(5년)",
              "KTB10Y": "국고채(10년)", "KTB20Y": "국고채(20년)", "KTB30Y": "국고채(30년)", "CD91": "CD(91일)"}

def ecos():
    key = os.environ.get("ECOS_API_KEY", "").strip()
    if not key:
        raise RuntimeError("no ECOS_API_KEY secret set")
    base = f"https://ecos.bok.or.kr/api"
    items = requests.get(f"{base}/StatisticItemList/{key}/json/kr/1/200/817Y002", timeout=60).json()
    if "StatisticItemList" not in items:
        raise RuntimeError(f"ECOS item list error: {items}")
    codes = {}
    for row in items["StatisticItemList"]["row"]:
        nm = re.sub(r"\s", "", row.get("ITEM_NAME", ""))
        for k, want in ECOS_NAMES.items():
            if nm == want and row.get("CYCLE") == "D":
                codes[k] = row["ITEM_CODE"]
    note("ecos item codes", True, codes)
    for k, item in codes.items():
        def one(k=k, item=item):
            url = f"{base}/StatisticSearch/{key}/json/kr/1/5000/817Y002/D/{START:%Y%m%d}/{TODAY:%Y%m%d}/{item}"
            rows = requests.get(url, timeout=60).json()["StatisticSearch"]["row"]
            pts = [(f"{r['TIME'][:4]}-{r['TIME'][4:6]}-{r['TIME'][6:]}", float(r["DATA_VALUE"])) for r in rows]
            put(k, "CD 91D" if k == "CD91" else k.replace("KTB", "KTB "), "%",
                "Bank of Korea ECOS (KOFIA closing yields)", "live", pts)
        attempt(f"ecos {k}", one)

# ---------------------------------------------------------------- Naver Finance (no key)
NAVER_BONDS = {"KTB1Y": "KR1YT=RR", "KTB2Y": "KR2YT=RR", "KTB3Y": "KR3YT=RR", "KTB5Y": "KR5YT=RR",
               "KTB10Y": "KR10YT=RR", "KTB20Y": "KR20YT=RR", "KTB30Y": "KR30YT=RR"}

def naver_bond(code, pages=40):
    pts = []
    for p in range(1, pages + 1):
        r = requests.get("https://m.stock.naver.com/front-api/marketIndex/prices",
                         params={"category": "bond", "reutersCode": code, "page": p, "pageSize": 60},
                         headers=UA, timeout=20)
        if p == 1:
            print("naver", code, r.status_code, r.text[:300], flush=True)
        rows = r.json().get("result") or []
        if not rows:
            break
        for row in rows:
            d = str(row.get("localTradedAt", ""))[:10]
            v = str(row.get("closePrice", "")).replace(",", "")
            if d and v:
                pts.append((d, float(v)))
        if pts and pts[-1][0] < START.isoformat():
            break
    return pts

def naver_all():
    for k, code in NAVER_BONDS.items():
        if k in series:
            continue
        attempt(f"naver {code}", lambda k=k, code=code: put(k, k.replace("KTB", "KTB "), "%",
                f"Naver Finance ({code}, Refinitiv)", "live", naver_bond(code)))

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

KOREA = re.compile(r"korea|korean|\bwon\b|krw|\bbok\b|kospi|seoul|ktb", re.I)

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
                if not KOREA.search(title):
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
    return items[:40]


if __name__ == "__main__":
    yahoo_all()
    attempt("ecos", ecos)
    naver_all()
    futures_proxy()
    attempt("manual", manual)
    out = {"generated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
           "series": series, "news": news(), "log": log}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", OUT, os.path.getsize(OUT), "bytes;", "series:", sorted(series))
