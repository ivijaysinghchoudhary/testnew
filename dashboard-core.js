// Modular core logic for index.html:
// Expiry/Holiday-aware option chain helper, Fear & Greed, PCR/SMR chart, Trading Log, and Base Dashboard loader.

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
  let target = dateKey(current) <= dateKey(today) ? prevTradingDay(addDays(scheduled, 7)) : current;
  if (tradingDaysBetween(today, target) < 3) {
    target = prevTradingDay(addDays(nextTuesdayOnOrAfter(target), 7));
  }
  const monthlyAdjusted = prevTradingDay(lastTuesdayOfMonth(target));
  return {
    dateStr: displayDateStr(target),
    apiDate: nseDateStr(target),
    daysToExpiry: tradingDaysBetween(today, target),
    isExpiryDay: todayIsExp,
    isMonthly: dateKey(monthlyAdjusted) === dateKey(target),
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

function updateFearGreedUI(vix, pcr) {
  const vixScore = Math.min(100, Math.max(0, (vix - 10) / 20 * 100));
  const pcrScore = Math.min(100, Math.max(0, (pcr - 0.5) / 1.0 * 100));
  const composite = Math.round(vixScore * 0.5 + pcrScore * 0.5);
  let sentiment = "Neutral", color = "#f59e0b";
  if (composite <= 25) { sentiment = "Extreme Greed"; color = "#ef4444"; }
  else if (composite <= 45) { sentiment = "Greed"; color = "#f97316"; }
  else if (composite >= 75) { sentiment = "Extreme Fear"; color = "#22c55e"; }
  else if (composite >= 55) { sentiment = "Fear"; color = "#84cc16"; }

  const fgVal = document.getElementById("fgValue");
  const fgSent = document.getElementById("fgSentiment");
  if (fgVal) { fgVal.textContent = composite; fgVal.style.color = color; }
  if (fgSent) { fgSent.textContent = sentiment; fgSent.style.color = color; }
  const needle = document.getElementById("fgNeedle");
  if (needle) needle.setAttribute("transform", `rotate(${-90 + composite * 1.8}, 90, 90)`);
  const arc = document.getElementById("fgArc");
  if (arc) arc.style.strokeDashoffset = 251 - (composite / 100) * 251;
}

async function loadBaseDashboard() {
  try {
    const rows = await getAllIndices();
    hideErrorBanner();
    const exp = getTargetExpiry();
    const expEl = document.getElementById("sigExpiryLabel");
    if (expEl) expEl.textContent = `Expiry: ${exp.dateStr} (${exp.daysToExpiry}d${exp.isMonthly ? " · Monthly" : ""})`;

    const nifty = findIndex(rows, "NIFTY 50");
    if (nifty) {
      const price = parseFloat(nifty.last), prev = parseFloat(nifty.previousClose), chg = price - prev;
      const pct = prev > 0 ? (chg / prev * 100).toFixed(2) : "0.00";
      const color = chg >= 0 ? "#22c55e" : "#ef4444";
      document.getElementById("price").textContent = "₹" + price.toFixed(2);
      document.getElementById("price").style.color = color;
      document.getElementById("change").textContent = (chg >= 0 ? "▲ " : "▼ ") + Math.abs(chg).toFixed(2) + " (" + Math.abs(pct) + "%)";
      document.getElementById("change").style.color = color;
      document.getElementById("si-spot").textContent = "₹" + price.toFixed(2);
      document.getElementById("si-prev").textContent = "₹" + prev.toFixed(2);
      document.getElementById("si-atm").textContent = (Math.round(price / 50) * 50) + " (ATM)";
    }
    const vix = findIndex(rows, "INDIA VIX");
    if (vix) {
      const v = parseFloat(vix.last);
      document.getElementById("si-vix").textContent = v.toFixed(2);
      const pcr = Math.max(0.6, Math.min(1.5, 1.0 + (20 - v) / 40));
      document.getElementById("pcrValue").textContent = pcr.toFixed(2);
      document.getElementById("pcrLabel").textContent = pcr >= 1.1 ? "Fear Zone (Bullish)" : pcr <= 0.9 ? "Greed Zone" : "Neutral Market";
      updateFearGreedUI(v, pcr);
    }
    const n100 = findIndex(rows, "NIFTY 100");
    if (n100) {
      const adv = parseInt(n100.advances) || 0, dec = parseInt(n100.declines) || 0, unch = parseInt(n100.unchanged) || 0;
      const total = adv + dec + unch || 1;
      document.getElementById("adAdv").textContent = adv;
      document.getElementById("adDec").textContent = dec;
      document.getElementById("adUnch").textContent = unch;
      document.getElementById("adTotal").textContent = `${total} / 100`;
      document.getElementById("adRatio").textContent = dec > 0 ? (adv / dec).toFixed(2) : "∞";
      document.getElementById("adBreadth").textContent = Math.round(adv / total * 100) + "% bullish";
    }
    setNavUpdated();
  } catch (e) {
    console.warn("Base dashboard load failed:", e);
    showErrorBanner("Unable to fetch live NSE data. Check your connection or retry.", loadBaseDashboard);
  }
}

let niftyChartInstance = null;
function showChartRange(range, btn) {
  document.querySelectorAll("#chartTabBar .tab-btn").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  loadNiftyChart(range);
}

async function loadNiftyChart(range = "1d") {
  const canvas = document.getElementById("niftyChart");
  if (!canvas) return;
  const cfg = { "1d": ["1d","5m"], "1mo": ["1mo","1d"], "1y": ["1y","1d"] }[range] || ["1d","5m"];
  try {
    const j = await yahooChart("^NSEI", cfg[0], cfg[1], 18000);
    const res = j.chart.result[0], ts = res.timestamp || [], closes = res.indicators.quote[0].close || [];
    const pts = ts.map((t, i) => ({ t: t * 1000, y: closes[i] })).filter(p => p.y != null);
    if (!pts.length) return;
    const labels = pts.map(p => new Date(p.t).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }));
    const values = pts.map(p => p.y);
    const up = values[values.length - 1] >= values[0];
    if (niftyChartInstance) { niftyChartInstance.destroy(); niftyChartInstance = null; }
    niftyChartInstance = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: { labels, datasets: [{ data: values, borderColor: up ? "#22c55e" : "#ef4444", backgroundColor: up ? "rgba(34,197,94,0.10)" : "rgba(239,68,68,0.10)", borderWidth: 2, pointRadius: 0, tension: 0.15, fill: true }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { display: false } }, scales: { x: { grid: { color: "#262626" }, ticks: { color: "#94a3b8", maxTicksLimit: 9 } }, y: { position: "right", grid: { color: "#262626" }, ticks: { color: "#94a3b8" } } } }
    });
    const note = document.getElementById("chartLoadNote");
    if (note) note.textContent = "Loaded";
  } catch {}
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
