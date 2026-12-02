// node --test tests/unit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DATASET } from '../data/dataset.js';
import { FUNDING } from '../data/funding.js';
import { fundingAt } from '../src/funding.js';
import { detect, mirror, describeMissing } from '../src/patterns.js';
import { buildSeriesSnaps } from '../src/library.js';
import { findMatches } from '../src/match.js';
import { computeOutcome, HORIZON } from '../src/outcome.js';

const BTC1h = DATASET.series.BTC_1h.candles;
const ETH1h = DATASET.series.ETH_1h.candles;

// Deterministischer Zufall für „vergiftete“ Zukunft
function rng(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function poisonAfter(candles, cut, seed = 7) {
  const r = rng(seed);
  return candles.map((c, i) => {
    if (i <= cut) return c;
    const base = c[4] * (0.7 + 0.6 * r());
    const o = base * (1 + (r() - 0.5) * 0.05), cl = base * (1 + (r() - 0.5) * 0.05);
    return [c[0], o, Math.max(o, cl) * (1 + r() * 0.04), Math.min(o, cl) * (1 - r() * 0.04), cl, c[5] * 5 * r()];
  });
}

test('Datensatz: echte Hyperliquid-Kerzen mit Herkunft, aufsteigend, ohne Lücken', () => {
  assert.equal(DATASET.meta.exchange, 'Hyperliquid');
  assert.ok(DATASET.meta.fetchedAt > 0);
  const ms = { '15m': 9e5, '1h': 36e5, '4h': 144e5 };
  for (const s of Object.values(DATASET.series)) {
    // SP500-Perp gibt es erst seit 18.03.2026 -> kürzere 4h-Historie
    assert.ok(s.candles.length > (s.coin === 'SP500' && s.interval === '4h' ? 1000 : 4000), s.coin + s.interval);
    for (let i = 1; i < s.candles.length; i++) {
      assert.equal(s.candles[i][0] - s.candles[i - 1][0], ms[s.interval]);
      const [, o, h, l, c] = s.candles[i];
      assert.ok(h >= Math.max(o, c) && l <= Math.min(o, c));
    }
    // nur abgeschlossene Kerzen
    assert.ok(s.candles.at(-1)[0] + ms[s.interval] <= (s.fetchedAt ?? DATASET.meta.fetchedAt));
  }
});

test('Erkennung: spätere Kerzen verändern frühere Fälle nicht (Bibliothek)', () => {
  const cut = 3000;
  const clean = buildSeriesSnaps('BTC', '1h', BTC1h).filter((s) => s.decisionAbs <= cut);
  const poisoned = buildSeriesSnaps('BTC', '1h', poisonAfter(BTC1h, cut)).filter((s) => s.decisionAbs <= cut);
  const truncated = buildSeriesSnaps('BTC', '1h', BTC1h.slice(0, cut + 1));
  assert.ok(clean.length > 200, 'genug Fälle');
  assert.deepEqual(poisoned, clean);
  assert.deepEqual(truncated, clean);
});

test('Matching: Auswahl und Rangfolge hängen nicht vom späteren Verlauf ab', () => {
  const cut = 3500;
  const libClean = buildSeriesSnaps('ETH', '1h', ETH1h);
  const libPoison = buildSeriesSnaps('ETH', '1h', poisonAfter(ETH1h, cut, 99));
  // Nur Fälle, deren Entscheidung vor dem Schnitt liegt – ihre Zukunft ist in libPoison zerstört
  const pool = (lib) => lib.filter((s) => s.decisionAbs + HORIZON <= cut + 10 && s.decisionAbs <= cut);
  const outcomesDiffer = pool(libClean).some((s) => s.decisionAbs + HORIZON > cut &&
    computeOutcome(ETH1h, s).finalPct !== computeOutcome(poisonAfter(ETH1h, cut, 99), s).finalPct);
  assert.ok(outcomesDiffer, 'Test ist aussagekräftig: Ausgänge unterscheiden sich');

  const currents = buildSeriesSnaps('BTC', '1h', BTC1h).filter((s) => s.decisionAbs > 4000).slice(0, 25);
  assert.ok(currents.length >= 10);
  for (const cur of currents) {
    const a = findMatches({ ...cur, interval: '1h' }, pool(libClean));
    const b = findMatches({ ...cur, interval: '1h' }, pool(libPoison));
    assert.deepEqual(a.picks.map((p) => [p.snap.id, p.d]), b.picks.map((p) => [p.snap.id, p.d]));
  }
});

test('Matching: match.js importiert keine Ausgangsdaten', () => {
  const src = readFileSync(new URL('../src/match.js', import.meta.url), 'utf8');
  assert.ok(!/outcome/.test(src.split('\n').filter((l) => l.startsWith('import')).join('\n')));
});

test('Matching: keine überlappenden Kopien derselben Marktbewegung', () => {
  const lib = buildSeriesSnaps('BTC', '1h', BTC1h).concat(buildSeriesSnaps('ETH', '1h', ETH1h));
  const curs = lib.filter((s) => s.state === 'confirmed').slice(-15);
  let checked = 0;
  for (const cur of curs) {
    const res = findMatches(cur, lib.filter((s) => s !== cur), { max: 3 });
    const w = res.picks.map((p) => [p.snap.time - 40 * 36e5, p.snap.time + HORIZON * 36e5]);
    for (let i = 0; i < w.length; i++) for (let j = i + 1; j < w.length; j++) {
      assert.ok(!(w[i][0] < w[j][1] && w[j][0] < w[i][1]), 'Fenster überlappen');
      checked++;
    }
  }
  assert.ok(checked > 0);
});

test('Long und Short folgen exakt derselben gespiegelten Regel', () => {
  let n = 0;
  for (let i = 400; i < 4900; i += 37) {
    const w = BTC1h.slice(i - 199, i + 1);
    const a = detect(w), b = detect(mirror(w));
    const key = (d, flip) => `${d.family}|${flip ? (d.dir === 'long' ? 'short' : 'long') : d.dir}|${d.state}|${d.eventIdx}`;
    assert.deepEqual(a.map((d) => key(d, false)).sort(), b.map((d) => key(d, true)).sort());
    n += a.length;
  }
  assert.ok(n > 10);
});

// ---------- Synthetische Lehrfälle ----------
// Baut Kerzen aus einer Schlusskurs-Folge mit fester Spanne.
function bars(closes, { span = 1 } = {}) {
  let prev = closes[0];
  return closes.map((c, i) => {
    const o = prev; prev = c;
    return [i * 36e5, o, Math.max(o, c) + span * 0.3, Math.min(o, c) - span * 0.3, c, 100];
  });
}
function scenario() {
  const closes = [];
  for (let i = 0; i < 60; i++) closes.push(120 - i * 0.3);           // Abwärts bis ~102
  for (let i = 0; i < 6; i++) closes.push(102 - i * 0.3);            // Tief bei ~100,5
  for (let i = 0; i < 25; i++) closes.push(100.8 + i * 0.25);        // Erholung bis ~107
  for (let i = 0; i < 12; i++) closes.push(107 - i * 0.45);          // zurück Richtung Tief (~102)
  return closes;
}

test('Regel: „nahe am Tief“ allein ist kein Sweep', () => {
  const c = bars(scenario());
  const lvl = Math.min(...c.slice(55, 70).map((x) => x[3]));
  // Kurs nähert sich bis ~1,5 ATR, ohne die Marke zu berühren
  c.push([c.length * 36e5, c.at(-1)[4], c.at(-1)[4] + 0.2, lvl + 1.6, lvl + 1.8, 100]);
  const d = detect(c);
  assert.ok(!d.some((x) => x.family === 'sweep' && x.dir === 'long'));
  assert.ok(describeMissing(c).some((m) => /Sweep/.test(m.text)));
});

test('Regel: Docht unter bekanntes Tief + Schluss darüber = Sweep, Folgekerze bestätigt', () => {
  const c = bars(scenario());
  const lvl = Math.min(...c.slice(55, 70).map((x) => x[3]));
  const t = c.length * 36e5, p = c.at(-1)[4];
  c.push([t, p, p + 0.1, lvl - 0.8, lvl + 0.4, 300]);                  // Sweep + Reclaim in einer Kerze
  let d = detect(c).find((x) => x.family === 'sweep' && x.dir === 'long');
  assert.ok(d, 'Sweep erkannt');
  assert.equal(d.state, 'forming');
  assert.ok(Math.abs(d.level - lvl) < 1e-9, 'Referenz = früheres Tief');
  assert.ok(d.levelKnownAt < d.eventIdx, 'Marke war vorher bekannt');
  c.push([t + 36e5, lvl + 0.4, p + 0.8, lvl + 0.3, p + 0.6, 200]); // Schluss über Hoch der Sweep-Kerze
  d = detect(c).find((x) => x.family === 'sweep' && x.dir === 'long');
  assert.equal(d.state, 'confirmed');
});

test('Regel: Bruch ohne Schluss zurück ist nur „Reclaim offen“, zu tiefer Bruch kein Sweep', () => {
  const base = bars(scenario());
  const lvl = Math.min(...base.slice(55, 70).map((x) => x[3]));
  const t = base.length * 36e5, p = base.at(-1)[4];
  const a = base.concat([[t, p, p + 0.1, lvl - 0.8, lvl - 0.5, 300]]);
  assert.equal(detect(a).find((x) => x.family === 'sweep' && x.dir === 'long')?.state, 'early');
  const b = base.concat([[t, p, p + 0.1, lvl - 6, lvl + 0.2, 300]]);
  assert.ok(!detect(b).some((x) => x.family === 'sweep' && x.dir === 'long'));
});

test('Funding: nur Werte bis zum Entscheidungszeitpunkt, spätere Werte ändern nichts', () => {
  const cut = 3000;
  const cutTime = BTC1h[cut][0] + 3_600_000; // Schluss der Entscheidungskerze
  const f = FUNDING.BTC;
  const k = Math.floor((cutTime - f.t0) / f.step);
  const poisoned = { ...f, rates: f.rates.map((r, i) => (i > k ? 0.01 : r)) }; // absurd hoch danach
  const a = buildSeriesSnaps('BTC', '1h', BTC1h, { funding: f }).filter((s) => s.decisionAbs <= cut);
  const b = buildSeriesSnaps('BTC', '1h', BTC1h, { funding: poisoned }).filter((s) => s.decisionAbs <= cut);
  assert.ok(a.every((s) => typeof s.features.funding === 'number'), 'Funding für jeden Fall vorhanden');
  assert.deepEqual(b, a);
  // direkter Check: Durchschnitt der 8 Stunden bis einschließlich cutTime
  const exp = f.rates.slice(k - 7, k + 1).reduce((x, y) => x + y, 0) / 8 * 24 * 365 * 100;
  assert.ok(Math.abs(fundingAt(f, cutTime) - exp) < 1e-9);
  assert.equal(fundingAt(f, f.t0 + (f.rates.length + 10) * f.step), null, 'kein Wert nach Ende der Historie');
});

// ---------- Plan-Simulation ----------
import { simulatePlan, planResult, planPreview, TAKER, MAKER } from '../src/outcome.js';
const H1 = 3_600_000;
// Entscheidungskerze (Index 0) schließt bei 100; danach frei definierbare Kerzen [o,h,l,c]
const path = (...bars) => [[0, 100, 100.5, 99.5, 100, 1], ...bars.map((b, k) => [(k + 1) * H1, ...b, 1])];
const basePlan = { side: 'long', entry: 100, stop: 98, target: 104, margin: 5, lev: 20, maxLev: 40 };

test('Plan: Stop und Ziel in derselben Kerze -> kein eindeutiger Gewinn', () => {
  const cs = path([100, 100.5, 99.5, 100], [100, 105, 97, 101]); // zweite Kerze berührt beides
  const r = simulatePlan(cs, 0, basePlan, { horizon: 5, ivMs: H1 });
  assert.equal(r.exit, 'ambiguous');
  assert.equal(r.net, null);
  assert.ok(r.netIfWin > 0 && r.netIfLoss < 0, 'beide möglichen Ergebnisse ausgewiesen');
  const rule = planResult(cs, 0, 'long', 98, 5); // Regel-Plan: gleiches Prinzip
  assert.equal(rule.hit, 'ambiguous');
  assert.equal(rule.netR, null);
});

test('Plan: erst Einstieg prüfen – Limit nicht erreicht = kein Trade', () => {
  const cs = path([100, 103, 99.6, 102], [102, 106, 101, 105]);
  const r = simulatePlan(cs, 0, { ...basePlan, entry: 99, stop: 97, target: 103 }, { horizon: 5, ivMs: H1 });
  assert.equal(r.filled, false);
  assert.equal(r.exit, 'none');
});

test('Plan: Limit-Einstieg und Ziel in derselben Kerze -> Reihenfolge unklar', () => {
  const cs = path([100, 104.5, 98.9, 104]); // berührt Einstieg 99 und Ziel 103 – Reihenfolge unbekannt
  const r = simulatePlan(cs, 0, { ...basePlan, entry: 99, stop: 97, target: 103 }, { horizon: 5, ivMs: H1 });
  assert.equal(r.filled, true);
  assert.equal(r.exit, 'ambiguous');
  assert.equal(r.net, null);
});

test('Plan: Limit-Einstieg und Stop in derselben Kerze -> Stop sicher (Kurs lief durch den Einstieg nach unten)', () => {
  const cs = path([100, 100.2, 96.5, 97]);
  const r = simulatePlan(cs, 0, { ...basePlan, entry: 99, stop: 97, target: 103 }, { horizon: 5, ivMs: H1 });
  assert.equal(r.exit, 'stop');
  assert.ok(r.net < 0);
});

test('Plan: Market-Einstieg, Ziel sauber erreicht, Gebühren korrekt', () => {
  const cs = path([100, 101, 99.5, 100.8], [100.8, 104.2, 100.5, 104]);
  const r = simulatePlan(cs, 0, basePlan, { horizon: 5, ivMs: H1 });
  assert.equal(r.exit, 'target');
  assert.equal(r.exitBar, 2);
  const notional = 100, qty = 1;
  const exp = qty * 4 - notional * TAKER - qty * 104 * TAKER;
  assert.ok(Math.abs(r.net - exp) < 1e-9, `${r.net} vs ${exp}`);
  const pv = planPreview(basePlan, 100);
  assert.ok(Math.abs(pv.winAtTarget - exp) < 1e-9);
  assert.equal(planPreview({ ...basePlan, entry: 99 }, 100).entryRate, MAKER);
});

test('Plan: Stop hinter der Liquidation -> Liquidation zuerst', () => {
  const p = { ...basePlan, lev: 40, stop: 96, target: 104 }; // 40x: Liquidation ~1,3 % unter Einstieg
  const cs = path([100, 100.2, 98.2, 98.5]);
  const r = simulatePlan(cs, 0, p, { horizon: 5, ivMs: H1 });
  assert.equal(r.exit, 'liquidation');
  assert.equal(r.gross, -5);
  assert.ok(r.notes.some((n) => /Liquidation/.test(n)));
});

test('Erkennung speichert Zeitpunkte: Bestätigung erst nach abgeschlossener Kerze', () => {
  // Synthetisches Szenario aus den Regeltests: Sweep + Reclaim, dann Bestätigungskerze
  const closes = [];
  for (let i = 0; i < 60; i++) closes.push(120 - i * 0.3);
  for (let i = 0; i < 6; i++) closes.push(102 - i * 0.3);
  for (let i = 0; i < 25; i++) closes.push(100.8 + i * 0.25);
  for (let i = 0; i < 12; i++) closes.push(107 - i * 0.45);
  let prev = closes[0];
  const c = closes.map((x, i) => { const o = prev; prev = x; return [i * H1, o, Math.max(o, x) + 0.3, Math.min(o, x) - 0.3, x, 100]; });
  const lvl = Math.min(...c.slice(55, 70).map((x) => x[3]));
  const p = c.at(-1)[4];
  c.push([c.length * H1, p, p + 0.1, lvl - 0.8, lvl + 0.4, 300]);
  const forming = detect(c).find((x) => x.family === 'sweep');
  assert.equal(forming.confirmIdx, -1);
  assert.deepEqual(forming.events.map((e) => e.kind), ['break', 'reclaim']);
  assert.equal(forming.events[0].idx, forming.events[1].idx, 'Bruch und Rückeroberung in derselben Kerze');
  assert.ok(Math.abs(forming.needPrice - (p + 0.1)) < 1e-9, 'nötig: Schluss über Hoch der Reclaim-Kerze');
  c.push([c.length * H1, lvl + 0.4, p + 0.8, lvl + 0.3, p + 0.6, 200]);
  const conf = detect(c).find((x) => x.family === 'sweep');
  assert.equal(conf.state, 'confirmed');
  assert.equal(conf.confirmIdx, c.length - 1);
});

// ---------- Chat: Satzverständnis, Regeln, Bilanz ----------
import { parseMessage, parseNumber, checkPrice } from '../src/nlu.js';
import { positionCalc, evaluateRules, defaultRules, trend4h } from '../src/rules.js';
import { patternHistory, historyText } from '../src/history.js';
import { buildLibrary } from '../src/library.js';

test('Chat versteht die Abnahme-Sätze', () => {
  let m = parseMessage('Prüf mal meinen BTC-Long, 5 Euro Margin, 20er-Hebel.');
  assert.ok(m.intents.has('check')); assert.equal(m.coin, 'BTC'); assert.equal(m.dir, 'long');
  assert.equal(m.values.margin.value, 5); assert.equal(m.values.margin.unit, 'euro'); assert.equal(m.values.lev.value, 20);
  m = parseMessage('Bin schon drin, Einstieg 60.000 Dollar, Stop 59.400.');
  assert.equal(m.status, 'open'); assert.equal(m.values.entry.value, 60000); assert.equal(m.values.stop.value, 59400);
  m = parseMessage('Und mit halber Größe?');
  assert.ok(m.intents.has('whatif')); assert.deepEqual(m.variant, { size: 0.5 });
  m = parseMessage('Wie lief dieses Muster bisher?');
  assert.ok(m.intents.has('stats'));
  m = parseMessage('Hey Docht, ich bin schon BTC long, 5 Euro Margin, 20er-Hebel. Prüf mal, ob meine Regeln noch passen.');
  assert.equal(m.status, 'open'); assert.ok(m.intents.has('check'));
  m = parseMessage('Wie alt ist dieser Sweep?'); assert.ok(m.intents.has('age')); assert.equal(Object.keys(m.values).length, 0);
  m = parseMessage('eingestiegen um 14:30 bei 60000 rein');
  assert.equal(m.values.entry.value, 60000, 'Uhrzeit wird nicht als Preis gelesen');
  m = parseMessage('was wäre mit 10x hebel'); assert.equal(m.variant.lev.value, 10); assert.equal(m.values.lev, undefined, 'Variante ändert keine Werte');
  m = parseMessage('ich will ETH short mit zwanzigfach hebel'); assert.equal(m.values.lev.value, 20); assert.equal(m.status, 'planned');
  assert.equal(parseNumber('58.400,5'), 58400.5); assert.equal(parseNumber('62k'), 62000); assert.equal(parseNumber('1,5'), 1.5);
});

test('Chat: unplausible Diktatzahlen werden nicht übernommen, sondern hinterfragt', () => {
  assert.equal(checkPrice(59400, 61000).ok, true);
  const c = checkPrice(5940, 61000);
  assert.equal(c.ok, false); assert.equal(c.suggestion, 59400);
});

test('Positionsrechnung: 5 € × 20, Einstieg 60.000, Stop 59.400 -> ≈ 1,19 € am Stop', () => {
  const c = positionCalc({ dir: 'long', entry: 60000, stop: 59400, margin: 5, lev: 20 }, 61000);
  assert.equal(c.notional, 100);
  assert.ok(Math.abs(c.stopDist - 0.01) < 1e-12);
  assert.ok(Math.abs(c.priceRisk - 1) < 1e-9);
  assert.ok(Math.abs(c.lossAtStop - 1.19) < 0.005, String(c.lossAtStop));
  assert.ok(Math.abs(c.fromCurrentToStop - 100 * 1600 / 60000) < 1e-9, 'zusätzlicher Verlust ab aktuellem Kurs');
  const half = positionCalc({ dir: 'long', entry: 60000, stop: 59400, margin: 2.5, lev: 20 });
  assert.ok(Math.abs(half.lossAtStop - 0.595) < 0.005);
});

test('Regeln: Limit inkl. Gebühren, Liquidation/Einstiegszeit offen, keine rückwirkende Bestätigung', () => {
  const rules = defaultRules();
  const pos = { dir: 'long', status: 'open', entry: 60000, stop: 59400, margin: 5, lev: 20, ccy: '€' };
  const calc = positionCalc(pos, 61000);
  const base = { rules, pos, calc, now: Date.parse('2026-12-01T12:00:00Z'), trendNow: { dir: 'abwärts' }, trendAtEntry: null, tradesToday: 0, posLogged: false, maxLev: 40 };
  let r = Object.fromEntries(evaluateRules({ ...base, pattern: { dir: 'long', confirmTime: Date.parse('2026-12-01T04:00:00Z'), title: 'Sweep' } }).map((x) => [x.id, x]));
  assert.equal(r.maxRisk.status, 'fail'); assert.ok(Math.abs(r.maxRisk.over - 0.189) < 0.002);
  assert.equal(r.liq.status, 'open'); assert.equal(r.pattern.status, 'open'); assert.equal(r.trend.status, 'open'); assert.equal(r.events.status, 'open');
  assert.equal(r.daily.status, 'open');
  // Einstieg VOR der Bestätigung -> zählt nicht rückwirkend
  const early = { ...pos, entryTime: Date.parse('2026-12-01T02:00:00Z') };
  r = Object.fromEntries(evaluateRules({ ...base, pos: early, calc: positionCalc(early), trendAtEntry: { dir: 'seitwärts' }, pattern: { dir: 'long', confirmTime: Date.parse('2026-12-01T04:00:00Z'), title: 'Sweep' } }).map((x) => [x.id, x]));
  assert.equal(r.pattern.status, 'fail'); assert.match(r.pattern.text, /nicht rückwirkend/);
  assert.equal(r.trend.status, 'ok');
  // Stop hinter Liquidation
  const liq = { ...pos, liq: 59600 };
  r = Object.fromEntries(evaluateRules({ ...base, pos: liq, calc: positionCalc(liq) }).map((x) => [x.id, x]));
  assert.equal(r.liq.status, 'fail');
  // geplanter Einstieg im Fed-Sperrfenster
  const plan = { ...pos, status: 'planned' };
  r = Object.fromEntries(evaluateRules({ ...base, pos: plan, now: Date.parse('2026-12-09T10:00:00'), pattern: null }).map((x) => [x.id, x]));
  assert.equal(r.events.status, 'fail'); assert.equal(r.pattern.status, 'fail');
  // deaktivierte Regel
  const off = { ...rules, active: { ...rules.active, maxRisk: false } };
  r = Object.fromEntries(evaluateRules({ ...base, rules: off }).map((x) => [x.id, x]));
  assert.equal(r.maxRisk.status, 'off');
});

test('Historische Bilanz: reproduzierbar aus dem Datensatz, Nenner und Sonderfälle getrennt', () => {
  const lib = buildLibrary(DATASET, FUNDING);
  const of = (s) => lib.series[s.seriesKey].candles;
  const h1 = patternHistory(lib.snaps, of, { family: 'sweep', dir: 'long', state: 'confirmed' });
  const h2 = patternHistory(buildLibrary(DATASET, FUNDING).snaps, of, { family: 'sweep', dir: 'long', state: 'confirmed' });
  assert.deepEqual(h1, h2, 'gleiche Zahlen bei erneuter Berechnung');
  assert.equal(h1.target + h1.stop + h1.ambiguous + h1.open, h1.n);
  assert.equal(h1.denom, h1.target + h1.stop);
  // unabhängige Nachrechnung
  let sum = 0, n = 0;
  for (const s of lib.snaps.filter((x) => x.family === 'sweep' && x.dir === 'long' && x.state === 'confirmed' && groupOf(x.coin) === 'crypto')) {
    const o = computeOutcome(of(s), s);
    if (o.complete && o.plan.netR != null) { sum += o.plan.netR; n++; }
  }
  assert.ok(Math.abs(h1.avgNetR - sum / n) < 1e-12);
  const t = historyText(h1);
  assert.match(t.line, new RegExp(`\\(${h1.target} von ${h1.denom}\\)`));
  assert.match(t.split, /uneindeutig/);
});

test('4h-Trend nutzt nur Kerzen bis zum Zeitpunkt', () => {
  const cs = DATASET.series.BTC_4h.candles;
  const at = cs[3000][0] + 4 * 3_600_000;
  const a = trend4h(cs, at), b = trend4h(cs.slice(0, 3001), Infinity);
  assert.deepEqual(a, b);
});

// ---------- „Warum bewegt sich der Kurs?“ (mit TESTDATEN) ----------
import { latestMove, moveAround, changeBetween } from '../src/moves.js';
import { explainMove, extractClaim, cluster, timing } from '../src/explain.js';
import * as W from './fixtures/why-testdata.mjs';

const MIN1 = 60_000;
function whyCtx(over = {}) {
  const c = W.candles1m();
  const move = latestMove(c, MIN1);
  return { coin: 'BTC', move, other: { coin: 'ETH', pct: 0.021 }, news: W.sources([]), claim: null, expectDir: null, ...over };
}

test('Bewegung: Beginn, Größe und Volumen aus den Kerzen (Testdaten)', () => {
  const c = W.candles1m();
  const m = latestMove(c, MIN1);
  assert.equal(m.notable, true); assert.equal(m.dir, 'up');
  assert.ok(Math.abs(m.startIdx - W.ONSET_IDX) <= 3, `Beginn bei ${m.startIdx}, erwartet ~${W.ONSET_IDX}`);
  assert.ok(m.pct > 0.02 && m.pct < 0.035, String(m.pct));
  assert.ok(m.volRatio > 2, String(m.volRatio));
  const calm = latestMove(W.candles1m({ move: 0 }), MIN1);
  assert.equal(calm.notable, false); assert.equal(calm.reason, 'normal');
  const dip = moveAround(W.candles1m({ dir: -1 }), MIN1, W.onsetTime() + 30 * MIN1, 15 * MIN1);
  assert.equal(dip.dir, 'down'); assert.ok(dip.pct < -0.015);
  assert.ok(Math.abs(changeBetween(c, MIN1, m.start, m.end) - m.pct) < 0.01);
});

test('Warum: Meldung vor dem Beginn -> plausibler Auslöser, Agentur-Kopie zählt einmal', () => {
  const r = explainMove(whyCtx({ news: W.sources([W.NEWS.before, W.NEWS.beforeCopy, W.NEWS.unrelated]) }));
  assert.equal(r.status, 'checked');
  assert.match(r.head, /Plausibler Auslöser: CoinDesk, veröffentlicht \d\d:\d\d Uhr – kurz vor dem Beginn/);
  assert.equal(r.trigger.portals.length, 2);
  assert.equal(r.news.length, 1, 'Kopie zusammengefasst, irrelevante Meldung ignoriert');
  assert.match(r.lines.open, /Zeitliche Nähe beweist keine Ursache/);
  assert.match(r.lines.move, /ETH im selben Zeitraum \+2,1 % \(zog mit\)/);
});

test('Warum: nur zu späte Meldungen -> Auslöser offen, Ereigniszeit vs. Veröffentlichung getrennt', () => {
  const r = explainMove(whyCtx({ news: W.sources([W.NEWS.late, W.NEWS.fedDuring]) }));
  assert.equal(r.trigger, null);
  assert.match(r.head, /Bewegung sichtbar, Auslöser offen/);
  assert.match(r.lines.trigger, /erst danach/);
  assert.equal(timing(W.NEWS.fedDuring, r.news[0].kind ? { start: W.onsetTime(), end: W.onsetTime() + 45 * MIN1 } : null), 'during');
  assert.equal(timing(W.NEWS.late, { start: W.onsetTime(), end: W.onsetTime() + 45 * MIN1 }), 'pubAfter');
});

test('Warum: unbelegtes Gerücht -> keine belastbare Quelle', () => {
  const claim = extractClaim('Boomt BTC, weil Trump gesagt hat, jeder soll Bitcoin kaufen?');
  assert.deepEqual(claim.actors, ['trump']); assert.equal(claim.coin, 'BTC'); assert.deepEqual(claim.words, ['buy']);
  const r = explainMove(whyCtx({ claim, expectDir: 'up', news: W.sources([W.NEWS.before, W.NEWS.late]) }));
  assert.equal(r.claim.verdict, 'notFound');
  assert.match(r.head, /^Für „Trump gesagt hat, jeder soll Bitcoin kaufen“ finde ich keine belastbare Quelle/);
});

test('Warum: echte Aussage nach Beginn kann den Beginn nicht erklären; belegte frühere Aussagezeit zählt', () => {
  const claim = extractClaim('Boomt BTC, weil Trump gesagt hat, jeder soll Bitcoin kaufen?');
  let r = explainMove(whyCtx({ claim, news: W.sources([W.NEWS.trumpLate]) }));
  assert.equal(r.claim.verdict, 'found'); assert.equal(r.claim.timing, 'during');
  assert.match(r.head, /kann den Beginn nicht erklären/);
  assert.match(r.lines.claim, /Everyone should buy bitcoin/);
  // Artikel erscheint später, belegt aber eine Aussage VOR dem Beginn -> belegte Uhrzeit zählt
  r = explainMove(whyCtx({ claim, news: W.sources([W.NEWS.trumpEarlyEvent]) }));
  assert.equal(r.claim.timing, 'before');
  assert.match(r.head, /vor dem Beginn der Bewegung – zeitlich passend, aber kein Beweis/);
});

test('Warum: Quellenausfall, nicht abgedeckter Zeitraum und „geprüft, nichts gefunden“ sind unterscheidbar', () => {
  const down = explainMove(whyCtx({ news: W.sources([], { failAll: true }) }));
  assert.equal(down.status, 'unreachable'); assert.match(down.lines.trigger, /nicht erreichbar – Auslöser nicht geprüft/);
  const notCov = explainMove(whyCtx({ news: W.sources([W.NEWS.late], { coverageFrom: W.onsetTime() + 5 * MIN1 }) }));
  assert.equal(notCov.status, 'notCovered'); assert.match(notCov.lines.trigger, /decken diesen Zeitraum nicht ab/);
  const none = explainMove(whyCtx({ news: W.sources([W.NEWS.unrelated]) }));
  assert.equal(none.status, 'checked'); assert.match(none.lines.trigger, /Quellen geprüft – keine passende Meldung gefunden/);
  const claimDown = explainMove(whyCtx({ claim: extractClaim('Steigt BTC, weil Trump etwas gesagt hat?'), news: W.sources([], { failAll: true }) }));
  assert.equal(claimDown.claim.verdict, 'unchecked');
});

test('Warum: Formulierung gibt das Ergebnis nicht vor; Übungsmodus zeigt nur bis zum Entscheidungszeitpunkt', () => {
  const c = W.candles1m({ dir: -1 });
  const r = explainMove({ coin: 'BTC', move: latestMove(c, MIN1), other: null, news: W.sources([]), claim: null, expectDir: 'up' });
  assert.equal(r.tone === 'ok', false);
  assert.match(r.head, /BTC fiel ab .* Deine Frage ging von einem Anstieg aus – die Kursdaten zeigen das Gegenteil/);
  const calm = explainMove({ coin: 'BTC', move: latestMove(W.candles1m({ move: 0 }), MIN1), other: null, news: W.sources([]), expectDir: 'up' });
  assert.match(calm.head, /im üblichen Rahmen/);
  const cut = explainMove(whyCtx({ cutoff: W.onsetTime() - 11 * MIN1, news: W.sources([W.NEWS.before, W.NEWS.beforeCopy]) }));
  assert.equal(cut.trigger.portals.length, 1, 'Kopie von 9 Minuten vorher liegt nach dem Cutoff');
  assert.ok(cluster([W.NEWS.before, W.NEWS.beforeCopy]).length === 1);
});

test('Warum: allgemeine Bitcoin-Artikel und Kursberichte sind keine Auslöser; „Trump Media“ ist keine Trump-Aussage', () => {
  const r = explainMove(whyCtx({ news: W.sources([W.NEWS.genericBefore, W.NEWS.priceReportBefore]) }));
  assert.equal(r.trigger, null);
  assert.match(r.head, /Auslöser offen/);
  const claim = extractClaim('Boomt BTC, weil Trump gesagt hat, jeder soll Bitcoin kaufen?');
  assert.equal(claim.statement, true);
  const c = explainMove(whyCtx({ claim, news: W.sources([W.NEWS.trumpMedia, W.NEWS.before]) }));
  assert.equal(c.claim.verdict, 'notFound');
});

test('Web-App: Nachrichtenstand älter als der Beginn der Bewegung wird als „stale“ ausgewiesen', () => {
  const snap = W.sources([W.NEWS.unrelated]);
  snap.results[0].fetchedAt = W.onsetTime() - 20 * MIN1; // Momentaufnahme vor dem Beginn, nichts Passendes darin
  const r = explainMove(whyCtx({ news: snap }));
  assert.equal(r.status, 'stale');
  assert.match(r.lines.trigger, /Nachrichtenstand \d\d:\d\d Uhr ist älter als der Beginn/);
  // steht ein passender Auslöser schon in der älteren Momentaufnahme, gilt er trotzdem
  const withTrigger = W.sources([W.NEWS.before]); withTrigger.results[0].fetchedAt = W.onsetTime() - 5 * MIN1;
  assert.ok(explainMove(whyCtx({ news: withTrigger })).trigger);
  snap.results[0].fetchedAt = W.onsetTime() + 30 * MIN1; // Momentaufnahme nach dem Beginn
  assert.equal(explainMove(whyCtx({ news: snap })).status, 'checked');
});

// ---------- S&P 500 (XYZ-Markt) ----------
import { feesOf, hip3Fees, groupOf, usMarketOpen, marketOf } from '../src/markets.js';

test('SP500: Gebühren laut Hyperliquid-Formel (Growth Mode) plus angenommene Phantom-Gebühr', () => {
  const f = hip3Fees(1, true);
  assert.ok(Math.abs(f.taker - 0.00009) < 1e-12, 'Hyperliquid-Taker 0,009 %');
  assert.ok(Math.abs(f.maker - 0.00003) < 1e-12);
  assert.ok(Math.abs(feesOf('SP500').roundtrip - 2 * (0.0005 + 0.00009)) < 1e-12, '≈ 0,118 % hin und zurück');
  assert.ok(Math.abs(feesOf('BTC').roundtrip - 0.0019) < 1e-12, 'Krypto unverändert 0,19 %');
  assert.ok(Math.abs(hip3Fees(1, false).taker - 0.0009) < 1e-12, 'ohne Growth Mode 10× teurer');
  const c = positionCalc({ coin: 'SP500', dir: 'long', entry: 7000, stop: 6930, margin: 5, lev: 20 });
  assert.ok(Math.abs(c.feeTotal - 100 * 0.00059 - 100 * 0.99 * 0.00059) < 1e-9);
});

test('SP500: eigene Statistik, getrennt von Krypto', () => {
  assert.equal(groupOf('SP500'), 'index'); assert.equal(groupOf('ETH'), 'crypto');
  assert.equal(marketOf('SP500').api, 'xyz:SP500');
  const sp = DATASET.series.SP500_1h.candles;
  const snaps = buildSeriesSnaps('SP500', '1h', sp).concat(buildSeriesSnaps('BTC', '1h', BTC1h));
  const of = (s) => (s.coin === 'SP500' ? sp : BTC1h);
  const h = patternHistory(snaps, of, { family: 'sweep', dir: 'long', state: 'confirmed', coin: 'SP500' });
  assert.ok(h.n > 0); assert.deepEqual(h.coins, ['SP500']);
  const k = patternHistory(snaps, of, { family: 'sweep', dir: 'long', state: 'confirmed', coin: 'BTC' });
  assert.deepEqual(k.coins, ['BTC']);
});

test('SP500: Chat erkennt den Index, US-Handelszeiten korrekt', () => {
  for (const t of ['Prüf meinen S&P-Long', 'Warum fällt der S&P 500?', 'SPX long mit 5 Euro Margin', 'Wie läuft der Aktienindex?']) assert.equal(parseMessage(t).coin, 'SP500', t);
  assert.equal(parseMessage('Prüf meinen BTC-Long').coin, 'BTC');
  assert.equal(usMarketOpen(Date.parse('2026-12-02T15:00:00Z')), true, 'Mi 10:00 New York');
  assert.equal(usMarketOpen(Date.parse('2026-12-02T13:00:00Z')), false, 'Mi 08:00 New York');
  assert.equal(usMarketOpen(Date.parse('2026-12-05T16:00:00Z')), false, 'Samstag');
});
