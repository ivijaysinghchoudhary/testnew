// Run with: node --test signal-rules.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/signal-engine.js', 'utf8');
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert(a >= 0 && b > a, `Missing section ${start}`);
  return source.slice(a, b);
}
const now = Date.parse('2026-12-22T11:01:00+05:30');
class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
const context = vm.createContext({ Date: FixedDate, Intl, Math, Map, Set, Number,
  CFG: { triggerVolumeZ: 0.5, triggerMinSamples: 5, triggerMaxAgeMin: 10 },
  positive: n => Number.isFinite(n) && n > 0, num: n => String(n) });
vm.runInContext(section('function ist(', 'function session()') +
  section('function completedBars(', 'let volumeProxy') +
  section('function sessionProxyVwap(', '// NIFTY itself') +
  section('function candleTrigger(', 'function trendContext(') +
  section('function tradeReview(', 'function renderTradeReview(') +
  section('function ncdf(', 'function bs(') +
  section('function targetPlan(', '// ───────── Strike selection'), context);
const date = '2026-12-22';
const start = Date.parse(date + 'T09:15:00+05:30');
function fixture(sign = 1) {
  const ts = Array.from({length:21}, (_,i)=>start+i*300000);
  const o = ts.map((_,i)=>25000+sign*i*2), c = o.map(x=>x+sign);
  const h = o.map((x,i)=>Math.max(x,c[i])+1), l = o.map((x,i)=>Math.min(x,c[i])-1);
  const proxy = { ts: [...ts], v: ts.map(()=>200) };
  for (let i=1;i<=6;i++) { proxy.ts.push(ts.at(-1)-i*86400000); proxy.v.push(60+i*10); }
  return { intra:{ts,o,h,l,c}, proxy, spot:c.at(-1) };
}
test('completed bullish and bearish candles with aligned volume confirm', () => {
  for (const sign of [1,-1]) {
    const f=fixture(sign);
    assert.equal(context.candleTrigger(f.intra,f.proxy,date,sign===1?'CE':'PE',[],f.spot).ok,true);
    assert.equal(context.candleTrigger(f.intra,f.proxy,date,sign===1?'PE':'CE',[],f.spot).ok,false);
  }
});
test('missing history or weak volume cannot confirm', () => {
  const f=fixture();
  assert.equal(context.candleTrigger(f.intra,null,date,'CE',[],f.spot).ok,false);
  f.proxy.v[20]=10;
  assert.equal(context.candleTrigger(f.intra,f.proxy,date,'CE',[],f.spot).ok,false);
});
test('future candles and future volume do not confirm', () => {
  const f=fixture();
  f.intra.ts.push(now+300000); for(const k of ['o','h','l','c']) f.intra[k].push(99999);
  f.proxy.ts.push(now+300000); f.proxy.v.push(1e12);
  const result=context.candleTrigger(f.intra,f.proxy,date,'CE',[],f.spot);
  assert.equal(result.barTime,start+20*300000);
  assert.equal(result.ok,true);
});
test('a fresh level cross can confirm below the session VWAP proxy', () => {
  const f=fixture(), b=f.intra;
  for(let i=0;i<19;i++){b.o[i]=25100;b.c[i]=25101;b.h[i]=25102;b.l[i]=25099;}
  b.o[19]=24991;b.c[19]=24990;b.h[19]=24992;b.l[19]=24989;
  b.o[20]=24991;b.c[20]=25005;b.h[20]=25006;b.l[20]=24990;
  const r=context.candleTrigger(b,f.proxy,date,'CE',[{p:25000,label:'PDH'}],25005);
  assert(r.vwap>25005); assert.equal(r.ok,true); assert.equal(r.broken,'PDH');
});
test('quality requires trend, reward and trigger', () => {
  assert.equal(context.setupQuality('CE',{m15:1,h1:1,daily:1},4,2,{ok:true}).score,10);
  assert.equal(context.setupQuality('PE',{m15:1,h1:1,daily:1},4,0,{ok:false}).score,2);
});
test('level targets progress in the trade direction', () => {
  for (const dir of ['CE','PE']) {
    const sign=dir==='CE'?1:-1, levels=[20,45,80].map(x=>({p:25000+sign*x,label:String(x)}));
    const p=context.targetPlan(dir,25000,15,null,200,levels);
    assert(p.d[0]>0 && p.d[1]>p.d[0] && p.d[2]>p.d[1]);
  }
});
test('performance review isolates the new strategy and applies supplied costs', () => {
  const plan={strategyVersion:'candle-quality-v1',dir:'CE',letter:'A'};
  const r=context.tradeReview([
    {status:'CLOSED',entryPrice:100,exitPrice:110,plan},
    {status:'CLOSED',entryPrice:100,exitPrice:95,plan},
    {status:'OPEN',entryPrice:100,exitPrice:120,plan},
    {status:'CLOSED',entryPrice:100,exitPrice:200,plan:{...plan,strategyVersion:'old'}}
  ],2);
  assert.equal(r.total.n,2); assert.equal(r.total.wins,1);
  assert(Math.abs(r.total.meanPct-0.5)<1e-9); assert.equal(r.groups[0].key,'CE A');
});
test('daily archive retains records on failure and deduplicates successful flushes', () => {
  const data=new Map(); let fail=false, saves=0;
  const storage={get length(){return data.size;},key:i=>[...data.keys()][i],getItem:k=>data.get(k)||null,
    setItem:(k,v)=>{if(fail)throw Error('quota');data.set(k,v);}};
  const state={log:[{id:'S1',date:'2026-12-21',lifecycle:'INVALIDATED',strike:25000,t:[110,120,130]},
    {id:'S2',date:'2026-12-22',lifecycle:'ACTIVE'}],setups:{},activeId:'S2'};
  const c=vm.createContext({SIGNAL_TEST_MODE:false,localStorage:storage,state,Map,Set,console:{warn(){}},saveState:()=>saves++});
  vm.runInContext(section('const ARCHIVE_PREFIX', 'const saveTlog'),c);
  fail=true; assert.equal(c.archiveCompletedDays('2026-12-22'),0); assert.equal(state.log.length,2);
  fail=false; assert.equal(c.archiveCompletedDays('2026-12-22'),1); assert.equal(state.log.length,1);
  assert.equal(c.archiveCompletedDays('2026-12-22'),0); assert.equal(c.allSignalRecords().length,2); assert.equal(saves,1);
});
test('engine publishes only after a confirmed candle and quality checks', async () => {
  const f=fixture(), daily={ts:[1,2,3,4],c:[1,2,3,4]};
  const storage=new Map(), doc={readyState:'loading',addEventListener(){},getElementById(){return null;},querySelector(){return null;}};
  const ctx=vm.createContext({Date:FixedDate,Intl,Math,Map,Set,Number,console,document:doc,location:{search:''},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},window:{},
    findIndex:(rows,name)=>rows.find(r=>r.name===name), getTargetExpiry:()=>({apiDate:'29-Dec-2026',dateStr:'29-Dec-2026',daysToExpiry:4})});
  const hook=`window.testHooks={tick, state:()=>state, setVolume:v=>{volumeProxy=v;}, setEarned:()=>{state.dirTrack={dir:'CE',earnedMs:300000,seen:Date.now(),paused:false};}};
    loadBaseDashboard=async()=>true; fetchIndexFeed=async()=>marketRows;
    series=async()=>fixtureIntra; cachedDaily=async()=>dailyData; vixPercentile=()=>50;
    analyse=()=>({score:6,chg:0.7,vwap:24900,parts:[]}); trendContext=()=>({m15:1,h1:1,daily:1});
    buildLevels=()=>[{p:25200,label:'PDH'}]; quoteFor=()=>({ask:100});
    chooseStrike=()=>({rec:{K:25000},type:'CE',cands:[],reasons:[]});
    makeSetup=(dir,c,gr,reason)=>({id:'S1',dir,type:dir,strike:25000,expiryApi:'29-Dec-2026',dte:4,entry:100,sl:70,t:[160,180,200],lifecycle:'ACTIVE',reason});
    renderInputs=renderLevels=renderRegime=updateFearGreedUI=renderSigLog=renderTlog=renderOpenPos=autoManage=notify=()=>{};
    renderSignal=v=>{window.lastView=v;}; pcrState={value:1,at:new Date(Date.now())};`;
  ctx.fixtureIntra=f.intra; ctx.dailyData=daily;
  ctx.marketRows=[{name:'NIFTY 50',last:f.spot,previousClose:24900,timestamp:now},
    {name:'INDIA VIX',last:15,timestamp:now},{name:'NIFTY 100',advances:80,declines:20}];
  ctx.window.DASH_ROWS_AT=now;
  const marker='if (document.readyState === "loading")';
  assert(source.includes(marker));
  vm.runInContext(source.replace(marker,hook+'\n'+marker),ctx);
  ctx.window.testHooks.setEarned(); ctx.window.testHooks.setVolume(null);
  await ctx.window.testHooks.tick(); assert.equal(ctx.window.testHooks.state().activeId,null);
  ctx.window.testHooks.setVolume(f.proxy); await ctx.window.testHooks.tick();
  assert.equal(ctx.window.testHooks.state().activeId,'S1',JSON.stringify(ctx.window.lastView));
  assert.equal(ctx.window.testHooks.state().log[0].strategyVersion,'candle-quality-v1');
});
