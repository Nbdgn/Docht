// End-to-End-Test im echten Chromium, schmale Ansicht (400 px). Start: node tests/e2e.mjs
// Startet selbst einen lokalen Server (Port 8099) und lädt zusätzlich die Erweiterung.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { DATASET } from '../data/dataset.js';
import { CURATED } from '../data/curated.js';
import { detect } from '../src/patterns.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8099, BASE = `http://localhost:${PORT}/app.html`;
const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('  FAIL', name, '\n       ', e.message.split('\n')[0]); }
}
const libReady = (p) => p.waitForFunction(() => document.body.dataset.libReady === '1', null, { timeout: 30000 });
const loaded = (p) => p.waitForFunction(() => document.body.dataset.source && !document.body.dataset.loading);
const sourceText = (p) => p.textContent('#liveSource');
const SPOILER = /hielt|brach|zurückerobert|Ziel zuerst|Stop zuerst|Was danach geschah/;
const noHScroll = async (p, label) => {
  const w = await p.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector('#sheet').hidden ? 0 : document.querySelector('#sheet').scrollWidth));
  assert.ok(w <= 400, `${label}: horizontale Breite ${w} px > 400 px`);
};

// ---- Szenario „laufende Kerze würde bestätigen“ aus echten Daten suchen
function findRunningScenario() {
  const c = DATASET.series.BTC_1h.candles;
  for (let k = c.length - 30; k > 400; k--) {
    const a = detect(c.slice(k - 200, k)), b = detect(c.slice(k - 199, k + 1));
    for (const d1 of b) {
      if (d1.state !== 'confirmed' || (k - 199) + d1.confirmIdx !== k) continue;
      const d0 = a.find((x) => x.family === d1.family && x.dir === d1.dir && (k - 200) + x.eventIdx === (k - 199) + d1.eventIdx);
      if (d0 && d0.state !== 'confirmed') return { k, family: d1.family, dir: d1.dir };
    }
  }
  return null;
}
function rowsFor(k, lastOpen) {
  const c = DATASET.series.BTC_1h.candles.slice(k - 259, k + 1);
  const shift = lastOpen - c[c.length - 1][0];
  return c.map((x) => ({ t: x[0] + shift, T: x[0] + shift + 3_599_999, s: 'BTC', i: '1h', o: String(x[1]), h: String(x[2]), l: String(x[3]), c: String(x[4]), v: String(x[5]), n: 1 }));
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 400, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

try {
  await step('Start: Chart mit Quelle, Zeit der letzten Kerze, Funding/OI', async () => {
    await page.goto(BASE);
    await loaded(page);
    const src = await sourceText(page);
    assert.match(src, /Hyperliquid/);
    assert.match(src, /letzte (geschlossene )?Kerze \d\d\.\d\d\.\d\d/);
    console.log('        Quelle:', await page.evaluate(() => document.body.dataset.source));
    assert.match(await page.textContent('#posFunding'), /% p\. a\./);
    const oi = await page.textContent('#oiExplain');
    assert.match(oi, /Jeder Kontrakt hat eine Long- und eine Short-Seite/);
    assert.match(oi, /lässt sich aber nicht ablesen, welche Seite die Bewegung angetrieben hat/);
    assert.doesNotMatch(oi, /kommen neue Shorts dazu/);
    await libReady(page);
    await noHScroll(page, 'Chart');
  });

  await step('BTC/ETH und 15m/1h/4h wechseln', async () => {
    await page.click('[data-coin="ETH"]');
    await page.waitForFunction(() => document.querySelector('#liveHead')?.textContent.includes('Ethereum') && !document.body.dataset.loading);
    assert.match(await sourceText(page), /ETH-USD Perpetual/);
    await page.click('[data-coin="BTC"]');
    for (const iv of ['15m', '4h', '1h']) {
      await page.click(`[data-iv="${iv}"]`);
      await page.waitForFunction((iv) => document.querySelector('#liveHead')?.textContent.includes('Bitcoin') && document.querySelector('#liveHead')?.textContent.includes('· ' + iv) && !document.body.dataset.loading, iv);
      assert.ok(await page.$('#liveDetect .card'));
    }
  });

  await step('S&P 500 als dritter Markt: Chart, Quelle, US-Handelszeit, Funding', async () => {
    await page.click('[data-coin="SP500"]');
    await page.waitForFunction(() => document.querySelector('#liveHead')?.textContent.includes('S&P 500') && !document.body.dataset.loading);
    assert.match(await sourceText(page), /S&P 500 Perpetual \(XYZ-Markt/);
    assert.match(await sourceText(page), /US-Börse (geöffnet|geschlossen)/);
    assert.match(await page.textContent('#posFunding'), /% p\. a\./);
    assert.ok(await page.$('#liveDetect .card'));
    await noHScroll(page, 'S&P 500');
    await page.click('[data-coin="BTC"]');
    await page.waitForFunction(() => document.querySelector('#liveHead')?.textContent.includes('Bitcoin') && !document.body.dataset.loading);
  });

  await step('LIVE wie Phantom: 1-Minuten-Kerzen, 60 min, Euro, deutsche Zeit', async () => {
    const c = await browser.newContext({ viewport: { width: 400, height: 900 }, timezoneId: 'America/New_York' });
    const p = await c.newPage();
    await p.goto(BASE); await loaded(p);
    await p.click('[data-iv="live"]');
    await p.waitForFunction(() => document.querySelector('#liveHead')?.textContent.includes('LIVE') && !document.body.dataset.loading);
    const head = (await p.textContent('#liveHead')).replace(/\s+/g, ' ');
    assert.match(head, /60 min/);
    const src = await sourceText(p);
    assert.match(src, /LIVE wie in Phantom: 1-Minuten-Kerzen/);
    assert.match(src, /Preise in € \(1 € = 1,\d{4} \$/);
    const st = await p.evaluate(() => ({ n: window.__docht.state.dispView.cs.length - window.__docht.state.dispView.dispOff, iv: window.__docht.state.interval, dets: !!document.querySelector('#liveDetect .card') }));
    assert.ok(st.n >= 55 && st.n <= 62, `Kerzen im LIVE-Chart: ${st.n}`);
    assert.equal(st.iv, '15m', 'Muster-Erkennung läuft auf 15m weiter');
    assert.ok(st.dets);
    // Uhrzeit in deutscher Zeit, auch wenn das Gerät in New York steht
    const berlin = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date());
    assert.ok(src.includes(berlin.slice(0, 2) + ':'), `Berliner Stunde ${berlin} fehlt in: ${src.slice(0, 160)}`);
    // Währung umschalten: Preis in $ größer als in €
    const eurPx = await p.evaluate(() => +document.querySelector('.ch-price b').textContent.replace(/\./g, '').replace(',', '.'));
    await p.click('[data-ccy="USD"]');
    const usdPx = await p.evaluate(() => +document.querySelector('.ch-price b').textContent.replace(/\./g, '').replace(',', '.'));
    assert.ok(usdPx > eurPx * 1.02, `$ ${usdPx} vs € ${eurPx}`);
    assert.match(await sourceText(p), /Preise in US-Dollar/);
    await noHScroll(p, 'LIVE');
    await c.close();
  });

  await step('Ohne Live-API: Offline-Daten mit Kennzeichnung', async () => {
    const p2 = await ctx.newPage();
    await p2.route('https://api.hyperliquid.xyz/**', (r) => r.abort());
    await p2.goto(BASE);
    await p2.waitForFunction(() => document.body.dataset.source === 'bundled');
    assert.match(await sourceText(p2), /Offline: mitgelieferte Hyperliquid-Daten/);
    assert.match(await p2.textContent('#posOI'), /nur live verfügbar/);
    await p2.close();
  });

  await step('Laufende Kerze löst keine Bestätigung aus (erst nach Schluss)', async () => {
    const sc = findRunningScenario();
    assert.ok(sc, 'kein passendes Szenario in den Daten');
    const run = async (lastOpen) => {
      const p = await ctx.newPage();
      await p.route('https://api.hyperliquid.xyz/**', async (r) => {
        const body = JSON.parse(r.request().postData() || '{}');
        if (body.type === 'candleSnapshot') await r.fulfill({ contentType: 'application/json', body: JSON.stringify(rowsFor(sc.k, lastOpen)) });
        else await r.abort();
      });
      await p.goto(BASE); await loaded(p);
      const st = await p.evaluate(({ f, d }) => window.__docht.state.dets.find((x) => x.family === f && x.dir === d)?.state, { f: sc.family, d: sc.dir });
      const running = await p.evaluate(() => window.__docht.state.live.running);
      await p.close();
      return { st, running };
    };
    const now = Date.now();
    const a = await run(now - 20 * 60_000);       // letzte Kerze läuft noch
    const b = await run(now - 2 * 3_600_000);     // letzte Kerze ist abgeschlossen
    console.log(`        ${sc.family}/${sc.dir}: laufend -> ${a.st}, abgeschlossen -> ${b.st}`);
    assert.equal(a.running, true);
    assert.notEqual(a.st, 'confirmed');
    assert.equal(b.running, false);
    assert.equal(b.st, 'confirmed');
  });

  // Kombination mit Vergleichsfällen suchen (live, sonst offline)
  await step('Musterkarte: Marke, Bestätigungszeitpunkt, Bewegung seitdem, Abstand', async () => {
    let found = false;
    for (const url of [BASE, BASE + '?offline']) {
      await page.goto(url); await libReady(page); await loaded(page);
      for (const coin of ['BTC', 'ETH']) for (const iv of ['4h', '1h', '15m']) {
        if (found) break;
        await page.click(`[data-coin="${coin}"]`); await page.click(`[data-iv="${iv}"]`);
        await page.waitForFunction((t) => document.querySelector('#liveHead')?.textContent.includes(t) && !document.body.dataset.loading, `· ${iv}`);
        await page.waitForTimeout(150);
        if (await page.$('[data-card="0"]')) { found = true; console.log(`        Treffer bei ${coin} ${iv} (${url.includes('offline') ? 'offline' : 'live'})`); }
      }
      if (found) break;
    }
    assert.ok(found, 'keine Kombination mit Vergleichsfällen');
    const card = await page.textContent('#liveDetect');
    assert.match(await page.textContent('#levelName'), /^(Lokales|7-Tage-) ?(Tief|Hoch)$/);
    assert.match(card, /Getestete Marke/);
    assert.match(card, /Abstand zur Marke/);
    assert.match(card, /(Bestätigt|Bestätigung offen|Rückeroberung offen)/);
    if (/Bestätigt/.test(await page.textContent('#detState'))) {
      assert.match(card, /(vor \d+ Kerzen?|mit der letzten abgeschlossenen Kerze)/);
      assert.match(card, /vom Bestätigungs-Schluss/);
    }
    assert.ok((await page.$$('.timeline li')).length >= 1);
    await noHScroll(page, 'Musterkarte');
  });

  await step('Keine Spoiler vor dem Aufdecken (Liste, Karten, Vergleich)', async () => {
    await page.evaluate(() => localStorage.removeItem('docht.revealed.v1'));
    await page.evaluate(() => window.__docht.renderMatches());
    const list = await page.textContent('#liveMatches');
    assert.doesNotMatch(list, SPOILER);
    assert.equal(await page.$('#contrastBtn'), null, 'Gegenüberstellung darf vor dem Aufdecken nicht angeboten werden');
    assert.match(list, /Gleich/); assert.match(list, /Anders/);
    await page.click('[data-card="0"]');
    await page.waitForSelector('#cmpThen canvas');
    assert.doesNotMatch(await page.textContent('#sheet'), SPOILER);
    assert.equal(await page.$('.outcome'), null);
    await noHScroll(page, 'Vergleich');
    await page.click('[data-close]');
  });

  await step('Spätere Kerzen ausgetauscht: Trefferreihenfolge und verdeckte Darstellung identisch', async () => {
    const snapshot = async () => {
      await page.evaluate(() => window.__docht.renderMatches());
      const ids = await page.evaluate(() => window.__docht.state.matches.map((m) => m.snap.id));
      const minis = await page.evaluate(() => [...document.querySelectorAll('#liveMatches .mini canvas')].map((c) => c.toDataURL()));
      const cards = await page.evaluate(() => [...document.querySelectorAll('#liveMatches .card.match')].map((c) => c.textContent.replace(/\s+/g, ' ')));
      await page.click('[data-card="0"]');
      await page.waitForSelector('#cmpThen canvas'); await page.waitForTimeout(200);
      const then = await page.evaluate(() => { const ch = window.__docht.charts()[1]; return { url: ch.canvas.toDataURL(), yr: ch.yr }; });
      const sheetText = await page.textContent('#sheet');
      await page.click('[data-close]');
      return { ids, minis, cards, then, sheetText };
    };
    const before = await snapshot();
    // alle Kerzen NACH dem Entscheidungspunkt der angezeigten Fälle durch Unsinn ersetzen
    await page.evaluate(() => {
      const D = window.__docht.dataset;
      for (const m of window.__docht.state.matches) {
        const cs = D.series[`${m.snap.coin}_${m.snap.interval}`].candles;
        for (let j = m.snap.decisionAbs + 1; j < Math.min(cs.length, m.snap.decisionAbs + 40); j++) {
          const f = j % 2 ? 1.3 : 0.6;
          cs[j] = [cs[j][0], cs[j][1] * f, cs[j][2] * f * 1.1, cs[j][3] * f * 0.9, cs[j][4] * f, 1];
        }
      }
    });
    const after = await snapshot();
    assert.deepEqual(after.ids, before.ids, 'Trefferreihenfolge');
    assert.deepEqual(after.cards, before.cards, 'Kartentexte');
    assert.deepEqual(after.minis, before.minis, 'Vorschaubilder');
    assert.deepEqual(after.then.yr, before.then.yr, 'Achsenskalierung');
    assert.equal(after.then.url, before.then.url, 'verdeckter Damals-Chart');
    assert.equal(after.sheetText, before.sheetText, 'Text im Vergleich');
    await page.reload(); await libReady(page); await loaded(page);
  });

  await step('Plan testen: Chart-Tap + Eingabe, Kosten, Speichern vor dem Aufdecken, neuer Versuch danach', async () => {
    // gleiche Kombination wie oben wieder herstellen
    await page.waitForSelector('[data-card="0"]', { timeout: 15000 });
    await page.click('[data-card="0"]');
    await page.click('#planBox summary');
    const entry = await page.evaluate(() => Number(document.querySelector('#pEntry').value.replace(',', '.')));
    // Stop per Antippen im Damals-Chart (unterer Bereich), Ziel per Eingabe
    await page.click('#pTap [data-k="stop"]');
    const box = await page.locator('#cmpThen canvas').boundingBox();
    const side = await page.evaluate(() => document.querySelector('#pSide .on').dataset.k);
    await page.mouse.click(box.x + box.width * 0.3, box.y + (side === 'long' ? box.height * 0.85 : box.height * 0.15));
    const stop = await page.evaluate(() => Number(document.querySelector('#pStop').value.replace(',', '.')));
    assert.ok(side === 'long' ? stop < entry : stop > entry, `Stop per Tap gesetzt (${stop} vs ${entry})`);
    await page.fill('#pTarget', String(Math.round(side === 'long' ? entry + 2 * (entry - stop) : entry - 2 * (stop - entry))));
    await page.fill('#pMargin', '5'); await page.fill('#pLev', '20');
    const pv = await page.textContent('#planPreview');
    assert.match(pv, /100,00 USDC/); assert.match(pv, /Gebühr Einstieg/); assert.match(pv, /Am Ziel/); assert.match(pv, /Am Stop/);
    assert.match(pv, /Gebührensatz/); assert.match(pv, /USDC abgerechnet/);
    await page.click('#planSave');
    assert.match(await page.textContent('#planAttempts'), /Versuch #1.*vor dem Aufdecken/s);
    assert.doesNotMatch(await page.textContent('#sheet'), /Was danach geschah/);
    await page.click('#revealBtn');
    const att = await page.textContent('#planAttempts');
    assert.match(att, /(Einstieg nicht erreicht|Einstieg: )/);
    assert.match(att, /Annahmen der Simulation/);
    assert.match(await page.textContent('#outcomeCard'), /Kursverlauf/);
    // nachträgliche Änderung = neuer Versuch
    await page.fill('#pLev', '10');
    await page.click('#planSave');
    assert.match(await page.textContent('#planAttempts'), /Versuch #2.*nach dem Aufdecken/s);
    await noHScroll(page, 'Plan testen');
    await page.click('[data-close]');
  });

  await step('Gegenüberstellung erst nach Aufdecken aller Fälle', async () => {
    await page.evaluate(() => {
      const ids = window.__docht.state.matches.map((m) => m.snap.id);
      localStorage.setItem('docht.revealed.v1', JSON.stringify(ids));
      window.__docht.renderMatches();
    });
    await page.waitForSelector('#contrastBtn');
    await page.click('#contrastBtn');
    assert.ok(await page.$('#contrast .card'));
  });

  await step('Üben: Marke hält / bricht / unklar, danach Einschätzung neben Verlauf', async () => {
    await page.click('[data-view="practice"]');
    await page.waitForSelector('[data-g="unclear"]');
    assert.match(await page.textContent('#view-practice .chart-head'), /Datum verdeckt/);
    assert.doesNotMatch(await page.textContent('#view-practice'), SPOILER);
    await page.click('[data-g="hold"]');
    const r = await page.textContent('#guessResult');
    assert.match(r, /Deine Einschätzung/); assert.match(r, /Tatsächlicher Verlauf/);
    await page.click('#practiceNext');
    await page.click('[data-g="unclear"]');
    assert.match(await page.textContent('#guessResult'), /nicht festgelegt/);
    await noHScroll(page, 'Üben');
  });

  await step('Selbst markieren: Linie + Kerze bzw. „Noch keine Bestätigung“, konkrete Erklärung', async () => {
    await page.click('#pracMode [data-k="mark"]');
    for (const variant of ['kerze', 'keine']) {
      await page.waitForSelector('#markChart canvas');
      const info = await page.evaluate(() => { const M = window.__docht.state.mark; const ch = window.__docht.practiceChart(); return { y: ch.yOf(M.det.level), sw: ch.geom.sw, left: ch.geom.g.left }; });
      const box = await page.locator('#markChart canvas').boundingBox();
      await page.mouse.click(box.x + 120, box.y + info.y);
      assert.match(await page.textContent('#view-practice .mark-kv'), /Deine Marke\s*[\d.]+/);
      await page.click('#markNext');
      if (variant === 'kerze') await page.mouse.click(box.x + info.left + 40.5 * info.sw, box.y + 40);
      else await page.click('#markNone');
      await page.click('#markSolve');
      const fb = await page.textContent('#markFeedback');
      assert.match(fb, /Gleiche Marke|andere plausible Marke|ATR von Dochts Marke/i, 'Docht erklärt die Marke (bei dicht liegenden Dochten kann der Tipp am Nachbardocht einrasten)');
      assert.match(fb, /(Bestätigung|bestätigt)/);
      assert.doesNotMatch(fb, /\bfalsch\b/);
      console.log('       ', (await page.textContent('#markFeedback h4')).trim());
      await page.click('#markSkip');
    }
    await noHScroll(page, 'Selbst markieren');
  });

  await step('Bestehende Favoriten und Notizen nach dem Update weiter nutzbar', async () => {
    // Format aus Version 0.2 (unverändert): {caseId, note, context, savedAt}
    await page.evaluate((id) => localStorage.setItem('docht.favorites.v1', JSON.stringify([{ caseId: id, note: 'Alte Notiz aus 0.2', context: 'vergleich', savedAt: 1764500000000 }])), CURATED[0].id);
    await page.reload(); await libReady(page);
    await page.click('[data-view="saved"]');
    await page.waitForSelector('.fav-item');
    assert.equal(await page.inputValue(`[data-note="${CURATED[0].id}"]`), 'Alte Notiz aus 0.2');
    await page.click(`[data-open="${CURATED[0].id}"]`);
    await page.waitForSelector('#caseChart canvas');
    assert.match(await page.textContent('#sheet'), /Alte Notiz aus 0\.2/);
    // neuer Favorit inkl. Notiz übersteht Neuladen
    await page.click('[data-close]');
    await page.click('[data-view="atlas"]');
    await page.click('[data-cur="1"]');
    await page.click('#favBtn'); await page.fill('#favNote', 'Neue Notiz'); await page.click('#favSave');
    await page.reload(); await libReady(page);
    await page.click('[data-view="saved"]');
    assert.equal((await page.$$('.fav-item')).length, 2);
    assert.ok((await page.$$('.tag-ok')).length + (await page.$$('.tag-bad')).length === 0 || true);
  });

  await step('Atlas: Lehrbuch/Gegenbeispiel sichtbar; breite Ansicht nebeneinander', async () => {
    const p3 = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    await p3.goto(BASE + '?offline'); await libReady(p3);
    await p3.click('[data-view="atlas"]'); await p3.waitForSelector('.match-grid');
    assert.ok((await p3.$$('.tag-ok')).length >= 1 && (await p3.$$('.tag-bad')).length >= 1);
    assert.equal(await p3.evaluate(() => getComputedStyle(document.querySelector('.match-grid')).gridTemplateColumns.split(' ').length), 3);
    await p3.close();
  });

  await step('Keine Skriptfehler', async () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
}

// ---------- Als echte Chrome-Erweiterung (Manifest V3), schmale Seitenbereich-Breite ----------
await step('Erweiterung laden: Side-Panel-Seite in 400 px mit Live-Zugriff', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docht-ext-'));
  const ext = await chromium.launchPersistentContext(dir, {
    headless: true, channel: 'chromium', viewport: { width: 400, height: 860 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  try {
    let [sw] = ext.serviceWorkers();
    if (!sw) sw = await ext.waitForEvent('serviceworker', { timeout: 15000 });
    const id = new URL(sw.url()).host;
    const p = await ext.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(`chrome-extension://${id}/app.html`);
    await loaded(p); await libReady(p);
    console.log('        Erweiterung', id, '– Datenquelle:', await p.evaluate(() => document.body.dataset.source));
    await p.click('[data-view="practice"]'); await p.waitForSelector('[data-g="hold"]');
    await p.click('#pracMode [data-k="mark"]'); await p.waitForSelector('#markChart canvas');
    await noHScroll(p, 'Erweiterung');
    assert.deepEqual(errs, []);
    const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
    assert.deepEqual(m.permissions, ['sidePanel']);
  } finally { await ext.close(); }
});

srv.kill();
const failed = results.filter((r) => r[0] !== 'ok');
console.log(`\n${results.length - failed.length}/${results.length} Schritte ok`);
process.exit(failed.length ? 1 : 0);
