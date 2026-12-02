// Abnahmetest Chat, Regel-Check und historische Bilanz in schmaler Ansicht (400 px).
// Spracherkennung wird simuliert (kein echtes Mikrofon im Testbrowser). Start: node tests/e2e-chat.mjs
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8098, BASE = `http://localhost:${PORT}/app.html`;
const srv = spawn('python3', ['-m', 'http.server', String(PORT)], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('  ok  ', name); }
  catch (e) { results.push(['FAIL', name]); console.log('  FAIL', name, '\n       ', e.message.split('\n').slice(0, 3).join(' | ')); }
}
const ready = (p) => p.waitForFunction(() => document.body.dataset.libReady === '1' && document.body.dataset.source && !document.body.dataset.loading, null, { timeout: 30000 });
const lastAnswer = (p) => p.evaluate(() => document.querySelector('.msg.docht:last-of-type')?.innerText || '');
async function say(p, text) {
  const n = await p.evaluate(() => document.querySelectorAll('.msg.docht').length);
  await p.fill('#chatText', text);
  await p.press('#chatText', 'Enter');
  await p.waitForFunction((n) => document.querySelectorAll('.msg.docht').length > n + (0), n, { timeout: 15000 });
  await p.waitForTimeout(700); // ggf. Echo + Antwort
  return p.evaluate(() => [...document.querySelectorAll('.msg.docht')].slice(-2).map((x) => x.innerText).join('\n'));
}
// Simulierte Spracherkennung: Modus und Text über window.__sr steuerbar
const MOCK_SR = () => {
  window.__sr = { mode: 'ok', text: '' };
  // Wie Chrome: stop() liefert ausstehende Ergebnisse zuerst, danach onend
  class MockSR {
    deliver() {
      if (this.done) return; this.done = true;
      const alt = [{ transcript: window.__sr.text }]; alt.isFinal = true;
      this.onresult?.({ resultIndex: 0, results: [alt] });
    }
    start() {
      setTimeout(() => {
        if (window.__sr.mode === 'deny') { this.denied = true; this.onerror?.({ error: 'not-allowed' }); this.onend?.(); return; }
        this.deliver();
      }, 120);
    }
    stop() { setTimeout(() => { if (!this.denied) this.deliver(); this.onend?.(); }, 40); }
    abort() { this.onend?.(); }
  }
  window.SpeechRecognition = MockSR; window.webkitSpeechRecognition = MockSR;
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 400, height: 860 } });
await ctx.addInitScript(MOCK_SR);
// Diese Abläufe prüfen die Chat-Logik in Dollar; Euro-Anzeige hat einen eigenen Schritt unten
await ctx.addInitScript(() => { if (!localStorage.getItem('docht.fx')) localStorage.setItem('docht.fx', JSON.stringify({ ccy: 'USD' })); });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(e.message));

try {
  await page.goto(BASE); await ready(page);
  // Chart mit erkanntem Muster wählen (für Bilanz-Vergleich)
  for (const iv of ['4h', '1h', '15m']) {
    await page.click(`[data-iv="${iv}"]`);
    await page.waitForFunction((iv) => document.querySelector('#liveHead').textContent.includes('· ' + iv) && !document.body.dataset.loading, iv);
    if (await page.$('#histLine')) break;
  }
  const histCard = (await page.$('#histLine')) ? (await page.textContent('#histLine')).trim() : null;
  console.log('        Musterkarte:', histCard);

  await step('Sprechblase öffnet kompakten Chat, Chart bleibt sichtbar', async () => {
    await page.click('#chatFab');
    await page.waitForSelector('#chat:not([hidden])');
    const chart = await page.locator('#liveChart canvas').boundingBox();
    const chat = await page.locator('#chat').boundingBox();
    assert.ok(chart.y + chart.height <= chat.y + 2, `Chart (${Math.round(chart.y + chart.height)}) wird vom Chat (${Math.round(chat.y)}) verdeckt`);
    assert.match(await page.textContent('#chatCtx'), /BTC · \d+[mh] · keine Position/);
  });

  let a;
  await step('1+2: „Prüf mal meinen BTC-Long, 5 Euro Margin, 20er-Hebel.“ → 100 €, gezielte Rückfrage', async () => {
    a = await say(page, 'Prüf mal meinen BTC-Long, 5 Euro Margin, 20er-Hebel.');
    assert.match(a, /Positionswert: 100,00 €/);
    assert.match(a, /fehlen dein Einstieg und dein Stop/);
    assert.match(a, /Schon prüfbar/);
    assert.match(a, /Bist du schon drin oder planst du/);
  });

  await step('3+4: „Bin schon drin, Einstieg 60.000 Dollar, Stop 59.400.“ → 1 %, 1 € + Gebühren ≈ 1,19 €, Rest offen', async () => {
    a = await say(page, 'Bin schon drin, Einstieg 60.000 Dollar, Stop 59.400.');
    assert.match(a, /Übernommen: Position offen · Einstieg 60\.000 \$ · Stop 59\.400 \$/);
    assert.match(a, /Stop-Abstand 1,00 %/);
    assert.match(a, /1,00 € Kursrisiko \+ 0,19 € Gebühren \(0,19 % für Ein- und Ausstieg\) = 1,19 €/);
    await page.click('.msg.docht:last-of-type .ans-block summary');
    const rl = await page.textContent('.msg.docht:last-of-type .rule-res');
    assert.match(rl, /Liquidation hinter dem Stop\s*offen – Liquidationspreis fehlt/);
    assert.match(rl, /Einstiegszeit fehlt/);
    assert.match(await page.textContent('#chatCtx'), /offene Position \(Long\)/);
    console.log('        Urteil:', a.split('\n').find((l) => /Risikolimit|erfüllt|fehlt|Abwarten/.test(l)));
  });

  await step('5: „Und mit halber Größe?“ → Variante, Original bleibt', async () => {
    a = await say(page, 'Und mit halber Größe?');
    assert.match(a, /Variante „halbe Größe“: Verlust am Stop 0,59 €/);
    assert.match(a, /bleibt unverändert/);
    const pos = await page.evaluate(() => window.__docht.chat().pos);
    assert.equal(pos.margin, 5); assert.equal(pos.lev, 20); assert.equal(pos.entry, 60000);
  });

  await step('6: „Wie lief dieses Muster bisher?“ → gleiche Zahlen wie die Musterkarte', async () => {
    a = await say(page, 'Wie lief dieses Muster bisher?');
    if (!histCard) { assert.match(a, /kein Muster erkannt/); return; }
    const chatLine = (await page.textContent('.msg.docht:last-of-type .hist-line')).trim();
    assert.equal(chatLine, histCard);
    assert.match(a, /entschiedenen Fällen erreichte der Standardplan/);
    await page.click('.msg.docht:last-of-type details.hist summary');
    assert.match(await page.textContent('.msg.docht:last-of-type details.hist'), /weicht vom getesteten Standardplan ab/);
  });

  await step('Regeln festlegen: Limit 1,50 € → derselbe Trade erfüllt das Risikolimit', async () => {
    await page.click('#chatRulesBtn');
    await page.fill('#ruleP_maxRisk', '1.5');
    await page.click('#saveRules');
    a = await say(page, 'Prüf nochmal');
    assert.doesNotMatch(a, /überschreitet dein Risikolimit/);
    const st = await page.evaluate(() => JSON.parse(localStorage.getItem('docht.rules.v1')));
    assert.equal(st.confirmed, true); assert.equal(st.params.maxRisk, 1.5);
  });

  await step('Variante übernehmen nur auf ausdrücklichen Klick', async () => {
    await say(page, 'Was wäre mit 10x Hebel?');
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).lev, 20);
    await page.click('.msg.docht:last-of-type [data-act="apply-variant"]');
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).lev, 10);
    await page.click('.msg.docht:last-of-type [data-act="undo"]');
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).lev, 20);
  });

  await step('Einklappen und Wiederöffnen behält das Gespräch', async () => {
    const n = await page.evaluate(() => document.querySelectorAll('.msg').length);
    await page.click('#chatMin');
    assert.ok(await page.isHidden('#chat')); assert.ok(await page.isVisible('#chatFab'));
    await page.click('#chatFab');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.msg').length), n);
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).entry, 60000);
  });

  await step('Diktat: Transkript editierbar, nichts wird automatisch gesendet, Korrektur zählt', async () => {
    const n = await page.evaluate(() => document.querySelectorAll('.msg').length);
    await page.evaluate(() => { window.__sr.mode = 'ok'; window.__sr.text = 'Mein Stop liegt bei 5.940'; });
    await page.click('#chatMic');
    await page.waitForSelector('.rec-row');            // sichtbarer Aufnahmezustand
    assert.match(await page.textContent('#chatDictate'), /Google-Server/);
    await page.waitForFunction(() => /5\.940/.test(document.querySelector('#recLive')?.textContent || ''));
    await page.click('#recStop');
    await page.waitForSelector('#recEdit');
    assert.equal(await page.inputValue('#recEdit'), 'Mein Stop liegt bei 5.940');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.msg').length), n, 'nicht automatisch gesendet');
    await page.fill('#recEdit', 'Mein Stop liegt bei 59.400');
    await page.click('#recSend');
    await page.waitForTimeout(800);
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).stop, 59400);
  });

  await step('Diktat-Erkennungsfehler ohne Korrektur: keine stille Planänderung', async () => {
    await page.evaluate(() => { window.__sr.text = 'Stop 5.940'; });
    await page.click('#chatMic'); await page.waitForSelector('#recStop'); await page.click('#recStop');
    await page.waitForSelector('#recEdit'); await page.click('#recSend'); await page.waitForTimeout(800);
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).stop, 59400, 'Stop unverändert');
    const t = await lastAnswer(page);
    assert.match(t, /nicht übernommen/); assert.match(t, /Meintest du 59\.400 \$/);
  });

  await step('Mikrofon verweigert: verständlicher Hinweis, Textchat bleibt nutzbar', async () => {
    await page.evaluate(() => { window.__sr.mode = 'deny'; });
    await page.click('#chatMic');
    await page.waitForFunction(() => /gesperrt/.test(document.querySelector('#chatDictate')?.textContent || ''));
    assert.match(await page.textContent('#chatDictate'), /Tippen geht jederzeit/);
    a = await say(page, 'Wie alt ist dieser Sweep?');
    assert.ok(a.length > 20);
  });

  await step('Coin-Wechsel: „ETH“ bei BTC-Chart wird nachgefragt und sauber getrennt', async () => {
    const n = await page.evaluate(() => document.querySelectorAll('.msg.docht').length);
    await page.fill('#chatText', 'Prüf meinen ETH-Short mit 10 Euro Margin und 5er-Hebel'); await page.press('#chatText', 'Enter');
    await page.waitForFunction((n) => document.querySelectorAll('.msg.docht').length > n, n);
    assert.match(await lastAnswer(page), /Im Chart ist gerade BTC offen\. Meinst du ETH\?/);
    await page.click('.msg.docht:last-of-type [data-act="coin-switch"]');
    await page.waitForFunction(() => document.querySelector('#liveHead').textContent.includes('Ethereum') && !document.body.dataset.loading);
    await page.waitForTimeout(1200);
    const pos = await page.evaluate(() => window.__docht.chat().pos);
    assert.equal(pos.coin, 'ETH'); assert.equal(pos.dir, 'short'); assert.equal(pos.entry, undefined, 'BTC-Einstieg nicht übernommen');
    assert.match(await page.textContent('#chatCtx'), /^ETH/);
    // BTC-Position über Rückgängig wiederherstellbar
    await page.click('.msg.docht:nth-last-of-type(2) [data-act="undo"]').catch(async () => page.click('[data-act="undo"] >> nth=-1'));
    assert.equal((await page.evaluate(() => window.__docht.chat().pos)).entry, 60000);
  });

  await step('Keine horizontale Scrollleiste bei 400 px, keine Skriptfehler', async () => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 400);
    assert.deepEqual(errors, []);
  });

  await step('Browser ohne Spracherkennung: Mikrofon aus, Text funktioniert', async () => {
    const c2 = await browser.newContext({ viewport: { width: 400, height: 860 } });
    await c2.addInitScript(() => { delete window.SpeechRecognition; delete window.webkitSpeechRecognition; });
    const p2 = await c2.newPage();
    await p2.goto(BASE + '?offline'); await ready(p2);
    await p2.click('#chatFab');
    assert.ok(await p2.isDisabled('#chatMic'));
    assert.match(await p2.getAttribute('#chatMic', 'title'), /nicht unterstützt/);
    const t = await say(p2, 'Hilfe');
    assert.match(t, /Das kann ich für dich tun/);
    await c2.close();
  });
  await step('Euro wie in Phantom: Preise ohne Einheit gelten als €, intern in USD umgerechnet', async () => {
    const c3 = await browser.newContext({ viewport: { width: 400, height: 860 }, timezoneId: 'Europe/Berlin' });
    const p3 = await c3.newPage();
    await p3.goto(BASE); await ready(p3);
    assert.match(await p3.textContent('#liveSource'), /Preise in € \(1 € = 1,\d{4} \$/);
    const rate = await p3.evaluate(async () => (await import('./src/fx.js')).FX.rate);
    await p3.click('#chatFab');
    const t = await say(p3, 'Plane BTC-Long, Einstieg 55.000, Stop 54.450, 5 Euro Margin, 20er-Hebel.');
    assert.match(t, /Einstieg 55\.000 € · Stop 54\.450 €/);
    assert.match(t, /Stop-Abstand 1,00 %/);
    const pos = await p3.evaluate(() => window.__docht.chat().pos);
    assert.ok(Math.abs(pos.entry - 55000 * rate) < 1, `intern USD: ${pos.entry} vs ${55000 * rate}`);
    const t2 = await say(p3, 'Stop 59.000 Dollar');
    assert.match(t2, /Stop 54\.\d{3} €/, 'Dollar-Angabe wird in € angezeigt');
    await c3.close();
  });
} finally {
  await browser.close();
}

await step('Als Erweiterung (Side-Panel-Seite, 400 px): Chat antwortet', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docht-chat-'));
  const ext = await chromium.launchPersistentContext(dir, { headless: true, channel: 'chromium', viewport: { width: 400, height: 860 }, args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`] });
  try {
    let [sw] = ext.serviceWorkers(); if (!sw) sw = await ext.waitForEvent('serviceworker', { timeout: 15000 });
    const p = await ext.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(`chrome-extension://${new URL(sw.url()).host}/app.html`); await ready(p);
    await p.click('#chatFab');
    const t = await say(p, 'Prüf mal meinen BTC-Long, 5 Euro Margin, 20er-Hebel.');
    assert.match(t, /Positionswert: 100,00 €/);
    assert.ok(await p.isVisible('#chatMic'));
    assert.deepEqual(errs, []);
  } finally { await ext.close(); }
});

srv.kill();
const failed = results.filter((r) => r[0] !== 'ok');
console.log(`\n${results.length - failed.length}/${results.length} Schritte ok`);
process.exit(failed.length ? 1 : 0);
