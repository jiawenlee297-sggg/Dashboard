import requests, json, time, datetime as dt
UA={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
def t(name,url,**kw):
    try:
        r=requests.get(url,headers={**UA,**kw.pop('headers',{})},timeout=30,**kw)
        print(f"=== {name} {r.status_code} {r.headers.get('content-type')} len={len(r.text)}\n{r.text[:700]}\n",flush=True)
    except Exception as e: print(f"=== {name} EXC {e}\n",flush=True)
for c in ["SG2YT=RR","SG5YT=RR","SG10YT=RR","SG30YT=RR","SG1YT=RR","SG15YT=RR","SG20YT=RR","SG3YT=RR"]:
    t("naver "+c,"https://m.stock.naver.com/front-api/marketIndex/prices",params={"category":"bond","reutersCode":c,"page":1,"pageSize":5})
t("mas old dir","https://eservices.mas.gov.sg/api/action/datastore/search.json?resource_id=9a0bf149-308c-4bd2-832d-76c8e6cb47ed&limit=3&sort=end_of_day%20desc")
t("mas sora page","https://www.mas.gov.sg/monetary-policy/sora")
t("mas apimg dir","https://eservices.mas.gov.sg/apimg-gw/server/monthly_statistical_bulletin_non610mssql/domestic_interest_rates_daily/views/domestic_interest_rates_daily")
t("mas stats sgs","https://eservices.mas.gov.sg/statistics/fdanet/BenchmarkPricesAndYields.aspx")
t("mas stats dir","https://eservices.mas.gov.sg/statistics/dir/DomesticInterestRates.aspx")
t("datagov search sora","https://api-production.data-gov.sg/v2/public/api/datasets",params={"query":"SORA"})
t("datagov collections","https://api-production.data-gov.sg/v2/public/api/collections",params={"page":1})
t("nyfed sofr","https://markets.newyorkfed.org/api/rates/secured/sofr/last/3.json")
t("nyfed sofrai","https://markets.newyorkfed.org/api/rates/secured/sofrai/last/3.json")
for s in ["DGS2","SOFR","SOFR90DAYAVG","IRLTLT01SGM156N"]:
    t("fred "+s,f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={s}&cosd=2026-11-20")
for s in ["SGD=X","^STI","SGD1M=X","SGD3M=X","SGD12M=X","SGDUSD1M=X","EURSGD=X","SGDMYR=X","CNYSGD=X","S68.SI","ES3.SI"]:
    t("yahoo "+s,f"https://query2.finance.yahoo.com/v8/finance/chart/{s}",params={"range":"5d","interval":"1d"})
t("gnews","https://news.google.com/rss/search",params={"q":"SGS yields OR \"Singapore dollar\" when:7d","hl":"en-US","gl":"US","ceid":"US:en"})
t("abs","https://www.abs.org.sg/benchmark-rates/sora")
t("sgx sora fut","https://api.sgx.com/derivatives/v1.0/contract-code/SFC?category=futures")
t("mas sgs api","https://www.mas.gov.sg/bonds-and-bills/singapore-government-securities-bonds")
