import requests, re, os, html
UA={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
os.makedirs("probe",exist_ok=True)
def form(h):
    d={}
    for m in re.finditer(r'<input[^>]*type="hidden"[^>]*>',h):
        n=re.search(r'name="([^"]+)"',m.group(0)); v=re.search(r'value="([^"]*)"',m.group(0))
        if n: d[n.group(1)]=html.unescape(v.group(1)) if v else ""
    for m in re.finditer(r'<select name="([^"]+)"[^>]*>(.*?)</select>',h,re.S):
        s=re.search(r'<option selected="selected" value="([^"]*)"',m.group(2))
        if s: d[m.group(1)]=s.group(1)
    return d
P="ctl00$ContentPlaceHolder1$"
def save(name,r):
    print("===",name,r.status_code,r.headers.get("content-type"),r.headers.get("content-disposition"),len(r.content),flush=True)
    print(r.content[:600],flush=True)
    open("probe/"+name,"wb").write(r.content)
s=requests.Session(); s.headers.update(UA)
# SGS benchmark daily
u="https://eservices.mas.gov.sg/statistics/fdanet/BenchmarkPricesAndYields.aspx"
h=s.get(u,timeout=60).text
d=form(h); d.update({"__EVENTTARGET":P+"FrequencyDropDownList","__EVENTARGUMENT":"",P+"FrequencyDropDownList":"D"})
h2=s.post(u,data=d,timeout=60).text
open("probe/sgs_after_freq.html","w").write(h2)
d=form(h2)
print("sgs selects after freq:",{k:v for k,v in d.items() if not k.startswith("__")})
d.update({P+"StartYearDropDownList":"2023",P+"StartMonthDropDownList":"1",P+"EndYearDropDownList":"2026",P+"EndMonthDropDownList":"12",P+"FrequencyDropDownList":"D"})
for k in ["ThreeMonthTreasuryBillYield","SixMonthTreasuryBillYield","OneYearTreasuryBillYield","TwoYearBondYield","FiveYearBondYield","TenYearBondYield","FifteenYearBondYield","TwentyYearBondYield","ThirtyYearBondYield","FiftyYearBondYield"]:
    d[P+k+"CheckBox"]="on"
d[P+"DownloadButton"]="Download"; d["__EVENTTARGET"]=""
save("sgs_download",s.post(u,data=d,timeout=120))
d.pop(P+"DownloadButton"); d[P+"DisplayButton"]="Display"
save("sgs_display.html",s.post(u,data=d,timeout=120))
# DIR
u="https://eservices.mas.gov.sg/statistics/dir/DomesticInterestRates.aspx"
s2=requests.Session(); s2.headers.update(UA)
h=s2.get(u,timeout=60).text; d=form(h)
d.update({P+"StartYearDropDownList":"2023",P+"StartMonthDropDownList":"1",P+"EndYearDropDownList":"2026",P+"EndMonthDropDownList":"12"})
for i in [9,10,13,14,15,16,17]: d[P+f"ColumnsCheckBoxList${i}"]="on"
d[P+"Button2"]="Download"
save("dir_download",s2.post(u,data=d,timeout=120))
