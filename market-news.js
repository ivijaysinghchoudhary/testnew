/*
 * Market News module
 * Owns RSS parsing/fallbacks, Market News columns, RSS-backed
 * announcements, and UI minimize/expand toggles.
 * Keep this file beside index.html in the GitHub repository.
 *
 * Reads dashboard configuration at call time: NEWS_BUNDLE_URL, JINA_BASE.
 * Uses dashboard accounting callback: trackData().
 */

// Start collapsed on every page load. Market News data is fetched only
// after the user explicitly expands this section.
let marketNewsSectionMinimized = true;
let _marketNewsLoadPromise = null;

function syncNewsMinimizeUI() {
  const body = document.getElementById("marketNewsSectionBody");
  const button = document.getElementById("marketNewsToggle");
  if (!body || !button) return;

  body.style.display = marketNewsSectionMinimized ? "none" : "";
  button.textContent = marketNewsSectionMinimized ? "+" : "−";
  button.title = marketNewsSectionMinimized ? "Expand Market News" : "Minimize Market News";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-expanded", String(!marketNewsSectionMinimized));
}

function toggleMarketNewsSection() {
  marketNewsSectionMinimized = !marketNewsSectionMinimized;
  syncNewsMinimizeUI();

  // Defer Market News column RSS work until the section is expanded.
  if (!marketNewsSectionMinimized) {
    loadAllNews().catch(error => console.warn("Market News refresh failed:", error));
  }
}

document.addEventListener("click", event => {
  const button = event.target.closest("#marketNewsToggle");
  if (!button) return;
  event.preventDefault();
  toggleMarketNewsSection();
});

document.addEventListener("DOMContentLoaded", syncNewsMinimizeUI);

function marketNewsEscHtml(value) {
  return String(value ?? "")
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, (m, e) => ({
      amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'"
    }[e.toLowerCase()] ?? m))
    .replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}
function marketNewsSafeHref(value) {
  try {
    const url = new URL(String(value || ""), location.href);
    return (url.protocol === "https:" || url.protocol === "http:")
      ? marketNewsEscHtml(url.href) : "#";
  } catch { return "#"; }
}
function marketNewsDate(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toDateString();
}
function marketNewsFetchWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

// Try feeds in order; keep the first one that returns usable items.
// rss2json is dead (403 for every feed as of Oct 2026), so parse the XML
// directly and fall back to Jina's raw-text proxy when CORS blocks us.
const _rssCache = new Map();

// Map the browser feed URLs to the keys returned by the Worker /news bundle.
const NEWS_FEED_KEYS = {
  "https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms": "etmarkets",
  "https://www.livemint.com/rss/markets": "livemint",
  "https://www.business-standard.com/rss/markets-106.rss": "bsmarkets",
  "https://www.business-standard.com/rss/economy-102.rss": "rbi_bs",
  "https://www.livemint.com/rss/economy": "rbi_lm",
  "https://www.business-standard.com/rss/companies-101.rss": "results_bs",
};
let _newsBundle = null, _newsBundleTs = 0, _newsBundleP = null, _newsBundleDownUntil = 0;

async function getNewsBundle(force = false) {
  if (!NEWS_BUNDLE_URL) return null;
  if (!force && _newsBundle && Date.now() - _newsBundleTs < 10 * 60 * 1000) return _newsBundle;
  if (_newsBundleP) return _newsBundleP;
  if (!force && Date.now() < _newsBundleDownUntil) return null;

  _newsBundleP = marketNewsFetchWithTimeout(NEWS_BUNDLE_URL, {
    headers: { "Accept": "application/json" },
    cache: "no-store",
  }, 14000)
    .then(async r => {
      if (!r.ok) throw new Error("news bundle HTTP " + r.status);
      const d = await r.json();
      const feeds = d?.feeds || {};
      const ok = Object.values(feeds).some(f => f?.ok && f?.text);
      if (!ok) throw new Error("news bundle returned no usable feeds");
      _newsBundle = d;
      _newsBundleTs = Date.now();
      return d;
    })
    .catch(e => {
      _newsBundleDownUntil = Date.now() + 5 * 60 * 1000;
      console.warn("News bundle unavailable:", e.message);
      return null;
    })
    .finally(() => { _newsBundleP = null; });

  return _newsBundleP;
}
function bundleFeedText(url) {
  const key = NEWS_FEED_KEYS[url];
  const feed = key && _newsBundle?.feeds ? _newsBundle.feeds[key] : null;
  return feed?.ok && feed?.text ? feed.text : "";
}

function parseFeedXml(raw) {
  if (!raw || typeof raw !== "string") return [];
  let text = raw;
  const start = text.search(/<rss|<feed|<rdf:RDF/i);
  if (start > 0) text = text.slice(start);
  const endMatch = text.match(/<\/rss>|<\/feed>/i);
  if (endMatch) text = text.slice(0, text.indexOf(endMatch[0]) + endMatch[0].length);

  const doc = new DOMParser().parseFromString(text, "text/xml");
  if (doc.querySelector("parsererror")) return [];
  let nodes = [...doc.querySelectorAll("item")];
  if (!nodes.length) nodes = [...doc.querySelectorAll("entry")];

  return nodes.map(n => {
    const textOf = tag => {
      const el = n.getElementsByTagName(tag)[0];
      return el ? (el.textContent || "").trim() : "";
    };
    let link = textOf("link");
    if (!link) link = n.getElementsByTagName("link")[0]?.getAttribute("href") || "";
    const pubDate = textOf("pubDate") || textOf("published") || textOf("updated") || textOf("dc:date");
    return {
      title: textOf("title"),
      link,
      pubDate,
      description: textOf("description") || textOf("summary"),
    };
  }).filter(i => i.title && i.link);
}

async function fetchFeedText(url) {
  const direct = async () => {
    try {
      const r = await marketNewsFetchWithTimeout(url, { headers: { "Accept": "application/rss+xml, application/xml, text/xml, */*" } });
      if (r.ok) {
        const t = await r.text();
        if (/<rss|<feed|<rdf:RDF/i.test(t)) return t;
      }
    } catch {}
    return "";
  };
  const viaJina = async () => {
    try {
      const r = await marketNewsFetchWithTimeout(JINA_BASE + url, { headers: { "X-Return-Format": "text" } });
      if (r.ok) {
        const t = await r.text();
        if (/<rss|<feed|<rdf:RDF/i.test(t)) return t;
      }
    } catch {}
    return "";
  };

  // These publishers consistently block browser CORS. When a Worker bundle
  // URL is configured, try Jina first (no CORS console noise) and use direct
  // only as the last resort. Without a Worker URL, keep the old direct-first
  // behaviour for feeds that do allow CORS.
  if (NEWS_BUNDLE_URL && NEWS_FEED_KEYS[url]) {
    return (await viaJina()) || (await direct());
  }
  return (await direct()) || (await viaJina());
}

async function rssItems(urls, filterFn, useBundle = true) {
  // Market News columns use the consolidated bundle; independent announcement
  // panels fetch only their own feeds so they don't pull the whole news bundle.
  if (useBundle) await getNewsBundle().catch(() => null);

  const choose = items => {
    if (!filterFn) return items;
    const matched = items.filter(filterFn);
    return matched.length >= 2 ? matched : items;
  };

  for (const url of urls) {
    try {
      const cached = _rssCache.get(url);
      if (cached && Date.now() - cached.ts < 10 * 60000 && cached.items.length) {
        const items = choose(cached.items);
        if (items.length) return items;
      }

      // Preferred path: one Worker request already contains every feed.
      const bundledText = useBundle ? bundleFeedText(url) : "";
      if (bundledText) {
        const parsed = parseFeedXml(bundledText);
        if (parsed.length) {
          _rssCache.set(url, { ts: Date.now(), items: parsed });
          const items = choose(parsed);
          if (items.length) return items;
        }
      }

      // Fallback: direct feed, then Jina, feed by feed.
      const text = await fetchFeedText(url);
      const parsed = parseFeedXml(text);
      if (parsed.length) {
        _rssCache.set(url, { ts: Date.now(), items: parsed });
        const items = choose(parsed);
        if (items.length) return items;
      }
    } catch {}
  }
  return [];
}

const RBI_FEEDS = [
  "https://www.business-standard.com/rss/economy-102.rss",
  "https://www.livemint.com/rss/economy"
];
const RESULT_FEEDS = [
  "https://www.business-standard.com/rss/companies-101.rss",
  "https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms"
];

async function loadAnnouncements() {
  const rbiEl = document.getElementById("annRBI");
  const nseEl = document.getElementById("annNSE");

  // Always show the verified policy snapshot (63rd MPC, 5–7 Oct 2026), then live headlines if any.
  const policyCard = `<div class="ann-item">
      <div><span class="ann-badge badge-rbi">RBI</span></div>
      <div class="ann-title">MPC 5–7 Oct 2026 · Repo <strong>5.50%</strong> (+25 bps) · Stance: <strong>Calibrated tightening</strong></div>
      <div class="ann-date">SDF 5.25% · MSF &amp; Bank Rate 5.75% · Next MPC: 2–4 Dec 2026</div>
    </div>`;

  const rbiPool  = (await Promise.all(RBI_FEEDS.map(f => rssItems([f], null, false)))).flat();
  const rbiItems = rbiPool
    .filter(i => /rbi|reserve bank|repo rate|monetary policy|policy rate|inflation|cpi/i.test(i.title))
    .slice(0, 4);
  if (rbiEl) {
    rbiEl.innerHTML = policyCard + rbiItems.map(item => `<div class="ann-item">
          <div><span class="ann-badge badge-rbi">POLICY</span></div>
          <div class="ann-title"><a href="${marketNewsSafeHref(item.link)}" target="_blank" rel="noopener" style="color:var(--text);text-decoration:none">${marketNewsEscHtml(item.title)}</a></div>
          <div class="ann-date">${marketNewsEscHtml(marketNewsDate(item.pubDate))}</div>
        </div>`).join("");
  }

  // Corporate results & NSE announcements
  const resPool = (await Promise.all(RESULT_FEEDS.map(f => rssItems([f], null, false)))).flat();
  let resItems = resPool.filter(i => /result|q[1-4]\b|profit|revenue|earnings|nse|bse|board/i.test(i.title)).slice(0, 6);
  let resBadge = "RESULT";
  if (!resItems.length) { resItems = resPool.slice(0, 6); resBadge = "NEWS"; }
  if (nseEl) {
    nseEl.innerHTML = resItems.length
      ? resItems.map(item => `<div class="ann-item">
          <div><span class="ann-badge badge-result">${resBadge}</span></div>
          <div class="ann-title"><a href="${marketNewsSafeHref(item.link)}" target="_blank" rel="noopener" style="color:var(--text);text-decoration:none">${marketNewsEscHtml(item.title)}</a></div>
          <div class="ann-date">${marketNewsEscHtml(marketNewsDate(item.pubDate))}</div>
        </div>`).join("")
      : `<div style="color:var(--muted);font-size:0.8rem;line-height:1.6">Results feed unavailable right now.<br>
         See <a href="https://www.nseindia.com/companies-listing/corporate-filings-financial-results" target="_blank" rel="noopener" style="color:var(--accent)">NSE corporate results</a>.</div>`;
  }

  syncNewsMinimizeUI();
}

/* ─── RSS NEWS ─── */
async function fetchRSS(url, id) {
  if (marketNewsSectionMinimized) return;
  const box = document.querySelector("#" + id + " .content");
  if (!box) return;
  const items = await rssItems([url]);
  box.innerHTML = items.length
    ? items.slice(0, 10).map(n => `<div class="news-item">
        <a href="${marketNewsSafeHref(n.link)}" target="_blank" rel="noopener">${marketNewsEscHtml(n.title)}</a>
        <div class="news-date">${marketNewsEscHtml(marketNewsDate(n.pubDate))}</div>
      </div>`).join("")
    : `<div style="color:var(--muted);font-size:0.78rem;line-height:1.6">
        Feed unavailable right now — bundle, direct and proxy fetches all failed.<br>
        <a href="${marketNewsSafeHref(url)}" target="_blank" rel="noopener" style="color:var(--accent)">Open source ↗</a>
        <div style="font-size:0.62rem;color:var(--muted);margin-top:4px">Retries automatically with the next refresh</div>
      </div>`;
}

const NEWS_COLUMNS = [
  { id: "etmarkets", url: "https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms" },
  { id: "livemint",  url: "https://www.livemint.com/rss/markets" },
  { id: "bsmarkets", url: "https://www.business-standard.com/rss/markets-106.rss" },
];
async function loadAllNews() {
  // Scheduled refreshes must not download the bundle or feeds while collapsed.
  if (marketNewsSectionMinimized) return;

  // Avoid duplicate requests if the user expands while a scheduled refresh starts.
  if (_marketNewsLoadPromise) return _marketNewsLoadPromise;

  _marketNewsLoadPromise = (async () => {
    await getNewsBundle().catch(() => null);

    // If the user collapsed the section while the bundle was loading, stop here.
    if (marketNewsSectionMinimized) return;

    await Promise.allSettled(NEWS_COLUMNS.map(c => fetchRSS(c.url, c.id)));
    if (!marketNewsSectionMinimized) {
      syncNewsMinimizeUI();
      trackData("rss");
    }
  })().finally(() => {
    _marketNewsLoadPromise = null;
  });

  return _marketNewsLoadPromise;
}
