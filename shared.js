// Shared API configuration, NSE/Yahoo helpers, and clock utilities
const WORKER_URL = "https://choudhary-dashboard.ivijaysinghchoudhary.workers.dev";
const NSE_WORKER_URL = "https://nse-proxy.ivijaysinghchoudhary.workers.dev";
const NSE_BASE = "https://www.nseindia.com";
const JINA_BASE = "https://r.jina.ai/";
const NSE_FO_CLOSE_1540_UNTIL = "2026-12-04";
// Updated through 2027-12-31 (2027 major national/exchange holidays; verify against official NSE 2027 circular when published)
const NSE_HOLIDAY_CALENDAR_THROUGH = "2027-12-31";
const NSE_HOLIDAYS = new Set([
  "2026-01-15","2026-01-26","2026-03-03","2026-03-26","2026-03-31",
  "2026-04-03","2026-04-14","2026-05-01","2026-05-28","2026-06-26",
  "2026-09-14","2026-10-02","2026-10-20","2026-11-10","2026-11-24",
  "2026-12-25",
  "2027-01-26","2027-03-22","2027-03-26","2027-04-14","2027-05-01",
  "2027-08-15","2027-10-02","2027-10-29","2027-11-17","2027-12-25"
]);

function escHtml(s) {
  return String(s ?? "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (m, e) => ({
      amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'"
    }[e.toLowerCase()] ?? m))
    .replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function dateKey(dt) {
  return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,"0")}-${String(dt.getDate()).padStart(2,"0")}`;
}
function makeLocalDate(y, mo, d) { return new Date(y, mo, d, 12, 0, 0, 0); }
function isTradingDayDate(dt) {
  const wd = dt.getDay();
  return wd !== 0 && wd !== 6 && !NSE_HOLIDAYS.has(dateKey(dt));
}
function prevTradingDay(dt) {
  const d = new Date(dt);
  while (!isTradingDayDate(d)) d.setDate(d.getDate() - 1);
  return d;
}
function nextTuesdayOnOrAfter(dt) {
  const d = new Date(dt);
  while (d.getDay() !== 2) d.setDate(d.getDate() + 1);
  return d;
}
function expiryDateForWeek(dt) {
  return prevTradingDay(nextTuesdayOnOrAfter(dt));
}
function istNow() {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  return {
    date: makeLocalDate(d.getFullYear(), d.getMonth(), d.getDate()),
    mins: d.getHours() * 60 + d.getMinutes(),
    weekday: d.getDay()
  };
}
function getMarketSession() {
  const now = istNow();
  const key = dateKey(now.date);
  const calendarUnverified = key > NSE_HOLIDAY_CALENDAR_THROUGH;
  const isHoliday = !isTradingDayDate(now.date);
  const foClose = key <= NSE_FO_CLOSE_1540_UNTIL ? 940 : 945;
  const expiryToday = dateKey(expiryDateForWeek(now.date)) === key;
  let status, cls;
  if (calendarUnverified)     { status = "⚠ NSE CALENDAR UNVERIFIED"; cls = "status-pre"; }
  else if (isHoliday)         { status = "● MARKET CLOSED"; cls = "status-closed"; }
  else if (now.mins < 540)    { status = "● MARKET CLOSED"; cls = "status-closed"; }
  else if (now.mins < 555)    { status = "● PRE-OPEN";      cls = "status-pre"; }
  else if (now.mins <= 930)   { status = "● MARKET OPEN";   cls = "status-open"; }
  else if (now.mins <= foClose){ status = "● F&O ONLY";     cls = "status-pre"; }
  else                        { status = "● MARKET CLOSED"; cls = "status-closed"; }
  return { ...now, status, cls, isHoliday: isHoliday || calendarUnverified, calendarUnverified, foClose, expiryToday, isTradingDay: !isHoliday && !calendarUnverified };
}

function parseJinaText(txt) {
  let t = String(txt || "");
  const marker = t.indexOf("Markdown Content:");
  if (marker >= 0) t = t.slice(marker + "Markdown Content:".length);
  t = t.trim();
  if (t.startsWith("```")) t = t.replace(/^```(?:json)?/i, "").replace(/```$/,"").trim();
  return t;
}

async function jinaJSON(url, timeoutMs = 16000) {
  const r = await fetch(JINA_BASE + url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "Accept": "text/plain" }
  });
  if (!r.ok) throw new Error("Jina HTTP " + r.status);
  const txt = parseJinaText(await r.text());
  if (!txt || (txt[0] !== "{" && txt[0] !== "[")) {
    throw new Error("Jina returned non-JSON: " + txt.slice(0, 80));
  }
  return JSON.parse(txt);
}

const _nseWorkerBackoff = new Map();
const _nseWorkerRequests = new Map();
async function nseAPI(path, timeoutMs = 16000) {
  const workerBase = String(NSE_WORKER_URL || "").trim().replace(/\/+$/, "");
  const key = path.split("?")[0];
  // The proxy cache can retain an old allIndices response. Use a shared
  // 30-second bucket for this route while preserving the source timestamp.
  const proxyPath = path === "/api/allIndices"
    ? path + "?_=" + Math.floor(Date.now() / 30000) : path;
  if (workerBase && Date.now() >= (_nseWorkerBackoff.get(key) || 0)) {
    if (_nseWorkerRequests.has(path)) return _nseWorkerRequests.get(path);
    const request = (async () => {
      try {
      const r = await fetch(workerBase + "/nse" + proxyPath, {
        signal: AbortSignal.timeout(Math.min(timeoutMs || 16000, 8000)),
        headers: { "Accept": "application/json" },
        cache: "no-store"
      });
      // The proxy deliberately stops fetching outside its configured hours.
      // Preserve that response instead of sending the request to Jina.
      if (r.status === 503 && (r.headers.get("content-type") || "").includes("json")) {
        const data = await r.json();
        if (data?.marketClosed === true) {
          const closed = new Error("NSE proxy is paused outside " + (data.marketHours || "its configured hours") + ". Data will refresh automatically when it resumes.");
          closed.marketClosed = true;
          throw closed;
        }
      }
      if (r.ok) {
        const ct = (r.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("json")) {
          const data = await r.json();
          if (data && !data.error) {
            _nseWorkerBackoff.delete(key);
            return data;
          }
        }
      }
      throw new Error("NSE proxy returned HTTP " + r.status);
      } catch (e) {
        if (!e?.marketClosed) _nseWorkerBackoff.set(key, Date.now() + 5000);
        throw e;
      } finally {
        _nseWorkerRequests.delete(path);
      }
    })();
    _nseWorkerRequests.set(path, request);
    try { return await request; }
    catch (e) {
      if (e?.marketClosed || key === "/api/allIndices") throw e;
    }
  }
  // NSE blocks the Jina route for allIndices. Retry the proxy on the next refresh.
  if (key === "/api/allIndices") throw new Error("NSE proxy temporarily unavailable. Retrying automatically.");
  return jinaJSON(NSE_BASE + path, timeoutMs);
}

const _chartCache = new Map();
async function yahooChart(symbol, range = "1d", interval = "5m", timeoutMs = 16000) {
  const key = `${symbol}|${range}|${interval}`;
  const hit = _chartCache.get(key);
  if (hit?.data && Date.now() - hit.ts < 60000) return hit.data;
  if (hit?.promise) return hit.promise;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const promise = jinaJSON(url, timeoutMs)
    .then(data => { _chartCache.set(key, { ts: Date.now(), data }); return data; })
    .catch(err => { _chartCache.delete(key); throw err; });
  _chartCache.set(key, { promise });
  return promise;
}

async function workerJSON(path, timeoutMs = 7000) {
  const r = await fetch(WORKER_URL + path, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error("Worker HTTP " + r.status);
  return await r.json();
}

async function yahooQuote(symbol) {
  try {
    const d = await workerJSON(`/yahoo?s=${encodeURIComponent(symbol)}`);
    if (d && d.price) return { price: +d.price, prevClose: +(d.prevClose || d.price), name: d.name || symbol };
  } catch {}
  try {
    const j = await yahooChart(symbol, "1d", "1d", 12000);
    const m = j.chart.result[0].meta;
    return { price: m.regularMarketPrice, prevClose: m.chartPreviousClose ?? m.previousClose, name: m.shortName || symbol };
  } catch {}
  return null;
}

let _allIndices = null, _allIndicesTs = 0, _allIndicesP = null;
async function getAllIndices(maxAgeMs = 60000) {
  if (_allIndices && Date.now() - _allIndicesTs < maxAgeMs) return _allIndices;
  if (_allIndicesP) return _allIndicesP;
  _allIndicesP = nseAPI("/api/allIndices")
    .then(j => {
      if (!j?.data?.length) throw new Error("empty allIndices");
      _allIndices = j.data; _allIndicesTs = Date.now();
      return _allIndices;
    })
    .finally(() => { _allIndicesP = null; });
  return _allIndicesP;
}

let _n50Stocks = null, _n50StocksTs = 0, _n50StocksP = null;
async function getNifty50Stocks(maxAgeMs = 60000) {
  if (_n50Stocks && Date.now() - _n50StocksTs < maxAgeMs) return _n50Stocks;
  if (_n50StocksP) return _n50StocksP;
  _n50StocksP = nseAPI("/api/equity-stock-indices?index=NIFTY%2050")
    .then(j => {
      const rows = (j?.data || []).filter(r => r.priority !== 1);
      if (!rows.length) throw new Error("empty NIFTY 50 stocks");
      _n50Stocks = rows; _n50StocksTs = Date.now();
      return _n50Stocks;
    })
    .finally(() => { _n50StocksP = null; });
  return _n50StocksP;
}

function findIndex(rows, name) {
  return (rows || []).find(r => r.index === name || r.indexSymbol === name || r.symbol === name);
}

function renderNav(activeFile) {
  const links = [
    { href: "index.html", label: "🏠 Base Dashboard" },
    { href: "nifty50-indices.html", label: "📈 Nifty 50 & Key Indices" },
    { href: "global-52week.html", label: "🌍 Global & Crypto" },
    { href: "week52.html", label: "📊 52W High/Low" },
    { href: "msci-rebalance.html", label: "⚖️ MSCI Rebalance" },
    { href: "fii-dii.html", label: "🏦 FII / DII Activity" },
    { href: "market-news.html", label: "📰 Market News" }
  ];
  const nav = document.getElementById("dashNav");
  if (!nav) return;
  nav.innerHTML = links.map(l =>
    `<a href="${l.href}" class="${l.href === activeFile ? "active" : ""}">${l.label}</a>`
  ).join("") + `<div class="nav-right"><span id="navUpdated">Updated: —</span><button type="button" class="nav-refresh-btn" onclick="location.reload()">↻ Refresh</button></div>`;
}

function setNavUpdated(label) {
  const el = document.getElementById("navUpdated");
  if (!el) return;
  const now = label || new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) + " IST";
  el.textContent = "Updated: " + now;
}

function showErrorBanner(msg, retryFn) {
  let banner = document.getElementById("globalErrorBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "globalErrorBanner";
    banner.className = "error-banner";
    const nav = document.getElementById("dashNav");
    if (nav && nav.parentNode) nav.parentNode.insertBefore(banner, nav.nextSibling);
    else document.body.prepend(banner);
  }
  banner.style.display = "flex";
  banner.innerHTML = `<span>⚠ ${escHtml(msg || "Unable to fetch live market data.")}</span>
    <button type="button" class="nav-refresh-btn" id="globalErrorRetry">↻ Retry</button>`;
  const btn = document.getElementById("globalErrorRetry");
  if (btn) btn.onclick = () => { hideErrorBanner(); if (typeof retryFn === "function") retryFn(); else location.reload(); };
}

function hideErrorBanner() {
  const banner = document.getElementById("globalErrorBanner");
  if (banner) banner.style.display = "none";
}

function todayIST() {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Flushes temporary intraday signals when the IST date changes (midnight IST),
// both on page load and while the tab stays open. Historical tradingLog is preserved.
function flushStaleIntradaySignals(onFlush) {
  const today = todayIST();
  const markerKey = "marketDashboard.lastSeenISTDate";
  const intradayKeys = [
    "marketDashboard.signalState.v1",
    "marketDashboard.signalHistory.v1",
    "marketDashboard.signalCapture.v3",
    "marketDashboard.setupMonitor.v2",
    "marketDashboard.pcrData"
  ];
  let shouldFlush = false;
  try {
    const lastSeen = localStorage.getItem(markerKey);
    if (lastSeen && lastSeen !== today) shouldFlush = true;
    for (const k of intradayKeys) {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed?.date && parsed.date !== today) {
        localStorage.removeItem(k);
        shouldFlush = true;
      }
    }
    if (shouldFlush) {
      for (const k of intradayKeys) localStorage.removeItem(k);
      localStorage.removeItem("marketDashboard.lastSignalSlot");
    }
    localStorage.setItem(markerKey, today);
  } catch {}
  if (shouldFlush && typeof onFlush === "function") onFlush(today);
  return shouldFlush;
}
