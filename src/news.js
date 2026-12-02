// Nachrichten- und Datenquellen für „Warum bewegt sich der Kurs?“.
// Nur kostenlose Quellen ohne Schlüssel. Abruf im Browser; in der Erweiterung erlaubt das
// Manifest (host_permissions) den Zugriff. Auf einer normalen Webseite blockiert CORS diese Feeds.

export const SOURCES = [
  // coins: für welche Märkte die Quelle abgefragt wird (ohne Angabe: alle)
  { id: 'fed', name: 'Federal Reserve (Pressemitteilungen)', kind: 'official', type: 'rss', url: 'https://www.federalreserve.gov/feeds/press_all.xml', home: 'federalreserve.gov', eventIsPublication: true },
  { id: 'bea', name: 'BEA (US-Wirtschaftsdaten, offiziell)', kind: 'official', type: 'rss', url: 'https://apps.bea.gov/rss/rss.xml', home: 'bea.gov', eventIsPublication: true },
  { id: 'coindesk', name: 'CoinDesk', kind: 'news', type: 'rss', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', home: 'coindesk.com', coins: ['BTC', 'ETH'] },
  { id: 'cointelegraph', name: 'Cointelegraph', kind: 'news', type: 'rss', url: 'https://cointelegraph.com/rss', home: 'cointelegraph.com', coins: ['BTC', 'ETH'] },
  { id: 'decrypt', name: 'Decrypt', kind: 'news', type: 'rss', url: 'https://decrypt.co/feed', home: 'decrypt.co', coins: ['BTC', 'ETH'] },
  { id: 'gnews_sp500', name: 'Google News (S&P 500)', kind: 'news', type: 'rss', url: 'https://news.google.com/rss/search?q=%22S%26P%20500%22%20OR%20%22stock%20market%22%20OR%20%22Wall%20Street%22%20when%3A2d&hl=en-US&gl=US&ceid=US:en', home: 'news.google.com', coins: ['SP500'], aggregator: true },
  { id: 'gdelt', name: 'GDELT (weltweite Nachrichtensuche)', kind: 'news', type: 'gdelt', url: 'https://api.gdeltproject.org/api/v2/doc/doc', home: 'gdeltproject.org' },
];

const strip = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#8217;/g, '’').replace(/\s+/g, ' ').trim();

/** RSS/Atom-Text -> Meldungen. Nutzt DOMParser (Browser). */
export function parseRss(text, src) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('Feed nicht lesbar');
  const nodes = [...doc.querySelectorAll('item, entry')];
  return nodes.map((n) => {
    const get = (sel) => n.getElementsByTagName(sel)[0]?.textContent?.trim() || '';
    const link = get('link') || n.getElementsByTagName('link')[0]?.getAttribute('href') || '';
    const srcEl = n.getElementsByTagName('source')[0];
    const publisher = src.aggregator && srcEl ? srcEl.textContent.trim() : null;
    let domain = null;
    try { domain = srcEl?.getAttribute('url') ? new URL(srcEl.getAttribute('url')).hostname.replace(/^www\./, '') : null; } catch { domain = null; }
    const date = get('pubDate') || get('dc:date') || get('updated') || get('published');
    const publishedAt = Date.parse(date);
    return {
      source: src.id, sourceName: publisher ? `${publisher} (über Google News)` : src.name, kind: src.kind, domain: domain || undefined,
      title: publisher ? strip(get('title')).replace(new RegExp(`\\s+-\\s+${publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`), '') : strip(get('title')),
      summary: src.aggregator ? '' : strip(get('description') || get('summary')).slice(0, 400),
      url: link, publishedAt: Number.isFinite(publishedAt) ? publishedAt : null,
      eventAt: src.eventIsPublication && Number.isFinite(publishedAt) ? publishedAt : null,
      eventBasis: src.eventIsPublication ? 'offizielle Veröffentlichung' : null,
    };
  }).filter((x) => x.title && x.publishedAt);
}

/** GDELT-Antwort -> Meldungen (seendate = Zeitpunkt, an dem GDELT den Artikel erfasst hat). */
export function parseGdelt(json, src) {
  return (json.articles || []).map((a) => {
    const m = String(a.seendate || '').match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
    return { source: src.id, sourceName: `${src.name} · ${a.domain || ''}`.trim(), kind: 'news', title: strip(a.title), summary: '', url: a.url, publishedAt: t, eventAt: null, eventBasis: null, domain: a.domain };
  }).filter((x) => x.title && x.publishedAt);
}

const gdeltTime = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14);

async function fetchText(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(timer); }
}

// Als Erweiterung: Feeds direkt abrufen (host_permissions). Als Web-App (iPad): die Feeds liegen als
// Momentaufnahme neben der App (news/status.json), erstellt alle 30 Minuten von GitHub Actions.
const isExtension = typeof location !== 'undefined' && location.protocol === 'chrome-extension:';

async function loadSnapshot() {
  try {
    const r = await fetch('news/status.json', { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function fromSnapshot(snap, query, sources) {
  const jobs = sources.map(async (src) => {
    const st = snap.sources?.[src.id];
    const base = { id: src.id, name: src.name, kind: src.kind, home: src.home, fetchedAt: st?.fetchedAt ?? snap.fetchedAt, mode: 'snapshot' };
    if (!st?.ok) return { ...base, status: 'error', error: st?.error ? `beim letzten Abruf: ${st.error}` : 'beim letzten Abruf nicht erreichbar', items: [], coverageFrom: null };
    try {
      const file = src.type === 'gdelt' ? st.files?.[query.coin] : st.file;
      if (!file) throw new Error('keine Daten');
      const text = await fetchText(file, 8000);
      const items = src.type === 'rss' ? parseRss(text, src) : parseGdelt(JSON.parse(text), src);
      return { ...base, status: 'ok', items, coverageFrom: items.length ? Math.min(...items.map((x) => x.publishedAt)) : null };
    } catch (e) {
      return { ...base, status: 'error', error: e.message || 'nicht lesbar', items: [], coverageFrom: null };
    }
  });
  return { fetchedAt: snap.fetchedAt, mode: 'snapshot', results: await Promise.all(jobs) };
}

/**
 * Ruft alle Quellen parallel ab. Ergebnis je Quelle: {id, name, status:'ok'|'error', error, items, coverageFrom}
 * query: { coin, from, to } – nur für GDELT (Suchzeitraum).
 */
export async function fetchSources(query, { sources = SOURCES, timeoutMs = 9000 } = {}) {
  sources = sources.filter((s) => !s.coins || s.coins.includes(query.coin));
  if (!isExtension) {
    const snap = await loadSnapshot();
    if (snap) return fromSnapshot(snap, query, sources);
  }
  const words = query.coin === 'ETH' ? '(ethereum OR ether)' : query.coin === 'SP500' ? '("S&P 500" OR "stock market" OR "Wall Street")' : '(bitcoin OR btc)';
  const jobs = sources.map(async (src) => {
    const t0 = Date.now();
    try {
      let items;
      if (src.type === 'rss') items = parseRss(await fetchText(src.url, timeoutMs), src);
      else {
        const q = `${words} sourcelang:english`;
        const url = `${src.url}?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=75&sort=datedesc&startdatetime=${gdeltTime(query.from)}&enddatetime=${gdeltTime(query.to)}`;
        items = parseGdelt(JSON.parse(await fetchText(url, timeoutMs)), src);
      }
      const coverageFrom = src.type === 'gdelt' ? query.from : (items.length ? Math.min(...items.map((x) => x.publishedAt)) : null);
      return { id: src.id, name: src.name, kind: src.kind, home: src.home, status: 'ok', items, coverageFrom, fetchedAt: Date.now(), ms: Date.now() - t0 };
    } catch (e) {
      return { id: src.id, name: src.name, kind: src.kind, home: src.home, status: 'error', error: e.name === 'AbortError' ? 'Zeitüberschreitung' : (e.message || 'nicht erreichbar'), items: [], coverageFrom: null };
    }
  });
  return { fetchedAt: Date.now(), results: await Promise.all(jobs) };
}
