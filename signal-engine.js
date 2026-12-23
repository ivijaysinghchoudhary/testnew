// signal-engine.js — self-contained option signal engine, PCR/SMR, trading log, auto-refresh.
// Load AFTER shared.js and dashboard-core.js. Auto-boots; no warm-up: intraday history comes from Yahoo,
// so signals work immediately after a refresh or on a fresh device.
/* r2:timing */
const MKT_TIMING = {
  cashCloseMin: 930,
  niftyCloseMin: 945,
  niftyExpiryCloseMin: 930,
  lastEntryMin: 900,
  scanEndMin: 885,
  exitBufferMin: 5
};
/* r2:block */
const ENTRY_RULES = {
  minDte: 1,                  // roll only when < 1 trading day (0-DTE)
  minGrade: 6,
  cooldownMs: 45 * 60 * 1000, // 45-minute cooldown per direction
  noProgressMin: 60,
  noProgressPnl: -10,
  invalidateMovePct: 0.25
};
const SIGNAL_TEST_MODE = /[?&]force=1(?:&|$)/.test(location.search);
const SETUP_COOLDOWN_KEY = "marketDashboard.setupCooldown.v1" + (SIGNAL_TEST_MODE ? ".test" : "");
function setupBlockFor(dir) {
  try {
    const store = JSON.parse(localStorage.getItem(SETUP_COOLDOWN_KEY) || "{}");
    const last = store[dir];
    if (last && Date.now() - last < ENTRY_RULES.cooldownMs) {
      const minsLeft = Math.ceil((ENTRY_RULES.cooldownMs - (Date.now() - last)) / 60000);
      return { block: true, why: `${dir} in 45-min cooldown (${minsLeft}m left)` };
    }
  } catch {}
  return { block: false };
}
function markSetupCooldown(dir) {
  try {
    const store = JSON.parse(localStorage.getItem(SETUP_COOLDOWN_KEY) || "{}");
    store[dir] = Date.now();
    localStorage.setItem(SETUP_COOLDOWN_KEY, JSON.stringify(store));
  } catch {}
}
(function () {
"use strict";

const CFG = Object.assign({
  worker: "https://nse-proxy.ivijaysinghchoudhary.workers.dev",   // proxy forwards NSE paths under /nse/
  pcrEndpoint: null,          // set e.g. "https://.../pcr" if your Worker uses a different path
  vixAvoid: 20,               // stand aside when India VIX >= this
  vixPctAvoid: 92,            // ...or 1y percentile >= this
  eventDays: [],              // ["2026-12-19"] -> sit out these dates
  forceSignals: SIGNAL_TEST_MODE, // ?force=1 computes signals outside market hours (testing)
  nearLevelPct: 0.15, minScore: 3, setupGapMin: 45, freshEntrySec:90, reassessAfterSec:300, reassessWindowSec:90,
  slPct: 0.30, riskFree: 0.065, divYield: 0.012,
  lotSize: null,              // set to your current Nifty lot size to also show ₹ cost per lot in the strike table
  refreshSec: 15, pcrEverySec: 900,
  confirmMin: 5,              // a direction must hold this many minutes before it is issued as a signal
  maxCandleAgeMin: 12,        // newest 5-min candle must be no older than this while the market is open (raise if your Yahoo feed is delayed)
  signalStartMin: 600,        // first signal at 10:00 IST (minutes after midnight) — nothing is generated earlier
  minCandles: 9,              // need at least 9 five-minute candles of TODAY (09:15–10:00) before signalling
  maxFeedAgeSec: 90,
  triggerVolumeZ: 0.5, triggerMinSamples: 5, triggerMaxAgeMin: 10,
  maxPcrAgeMin: 30, maxSourceSkewSec: 60, maxSpotCandleGapPct: 0.3,          // NSE index feed must be fresher than this while the market is open
  earlyGradePenalty: 0.5      // grade deduction during the first 15 min of the window (10:00–10:15)
}, window.DASH_CFG || {});
window.DASH_CFG = CFG;

const $ = id => document.getElementById(id);
const setText = (id, t) => { const e = $(id); if (e) e.textContent = t; };
const setHTML = (id, h) => { const e = $(id); if (e) e.innerHTML = h; };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const num = (n, d = 2) => (n == null || !isFinite(n)) ? "—" : Number(n).toFixed(d);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const round05 = x => Math.max(0.05, Math.round(x * 20) / 20);

function ist(d = new Date()) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(d);
  const g = t => p.find(x => x.type === t).value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, mins: +g("hour") * 60 + +g("minute"), hm: `${g("hour")}:${g("minute")}`, hms: `${g("hour")}:${g("minute")}:${g("second")}`, dow: g("weekday") };
}
const istDateOf = ms => ist(new Date(ms)).date;

function session() {
  const t = ist();
  let trading = !["Sat", "Sun"].includes(t.dow);
  try { if (typeof isTradingDayDate === "function") trading = !!isTradingDayDate(new Date(t.date + "T12:00:00")); } catch {}
  return { t, trading, open: trading && t.mins >= 555 && t.mins < 930, active: trading && t.mins >= CFG.signalStartMin && t.mins <= 900 };
}

// ───────── Black-Scholes (premium ESTIMATE; VIX used as IV) ─────────
function ncdf(x) { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; }
function bs(S, K, T, iv, type) {
  const r = CFG.riskFree, q = CFG.divYield;
  if (T <= 0) return Math.max(0, type === "CE" ? S - K : K - S);
  const sd = iv * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + iv * iv / 2) * T) / sd, d2 = d1 - sd;
  const df = Math.exp(-r * T), dq = Math.exp(-q * T);
  return type === "CE" ? S * dq * ncdf(d1) - K * df * ncdf(d2) : K * df * ncdf(-d2) - S * dq * ncdf(-d1);
}
function expiryMs(apiDate) {
  const [d, m, y] = apiDate.split("-"), mi = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"].indexOf(m);
  return Date.UTC(+y, mi, +d, 10, 0, 0); // 15:30 IST
}

// ───────── Persistence ─────────
const ST_KEY = "dash.engine.v2" + (SIGNAL_TEST_MODE ? ".test" : ""), LEGACY_KEY = "dash.engine.v1", PCR_KEY = "dash.pcrHist.v2";
function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(ST_KEY) || "null");
    if (saved && saved.setups && Array.isArray(saved.log)) return saved;
    const old = SIGNAL_TEST_MODE ? null : JSON.parse(localStorage.getItem(LEGACY_KEY) || "null");
    if (old && old.setups) {
      const setups = {}, log = [];
      for (const raw of Object.values(old.setups)) {
        if (!raw || !raw.id) continue;
        const setup = { ...raw, lifecycle: "INVALIDATED", invalidReason: "Legacy setup archived during migration", invalidMs: Date.now(), date: raw.date || old.date };
        setups[setup.id] = setup; log.push(setup);
      }
      for (const raw of old.log || []) if (!log.some(x => x.type === raw.type && x.strike === raw.strike && x.createdHM === raw.t)) log.push({ ...raw, createdHM: raw.t, date: old.date, lifecycle: "ARCHIVED" });
      return { date: ist().date, setups, log, activeId: null };
    }
  } catch (e) { console.warn("Signal history could not be loaded", e); }
  return { date: ist().date, setups: {}, log: [], activeId: null };
}
let state = loadState();
const saveState = () => { try { localStorage.setItem(ST_KEY, JSON.stringify(state)); } catch (e) { console.warn("Signal history could not be saved", e); } };
const ARCHIVE_PREFIX = "marketDashboard.signalArchive.v1." + (SIGNAL_TEST_MODE ? "test." : "live.");
function archivedSignals() {
  const rows=[];
  try {
    for(let i=0;i<localStorage.length;i++) {
      const key=localStorage.key(i);
      if(!key?.startsWith(ARCHIVE_PREFIX)) continue;
      try { const data=JSON.parse(localStorage.getItem(key)||"[]"); if(Array.isArray(data)) rows.push(...data); }
      catch(e) { console.warn("Signal archive could not be read", key, e); }
    }
  } catch(e) { console.warn("Signal archive unavailable", e); }
  return rows;
}
function signalRecordKey(r) { return r.id || `${r.date}|${r.createdHM||r.t}|${r.type}|${r.strike}`; }
function allSignalRecords() {
  const byId=new Map();
  for(const r of [...archivedSignals(),...state.log]) if(r) byId.set(signalRecordKey(r),r);
  return [...byId.values()].sort((a,b)=>String(a.date||"").localeCompare(String(b.date||"")) || (a.createdMs||0)-(b.createdMs||0));
}
function archiveCompletedDays(today) {
  const days=new Map();
  for(const r of state.log) {
    if(!r?.date || !/^\d{4}-\d{2}-\d{2}$/.test(r.date) || r.date>=today || r.lifecycle==="ACTIVE") continue;
    if(!days.has(r.date)) days.set(r.date,[]);
    days.get(r.date).push(r);
  }
  const saved=new Set();
  for(const [date,rows] of days) try {
    const key=ARCHIVE_PREFIX+date, prior=JSON.parse(localStorage.getItem(key)||"[]");
    if(!Array.isArray(prior)) throw Error("Invalid existing archive");
    const merged=new Map(prior.map(r=>[signalRecordKey(r),r]));
    for(const r of rows) merged.set(signalRecordKey(r),r);
    const payload=JSON.stringify([...merged.values()]);
    localStorage.setItem(key,payload);
    if(localStorage.getItem(key)!==payload) throw Error("Archive verification failed");
    for(const r of rows) saved.add(signalRecordKey(r));
  } catch(e) { console.warn("Daily archive failed; records retained in signal history", date, e); }
  if(saved.size) {
    state.log=state.log.filter(r=>!saved.has(signalRecordKey(r)));
    for(const [id,r] of Object.entries(state.setups)) if(saved.has(signalRecordKey(r)) && id!==state.activeId && id!==state.lastShownId) delete state.setups[id];
    saveState();
  }
  return saved.size;
}
const saveTlog = () => { try { localStorage.setItem(TLOG_LS_KEY, JSON.stringify({ entries: tlogEntries })); } catch {} };
function loadPcrHist() { const today = ist().date; try { const s = JSON.parse(localStorage.getItem(PCR_KEY) || "null"); if (s && s.date === today) return s; } catch {} return { date: today, pts: [] }; }
let pcrHist = loadPcrHist();
const savePcrHist = () => { try { localStorage.setItem(PCR_KEY, JSON.stringify(pcrHist)); } catch {} };
function invalidateSetup(s, why, spot) {
  s.lifecycle = "INVALIDATED"; s.invalidReason = why; s.invalidMs = Date.now(); s.invalidSpot = Number.isFinite(spot) ? spot : null;
  state.log = state.log.map(r => r.id === s.id ? { ...s } : r);
  markSetupCooldown(s.dir); state.activeId = null; state.lastShownId = s.id; saveState();
}
function rollSignalDay() {
  const today = ist().date;
  if (state.date !== today) {
    const s = state.setups[state.activeId];
    if (s && s.lifecycle === "ACTIVE") invalidateSetup(s, "Trading day ended", null);
    state.date = today; state.activeId = null; state.lastShownId = null; state.dirTrack = null; saveState(); renderSigLog();
  }
  if(archiveCompletedDays(today)) renderSigLog();
  if (pcrHist.date !== today) { pcrHist = { date: today, pts: [] }; savePcrHist(); drawPcrChart(); }
}
// ───────── Data helpers ─────────
async function series(sym, range, interval, ttl) {
  const j = await yahooChart(sym, range, interval, ttl);
  const r = j.chart.result[0], q = r.indicators.quote[0];
  return { ts: (r.timestamp || []).map(t => t * 1000), o: q.open || [], h: q.high || [], l: q.low || [], c: q.close || [], v: q.volume || [] };
}
const dailyCache = {};
async function cachedDaily(sym, range) {
  const k = sym + range, c = dailyCache[k];
  if (c && Date.now() - c.at < 30 * 60 * 1000) return c.data;
  const data = await series(sym, range, "1d", 600000);
  dailyCache[k] = { at: Date.now(), data };
  return data;
}
function vixPercentile(vix, hist) {
  const xs = hist.c.filter(x => x != null);
  if (xs.length < 30) return null;
  return xs.filter(x => x <= vix).length / xs.length * 100;
}

// ───────── PCR / SMR (real option-chain OI via Worker) ─────────
let pcrState = { value: null, at: null, src: null, err: null };
// Parse NSE timestamps explicitly in IST. Unknown timestamps remain unknown.
function sourceTime(v) {
  if (typeof v === "number") return v > 1e12 ? v : v > 1e9 ? v * 1000 : null;
  if (typeof v !== "string") return null;
  const m = v.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const month = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(m[2].toLowerCase());
    return month < 0 ? null : Date.UTC(+m[3], month, +m[1], +m[4], +m[5] - 330, +(m[6] || 0));
  }
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(v)) return null;
  const t = Date.parse(v); return Number.isFinite(t) ? t : null;
}
const positive = n => Number.isFinite(n) && n > 0;
function freshTime(t, maxMs, now = Date.now()) {
  return Number.isFinite(t) && t <= now + CFG.maxSourceSkewSec * 1000 && now - t <= maxMs;
}
function timestampCheck(label,row,now=Date.now()){
  const raw=row?.timestamp || row?.lastUpdateTime || row?.lastUpdate;
  if(raw==null || raw==="")return {label:label+" · missing",ok:false};
  const at=sourceTime(raw),ok=freshTime(at,CFG.maxFeedAgeSec*1000,now);
  if(!Number.isFinite(at))return {label:label+" · unrecognised: "+String(raw).slice(0,48),ok:false};
  const minuteOnly=typeof raw==="string" && /^\d{2}-[A-Za-z]{3}-\d{4}[ T]\d{2}:\d{2}$/.test(raw);
  const age=Math.floor((now-at)/1000),low=minuteOnly?Math.max(0,age-59):Math.max(0,age);
  const stamp=new Date(at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",...(minuteOnly?{}:{second:"2-digit"}),hour12:false})+" IST";
  let detail;
  if(age < -CFG.maxSourceSkewSec)detail="future by "+(-age)+"s";
  else if(minuteOnly && !ok && low<=CFG.maxFeedAgeSec)detail="freshness uncertain · "+low+"–"+Math.max(0,age)+"s old";
  else if(!ok)detail="stale · "+(minuteOnly?low+"–"+Math.max(0,age):Math.max(0,age))+"s old";
  else detail="age "+(minuteOnly?low+"–"+Math.max(0,age):Math.max(0,age))+"s";
  return {label:label+" · "+detail+" · "+stamp+(row?.timestampScope==="shared"?" · shared NSE time":""),ok};
}
function parsePcr(j) {
  if (j == null) return null;
  for (const v of [j.pcr, j.PCR, j.data && j.data.pcr, j.nifty && j.nifty.pcr]) if (typeof v === "number" && isFinite(v) && v > 0) return v;
  const f = j.filtered;
  if (f && f.CE && f.PE && f.CE.totOI > 0) return f.PE.totOI / f.CE.totOI;
  const rows = (j.records && j.records.data) || (Array.isArray(j.data) ? j.data : null);
  if (rows) {
    let ce = 0, pe = 0;
    rows.forEach(r => { if (r.CE) ce += +r.CE.openInterest || 0; if (r.PE) pe += +r.PE.openInterest || 0; });
    if (ce > 0 && pe > 0) return pe / ce;
  }
  return null;
}
async function fetchJson(url, ms = 7000) {
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { signal: ac.signal }); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); }
  finally { clearTimeout(to); }
}
let optionBook=null;
let optionBookError="Waiting for option chain";
async function refreshOptionBook(){
  if(!session().open){optionBook=null;return;}
  const exp=getTargetExpiry().apiDate,w=CFG.worker.endsWith("/")?CFG.worker.slice(0,-1):CFG.worker;
  const urls=[w+"/nse/api/option-chain-v3?type=Indices&symbol=NIFTY&expiry="+encodeURIComponent(exp),w+"/nse/api/option-chain-indices?symbol=NIFTY"];
  for(const url of urls)try{
    const j=await fetchJson(url),at=sourceTime(j.records?.timestamp||j.timestamp),rows=j.records?.data||j.filtered?.data||j.data;
    if(!Array.isArray(rows)||!freshTime(at,90000)||!isSessionTimestamp(at,session().t.date)||!session().open)continue;
    const quotes=[];for(const row of rows)for(const dir of ["CE","PE"]){
      const x=row[dir];if(!x)continue;
      const bid=Number(x.bidprice??x.bidPrice),ask=Number(x.askPrice??x.askprice),volume=Number(x.totalTradedVolume),oi=Number(x.openInterest);
      if(![bid,ask,volume,oi].every(positive)||ask<bid)continue;
      const spread=(ask-bid)/((ask+bid)/2)*100, strike=Number(x.strikePrice??row.strikePrice),expiry=x.expiryDate||row.expiryDate||exp;
      if(spread<=5&&positive(strike))quotes.push({dir,strike,expiry,bid,ask,volume,oi,spread,at});
    }
    if(quotes.length){optionBook={at,quotes};optionBookError="";return;}
  }catch(e){optionBookError=String(e.message||e);}
  optionBook=null;optionBookError="No fresh liquid quotes returned by either chain endpoint";
}
let lastIndexRetry=0;
function indexRows(feed){return Array.isArray(feed?.data)?feed.data.map(r=>{const own=r.timestamp||r.lastUpdateTime||r.lastUpdate;return {...r,timestamp:own||feed.timestamp,timestampScope:own?"instrument":"shared"};}):null;}
async function fetchIndexFeed(){
  const first=await nseAPI("/api/allIndices"),rows=indexRows(first);
  const fresh=rs=>{const n=rs&&findIndex(rs,"NIFTY 50"),v=rs&&findIndex(rs,"INDIA VIX");return n&&v&&[n,v].every(r=>freshTime(sourceTime(r.timestamp),CFG.maxFeedAgeSec*1000));};
  if(fresh(rows)||Date.now()-lastIndexRetry<60000)return rows;
  lastIndexRetry=Date.now();
  try{const retry=indexRows(await nseAPI("/api/allIndices?_="+Date.now()));
    if(fresh(retry))return retry;
    const stamp=rs=>Math.min(...["NIFTY 50","INDIA VIX"].map(k=>sourceTime(findIndex(rs||[],k)?.timestamp)||0));
    return stamp(retry)>stamp(rows)?retry:rows;
  }catch{return rows;}
}
function quoteFor(dir,strike,expiry){
  if(!optionBook||!session().open||!freshTime(optionBook.at,90000))return null;
  return optionBook.quotes.find(q=>q.dir===dir&&q.strike===strike&&String(q.expiry).toLowerCase()===String(expiry).toLowerCase())||null;
}
async function fetchPCR() {
  const W = CFG.worker.replace(/\/$/, "");
  let remembered = null; try { remembered = localStorage.getItem("dash.pcrEndpoint"); } catch {}
  let v3 = null; try { v3 = `${W}/nse/api/option-chain-v3?type=Indices&symbol=NIFTY&expiry=${getTargetExpiry().apiDate}`; } catch {}
  const list = [CFG.pcrEndpoint, remembered,
    `${W}/nse/api/option-chain-indices?symbol=NIFTY`,   // classic NSE option chain via your proxy
    v3,                                                 // newer NSE endpoint (needs expiry)
    `${W}/pcr`].filter(Boolean);
  const tried = [...new Set(list)];
  for (const url of tried) {
    try {
      const payload = await fetchJson(url); const v = parsePcr(payload);
      if (v) { const j = payload; const value = parsePcr(j); const at = sourceTime(j.records?.timestamp || j.timestamp || j.data?.timestamp); if (!positive(value) || !freshTime(at, CFG.maxPcrAgeMin * 60000)) continue; try { localStorage.setItem("dash.pcrEndpoint", url); } catch {} return { value, at, src: url, tried: tried.length }; }
    } catch (e) { /* try next */ }
  }
  return { value: null, tried: tried.length };
}
const smrOf = pcr => pcr == null ? null : clamp((pcr - 0.5) / 1.0 * 100, 0, 100); // 0.5→0, 1.5→100 (assumed definition)

function isSessionTimestamp(ms,date) {
  if (!Number.isFinite(ms) || istDateOf(ms)!==date) return false;
  const t=ist(new Date(ms));
  return t.mins>=555 && t.mins<930 && !["Sat","Sun"].includes(t.dow);
}
async function refreshPCR() {
  const before=session();
  if (!before.open) { renderPcr(); return false; }
  const r=await fetchPCR(), now=session();
  if (!now.open || now.t.date!==before.t.date || !r.value || !isSessionTimestamp(r.at,now.t.date)) {
    pcrState.err=now.open?"PCR unavailable or source outside this session.":"Market closed.";
    renderPcr(); return false;
  }
  pcrState={value:r.value,at:new Date(r.at),src:r.src,err:null};
  window.DASH_PCR=r.value;
  if(pcrHist.date!==now.t.date) pcrHist={date:now.t.date,pts:[]};
  const bucket=Math.floor((ist(new Date(r.at)).mins-555)/15), last=pcrHist.pts.at(-1);
  if(!last || (r.at>last.at && bucket>last.bucket)) {
    pcrHist.pts.push({t:ist(new Date(r.at)).hm,v:+r.value.toFixed(3),at:r.at,bucket});
    savePcrHist();
  }
  setWorker(true,"Worker: PCR OK");renderPcr();return true;
}
let pcrChart = null;
function drawPcrChart() {
  const cv = $("pcrChart"); if (!cv || typeof Chart === "undefined") return;
  const labels = pcrHist.pts.map(p => p.t), data = pcrHist.pts.map(p => p.v);
  if (pcrChart) { pcrChart.data.labels = labels; pcrChart.data.datasets[0].data = data; pcrChart.update("none"); return; }
  pcrChart = new Chart(cv.getContext("2d"), {
    type: "line",
    data: { labels, datasets: [{ data, borderColor: "#3b82f6", backgroundColor: "rgba(59,130,246,0.10)", borderWidth: 2, pointRadius: 2, tension: 0.2, fill: true }] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } },
      scales: { x: { grid: { color: "#262626" }, ticks: { color: "#94a3b8", maxTicksLimit: 8 } }, y: { grid: { color: "#262626" }, ticks: { color: "#94a3b8" } } } }
  });
}
function renderPcr() {
  const market=session();
  const v = market.open && pcrState.at && isSessionTimestamp(pcrState.at.getTime(),market.t.date) && Date.now()-pcrState.at.getTime() <= CFG.maxPcrAgeMin*60000 ? pcrState.value : null;
  setText("pcrDataPoints", pcrHist.pts.length);
  if (v == null) {
    setText("pcrValue", "—"); setText("pcrLabel", market.open?"PCR unavailable":"Market closed · no live PCR"); setText("si-pcr", "—");
    setText("pcrLastUpdated", "—");
    setHTML("pcrDetails", `<div style="font-size:0.72rem;color:var(--red);line-height:1.6">⚠ ${esc(pcrState.err || "Waiting for first PCR fetch…")}<br><span style="color:var(--muted)">Real PCR needs the Worker option-chain endpoint. Set <code>DASH_CFG.pcrEndpoint</code> (a URL returning <code>{pcr:n}</code> or the NSE option-chain JSON). New signals require fresh PCR.</span></div>`);
    setText("pcrStorageStatus", market.open?(pcrState.err || "Waiting for PCR…"):"Market closed · capture paused");
  } else {
    const smr = smrOf(v);
    setText("pcrValue", v.toFixed(2));
    const pv = $("pcrValue"); if (pv) pv.style.color = v >= 1.1 ? "#22c55e" : v <= 0.7 ? "#ef4444" : "#f59e0b";
    setText("pcrLabel", v >= 1.1 ? "High put activity (bounce-prone)" : v <= 0.7 ? "Low put activity (fall-prone)" : "Neutral");
    const bar = $("pcrBar"); if (bar) { bar.style.width = clamp((v - 0.5) / 1.0 * 100, 2, 100) + "%"; bar.style.background = pv.style.color; }
    setText("si-pcr", v.toFixed(2));
    setText("pcrLastUpdated", pcrState.at.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }));
    const smrTxt = smr > 60 ? "Market may bounce back" : smr < 20 ? "Market may fall" : "No edge (20–60)";
    const smrCol = smr > 60 ? "#22c55e" : smr < 20 ? "#ef4444" : "#f59e0b";
    setHTML("pcrDetails", `<div style="display:flex;justify-content:space-between;font-size:0.78rem;padding:6px 8px;background:var(--surface2);border-radius:6px"><span>SMR <span style="color:var(--muted);font-size:0.65rem">(PCR scaled 0–100)</span></span><strong style="color:${smrCol}">${smr.toFixed(0)} · ${smrTxt}</strong></div>`);
    setText("pcrStorageStatus", `✓ Live · ${pcrHist.pts.length} points saved locally today`);
  }
  drawPcrChart();
}

// ───────── Opening range (first 30 min = first six 5-minute candles) ─────────
function openingRange(intra) {
  if (!intra) return null;
  const idx = []; for (let i = 0; i < intra.c.length; i++) if (intra.c[i] != null && intra.h[i] != null && intra.l[i] != null) idx.push(i);
  if (idx.length < 6) return null;
  const f = idx.slice(0, 6);
  return { h: Math.max(...f.map(i => intra.h[i])), l: Math.min(...f.map(i => intra.l[i])) };
}

// ───────── Analysis ─────────
function regimeOf(vix, pct, today) {
  if (CFG.eventDays.includes(today)) return { k: "EVENT", label: "EVENT DAY", avoid: true, size: "No trade", color: "#ef4444", desc: "Configured event day — standing aside." };
  if (vix >= CFG.vixAvoid || (pct != null && pct >= CFG.vixPctAvoid)) return { k: "HIGH", label: "HIGH VOLATILITY", avoid: true, size: "No trade", color: "#ef4444", desc: `India VIX ${num(vix)}${pct != null ? ` (${pct.toFixed(0)}th pct of 1y)` : ""} — premiums expensive, moves erratic. Sitting out.` };
  if (vix >= 16) return { k: "ELEVATED", label: "ELEVATED", avoid: false, size: "Half size", color: "#f59e0b", desc: `India VIX ${num(vix)} — wider swings, reduce size.` };
  if (vix < 12.5) return { k: "LOW", label: "LOW VOLATILITY", avoid: false, size: "Normal size", color: "#3b82f6", desc: `India VIX ${num(vix)} — cheap premiums but small moves; targets may be slow.` };
  return { k: "NORMAL", label: "NORMAL", avoid: false, size: "Full size", color: "#22c55e", desc: `India VIX ${num(vix)} — normal conditions.` };
}
function buildLevels(spot, intra, daily, today) {
  const L = [];
  if (daily) {
    const idx = []; daily.ts.forEach((t, i) => { if (daily.c[i] != null && istDateOf(t) !== today) idx.push(i); });
    const last = idx[idx.length - 1];
    if (last != null) L.push({ p: daily.h[last], label: "PDH" }, { p: daily.l[last], label: "PDL" }, { p: daily.c[last], label: "PDC" });
    const w = idx.slice(-5);
    if (w.length >= 3) L.push({ p: Math.max(...w.map(i => daily.h[i])), label: "5D High" }, { p: Math.min(...w.map(i => daily.l[i])), label: "5D Low" });
  }
  if (intra && intra.c.length) {
    L.push({ p: Math.max(...intra.h.filter(x => x != null)), label: "Day High" }, { p: Math.min(...intra.l.filter(x => x != null)), label: "Day Low" });
    const orr = openingRange(intra);
    if (orr) L.push({ p: orr.h, label: "OR High" }, { p: orr.l, label: "OR Low" });
  }
  return L.filter(x => isFinite(x.p)).sort((a, b) => a.p - b.p);
}
function analyse(c) {
  const parts = []; let score = 0;
  const add = (label, val, txt, tip) => { score += val; parts.push({ t: `${label} ${txt}`, tip: `${tip} Contributes ${val > 0 ? "+" : ""}${val} to the score.`, cls: val > 0 ? "pos" : val < 0 ? "neg" : "neu" }); };
  const sgn = (x, d = 2) => (x >= 0 ? "+" : "") + x.toFixed(d);
  const chg = (c.spot - c.prev) / c.prev * 100;
  add("Mom", chg >= 0.6 ? 2 : chg >= 0.25 ? 1 : chg <= -0.6 ? -2 : chg <= -0.25 ? -1 : 0, sgn(chg) + "%", "Momentum: Nifty change vs previous close. ≥+0.6% = +2, ≥+0.25% = +1, mirror for falls.");

  let vwap = null, gapPct = null, trendTxt = "n/a";
  const iv = c.intra;
  if (iv && iv.c.length >= 8) {
    let pv = 0, vv = 0, sp = 0, n = 0;
    for (let i = 0; i < iv.c.length; i++) { if (iv.c[i] == null) continue; const tp = (iv.h[i] + iv.l[i] + iv.c[i]) / 3; const v = iv.v[i] || 0; pv += tp * v; vv += v; sp += tp; n++; }
    vwap = positive(c.sessionVwap) ? c.sessionVwap : vv > 0 ? pv / vv : sp / n;
    const vd = (c.spot - vwap) / vwap * 100;
    const k = iv.c.length - 1, back = iv.c[Math.max(0, k - 6)];
    const slope = back ? (iv.c[k] - back) / back * 100 : 0;
    const tv = (vd > 0.08 ? 1 : vd < -0.08 ? -1 : 0) + (slope > 0.1 ? 1 : slope < -0.1 ? -1 : 0);
    trendTxt = (vd >= 0 ? "Above" : "Below") + (positive(c.sessionVwap) ? " ETF-VWAP proxy " : " price average ") + sgn(vd) + "%";
    add("Trend", tv, trendTxt, "Trend: price vs session average (VWAP proxy) ±1, plus the last ~30 min direction ±1.");
    const o0 = iv.o.find(x => x != null);
    if (o0) {
      gapPct = (o0 - c.prev) / c.prev * 100;
      let gv = 0;
      if (gapPct > 0.3) gv = c.spot > o0 ? 1 : -1; else if (gapPct < -0.3) gv = c.spot < o0 ? -1 : 1;
      add("Gap", gv, sgn(gapPct) + "%", "Opening gap vs previous close (counts only if > ±0.3%). +1 if price is holding the gap, −1 if it is filling it (reversed for gap-downs).");
    }
  }
  const orr = openingRange(iv);
  if (orr) {
    const ov = c.spot > orr.h ? 1 : c.spot < orr.l ? -1 : 0;
    add("OR", ov, ov > 0 ? "above range" : ov < 0 ? "below range" : "inside range", `Opening range (first 30 min: ${Math.round(orr.l)}–${Math.round(orr.h)}): +1 above it, −1 below it, 0 while inside.`);
  }
  if (c.adv != null) {
    const tot = c.adv + c.dec + c.unch || 1, b = c.adv / tot * 100;
    add("Breadth", b >= 75 ? 2 : b >= 65 ? 1 : b <= 25 ? -2 : b <= 35 ? -1 : 0, Math.round(b) + "%", "Breadth: % of Nifty 100 stocks advancing. ≥75% = +2, ≥65% = +1, ≤35% = −1, ≤25% = −2.");
  }
  const smr = smrOf(c.pcr);
  if (smr != null) add("SMR", smr > 60 ? 1 : smr < 20 ? -1 : 0, smr.toFixed(0), "SMR: put/call ratio scaled 0–100. Above 60 = bounce-prone (+1), below 20 = fall-prone (−1).");
  return { score, parts, chg, vwap, gapPct, trendTxt, smr };
}
function gradeOf(score, dir, ctx) {
  let g = 3.5 + Math.abs(score) * 0.9;
  if (ctx.regime.k === "ELEVATED") g -= 0.7;
  if (ctx.vixPct != null && ctx.vixPct > 80) g -= 0.5;
  if (ctx.sess.t.mins < CFG.signalStartMin + 15) g -= CFG.earlyGradePenalty; // first 15 min of the window – still settling
  if (ctx.targetRoom != null && ctx.targetRoom < 0.3) g -= 1; // next level too close in trade direction
  if (ctx.confirm) g += 0.5;
  g = clamp(Math.round(g * 10) / 10, 0, 10);
  const letter = g >= 8.5 ? "A" : g >= 7 ? "B" : g >= 5.5 ? "C" : "D";
  return { g, letter };
}

// ───────── Realistic target planner ─────────
// Minutes left until the 15:15 auto-exit (full session when outside market hours, e.g. previews / ?force=1 tests).
function minsLeftToday() { const m = ist().mins; return (m < 555 || m > 915) ? 375 : Math.max(15, 915 - m); }
// Targets are sized on the move Nifty can realistically make in the TIME LEFT, not a full day:
//   1σ(left) = daily expected move (VIX-based) × √(minutes left / 375)
//   T1/T2/T3 = 0.35σ / 0.65σ / 1.0σ  (≈73% / 52% / 32% chance of being touched, random-walk estimate)
// Anything beyond the next key level is pulled back to just inside it, and each target is priced after time decay.
function targetPlan(dir, S, vix, levelPts, minsLeft, levels = null) {
  const sigma = S * (vix / 100) * Math.sqrt(1 / 252) * Math.sqrt(minsLeft / 375);
  const raw = [0.35, 0.65, 1.0].map(f => f * sigma);
  let d = raw.slice(), capped = false;
  if (levelPts != null && levelPts > 0 && levelPts < raw[2]) {
    capped = true;
    d = [Math.min(raw[0], levelPts * 0.5), Math.min(raw[1], levelPts * 0.75), levelPts * 0.95];
  }
  const sources = [];
  if (Array.isArray(levels) && sigma > 0) {
    const sign = dir === "CE" ? 1 : -1, minMove = Math.max(5, S*0.0005);
    const candidates = levels.map(l=>({ move:(l.p-S)*sign, label:l.label })).filter(l=>l.move>=minMove)
      .sort((a,b)=>a.move-b.move).filter((l,i,all)=>!i || l.move-all[i-1].move>=minMove);
    const caps = [1.15,1.9,2.4].map(x=>x*sigma);
    d = []; capped = false;
    for (let i=0;i<3;i++) {
      const lower = i ? d[i-1]+Math.max(minMove,sigma*0.12) : Math.min(minMove,caps[i]);
      const cap = Math.max(lower,caps[i]);
      const level = candidates.find(l=>l.move*0.95>=lower && l.move*0.95<=cap);
      // T1 stays inside the nearest obstacle when it is within the session range.
      const first = candidates[0];
      if (i===0 && first && first.move*0.95 < lower && first.move*0.95 <= cap) {
        d.push(first.move*0.95); sources.push(first.label); capped=true;
      } else if (level) { d.push(level.move*0.95); sources.push(level.label); capped=true; }
      else { d.push(Math.min(cap,Math.max(lower,raw[i]))); sources.push("expected move"); }
    }
  }
  return { sigma, d, capped, sources, minsLeft, probs: d.map(x => 2 * (1 - ncdf(x / sigma))), hold: [0.25, 0.5, 0.75].map(f => f * minsLeft) };
}

// ───────── Strike selection ─────────
function greeks(S, K, T, iv, type) {
  const r = CFG.riskFree, q = CFG.divYield, price = bs(S, K, T, iv, type);
  let delta;
  if (T <= 0) delta = type === "CE" ? (S > K ? 1 : 0) : (S < K ? -1 : 0);
  else { const sd = iv * Math.sqrt(T), d1 = (Math.log(S / K) + (r - q + iv * iv / 2) * T) / sd; delta = type === "CE" ? Math.exp(-q * T) * ncdf(d1) : Math.exp(-q * T) * (ncdf(d1) - 1); }
  const decay = price > 0 ? (price - bs(S, K, Math.max(0.0001, T - 1 / 365), iv, type)) / price : 0; // fraction of premium lost per calendar day
  return { price, delta: Math.abs(delta), decay };
}
// Picks which strike to buy and explains why. x = { S, vix, exp, grade, room (% to next level), levelPts, regime }
function chooseStrike(dir, x) {
  const sgn = dir === "CE" ? 1 : -1, S = x.S, iv = x.vix / 100;
  const T = Math.max(0.0005, (expiryMs(x.exp.apiDate) - Date.now()) / (365 * 864e5)), dte = T * 365;
  const atm = Math.round(S / 50) * 50, plan = targetPlan(dir, S, x.vix, x.levelPts == null ? null : x.levelPts, minsLeftToday());
  const TAG = { "-100": "ITM2", "-50": "ITM1", "0": "ATM", "50": "OTM1", "100": "OTM2" };
  const cands = [-100, -50, 0, 50, 100].map(off => {
    const K = atm + sgn * off, g = greeks(S, K, T, iv, dir);
    const p1 = bs(S + sgn * plan.d[0], K, Math.max(0.0001, T - plan.hold[0] / (60 * 24 * 365)), iv, dir);
    return { off, tag: TAG[off], K, prem: g.price, delta: g.delta, decay: g.decay,
      g1: g.price > 0.05 ? p1 / g.price - 1 : null,                       // premium gain if spot moves 0.3× expected daily move
      cushion: g.delta > 0.01 ? CFG.slPct * g.price / g.delta : null };     // spot points against you that cost the planned SL
  });
  const L = x.grade.letter, reasons = [];
  let off = 0;
  if (dte <= 1.5) {
    reasons.push(`Only ${dte.toFixed(1)} day(s) to expiry — OTM premium would decay too fast`);
    if (L === "B") { off = -50; reasons.push("Grade B this close to expiry → one strike ITM for higher delta"); }
    else reasons.push("ATM keeps the best delta-to-decay balance");
  } else if (L === "A" && (x.room == null || x.room >= 0.5) && x.vix < 16 && dte >= 2) {
    off = 50; reasons.push("Grade A, ≥0.5% room to the next level and calm volatility → one strike OTM for extra gearing");
  } else if (x.regime.k === "ELEVATED" || (x.room != null && x.room < 0.3)) {
    off = -50;
    reasons.push(x.regime.k === "ELEVATED" ? "Elevated VIX → one strike ITM (more intrinsic value, less expensive time/volatility premium)"
                                          : "Next key level is under 0.3% away → one strike ITM so the trade doesn't need a big move");
  } else reasons.push("Default: ATM — best balance of delta, cost and decay");
  let rec = cands.find(c => c.off === off);
  if (off > 0 && rec.prem < 20) { rec = cands.find(c => c.off === 0); reasons.push("OTM premium under ₹20 is thin/illiquid → ATM instead"); }
  else if (off > 0 && rec.decay > 0.15) { rec = cands.find(c => c.off === 0); reasons.push(`OTM would lose ~${(rec.decay * 100).toFixed(0)}% of its value per day → ATM instead`); }
  return { type: dir, atm, dte, dteTrading: x.exp.daysToExpiry, rec, cands, reasons };
}

window.DASH_targetPlan = targetPlan; window.DASH_chooseStrike = chooseStrike; // exposed for console testing: DASH_chooseStrike('CE', {...})

// Brief feed interruptions preserve earned confirmation time without crediting the gap.
const CONFIRM_MAX_GAP_MS = 120000, CONFIRM_MAX_STEP_MS = 75000;
function pauseDirectionTrack() {
  const t = state.dirTrack;
  if (t?.dir && !t.paused) { t.paused = true; saveState(); }
}
function trackDir(dir) {
  const now = Date.now(), t = state.dirTrack;
  if (!dir) { if (t) { state.dirTrack = null; saveState(); } return 0; }
  const gap = now - (t?.seen || 0);
  if (!t || t.dir !== dir || !Number.isFinite(t.earnedMs) || gap < 0 || gap > CONFIRM_MAX_GAP_MS) {
    // Legacy wall-clock tracks are restarted because their gaps cannot be verified.
    state.dirTrack = { dir, earnedMs: 0, seen: now, paused: false };
  } else {
    if (!t.paused && gap <= CONFIRM_MAX_STEP_MS) t.earnedMs += gap;
    t.seen = now; t.paused = false;
  }
  saveState();
  return state.dirTrack.earnedMs / 60000;
}

// ───────── Setup tracking ─────────
const ageMin = ms => (Date.now() - ms) / 60000;
function makeSetup(dir, c, grade, reason, exp, levels, pick) {
  const type = dir === "CE" ? "CE" : "PE", S = c.spot, K = pick.rec.K, iv = c.vix / 100, sgn = dir === "CE" ? 1 : -1;
  const T = Math.max(0.0005, (expiryMs(exp.apiDate) - Date.now()) / (365 * 864e5));
  const entry = quoteFor(dir,K,exp.apiDate)?.ask || round05(bs(S, K, T, iv, type));
  const nx = dir === "CE" ? levels.res : levels.sup;
  const plan = targetPlan(dir, S, c.vix, nx ? Math.abs(nx.p - S) : null, minsLeftToday(), levels.all);
  const tg = plan.d.map((d, i) => round05(bs(S + sgn * d, K, Math.max(0.0001, T - plan.hold[i] / (60 * 24 * 365)), iv, type)));
  const sl = round05(entry * (1 - CFG.slPct));
  const gain1 = entry > 0 ? tg[0] / entry - 1 : 0;
  const EM = S * iv * Math.sqrt(1 / 252);
  const lvlTxt = nx ? `${nx.label} ${Math.round(nx.p)}` : null;
  const basis = `Sized for the ${Math.round(plan.minsLeft)} min left in the session (1σ ≈ ±${Math.round(plan.sigma)} pts at VIX ${num(c.vix)}), priced after time decay. ` +
    (plan.sources.length ? `T1/T2/T3 sources: ${plan.sources.join(" / ")}. Further targets may require breaking earlier levels. ` : plan.capped && lvlTxt ? `Capped just below ${dir === "CE" ? "resistance" : "support"} ${lvlTxt}. ` : lvlTxt ? `Next ${dir === "CE" ? "resistance" : "support"}: ${lvlTxt}. ` : "") +
    `The % is the approximate chance Nifty touches that level (random-walk estimate, not a guarantee).` +
    (gain1 < 0.10 ? ` ⚠ T1 is only +${Math.round(gain1 * 100)}% — thin reward for the risk; consider skipping.` : "");
  return { id: "S" + Date.now(), dir, type, strike: K, expiry: exp.dateStr, expiryApi: exp.apiDate, createdMs: Date.now(), createdHM: ist().hm,
    strikeTag: pick.rec.tag, strikeWhy: pick.reasons, alts: pick.cands.map(a => ({ K: a.K, tag: a.tag, prem: +a.prem.toFixed(2), delta: +a.delta.toFixed(2), decay: +a.decay.toFixed(3), g1: a.g1 == null ? null : +a.g1.toFixed(3), cushion: a.cushion == null ? null : Math.round(a.cushion) })),
    dte: +(T * 365).toFixed(1), dteTrading: exp.daysToExpiry,
    spotAtPlan: S, iv: c.vix, entry, sl, t: tg, tpts: plan.d.map(d => Math.round(S + sgn * d)), tprob: plan.probs.map(p => +p.toFixed(2)),
    date: ist().date, lifecycle: "ACTIVE", score: c.score, vix: c.vix, pcr: c.pcr, parts: c.parts || [],
    mtf: c.mtf, metrics: { mfePct: 0, maePct: 0, t1Ms: null }, grade: grade.g, letter: grade.letter, EM: Math.round(EM), basis, reason, status: "NEW" };
}
function estPremium(setup, spot) {
  const T = Math.max(0.0005, (expiryMs(setup.expiryApi) - Date.now()) / (365 * 864e5));
  return bs(spot, setup.strike, T, setup.iv / 100, setup.type);
}

// ───────── Rendering ─────────
let current = { setupKey: null, spot: null, est: null, dataPaused: true };
function entryDecision(s){
const no=label=>({allowed:false,label});
if(!s||s.lifecycle!=="ACTIVE"||state.activeId!==s.id||SIGNAL_TEST_MODE||!session().active||current.dataPaused)return no("Entry paused");
const x=current.entryContext,q=quoteFor(s.dir,s.strike,s.expiryApi),now=Date.now();
if(!x||x.id!==s.id||now>x.until||!q)return no("Fresh data and quote required");
if(x.levelBlocked)return no("Entry blocked near a key level");
if(!x.qualified)return no(x.reason || "Current setup needs confirmation");
const age=now-s.createdMs;if(!Number.isFinite(age)||age<0)return no("Invalid signal time");
if(age<90000)return {allowed:true,q,label:"Fresh entry · "+Math.ceil((90000-age)/1000)+"s"};
if(age<300000)return {allowed:true,q,label:"Confirmed entry · "+Math.ceil((300000-age)/1000)+"s"};
if(current.approval?.id===s.id && now>=current.approval.at && now-current.approval.at<90000)return {allowed:true,q,label:"Reassessed entry"};
return {allowed:false,reassess:true,label:"Monitoring only · reassess entry"};}
function entryUI(s){const d=entryDecision(s),e=$("sigEntryValidity");if(e)e.textContent=d.label;for(const id of ["sigUseLiveBtn","sigConfirmBtn"]){const b=$(id);if(b)b.disabled=!d.allowed;}const b=$("sigReassessBtn");if(b){b.hidden=!d.reassess;b.disabled=!d.reassess;}}
window.reassessSignalEntry=()=>{const s=state.setups[current.setupKey];if(entryDecision(s).reassess){current.approval={id:s.id,at:Date.now()};entryUI(s);}};
function renderStrike(v) {
  const s = v.setup, pk = v.pick;
  const box = document.querySelector(".sig-strike-box"); if (!box) return;
  let el = $("sigStrikeAlt"); if (!el) { el = document.createElement("div"); el.id = "sigStrikeAlt"; box.appendChild(el); }
  const cands = s && s.alts ? s.alts : pk ? pk.cands.map(a => ({ K: a.K, tag: a.tag, prem: a.prem, delta: a.delta, decay: a.decay, g1: a.g1, cushion: a.cushion == null ? null : Math.round(a.cushion) })) : null;
  const recK = s ? s.strike : pk ? pk.rec.K : null, why = s ? s.strikeWhy : pk ? pk.reasons : null;
  if (!cands) { el.innerHTML = ""; return; }
  const type = s ? s.type : pk.type, lot = CFG.lotSize;
  const th = "padding:3px 6px;text-align:right;color:var(--muted);font-weight:600;font-size:0.58rem;text-transform:uppercase;letter-spacing:0.05em";
  const td = "padding:4px 6px;text-align:right";
  const rows = cands.map(a => {
    const rec = a.K === recK;
    return `<tr style="${rec ? "background:rgba(59,130,246,0.14);font-weight:700" : ""}"><td style="${td};text-align:left">${rec ? "★ " : ""}${a.K} ${type} <span style="color:var(--muted);font-weight:500">${a.tag}</span></td><td style="${td}">₹${a.prem.toFixed(2)}</td><td style="${td}">${a.delta.toFixed(2)}</td><td style="${td};color:#22c55e">${a.g1 == null ? "—" : "+" + Math.round(a.g1 * 100) + "%"}</td><td style="${td}">${(a.decay * 100).toFixed(1)}%</td><td style="${td}">${a.cushion == null ? "—" : a.cushion + " pts"}</td>${lot ? `<td style="${td}">₹${Math.round(a.prem * lot).toLocaleString("en-IN")}</td>` : ""}</tr>`;
  }).join("");
  el.innerHTML = `<div style="margin-top:8px;overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:0.68rem"><thead><tr><th style="${th};text-align:left">Strike</th><th style="${th}" title="Estimated premium (model)">Est ₹</th><th style="${th}" title="Delta: premium change per 1 point of Nifty">Delta</th><th style="${th}" title="Premium gain if Nifty moves 0.3× its expected daily range in your direction (Target 1)">T1 gain</th><th style="${th}" title="Share of premium lost per calendar day to time decay">Decay/day</th><th style="${th}" title="How many Nifty points against you before the planned stop-loss is hit">SL room</th>${lot ? `<th style="${th}">₹/lot</th>` : ""}</tr></thead><tbody>${rows}</tbody></table></div>` +
    `<div style="margin-top:6px;font-size:0.66rem;line-height:1.55;color:var(--muted2)"><b style="color:var(--text)">Why ${esc((cands.find(a => a.K === recK) || {}).tag || "")}:</b> ${(why || []).map(esc).join(" · ")}${s ? "" : ` <span style="color:var(--muted)">(preview — no entry setup yet)</span>`}</div>`;
}
function renderSignal(v) {
  const card = $("sigCard"); if (card) card.className = "signal-card " + v.cls;
  const dir = $("sigDirection"); if (dir) { dir.textContent = v.headline; dir.style.color = v.color || ""; }
  setText("sigSubtitle", v.subtitle);
  const cb = $("sigConfBadge"); if (cb) { cb.className = "sig-confidence " + (v.letter === "A" ? "conf-high" : v.letter === "B" ? "conf-medium" : "conf-low"); cb.title = "Confidence follows the grade: HIGH = A, MEDIUM = B, LOW = C or D."; cb.textContent = "● " + (v.letter ? ({ A: "HIGH", B: "MEDIUM", C: "LOW", D: "LOW" }[v.letter]) : "—"); }
  const wb = $("sigWaitBanner"); if (wb) { wb.style.display = v.banner ? "block" : "none"; wb.textContent = v.banner || ""; }
  const sm = $("setupMonitor"); if (sm) { sm.style.display = v.monitor ? "block" : "none"; sm.innerHTML = v.monitor || ""; }

  const g = v.grade;
  setText("probNum", g == null ? "—" : g.toFixed(1));
  const col = g == null ? "#f59e0b" : g >= 7 ? "#22c55e" : g >= 5.5 ? "#f59e0b" : "#ef4444";
  const pn = $("probNum"); if (pn) pn.style.color = col;
  const arc = $("probArc"); if (arc) { arc.style.strokeDashoffset = 176 * (1 - (g || 0) / 10); arc.setAttribute("stroke", col); }
  const pb = $("probBar"); if (pb) { pb.style.width = ((g || 0) * 10) + "%"; pb.style.background = col; }
  const pl = $("probLabel"); if (pl) { pl.textContent = g == null ? "Grading setup..." : `Grade ${v.letter} · ${g.toFixed(1)}/10`; pl.style.color = col; pl.title = "Setup quality combines trend, expiry, estimated reward/risk and candle confirmation. Provisional plans may show a directional grade. Grades are not win probabilities."; }
  setHTML("probBreakdown", (v.parts || []).map(p => `<span class="prob-pill ${p.cls}" title="${esc(p.tip || "")}" style="cursor:help">${esc(p.t)}</span>`).join(""));

  const s = v.setup;
  const metrics = s?.metrics;
  setText("sigMetrics", metrics ? `Observed underlying move · favourable ${num(metrics.mfePct)}% · adverse ${num(metrics.maePct)}% · T1 ${metrics.t1Ms ? Math.max(0,(metrics.t1Ms-s.createdMs)/60000).toFixed(1) + " min" : "not observed"} · completed candles only` : "");
  const dteTxt = (d, t) => d == null ? "" : ` · DTE ${d < 3 ? d.toFixed(1) : Math.round(d)}d${t != null ? " (" + t + " trading)" : ""}`;
  setText("sigStrike", s ? `${s.strike} ${s.type}${s.strikeTag ? " (" + s.strikeTag + ")" : ""} · ${s.expiry}${dteTxt(s.dte, s.dteTrading)}` : v.pick ? `${v.pick.rec.K} ${v.pick.type} (${v.pick.rec.tag}) · preview${dteTxt(v.pick.dte, v.pick.dteTrading)}` : "—");
  renderStrike(v);
  setText("sigEntryPrice", s ? "₹" + s.entry.toFixed(2) : "—");
  setText("sigEntryRange", s ? `Range: ₹${(s.entry * 0.97).toFixed(2)} to ₹${(s.entry * 1.03).toFixed(2)}` : "Range: — to —");
  setText("sigExitPrice", s ? "₹" + s.sl.toFixed(2) : "—");
  setText("sigExitNote", `${Math.round(CFG.slPct * 100)}% of premium`);
  ["sigT1", "sigT2", "sigT3"].forEach((id, i) => {
    const el = $(id); if (!el) return;
    if (!s) { el.textContent = "—"; return; }
    const gain = s.entry > 0 ? Math.round((s.t[i] / s.entry - 1) * 100) : null;
    const sub = [s.tpts ? "Nifty " + s.tpts[i].toLocaleString("en-IN") : "", s.tprob ? "~" + Math.round(s.tprob[i] * 100) + "% chance" : ""].filter(Boolean).join(" · ");
    el.innerHTML = `₹${s.t[i].toFixed(2)}${gain != null ? ` <span style="color:#22c55e;font-size:0.62rem">+${gain}%</span>` : ""}<div style="font-size:0.56rem;font-weight:500;color:var(--muted2);line-height:1.4">${esc(sub)}</div>`;
  });
  setText("sigTargetBasis", s ? "Target basis: " + s.basis : "Target basis: waiting for a setup…");
  setText("sigSL", s ? `🛑 Stop Loss: ₹${s.sl.toFixed(2)} (${s.lifecycle === "WATCH" || s.lifecycle === "PROVISIONAL" ? "estimate" : "planned, locked"})` : "🛑 Stop Loss: —");
  if (s) {
    const rrPrem = (s.entry > s.sl) ? ((s.t[0] - s.entry) / (s.entry - s.sl)).toFixed(2) : "—";
    const ivVal = s.iv || (v.ctx && v.ctx.vix) || null;
    const pcrVal = v.ctx && v.ctx.pcr != null ? v.ctx.pcr : null;
    const ivCol = ivVal == null ? "var(--muted)" : ivVal < 15 ? "#22c55e" : ivVal < 20 ? "#f59e0b" : "#ef4444";
    const pcrCol = pcrVal == null ? "var(--muted)" : pcrVal >= 1.1 ? "#22c55e" : pcrVal >= 0.85 ? "#f59e0b" : "#ef4444";
    const metricsHtml = `Prem R:R <b>1:${rrPrem}</b> | <span style="color:${ivCol};font-weight:700">IV proxy ${ivVal != null ? ivVal.toFixed(1) + "%" : "—"}</span> | <span style="color:${pcrCol};font-weight:700">PCR ${pcrVal != null ? pcrVal.toFixed(2) : "—"}</span>`;
    setHTML("sigEntryNote", `${metricsHtml}<br><span style="color:var(--muted)">${s.lifecycle === "WATCH" || s.lifecycle === "PROVISIONAL" ? "Preview only. Prices and targets are estimates; entry is disabled." : "Targets use a Black-Scholes estimate with VIX as an IV proxy. Enter your real fill below."}</span>`);
    setText("sigReason", (v.reason ? v.reason + " · " : "") + `Prem R:R 1:${rrPrem} | IV proxy ${ivVal != null ? ivVal.toFixed(1) + "%" : "—"} | PCR ${pcrVal != null ? pcrVal.toFixed(2) : "—"}`);
  } else {
    setHTML("sigEntryNote", "");
    setText("sigReason", v.reason || "");
  }
  entryUI(s);
}
function renderInputs(c, a, sess) {
  setText("si-spot", "₹" + num(c.spot)); setText("si-prev", "₹" + num(c.prev));
  const sc = $("si-chg"); if (sc) { sc.textContent = (a.chg >= 0 ? "+" : "") + a.chg.toFixed(2) + "%"; sc.style.color = a.chg >= 0 ? "#22c55e" : "#ef4444"; }
  setText("si-gap", a.gapPct == null ? "—" : (a.gapPct >= 0 ? "+" : "") + a.gapPct.toFixed(2) + "%");
  setText("si-vix", num(c.vix)); setText("si-vixpct", c.vixPct == null ? "—" : c.vixPct.toFixed(0) + "th");
  setText("si-pcr", c.pcr == null ? "—" : c.pcr.toFixed(2));
  setText("si-ad", c.adv == null ? "—" : (c.dec > 0 ? (c.adv / c.dec).toFixed(2) : "∞") + ` (${c.adv}/${c.dec})`);
  setText("si-breadth", c.adv == null ? "—" : Math.round(c.adv / (c.adv + c.dec + c.unch || 1) * 100) + "% bullish");
  let mtf = "";
  if (c.intra) {
    const cl = c.intra.c.filter(x => x != null), k = cl.length - 1;
    const arrow = (x, y, th) => { const d = (x - y) / y * 100; return d > th ? "↑" : d < -th ? "↓" : "→"; };
    if (k >= 12) mtf = ` · 15m ${arrow(cl[k], cl[k - 3], 0.05)} 1H ${arrow(cl[k], cl[k - 12], 0.1)} 1D ${arrow(c.spot, c.prev, 0.25)}`;
  }
  setText("si-trend", a.trendTxt + mtf); setText("si-atm", Math.round(c.spot / 50) * 50 + " (ATM)");
  setText("si-time", sess.t.hms + " IST");
}
function renderLevels(levels, spot) {
  const chips = [];
  [levels.res, levels.sup].forEach((l, i) => { if (l) chips.push(`<span style="font-size:0.7rem;padding:2px 8px;border-radius:10px;border:1px solid var(--border2);color:${i === 0 ? "#ef4444" : "#22c55e"}">${i === 0 ? "R" : "S"}: ${l.label} ${Math.round(l.p)} (${(Math.abs(l.p - spot) / spot * 100).toFixed(2)}%)</span>`); });
  setHTML("srLevels", chips.join("") || `<span style="font-size:0.7rem;color:var(--muted)">No level data</span>`);
}
function renderRegime(r) {
  const l = $("regimeLabel"); if (l) { l.textContent = r.label; l.style.color = r.color; }
  setText("regimeDesc", r.desc);
  const z = $("regimeSizing"); if (z) { z.textContent = r.size; z.style.color = r.color; z.style.borderColor = r.color; }
}
function renderSigLog() {
  const el = $("sigLog"); if (!el) return;
  const records=allSignalRecords();
  el.innerHTML = records.length ? records.slice().reverse().map(r => `<div class="sig-log-row"><span>${esc(r.date || "—")} ${esc(r.createdHM || (typeof r.t === "string" ? r.t : ""))} · <b>BUY ${esc(r.type || r.dir)} ${esc(r.strike)}</b> · ${esc(r.expiry || "")} · ${esc(r.lifecycle || "ARCHIVED")}</span><span>${esc(r.letter)} ${num(r.grade, 1)} · Entry ₹${num(r.entry)} · SL ₹${num(r.sl)} · T1/T2/T3 ${esc((Array.isArray(r.t)?r.t:[]).map(x=>"₹"+num(x)).join(" / "))}${r.invalidReason ? " · " + esc(r.invalidReason) : ""}</span></div>`).join("") : `<div style="padding:8px;color:var(--muted)">No signals recorded yet</div>`;
}
window.exportSignalHistoryCSV = () => {
  const fields = ["date","createdHM","createdMs","id","dir","strike","expiry","lifecycle","letter","grade","strategyVersion","directionalGrade","quality","spotAtPlan","score","vix","pcr","entry","sl","t1","t2","t3","t1Spot","t2Spot","t3Spot","quoteSnapshot","sourceTimes","mtf","mfePct","maePct","timeToT1Min","reason","invalidReason","invalidMs","invalidSpot"];
  const cell = v => { let t = String(v ?? ""); if (/^[=+@\-\t\r]/.test(t) && typeof v !== "number") t = "'" + t; return '"' + t.replace(/"/g, '""') + '"'; };
  const rows = allSignalRecords().map(r => fields.map(k => cell(/^t[123]$/.test(k) ? (Array.isArray(r.t)?r.t[Number(k[1])-1]:"") : /^t[123]Spot$/.test(k) ? r.tpts?.[Number(k[1])-1] : k === "dir" ? r.dir || r.type : k === "mfePct" || k === "maePct" ? r.metrics?.[k] : k === "timeToT1Min" ? (r.metrics?.t1Ms ? (r.metrics.t1Ms-r.createdMs)/60000 : "") : k === "mtf" || k === "quality" || k === "quoteSnapshot" || k === "sourceTimes" ? JSON.stringify(r[k] || {}) : k === "invalidMs" && r[k] ? new Date(r[k]).toISOString() : r[k])).join(","));
  const url = URL.createObjectURL(new Blob([fields.join(",") + "\n" + rows.join("\n")], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = "nifty-signals-" + ist().date + ".csv"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ───────── Trading log ─────────
// Manual records describe completed user actions and never authorize an entry.
function manualTradeRecord(v, now = Date.now()) {
  const dir=v.dir, strike=Number(v.strike), entry=Number(v.entry);
  const hasExit=String(v.exit ?? "").trim()!=="", exit=hasExit?Number(v.exit):"";
  const at=Date.parse(v.date+"T"+v.time+":00+05:30");
  if(!["CE","PE"].includes(dir) || !Number.isInteger(strike) || strike<=0 ||
    !Number.isFinite(entry) || entry<=0 || (hasExit && (!Number.isFinite(exit) || exit<0)) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v.date) || !/^\d{2}:\d{2}$/.test(v.time) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(v.expiry) || v.expiry<v.date ||
    !Number.isFinite(at) || at>now) throw Error("Check the trade date, time, expiry and prices.");
  const pnl=hasExit?+((exit/entry-1)*100).toFixed(1):"";
  return {id:"M"+now+"-"+Math.random().toString(36).slice(2,9),date:v.date,time:v.time,
    direction:"BUY "+dir,strike,score:"Manual",status:hasExit?"CLOSED":"OPEN",
    entryPrice:entry,exitPrice:exit,pnlPct:pnl,
    outcome:hasExit?(pnl>0?"WIN":pnl<0?"LOSS":"FLAT"):"",
    expiry:v.expiry,notes:"Manual fill · expiry "+v.expiry,plan:null};
}
window.recordManualTrade = event => {
  event.preventDefault();
  const val=id=>$(id)?.value||"", status=$("manualTradeStatus");
  try {
    const e=manualTradeRecord({dir:val("manualDir"),strike:val("manualStrike"),
      expiry:val("manualExpiry"),date:val("manualDate"),time:val("manualTime"),
      entry:val("manualEntry"),exit:val("manualExit")});
    tlogEntries.push(e);
    try { localStorage.setItem(TLOG_LS_KEY,JSON.stringify({entries:tlogEntries})); }
    catch(err) { tlogEntries.pop(); throw Error("Could not save to browser storage."); }
    renderTlog(); renderOpenPos(current.spot);
    $("manualTradeForm").reset();
    const t=ist(); $("manualDate").value=t.date; $("manualTime").value=t.hm;
    if(status) status.textContent="Trade saved locally.";
  } catch(err) { if(status) status.textContent=String(err.message||err); }
};
function initManualTradeLog() {
  const details=$("manualTradeLog"); if(!details) return;
  details.addEventListener("toggle",()=>{
    if(!details.open) return;
    const t=ist();
    if(!$("manualDate").value) $("manualDate").value=t.date;
    if(!$("manualTime").value) $("manualTime").value=t.hm;
  });
}
function renderTlog() {
  const tb = $("tlogBody"); if (!tb) return;
  const es = tlogEntries.slice().reverse();
  tb.innerHTML = es.length ? es.map(e => {
    const pnl = e.pnlPct === "" || e.pnlPct == null ? "—" : `<b style="color:${e.pnlPct >= 0 ? "#22c55e" : "#ef4444"}">${e.pnlPct >= 0 ? "+" : ""}${e.pnlPct}%</b>`;
    return `<tr><td>${esc(e.date)}</td><td>${esc(e.time)}</td><td>${esc(e.direction)}</td><td>${esc(e.score)}</td><td>${esc(e.strike)}</td><td>${num(e.entryPrice)}</td><td>${e.exitPrice === "" || e.exitPrice == null ? "—" : num(e.exitPrice)}</td><td>${pnl}</td><td>${esc(e.status)}</td><td>${esc(e.outcome || "—")}</td><td>${esc(e.notes || "")}</td><td><button class="entry-btn" onclick="tlogDelete('${esc(e.id)}')">✕</button></td></tr>`;
  }).join("") : `<tr><td colspan="12" style="color:var(--muted);text-align:center;padding:20px">No signals logged yet</td></tr>`;
  const w = tlogEntries.filter(e => e.outcome === "WIN").length, l = tlogEntries.filter(e => e.outcome === "LOSS").length, o = tlogEntries.filter(e => e.status === "OPEN").length;
  setText("tlog-total", tlogEntries.length); setText("tlog-open", o); setText("tlog-wins", w); setText("tlog-losses", l);
  setText("tlog-winrate", w + l ? Math.round(w / (w + l) * 100) + "%" : "—");
  setText("tlogStorageStatus", "✓ Saved locally");
  renderTradeReview();
}
function tradeReview(entries, cost = null) {
  const rows = entries.filter(e=>e.status==="CLOSED" && e.plan?.strategyVersion==="candle-quality-v1" &&
    positive(Number(e.entryPrice)) && positive(Number(e.exitPrice))).map(e=>({
      dir:e.plan.dir, grade:e.plan.letter, pct:(Number(e.exitPrice)-Number(e.entryPrice)-(cost??0))/Number(e.entryPrice)*100,
      unit:Number(e.exitPrice)-Number(e.entryPrice)-(cost??0) }));
  function stats(xs) {
    const n=xs.length;
    return { n, wins:xs.filter(x=>x.unit>0).length, meanPct:n?xs.reduce((a,x)=>a+x.pct,0)/n:0,
      meanUnit:n?xs.reduce((a,x)=>a+x.unit,0)/n:0 };
  }
  return { total:stats(rows), groups:[...new Set(rows.map(r=>`${r.dir} ${r.grade}`))].sort()
    .map(key=>({key,...stats(rows.filter(r=>`${r.dir} ${r.grade}`===key))})) };
}
function renderTradeReview() {
  const out=$("tradeReview"), input=$("reviewCost"); if(!out||!input)return;
  const raw=input.value.trim(), cost=raw!=="" && input.checkValidity() && Number.isFinite(Number(raw)) && Number(raw)>=0 ? Number(raw) : null;
  const r=tradeReview(tlogEntries,cost);
  if(!r.total.n){out.textContent="No completed trades for this strategy yet.";return;}
  const line=(label,s)=>`${label} · n=${s.n} · wins ${num(100*s.wins/s.n,1)}% · mean ${num(s.meanPct,2)}% · ₹${num(s.meanUnit,2)}/unit`;
  out.textContent=[cost===null?"Gross results · costs excluded":"Net of supplied costs · one unit per trade",line("All",r.total),
    ...r.groups.map(g=>line(g.key,g)),"Small samples and manually selected fills can be misleading. This is not an out-of-sample backtest."].join("\n");
}
window.renderTradeReview=renderTradeReview;
window.tlogDelete = id => { if (!confirm("Delete this log entry?")) return; tlogEntries = tlogEntries.filter(e => e.id !== id); saveTlog(); renderTlog(); renderOpenPos(current.spot); };
function closeEntry(e, price, why) {
  e.exitPrice = +price.toFixed(2);
  e.pnlPct = +((e.exitPrice / e.entryPrice - 1) * 100).toFixed(1);
  e.status = "CLOSED"; e.outcome = e.pnlPct >= 0 ? "WIN" : "LOSS";
  e.notes = (e.notes ? e.notes + " · " : "") + why;
  saveTlog(); renderTlog(); notify(`${e.outcome} ${e.direction} ${e.strike}`, `${why} · ${e.pnlPct}%`);
}
// Position identity is taken only from the recorded fill and its original plan.
function heldExpiry(e) {
  const raw=e.plan?.expiryApi || e.expiry || (String(e.notes||"").match(/expiry (\d{4}-\d{2}-\d{2})/)||[])[1];
  if (!raw) return null;
  const m=String(raw).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(raw);
  const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return months[+m[2]-1] ? m[3]+"-"+months[+m[2]-1]+"-"+m[1] : null;
}
function heldLevels(e) {
  if (e.reviewLevels) return {sl:e.reviewLevels.sl,targets:e.reviewLevels.targets||[]};
  return {sl:e.plan?.sl,targets:Array.isArray(e.plan?.t)?e.plan.t:[]};
}
let positionMarketContext=null;
function heldMarketRead(direction,ctx) {
  if (!ctx || !["BUY CE","BUY PE"].includes(direction)) return null;
  const sign=direction==="BUY CE"?1:-1, evidence=[];
  for (const [label,value] of [["15m trend",ctx.mtf?.m15],["1h trend",ctx.mtf?.h1],["Daily trend",ctx.mtf?.daily]]) {
    if (value===1 || value===0 || value===-1)
      evidence.push({label,side:value===0?0:value*sign});
  }
  if (Number.isFinite(ctx.spot) && Number.isFinite(ctx.vwap) && ctx.vwap>0)
    evidence.push({label:"Spot vs VWAP proxy",side:Math.sign(ctx.spot-ctx.vwap)*sign});
  const supporting=evidence.filter(x=>x.side>0).length, opposing=evidence.filter(x=>x.side<0).length;
  const bias=evidence.length<2?"insufficient":supporting>opposing?"supportive":opposing>supporting?"opposing":"mixed";
  return {bias,evidence};
}
function heldRiskRead(e) {
  const l=heldLevels(e), entry=Number(e.entryPrice), sl=Number(l.sl), target=Number(l.targets[0]);
  if (!(entry>0 && sl>0 && sl<entry)) return null;
  const risk=entry-sl;
  return {risk,rr:target>entry?(target-entry)/risk:null,targets:[1,1.5,2].map(r=>entry+r*risk)};
}
function heldFeedback(e,q,setup,read=null) {
  const levels=heldLevels(e), sl=Number(levels.sl), t1=Number(levels.targets[0]);
  if (q && sl>0 && q.bid<=sl) return "Stop level reached on bid · review exit now.";
  if (setup?.lifecycle==="INVALIDATED") return "Original setup invalidated · review exit. "+(setup.invalidReason||"");
  if (q && t1>0 && q.bid>=t1) return "Target 1 reached on bid · review profit-taking.";
  if (!q) return "Fresh matching quote unavailable · check your broker for exit or hold decisions.";
  if (!read || read.bias==="insufficient") return "Market context unavailable or incomplete · review manually.";
  if (read.bias==="opposing") return "Market evidence opposes this position · review exit and your risk limit.";
  if (read.bias==="mixed") return "Mixed market evidence · monitor closely against your risk limit.";
  if (!(sl>0)) return "No stop recorded · set review levels and check your broker.";
  return "HOLD / monitor by recorded levels · verify with your broker and trade plan.";
}
function renderOpenPos() {
  try {
    const panel=$("heldPositions"), cards=$("heldPositionCards"), legacy=$("openPosPanel");
    if (legacy) legacy.style.display="none";
    if (!panel || !cards) return;
    const open=tlogEntries.filter(e=>e.status==="OPEN");
    panel.hidden=!open.length;
    const signature=JSON.stringify(open.map(e=>e.id));
    if (cards.dataset.signature!==signature) {
      cards.dataset.signature=signature;
      cards.innerHTML=open.map(e=>{
        const l=heldLevels(e), expiry=heldExpiry(e)||"Unknown";
        return '<div class="open-pos" data-held-id="'+esc(e.id)+'">'+
          '<div class="open-pos-head"><b>Fixed position · '+esc(e.direction)+' '+esc(e.strike)+'</b><span>'+esc(expiry)+'</span></div>'+
          '<div>Actual entry ₹'+num(e.entryPrice)+'</div>'+
          '<p data-held-quote></p><p data-held-feedback role="status"></p>'+
          '<div data-held-context></div><div data-held-levels></div><div data-held-risk></div>'+
          '<details><summary>Set review levels</summary><form data-held-form="levels" class="open-pos-actions">'+
          '<label>Stop ₹ <input name="sl" type="number" min="0.01" step="0.01" value="'+esc(l.sl||"")+'"></label>'+
          '<label>Target 1 ₹ <input name="target" type="number" min="0.01" step="0.01" value="'+esc(l.targets[0]||"")+'"></label>'+
          '<button class="entry-btn" type="submit">Save levels</button></form></details>'+
          '<form data-held-form="exit" class="open-pos-actions"><label>Actual exit ₹ <input name="exit" type="number" min="0" step="0.01" required></label>'+
          '<button class="entry-btn" type="submit">Record exit</button></form><p data-held-message role="status"></p></div>';
      }).join("");
    }
    for (const card of cards.querySelectorAll("[data-held-id]")) {
      const e=open.find(x=>x.id===card.dataset.heldId); if (!e) continue;
      const dir=e.direction==="BUY CE"?"CE":e.direction==="BUY PE"?"PE":null;
      const expiry=heldExpiry(e), q=dir&&expiry?quoteFor(dir,Number(e.strike),expiry):null;
      const l=heldLevels(e), setup=e.setupId?state.setups[e.setupId]:null;
      const ctx=positionMarketContext && session().open && freshTime(positionMarketContext.at,CFG.maxFeedAgeSec*1000)
        ? positionMarketContext:null;
      const read=heldMarketRead(e.direction,ctx), risk=heldRiskRead(e);
      card.querySelector("[data-held-quote]").textContent=q
        ? "Matching bid ₹"+num(q.bid)+" · ask ₹"+num(q.ask)+" · source "+new Date(q.at).toLocaleTimeString("en-IN",{timeZone:"Asia/Kolkata"})+" IST · gross bid change "+num((q.bid/e.entryPrice-1)*100,1)+"%"
        : "Matching quote unavailable or stale.";
      card.querySelector("[data-held-feedback]").textContent=heldFeedback(e,q,setup,read);
      card.querySelector("[data-held-context]").textContent=read
        ? "Current market · "+read.bias+" · "+read.evidence.map(x=>x.label+" "+(x.side>0?"supports":x.side<0?"opposes":"neutral")).join(" / ")+
          " · NIFTY "+num(ctx.spot,1)+" · support "+num(ctx.support,1)+" / resistance "+num(ctx.resistance,1)
        : "Current market assessment unavailable or stale.";
      card.querySelector("[data-held-levels]").textContent="Review stop ₹"+num(l.sl)+" · targets "+(l.targets.length?l.targets.map(x=>"₹"+num(x)).join(" / "):"—");
      card.querySelector("[data-held-risk]").textContent=risk
        ? "Risk per unit ₹"+num(risk.risk)+(risk.rr?" · T1 reward/risk "+num(risk.rr,2)+":1":"")+
          " · illustrative 1R / 1.5R / 2R targets ₹"+risk.targets.map(x=>num(x)).join(" / ")+" (before costs)"
        : "Set a stop below your actual entry to calculate illustrative risk-based targets.";
    }
  } catch(err) { console.warn("[positions] display failed",err); }
}
function initHeldPositions() {
  const cards=$("heldPositionCards"); if (!cards || cards.dataset.bound) return;
  cards.dataset.bound="1";
  cards.addEventListener("submit",event=>{
    const form=event.target.closest("form[data-held-form]"); if (!form) return;
    event.preventDefault();
    const card=form.closest("[data-held-id]"), e=tlogEntries.find(x=>x.id===card?.dataset.heldId&&x.status==="OPEN");
    if (!e) return;
    const message=card.querySelector("[data-held-message]");
    if (form.dataset.heldForm==="levels") {
      const sl=Number(form.elements.sl.value), target=Number(form.elements.target.value);
      if (!(sl>0) && !(target>0)) { message.textContent="Enter at least one level."; return; }
      const previous=e.reviewLevels;
      e.reviewLevels={sl:sl>0?sl:null,targets:target>0?[target]:[]};
      try { localStorage.setItem(TLOG_LS_KEY,JSON.stringify({entries:tlogEntries})); }
      catch { e.reviewLevels=previous; message.textContent="Could not save levels."; return; }
      message.textContent="Review levels saved."; renderOpenPos();
    } else {
      const raw=form.elements.exit.value, price=Number(raw);
      if (raw==="" || !Number.isFinite(price) || price<0) { message.textContent="Enter your actual exit price."; return; }
      closeEntry(e,price,"Manual exit"); renderOpenPos();
    }
  });
  renderOpenPos();
  setInterval(renderOpenPos,15000);
}
function autoManage(spot, sess) {
  // Model estimates never close a recorded position. Actual exits are manual.
}

window.useLiveSignalEntry = () => {
const d=entryDecision(state.setups[current.setupKey]);if(!d.allowed)return;const entryInput=$("sigEntryInput");if(entryInput)entryInput.value=d.q.ask.toFixed(2);return;
  const s = state.setups[current.setupKey]; if (!s || current.spot == null) return;
  const i = $("sigEntryInput"); if (i) i.value = round05(estPremium(s, current.spot)).toFixed(2);
};
window.confirmSignalEntry = () => {
const d=entryDecision(state.setups[current.setupKey]);if(!d.allowed){alert(d.label);return;}
  if (SIGNAL_TEST_MODE || !session().active) { alert("Test mode or closed signal window. Entry disabled."); return; }
  const s = state.setups[current.setupKey]; if (!s) { alert("No active setup to confirm."); return; }
  if (s.lifecycle !== "ACTIVE" || state.activeId !== s.id || current.dataPaused) { alert("Setup is not available for a fresh entry."); return; }
  const px = parseFloat(($("sigEntryInput") || {}).value);
  if (!(px > 0)) { alert("Enter the price you actually paid."); return; }
  if (tlogEntries.some(e => e.setupId === s.id)) { alert("This setup is already logged."); return; }
  tlogEntries.push({ id: "T" + Date.now(), setupId: s.id, date: ist().date, time: ist().hm, direction: "BUY " + s.type, score: `${s.letter} ${s.grade.toFixed(1)}/10`, strike: s.strike, status: "OPEN", entryPrice: px, exitPrice: "", pnlPct: "", outcome: "", notes: `plan ₹${s.entry.toFixed(2)} SL ₹${s.sl.toFixed(2)}`, plan: { ...s } });
  saveTlog(); renderTlog(); renderOpenPos(current.spot);
  setText("sigActualNote", `Logged fill ₹${px.toFixed(2)}. SL and targets stay at the planned levels.`);
};

// ───────── Alerts ─────────
let notifyOn = false, soundOn = false, actx = null;
function notify(title, body) {
  if (SIGNAL_TEST_MODE) return;
  if (notifyOn && "Notification" in window && Notification.permission === "granted") { try { new Notification(title, { body }); } catch {} }
  if (soundOn) { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); const o = actx.createOscillator(), g = actx.createGain(); o.connect(g); g.connect(actx.destination); o.frequency.value = 880; g.gain.value = 0.15; o.start(); o.stop(actx.currentTime + 0.25); } catch {} }
}
window.toggleNotifications = window.toggleNotifications || async function () {
  const b = $("notifyToggleBtn");
  if (!("Notification" in window)) { alert("Notifications are not supported in this browser."); return; }
  if (!notifyOn) { notifyOn = (await Notification.requestPermission()) === "granted"; if (!notifyOn) alert("Notification permission was denied."); } else notifyOn = false;
  if (b) { b.classList.toggle("enabled", notifyOn); b.textContent = notifyOn ? "🔔 Notifications ON" : "🔔 Enable Notifications"; }
};
window.toggleSignalSound = window.toggleSignalSound || function () {
  soundOn = !soundOn; const b = $("soundToggleBtn");
  if (b) { b.classList.toggle("enabled", soundOn); b.textContent = soundOn ? "🔊 Sound ON" : "🔊 Enable Sound"; }
  if (soundOn) notify("Sound enabled", "");
};

// ───────── Worker status / low-data ─────────
function setWorker(ok, text) {
  const d = $("workerStatusDot"), t = $("workerStatusText");
  if (d) d.style.background = ok ? "#22c55e" : "#ef4444";
  if (t) t.textContent = text;
}
window.checkWorkerHealth = window.checkWorkerHealth || async function () {
  setText("workerStatusText", "Worker: checking...");
  try { await fetch(CFG.worker, { mode: "no-cors" }); setWorker(true, "Worker: reachable"); await refreshPCR(); }
  catch { setWorker(false, "Worker: unreachable"); }
};
let lowData = false;
window.toggleLowDataMode = window.toggleLowDataMode || function () {
  lowData = !lowData; const b = $("lowDataBtn");
  if (b) { b.textContent = lowData ? "ON" : "OFF"; b.classList.toggle("low-data-on", lowData); }
  nextIn = 0;
};

// Only completed bars from this IST session can affect lifecycle decisions.
function completedBars(intra, date) {
  if (!intra) return [];
  const now = Date.now(), seen = new Set(), bars = [];
  intra.ts.forEach((t, i) => {
    if (!Number.isFinite(t) || seen.has(t) || t + 300000 > now || istDateOf(t) !== date) return;
    const tm = ist(new Date(t)).mins;
    const [o,h,l,c] = [intra.o[i],intra.h[i],intra.l[i],intra.c[i]];
    if (tm < 555 || tm >= 930 || (tm - 555) % 5 || ![o,h,l,c].every(positive) || h < Math.max(o,c) || l > Math.min(o,c)) return;
    seen.add(t); bars.push({ t, o, h, l, c });
  });
  return bars.sort((a,b) => a.t-b.t);
}
let volumeProxy = null, volumeProxyAt = 0, volumeProxyBusy = false;
async function refreshVolumeProxy() {
  if (volumeProxyBusy || Date.now() - volumeProxyAt < 60000) return;
  volumeProxyBusy = true; volumeProxyAt = Date.now();
  try { volumeProxy = await series("NIFTYBEES.NS", "1mo", "5m", 20000); }
  catch (e) { volumeProxy = null; console.warn("NIFTYBEES volume proxy unavailable", e); }
  finally { volumeProxyBusy = false; }
}
function sessionProxyVwap(intra, proxy, date) {
  if (!proxy?.ts || !proxy?.v) return null;
  const bars=completedBars(intra,date), volumes=new Map();
  proxy.ts.forEach((t,i)=>{if(positive(proxy.v[i]))volumes.set(t,proxy.v[i]);});
  const aligned=bars.filter(b=>positive(volumes.get(b.t)));
  if (!bars.length || aligned.length < bars.length*0.8) return null;
  const total=aligned.reduce((s,b)=>s+volumes.get(b.t),0);
  return aligned.reduce((s,b)=>s+(b.h+b.l+b.c)/3*volumes.get(b.t),0)/total;
}
// NIFTY itself has no traded volume. Align ETF volume by exact candle start.
function candleTrigger(intra, proxy, date, dir, levels, spot) {
  const no = reason => ({ ok: false, reason });
  const bars = completedBars(intra, date), last = bars.at(-1), prev = bars.at(-2);
  if (!last || !prev || last.t - prev.t !== 300000 || Date.now() - last.t - 300000 > CFG.triggerMaxAgeMin * 60000)
    return no("Latest completed 5m candles missing or stale");
  if (!proxy?.ts || !proxy?.v) return no("NIFTYBEES volume proxy unavailable");
  const volumes = new Map();
  proxy.ts.forEach((t,i) => { if (positive(proxy.v[i])) volumes.set(t, proxy.v[i]); });
  const v = volumes.get(last.t), minute = ist(new Date(last.t)).mins;
  const samples = [...volumes].filter(([t]) => t < last.t && istDateOf(t) < date && ist(new Date(t)).mins === minute)
    .sort((a,b) => b[0]-a[0]).slice(0,20).map(x=>x[1]);
  if (!positive(v) || samples.length < CFG.triggerMinSamples) return no("Insufficient same-time NIFTYBEES volume history");
  const mean = samples.reduce((a,b)=>a+b,0)/samples.length;
  const sd = Math.sqrt(samples.reduce((a,b)=>a+(b-mean)**2,0)/samples.length);
  if (!positive(sd)) return no("Volume variation unavailable");
  const z = (v-mean)/sd;
  const vwap = sessionProxyVwap(intra,proxy,date);
  if (!positive(vwap)) return no("Insufficient aligned volume for VWAP proxy");
  const sign = dir === "CE" ? 1 : -1;
  const candleOK = (last.c-last.o)*sign > 0, trendOK = (last.c-vwap)*sign > 0;
  const broken = (levels || []).filter(l=>!["Day High","Day Low"].includes(l.label) &&
    (prev.c-l.p)*sign <= 0 && (last.c-l.p)*sign > 0 && (spot-l.p)*sign > 0)
    .sort((a,b)=>Math.abs(spot-a.p)-Math.abs(spot-b.p))[0];
  const volumeOK = z >= CFG.triggerVolumeZ;
  const ok = candleOK && (trendOK || !!broken) && volumeOK;
  const detail = broken ? `Fresh break of ${broken.label} ${num(broken.p,1)}` : "Session VWAP proxy";
  return { ok, z, vwap, barTime:last.t, broken:broken?.label || null,
    reason: !candleOK ? "5m candle opposes direction" : !volumeOK ? `Volume z ${z.toFixed(2)} < ${CFG.triggerVolumeZ}` :
      !trendOK && !broken ? "5m close lacks VWAP alignment or fresh break" : `${detail} · 5m volume z ${z.toFixed(2)} (ETF proxy)` };
}
// Quality is separate from the directional score. R:R uses estimated targets.
function setupQuality(dir, mtf, dte, rr, trigger) {
  const sign = dir === "CE" ? 1 : -1;
  const trend = [mtf.m15,mtf.h1,mtf.daily].reduce((n,x)=>n+(x===sign ? 1 : 0),0);
  const trendPts = trend === 3 ? 4 : trend === 2 ? 3 : trend === 1 ? 1 : 0;
  const dtePts = dte >= 3 && dte <= 7 ? 2 : dte > 1 ? 1 : 0;
  const rrPts = rr >= 2 ? 2 : rr >= 1.5 ? 1.5 : rr >= 1 ? 1 : 0;
  const triggerPts = trigger.ok ? 2 : 0;
  return { score: trendPts+dtePts+rrPts+triggerPts, trendPts, dtePts, rrPts, triggerPts };
}
function planQuality(plan, dir, mtf, trigger) {
  const risk = plan.entry-plan.sl, rr = risk > 0 ? (plan.t[0]-plan.entry)/risk : 0;
  const q = setupQuality(dir, mtf, plan.dte, rr, trigger);
  return { ...q, rr, letter:q.score >= 8.5 ? "A" : q.score >= 7 ? "B" : q.score >= 5.5 ? "C" : "D" };
}
function trendContext(intra, daily, date) {
  const bars = completedBars(intra, date);
  function trend(n, threshold) {
    const group = bars.slice(-n);
    if (group.length < n || group.at(-1).t - group[0].t !== (n-1)*300000) return null;
    const pct = (group.at(-1).c / group[0].o - 1) * 100;
    return pct > threshold ? 1 : pct < -threshold ? -1 : 0;
  }
  const closes = daily ? daily.c.filter((c,i) => positive(c) && istDateOf(daily.ts[i]) < date) : [];
  const recent = closes.slice(-20), avg = recent.length === 20 ? recent.reduce((a,b)=>a+b,0)/20 : null;
  const dailyTrend = avg ? Math.sign(recent.at(-1)-avg) : null;
  return { m15: trend(3, 0.05), h1: trend(12, 0.10), daily: dailyTrend };
}
function updateExcursion(s, intra) {
  if (!s || s.lifecycle !== "ACTIVE" || !positive(s.spotAtPlan)) return;
  const m = s.metrics || (s.metrics = { mfePct: 0, maePct: 0, t1Ms: null });
  const sign = s.dir === "CE" ? 1 : -1;
  for (const b of completedBars(intra, s.date)) {
    if (b.t < s.createdMs || b.t <= (m.lastBarMs || 0)) continue;
    const fav = ((sign > 0 ? b.h : b.l) / s.spotAtPlan - 1) * 100 * sign;
    const adv = -((sign > 0 ? b.l : b.h) / s.spotAtPlan - 1) * 100 * sign;
    m.mfePct = Math.max(m.mfePct, fav); m.maePct = Math.max(m.maePct, adv);
    if (!m.t1Ms && s.tpts?.[0] && (sign > 0 ? b.h >= s.tpts[0] : b.l <= s.tpts[0])) m.t1Ms = b.t + 300000;
    m.lastBarMs = b.t;
  }
}
// ───────── Data-readiness gate: no signal until the evidence is actually there ─────────
const hhmm = m => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
function readiness(x) { // x: { sess, intra, daily, vixPct, n100ok, rowsAt, pcr }
  const t = x.sess.t, now = Date.now(), items = [];
  const cl = x.intra ? x.intra.c.filter(v => v != null).length : 0;
  const lastTs = x.intra && x.intra.ts.length ? x.intra.ts[x.intra.ts.length - 1] : null;
  const mustBeToday = x.sess.trading && t.mins >= 555;  // once the session has started the candles must be today's, not yesterday's
  const candlesOk = cl >= CFG.minCandles && (!mustBeToday || (lastTs != null && istDateOf(lastTs) === t.date));
  items.push({ label: `Today's 5-min candles ${Math.min(cl, 99)}/${CFG.minCandles}`, ok: candlesOk });
  if (x.sess.open) items.push({ label: "Latest candle is fresh", ok: lastTs != null && now - lastTs <= CFG.maxCandleAgeMin * 60000 });
  items.push({ label: "Previous-day levels (PDH/PDL)", ok: !!x.daily && x.daily.c.filter(v => v != null).length >= 4 });
  items.push({ label: "India VIX + 1-year history", ok: x.vixPct != null });
  items.push({ label: "Nifty 100 breadth", ok: !!x.n100ok });
  if (x.sess.open) items.push({ label: "NSE index feed is fresh", ok: !!x.rowsAt && now - x.rowsAt <= CFG.maxFeedAgeSec * 1000 });
  items.push({ label: "Valid spot, previous close and VIX", ok: [x.spot, x.prev, x.vix].every(positive) });
  items.push(timestampCheck("Spot source timestamp",x.nifty,now));
  items.push(timestampCheck("VIX source timestamp",x.vixRow,now));
  items.push({ label: "PCR fresh (≤30 min)", ok: positive(x.pcr) });
  items.push({ label: "Spot agrees with latest completed candle", ok: !!x.intra && (() => {
    const bars = completedBars(x.intra, t.date); const last = bars.at(-1);
    return !!last && positive(x.spot) && Math.abs(x.spot / last.c - 1) * 100 <= CFG.maxSpotCandleGapPct;
  })() });
  return { items, dataOk: items.filter(i => !i.optional).every(i => i.ok) };
}
function readinessHtml(rd, tooEarly, mins) {
  const chip = (ok, label, optional) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:2px 8px;border-radius:10px;font-size:0.66rem;border:1px solid ${ok ? "rgba(34,197,94,0.35)" : optional ? "var(--border2)" : "rgba(239,68,68,0.4)"};color:${ok ? "#22c55e" : optional ? "var(--muted)" : "#ef4444"}">${ok ? "✓" : optional ? "○" : "✗"} ${esc(label)}</span>`;
  const first = tooEarly ? chip(false, `Signal window opens ${hhmm(CFG.signalStartMin)} IST (in ${Math.max(0, CFG.signalStartMin - mins)} min)`) : chip(true, `Signal window open since ${hhmm(CFG.signalStartMin)} IST`);
  return `<div style="font-size:0.68rem;font-weight:700;color:var(--muted);margin-bottom:3px;letter-spacing:0.05em;text-transform:uppercase">Data readiness</div>${first}${rd.items.map(i => chip(i.ok, i.label, i.optional)).join("")}`;
}

// Provisional plans never enter signal history or the entry workflow.
let pendingValidation = null;
const PREVIEW_MAX_AGE_MS = 180000;
function setupGrade(a, dir, c, ctx) {
  const gr = gradeOf(a.score, dir, ctx), sign = dir === "CE" ? 1 : -1;
  if (c.mtf.h1 === -sign) gr.g = Math.max(0, +(gr.g - 1).toFixed(1));
  if (c.mtf.m15 === -sign) gr.g = Math.max(0, +(gr.g - 0.5).toFixed(1));
  if (c.mtf.daily === -sign) gr.g = Math.max(0, +(gr.g - 0.5).toFixed(1));
  gr.letter = gr.g >= 8.5 ? "A" : gr.g >= 7 ? "B" : gr.g >= 5.5 ? "C" : "D";
  return gr;
}
function sourcePair(nifty, vixRow) {
  return [sourceTime(nifty?.timestamp), sourceTime(vixRow?.timestamp)];
}
function newerPair(before, after) {
  return !!before && after.every((t, i) => Number.isFinite(t) && t > before[i]);
}
function previewAllowed(rd, nifty, vixRow, date) {
  const failed = rd.items.filter(i => !i.ok && !i.optional);
  if (!failed.length || !failed.every(i => /^(Spot|VIX) source timestamp · (freshness uncertain|stale)/.test(i.label))) return false;
  const now = Date.now();
  return sourcePair(nifty, vixRow).every(t => Number.isFinite(t) && t <= now && now - t <= PREVIEW_MAX_AGE_MS && istDateOf(t) === date);
}
function showDataPause(reason, monitor = "", preview = null) {
  positionMarketContext=null;
  pauseDirectionTrack();
  current.dataPaused = true; current.entryContext = null; current.approval = null;
  const s = state.setups[state.activeId];
  if (s?.lifecycle === "ACTIVE") {
    current.setupKey = s.id;
    renderSignal({ cls: "wait", headline: `DATA DELAYED · BUY ${s.dir} PAUSED`,
      subtitle: `${s.date} ${s.createdHM} IST · original grade ${s.letter}`,
      letter: s.letter, grade: s.grade, setup: s, parts: s.parts || [], reason: s.reason,
      banner: `New entry paused · ${reason} · Original setup shown for reference.`, monitor });
  } else if (preview) {
    current.setupKey = null;
    renderSignal({ cls: "wait", headline: `PROVISIONAL · ${preview.dir} · DO NOT ENTER`,
      subtitle: "Awaiting a newer Worker source timestamp and full validation",
      letter: preview.letter, grade: preview.grade, setup: preview, parts: preview.parts, reason: preview.reason,
      banner: `Preview only · ${reason} · No entry until validated.`, monitor });
  } else {
    current.setupKey = null;
    renderSignal({ cls: "wait", headline: "DATA DELAYED · ENTRY PAUSED", subtitle: reason,
      reason: "Waiting for fresh, complete market data.", banner: reason, monitor });
  }
}

// ───────── Main tick ─────────
let busy = false, lastNiftyChartAt = 0;
async function tick() {
  if (busy) return; busy = true;
  rollSignalDay();
  const sess = session();
  if (!sess.active && !CFG.forceSignals) { const s = state.setups[state.activeId]; if (s?.lifecycle === "ACTIVE") invalidateSetup(s, "Signal window ended", null); }
  try {
    const ok = await loadBaseDashboard();
    // allIndices exposes its exchange timestamp at the response root.
    // Use the rows and timestamp from the same response for signal decisions.
    const rows = ok === false ? null : await fetchIndexFeed();
    if (!rows) { showDataPause("NSE index feed unavailable · retrying"); return; }
    const nifty = findIndex(rows, "NIFTY 50"), vixRow = findIndex(rows, "INDIA VIX"), n100 = findIndex(rows, "NIFTY 100");
    if (!nifty || !vixRow) { showDataPause("NIFTY 50 / INDIA VIX missing from feed"); return; }
    const spot = parseFloat(nifty.last), prev = parseFloat(nifty.previousClose), vix = parseFloat(vixRow.last);
    const [iR, dR, vR] = await Promise.allSettled([series("^NSEI", "1d", "5m", 20000), cachedDaily("^NSEI", "3mo"), cachedDaily("^INDIAVIX", "1y")]);
    const intra = iR.status === "fulfilled" ? iR.value : null, daily = dR.status === "fulfilled" ? dR.value : null;
    const vixPct = vR.status === "fulfilled" ? vixPercentile(vix, vR.value) : null;
    const dataNote = [iR, dR, vR].some(r => r.status === "rejected") ? "Limited data: " + [["intraday", iR], ["daily levels", dR], ["VIX history", vR]].filter(x => x[1].status === "rejected").map(x => x[0]).join(", ") + " unavailable." : "";

    const c = { spot, prev, vix, vixPct, sessionVwap:sessionProxyVwap(intra,volumeProxy,sess.t.date), pcr: sess.open && pcrState.at && isSessionTimestamp(pcrState.at.getTime(),sess.t.date) && Date.now() - pcrState.at.getTime() <= 30 * 60000 ? pcrState.value : null, intra, adv: n100 ? parseInt(n100.advances) || 0 : null, dec: n100 ? parseInt(n100.declines) || 0 : null, unch: n100 ? parseInt(n100.unchanged) || 0 : null };
    current.spot = spot;
    const a = analyse(c); c.score = a.score; c.parts = a.parts; c.mtf = trendContext(intra, daily, sess.t.date);
    const regime = regimeOf(vix, vixPct, sess.t.date);
    const lv = buildLevels(spot, intra, daily, sess.t.date), eps = spot * 0.0002;
    const levels = { res: lv.find(l => l.p >= spot - eps), sup: lv.slice().reverse().find(l => l.p <= spot + eps) };
    // next level strictly beyond spot, for target room
    const above = lv.find(l => l.p > spot + eps), below = lv.slice().reverse().find(l => l.p < spot - eps);
    renderInputs(c, a, sess); renderLevels({ res: above || levels.res, sup: below || levels.sup }, spot); renderRegime(regime);
    updateFearGreedUI(vix, c.pcr, a.chg);

    const rd = readiness({ sess, intra, daily, vixPct, spot, prev, vix, nifty, vixRow, n100ok: !!n100 && (c.adv + c.dec) > 0, rowsAt: window.DASH_ROWS_AT, pcr: c.pcr });
    const tooEarly = sess.trading && !CFG.forceSignals && sess.t.mins < CFG.signalStartMin;
    const dataBad = !rd.dataOk;
    const positionAt=Math.min(...sourcePair(nifty,vixRow));
    positionMarketContext=sess.open && !dataBad && Number.isFinite(positionAt)
      ? {at:positionAt,spot,vwap:c.sessionVwap,mtf:c.mtf,
          support:below?.p,resistance:above?.p}
      : null;
    const gateView = (tooEarly || dataBad) ? {
      cls: "wait", letter: null, grade: null, parts: [],
      headline: tooEarly ? "⏳ WARMING UP" : "⏳ WAITING FOR DATA",
      subtitle: tooEarly ? `No signals before ${hhmm(CFG.signalStartMin)} IST — collecting data first` : "Signals are paused until every data check below passes",
      reason: tooEarly ? `The first signal can appear from ${hhmm(CFG.signalStartMin)} IST once the opening 45 minutes of candles, previous-day levels, VIX history and breadth are all loaded. Nothing is generated earlier, to avoid acting on the opening noise.` : "A signal built on stale or missing data would be a guess, so none is shown.",
      monitor: readinessHtml(rd, tooEarly, sess.t.mins)
    } : null;
    const dir = a.score >= CFG.minScore ? "CE" : a.score <= -CFG.minScore ? "PE" : null;
    const live = sess.active || CFG.forceSignals;
    const trigger = dir ? candleTrigger(intra, volumeProxy, sess.t.date, dir, lv, spot) : { ok:false, reason:"No directional bias" };
    if (pendingValidation && (Date.now() - pendingValidation.at > PREVIEW_MAX_AGE_MS || pendingValidation.dir !== dir || !live || regime.avoid)) pendingValidation = null;
    let held = 0;
    if (dataBad && live) { pauseDirectionTrack(); held = (state.dirTrack?.earnedMs || 0) / 60000; }
    else held = trackDir(!live || regime.avoid ? null : dir);
    let view = gateView || { cls: "sideways", headline: "NO TRADE", subtitle: `Score ${a.score}`, parts: a.parts, reason: "Waiting for a qualified setup." };
    let active = state.setups[state.activeId];
    if (active && active.lifecycle === "ACTIVE" && !live) { invalidateSetup(active, "Signal window ended", null); active = null; }
    if (active && active.lifecycle === "ACTIVE" && live && !dataBad && Number.isFinite(spot) && spot > 0) {
      updateExcursion(active, intra);
      const bars = completedBars(intra, sess.t.date);
      const last = bars.at(-1);
      const adverse = last && last.t >= active.createdMs ? (last.c / active.spotAtPlan - 1) * 100 * (active.dir === "CE" ? -1 : 1) : 0;
      if (adverse >= ENTRY_RULES.invalidateMovePct) invalidateSetup(active, `Completed 5m close adverse move ${adverse.toFixed(2)}%`, spot);
      else if (dir && dir !== active.dir && held >= CFG.confirmMin && gradeOf(a.score, dir, { regime, vixPct, sess, targetRoom: null, confirm: false }).g >= 7)
        invalidateSetup(active, "Strong opposite direction confirmed", spot);
      active = state.setups[state.activeId];
    }
    if (!active && !dataBad && !gateView && live && dir && !regime.avoid) {
      const sgn = dir === "CE" ? 1 : -1, nxt = dir === "CE" ? above : below;
      const room = nxt ? Math.abs(nxt.p - spot) / spot * 100 : null;
      const blocked = room != null && room <= CFG.nearLevelPct;
      const confirm = (trigger.ok && !!trigger.broken) || (a.chg * sgn > 0.25 && a.vwap != null && (spot - a.vwap) * sgn > 0);
      const gr = setupGrade(a, dir, c, { regime, vixPct, sess, targetRoom: room, confirm });
      const cooldown = setupBlockFor(dir);
      if (cooldown.block) view.banner = cooldown.why;
      else if (blocked) view.banner = `Entry blocked near a key level · ${nxt.label} ${num(nxt.p, 1)} · ${room.toFixed(2)}% away (limit ${CFG.nearLevelPct.toFixed(2)}%).`;
      else if (gr.g < 7) view.banner = `Grade ${gr.letter} · waiting for A/B setup.`;
      else if (!confirm) view.banner = "Watch only · directional momentum and VWAP alignment required.";
      else if (!trigger.ok) view.banner = `Watch only · ${trigger.reason}`;
      else if (!CFG.forceSignals && held < CFG.confirmMin) view.banner = `Setup forming · ${Math.floor(held)}/${CFG.confirmMin} min`;
      else {
        const exp = getTargetExpiry(), pick = chooseStrike(dir, { S: spot, vix, exp, grade: gr, room, regime, levelPts: nxt ? Math.abs(nxt.p - spot) : null });
        const quote=quoteFor(dir,pick.rec.K,exp.apiDate);
        if(pendingValidation && !newerPair(pendingValidation.sources, sourcePair(nifty, vixRow))) view.banner="Provisional setup · waiting for a newer Worker source timestamp.";
        else if(!quote){view.banner="Fresh liquid option quote required. "+(optionBookError||"Selected strike has no matching quote.");} else {
        const reason = `Timeframes 15m/1h/daily: ${JSON.stringify(c.mtf)}. ${dir === "CE" ? "Bullish" : "Bearish"} bias: ${a.parts.map(p => p.t).join(" · ")}. ${trigger.reason}. ${regime.desc}`;
        const plan = makeSetup(dir, c, gr, reason, exp, { res: above, sup: below, all: lv }, pick);
        const quality = planQuality(plan, dir, c.mtf, trigger);
        if (!(quality.rr >= 1) || quality.score < 7) { view.banner = `Watch only · quality ${quality.score.toFixed(1)}/10 · estimated T1 R:R ${quality.rr.toFixed(2)} (requires ≥1).`; }
        else {
        active = { ...plan, strategyVersion:"candle-quality-v1", directionalGrade:gr.g, grade:quality.score, letter:quality.letter, quality,
          quoteSnapshot:{bid:quote.bid,ask:quote.ask,spread:quote.spread,volume:quote.volume,oi:quote.oi,sourceMs:quote.at},
          sourceTimes:{spot:sourceTime(nifty.timestamp),vix:sourceTime(vixRow.timestamp),pcr:pcrState.at?.getTime()||null},
          reason:plan.reason + ` · Quality ${quality.score.toFixed(1)}/10 (trend ${quality.trendPts}/4, DTE ${quality.dtePts}/2, estimated R:R ${quality.rr.toFixed(2)}, trigger ${quality.triggerPts}/2)` };
        pendingValidation = null;
        state.setups[active.id] = active; state.activeId = active.id; state.lastShownId = active.id; state.log.push(active); saveState(); renderSigLog();
        notify(`BUY ${dir} ${active.strike}`, `Grade ${active.letter} · estimated ₹${active.entry.toFixed(2)}`);
        }
      }
      }
    }
    const shown = active || state.setups[state.lastShownId];
    current.setupKey = shown ? shown.id : null; current.dataPaused = dataBad || !live || regime.avoid || SIGNAL_TEST_MODE || !!(shown && shown.lifecycle==="ACTIVE" && !quoteFor(shown.dir,shown.strike,shown.expiryApi));
    if(shown&&!current.dataPaused){
const sign=shown.dir==="CE"?1:-1,nxt=sign>0?above:below,room=nxt?Math.abs(nxt.p-spot)/spot*100:null;
const confirm=(dir===shown.dir&&trigger.ok&&!!trigger.broken)||(a.chg*sign>0.25&&a.vwap!=null&&(spot-a.vwap)*sign>0);
const g=gradeOf(a.score,shown.dir,{regime,vixPct,sess,targetRoom:room,confirm}).g-(c.mtf.h1===-sign?1:0)-(c.mtf.m15===-sign?0.5:0)-(c.mtf.daily===-sign?0.5:0);
const ask=quoteFor(shown.dir,shown.strike,shown.expiryApi)?.ask, risk=ask-shown.sl;
const rr=risk>0?(shown.t[0]-ask)/risk:0, quality=setupQuality(shown.dir,c.mtf,shown.dte,rr,trigger);
const qualified=dir===shown.dir&&held>=CFG.confirmMin&&confirm&&g>=7&&trigger.ok&&rr>=1&&quality.score>=7&&(room==null||room>CFG.nearLevelPct);
const entryReason=!trigger.ok?trigger.reason:rr<1?`Estimated T1 R:R ${rr.toFixed(2)} < 1`:quality.score<7?`Setup quality ${quality.score.toFixed(1)}/10`:"Current direction needs confirmation";
current.entryContext={id:shown.id,qualified,reason:entryReason,levelBlocked:room!=null&&room<=CFG.nearLevelPct,levelReason:room!=null&&room<=CFG.nearLevelPct?`Entry blocked near a key level · ${nxt.label} ${num(nxt.p,1)} · ${room.toFixed(2)}% away (limit ${CFG.nearLevelPct.toFixed(2)}%).`:"",until:Math.min(Date.now()+45000,(sourceTime(nifty.timestamp)||0)+CFG.maxFeedAgeSec*1000,(sourceTime(vixRow.timestamp)||0)+CFG.maxFeedAgeSec*1000,(pcrState.at?.getTime()||0)+CFG.maxPcrAgeMin*60000)};
if(!qualified||current.approval?.id!==shown.id)current.approval=null;
}else{current.entryContext=null;current.approval=null;}
    if (dataBad && live) {
      const failures = rd.items.filter(i => !i.ok && !i.optional).map(i => i.label).join(" · ");
      let preview = null;
      if (!active && !tooEarly && dir && !regime.avoid && previewAllowed(rd, nifty, vixRow, sess.t.date) && !setupBlockFor(dir).block) {
        const sign = dir === "CE" ? 1 : -1, next = sign > 0 ? above : below;
        const room = next ? Math.abs(next.p - spot) / spot * 100 : null;
        const confirm = a.chg * sign > 0.25 && a.vwap != null && (spot - a.vwap) * sign > 0;
        const gr = setupGrade(a, dir, c, { regime, vixPct, sess, targetRoom: room, confirm });
        if (gr.g >= 7 && (room == null || room > CFG.nearLevelPct)) {
          const exp = getTargetExpiry(), pick = chooseStrike(dir, { S: spot, vix, exp, grade: gr, room, regime, levelPts: next ? Math.abs(next.p - spot) : null });
          if (!pendingValidation || pendingValidation.strike !== pick.rec.K || pendingValidation.expiry !== exp.apiDate) {
            pendingValidation = { dir, strike: pick.rec.K, expiry: exp.apiDate, sources: sourcePair(nifty, vixRow), at: Date.now() };
          }
          preview = { ...makeSetup(dir, c, gr, "Provisional score from delayed source data. Confirmation and entry checks are pending.", exp, { res: above, sup: below, all: lv }, pick), lifecycle: "PROVISIONAL", metrics: null };
        } else pendingValidation = null;
      } else if (!active) pendingValidation = null;
      showDataPause(failures || "Required data unavailable", readinessHtml(rd, tooEarly, sess.t.mins), preview);
      setText("lastUpdated", ist().hms); return;
    }
    if (!active && pendingValidation && live && dir && !regime.avoid) {
      const sign = dir === "CE" ? 1 : -1, next = sign > 0 ? above : below;
      const room = next ? Math.abs(next.p - spot) / spot * 100 : null;
      const confirm = a.chg * sign > 0.25 && a.vwap != null && (spot - a.vwap) * sign > 0;
      const gr = setupGrade(a, dir, c, { regime, vixPct, sess, targetRoom: room, confirm });
      if (gr.g >= 7 && (room == null || room > CFG.nearLevelPct) && !setupBlockFor(dir).block) {
        const exp = getTargetExpiry(), pick = chooseStrike(dir, { S: spot, vix, exp, grade: gr, room, regime, levelPts: next ? Math.abs(next.p - spot) : null });
        if (pick.rec.K === pendingValidation.strike && exp.apiDate === pendingValidation.expiry) {
          const preview = { ...makeSetup(dir, c, gr, "Provisional plan recalculated from the latest response.", exp, { res: above, sup: below, all: lv }, pick), lifecycle: "PROVISIONAL", metrics: null };
          current.setupKey = null; current.dataPaused = true; current.entryContext = null; current.approval = null;
          renderSignal({ cls: "wait", headline: `PROVISIONAL · ${dir} · DO NOT ENTER`, subtitle: "Waiting for full confirmation and entry checks",
            letter: gr.letter, grade: gr.g, setup: preview, parts: c.parts, reason: preview.reason,
            banner: view.banner || "Newer data received · setup still requires full validation.", monitor: readinessHtml(rd, tooEarly, sess.t.mins) });
          setText("lastUpdated", ist().hms); return;
        }
        pendingValidation = null;
      }
    }
    if (!active && !pendingValidation && live && dir && !regime.avoid && !dataBad && !tooEarly) {
      const next = dir === "CE" ? above : below, room = next ? Math.abs(next.p-spot)/spot*100 : null;
      const directional = setupGrade(a, dir, c, { regime, vixPct, sess, targetRoom:room, confirm:false });
      const exp = getTargetExpiry(), pick = chooseStrike(dir, { S:spot, vix, exp, grade:directional, room, regime, levelPts:next?Math.abs(next.p-spot):null });
      const plan = makeSetup(dir, c, directional, "Directional watch. Entry requires a completed candle, volume, quality and a fresh option quote.", exp, { res: above, sup: below, all: lv }, pick);
      const quality = planQuality(plan, dir, c.mtf, trigger);
      const preview = { ...plan, lifecycle:"WATCH", grade:quality.score, letter:quality.letter, metrics:null };
      current.setupKey=null; current.dataPaused=true; current.entryContext=null; current.approval=null;
      renderSignal({ cls:"wait", headline:`${dir === "CE" ? "BULLISH" : "BEARISH"} WATCH · DO NOT ENTER`,
        subtitle:`Directional score ${a.score} · indicative quality ${quality.score.toFixed(1)}/10`,
        letter:quality.letter, grade:quality.score, setup:preview, parts:a.parts, reason:preview.reason,
        banner:view.banner || `Watch only · ${trigger.reason}`, monitor:readinessHtml(rd, tooEarly, sess.t.mins) });
      setText("lastUpdated", ist().hms); return;
    }
    if (shown) {
      const valid = shown.lifecycle === "ACTIVE", paused = valid && current.dataPaused;
      const invalid = !valid;
      view = { ...view, cls: invalid ? "danger" : paused ? "wait" : shown.dir === "CE" ? "bullish" : "bearish",
        headline: invalid ? "INVALIDATED · NO LONGER VALID · DO NOT ENTER" : paused && regime.avoid ? "REGIME PAUSED · DO NOT ENTER" : paused ? "PAUSED · DO NOT ENTER" : `ACTIVE · BUY ${shown.dir}`,
        subtitle: `${shown.date} ${shown.createdHM} IST · original score ${shown.score ?? "—"} · current score ${a.score}`,
        letter: shown.letter, grade: shown.grade, setup: shown, parts: shown.parts || [], reason: shown.reason,
        banner: invalid ? `${shown.invalidReason || "Setup invalidated"} · ${shown.invalidMs ? ist(new Date(shown.invalidMs)).hms : "—"} IST · Spot ${num(shown.invalidSpot)}. Do not enter a fresh trade. If already in a position, follow your own exit rules.` : paused && regime.avoid ? regime.desc : paused ? "Wait for fresh, complete data and the signal window before entering." : dir !== shown.dir ? "CAUTION · Current score has weakened or changed. Original setup remains visible." : "" };
      if (valid && !paused && current.entryContext?.levelBlocked) view.banner = current.entryContext.levelReason;
      else if (valid && !paused && current.entryContext && !current.entryContext.qualified) {
        view.headline = `WATCH · ${shown.dir} · ENTRY PAUSED`;
        view.banner = current.entryContext.reason;
      }
      else if (paused && !dataBad && !regime.avoid && live) view.banner = "Fresh matching option quote required · new entry paused.";
      if (gateView) view.monitor = gateView.monitor;
    }
    
    if (active) { state.log = state.log.map(r => r.id === active.id ? { ...active } : r); saveState(); }
    if (sess.active) view.monitor = readinessHtml(rd, tooEarly, sess.t.mins);
    view.ctx = { vix, pcr: c.pcr };
    renderSignal(view);
    autoManage(spot, sess); renderTlog(); renderOpenPos(spot);
    setText("lastUpdated", ist().hms);
    setText("trafficState", !sess.open ? "market closed" : lowData ? "low-data (60s)" : `live (${CFG.refreshSec}s)`);
    const tab=document.querySelector("#chartTabBar .tab-btn.active");
    const label=tab?.textContent || "";
    const range=/Month/.test(label)?"1mo":/Year/.test(label)?"1y":"1d";
    if (typeof loadNiftyChart==="function" && Date.now()-lastNiftyChartAt>(range==="1d"?60000:300000)) {
      lastNiftyChartAt=Date.now();
      loadNiftyChart(range);
    }
  } catch (e) {
    console.error("[signal-engine] tick failed:", e);
    showDataPause("Refresh failed · " + String(e && e.message || e).slice(0, 100));
  } finally { busy = false; }
}

// ───────── "How to read" guide: numbers come from live settings so the text never goes stale ─────────
function renderGuide() {
  const v = { "g-minScore": "±" + CFG.minScore, "g-entryValid": "90 seconds", "g-gap": CFG.setupGapMin + " min",
    "g-sl": Math.round(CFG.slPct * 100) + "%", "g-vix": CFG.vixAvoid, "g-vixpct": CFG.vixPctAvoid, "g-near": CFG.nearLevelPct + "%", "g-start": hhmm(CFG.signalStartMin), "g-candles": CFG.minCandles, "g-confirm": CFG.confirmMin };
  Object.keys(v).forEach(id => setText(id, v[id]));
}

// ───────── Scheduler ─────────
let nextIn=0;
function boot() {
  initManualTradeLog();
  initHeldPositions();
  renderTlog();renderSigLog();renderPcr();renderGuide();
  let bookAt=0,bookBusy=false,dataAt=0,pcrAt=0,chartAt=0,dataBusy=false,pcrBusy=false,chartBusy=false,rangeSeen="",wasOpen=false;
  function pump() {
    const now=Date.now(),sess=session();
    if(sess.open!==wasOpen){dataAt=0;pcrAt=0;wasOpen=sess.open;}
    if(sess.open && !volumeProxyBusy && now-volumeProxyAt>=60000) refreshVolumeProxy().finally(()=>{dataAt=0;});
    if(!sess.open && pcrState.at){pcrState={value:null,at:null,src:null,err:null};window.DASH_PCR=null;renderPcr();}
    if(sess.open && now>=bookAt && !bookBusy){bookBusy=true;bookAt=now+30000;refreshOptionBook().finally(()=>{bookBusy=false;dataAt=0;});}
    if(sess.open && now>=pcrAt && !pcrBusy){
      pcrBusy=true;pcrAt=now+CFG.pcrEverySec*1000;
      refreshPCR().then(ok=>{if(ok)dataAt=0;else pcrAt=Date.now()+60000;})
        .catch(e=>{pcrState.err=String(e);pcrAt=Date.now()+60000;renderPcr();})
        .finally(()=>{pcrBusy=false;});
    }
    if(now>=dataAt && !dataBusy){
      dataBusy=true;dataAt=now+(!sess.open?120000:lowData?60000:CFG.refreshSec*1000);
      tick().catch(e=>{current.dataPaused=true;console.warn("Refresh failed",e);}).finally(()=>{dataBusy=false;});
    }
    const label=document.querySelector("#chartTabBar .tab-btn.active")?.textContent || "";
    const range=/Month/.test(label)?"1mo":/Year/.test(label)?"1y":"1d";
    if(typeof loadNiftyChart==="function" && !chartBusy && (now>=chartAt || range!==rangeSeen)){
      chartBusy=true;rangeSeen=range;chartAt=now+(range==="1d"?60000:300000);
      Promise.resolve(loadNiftyChart(range)).catch(e=>console.warn("Chart refresh failed",e)).finally(()=>{chartBusy=false;});
    }
    nextIn=Math.max(0,Math.ceil((dataAt-now)/1000));
    setText("refreshCountdown",dataBusy?"Updating":nextIn+"s");
  }
  function wake(){if(document.hidden)return;current.dataPaused=true;current.validUntil=0;dataAt=0;pcrAt=0;chartAt=0;pump();}
  document.addEventListener("visibilitychange",wake);
  window.addEventListener("online",wake);
  pump();setInterval(pump,1000);setInterval(()=>entryUI(state.setups[current.setupKey]),1000);setInterval(rollSignalDay,15000);
}
function replayCandles(text) {
  const lines=text.replace(/^\uFEFF/,"").trim().split(/\r?\n/);
  const header=lines.shift().toLowerCase().split(",").map(x=>x.trim());
  const ix=["timestamp","open","high","low","close"].map(x=>header.indexOf(x));
  if(ix.some(x=>x<0)||lines.length>100000) throw Error("Expected timestamp,open,high,low,close.");
  const seen=new Set();
  return lines.filter(x=>x.trim()).map(line=>{
    const row=line.split(",").map(x=>x.trim()), stamp=row[ix[0]];
    const t=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(stamp)?Date.parse(stamp):NaN;
    const [o,h,l,c]=ix.slice(1).map(i=>Number(row[i]));
    if(!Number.isFinite(t)||t%300000||seen.has(t)||![o,h,l,c].every(positive)||h<Math.max(o,c)||l>Math.min(o,c)) throw Error("Invalid candle.");
    const m=ist(new Date(t)).mins;
    if(m<555||m>=930) throw Error("Candle outside NSE session.");
    seen.add(t);return {t,o,h,l,c};
  }).sort((a,b)=>a.t-b.t);
}
function replayOne(s,bars) {
  if(!positive(s.spotAtPlan)||!Number.isFinite(s.createdMs)||!["CE","PE"].includes(s.dir)||!positive(s.tpts?.[0])) return null;
  const sign=s.dir==="CE"?1:-1,start=Math.ceil(s.createdMs/300000)*300000;
  const path=bars.filter(b=>b.t>=start && istDateOf(b.t)===s.date);
  let next=start,mfe=0,mae=0;
  for(const b of path) {
    if(b.t!==next) return {outcome:"INCOMPLETE",mfe,mae};
    next+=300000;
    mfe=Math.max(mfe,((sign>0?b.h:b.l)/s.spotAtPlan-1)*100*sign);
    mae=Math.max(mae,-((sign>0?b.l:b.h)/s.spotAtPlan-1)*100*sign);
    const hit=sign>0?b.h>=s.tpts[0]:b.l<=s.tpts[0];
    const adverse=-(b.c/s.spotAtPlan-1)*100*sign>=ENTRY_RULES.invalidateMovePct;
    if(hit&&adverse) return {outcome:"ORDER UNKNOWN",mfe,mae};
    if(hit) return {outcome:"T1",mfe,mae};
    if(adverse) return {outcome:"ADVERSE CLOSE",mfe,mae};
    if(ist(new Date(b.t)).mins===925) return {outcome:"SESSION END",mfe,mae};
  }
  return {outcome:path.length?"INCOMPLETE":"INSUFFICIENT",mfe,mae};
}
window.runSignalReplay=async input=>{
  const out=document.getElementById("replayResult"),file=input.files?.[0];
  if(!out||!file)return;
  try {
    if(SIGNAL_TEST_MODE) throw Error("Open production mode to replay production history.");
    if(file.size>5000000) throw Error("CSV must be under 5 MB.");
    const bars=replayCandles(await file.text()),counts={};
    const results=allSignalRecords().map(s=>({s,r:replayOne(s,bars)})).filter(x=>x.r);
    results.forEach(({r})=>{counts[r.outcome]=(counts[r.outcome]||0)+1});
    out.textContent=results.length?Object.entries(counts).map(([k,v])=>k+": "+v).join(" · ")+"\n"+results.map(({s,r})=>s.date+" "+s.createdHM+" "+s.dir+" · "+r.outcome+" · MFE "+num(r.mfe)+"% / MAE "+num(r.mae)+"%").join("\n"):"No complete signal records.";
  } catch(e){out.textContent="Replay failed: "+e.message}
  finally {input.value=""}
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();











