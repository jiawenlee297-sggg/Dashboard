/* Shared relative-value lab for the KRW and SGD dashboards.
   - Lookback window (presets or custom date range) shared by the whole page
   - Spread / fly / custom-weight builder across any rate series, curve matrix, watchlist
   - Rolling z-score mean-reversion backtester and ranked trade ideas with rationale
   - In-page refresh: re-fetch data, or dispatch the GitHub workflow with a token kept in this browser only
   Everything runs client-side on the JSON the page already loaded. */
(function(){
'use strict';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const q=(s,r=document)=>r.querySelector(s);
const ls={get(k,d){try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}},del(k){try{localStorage.removeItem(k)}catch(e){}}};
const sgn=v=>v>0?'+':'';
const hlf=h=>h==null||!isFinite(h)||h>250?'>250':h.toFixed(0);
const f1=v=>v==null||!isFinite(v)?'–':sgn(v)+v.toFixed(1);

// =====================================================================
// Engine (pure functions, no DOM)
// =====================================================================
const E={};
E.mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
E.sd=(a,m=E.mean(a))=>Math.sqrt(a.reduce((s,x)=>s+(x-m)**2,0)/Math.max(1,a.length-1));
E.addMonths=(iso,m)=>{const d=new Date(iso+'T00:00:00Z');d.setUTCMonth(d.getUTCMonth()-m);return d.toISOString().slice(0,10)};
// legs: [{k, w}] ; value in bp = 100 * sum(w * yield%)
E.combine=(S,legs)=>{
  if(!legs.length||legs.some(l=>!S[l.k]))return null;
  const maps=legs.map(l=>new Map(S[l.k].data));const base=S[legs[0].k].data;
  const out=[];for(const [d] of base){let ok=true,v=0;for(let i=0;i<legs.length;i++){const x=maps[i].get(d);if(x==null){ok=false;break}v+=legs[i].w*x}if(ok)out.push([d,+(v*100).toFixed(3)])}
  return out;
};
E.halfLife=v=>{ // AR(1) on levels: dx_t = a + b x_{t-1}
  if(v.length<20)return null;const x=v.slice(0,-1),dy=v.slice(1).map((y,i)=>y-v[i]);const mx=E.mean(x),my=E.mean(dy);
  let sxy=0,sxx=0;for(let i=0;i<x.length;i++){sxy+=(x[i]-mx)*(dy[i]-my);sxx+=(x[i]-mx)**2}const b=sxx?sxy/sxx:0;
  return b<0&&b>-1?Math.log(2)/-Math.log(1+b):Infinity;
};
// window stats: mean / SD / pctile over [from,to]; z and pctile for the latest value
E.stats=(pts,from,to)=>{
  const w=pts.filter(p=>p[0]>=from&&p[0]<=to);if(w.length<10)return null;
  const v=w.map(p=>p[1]),m=E.mean(v),sd=E.sd(v,m),last=pts[pts.length-1][1];
  const z=sd?(last-m)/sd:0,pct=v.filter(x=>x<=last).length/v.length*100;
  const back=k=>pts.length>k?last-pts[pts.length-1-k][1]:null;
  const z5=pts.length>5&&sd?(pts[pts.length-6][1]-m)/sd:z;
  return {w,n:w.length,m,sd,last,lastDate:pts[pts.length-1][0],z,z5,pct,min:Math.min(...v),max:Math.max(...v),d1:back(1),d5:back(5),hl:E.halfLife(v)};
};
// daily-change beta and correlation of spread vs a level series (bp per bp)
E.beta=(pts,lvl,from,to)=>{
  if(!pts||!lvl)return null;const ml=new Map(lvl);const j=pts.filter(p=>ml.has(p[0])&&p[0]>=from&&p[0]<=to);
  const a=[],b=[];for(let i=1;i<j.length;i++){a.push(j[i][1]-j[i-1][1]);b.push((ml.get(j[i][0])-ml.get(j[i-1][0]))*100)}
  if(a.length<20)return null;const ma=E.mean(a),mb=E.mean(b);let sab=0,sbb=0,saa=0;for(let i=0;i<a.length;i++){sab+=(a[i]-ma)*(b[i]-mb);sbb+=(b[i]-mb)**2;saa+=(a[i]-ma)**2}
  return {beta:sbb?sab/sbb:0,r:saa&&sbb?sab/Math.sqrt(saa*sbb):0};
};
E.chg=pts=>{const m=new Map();for(let i=1;i<pts.length;i++)m.set(pts[i][0],pts[i][1]-pts[i-1][1]);return m};
E.corrMaps=(A,B,from,to)=>{const a=[],b=[];for(const [d,x] of A)if(d>=from&&d<=to&&B.has(d)){a.push(x);b.push(B.get(d))}
  if(a.length<20)return 0;const ma=E.mean(a),mb=E.mean(b);let s=0,sa=0,sb=0;for(let i=0;i<a.length;i++){s+=(a[i]-ma)*(b[i]-mb);sa+=(a[i]-ma)**2;sb+=(b[i]-mb)**2}return sa&&sb?s/Math.sqrt(sa*sb):0};
/* Mean-reversion backtest on a spread series (bp).
   P: {L: rolling window (days) or 'regime', entry, exit, stop (|z|, 0=none), hold (max days), cost (bp per round trip)}
   test period [from,to]. Rolling mode uses only data before each day (no look-ahead).
   'regime' mode scores every day against the mean/SD of the whole test window (in-sample, look-ahead). */
E.backtest=(pts,P,from,to)=>{
  const ds=pts.map(p=>p[0]),xs=pts.map(p=>p[1]);
  const i0=ds.findIndex(d=>d>=from);if(i0<0)return null;let i1=ds.length-1;while(i1>=0&&ds[i1]>to)i1--;
  const roll=P.L!=='regime',L=+P.L;
  let fm=0,fs=0;if(!roll){const w=xs.slice(i0,i1+1);if(w.length<20)return null;fm=E.mean(w);fs=E.sd(w,fm)}
  const start=roll?Math.max(i0,L):i0;if(i1-start<10)return null;
  // rolling sums for speed
  let s1=0,s2=0;if(roll)for(let j=start-L;j<start;j++){s1+=xs[j];s2+=xs[j]*xs[j]}
  const zs=[],trades=[],eq=[];let pos=0,ex=0,ed=null,ez=0,held=0,armed=true,real=0,peak=0,dd=0;
  for(let i=start;i<=i1;i++){
    let m,sd;if(roll){m=s1/L;sd=Math.sqrt(Math.max(0,(s2-L*m*m)/(L-1)))}else{m=fm;sd=fs}
    const z=sd>1e-9?(xs[i]-m)/sd:0;zs.push([ds[i],z,m,sd]);
    if(pos){held++;
      const adverse=-pos*z; // >0 when z has moved further against the position
      const why=Math.abs(z)<=P.exit||Math.sign(z)===pos?'target':P.stop&&adverse>=P.stop?'stop':held>=P.hold?'time':i===i1?'open':null;
      if(why){const pnl=pos*(xs[i]-ex)-(why==='open'?P.cost/2:P.cost);
        trades.push({d0:ed,d1:ds[i],x0:ex,x1:xs[i],z0:ez,z1:z,dir:pos,held,pnl,why});real+=pnl;pos=0;}
    }
    if(Math.abs(z)<P.entry)armed=true;
    if(!pos&&armed&&Math.abs(z)>=P.entry&&i<i1){pos=-Math.sign(z);ex=xs[i];ed=ds[i];ez=z;held=0;armed=false}
    const e=real+(pos?pos*(xs[i]-ex)-P.cost/2:0);eq.push([ds[i],+e.toFixed(2)]);peak=Math.max(peak,e);dd=Math.max(dd,peak-e);
    if(roll){s1+=xs[i]-xs[i-L];s2+=xs[i]*xs[i]-xs[i-L]*xs[i-L]}
  }
  const closed=trades.filter(t=>t.why!=='open'),open=trades.find(t=>t.why==='open')||null;
  const p=closed.map(t=>t.pnl),wins=p.filter(x=>x>0);
  const last=zs[zs.length-1];
  return {n:closed.length,hit:p.length?wins.length/p.length:null,avg:p.length?E.mean(p):null,total:p.reduce((s,x)=>s+x,0),
    best:p.length?Math.max(...p):null,worst:p.length?Math.min(...p):null,hold:closed.length?E.mean(closed.map(t=>t.held)):null,
    maxDD:dd,trades,open,eq,zs,zNow:last?last[1]:null,mNow:last?last[2]:null,sdNow:last?last[3]:null,
    from:ds[start],to:ds[i1],days:i1-start+1,tstat:p.length>1?E.mean(p)/(E.sd(p)||1)*Math.sqrt(p.length):null,
    stops:closed.filter(t=>t.why==='stop').length,timeouts:closed.filter(t=>t.why==='time').length};
};
// linear interpolation on a curve [[tenorYears, yield%]] sorted
E.interp=(c,t)=>{if(t<c[0][0]||t>c[c.length-1][0])return null;for(let i=1;i<c.length;i++)if(t<=c[i][0]){const [a,ya]=c[i-1],[b,yb]=c[i];return ya+(yb-ya)*(t-a)/(b-a)}return c[c.length-1][1]};
E.tenorYears=s=>{const m=/^(\d+(?:\.\d+)?)([MY])$/.exec(s);return m?(+m[1])/(m[2]==='M'?12:1):null};

// =====================================================================
// App
// =====================================================================
let C=null,S={},UI={};
const KEY=s=>`rv-${C.ccy}-${s}`;
const DEF_P={L:60,entry:2,exit:0.5,stop:3.5,hold:60,cost:1,period:'all'};
let P={...DEF_P};
let W={p:'1Y',from:'',to:''};
let lastDate='9999-12-31',firstDate='0000-01-01';
let curves=[],singles=[],legs=[],sel=null,watch=[],mtxCurve=null,mtxMetric='z',ideasCache=null;

// ---------- window
const PRE=[['1M',1],['3M',3],['6M',6],['1Y',12],['2Y',24],['3Y',36],['All',0]];
function range(){
  if(W.p==='custom'){const f=W.from||firstDate,t=W.to||lastDate;return f<=t?[f,t]:[t,f]}
  const m=(PRE.find(x=>x[0]===W.p)||PRE[3])[1];return [m?E.addMonths(lastDate,m):firstDate,lastDate];
}
const label=()=>{if(W.p!=='custom')return W.p;const [f,t]=range();return `${f} to ${t===lastDate?'today':t}`};
const cut=a=>{const [f,t]=range();return a.filter(p=>p[0]>=f&&p[0]<=t)};
const since=a=>{const [f]=range();return a.filter(p=>p[0]>=f)};
function mountWindow(){
  const box=q(C.windowBox);if(!box)return;
  box.innerHTML=`<label for="rvWin" style="font-size:13px;color:#aab3bb">Lookback</label>
  <select id="rvWin" aria-label="Lookback window">${PRE.map(([k])=>`<option value="${k}">${k}</option>`).join('')}<option value="custom">Custom dates…</option></select>
  <span id="rvDates" style="display:none;gap:6px;align-items:center"><input type="date" id="rvFrom" aria-label="From date" class="rvdate"><span style="color:#aab3bb">to</span><input type="date" id="rvTo" aria-label="To date" class="rvdate"></span>`;
  const sw=q('#rvWin'),fr=q('#rvFrom'),to=q('#rvTo');
  const sync=()=>{sw.value=W.p;q('#rvDates').style.display=W.p==='custom'?'inline-flex':'none';const [f,t]=range();fr.value=f;to.value=t;fr.min=to.min=firstDate;fr.max=to.max=lastDate};
  sw.addEventListener('change',()=>{W.p=sw.value;if(W.p==='custom'){const [f,t]=range();W.from=W.from||f;W.to=W.to||t}fire()});
  const dc=()=>{W.from=fr.value;W.to=to.value;fire()};fr.addEventListener('change',dc);to.addEventListener('change',dc);
  const fire=()=>{ls.set(KEY('win'),W);sync();ideasCache=null;C.onWindow&&C.onWindow();render()};
  UI.syncWin=sync;sync();
}

// ---------- universe
function discover(){
  curves=[];
  for(const c of C.curves){const ten=[];for(const k of Object.keys(S)){const m=new RegExp('^'+c.prefix+'(\\d+(?:\\.\\d+)?[MY])$').exec(k);if(m&&S[k].unit!=='price'){const y=E.tenorYears(m[1]);if(y!=null)ten.push({k,t:m[1],y})}}
    ten.sort((a,b)=>a.y-b.y);if(ten.length)curves.push({...c,ten})}
  singles=(C.singles||[]).filter(k=>S[k]);
  const all=Object.values(S).flatMap(s=>s.data?.length?[s.data[0][0],s.data[s.data.length-1][0]]:[]);
  const rates=curves.flatMap(c=>c.ten.map(t=>S[t.k].data.at(-1)[0]));
  lastDate=(rates.length?rates:all).sort().at(-1)||lastDate;firstDate=all.sort()[0]||firstDate;
}
const curveOf=k=>curves.find(c=>c.ten.some(t=>t.k===k));
const tenOf=k=>{for(const c of curves){const t=c.ten.find(t=>t.k===k);if(t)return t}return null};
const nm=k=>C.nm(k);
const verbs=k=>{const c=curveOf(k);return c?(c.kind==='bond'?['buy','sell']:['receive','pay']):['receive','pay']};
function nameOf(L){
  if(!L.length)return'';
  const cs=L.map(l=>curveOf(l.k)),same=cs[0]&&cs.every(c=>c===cs[0]);
  const tt=L.map(l=>tenOf(l.k)?.t.replace(/Y$/,'')??'');const mth=L.some(l=>/M$/.test(tenOf(l.k)?.t||''));
  if(same&&mth&&(L.length===2||L.length===3)){const ts=L.map(l=>tenOf(l.k));const o=L.length===2?[...ts].sort((a,b)=>a.y-b.y):ts;return `${cs[0].label} ${o.map(t=>t.t).join('/')}${L.length===3?' fly':''}`}
  if(same&&L.length===2&&L[0].w===1&&L[1].w===-1){const [hi,lo]=[L[0],L[1]].map(l=>tenOf(l.k));if(hi.y>lo.y)return `${cs[0].label} ${lo.t.replace(/Y$/,'')}s${hi.t.replace(/Y$/,'')}s`}
  if(same&&L.length===3&&L[1].w===2&&L[0].w===-1&&L[2].w===-1)return `${cs[0].label} ${tt[0]}s${tt[1]}s${tt[2]}s fly`;
  if(L.length===2&&L[0].w===1&&L[1].w===-1)return `${nm(L[0].k)} − ${nm(L[1].k)}`;
  return L.map((l,i)=>`${i?(l.w<0?' − ':' + '):(l.w<0?'−':'')}${Math.abs(l.w)===1?'':Math.abs(l.w)+'×'}${nm(l.k)}`).join('');
}
const idOf=L=>L.map(l=>`${l.k}:${l.w}`).join(',');
const parseId=s=>s.split(',').map(x=>{const [k,w]=x.split(':');return{k,w:+w}}).filter(l=>l.k&&isFinite(l.w)&&l.w);
function kindOf(L){
  const cs=L.map(l=>curveOf(l.k)),same=cs[0]&&cs.every(c=>c===cs[0]);
  if(same&&L.length===2)return'curve';if(same&&L.length===3)return'fly';
  if(L.length===2){const a=tenOf(L[0].k),b=tenOf(L[1].k);if(a&&b&&a.t===b.t)return'xasset'}
  return'other';
}
function universe(){
  const U=new Map();const add=L=>{const id=idOf(L);if(!U.has(id))U.set(id,L)};
  for(const c of curves){if(c.ideas===false)continue;const T=c.ten;
    for(let i=0;i<T.length;i++)for(let j=i+1;j<T.length;j++)add([{k:T[j].k,w:1},{k:T[i].k,w:-1}]);
    for(let i=0;i<T.length;i++)for(let j=i+1;j<T.length;j++)for(let k=j+1;k<T.length;k++)add([{k:T[i].k,w:-1},{k:T[j].k,w:2},{k:T[k].k,w:-1}]);}
  // same tenor across instruments: cfg.cross = [[hiCurveId, loCurveId]]
  for(const [hi,lo] of C.cross||[]){const A=curves.find(c=>c.id===hi),B=curves.find(c=>c.id===lo);if(!A||!B)continue;
    for(const t of A.ten){const u=B.ten.find(x=>x.t===t.t);if(u)add([{k:t.k,w:1},{k:u.k,w:-1}])}}
  for(const p of C.pairs||[])if(p.every(k=>S[k]))add([{k:p[0],w:1},{k:p[1],w:-1}]);
  for(const w of watch)add(parseId(w));
  return [...U.values()];
}

// ---------- roll-down (3M, curve unchanged) for a spread, in bp of the spread
function rollDown(L){
  let tot=0;for(const l of L){const c=curveOf(l.k);if(!c||c.ten.length<3)return null;const t=tenOf(l.k);
    const crv=c.ten.map(x=>[x.y,S[x.k].data.at(-1)[1]]);const y0=E.interp(crv,t.y),y1=E.interp(crv,t.y-0.25);if(y0==null||y1==null)return null;tot+=l.w*(y1-y0)*100}
  return tot; // change in spread value if the curve is unchanged
}

// ---------- descriptions
function tradeText(L,dir){ // dir: -1 = position profits if spread falls (sell the spread), +1 = profits if it rises
  const kind=kindOf(L),c=curveOf(L[0].k);
  // a leg with weight w: position on leg = dir*w in "yield" terms; profit when yield falls => long bond / receive
  const act=l=>{const yl=dir*l.w;const [up,dn]=verbs(l.k);return yl<0?up:dn};
  const legTxt=L.map(l=>`${act(l)} ${Math.abs(l.w)===1?'':Math.abs(l.w)+'× DV01 '}${nm(l.k)}`);
  if(kind==='curve'){const hi=tenOf(L[0].k),lo=tenOf(L[1].k);const flat=dir<0;return {head:`${flat?'Flatten':'Steepen'} ${nameOf(L)}`,legs:`${cap(legTxt[0])} vs ${legTxt[1]}, DV01-neutral.`}}
  if(kind==='fly'){const b=tenOf(L[1].k);const cheap=dir<0;return {head:`${cheap?'Buy the belly':'Sell the belly'}: ${nameOf(L)}`,legs:`${cap(legTxt[1])} vs ${legTxt[0]} and ${legTxt[2]} (50/50 DV01 wings).`}}
  return {head:`${dir<0?'Sell':'Buy'} ${nameOf(L)}`,legs:`${cap(legTxt[0])} vs ${legTxt[1]}${L.length>2?', '+legTxt.slice(2).join(', '):''}, DV01-weighted as shown.`};
}
const cap=s=>s[0].toUpperCase()+s.slice(1);
const ord=n=>{n=Math.round(n);const t=n%100,u=n%10;return n+(t>=11&&t<=13?'th':u===1?'st':u===2?'nd':u===3?'rd':'th')};

// ---------- analysis of one spread
function analyse(L,opt={}){
  const pts=E.combine(S,L);if(!pts||pts.length<40)return null;
  const [f,t]=range();const st=E.stats(pts,f,t);if(!st)return null;
  const per=P.period==='window'?[f,t]:[firstDate,lastDate];
  const bt=E.backtest(pts,P,per[0],per[1]);
  return {L,id:idOf(L),name:nameOf(L),kind:kindOf(L),pts,st,bt};
}

// =====================================================================
// Rendering
// =====================================================================
const zColor=z=>{const a=Math.min(1,Math.abs(z)/3);return z>0?`rgba(232,37,26,${(a*.8).toFixed(2)})`:`rgba(37,125,224,${(a*.8).toFixed(2)})`};
function seriesOptions(selK){
  let h='';for(const c of curves)h+=`<optgroup label="${esc(c.label)}">${c.ten.map(t=>`<option value="${t.k}" ${t.k===selK?'selected':''}>${esc(nm(t.k))}</option>`).join('')}</optgroup>`;
  if(singles.length)h+=`<optgroup label="Other rates">${singles.map(k=>`<option value="${k}" ${k===selK?'selected':''}>${esc(nm(k))}</option>`).join('')}</optgroup>`;
  return h;
}
function mount(){
  const root=q(C.root);
  root.innerHTML=`
<h2>Spread lab</h2>
<p class="sub">Build any spread, fly or cross-instrument trade. Mean, SD bands, z-score and percentile use the lookback in the header (now <b class="rvLbl"></b>), so switching regime recomputes everything here and in the signal table above.</p>
<div class="two">
 <div class="card">
  <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between"><h3>Curve matrix</h3>
   <span class="ctl"><select id="rvMC" aria-label="Curve"></select><select id="rvMM" aria-label="Metric"><option value="z">Z-score</option><option value="last">Level bp</option><option value="pct">Percentile</option><option value="d5">1W change bp</option><option value="hl">Half-life (days)</option></select></span></div>
  <p class="sub" style="margin:6px 0">Long tenor minus short tenor. Red: steep vs the lookback, blue: flat. Click a cell to chart it.</p>
  <div class="scroll"><table class="heat rvm" id="rvMtx"></table></div>
  <h3 style="margin-top:12px">Most stretched flies on this curve</h3>
  <div class="scroll"><table id="rvFly" class="rvt"><thead><tr><th>Fly (2×belly − wings)</th><th>Level bp</th><th>Z</th><th>Pctile</th><th>Half-life</th></tr></thead><tbody></tbody></table></div>
 </div>
 <div class="card">
  <h3>Builder</h3>
  <div class="chips" id="rvMode" style="margin-top:8px"><button class="chip" data-m="spread" type="button">Spread</button><button class="chip" data-m="fly" type="button">Fly</button><button class="chip" data-m="x" type="button">Cross-instrument</button><button class="chip" data-m="custom" type="button">Custom weights</button></div>
  <div id="rvLegs"></div>
  <div class="ctl" style="margin-top:8px"><button class="btn" id="rvAddLeg" type="button" style="background:var(--panel);color:var(--ink);border-color:var(--line)">+ Leg</button><button class="btn" id="rvSave" type="button" style="background:var(--ink);color:var(--panel)">Add to my spreads</button></div>
  <p class="sub" style="margin:8px 0 0">Weights are DV01 ratios on yields: spread bp = 100 × Σ weight × yield. A curve spread is long tenor +1, short tenor −1; a fly is wings −1, belly +2.</p>
  <h3 style="margin-top:14px">My spreads</h3>
  <div class="scroll"><table id="rvWatch" class="rvt"><thead><tr><th>Spread</th><th>Level</th><th>Z</th><th>Pctile</th><th>1W</th><th></th></tr></thead><tbody></tbody></table></div>
 </div>
</div>
<div class="card" style="margin-top:12px">
 <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><h3 id="rvT">Spread</h3><span class="sub" id="rvS" style="margin:0"></span></div>
 <div class="chart" id="rvChart"></div>
 <div class="legend"><span style="--c:var(--blue)">Spread (bp)</span><span style="--c:var(--mute)">Lookback mean</span><span class="band">±1 SD</span><span style="--c:var(--red)">±2 SD</span></div>
 <div class="kv" id="rvKV"></div>
</div>

<h2 style="margin-top:22px" id="ideas">Trade ideas</h2>
<p class="sub">Each spread in the universe (every tenor pair and fly on each curve, same-tenor cross-instrument spreads, and your own spreads) is backtested with the rule below. Ideas are spreads where the rule is live or close to it today and the backtest was profitable, after removing near-duplicates.</p>
<div class="card">
 <div class="ctl rvp">
  <label>Z window <select id="rvL"><option value="20">20d</option><option value="60">60d</option><option value="120">120d</option><option value="250">250d</option><option value="regime">Lookback (in-sample)</option></select></label>
  <label>Enter |z| ≥ <select id="rvEn"><option>1.5</option><option>2</option><option>2.5</option></select></label>
  <label>Exit |z| ≤ <select id="rvEx"><option>0</option><option>0.5</option><option>1</option></select></label>
  <label>Stop |z| ≥ <select id="rvSt"><option value="3">3</option><option value="3.5">3.5</option><option value="4">4</option><option value="0">none</option></select></label>
  <label>Max hold <select id="rvH"><option>20</option><option>40</option><option>60</option><option>120</option></select>d</label>
  <label>Cost <select id="rvCo"><option>0</option><option>0.5</option><option>1</option><option>2</option></select>bp</label>
  <label>Test on <select id="rvPer"><option value="all">All history</option><option value="window">Lookback only</option></select></label>
 </div>
 <p class="sub" style="margin:8px 0 0" id="rvRule"></p>
</div>
<div id="rvIdeas"></div>
<details class="card" style="margin-top:12px"><summary>Signals the backtest does not support</summary><div class="scroll"><table class="rvt" id="rvBad"><thead><tr><th>Spread</th><th>Z now</th><th>Trades</th><th>Hit</th><th>Avg bp</th><th>Why skipped</th></tr></thead><tbody></tbody></table></div></details>
<div class="notice" style="border-style:solid;border-color:var(--line)"><b>Backtest limits.</b> Free sources give about three years of daily closes, one rate cycle, so most spreads show only a handful of trades and a hit rate on five trades means little. Results are close-to-close with a flat cost and ignore carry, financing and futures/bond roll (3M curve roll-down is shown separately). Generic benchmark yields jump when the on-the-run bond changes, which can fake a signal. Scanning hundreds of overlapping spreads and picking the best is itself a form of overfitting, so treat these as a shortlist to check, not a strategy.</div>
`;
  const style=document.createElement('style');style.textContent=`
.rvm td,.rvm th{text-align:center;cursor:pointer;min-width:52px}.rvm td.na{cursor:default;background:transparent}.rvm td.on{outline:2px solid var(--ink);outline-offset:-2px}
.rvt td,.rvt th{text-align:right}.rvt td:first-child,.rvt th:first-child{text-align:left}
.rvleg{display:grid;grid-template-columns:minmax(0,1fr) 5.5em 36px;gap:6px;margin-top:6px;align-items:center}
.rvleg select,.rvleg input{min-height:38px;border-radius:6px;border:1px solid var(--line);background:var(--panel);padding:0 8px;width:100%}
.rvleg button{min-height:38px;border-radius:6px;border:1px solid var(--line);background:var(--panel);cursor:pointer}
.rvp label{font-size:13px;color:var(--mute);display:inline-flex;gap:6px;align-items:center}.rvp select{min-height:36px}
.rvdate{min-height:40px;border-radius:6px;border:1px solid #3a4148;background:#1f2327;color:#eef1f3;padding:0 6px;color-scheme:dark}
.rvi{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px;margin-top:12px}
.rvi .card h3{display:flex;justify-content:space-between;gap:8px;align-items:start}
.rvi p{margin:6px 0;font-size:14px}.rvi .m{color:var(--mute);font-size:13px}
.rvi .stat{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:8px 0;font-size:12px;color:var(--mute)}.rvi .stat b{display:block;font-size:16px;color:var(--ink)}
.rvbadge{font-size:11px;font-weight:700;padding:2px 7px;border-radius:4px;white-space:nowrap}.rvbadge.live{background:var(--red);color:#fff}.rvbadge.near{border:1px solid var(--orange);color:var(--orange)}
.rvi .chart{margin-top:4px}
.kv{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-top:10px}
.kv div{font-size:13px;color:var(--mute)}.kv b{display:block;font:700 18px/1.2 "Inter Tight",Inter,sans-serif;color:var(--ink)}
@media(max-width:600px){.rvi{grid-template-columns:minmax(0,1fr)}}`;document.head.appendChild(style);

  // events
  q('#rvMC').addEventListener('change',e=>{mtxCurve=e.target.value;renderMatrix()});
  q('#rvMM').addEventListener('change',e=>{mtxMetric=e.target.value;renderMatrix()});
  q('#rvMtx').addEventListener('click',e=>{const td=e.target.closest('td[data-id]');if(td)select(parseId(td.dataset.id),true)});
  q('#rvFly').addEventListener('click',e=>{const tr=e.target.closest('tr[data-id]');if(tr)select(parseId(tr.dataset.id),true)});
  q('#rvWatch').addEventListener('click',e=>{const x=e.target.closest('[data-del]');if(x){watch=watch.filter(w=>w!==x.dataset.del);ls.set(KEY('watch'),watch);ideasCache=null;renderWatch();renderIdeas();return}
    const tr=e.target.closest('tr[data-id]');if(tr)select(parseId(tr.dataset.id),true)});
  q('#rvMode').addEventListener('click',e=>{const b=e.target.closest('[data-m]');if(b)setMode(b.dataset.m)});
  q('#rvLegs').addEventListener('change',()=>{readLegs();chartSel()});
  q('#rvLegs').addEventListener('click',e=>{const b=e.target.closest('[data-rm]');if(b&&legs.length>2){legs.splice(+b.dataset.rm,1);drawLegs();chartSel()}});
  q('#rvAddLeg').addEventListener('click',()=>{if(legs.length<6){legs.push({k:curves[0]?.ten[0].k||singles[0],w:-1});UI.mode='custom';drawLegs();chartSel()}});
  q('#rvSave').addEventListener('click',()=>{readLegs();const id=idOf(legs);if(!watch.includes(id)){watch.push(id);ls.set(KEY('watch'),watch);ideasCache=null}renderWatch();renderIdeas()});
  q('#rvIdeas').addEventListener('click',e=>{const b=e.target.closest('[data-open]');if(b){select(parseId(b.dataset.open),true)}});
  const pm={rvL:'L',rvEn:'entry',rvEx:'exit',rvSt:'stop',rvH:'hold',rvCo:'cost',rvPer:'period'};
  for(const [id,k] of Object.entries(pm)){const el=q('#'+id);el.value=String(P[k]);el.addEventListener('change',()=>{P[k]=isNaN(+el.value)?el.value:+el.value;ls.set(KEY('bt'),P);ideasCache=null;renderIdeas();chartSel()})}
  q('#rvBad').addEventListener('click',e=>{const tr=e.target.closest('tr[data-id]');if(tr)select(parseId(tr.dataset.id),true)});
}
function setMode(m){
  UI.mode=m;const c=curves.find(c=>c.id===mtxCurve)||curves[0];const T=c?c.ten:[];const pick=t=>(T.find(x=>x.t===t)||T[0])?.k;
  if(m==='spread')legs=[{k:pick('10Y'),w:1},{k:pick('2Y'),w:-1}];
  else if(m==='fly')legs=[{k:pick('2Y'),w:-1},{k:pick('5Y'),w:2},{k:pick('10Y'),w:-1}];
  else if(m==='x'){const o=curves.find(x=>x!==c&&x.ten.some(t=>t.t==='5Y'))||curves[1]||c;legs=[{k:(o.ten.find(t=>t.t==='5Y')||o.ten[0]).k,w:1},{k:pick('5Y'),w:-1}]}
  else if(legs.length<2)legs=[{k:pick('10Y'),w:1},{k:pick('2Y'),w:-1}];
  drawLegs();chartSel();
}
function drawLegs(){
  for(const b of document.querySelectorAll('#rvMode [data-m]'))b.setAttribute('aria-pressed',b.dataset.m===UI.mode);
  q('#rvLegs').innerHTML=legs.map((l,i)=>`<div class="rvleg"><select data-i="${i}" aria-label="Leg ${i+1} series">${seriesOptions(l.k)}</select><input data-w="${i}" type="number" step="0.5" value="${l.w}" aria-label="Leg ${i+1} weight"><button type="button" data-rm="${i}" aria-label="Remove leg" ${legs.length<=2?'disabled':''}>×</button></div>`).join('');
}
function readLegs(){legs=legs.map((l,i)=>({k:q(`#rvLegs [data-i="${i}"]`)?.value||l.k,w:+(q(`#rvLegs [data-w="${i}"]`)?.value)||l.w}))}
function select(L,scroll){legs=L.map(l=>({...l}));const k=kindOf(L);UI.mode=k==='curve'?'spread':k==='fly'?'fly':k==='xasset'?'x':'custom';drawLegs();chartSel();if(scroll)q('#rvChart').scrollIntoView({block:'center',behavior:'smooth'})}
function chartSel(){
  q('.rvLbl')&&(q('.rvLbl').textContent=label());
  const a=analyse(legs);const ch=q('#rvChart');
  if(!a){C.lineChart(ch,[{pts:[],c:'',n:''}],{empty:'Pick series with overlapping history',h:280});q('#rvT').textContent=nameOf(legs)||'Spread';q('#rvS').textContent='';q('#rvKV').innerHTML='';return}
  const {st,bt}=a;q('#rvT').textContent=a.name;
  q('#rvS').textContent=`${label()} · mean ${st.m.toFixed(1)} · SD ${st.sd.toFixed(1)} · z ${st.z.toFixed(2)} · ${st.n} obs`;
  C.lineChart(ch,[{pts:since(a.pts),c:'var(--blue)',n:a.name}],{bands:{m:st.m,sd:st.sd},fmt:v=>v.toFixed(0),h:300,zero:true});
  const rd=rollDown(a.L),b=E.beta(a.pts,S[C.level]?.data,...range());
  const kv=[['Level',`${st.last.toFixed(1)} bp`,`as of ${st.lastDate}`],['Z-score',sgn(st.z)+st.z.toFixed(2),`vs ${label()} mean ${st.m.toFixed(1)} bp`],['Percentile',`${st.pct.toFixed(0)}%`,`range ${st.min.toFixed(0)} to ${st.max.toFixed(0)}`],
    ['±1 / ±2 SD',`${(st.m-st.sd).toFixed(0)} / ${(st.m+st.sd).toFixed(0)}`,`${(st.m-2*st.sd).toFixed(0)} / ${(st.m+2*st.sd).toFixed(0)} bp`],['1D / 1W',`${f1(st.d1)} / ${f1(st.d5)}`,'bp'],
    ['Half-life',`${hlf(st.hl)} days`,'AR(1) mean reversion, lookback'],
    ['3M roll-down',rd==null?'n/a':`${f1(rd)} bp`,'spread change if the curve is unchanged'],
    ['β to '+nm(C.level),b?b.beta.toFixed(2):'–',b?`corr ${b.r.toFixed(2)}, daily changes`:''],
    ['Backtest',bt&&bt.n?`${bt.n} trades · ${(bt.hit*100).toFixed(0)}%`:'no trades',bt&&bt.n?`avg ${f1(bt.avg)} bp · max DD ${bt.maxDD.toFixed(0)} bp`:'with the rule under Trade ideas']];
  q('#rvKV').innerHTML=kv.map(([k,v,s])=>`<div>${esc(k)}<b>${esc(v)}</b>${esc(s)}</div>`).join('');
}
function renderMatrix(){
  const sel=q('#rvMC');sel.innerHTML=curves.map(c=>`<option value="${c.id}">${esc(c.label)}</option>`).join('');
  const c=curves.find(c=>c.id===mtxCurve)||curves[0];if(!c){q('#rvMtx').innerHTML='<tr><td>No curves loaded.</td></tr>';return}
  mtxCurve=c.id;sel.value=c.id;const T=c.ten,[f,t]=range();const cur=idOf(legs);
  const cell=(L)=>{const pts=E.combine(S,L);const st=pts&&E.stats(pts,f,t);return st};
  let h=`<thead><tr><th>short \\ long</th>${T.slice(1).map(x=>`<th>${x.t}</th>`).join('')}</tr></thead><tbody>`;
  for(let i=0;i<T.length-1;i++){h+=`<tr><th>${T[i].t}</th>`;for(let j=1;j<T.length;j++){
    if(j<=i){h+='<td class="na"></td>';continue}
    const L=[{k:T[j].k,w:1},{k:T[i].k,w:-1}],st=cell(L),id=idOf(L);
    if(!st){h+='<td class="na">–</td>';continue}
    const v=mtxMetric==='z'?st.z.toFixed(1):mtxMetric==='last'?st.last.toFixed(0):mtxMetric==='pct'?st.pct.toFixed(0):mtxMetric==='d5'?f1(st.d5):hlf(st.hl);
    h+=`<td data-id="${id}" class="${id===cur?'on':''}" style="background:${zColor(st.z)};${Math.abs(st.z)>1.8?'color:#fff;font-weight:600':''}" title="${esc(T[i].t+'s'+T[j].t+'s')}: ${st.last.toFixed(1)} bp, z ${st.z.toFixed(2)}, ${st.pct.toFixed(0)}th pctile">${v}</td>`}h+='</tr>'}
  q('#rvMtx').innerHTML=h+'</tbody>';
  const fl=[];for(let i=0;i<T.length;i++)for(let j=i+1;j<T.length;j++)for(let k=j+1;k<T.length;k++){const L=[{k:T[i].k,w:-1},{k:T[j].k,w:2},{k:T[k].k,w:-1}],st=cell(L);if(st)fl.push({L,st})}
  fl.sort((a,b)=>Math.abs(b.st.z)-Math.abs(a.st.z));
  q('#rvFly tbody').innerHTML=fl.slice(0,8).map(({L,st})=>`<tr data-id="${idOf(L)}"><td>${esc(nameOf(L))}</td><td>${st.last.toFixed(1)}</td><td style="background:${zColor(st.z)}"><b>${sgn(st.z)+st.z.toFixed(2)}</b></td><td>${st.pct.toFixed(0)}%</td><td>${hlf(st.hl)}d</td></tr>`).join('')||'<tr><td colspan="5">Needs three or more tenors.</td></tr>';
}
function renderWatch(){
  const [f,t]=range();
  q('#rvWatch tbody').innerHTML=watch.map(id=>{const L=parseId(id),pts=E.combine(S,L),st=pts&&E.stats(pts,f,t);
    return `<tr data-id="${esc(id)}"><td>${esc(nameOf(L))}</td>${st?`<td>${st.last.toFixed(1)}</td><td style="background:${zColor(st.z)}"><b>${st.z.toFixed(2)}</b></td><td>${st.pct.toFixed(0)}%</td><td>${f1(st.d5)}</td>`:'<td colspan="4" style="text-align:left">needs data</td>'}<td><button type="button" class="chip" data-del="${esc(id)}" aria-label="Remove" style="min-height:28px;padding:0 8px">×</button></td></tr>`}).join('')||'<tr><td colspan="6" style="text-align:left;color:var(--mute)">Build a spread and press Add to my spreads. Saved in this browser.</td></tr>';
}
function ruleText(){
  const L=P.L==='regime'?`the mean and SD of the whole ${P.period==='window'?'lookback':'test period'} (in-sample: this peeks at the future, so it flatters results)`:`a rolling ${P.L}-day mean and SD, using only data before each day`;
  return `Rule: score each day against ${L}. Sell the spread when z ≥ ${P.entry} (buy when z ≤ −${P.entry}); exit when |z| ≤ ${P.exit}${P.stop?`, stop out at |z| ≥ ${P.stop}`:''}, or after ${P.hold} trading days. ${P.cost} bp round-trip cost. P&L is in bp of the spread (DV01-neutral legs, so 1 bp ≈ 1 × leg DV01). Tested on ${P.period==='window'?'the header lookback only':'all available history'}.`;
}
function computeIdeas(){
  const out=[],bad=[];const U=universe();
  for(const L of U){const a=analyse(L);if(!a||!a.bt)continue;const bt=a.bt,z=bt.zNow;if(z==null||Math.abs(z)<P.entry-0.5)continue;
    const live=Math.abs(z)>=P.entry;const why=bt.n<3?`only ${bt.n} past trade${bt.n===1?'':'s'}`:bt.avg<=0?'lost money on average':bt.hit<0.5?'hit rate below 50%':null;
    if(why){bad.push({a,why});continue}
    const score=Math.min(Math.abs(z),3.5)/P.entry*Math.max(0,bt.tstat||0)*(live?1:0.6);out.push({a,live,score})}
  out.sort((x,y)=>y.score-x.score);
  // de-duplicate: skip an idea whose daily changes correlate > 0.75 with one already picked
  const pick=[],per={};for(const o of out){if(pick.length>=6)break;const ch=E.chg(o.a.pts),g=o.a.kind+(curveOf(o.a.L[0].k)?.id||'');
    if((per[g]||0)>=2)continue;
    if(pick.some(p=>Math.abs(E.corrMaps(ch,p.ch,...range()))>0.75))continue;pick.push({...o,ch});per[g]=(per[g]||0)+1}
  bad.sort((x,y)=>Math.abs(y.a.bt.zNow)-Math.abs(x.a.bt.zNow));
  return {pick,bad,total:U.length};
}
function rationale(o){
  const {a,live}=o,{st,bt,L}=a,z=bt.zNow,dir=-Math.sign(z),tt=tradeText(L,dir);
  const ctx=(C.context||{})[a.kind]||'';const rd=rollDown(L),b=E.beta(a.pts,S[C.level]?.data,...range());
  const tgt=bt.mNow,stop=P.stop?bt.mNow+Math.sign(z)*P.stop*bt.sdNow:null;
  const mom=Math.abs(st.z)>Math.abs(st.z5)+0.15?'It is still moving away from the mean over the last week, so scaling in beats going all at once.':Math.abs(st.z)<Math.abs(st.z5)-0.15?'It has started to turn back over the last week, which is the better entry point for mean reversion.':'';
  const rdTxt=rd==null?'':(()=>{const r=dir*rd;return Math.abs(r)<0.3?' Roll-down is negligible.':` Over 3 months an unchanged curve ${r>0?'adds':'costs'} about ${Math.abs(r).toFixed(1)} bp from roll-down${r<0?', so the reversion has to beat that':''}.`})();
  const bTxt=b&&Math.abs(b.r)>0.3?` It is not curve-neutral in practice: over the lookback the spread moved ${b.beta.toFixed(2)} bp per 1 bp of ${nm(C.level)} (corr ${b.r.toFixed(2)}), so this position is partly a ${dir*b.beta<0?'long':'short'}-duration view; hedge with ${Math.abs(b.beta).toFixed(2)}× DV01 of ${nm(C.level)} to strip it out.`:'';
  const why=`${a.name} is ${st.last.toFixed(1)} bp, ${Math.abs(z).toFixed(1)} SD ${z>0?'above':'below'} its ${P.L==='regime'?'lookback':P.L+'-day'} mean (${tgt.toFixed(1)} bp) and at the ${ord(st.pct)} percentile of the ${label()} lookback.${isFinite(st.hl)&&st.hl<=250?` Mean-reversion half-life in the lookback is about ${st.hl.toFixed(0)} trading days.`:' The lookback shows no clear mean reversion (half-life not finite), so lean on the backtest.'}`;
  const btTxt=`Same rule ${bt.from} to ${bt.to}: ${bt.n} trades, ${(bt.hit*100).toFixed(0)}% winners, average ${f1(bt.avg)} bp, total ${f1(bt.total)} bp, worst ${f1(bt.worst)} bp, max drawdown ${bt.maxDD.toFixed(1)} bp, average hold ${bt.hold.toFixed(0)} days${bt.stops?`, ${bt.stops} stopped out`:''}.${bt.n<6?' Small sample: read it as anecdote.':''}`;
  return {tt,why,btTxt,ctx,mom,risk:(bTxt+rdTxt).trim(),plan:`Entry ${st.last.toFixed(1)} bp. Target the rolling mean, ${tgt.toFixed(1)} bp (${f1(dir*(tgt-st.last))} bp).${stop!=null?` Stop ${stop.toFixed(1)} bp (z ${Math.sign(z)*P.stop}).`:''} Time stop ${P.hold} trading days.${P.stop&&Math.abs(z)>P.stop-0.5?' It is already within 0.5 SD of the stop, so start at half size or wait for a turn.':''}`};
}
function renderIdeas(){
  q('#rvRule').textContent=ruleText();
  if(!ideasCache)ideasCache=computeIdeas();const {pick,bad,total}=ideasCache;
  q('#rvIdeas').innerHTML=(pick.length?`<div class="rvi">${pick.map((o,i)=>{const r=rationale(o),bt=o.a.bt;
    return `<div class="card"><h3><span>${esc(r.tt.head)}</span><span class="rvbadge ${o.live?'live':'near'}">${o.live?'Live':'Near entry'}</span></h3>
<p><b>Trade:</b> ${esc(r.tt.legs)}</p>
<div class="stat"><div>Z now<b>${bt.zNow.toFixed(2)}</b></div><div>Trades<b>${bt.n}</b></div><div>Hit rate<b>${(bt.hit*100).toFixed(0)}%</b></div><div>Avg P&amp;L<b>${f1(bt.avg)} bp</b></div><div>Total<b>${f1(bt.total)} bp</b></div><div>Max DD<b>${bt.maxDD.toFixed(1)} bp</b></div><div>Avg hold<b>${bt.hold.toFixed(0)}d</b></div><div>Worst<b>${f1(bt.worst)} bp</b></div></div>
<div class="chart" id="rvEq${i}"></div>
<p><b>Why:</b> ${esc(r.why)} ${esc(r.mom)}</p>
<p><b>Backtest:</b> ${esc(r.btTxt)}</p>
${r.ctx?`<p><b>Context:</b> ${esc(r.ctx)}</p>`:''}
${r.risk?`<p><b>Risks:</b> ${esc(r.risk)}</p>`:''}
<p><b>Plan:</b> ${esc(r.plan)}</p>
<button type="button" class="chip" data-open="${esc(o.a.id)}">Open in the lab</button></div>`}).join('')}</div>`
  :`<div class="card" style="margin-top:12px"><p class="sub" style="margin:0">No spread out of ${total} is near its entry with a profitable backtest under this rule. Try a lower entry z or a different window.</p></div>`)
  +`<p class="sub" style="margin-top:8px">Scanned ${total} spreads. Equity curves show cumulative P&amp;L in bp, marked to market daily.</p>`;
  pick.forEach((o,i)=>C.lineChart(q('#rvEq'+i),[{pts:o.a.bt.eq,c:'var(--aqua)',n:'Cum. P&L bp'}],{fmt:v=>v.toFixed(0),h:120,zero:true}));
  q('#rvBad tbody').innerHTML=bad.slice(0,15).map(({a,why})=>`<tr data-id="${esc(a.id)}" style="cursor:pointer"><td>${esc(a.name)}</td><td>${a.bt.zNow.toFixed(2)}</td><td>${a.bt.n}</td><td>${a.bt.hit==null?'–':(a.bt.hit*100).toFixed(0)+'%'}</td><td>${f1(a.bt.avg)}</td><td style="text-align:left">${esc(why)}</td></tr>`).join('')||'<tr><td colspan="6">None.</td></tr>';
}
function render(){if(!UI.mounted)return;UI.syncWin&&UI.syncWin();renderMatrix();renderWatch();chartSel();renderIdeas()}

// =====================================================================
// Refresh: reload JSON, or dispatch the workflow with a token held in this browser only
// =====================================================================
const TOK='rv-gh-token';
function mountRefresh(){
  const btn=q(C.refreshBtn);if(!btn)return;const nb=btn.cloneNode(true);btn.replaceWith(nb); // drop the old handler
  nb.addEventListener('click',openRefresh);
  q('#dlgX')?.addEventListener('click',()=>{q('#dlg').style.display='none'});
}
const api=(path,opt={})=>{const t=ls.get(TOK,'');return fetch('https://api.github.com/repos/'+C.repo+path,{...opt,headers:{Accept:'application/vnd.github+json',...(t?{Authorization:'Bearer '+t}:{}),...(opt.body?{'Content-Type':'application/json'}:{})}})};
async function lastRuns(){try{const r=await api(`/actions/workflows/${C.workflow}/runs?per_page=3`);if(!r.ok)return null;return (await r.json()).workflow_runs}catch(e){return null}}
function fmtT(t){return new Date(t).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}
async function openRefresh(){
  const dlg=q('#dlg'),B=q('#dlgB');dlg.style.display='flex';
  const tok=ls.get(TOK,'');const gen=C.generated();
  B.innerHTML=`<p>Data on this page was pulled <b>${gen?esc(fmtT(gen)):'–'}</b>. Scheduled pulls run on weekdays at 07:30 and 17:30 Singapore time.</p><p id="rvRunInfo" class="sub" style="margin:0 0 8px">Checking the latest run…</p>
  <div class="ctl"><button class="btn" id="rvReload" type="button" style="background:var(--panel);color:var(--ink);border-color:var(--line)">Load latest published data</button>${tok?'<button class="btn red" id="rvRun" type="button">Pull fresh data now</button>':''}</div>
  <p id="rvMsg" style="font-size:14px;margin:8px 0 0" role="status"></p>
  <details style="margin-top:10px" ${tok?'':'open'}><summary>${tok?'Token settings':'One-time setup: pull fresh data from this page'}</summary>
  ${tok?'<p class="sub">A GitHub token is saved in this browser only.</p><button class="btn" id="rvForget" type="button" style="background:var(--panel);color:var(--ink);border-color:var(--line)">Forget token</button>':`
  <ol style="padding-left:18px;font-size:14px;margin:6px 0"><li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub fine-grained token</a>.</li><li>Repository access: <b>Only select repositories</b>, pick <b>${esc(C.repo.split('/')[1])}</b>.</li><li>Permissions: <b>Actions: Read and write</b>. Nothing else. Set an expiry.</li><li>Paste it here. It is stored in this browser's local storage, never in the page or the repo.</li></ol>
  <div class="ctl"><input id="rvTok" type="password" autocomplete="off" placeholder="github_pat_…" style="flex:1;min-height:40px;border-radius:6px;border:1px solid var(--line);background:var(--panel);padding:0 8px" aria-label="GitHub token"><button class="btn" id="rvTokSave" type="button" style="background:var(--ink);color:var(--panel)">Save</button></div>
  <p class="sub" style="margin-top:6px">Worst case if this browser is compromised: someone can start or cancel this repo's workflows until the token expires. They cannot change code or data. Without a token you can still start a pull from the <a href="https://github.com/${esc(C.repo)}/actions/workflows/${esc(C.workflow)}" target="_blank" rel="noopener">Actions page</a> (Run workflow).</p>`}
  </details>`;
  const msg=s=>q('#rvMsg').innerHTML=s;
  q('#rvReload').addEventListener('click',async()=>{msg('Loading…');const before=C.generated();try{await C.reload()}catch(e){msg('Could not load: '+esc(e.message));return}msg(C.generated()!==before?'Loaded newer data.':'Already showing the latest published data.')});
  q('#rvRun')?.addEventListener('click',runWorkflow);
  q('#rvForget')?.addEventListener('click',()=>{ls.del(TOK);openRefresh()});
  q('#rvTokSave')?.addEventListener('click',async()=>{const v=q('#rvTok').value.trim();if(!/^(github_pat_|ghp_)/.test(v)){msg('That does not look like a GitHub token.');return}ls.set(TOK,v);
    const r=await api(`/actions/workflows/${C.workflow}`);if(!r.ok){ls.del(TOK);msg(`GitHub refused the token (HTTP ${r.status}). Check the repository and the Actions permission.`);return}openRefresh()});
  const runs=await lastRuns();const ri=q('#rvRunInfo');
  if(ri)ri.innerHTML=runs&&runs.length?`Last run: ${esc(runs[0].event==='schedule'?'scheduled':runs[0].event==='workflow_dispatch'?'manual':runs[0].event)}, ${esc(fmtT(runs[0].created_at))}, ${esc(runs[0].status==='completed'?runs[0].conclusion:runs[0].status)}.`:'';
}
async function runWorkflow(){
  const msg=s=>{const m=q('#rvMsg');if(m)m.innerHTML=s};const b=q('#rvRun');b.disabled=true;
  const t0=Date.now();msg('Starting the Refresh data workflow…');
  const r=await api(`/actions/workflows/${C.workflow}/dispatches`,{method:'POST',body:JSON.stringify({ref:C.branch||'main'})});
  if(r.status!==204){msg(`GitHub returned HTTP ${r.status}. ${r.status===401||r.status===403?'The token may have expired or lack Actions write.':''}`);b.disabled=false;return}
  let run=null;
  for(let i=0;i<90;i++){await new Promise(res=>setTimeout(res,i<3?4000:8000));
    const runs=await lastRuns();run=(runs||[]).find(x=>x.event==='workflow_dispatch'&&Date.parse(x.created_at)>=t0-60e3)||run;
    const s=Math.round((Date.now()-t0)/1000);
    if(!run){msg(`Waiting for GitHub to start the run… ${s}s`);continue}
    if(run.status!=='completed'){msg(`Pulling and publishing (${esc(run.status)})… ${s}s · <a href="${esc(run.html_url)}" target="_blank" rel="noopener">view run</a>`);continue}
    if(run.conclusion!=='success'){msg(`The run finished with “${esc(run.conclusion)}”. <a href="${esc(run.html_url)}" target="_blank" rel="noopener">See the log</a>.`);b.disabled=false;return}
    break}
  if(!run||run.status!=='completed'){msg('Still running after 12 minutes. Check the Actions page.');b.disabled=false;return}
  const before=C.generated();
  for(let i=0;i<12;i++){try{await C.reload()}catch(e){}if(C.generated()!==before){msg('Fresh data loaded.');b.disabled=false;return}msg('Published. Waiting for GitHub Pages to serve the new file…');await new Promise(res=>setTimeout(res,10000))}
  msg('The run succeeded, but the page still serves the old file. Try Load latest published data in a minute.');b.disabled=false;
}

// =====================================================================
// Public API
// =====================================================================
window.RVLab={
  engine:E,
  init(cfg){C=cfg;W=ls.get(KEY('win'),W);P={...DEF_P,...ls.get(KEY('bt'),{})};watch=ls.get(KEY('watch'),null)||cfg.defaultWatch||[];mountWindow();mountRefresh()},
  setData(series){S=series;discover();if(!UI.mounted){mount();UI.mounted=true;mtxCurve=curves[0]?.id;setMode('spread')}ideasCache=null;render()},
  range,label,cut,since,
};
})();
