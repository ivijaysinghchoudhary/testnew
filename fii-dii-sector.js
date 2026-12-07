/* =========================================================
   FII / DII ACTIVITY + SECTOR HEATMAP MODULE
   Extracted from Market Dashboard
   ========================================================= */

/* -----------------------------
   FII / DII TABS
----------------------------- */

function renderFIIDIIContainer() {
    const container =
        document.getElementById(
            "fii-dii-sector-container"
        );

    container.innerHTML = `
      ...all FII/DII HTML...
      ...all heatmap HTML...
    `;
}

function initFIIDIISectorModule() {

    renderFIIDIIContainer();

    loadFIIDII();
    loadSectorHeatmap();

}


function switchFIITab(tab, btn) {
  document.querySelectorAll(".tab-btn").forEach(b =>
    b.classList.remove("active")
  );

  document.querySelectorAll(".tab-pane").forEach(p =>
    p.classList.remove("active")
  );

  btn.classList.add("active");

  document
    .getElementById("fii-tab-" + tab)
    .classList.add("active");
}

/* -----------------------------
   FORMATTERS
----------------------------- */

function fmtCr(val) {
  const n = parseFloat(val);

  const abs = Math.abs(n);

  const formatted =
    abs >= 1000
      ? "₹" + (abs / 1000).toFixed(2) + "K Cr"
      : "₹" + abs.toFixed(0) + " Cr";

  return {
    str: (n >= 0 ? "+" : "-") + formatted,
    color: n >= 0 ? "#22c55e" : "#ef4444"
  };
}

/* -----------------------------
   FII TABLE RENDERING
----------------------------- */

function renderFIITable(tbodyId, rows, emptyMsg = "No data available") {

  const table = document.getElementById(tbodyId);

  if (!rows.length) {
    table.innerHTML =
      `<tr>
        <td colspan="7"
            style="color:var(--muted);
                   padding:12px;
                   text-align:center">
            ${emptyMsg}
        </td>
      </tr>`;
    return;
  }

  let html = "";

  rows.forEach(r => {

    const fiiNet = r.fiiBuy - r.fiiSell;
    const diiNet = r.diiBuy - r.diiSell;

    const fn = fmtCr(fiiNet);
    const dn = fmtCr(diiNet);

    html += `
      <tr>
        <td>${r.date}</td>

        <td style="color:var(--green)">
          ₹${Math.round(r.fiiBuy).toLocaleString("en-IN")}
        </td>

        <td style="color:var(--red)">
          ₹${Math.round(r.fiiSell).toLocaleString("en-IN")}
        </td>

        <td class="${
          fiiNet >= 0
            ? "fiidii-net-pos"
            : "fiidii-net-neg"
        }">
          ${fn.str}
        </td>

        <td style="color:var(--green)">
          ₹${Math.round(r.diiBuy).toLocaleString("en-IN")}
        </td>

        <td style="color:var(--red)">
          ₹${Math.round(r.diiSell).toLocaleString("en-IN")}
        </td>

        <td class="${
          diiNet >= 0
            ? "fiidii-net-pos"
            : "fiidii-net-neg"
        }">
          ${dn.str}
        </td>

      </tr>
    `;
  });

  table.innerHTML = html;
}

/* -----------------------------
   SUMMARY CARDS
----------------------------- */

function updateFIISummary(suffix, rows) {

  const fe = document.getElementById("fiiNet" + suffix);
  const de = document.getElementById("diiNet" + suffix);
  const ce = document.getElementById("combined" + suffix);

  if (!rows.length) {
    [fe, de, ce].forEach(el => {
      if (!el) return;
      el.textContent = "—";
      el.style.color = "var(--muted)";
    });
    return;
  }

  const fiiTotal = rows.reduce(
    (a, r) => a + (r.fiiBuy - r.fiiSell),
    0
  );

  const diiTotal = rows.reduce(
    (a, r) => a + (r.diiBuy - r.diiSell),
    0
  );

  const combined = fiiTotal + diiTotal;

  const fn = fmtCr(fiiTotal);
  const dn = fmtCr(diiTotal);
  const cn = fmtCr(combined);

  fe.textContent = fn.str;
  fe.style.color = fn.color;

  de.textContent = dn.str;
  de.style.color = dn.color;

  ce.textContent = cn.str;
  ce.style.color = cn.color;
}

/* -----------------------------
   FII / DII DATA LOAD
----------------------------- */

async function loadFIIDII() {

  try {

    const response =
      await nseAPI("/api/fiidiiTradeReact");

    const rows =
      parseNseFIIRows(response);

    const todayRows =
      rows.slice(0, 1);

    renderFIITable(
      "fiiBodyToday",
      todayRows
    );

    updateFIISummary(
      "Today",
      todayRows
    );

  } catch (err) {

    console.error(
      "FII/DII load failed",
      err
    );

    document.getElementById(
      "fiiBodyToday"
    ).innerHTML =
      `<tr>
         <td colspan="7"
             style="padding:12px;
                    text-align:center">
             Data unavailable
         </td>
       </tr>`;
  }
}

/* =========================================================
   SECTOR HEATMAP
   ========================================================= */

const sectorMap = {
  "NIFTY BANK": "Banking",
  "NIFTY IT": "IT",
  "NIFTY PHARMA": "Pharma",
  "NIFTY AUTO": "Auto",
  "NIFTY FMCG": "FMCG",
  "NIFTY METAL": "Metal",
  "NIFTY ENERGY": "Energy",
  "NIFTY REALTY": "Realty",
  "NIFTY INFRA": "Infra",
  "NIFTY MEDIA": "Media",
  "NIFTY PSU BANK": "PSU Bank",
  "NIFTY MIDCAP 100": "MidCap"
};

/* -----------------------------
   HEATMAP COLORS
----------------------------- */

function pctToHeatColor(pct) {

  const v =
    Math.max(-3, Math.min(3, pct));

  if (v >= 2)
    return {
      bg: "#166534",
      border: "#22c55e"
    };

  if (v >= 1)
    return {
      bg: "#14532d",
      border: "#4ade80"
    };

  if (v >= 0.3)
    return {
      bg: "#1a3a28",
      border: "#86efac"
    };

  if (v >= -0.3)
    return {
      bg: "#2d2a1a",
      border: "#fbbf24"
    };

  if (v >= -1)
    return {
      bg: "#3b1a1a",
      border: "#f87171"
    };

  if (v >= -2)
    return {
      bg: "#4c1414",
      border: "#ef4444"
    };

  return {
    bg: "#5c0f0f",
    border: "#dc2626"
  };
}

/* -----------------------------
   LOAD HEATMAP
----------------------------- */

async function loadSectorHeatmap() {

  try {

    const rows =
      await getAllIndices();

    let html = "";

    Object.entries(sectorMap).forEach(
      ([nseName, displayName]) => {

        const idx =
          findIndex(rows, nseName);

        if (!idx) return;

        const pct =
          parseFloat(
            idx.percentChange || 0
          );

        const price =
          parseFloat(
            idx.last || 0
          );

        const {
          bg,
          border
        } = pctToHeatColor(pct);

        html += `
          <div class="hm-cell"
               style="
                  background:${bg};
                  border:1px solid ${border}">
            <div class="hm-name">
              ${displayName}
            </div>

            <div class="hm-pct">
              ${pct > 0 ? "+" : ""}
              ${pct.toFixed(2)}%
            </div>

            <div class="hm-price">
              ${price.toFixed(2)}
            </div>
          </div>
        `;
      }
    );

    document.getElementById(
      "sectorHeatmap"
    ).innerHTML = html;

  } catch (err) {

    console.error(
      "Sector heatmap failed",
      err
    );
  }
}

/* =========================================================
   INIT
   ========================================================= */

function initFIIDIISectorModule() {

  loadFIIDII();

  loadSectorHeatmap();

  setInterval(
    loadFIIDII,
    60 * 60 * 1000
  );

  setInterval(
    loadSectorHeatmap,
    60 * 1000
  );
}
