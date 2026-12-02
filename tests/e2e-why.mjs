// Abnahmetest „Warum bewegt sich der Kurs?“ mit gekennzeichneten TESTDATEN (Kerzen und Meldungen künstlich).
// Hyperliquid-1m/5m-Abfragen und alle Nachrichtenquellen werden im Test ersetzt. Start: node tests/e2e-why.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as W from './fixtures/why-testdata.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8097, BASE = `http://localhost:${PORT}/app.html`;
const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name]); console.log('  FAIL', name, '\n       ', e.message.split('\n').slice(0, 3).join(' | ')); }
}

const CORS = { 'Access-Control-Allow-Origin': '*' };
const rows = (c) => c.map((x) => ({ t: x[0], T: x[0] + 59_999, o: String(x[1]), h: String(x[2]), l: String(x[3]), c: String(x[4]), v: String(x[5]) }));
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>TESTQUELLE</title>${items.map((i) => `<item><title>${i.title}${i.publisher ? ' - ' + i.publisher : ''}</title><link>${i.url}</link><description>${i.summary || ''}</description><pubDate>${new Date(i.publishedAt).toUTCString()}</pubDate>${i.publisher ? `<source url="https://${i.pubDomain}">${i.publisher}</source>` : ''}</item>`).join('')}</channel></rss>`;
const OLD = { ...W.NEWS.unrelated, title: '[TESTDATEN] Ältere Meldung (Abdeckung)', url: 'https://example.test/old', publishedAt: W.T0 - 2 * 3_600_000 };

/** Seite mit ersetzten Daten. feeds: {coindesk:[…], fed:[…], …} oder 'down' */
async function setup(browser, feeds, { offline = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
  await ctx.route('https://api.hyperliquid.xyz/**', async (r) => {
    const b = JSON.parse(r.request().postData() || '{}');
    if (b.type === 'candleSnapshot' && ['1m', '5m'].includes(b.req.interval)) {
      const c = b.req.coin === 'BTC' ? W.candles1m() : b.req.coin === 'xyz:SP500' ? W.candles1m({ move: 0.012, seed: 5, base: 7000 }) : W.candles1m({ move: 0.02, seed: 9, base: 1700 });
      return r.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify(rows(c)) });
    }
    return r.continue();
  });
  const feedRoute = (id, url) => ctx.route(url, (r) => feeds === 'down' ? r.abort('internetdisconnected')
    : r.fulfill({ contentType: 'application/rss+xml', headers: CORS, body: rss([OLD, ...(feeds[id] || [])]) }));
  await feedRoute('fed', 'https://www.federalreserve.gov/**');
  await feedRoute('coindesk', 'https://www.coindesk.com/**');
  await feedRoute('cointelegraph', 'https://cointelegraph.com/**');
  await feedRoute('decrypt', 'https://decrypt.co/**');
  await feedRoute('bea', 'https://apps.bea.gov/**');
  await feedRoute('gnews', 'https://news.google.com/**');
  await ctx.route('https://api.gdeltproject.org/**', (r) => r.abort('timedout'));
  const p = await ctx.newPage();
  p.errors = []; p.on('pageerror', (e) => p.errors.push(e.message));
  await p.goto(BASE + (offline ? '?offline' : ''));
  await p.waitForFunction(() => document.body.dataset.libReady === '1' && document.body.dataset.source && !document.body.dataset.loading, null, { timeout: 30000 });
  await p.click('#chatFab');
  return p;
}
async function ask(p, t) {
  const n = await p.evaluate(() => document.querySelectorAll('.msg.docht').length);
  await p.fill('#chatText', t); await p.press('#chatText', 'Enter');
  await p.waitForFunction((n) => { const m = [...document.querySelectorAll('.msg.docht')]; return m.length > n && !m.at(-1).querySelector('.pulse'); }, n, { timeout: 30000 });
  return p.evaluate(() => { const m = document.querySelector('.msg.docht:last-of-type'); m.querySelectorAll('details').forEach((d) => { d.open = true; }); return { text: m.innerText, html: m.innerHTML, status: m.querySelector('[data-why-status]')?.dataset.whyStatus }; });
}

const browser = await chromium.launch();
try {
  await step('Meldung VOR der Bewegung: plausibler Auslöser mit Link, Agenturkopie einmal, Rückfragen zur selben Bewegung', async () => {
    const p = await setup(browser, { coindesk: [W.NEWS.before], cointelegraph: [W.NEWS.beforeCopy] });
    let a = await ask(p, 'Warum schießt BTC gerade hoch?');
    assert.equal(a.status, 'checked');
    assert.match(a.text, /BTC stieg ab \d\d:\d\d Uhr um 2,\d %\. Plausibler Auslöser: CoinDesk, veröffentlicht \d\d:\d\d Uhr/);
    assert.match(a.text, /\[TESTDATEN\] SEC approves options/);
    assert.match(a.text, /auf 2 Portalen/);
    assert.match(a.text, /Volumen [\d,]+× des Schnitts/);
    assert.match(a.html, /href="https:\/\/example\.test\/a"/);
    a = await ask(p, 'Kam die News vor dem Anstieg?');
    assert.match(a.text, /^Ja\. CoinDesk: Veröffentlichung \d\d:\d\d Uhr, die Bewegung begann um \d\d:\d\d Uhr – 1[0-6] Minuten später/);
    a = await ask(p, 'Ist ETH mitgezogen?');
    assert.match(a.text, /ETH von \d\d:\d\d bis \d\d:\d\d Uhr: \+[\d,]+ %/);
    a = await ask(p, 'Zeig mir die Quelle');
    assert.match(a.html, /example\.test\/a/);
    assert.equal((await p.evaluate(() => window.__docht.chat().pos)).entry, undefined, 'Warum-Fragen ändern keine Positionsdaten');
    assert.deepEqual(p.errors, []);
    await p.context().close();
  });

  await step('S&P 500: offizielle BEA-Daten vor dem Anstieg, Google-News-Bericht danach (TESTDATEN)', async () => {
    const bea = { title: '[TESTDATEN] Personal Income and Outlays, November 2026', url: 'https://example.test/bea', publishedAt: W.onsetTime() - 8 * 60_000 };
    const late = { title: '[TESTDATEN] Stocks climb as inflation cools', url: 'https://example.test/gn', publishedAt: W.onsetTime() + 25 * 60_000, publisher: 'Reuters', pubDomain: 'reuters.com' };
    const p = await setup(browser, { bea: [bea], gnews: [late], coindesk: [W.NEWS.before] });
    await p.click('[data-coin="SP500"]');
    await p.waitForFunction(() => document.querySelector('#liveHead').textContent.includes('S&P') && !document.body.dataset.loading);
    const a = await ask(p, 'Warum steigt der S&P 500 gerade?');
    assert.match(a.text, /SP500 stieg ab \d\d:\d\d Uhr/);
    assert.match(a.text, /Plausibler Auslöser: BEA \(US-Wirtschaftsdaten, offiziell\)/);
    assert.match(a.text, /BTC im selben Zeitraum/);
    assert.match(a.text, /Reuters \(über Google News\)/, 'Originalquelle aus Google News');
    assert.doesNotMatch(a.text, /CoinDesk/, 'Krypto-Portale werden für den S&P 500 nicht abgefragt');
    await p.context().close();
  });

  await step('Zu späte Meldung: Bewegung sichtbar, Auslöser offen', async () => {
    const p = await setup(browser, { decrypt: [W.NEWS.late], fed: [W.NEWS.fedDuring] });
    let a = await ask(p, 'Was ist bei BTC gerade los?');
    assert.match(a.text, /Bewegung sichtbar, Auslöser offen/);
    assert.match(a.text, /erst danach/);
    a = await ask(p, 'Kam die News vor dem Anstieg?');
    assert.match(a.text, /^(Nein|Offen)\./);
    await p.context().close();
  });

  await step('Unbelegtes Gerücht: „Boomt BTC, weil Trump gesagt hat …?“ → keine belastbare Quelle', async () => {
    const p = await setup(browser, { coindesk: [W.NEWS.before, W.NEWS.trumpMedia] });
    const a = await ask(p, 'Boomt BTC, weil Trump gesagt hat, jeder soll Bitcoin kaufen?');
    assert.match(a.text, /^Für „Trump gesagt hat, jeder soll Bitcoin kaufen“ finde ich keine belastbare Quelle/);
    await p.context().close();
  });

  await step('Aussage nach Beginn: kann den Beginn nicht erklären', async () => {
    const late = { ...W.NEWS.trumpLate, eventAt: null, publishedAt: W.onsetTime() + 15 * 60_000 };
    const p = await setup(browser, { coindesk: [late] });
    const a = await ask(p, 'Boomt BTC, weil Trump gesagt hat, jeder soll Bitcoin kaufen?');
    assert.match(a.text, /Dazu gibt es eine Meldung \(CoinDesk, veröffentlicht um \d\d:\d\d Uhr, Uhrzeit der Aussage selbst nicht belegt\)/);
    assert.match(a.text, /ob die Aussage davor fiel, ist offen/);
    assert.match(a.text, /Everyone should buy bitcoin/);
    await p.context().close();
  });

  await step('Quellenausfall vs. „geprüft, nichts gefunden“ sind unterscheidbar', async () => {
    let p = await setup(browser, 'down');
    let a = await ask(p, 'Gibt’s News dazu?');
    assert.equal(a.status, 'unreachable');
    assert.match(a.text, /Nachrichtenquellen nicht erreichbar – Auslöser nicht geprüft/);
    assert.match(a.text, /Quellen · Quellen nicht erreichbar/);
    await p.context().close();
    p = await setup(browser, { decrypt: [W.NEWS.unrelated, W.NEWS.genericBefore] });
    a = await ask(p, 'Gibt’s News dazu?');
    assert.equal(a.status, 'checked');
    assert.match(a.text, /Quellen geprüft – keine passende Meldung gefunden/);
    await p.context().close();
  });

  await step('„Dieser Dip“: Kerze im Chart antippen (offline: veraltete Daten klar gekennzeichnet)', async () => {
    const p = await setup(browser, {}, { offline: true });
    await p.fill('#chatText', 'Was war bei diesem Dip los?'); await p.press('#chatText', 'Enter');
    await p.waitForSelector('#pickHint:not([hidden])');
    const box = await p.locator('#liveChart canvas').boundingBox();
    const n = await p.evaluate(() => document.querySelectorAll('.msg.docht').length);
    await p.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.5);
    await p.waitForFunction((n) => { const m = [...document.querySelectorAll('.msg.docht')]; return m.length > n && !m.at(-1).querySelector('.pulse'); }, n, { timeout: 30000 });
    const t = await p.evaluate(() => { const m = document.querySelector('.msg.docht:last-of-type'); m.querySelectorAll('details').forEach((d) => { d.open = true; }); return m.innerText; });
    assert.match(t, /Bewegung:/);
    assert.match(t, /veraltet/);
    assert.match(t, /Offline-Modus/);
    assert.ok(await p.isHidden('#pickHint'));
    await p.context().close();
  });

  await step('Übungsmodus: vor dem Aufdecken nur bis zum Entscheidungszeitpunkt veröffentlichte Meldungen', async () => {
    const ctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
    let feed = [];
    for (const u of ['https://www.federalreserve.gov/**', 'https://www.coindesk.com/**', 'https://cointelegraph.com/**', 'https://decrypt.co/**'])
      await ctx.route(u, (r) => r.fulfill({ contentType: 'application/rss+xml', headers: CORS, body: rss(u.includes('coindesk') ? feed : []) }));
    await ctx.route('https://api.gdeltproject.org/**', (r) => r.abort('timedout'));
    const p = await ctx.newPage();
    await p.goto(BASE); await p.waitForFunction(() => document.body.dataset.libReady === '1' && document.body.dataset.source);
    await p.click('[data-view="practice"]'); await p.waitForSelector('[data-g="hold"]');
    // Krypto-Fall wählen (bei S&P-500-Fällen werden Krypto-Portale nicht abgefragt)
    for (let k = 0; k < 40 && await p.evaluate(() => window.__docht.state.practice.snap.coin === 'SP500'); k++) { await p.click('#practiceNext'); await p.waitForSelector('[data-g="hold"]'); }
    const dec = await p.evaluate(() => { const s = window.__docht.state.practice.snap; const iv = { '15m': 9e5, '1h': 36e5, '4h': 144e5 }[s.interval]; return s.time + iv; });
    feed = [
      { title: '[TESTDATEN] Fed: FOMC statement before decision', url: 'https://example.test/pre', publishedAt: dec - 30 * 60_000 },
      { title: '[TESTDATEN] SEC approves bitcoin ETF AFTER decision (Rückblick)', url: 'https://example.test/post', publishedAt: dec + 2 * 3_600_000 },
      { title: '[TESTDATEN] Abdeckung', url: 'https://example.test/cov', publishedAt: dec - 3 * 86_400_000 },
    ];
    await p.click('#chatFab');
    let a = await ask(p, 'Warum ist das gerade so gelaufen?');
    assert.match(a.text, /Übungsmodus: nur Meldungen, die bis/);
    assert.doesNotMatch(a.html, /example\.test\/post/);
    assert.match(a.text, /CoinDesk – 2 Meldungen/, 'vor dem Aufdecken: nur die 2 Meldungen bis zur Entscheidung');
    // nach dem Aufdecken dürfen spätere Meldungen (Rückblicke) erscheinen
    await p.click('[data-g="unclear"]');
    a = await ask(p, 'Warum ist das gerade so gelaufen?');
    assert.doesNotMatch(a.text, /Übungsmodus: nur Meldungen/);
    assert.match(a.text, /CoinDesk – 3 Meldungen/, 'nach dem Aufdecken: auch die spätere Meldung');
    await ctx.close();
  });
} finally {
  await browser.close();
}
srv.kill();
const failed = results.filter((r) => r[0] !== 'ok');
console.log(`\n${results.length - failed.length}/${results.length} Schritte ok`);
process.exit(failed.length ? 1 : 0);
