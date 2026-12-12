import requests, re, os, datetime as dt
UA={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
os.makedirs("probe",exist_ok=True)
def t(name,url,save=None,**kw):
    try:
        r=requests.get(url,headers=UA,timeout=40,**kw)
        print(f"=== {name} {r.status_code} {r.headers.get('content-type')} len={len(r.text)}\n{r.text[:500]}\n",flush=True)
        if save: open("probe/"+save,"w").write(r.text)
        return r
    except Exception as e: print(f"=== {name} EXC {e}\n",flush=True)
for c in ["SG2YT=RR","SG5YT=RR","SG10YT=RR","SG30YT=RR","SG1YT=RR","SG15YT=RR","SG20YT=RR"]:
    t("naver "+c,"https://m.stock.naver.com/front-api/marketIndex/prices",params={"category":"bond","reutersCode":c,"page":1,"pageSize":10})
t("mas stats sgs","https://eservices.mas.gov.sg/statistics/fdanet/BenchmarkPricesAndYields.aspx",save="mas_sgs.html")
t("mas stats dir","https://eservices.mas.gov.sg/statistics/dir/DomesticInterestRates.aspx",save="mas_dir.html")
t("mas sora page","https://www.mas.gov.sg/monetary-policy/sora",save="mas_sora.html")
t("mas sgs page","https://www.mas.gov.sg/bonds-and-bills/auctions-and-issuance-calendar",save="mas_cal.html")
y=dt.date.today().year
t("ust csv",f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{y}/all?type=daily_treasury_yield_curve&field_tdr_date_value={y}&page&_format=csv")
for s in ["^IRX","^FVX","^TNX","^TYX","2YY=F"]:
    t("yahoo "+s,f"https://query2.finance.yahoo.com/v8/finance/chart/{s}",params={"range":"5d","interval":"1d"})
t("fred alt","https://api.stlouisfed.org/fred/series/observations?series_id=DGS2&file_type=json")
t("nyfed sofr range","https://markets.newyorkfed.org/api/rates/secured/sofr/search.json",params={"startDate":"2023-01-01","endDate":"2023-01-10"})
