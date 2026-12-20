// Modular core logic for index.html (FIXED):
// Expiry/Holiday-aware helper, Fear & Greed (corrected direction, real PCR only), Nifty chart, Base Dashboard loader.
// Signal engine / PCR / SMR / trading log now live in signal-engine.js (load it AFTER this file).

function addDays(dt, n) { const d = new Date(dt); d.setDate(d.getDate() + n); return d; }
function lastTuesdayOfMonth(dt) {
  const d = makeLocalDate(dt.getFullYear(), dt.getMonth() + 1, 0);
  while (d.getDay() !== 2) d.setDate(d.getDate() - 1);
  return d;
}
function tradingDaysBetween(today, target) {
  if (dateKey(today) === dateKey(target)) return 0;
  let n = 0, d = addDays(today, 1);
  while (dateKey(d) <= dateKey(target)) {
    if (isTradingDayDate(d)) n++;
    d = addDays(d, 1);
  }
  return n;
}
function nseDateStr(dt) {
  const m = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][dt.getMonth()];
  return `${String(dt.getDate()).padStart(2,"0")}-${m}-${dt.getFullYear()}`;
}
function displayDateStr(dt) {
  return dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function getTargetExpiry() {
  const now = istNow();
  const today = now.date;
  const scheduled = nextTuesdayOnOrAfter(today);
  const current = prevTradingDay(scheduled);
  const todayIsExp = dateKey(current) === dateKey(today);
  let target = dateKey(current) <= dateKey(today) ? prevTradingDay(addDays(scheduled, 7)) : current; /* r3:roll */
  let rolled = false;
  const minDte = (typeof ENTRY_RULES !== "undefined" && ENTRY_RULES.minDte != null) ? ENTRY_RULES.minDte : 1;
  if (tradingDaysBetween(today, target) < minDte) {
    target = prevTradingDay(addDays(nextTuesdayOnOrAfter(target), 7));
    rolled = true;
  }
  const monthlyAdjusted = prevTradingDay(lastTuesdayOfMonth(target));
  return {
    dateStr: displayDateStr(target),
    apiDate: nseDateStr(target),
    daysToExpiry: tradingDaysBetween(today, target),
    isExpiryDay: todayIsExp,
    isMonthly: dateKey(monthlyAdjusted) === dateKey(target),
    rolled,
    calendarComplete: dateKey(target) <= NSE_HOLIDAY_CALENDAR_THROUGH
  };
}

function updateClock() {
  const s = getMarketSession();
  const date = s.date.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const time = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" })).toLocaleTimeString("en-IN");
  const mi = document.getElementById("marketInfo");
  if (mi) mi.innerHTML = date + "<br>" + time + " IST";
  const el = document.getElementById("marketStatus");
  if (el) { el.textContent = s.status; el.className = "market-status " + s.cls; }
}

// ── Trading log storage (rendering lives in signal-engine.js) ──
const TLOG_LS_KEY = "marketDashboard.tradingLog";
let tlogEntries = [];
try { tlogEntries = JSON.parse(localStorage.getItem(TLOG_LS_KEY) || "{}").entries || []; } catch {}

function tlogExportCSV() {
  const headers = ["Date","Time","Direction","Setup","Strike","Status","Entry","Exit","P&L%","Outcome","Notes"];
  const rows = tlogEntries.map(e => [e.date, e.time, e.direction, e.score, e.strike, e.status, e.entryPrice, e.exitPrice, e.pnlPct, e.outcome, e.notes].map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(","));
  const blob = new Blob([[headers.join(","), ...rows].join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = `trading_log_${new Date().toISOString().slice(0,10)}.csv`; a.click(); URL.revokeObjectURL(url);
}

function configureGHToken() {
  alert("GitHub sync is optional. Trading log and PCR history are saved locally in localStorage by default.");
}

// ── Fear & Greed ──
// FIX: previously high score = "Fear" but drawn green on a red(fear)->green(greed) arc, and PCR was a
// fake value derived from VIX (double-counting VIX). Now 0 = Extreme Fear (red), 100 = Extreme Greed (green),
// and PCR / momentum are used only when real data exists.
function updateFearGreedUI(vix, pcr, momPct) {
  const comps = [];
  if (vix != null && isFinite(vix)) comps.push({ id: "fgBarVix", g: 100 - Math.min(100, Math.max(0, (vix - 10) / 20 * 100)) });
  if (pcr != null && isFinite(pcr)) comps.push({ id: "fgBarPcr", g: 100 - Math.min(100, Math.max(0, (pcr - 0.5) / 1.0 * 100)) });
  if (momPct != null && isFinite(momPct)) comps.push({ id: "fgBarMom", g: Math.min(100, Math.max(0, 50 + momPct * 25)) });
  if (!comps.length) return;
  const composite = Math.round(comps.reduce((a, c) => a + c.g, 0) / comps.length);
  let sentiment, color;
  if (composite <= 25) { sentiment = "Extreme Fear"; color = "#ef4444"; }
  else if (composite <= 45) { sentiment = "Fear"; color = "#f97316"; }
  else if (composite < 55) { sentiment = "Neutral"; color = "#f59e0b"; }
  else if (composite < 75) { sentiment = "Greed"; color = "#84cc16"; }
  else { sentiment = "Extreme Greed"; color = "#22c55e"; }
  const colorOf = g => g <= 25 ? "#ef4444" : g <= 45 ? "#f97316" : g < 55 ? "#f59e0b" : g < 75 ? "#84cc16" : "#22c55e";

  const fgVal = document.getElementById("fgValue"), fgSent = document.getElementById("fgSentiment");
  if (fgVal) { fgVal.textContent = composite; fgVal.style.color = color; }
  if (fgSent) { fgSent.textContent = sentiment; fgSent.style.color = color; }
  const needle = document.getElementById("fgNeedle");
  if (needle) needle.setAttribute("transform", `rotate(${-90 + composite * 1.8}, 90, 90)`);
  const arc = document.getElementById("fgArc");
  if (arc) arc.style.strokeDashoffset = 251 - (composite / 100) * 251;
  ["fgBarVix", "fgBarPcr", "fgBarMom"].forEach(id => {
    const bar = document.getElementById(id), c = comps.find(x => x.id === id);
    if (!bar) return;
    if (c) { bar.style.width = Math.round(c.g) + "%"; bar.style.background = colorOf(c.g); }
    else { bar.style.width = "0%"; }
  });
}

// ── Base dashboard (indices, VIX, A/D). Each block is isolated so one failure can't blank the rest. ──
async function loadBaseDashboard() {
  let rows;
  try {
    rows = await getAllIndices();
    window.DASH_ROWS = rows;
    window.DASH_ROWS_AT = Date.now();
    hideErrorBanner();
  } catch (e) {
    console.warn("[dashboard] NSE indices fetch failed:", e);
    showErrorBanner("Unable to fetch live NSE index data (" + (e && e.message || e) + "). Retrying automatically.", loadBaseDashboard);
    return false;
  }
  const section = (name, fn) => { try { fn(); } catch (e) { console.warn(`[dashboard] ${name} failed:`, e); } };

  section("expiry", () => {
    const exp = getTargetExpiry();
    const expEl = document.getElementById("sigExpiryLabel");
    if (expEl) expEl.textContent = `Expiry: ${exp.dateStr} (${exp.daysToExpiry}d${exp.isMonthly ? " · Monthly" : ""})`;
  });

  let momPct = null, vixVal = null;
  section("nifty", () => {
    const nifty = findIndex(rows, "NIFTY 50");
    if (!nifty) return;
    const price = parseFloat(nifty.last), prev = parseFloat(nifty.previousClose), chg = price - prev;
    const pct = prev > 0 ? (chg / prev * 100) : 0;
    momPct = pct;
    const color = chg >= 0 ? "#22c55e" : "#ef4444";
    const set = (id, t, c) => { const el = document.getElementById(id); if (el) { el.textContent = t; if (c) el.style.color = c; } };
    set("price", "₹" + price.toFixed(2), color);
    set("change", (chg >= 0 ? "▲ " : "▼ ") + Math.abs(chg).toFixed(2) + " (" + Math.abs(pct).toFixed(2) + "%)", color);
    set("niftyAsOf", "As of " + new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST");
    set("si-spot", "₹" + price.toFixed(2));
    set("si-prev", "₹" + prev.toFixed(2));
    set("si-atm", (Math.round(price / 50) * 50) + " (ATM)");
  });

  section("vix", () => {
    const vix = findIndex(rows, "INDIA VIX");
    if (!vix) return;
    vixVal = parseFloat(vix.last);
    const el = document.getElementById("si-vix"); if (el) el.textContent = vixVal.toFixed(2);
    const gp = document.getElementById("giftPanel");
    if (gp) {
      const vchg = parseFloat(vix.last) - parseFloat(vix.previousClose);
      const vpct = parseFloat(vix.previousClose) > 0 ? vchg / parseFloat(vix.previousClose) * 100 : 0;
      const c = vchg >= 0 ? "#ef4444" : "#22c55e"; // rising VIX = fear
      gp.innerHTML =
        `<div class="data-row"><span class="label">India VIX</span><span class="val" style="color:${c}">${vixVal.toFixed(2)} (${vchg >= 0 ? "+" : ""}${vpct.toFixed(2)}%)</span></div>` +
        `<div class="data-row"><span class="label">VIX prev close</span><span class="val">${parseFloat(vix.previousClose).toFixed(2)}</span></div>` +
        `<div class="data-row"><span class="label">GIFT Nifty</span><span class="val" style="color:var(--muted)">No live feed configured</span></div>`;
    }
  });

  section("fear&greed", () => updateFearGreedUI(vixVal, window.DASH_PCR ?? null, momPct));

  section("advance/decline", () => {
    const n100 = findIndex(rows, "NIFTY 100");
    if (!n100) return;
    const adv = parseInt(n100.advances) || 0, dec = parseInt(n100.declines) || 0, unch = parseInt(n100.unchanged) || 0;
    const total = adv + dec + unch || 1;
    const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
    set("adAdv", adv); set("adDec", dec); set("adUnch", unch);
    set("adTotal", `${total} / 100`);
    set("adRatio", dec > 0 ? (adv / dec).toFixed(2) : "∞");
    set("adBreadth", Math.round(adv / total * 100) + "% bullish");
    const circ = 220, advLen = adv / total * circ, decLen = dec / total * circ;
    const a = document.getElementById("adAdvArc"), d = document.getElementById("adDecArc");
    if (a) { a.setAttribute("stroke-dasharray", `${advLen} ${circ}`); a.style.strokeDashoffset = 0; }
    if (d) { d.setAttribute("stroke-dasharray", `${decLen} ${circ}`); d.style.strokeDashoffset = -advLen; }
  });

  section("nav", () => setNavUpdated());
  return true;
}

// ── Nifty chart ──
let niftyChartInstance = null;
function showChartRange(range, btn) {
  document.querySelectorAll("#chartTabBar .tab-btn").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  loadNiftyChart(range);
}

async function loadNiftyChart(range = "1d") {
  const canvas = document.getElementById("niftyChart");
  const note = document.getElementById("chartLoadNote");
  if (!canvas) return;
  if (note) note.textContent = "Loading…";
  const cfg = { "1d": ["1d", "5m"], "1mo": ["1mo", "1d"], "1y": ["1y", "1d"] }[range] || ["1d", "5m"];
  try {
    const j = await yahooChart("^NSEI", cfg[0], cfg[1], 18000);
    const res = j.chart.result[0], ts = res.timestamp || [], closes = res.indicators.quote[0].close || [];
    const pts = ts.map((t, i) => ({ t: t * 1000, y: closes[i] })).filter(p => p.y != null);
    if (!pts.length) { if (note) note.textContent = "No data"; return; }
    const intraday = range === "1d";
    const labels = pts.map(p => intraday
      ? new Date(p.t).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false })
      : new Date(p.t).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" }));
    const values = pts.map(p => p.y);
    const up = values[values.length - 1] >= values[0];
    if (niftyChartInstance) { niftyChartInstance.destroy(); niftyChartInstance = null; }
    niftyChartInstance = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: { labels, datasets: [{ data: values, borderColor: up ? "#22c55e" : "#ef4444", backgroundColor: up ? "rgba(34,197,94,0.10)" : "rgba(239,68,68,0.10)", borderWidth: 2, pointRadius: 0, tension: 0.15, fill: true }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } }, scales: { x: { grid: { color: "#262626" }, ticks: { color: "#94a3b8", maxTicksLimit: 9 } }, y: { position: "right", grid: { color: "#262626" }, ticks: { color: "#94a3b8" } } } }
    });
    if (note) note.textContent = "Loaded " + new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
  } catch (e) {
    console.warn("[dashboard] chart failed:", e);
    if (note) { note.textContent = "Chart failed (" + (e && e.message || "error") + ") — click to retry"; note.style.cursor = "pointer"; note.onclick = () => loadNiftyChart(range); }
  }
}

function resetSignalUI() {
  const log = document.getElementById("sigLog");
  if (log) log.innerHTML = `<div style="color:var(--muted);font-size:0.72rem;text-align:center;padding:8px">No signals yet today</div>`;
  const dir = document.getElementById("sigDirection");
  if (dir) { dir.textContent = "⏳ Waiting..."; dir.style.color = "#f59e0b"; }
  const sub = document.getElementById("sigSubtitle");
  if (sub) sub.textContent = "Waiting for market data";
  const pcrCount = document.getElementById("pcrDataPoints");
  if (pcrCount) pcrCount.textContent = "0";
}
