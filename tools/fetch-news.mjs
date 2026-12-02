// Holt die Nachrichten-Feeds als Momentaufnahme für die Web-App (läuft in GitHub Actions).
// Ergebnis: <ziel>/status.json + eine Datei je Quelle. Fehler einer Quelle stoppen die anderen nicht.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const out = process.argv[2] || 'news';
mkdirSync(out, { recursive: true });
const UA = 'Mozilla/5.0 (compatible; Docht-Feed/1.0; +https://github.com)';
const FEEDS = {
  fed: 'https://www.federalreserve.gov/feeds/press_all.xml',
  bea: 'https://apps.bea.gov/rss/rss.xml',
  gnews_sp500: 'https://news.google.com/rss/search?q=%22S%26P%20500%22%20OR%20%22stock%20market%22%20OR%20%22Wall%20Street%22%20when%3A2d&hl=en-US&gl=US&ceid=US:en',
  coindesk: 'https://www.coindesk.com/arc/outboundfeeds/rss/',
  cointelegraph: 'https://cointelegraph.com/rss',
  decrypt: 'https://decrypt.co/feed',
};
const GDELT = {
  BTC: '(bitcoin OR btc) sourcelang:english',
  ETH: '(ethereum OR ether) sourcelang:english',
  SP500: '("S&P 500" OR "stock market" OR "Wall Street") sourcelang:english',
};

async function get(url, ms = 25000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

const status = { fetchedAt: Date.now(), sources: {} };
await Promise.all(Object.entries(FEEDS).map(async ([id, url]) => {
  try {
    const text = await get(url);
    if (!/<(item|entry)\b/.test(text)) throw new Error('kein Feed-Inhalt');
    writeFileSync(path.join(out, `${id}.xml`), text);
    status.sources[id] = { ok: true, file: `news/${id}.xml`, fetchedAt: Date.now() };
  } catch (e) {
    status.sources[id] = { ok: false, error: e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message, fetchedAt: Date.now() };
  }
}));
const files = {};
let gdeltErr = null;
for (const [coin, q] of Object.entries(GDELT)) {
  try {
    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=artlist&format=json&maxrecords=150&sort=datedesc&timespan=3d`;
    const text = await get(url, 40000);
    JSON.parse(text);
    writeFileSync(path.join(out, `gdelt-${coin}.json`), text);
    files[coin] = `news/gdelt-${coin}.json`;
  } catch (e) { gdeltErr = e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message; }
  await new Promise((r) => setTimeout(r, 5500)); // GDELT erlaubt etwa eine Anfrage alle 5 Sekunden
}
status.sources.gdelt = Object.keys(files).length ? { ok: true, files, fetchedAt: Date.now() } : { ok: false, error: gdeltErr || 'nicht erreichbar', fetchedAt: Date.now() };
writeFileSync(path.join(out, 'status.json'), JSON.stringify(status, null, 1));
console.log(Object.entries(status.sources).map(([k, v]) => `${k}: ${v.ok ? 'ok' : 'Fehler – ' + v.error}`).join('\n'));
