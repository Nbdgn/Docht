import { DATASET } from '../data/dataset.js';
import { FUNDING } from '../data/funding.js';
import { CURATED } from '../data/curated.js';
import { fundingAt, fromHistory, annual, fundingLabel, BASE_RATE } from './funding.js';
import {
  detect, explain, keyFeature, patternTitle, describeMissing, FAMILIES, STATE_LABEL, PARAMS, levelWord,
  EVENT_LABEL, EVENT_SHORT, mergeEvents, pivotLows, mirror,
} from './patterns.js';
import {
  computeOutcome, FEE_ROUNDTRIP, HORIZON, FEES, TAKER, MAKER, planPreview, simulatePlan, validatePlan, entryType,
} from './outcome.js';
import { findMatches, FEATURE_INFO, FAMILY_FEATURES, featureDistance } from './match.js';
import { IV_MS } from './library.js';
import { CandleChart, fmtPrice, fmtPct } from './chart.js';
import { loadLive, loadBundled, loadMarketCtx, loadFundingHistory, MAX_LEV_FALLBACK } from './data.js';
import * as store from './store.js';
import { MARKETS, COINS, marketOf, groupOf, feesOf, applyLiveMeta, usMarketOpen, GROUP_LABEL } from './markets.js';
import { patternHistory, historyText, STANDARD_PLAN } from './history.js';
import { FX, loadFx, setCcy, toDisp, fromDisp, cur, isEur, TZ } from './fx.js';
import { initChat, refreshContext as refreshChat, micPermissionPage, __chatState } from './chat.js';

const qs = new URLSearchParams(location.search);
const FORCE_OFFLINE = qs.has('offline');
const PRE = 48;               // Kerzen vor der Entscheidung im Vergleich
const CASE_PRE = 60;          // Kerzen vor der Entscheidung in Einzelfall/Üben
const DISPLAY = 96;           // sichtbare Kerzen im Hauptchart
const POSITION_EUR = 50;      // Beispielgröße für die Funding-Erklärung

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDT = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDM = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtD = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit' });
const fmtHM = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const fmtHMS = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const num = (x, d = 1) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const eur = (x) => x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const usd = (x, sign = false) => (sign && x > 0 ? '+' : '') + x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' USDC';
const contractName = (coin) => DATASET.meta.contracts[coin] || coin + ' Perp';
const kerzen = (n) => `${n} ${n === 1 ? 'Kerze' : 'Kerzen'}`;

const prefs = store.prefs();
const S = {
  coin: COINS.includes(prefs.coin) ? prefs.coin : 'BTC',
  interval: IV_MS[prefs.interval] ? prefs.interval : prefs.interval === 'live' ? '15m' : '1h',
  liveMode: prefs.interval === 'live', // LIVE wie Phantom: 1-Minuten-Kerzen der letzten 60 min
  tick: null,
  view: 'live',
  live: null, closed: null, dets: [], sel: 0,
  lib: null, byId: null,
  atlas: { family: 'all', dir: 'all', market: 'all', shown: 20 },
  practice: null, practiceMode: 'guess', mark: null,
};

// ---------------------------------------------------------------- Fallsammlung
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.onmessage = (e) => {
  S.lib = e.data.snaps;
  S.byId = new Map(S.lib.map((s) => [s.id, s]));
  document.body.dataset.libReady = '1';
  histCache.clear();
  if (S.live) renderDetect();
  renderMatches();
  if (S.view === 'atlas') renderAtlas();
  if (S.view === 'practice') renderPracticeView();
  if (S.view === 'saved') renderSaved();
};
worker.onerror = (e) => { console.error('Worker', e); $('#liveMatches').innerHTML = `<div class="card note">Fallsammlung konnte nicht aufgebaut werden.</div>`; };

const seriesOf = (snap) => DATASET.series[`${snap.coin}_${snap.interval}`].candles;
const hasFuture = (snap) => snap.decisionAbs + HORIZON <= seriesOf(snap).length - 1;
const outcomeOf = (snap) => computeOutcome(seriesOf(snap), snap);
// Historische Bilanz je Muster – eine Berechnung für Karte und Chat (aus dem Datensatz, zwischengespeichert)
const histCache = new Map();
function historyFor(det) {
  if (!S.lib || !det) return null;
  const coin = det.coin || S.coin;
  const key = `${det.family}|${det.dir}|${det.state}|${groupOf(coin)}`;
  if (!histCache.has(key)) histCache.set(key, patternHistory(S.lib, seriesOf, { ...det, coin }));
  return histCache.get(key);
}
const maxLevOf = (coin) => (S.market?.ctx && S.coin === coin && S.market.ctx.maxLeverage) || MAX_LEV_FALLBACK[coin] || 20;
const beyondWord = (dir) => (dir === 'long' ? 'über' : 'unter');

// ---------------------------------------------------------------- Navigation
$$('.tabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
function setView(v) {
  S.view = v;
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach((s) => s.classList.toggle('on', s.id === 'view-' + v));
  if (v === 'atlas') renderAtlas();
  if (v === 'practice') renderPracticeView();
  if (v === 'saved') renderSaved();
  if (v === 'live') renderMatches();
  window.scrollTo(0, 0);
}

// ================================================================ CHART (Live)
const liveChart = new CandleChart($('#liveChart'));

function syncSeg() {
  $$('#coinSeg button').forEach((b) => b.classList.toggle('on', b.dataset.coin === S.coin));
  $$('#ivSeg button').forEach((b) => b.classList.toggle('on', S.liveMode ? b.dataset.iv === 'live' : b.dataset.iv === S.interval));
  $$('#ccySeg button').forEach((b) => b.classList.toggle('on', b.dataset.ccy === FX.ccy));
}
$$('#coinSeg button').forEach((b) => b.addEventListener('click', () => { if (S.coin === b.dataset.coin) return; S.coin = b.dataset.coin; store.setPrefs({ coin: S.coin }); syncSeg(); refreshLive(); }));
$$('#ivSeg button').forEach((b) => b.addEventListener('click', () => {
  const iv = b.dataset.iv, live = iv === 'live';
  if (live ? S.liveMode : !S.liveMode && S.interval === iv) return;
  S.liveMode = live; S.interval = live ? '15m' : iv; S.tick = null;
  store.setPrefs({ interval: iv }); syncSeg(); refreshLive();
}));
$$('#ccySeg button').forEach((b) => b.addEventListener('click', () => {
  if (FX.ccy === b.dataset.ccy) return;
  setCcy(b.dataset.ccy); syncSeg(); rerenderAll();
}));
function rerenderAll() {
  if (S.live) renderLive();
  renderMatches();
  if (S.view === 'atlas') renderAtlas();
  if (S.view === 'practice') renderPracticeView();
  if (S.view === 'saved') renderSaved();
}
$('#refreshBtn').addEventListener('click', () => refreshLive());

let loadToken = 0;
async function refreshLive() {
  const token = ++loadToken;
  document.body.dataset.loading = '1';
  $('#refreshBtn').classList.add('spin');
  let res = null, err = null, ctx = null, fhist = null;
  if (!FORCE_OFFLINE) {
    const [a, b, c, d] = await Promise.allSettled([loadLive(S.coin, S.interval), loadMarketCtx(S.coin), loadFundingHistory(S.coin), S.liveMode ? loadLive(S.coin, '1m', { bars: 100 }) : null, loadFx()]);
    if (a.status === 'fulfilled') res = a.value; else err = a.reason;
    S.tick = d.status === 'fulfilled' && d.value ? { ...d.value, coin: S.coin } : null;
    if (b.status === 'fulfilled') ctx = b.value;
    if (c.status === 'fulfilled') fhist = fromHistory(c.value);
  } else err = new Error('Offline-Modus (?offline)');
  if (!res) res = loadBundled(DATASET, S.coin, S.interval);
  if (token !== loadToken) return;
  S.live = { ...res, err, coin: S.coin, interval: S.interval };
  S.market = { ctx, fundSeries: fhist || FUNDING[S.coin], fundLive: !!fhist };
  if (ctx) { store.recordOI(S.coin, ctx.openInterest, ctx.at); applyLiveMeta(S.coin, ctx); }
  analyzeLive();
  renderLive();
  renderMatches();
  document.body.dataset.loading = '';
  document.body.dataset.source = res.source;
  $('#refreshBtn').classList.remove('spin');
  refreshChat();
}

function analyzeLive() {
  const { candles, running } = S.live;
  // Nur abgeschlossene Kerzen werden ausgewertet. Die laufende Kerze kann nichts bestätigen.
  const closed = running ? candles.slice(0, -1) : candles;
  S.closed = closed;
  const win = closed.slice(-PARAMS.window);
  const off = closed.length - win.length;
  const fund = fundingAt(S.market.fundSeries, closed[closed.length - 1][0] + IV_MS[S.interval]);
  S.fundingNow = fund;
  S.dets = detect(win).map((d) => ({
    ...d,
    features: { ...d.features, funding: fund },
    absLevel: off + d.levelIdx, absEvent: off + d.eventIdx,
    eventsAbs: d.events.map((e) => ({ kind: e.kind, idx: off + e.idx })),
    confirmAbs: d.confirmIdx >= 0 ? off + d.confirmIdx : null,
    interval: S.interval, coin: S.coin,
    atrPct: d.atr / closed[closed.length - 1][4],
    windowStart: closed[closed.length - 40][0],
    windowEnd: closed[closed.length - 1][0] + HORIZON * IV_MS[S.interval],
  }));
  S.sel = Math.min(S.sel, Math.max(0, S.dets.length - 1));
  S.missing = S.dets.length ? null : describeMissing(win).map((m) => ({ ...m, abs: m.idx != null ? off + m.idx : null }));
}

function weekLevels(closed, until = closed.length - 1) {
  const from = closed[until][0] - 7 * 86400000;
  let lo = Infinity, hi = -Infinity, loI = -1, hiI = -1;
  for (let i = 0; i <= until; i++) {
    const c = closed[i];
    if (c[0] < from) continue;
    if (c[3] < lo) { lo = c[3]; loI = i; }
    if (c[2] > hi) { hi = c[2]; hiI = i; }
  }
  return { lo, hi, loI, hiI };
}

/** Marken-Beschreibung: lokales Tief oder 7-Tage-Tief – jeweils zum Zeitpunkt VOR der Bewegung. */
function levelInfo(d, candles) {
  const lw = levelWord(d);
  const ref = d.eventsAbs[0].idx;           // erstes Ereignis (Bruch/Test/Ausbruch)
  const wk = weekLevels(candles, ref - 1);   // 7 Tage bis zur Kerze vor dem Ereignis
  const isWeek = lw === 'Tief' ? d.level <= wk.lo + 1e-9 : d.level >= wk.hi - 1e-9;
  return { name: `${isWeek ? '7-Tage-' : 'Lokales '}${lw}`, isWeek, lw, wkBefore: wk };
}

/** Ereignisse als Chart-Marker; gleiche Kerze -> eine zusammengefasste Beschriftung. */
function eventMarks(eventsAbs, offset, dir, { color } = {}) {
  return mergeEvents(eventsAbs).map((g) => ({
    idx: g.idx - offset, dir: dir === 'long' ? 'up' : 'down', color,
    label: g.kinds.map((k) => EVENT_SHORT[k]).join(' + '),
  }));
}

function needText(d) {
  const ext = d.dir === 'long' ? 'Hoch' : 'Tief';
  if (d.family === 'sweep') return d.reclaimIdx >= 0 ? `${ext} der Rückeroberungs-Kerze` : 'die Marke';
  if (d.family === 'test') return `${ext} der Testkerze`;
  return `${ext} der Rücktest-Kerze`;
}

const LIVE_MIN = 60; // Phantom „LIVE“: letzte 60 Minuten in 1-Minuten-Kerzen
function renderLive() {
  const L = S.live;
  const LV = S.liveMode && S.tick && S.tick.coin === S.coin;
  const cs = LV ? S.tick.candles : L.candles;
  const dispOff = LV ? Math.max(0, cs.findIndex((c) => c[0] >= cs[cs.length - 1][0] - LIVE_MIN * 60_000)) : Math.max(0, cs.length - DISPLAY);
  const disp = cs.slice(dispOff);
  S.dispView = { cs, dispOff, ivMs: LV ? 60_000 : IV_MS[S.interval] };
  const lastClosed = S.closed[S.closed.length - 1];
  const levels = [], marks = [], highlights = [];
  const det = LV ? null : S.dets[S.sel];
  const wk = weekLevels(S.closed);
  if (LV) { /* LIVE: nur Kurs, Marken gehören zu den 15m-Kerzen unten */ } else if (det) {
    const li = levelInfo(det, S.closed);
    levels.push({ price: det.level, label: `${li.name} ${fmtPrice(det.level)}`, fromIdx: Math.max(0, det.absLevel - dispOff), width: 1.5 });
    marks.push(...eventMarks(det.eventsAbs, dispOff, det.dir));
    if (det.confirmAbs != null) highlights.push({ idx: det.confirmAbs - dispOff, color: '--shade-strong' });
    if (det.state !== 'confirmed') levels.push({ price: det.needPrice, label: `nötig: Schluss ${beyondWord(det.dir)}`, color: '--muted', fromIdx: Math.max(0, det.absEvent - dispOff), below: det.dir === 'short' });
  } else if (S.missing) {
    for (const m of S.missing) if (m.level != null) levels.push({ price: m.level, label: m.side === 'long' ? 'nächstes Tief' : 'nächstes Hoch', fromIdx: Math.max(0, m.abs - dispOff) });
  }
  // 7-Tage-Marken nur zeichnen, wenn sie nicht identisch mit der Mustermarke sind
  if (!LV && (!det || Math.abs(wk.lo - det.level) > 1e-9)) levels.push({ price: wk.lo, label: '7-Tage-Tief', color: '--muted', below: true });
  if (!LV && (!det || Math.abs(wk.hi - det.level) > 1e-9)) levels.push({ price: wk.hi, label: '7-Tage-Hoch', color: '--muted' });
  // vom Chat erklärte Bewegung bzw. angetippte Kerze markieren
  let shade = null;
  if (S.whyMark) {
    const iv = S.dispView.ivMs;
    const idxOf = (t) => disp.findIndex((c) => t >= c[0] && t < c[0] + iv);
    if (S.whyMark.start) {
      const a = idxOf(S.whyMark.start), b = idxOf(S.whyMark.end - 1);
      if (a >= 0) { shade = [a, b >= 0 ? b : disp.length - 1]; marks.push({ idx: a, dir: 'up', label: 'Beginn', color: '--user' }); }
    }
    const p = S.whyMark.picked != null ? idxOf(S.whyMark.picked) : -1;
    if (p >= 0) highlights.push({ idx: p, color: '--user-shade' });
  }
  liveChart.set({ candles: disp, slots: disp.length + (LV ? 2 : 4), levels, marks, highlights, shade, running: LV ? S.tick.running : L.running });

  const last = cs[cs.length - 1];
  // Prozent: LIVE = Veränderung der letzten 60 min (wie Phantom), sonst seit Beginn der aktuellen Kerze
  const ch = LV ? last[4] / disp[0][1] - 1 : L.running ? last[4] / lastClosed[4] - 1 : lastClosed[4] / S.closed[S.closed.length - 2][4] - 1;
  const ivMsL = IV_MS[S.interval];
  const chSince = fmtHM.format(new Date(LV ? disp[0][0] : L.running ? last[0] : lastClosed[0]));
  const fxNote = isEur() ? ` · Preise in € (1 € = ${num(FX.rate, 4)} $, EUR/USD von Hyperliquid${FX.live ? '' : ', zuletzt gespeichert'})` : ' · Preise in US-Dollar';
  $('#liveHead').innerHTML = `
    <div class="ch-title"><b>${marketOf(S.coin).name}</b><span class="muted"> ${marketOf(S.coin).dex ? 'XYZ-Perp' : '-USD Perp'} · ${LV ? 'LIVE' : S.interval}</span></div>
    <div class="ch-price"><b class="num">${fmtPrice(last[4])}</b><span class="num ${ch >= 0 ? 'pos' : 'neg'}" title="Veränderung seit ${chSince}">${fmtPct(ch, 2)}</span><span class="muted ch-since">${LV ? '60 min' : 'seit ' + chSince}</span></div>`;
  const src = LV
    ? `<span class="dot live"></span>LIVE wie in Phantom: 1-Minuten-Kerzen, Prozent = Veränderung der letzten 60 Minuten (seit ${chSince} Uhr) · abgerufen ${fmtHMS.format(new Date(S.tick.fetchedAt))} Uhr${fxNote}. Muster-Erkennung unten: 15m-Kerzen, letzte geschlossene ${fmtHM.format(new Date(lastClosed[0]))}–${fmtHM.format(new Date(lastClosed[0] + ivMsL))} Uhr.`
    : L.source === 'live'
    ? `<span class="dot live"></span>${S.liveMode ? 'LIVE gerade nicht erreichbar – zeige 15m. ' : ''}Hyperliquid · ${esc(contractName(S.coin))} · letzte geschlossene Kerze ${fmtDT.format(new Date(lastClosed[0]))}–${fmtHM.format(new Date(lastClosed[0] + ivMsL))} Uhr${L.running ? ` · laufende Kerze seit ${fmtHM.format(new Date(last[0]))} Uhr (blass, zählt nicht)` : ''} · abgerufen ${fmtHM.format(new Date(L.fetchedAt))}${fxNote}`
    : `<span class="dot off"></span>Offline: mitgelieferte Hyperliquid-Daten (${esc(contractName(S.coin))}), Stand ${fmtDT.format(new Date(L.fetchedAt))}. Letzte Kerze ${fmtDT.format(new Date(lastClosed[0]))}–${fmtHM.format(new Date(lastClosed[0] + ivMsL))} Uhr. Live-API nicht erreichbar.${fxNote}`;
  const open = usMarketOpen();
  const session = marketOf(S.coin).usSession
    ? `<div class="session ${open ? 'open' : ''}">US-Börse ${open ? 'geöffnet' : 'geschlossen'} · reguläre Handelszeit Mo–Fr 15:30–22:00 Uhr (Berlin). Außerhalb davon und am Wochenende läuft der Perp weiter, aber mit deutlich weniger Umsatz.</div>`
    : '';
  // Punkt und Text nebeneinander, Hinweis zur US-Börse darunter
  $('#liveSource').innerHTML = src.replace(/^(<span class="dot [^"]*"><\/span>)/, '$1<span class="src-txt">') + '</span>' + session;
  renderPositioning();
  renderDetect();
}

const fmtAnn = (x) => (x > 0 ? '+' : '') + num(x, 0) + ' % p. a.';
function compact(x) {
  if (x >= 1e9) return num(x / 1e9, 2) + ' Mrd.';
  if (x >= 1e6) return num(x / 1e6, 0) + ' Mio.';
  return Math.round(x).toLocaleString('de-DE');
}

function renderPositioning() {
  const el = $('#livePos');
  const M = S.market, ctx = M.ctx;
  const ann = S.fundingNow;
  const baseAnn = annual(marketOf(S.coin).baseFunding);
  const lab = fundingLabel(ann, baseAnn);
  const hourRate = ctx ? ctx.funding : null;
  const cost8h = ann != null ? POSITION_EUR * (ann / 100) / 365 / 3 : null;
  let oiHtml;
  if (ctx) {
    const ch = store.oiChange(S.coin, ctx.openInterest);
    oiHtml = `<b class="num">${compact(ctx.openInterest)} ${S.coin}</b> <span class="muted">≈ ${compact(toDisp(ctx.openInterest * ctx.markPx))} ${cur()} · ${ch
      ? `<span class="${ch.pct >= 0 ? 'pos' : 'neg'}">${fmtPct(ch.pct)}</span> seit ${fmtDT.format(new Date(ch.since))}`
      : 'Veränderung: wird ab jetzt lokal aufgezeichnet'}</span>`;
  } else oiHtml = `<span class="muted">nur live verfügbar</span>`;
  el.innerHTML = `
    <div class="pos-row" id="posFunding"><span class="pos-k">Funding</span>
      <span class="pos-v">${ann != null ? `<b class="num">${fmtAnn(ann)}</b> <span class="muted">Ø 8 h${hourRate != null ? ` · jetzt ${num(hourRate * 100, 4)} %/h` : ''}${M.fundLive ? '' : ' · mitgelieferte Daten'}</span>` : '<span class="muted">keine Daten</span>'}
      <span class="pos-note ${lab.tone === 'warn' ? 'warn' : ''}">${lab.text}</span></span></div>
    <div class="pos-row" id="posOI"><span class="pos-k">Open Interest</span><span class="pos-v">${oiHtml}</span></div>
    <details class="pos-help"><summary>Was heißt das?</summary>
      <p><b>Funding</b> ist eine kleine Gebühr, die Longs und Shorts sich stündlich gegenseitig zahlen. Positiv: Longs zahlen Shorts. Der Normalwert für ${marketOf(S.coin).name} liegt bei ${num(marketOf(S.coin).baseFunding * 100, 5)} %/h ≈ ${num(baseAnn, 1)} % p. a. Erst deutlich darüber oder darunter zeigt es, dass eine Seite mehr zahlen muss als üblich.${cost8h != null ? ` Für dich: ${POSITION_EUR} € Position 8 Stunden halten kostet bzw. bringt aktuell ≈ ${eur(Math.abs(cost8h))}.` : ''}</p>
      <p id="oiExplain"><b>Open Interest</b> ist die Zahl der offenen Kontrakte. Jeder Kontrakt hat eine Long- und eine Short-Seite – es gibt also immer gleich viele Long- wie Short-Positionen. Steigt das Open Interest, während der Kurs fällt, wurden mehr Kontrakte eröffnet. Aus Kurs und Open Interest allein lässt sich aber nicht ablesen, welche Seite die Bewegung angetrieben hat. Fällt das Open Interest, wurden Kontrakte geschlossen – freiwillig oder durch Liquidation. Hyperliquid liefert keine Historie, deshalb misst Docht die Veränderung selbst, solange die App offen ist.</p>
      <p class="muted">Beides beschreibt die Lage, es ist kein Kauf- oder Verkaufssignal.</p>
    </details>`;
}

function renderDetect() {
  const el = $('#liveDetect');
  if (!S.dets.length) {
    el.innerHTML = `<div class="card detect none">
      <div class="det-head"><span class="det-title">Kein Muster erkannt</span><span class="badge muted-b" title="Ausgewertet bis zum Schluss der letzten abgeschlossenen Kerze">Stand ${fmtHM.format(new Date(S.closed[S.closed.length - 1][0] + IV_MS[S.interval]))}</span></div>
      <ul class="plain">${S.missing.map((m) => `<li>${esc(m.text)}</li>`).join('')}</ul>
      <p class="hint">„Nahe an einer Marke“ ist noch kein Muster. Erst wenn eine der drei Regeln greift, sucht Docht Vergleichsfälle.</p>
    </div>`;
    return;
  }
  const chips = S.dets.length > 1 ? `<div class="chips">${S.dets.map((d, i) => `<button class="chip ${i === S.sel ? 'on' : ''}" data-i="${i}">${esc(FAMILIES[d.family].name)} · ${d.dir === 'long' ? 'Long' : 'Short'}</button>`).join('')}</div>` : '';
  const d = S.dets[S.sel];
  const ex = explain(d);
  const L = S.live, closed = S.closed, lastI = closed.length - 1;
  const li = levelInfo(d, closed);
  const latest = L.candles[L.candles.length - 1][4];
  const latestLbl = L.running ? 'aktueller Kurs (laufende Kerze)' : 'letzter Schluss';
  const ivMs = IV_MS[S.interval];
  const wkNow = weekLevels(closed);
  const word = d.dir === 'long' ? 'über' : 'unter';

  // Zeitlinie (gleiche Kerze -> zusammengefasst)
  const timeline = mergeEvents(d.eventsAbs).map((g) => `<li><span class="tl-k">${g.kinds.map((k) => EVENT_LABEL[k]).join(' + ')}</span><span class="num">${fmtDM.format(new Date(closed[g.idx][0]))}</span></li>`).join('');

  // Bestätigung
  let confHtml;
  if (d.confirmAbs != null) {
    const n = lastI - d.confirmAbs;
    const cc = closed[d.confirmAbs];
    const since = latest / cc[4] - 1;
    confHtml = `
      <span>Bestätigt</span><b>${n === 0 ? 'mit der letzten abgeschlossenen Kerze' : `vor ${kerzen(n)}`} <span class="muted">· Kerze ${fmtDM.format(new Date(cc[0]))}–${fmtHM.format(new Date(cc[0] + ivMs))}</span></b>
      <span>Seitdem</span><b><span class="num ${since >= 0 ? 'pos' : 'neg'}">${fmtPct(since, 2)}</span> <span class="muted">vom Bestätigungs-Schluss ${fmtPrice(cc[4])} bis ${latestLbl} ${fmtPrice(latest)}</span></b>`;
  } else {
    const what = d.state === 'early' ? 'Rückeroberung offen' : 'Bestätigung offen';
    let runNote = '';
    if (L.running) {
      const rc = L.candles[L.candles.length - 1];
      const beyond = d.dir === 'long' ? rc[4] > d.needPrice : rc[4] < d.needPrice;
      runNote = `<div class="hint warn-t">${beyond ? `Die laufende Kerze steht gerade ${word} ${fmtPrice(d.needPrice)}, zählt aber erst` : 'Die laufende Kerze zählt erst'} bei ihrem Schluss um ${fmtHM.format(new Date(rc[0] + ivMs))}.</div>`;
    }
    confHtml = `<span>${what}</span><b>nötig: Schluss ${word} <span class="num">${fmtPrice(d.needPrice)}</span> <span class="muted">(${needText(d)})</span></b>${runNote ? `<span></span><b>${runNote}</b>` : ''}`;
  }
  const distPct = latest / d.level - 1;
  const distAtr = (latest - d.level) / d.atr;
  const sideWord = latest >= d.level ? 'über' : 'unter';
  const sepWeek = !li.isWeek ? `<div class="sub-note">Nicht das 7-Tage-${li.lw}: Das liegt im Chart separat bei <span class="num">${fmtPrice(li.lw === 'Tief' ? wkNow.lo : wkNow.hi)}</span>${d.family === 'sweep' && (li.lw === 'Tief' ? wkNow.loI : wkNow.hiI) >= d.eventsAbs[0].idx ? ' – der Docht des Bruchs hat es selbst gebildet' : ''}.</div>` : '';

  el.innerHTML = `<div class="card detect">
    ${chips}
    <div class="det-head">
      <span class="det-title">${esc(patternTitle(d))}</span>
      <span class="badge ${d.state === 'confirmed' ? 'ok-b' : 'warn-b'}" id="detState">${STATE_LABEL[d.state]}</span>
    </div>
    <div class="facts">
      <span>Getestete Marke</span><b><span id="levelName">${li.name}</span> bei <span class="num">${fmtPrice(d.level)}</span> <span class="muted">· gebildet ${fmtDM.format(new Date(closed[d.absLevel][0]))}</span>${sepWeek}</b>
      ${confHtml}
      <span>Abstand zur Marke</span><b><span class="num">${fmtPct(distPct, 2)}</span> <span class="muted">· ${num(Math.abs(distAtr))} ATR ${sideWord} dem ${li.lw}</span></b>
    </div>
    <ol class="timeline">${timeline}</ol>
    ${historyCardHtml(d)}
    <details class="why"><summary>Begründung · ${ex.pro.length} dafür · ${ex.open.length} offen</summary>
      <div class="procon">
        <div><h4>Dafür spricht</h4><ul>${ex.pro.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>
        <div><h4>Noch offen</h4><ul>${ex.open.map((t) => `<li>${esc(t)}</li>`).join('') || '<li class="none">Laut Regeln nichts Auffälliges.</li>'}</ul></div>
      </div>
      <p class="hint">ATR = übliche Spanne einer Kerze (Ø der 14 Kerzen vor dem Ereignis), hier ≈ ${fmtPrice(d.atr)} $. Die laufende Kerze zählt nie als Bestätigung.</p>
    </details>
  </div>`;
  $$('.chip', el).forEach((b) => b.addEventListener('click', () => { S.sel = +b.dataset.i; renderLive(); renderMatches(); refreshChat(); }));
}

/** Historische Bilanz auf der Musterkarte – dieselben Zahlen wie im Chat (historyText). */
function historyCardHtml(d) {
  const h = historyFor(d);
  if (!h) return `<div class="hist-card pending muted small">Historische Bilanz wird berechnet …</div>`;
  const t = historyText(h);
  if (t.empty) return `<div class="hist-card muted small">${esc(t.line)}</div>`;
  return `<details class="hist-card" id="histCard">
    <summary><span class="hc-k">Historische Bilanz</span><span class="hc-v ${h.avgNetR < 0 ? 'neg' : 'pos'}" id="histLine">${esc(t.line)}</span></summary>
    <p class="small">${esc(t.sentence)}</p>
    <p class="muted small">${esc(t.split)}</p>
    <p class="muted small">Testzeitraum ${esc(t.period)}. Muster: ${esc(FAMILIES[d.family].name)} · ${d.dir === 'long' ? 'Long' : 'Short'} · ${esc(STATE_LABEL[d.state])}.</p>
    <p class="small"><b>Getesteter Standardplan</b></p>
    <ul class="plain-s small">${Object.values(STANDARD_PLAN).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <p class="muted small">Gilt für diesen Standardplan, nicht für deinen konkreten Trade – keine Prognose.</p>
  </details>`;
}

// ================================================================ VERGLEICHSFÄLLE
function currentForMatch() { return S.dets[S.sel] || null; }

function renderMatches() {
  const el = $('#liveMatches');
  if (!S.live) return;
  const cur = currentForMatch();
  if (!cur) { el.innerHTML = ''; return; }
  if (!S.lib) { el.innerHTML = `<div class="section-h"><h3>Ähnliche Fälle</h3></div><div class="card note pulse">Fallsammlung wird aufgebaut …</div>`; return; }
  // Vergleichsfälle nur aus derselben Marktgruppe (Krypto mit Krypto, S&P 500 mit S&P 500)
  const res = findMatches(cur, S.lib, { eligible: (s) => hasFuture(s) && groupOf(s.coin) === groupOf(S.coin) });
  S.matches = res.picks;
  const head = `<div class="section-h"><h3>Ähnliche Fälle</h3><span class="muted small">${res.poolSize} Kandidaten gleicher Art</span></div>`;
  if (!res.picks.length) {
    let why;
    if (res.reason.kind === 'empty') why = `In der Sammlung gibt es keinen Fall „${esc(patternTitle(cur))}“ im Zustand „${STATE_LABEL[cur.state]}“.`;
    else {
      const k = res.reason.feature, b = res.reason.best.snap;
      why = res.reason.shapeFar
        ? 'Der Kursverlauf vor dem Ereignis unterscheidet sich zu stark von allen gespeicherten Fällen.'
        : `Am stärksten fehlt eine Entsprechung bei „${FEATURE_INFO[k].label}“: aktuell ${fmtFeat(k, cur.features[k])}, nächster Fall ${fmtFeat(k, b.features[k])}.`;
    }
    el.innerHTML = head + `<div class="card note"><b>Kein vernünftiger Treffer.</b> ${why}</div>`;
    return;
  }
  const allRevealed = res.picks.every((p) => store.isRevealed(p.snap.id));
  el.innerHTML = head + `<div class="match-grid">${res.picks.map((p, i) => matchCard(cur, p, i)).join('')}</div>
    <p class="hint">Verglichen wird nur, was am jeweiligen Entscheidungspunkt sichtbar war. ATR = übliche Spanne einer Kerze; so lassen sich ruhige und wilde Phasen vergleichen. Formnähe ist ein Ähnlichkeitsmaß, keine Erfolgschance.</p>
    <div id="contrast">${allRevealed
      ? '<button class="ghost-btn" id="contrastBtn">Fälle gegenüberstellen</button>'
      : `<p class="hint">Gegenüberstellung der Ausgänge erst, wenn du alle ${res.picks.length} Fälle aufgedeckt hast (${res.picks.filter((p) => store.isRevealed(p.snap.id)).length}/${res.picks.length}).</p>`}</div>`;
  res.picks.forEach((p, i) => {
    miniChart($(`[data-mini="${i}"]`, el), p.snap);
    $(`[data-card="${i}"]`, el).addEventListener('click', () => openCompare(cur, p, i));
  });
  $('#contrastBtn')?.addEventListener('click', () => renderContrast(cur, res.picks));
}

// ---------- Gemeinsamkeit und Unterschied in Sätzen (nur Merkmale vor der Entscheidung)
const PREFER_COMMON = ['age', 'depth', 'reclaimBars', 'approach', 'wick', 'dist', 'barsSince', 'breakStrength', 'touches', 'trend', 'volRatio', 'closePos', 'extension', 'funding'];

function featureSentence(kind, k, a, b, d, nowName, thenName) {
  const lw = levelWord(d);
  const art = lw === 'Tief' ? 'Beide Tiefs' : 'Beide Hochs';
  const verb = d.dir === 'long' ? 'unterschritt' : 'überschritt';
  const avg = (a + b) / 2;
  const F = (v) => fmtFeat(k, v);
  if (kind === 'common') {
    switch (k) {
      case 'age': return Math.round(a) === Math.round(b) ? `${art} waren ${Math.round(a)} Kerzen alt.` : `${art} waren ähnlich alt (${Math.round(a)} und ${Math.round(b)} Kerzen).`;
      case 'depth': return `Beide ${verb}en ihre Marke um rund ${num(avg)} ATR.`;
      case 'reclaimBars': return a === b ? `Bei beiden kam die Rückkehr nach ${kerzen(a)}.` : `Bei beiden kam die Rückkehr schnell (nach ${a} bzw. ${b} Kerzen).`;
      case 'approach': return `Beide kamen aus rund ${num(avg)} ATR Entfernung an die Marke.`;
      case 'wick': return `Beide Ereigniskerzen hatten einen Docht von rund ${Math.round(avg * 100)} % ihrer Spanne.`;
      case 'dist': return `Beide kamen bis auf rund ${num(avg)} ATR an die Marke.`;
      case 'barsSince': return `Bei beiden kam der Rücktest nach etwa ${Math.round(avg)} Kerzen.`;
      case 'touches': return a === b ? `Beide Marken waren vorher ${a}× berührt worden.` : null;
      default: return `${FEATURE_INFO[k].label}: bei beiden ähnlich (${F(a)} bzw. ${F(b)}).`;
    }
  }
  switch (k) {
    case 'age': return `Das ${lw} war bei ${nowName} ${Math.round(a)}, bei ${thenName} ${Math.round(b)} Kerzen alt.`;
    case 'depth': return `${nowName} ${verb} die Marke um ${num(a)} ATR, ${thenName} um ${num(b)} ATR.`;
    case 'wick': return `Docht der Ereigniskerze: ${nowName} ${F(a)}, ${thenName} ${F(b)} der Kerzenspanne.`;
    case 'closePos': return `Schluss der Ereigniskerze: ${nowName} bei ${F(a)}, ${thenName} bei ${F(b)} ihrer Spanne.`;
    case 'approach': return `Anlauf zur Marke: ${nowName} aus ${num(a)} ATR, ${thenName} aus ${num(b)} ATR.`;
    case 'reclaimBars': return `Rückkehr über die Marke: ${nowName} nach ${kerzen(a)}, ${thenName} nach ${kerzen(b)}.`;
    case 'volRatio': return `Volumen der Ereigniskerze: ${nowName} ${F(a)}, ${thenName} ${F(b)} des Schnitts.`;
    case 'trend': return `Vorlauf über 48 Kerzen: ${nowName} ${F(a)}, ${thenName} ${F(b)}.`;
    case 'funding': return `Funding: ${nowName} ${F(a)}, ${thenName} ${F(b)}.`;
    default: return `${FEATURE_INFO[k].label}: ${nowName} ${F(a)}, ${thenName} ${F(b)}.`;
  }
}

/** Liefert {common, diff} als Sätze. */
function compareSentences(cur, snap, nowName, thenName) {
  const parts = featureDistance(cur, snap, cur.family).parts;
  const byKey = new Map(parts.map((p) => [p.key, p.z]));
  let common = null;
  for (const k of PREFER_COMMON) {
    if (!byKey.has(k) || byKey.get(k) > 0.35) continue;
    common = featureSentence('common', k, cur.features[k], snap.features[k], cur, nowName, thenName);
    if (common) break;
  }
  const diffKey = [...parts].filter((p) => p.key !== 'reclaimed').sort((a, b) => b.z - a.z)[0];
  const diff = diffKey && diffKey.z > 0.5 ? featureSentence('diff', diffKey.key, cur.features[diffKey.key], snap.features[diffKey.key], cur, nowName, thenName) : null;
  return { common, diff };
}

function names(cur, snap) {
  return snap.coin === cur.coin ? [`${cur.coin} jetzt`, `${snap.coin} damals`] : [cur.coin, snap.coin];
}

function matchCard(cur, p, i) {
  const s = p.snap;
  const [nowName, thenName] = names(cur, s);
  const { common, diff } = compareSentences(cur, s, nowName, thenName);
  return `<button class="card match" data-card="${i}">
    <div class="mini" data-mini="${i}"></div>
    <div class="m-body">
      <div class="m-meta"><b>Fall ${i + 1}</b><span>${s.coin} · ${s.interval} · ${fmtD.format(new Date(s.time))}</span></div>
      ${common ? `<div class="m-line"><span class="m-k same">Gleich</span>${esc(common)}</div>` : ''}
      ${diff ? `<div class="m-line"><span class="m-k diff">Anders</span>${esc(diff)}</div>` : `<div class="m-line"><span class="m-k diff">Anders</span>Keine große Abweichung in den Merkmalen.</div>`}
      <div class="m-foot">Formnähe ${p.closeness}${store.isRevealed(s.id) ? ' · aufgedeckt' : ''}</div>
    </div>
  </button>`;
}

function miniChart(host, snap, { future = false } = {}) {
  const cs = seriesOf(snap);
  const off = snap.decisionAbs - PRE + 1;
  const pre = cs.slice(off, snap.decisionAbs + 1);
  const fut = future ? cs.slice(snap.decisionAbs + 1, snap.decisionAbs + 1 + HORIZON) : [];
  const ch = new CandleChart(host, { compact: true });
  ch.set({
    candles: pre.concat(fut), slots: PRE + (future ? HORIZON : 6),
    levels: [{ price: snap.level, fromIdx: Math.max(0, snap.levelAbs - off) }],
    marks: (snap.eventsAbs || [{ idx: snap.eventAbs }]).map((e) => ({ idx: e.idx - off, dir: snap.dir === 'long' ? 'up' : 'down' })).slice(0, 1),
    decision: future ? PRE - 1 : null,
  });
  return ch;
}

function renderContrast(cur, picks) {
  const el = $('#contrast');
  const outs = picks.map((p) => outcomeOf(p.snap));
  let pair = null;
  for (let i = 0; i < picks.length && !pair; i++) for (let j = 0; j < picks.length; j++) if (outs[i].levelHeld && !outs[j].levelHeld) { pair = [i, j]; break; }
  if (!pair) {
    el.innerHTML = `<div class="card note">Alle ${picks.length} Fälle endeten an der Marke gleich (${levelOutcome(picks[0].snap, outs[0], { html: false }).replace(/ nach.*/, '')}). Diese Auswahl zeigt keinen Kontrast.</div>`;
    return;
  }
  const [a, b] = pair, A = picks[a].snap, B = picks[b].snap;
  const parts = featureDistance(A, B, cur.family).parts.filter((p) => p.key !== 'age' && p.key !== 'reclaimed').sort((x, y) => y.z - x.z).slice(0, 2);
  el.innerHTML = `<div class="card contrast">
    <p>${cur.state === 'early'
      ? `In <b>Fall ${a + 1}</b> kam der Kurs zurück über die Marke, in <b>Fall ${b + 1}</b> nicht.`
      : `In <b>Fall ${a + 1}</b> hielt das ${levelWord(cur)}, in <b>Fall ${b + 1}</b> brach es.`}</p>
    <p>Am Entscheidungspunkt unterschieden sie sich vor allem hier:</p>
    <ul>${parts.map((p) => `<li><b>${FEATURE_INFO[p.key].label}</b>: Fall ${a + 1} ${fmtFeat(p.key, A.features[p.key])}, Fall ${b + 1} ${fmtFeat(p.key, B.features[p.key])} <span class="muted">(aktuell ${fmtFeat(p.key, cur.features[p.key])})</span></li>`).join('')}</ul>
    <p class="hint">Zwei Fälle sind keine Statistik – nur ein Hinweis, worauf du beim nächsten Mal achten kannst.</p>
  </div>`;
}

/** Ausgang der Marke als Text – bei „Reclaim offen“ zählt die Rückeroberung. */
function levelOutcome(snap, o, { html = true } = {}) {
  const g = (t) => (html ? `<span class="pos">${t}</span>` : t), b = (t) => (html ? `<span class="neg">${t}</span>` : t);
  if (snap.state === 'early') return o.levelHeld ? `${g('zurückerobert')} nach ${kerzen(o.breakBar)}` : b('nicht zurückerobert');
  return o.levelHeld ? g('hielt') : `${b('brach')} nach ${kerzen(o.breakBar)}`;
}

function fmtFeat(k, v) {
  const u = FEATURE_INFO[k]?.unit;
  if (v == null || Number.isNaN(v)) return '–';
  if (u === 'ATR') return num(v) + ' ATR';
  if (u === '%') return Math.round(v * 100) + ' %';
  if (u === 'x') return num(v) + '×';
  if (u === 'bool') return v ? 'ja' : 'nein';
  if (u === 'pa') return fmtAnn(v);
  return String(Math.round(v));
}

// ================================================================ SHEET (Vergleich / Einzelfall)
const sheet = $('#sheet');
let sheetCharts = [];
function openSheet(html) {
  closeSheet(true);
  sheet.innerHTML = html;
  sheet.hidden = false;
  document.body.classList.add('sheet-open');
  sheet.scrollTop = 0;
  sheet.querySelector('[data-close]')?.addEventListener('click', () => closeSheet());
}
function closeSheet(silent) {
  sheetCharts.forEach((c) => c.destroy()); sheetCharts = [];
  sheet.hidden = true; sheet.innerHTML = '';
  document.body.classList.remove('sheet-open');
  document.body.dataset.revealed = '';
  if (silent) return;
  if (S.view === 'saved') renderSaved();
  if (S.view === 'live') renderMatches();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

function sheetHeader(title, caseId) {
  const fav = store.isFavorite(caseId);
  return `<div class="sheet-top">
    <button class="icon-btn" data-close aria-label="Zurück"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <span class="sheet-title">${title}</span>
    <button class="icon-btn star ${fav ? 'on' : ''}" id="favBtn" aria-label="Merken" title="Merken"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="${fav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></button>
  </div>
  <div class="fav-form" id="favForm" hidden>
    <textarea id="favNote" maxlength="280" rows="2" placeholder="Kurze Notiz, z. B. „Docht lang, aber gegen Trend“"></textarea>
    <div class="row"><button class="primary-btn" id="favSave">Merken</button><button class="ghost-btn" id="favCancel">Abbrechen</button></div>
  </div>`;
}
function wireFav(caseId, context) {
  const btn = $('#favBtn'), form = $('#favForm');
  btn.addEventListener('click', () => {
    if (store.isFavorite(caseId)) { store.removeFavorite(caseId); btn.classList.remove('on'); btn.querySelector('path').setAttribute('fill', 'none'); toast('Aus „Gemerkt“ entfernt'); return; }
    form.hidden = !form.hidden; if (!form.hidden) $('#favNote').focus();
  });
  $('#favCancel').addEventListener('click', () => { form.hidden = true; });
  $('#favSave').addEventListener('click', () => {
    store.saveFavorite(caseId, $('#favNote').value.trim(), context);
    form.hidden = true; btn.classList.add('on'); btn.querySelector('path').setAttribute('fill', 'currentColor');
    toast('Gemerkt – zu finden unter „Gemerkt“');
  });
}

function pctRange(cands, base) {
  let lo = Infinity, hi = -Infinity;
  for (const c of cands) { lo = Math.min(lo, c[3] / base - 1); hi = Math.max(hi, c[2] / base - 1); }
  return [lo, hi];
}
function padRange([lo, hi]) { const p = (hi - lo) * 0.08 || 0.002; return [lo - p, hi + p]; }
function union(a, b) { return [Math.min(a[0], b[0]), Math.max(a[1], b[1])]; }

function featureTable(cur, s) {
  const keys = FAMILY_FEATURES[s.family];
  return `<table class="ftable"><thead><tr><th>Merkmal (vor Entscheidung)</th>${cur ? '<th>Aktuell</th>' : ''}<th>${cur ? 'Damals' : 'Wert'}</th></tr></thead><tbody>
    ${keys.map((k) => `<tr><td>${FEATURE_INFO[k].label}</td>${cur ? `<td class="num">${fmtFeat(k, cur.features[k])}</td>` : ''}<td class="num">${fmtFeat(k, s.features[k])}</td></tr>`).join('')}
  </tbody></table>`;
}

function ruleLevels(o, from) {
  return [
    { price: o.plan.stop, label: 'Regel-Stop', fromIdx: from, color: '--muted', below: true },
    { price: o.plan.target, label: 'Regel-Ziel 2R', fromIdx: from, color: '--muted' },
  ];
}

function ruleHitText(p, bars) {
  if (p.hit === 'target') return `<b class="pos">Ziel zuerst</b> nach ${kerzen(p.hitBar)}`;
  if (p.hit === 'stop') return `<b class="neg">Stop zuerst</b> nach ${kerzen(p.hitBar)}`;
  if (p.hit === 'ambiguous') return `<b class="warn-t">Reihenfolge unklar</b> – Stop und Ziel lagen nach ${kerzen(p.hitBar)} in derselben Kerze`;
  return `weder Stop noch Ziel in ${kerzen(bars)} (offen ${num(p.grossR, 2)} R)`;
}

/** Kursverlauf nach der Entscheidung – getrennt vom eigenen Plan. */
function outcomeHtml(s, o) {
  const lw = levelWord(s);
  const p = o.plan;
  const sideWord = s.dir === 'long' ? 'Long' : 'Short';
  return `<div class="card outcome" id="outcomeCard">
    <h4 class="card-h">Was danach geschah <span class="muted">(${kerzen(o.bars)}, Kursverlauf)</span></h4>
    <div class="kv">
      <span>Veränderung in ${sideWord}-Richtung</span><b class="num ${o.finalPct >= 0 ? 'pos' : 'neg'}">${fmtPct(o.finalPct)}</b>
      <span>Größte Gegenbewegung</span><b class="num neg">${fmtPct(-o.mae)}</b>
      <span>… davon vor dem besten Punkt</span><b class="num">${fmtPct(-o.maeBeforeMfe)}</b>
      <span>Bester Punkt in Richtung</span><b class="num pos">${fmtPct(o.mfe)} <span class="muted">nach ${o.mfeBar} K.</span></b>
      <span>Marke (${lw})</span><b>${levelOutcome(s, o)}</b>
    </div>
    <details class="plan"><summary>Regel-Plan zum Vergleich</summary>
      <div>Einstieg am Schluss, Stop knapp hinter dem Extrem (${fmtPct(-p.riskPct, 2)}), Ziel 2R: ${ruleHitText(p, o.bars)}.</div>
      <div class="muted">Gebühren Market rein/raus ≈ ${num(feesOf(s.coin).roundtrip * 100, 3)} % = ${num(p.feeR, 2)} R${p.netR != null ? ` · netto ${num(p.netR, 2)} R` : ' · kein eindeutiges Ergebnis'}.</div>
    </details>
  </div>`;
}

// ---------------------------------------------------------------- Plan testen
function parseNum(v) {
  let t = String(v ?? '').trim().replace(/\s/g, '').replace(/[$€]/g, '');
  if (!t) return NaN;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return Number(t);
}
const inputPrice = (p) => (p = toDisp(p), p >= 1000 ? Math.round(p * 10) / 10 : Math.round(p * 100) / 100).toLocaleString('de-DE', { useGrouping: false, maximumFractionDigits: 2 });

/**
 * Plan-Tester für einen historischen Fall.
 * env: { snap, candles, i (Entscheidungsindex absolut), redraw(), revealed() }
 */
function createPlanTester(env) {
  const { snap } = env;
  const close = env.candles[env.i][4];
  const st = {
    side: snap.dir, entry: close, stop: null, target: null, margin: 5, lev: 20,
    maxLev: maxLevOf(snap.coin), tap: 'entry', savedKey: null,
  };
  const fx = () => store.fxRate();
  const money = (x, sign = true) => usd(x, sign) + (fx() ? ` <span class="muted">≈ ${eur(x / fx())}</span>` : '');
  const plan = () => ({ coin: snap.coin, side: st.side, entry: st.entry, stop: st.stop, target: st.target, margin: st.margin, lev: st.lev, maxLev: st.maxLev });
  const key = () => JSON.stringify(plan());

  function html() {
    return `<details class="card plan-test" id="planBox"><summary>Meinen Plan testen <span class="muted small">· vor dem Aufdecken festlegen</span></summary>
      <div class="plan-body">
        <div class="row wrap gap-s">
          <div class="seg" id="pSide"><button data-k="long">Long</button><button data-k="short">Short</button></div>
          <div class="seg" id="pTap" title="Antippen im Damals-Chart setzt diesen Preis"><button data-k="entry">Einstieg</button><button data-k="stop">Stop</button><button data-k="target">Ziel</button></div>
        </div>
        <p class="hint">Tippe in den Damals-Chart, um den markierten Preis zu setzen – oder gib ihn unten ein.</p>
        <div class="pgrid">
          <label>Einstieg (${cur()})<input id="pEntry" inputmode="decimal"></label>
          <label>Stop (${cur()})<input id="pStop" inputmode="decimal" placeholder="Preis"></label>
          <label>Take-Profit (${cur()})<input id="pTarget" inputmode="decimal" placeholder="Preis"></label>
          <label>Margin (USDC)<input id="pMargin" inputmode="decimal"></label>
          <label>Hebel (max. ${st.maxLev}×)<input id="pLev" inputmode="decimal"></label>
          <label>1 € = … USDC<input id="pFx" inputmode="decimal" placeholder="optional"></label>
        </div>
        <div id="planPreview" class="plan-preview"></div>
        <button class="primary-btn wide" id="planSave">Plan speichern</button>
        <div id="planAttempts"></div>
      </div>
    </details>`;
  }

  function syncInputs() {
    $('#pEntry').value = st.entry ? inputPrice(st.entry) : '';
    $('#pStop').value = st.stop ? inputPrice(st.stop) : '';
    $('#pTarget').value = st.target ? inputPrice(st.target) : '';
    $('#pMargin').value = String(st.margin).replace('.', ',');
    $('#pLev').value = String(st.lev).replace('.', ',');
    $('#pFx').value = fx() ? String(fx()).replace('.', ',') : '';
    $$('#pSide button').forEach((b) => b.classList.toggle('on', b.dataset.k === st.side));
    $$('#pTap button').forEach((b) => b.classList.toggle('on', b.dataset.k === st.tap));
  }

  function renderPreview() {
    const el = $('#planPreview');
    const p = plan();
    const errs = validatePlan(p);
    const type = st.entry ? entryType(p, close) : 'market';
    const F = feesOf(snap.coin);
    const typeTxt = { market: `Market zum Schluss der Entscheidungskerze (Taker ${num(F.takerAll * 100, 3)} %)`, limit: `Limit-Order, wartet auf besseren Preis (Maker ${num(F.makerAll * 100, 3)} %)`, stop: `Stop-Order, wartet auf Ausbruch (Taker ${num(F.takerAll * 100, 3)} %)` }[type];
    const dirty = st.savedKey && st.savedKey !== key();
    const n = store.plansFor(snap.id).length;
    $('#planSave').textContent = dirty || !st.savedKey ? `Plan speichern (Versuch #${n + 1})` : 'Gespeichert';
    $('#planSave').disabled = !!errs.length || (!!st.savedKey && !dirty);
    if (errs.length) { el.innerHTML = `<div class="muted">Noch offen: ${errs.map(esc).join(' · ')}</div>`; return; }
    const pv = planPreview(p, close);
    el.innerHTML = `<div class="kv">
      <span>Positionswert</span><b class="num">${usd(pv.notional)} <span class="muted">= ${num(st.margin, 2)} × ${num(st.lev, 0)} · ${num(pv.qty, 5)} ${snap.coin}</span></b>
      <span>Einstieg</span><b>${typeTxt}</b>
      <span>Gebühr Einstieg</span><b class="num">${usd(pv.feeIn)}</b>
      <span>Gebühr Ausstieg</span><b class="num">${usd(pv.feeOutT)} <span class="muted">am Ziel</span> · ${usd(pv.feeOutS)} <span class="muted">am Stop</span></b>
      <span>Am Ziel (netto)</span><b class="num pos">${money(pv.winAtTarget)}</b>
      <span>Am Stop (netto)</span><b class="num neg">${money(pv.lossAtStop)}</b>
      <span>Liquidation ≈</span><b class="num ${pv.stopBeyondLiq ? 'neg' : ''}">${fmtPrice(pv.liq)} <span class="muted">(geschätzt)</span></b>
    </div>
    ${pv.stopBeyondLiq ? '<div class="warn-box">Dein Stop liegt hinter der Liquidation – faktisch kein Stop. Hebel senken oder Stop näher setzen.</div>' : ''}
    <p class="hint">Gebührensatz: Phantom-Builder ${num(F.builder * 100, 3)} %${F.builderAssumed ? ' (angenommen, für diesen Markt nicht dokumentiert)' : ''} + Hyperliquid ${num(F.taker * 100, 4)} % (Taker) bzw. ${num(F.maker * 100, 4)} % (Maker)${F.growthMode ? ', Growth Mode' : ''} vom Positionswert, je Ein- und Ausstieg. Ausstiege als Market (Taker). Der Kontrakt notiert in USD und wird in USDC abgerechnet${fx() ? '; Euro mit deinem Kurs umgerechnet' : '; für Euro trage oben deinen Kurs ein'}.</p>
    ${dirty ? '<p class="hint warn-t">Geändert – Speichern erzeugt einen neuen Versuch.</p>' : ''}`;
  }

  function levels() {
    // Plan-Linien nur, wenn der Plan-Test offen ist oder schon ein Plan gespeichert wurde
    if (!$('#planBox')?.open && !st.savedKey) return [];
    const out = [];
    if (st.entry) out.push({ price: st.entry, label: 'Einstieg', color: '--accent', fromIdx: env.from, solid: true });
    if (st.stop) out.push({ price: st.stop, label: 'Stop', color: '--down', fromIdx: env.from, solid: true, below: st.side === 'long' });
    if (st.target) out.push({ price: st.target, label: 'Ziel', color: '--up', fromIdx: env.from, solid: true, below: st.side === 'short' });
    return out;
  }

  function simMarks() {
    if (!env.revealed()) return [];
    const last = store.plansFor(snap.id).at(-1);
    if (!last) return [];
    const sim = simulate(last.plan);
    const m = [];
    if (sim.filled && sim.fillBar > 0) m.push({ idx: env.from + sim.fillBar, dir: last.plan.side === 'long' ? 'up' : 'down', label: 'Einstieg', color: '--accent' });
    if (sim.filled && sim.exit !== 'open') m.push({ idx: env.from + sim.exitBar, dir: last.plan.side === 'long' ? 'down' : 'up', label: { stop: 'Stop', target: 'Ziel', liquidation: 'Liq.', ambiguous: '?' }[sim.exit], color: sim.exit === 'target' ? '--up' : sim.exit === 'ambiguous' ? '--warn' : '--down' });
    return m;
  }

  const simulate = (p) => simulatePlan(env.candles, env.i, p, { ivMs: IV_MS[snap.interval], funding: FUNDING[snap.coin] });

  function simHtml(sim, p) {
    if (!sim.filled) return `<div><b>Einstieg nicht erreicht.</b> Deine ${sim.type === 'limit' ? 'Limit' : 'Stop'}-Order bei ${fmtPrice(p.entry)} wurde in ${kerzen(sim.bars)} nicht berührt – kein Trade, keine Gebühren.</div>`;
    const c = env.candles;
    const fillTxt = sim.fillBar === 0 ? `sofort zum Schluss ${fmtPrice(sim.fillPrice)}` : `nach ${kerzen(sim.fillBar)} zu ${fmtPrice(sim.fillPrice)}`;
    let exitTxt;
    if (sim.exit === 'ambiguous') {
      const k = c[env.i + sim.exitBar];
      const what = sim.exitBar === sim.fillBar ? 'Einstieg und Stop/Ziel' : 'Stop und Ziel';
      exitTxt = `<b class="warn-t">Reihenfolge unklar.</b> Die Kerze vom ${fmtDM.format(new Date(k[0]))} berührte ${what}; welcher Preis zuerst kam, lässt sich aus Kerzendaten nicht feststellen. <b>Kein eindeutiges Ergebnis:</b> zwischen ${money(sim.netIfLoss)} und ${money(sim.netIfWin)}.`;
    } else if (sim.exit === 'open') exitTxt = `Nach ${kerzen(sim.bars)} noch offen – bewertet zum Schluss ${fmtPrice(sim.exitPrice)}.`;
    else exitTxt = `${{ stop: '<b class="neg">Stop</b>', target: '<b class="pos">Ziel</b>', liquidation: '<b class="neg">Liquidation (geschätzt)</b>' }[sim.exit]} nach ${kerzen(sim.exitBar)} zu ${fmtPrice(sim.exitPrice)}.`;
    const assumptions = [
      'Slippage nicht modelliert (Ausführung exakt zum Preis, außer bei Kurslücken)',
      sim.funding.known ? `Funding aus stündlichen Raten (${sim.funding.hours} h, Zeitpunkt in der Kerze angenähert)` : 'Funding nicht modelliert',
      `Liquidation vereinfacht geschätzt (isoliert, ohne Gebühren/Funding) bei ≈ ${fmtPrice(sim.liq)}`,
      'Teilausführungen nicht modelliert',
    ];
    return `<div>Einstieg: ${fillTxt}${sim.type !== 'market' ? ` <span class="muted">(${sim.type === 'limit' ? 'Limit, Maker' : 'Stop-Order, Taker'})</span>` : ''}.</div>
      <div>${exitTxt}</div>
      ${sim.net != null ? `<div class="sim-net">Netto <b class="num ${sim.net >= 0 ? 'pos' : 'neg'}">${money(sim.net)}</b> <span class="muted">· brutto ${usd(sim.gross, true)} · Gebühren ${usd(-(sim.feeIn + sim.feeOut))} · Funding ${usd(-sim.funding.cost, true)}</span></div>` : ''}
      ${sim.notes.map((n) => `<div class="warn-t small">${esc(n)}</div>`).join('')}
      <details class="assume"><summary>Annahmen der Simulation</summary><ul>${assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></details>`;
  }

  function renderAttempts() {
    const list = store.plansFor(snap.id);
    const el = $('#planAttempts');
    if (!list.length) { el.innerHTML = ''; return; }
    const revealed = env.revealed();
    el.innerHTML = `<div class="section-h small-h"><h3>Simuliertes Ergebnis deines Plans</h3></div>` + [...list].reverse().map((a) => {
      const p = a.plan;
      const head = `<div class="att-head"><b>Versuch #${a.n}</b><span class="tag ${a.afterReveal ? 'tag-bad' : 'tag-ok'}">${a.afterReveal ? 'nach dem Aufdecken' : 'vor dem Aufdecken'}</span><span class="muted">${p.side === 'long' ? 'Long' : 'Short'} · ${fmtPrice(p.entry)} / ${fmtPrice(p.stop)} / ${fmtPrice(p.target)} · ${num(p.margin, 2)} USDC × ${num(p.lev, 0)}</span></div>`;
      return `<div class="attempt" data-att="${a.n}">${head}${revealed ? simHtml(simulate(p), p) : '<div class="muted">Gespeichert. Das Ergebnis erscheint nach „Verlauf aufdecken“.</div>'}</div>`;
    }).join('');
  }

  function update() { renderPreview(); env.redraw(); }

  function mount() {
    syncInputs(); renderPreview(); renderAttempts();
    $('#planBox').addEventListener('toggle', () => env.redraw());
    $$('#pSide button').forEach((b) => b.addEventListener('click', () => { st.side = b.dataset.k; syncInputs(); update(); }));
    $$('#pTap button').forEach((b) => b.addEventListener('click', () => { st.tap = b.dataset.k; syncInputs(); }));
    const bind = (id, k) => $(id).addEventListener('input', () => { st[k] = parseNum($(id).value) || null; update(); });
    const bindPx = (id, k) => $(id).addEventListener('input', () => { const v = parseNum($(id).value); st[k] = v > 0 ? fromDisp(v) : null; update(); });
    bindPx('#pEntry', 'entry'); bindPx('#pStop', 'stop'); bindPx('#pTarget', 'target'); bind('#pMargin', 'margin'); bind('#pLev', 'lev');
    $('#pFx').addEventListener('input', () => { const v = parseNum($('#pFx').value); store.setFxRate(v > 0 ? v : null); renderPreview(); renderAttempts(); });
    $('#planSave').addEventListener('click', () => {
      if (validatePlan(plan()).length) return;
      const a = store.savePlan(snap.id, plan());
      st.savedKey = key();
      toast(`Versuch #${a.n} gespeichert${a.afterReveal ? ' (nach dem Aufdecken)' : ''}`);
      renderPreview(); renderAttempts(); env.redraw();
    });
  }

  /** Antippen im Chart: setzt den aktiven Preis, danach weiter zum nächsten. */
  function onTap(hit) {
    if (!$('#planBox')?.open) return false;
    st[st.tap] = hit.price;
    st.tap = { entry: 'stop', stop: 'target', target: 'target' }[st.tap];
    syncInputs(); update();
    return true;
  }

  return { html, mount, levels, onTap, renderAttempts, simMarks };
}

// ---------------------------------------------------------------- Vergleich
function openCompare(cur, pick, i) {
  const s = pick.snap;
  const cs = seriesOf(s);
  const thenOff = s.decisionAbs - PRE + 1;
  const thenPre = cs.slice(thenOff, s.decisionAbs + 1);
  const thenFut = cs.slice(s.decisionAbs + 1, s.decisionAbs + 1 + HORIZON);
  const nowPre = S.closed.slice(-PRE);
  const nowBase = nowPre[nowPre.length - 1][4], thenBase = thenPre[thenPre.length - 1][4];
  const nowOff = S.closed.length - PRE;
  const curAtrPct = cur.atr / nowBase;
  const [nowName, thenName] = names(cur, s);
  const { common, diff } = compareSentences(cur, s, nowName, thenName);
  const st = { mode: 'pct', revealed: false, o: null };
  const tester = createPlanTester({ snap: s, candles: cs, i: s.decisionAbs, from: PRE - 1, redraw: () => draw(), revealed: () => st.revealed });

  openSheet(sheetHeader(`Vergleich · Fall ${i + 1}`, s.id) + `
    <div class="cmp-sum card">
      ${common ? `<div class="m-line"><span class="m-k same">Gleich</span>${esc(common)}</div>` : ''}
      ${diff ? `<div class="m-line"><span class="m-k diff">Anders</span>${esc(diff)}</div>` : ''}
    </div>
    <div class="controls">
      <span class="muted small">Skala</span>
      <div class="seg" id="scaleSeg"><button data-k="pct" class="on">Gleiche %</button><button data-k="atr">Je Schwankung</button></div>
    </div>
    <div class="cmp-grid">
      <div class="card chart-card">
        <div class="chart-head"><div class="ch-title"><b>Aktuell</b><span class="muted">${S.coin} · ${S.interval} · bis ${fmtDT.format(new Date(nowPre[PRE - 1][0]))}</span></div></div>
        <div class="chart-host cmp" id="cmpNow"></div>
      </div>
      <div class="card chart-card">
        <div class="chart-head"><div class="ch-title"><b>Damals</b><span class="muted">${s.coin} · ${s.interval} · ${fmtDT.format(new Date(s.time))}</span></div><span class="muted small">Formnähe ${pick.closeness}</span></div>
        <div class="chart-host cmp" id="cmpThen"></div>
      </div>
    </div>
    <p class="hint" id="scaleHint"></p>
    <details class="card"><summary class="card-h">Alle Merkmale · ${esc(patternTitle(s))} · ${STATE_LABEL[s.state]}</summary>${featureTable(cur, s)}</details>
    ${tester.html()}
    <div id="revealArea"><button class="primary-btn wide" id="revealBtn">Verlauf aufdecken</button></div>
  `);
  wireFav(s.id, 'vergleich');
  const nowChart = new CandleChart($('#cmpNow'));
  const thenChart = new CandleChart($('#cmpThen'), { onTap: (hit) => tester.onTap(hit) });
  sheetCharts.push(nowChart, thenChart);
  const nowBaseData = {
    candles: nowPre, slots: PRE + HORIZON, pct: nowBase, decision: PRE - 1, hideAfter: PRE - 1, hiddenLabel: 'Zukunft unbekannt',
    levels: [{ price: cur.level, fromIdx: Math.max(0, cur.absLevel - nowOff) }],
    marks: eventMarks(cur.eventsAbs, nowOff, cur.dir),
  };
  const thenBaseData = {
    candles: thenPre.concat(thenFut), slots: PRE + HORIZON, pct: thenBase, decision: PRE - 1, hiddenLabel: 'verdeckt',
    levels: [{ price: s.level, fromIdx: Math.max(0, s.levelAbs - thenOff) }],
    marks: eventMarks(s.eventsAbs || [{ kind: 'break', idx: s.eventAbs }], thenOff, s.dir),
  };
  function draw() {
    const dn = st.mode === 'atr' ? curAtrPct : 1, dt = st.mode === 'atr' ? s.atrPct : 1;
    const sc = ([lo, hi], div) => [lo / div, hi / div];
    // Skala nur aus sichtbaren Kerzen; der verdeckte Verlauf fließt erst nach dem Aufdecken ein
    let range = union(sc(pctRange(nowPre, nowBase), dn), sc(pctRange(thenPre, thenBase), dt));
    if (st.revealed) range = union(range, sc(pctRange(thenFut, thenBase), dt));
    range = padRange(range);
    const userLv = tester.levels();
    nowChart.set({ ...nowBaseData, yRange: range, div: st.mode === 'atr' ? dn : null });
    thenChart.set({
      ...thenBaseData, yRange: range, div: st.mode === 'atr' ? dt : null,
      hideAfter: st.revealed ? null : PRE - 1,
      levels: [...thenBaseData.levels, ...(st.revealed && !userLv.length ? ruleLevels(st.o, PRE - 1) : []), ...userLv],
      marks: [...thenBaseData.marks, ...tester.simMarks()],
    });
    $('#scaleHint').textContent = st.mode === 'pct'
      ? `Beide Charts: ${PRE} Kerzen bis zur Entscheidung, gleiche Prozentskala relativ zum Schluss der Entscheidungskerze. Übliche Schwankung je Kerze (ATR): aktuell ${num(curAtrPct * 100, 2)} %, damals ${num(s.atrPct * 100, 2)} %.`
      : `Beide Charts in Vielfachen der jeweils üblichen Kerzenspanne (ATR: aktuell ${num(curAtrPct * 100, 2)} %, damals ${num(s.atrPct * 100, 2)} %). So siehst du die Form, unabhängig davon, wie stark der Markt damals schwankte.`;
  }
  draw();
  tester.mount();
  $$('#scaleSeg button').forEach((b) => b.addEventListener('click', () => {
    st.mode = b.dataset.k;
    $$('#scaleSeg button').forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  $('#revealBtn').addEventListener('click', () => {
    st.o = outcomeOf(s); st.revealed = true;
    store.markRevealed(s.id);
    draw();
    tester.renderAttempts();
    $('#revealArea').innerHTML = outcomeHtml(s, st.o);
    document.body.dataset.revealed = '1';
  });
}

// ---------------------------------------------------------------- Einzelfall
function openCase(snap, { context = 'atlas', label = '' } = {}) {
  const cs = seriesOf(snap);
  const off = snap.decisionAbs - CASE_PRE + 1;
  const pre = cs.slice(off, snap.decisionAbs + 1);
  const fut = cs.slice(snap.decisionAbs + 1, snap.decisionAbs + 1 + HORIZON);
  const ex = explain(snap);
  const fav = store.favorites().find((f) => f.caseId === snap.id);
  const st = { revealed: false, o: null };
  const tester = createPlanTester({ snap, candles: cs, i: snap.decisionAbs, from: CASE_PRE - 1, redraw: () => draw(), revealed: () => st.revealed });
  openSheet(sheetHeader(esc(label || 'Fall'), snap.id) + `
    <div class="card chart-card">
      <div class="chart-head"><div class="ch-title"><b>${marketOf(snap.coin).name}</b><span class="muted"> · ${snap.interval} · ${fmtDT.format(new Date(snap.time))}</span></div><span class="badge ${snap.state === 'confirmed' ? 'ok-b' : 'warn-b'}">${STATE_LABEL[snap.state]}</span></div>
      <div class="chart-host case" id="caseChart"></div>
      <div class="source"><span class="dot off"></span>Hyperliquid · ${esc(contractName(snap.coin))} · echte historische Kerzen</div>
    </div>
    ${fav?.note ? `<div class="card note">Notiz: ${esc(fav.note)}</div>` : ''}
    <div class="card">
      <h4 class="card-h">${esc(patternTitle(snap))}</h4>
      <p class="m-text">${esc(keyFeature(snap))}</p>
      <details class="why"><summary>Begründung · ${ex.pro.length} dafür · ${ex.open.length} offen</summary>
        <div class="procon"><div><h4>Dafür sprach</h4><ul>${ex.pro.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div><div><h4>Offen war</h4><ul>${ex.open.map((t) => `<li>${esc(t)}</li>`).join('') || '<li class="none">Laut Regeln nichts Auffälliges.</li>'}</ul></div></div>
        ${featureTable(null, snap)}
      </details>
    </div>
    ${tester.html()}
    <div id="revealArea"><button class="primary-btn wide" id="revealBtn">Verlauf aufdecken</button></div>
  `);
  wireFav(snap.id, context);
  const ch = new CandleChart($('#caseChart'), { onTap: (hit) => tester.onTap(hit) });
  sheetCharts.push(ch);
  const base = {
    candles: pre.concat(fut), slots: CASE_PRE + HORIZON, decision: CASE_PRE - 1,
    levels: [{ price: snap.level, label: levelWord(snap), fromIdx: Math.max(0, snap.levelAbs - off) }],
    marks: eventMarks(snap.eventsAbs || [{ kind: 'break', idx: snap.eventAbs }], off, snap.dir),
  };
  function draw() {
    const userLv = tester.levels();
    ch.set({
      ...base, hideAfter: st.revealed ? null : CASE_PRE - 1,
      levels: [...base.levels, ...(st.revealed && !userLv.length ? ruleLevels(st.o, CASE_PRE - 1) : []), ...userLv],
      marks: [...base.marks, ...tester.simMarks()],
    });
  }
  draw();
  tester.mount();
  $('#revealBtn').addEventListener('click', () => {
    st.o = outcomeOf(snap); st.revealed = true;
    store.markRevealed(snap.id);
    draw(); tester.renderAttempts();
    $('#revealArea').innerHTML = outcomeHtml(snap, st.o);
    document.body.dataset.revealed = '1';
  });
}

// ================================================================ ATLAS
function renderAtlas() {
  const el = $('#view-atlas');
  const A = S.atlas;
  const famBtns = [['all', 'Alle'], ['test', 'Test'], ['sweep', 'Sweep'], ['retest', 'Rücktest']];
  const dirBtns = [['all', 'Beide'], ['long', 'Long'], ['short', 'Short']];
  const mktBtns = [['all', 'Alle Märkte'], ['crypto', 'Krypto'], ['index', 'S&P 500']];
  const fam = (s) => (A.family === 'all' || s.family === A.family) && (A.dir === 'all' || s.dir === A.dir) && (A.market === 'all' || groupOf(s.coin) === A.market);
  const rules = (A.family === 'all' ? Object.values(FAMILIES) : [FAMILIES[A.family]]);
  let html = `<div class="controls wrap">
      <div class="seg" id="mktSeg">${mktBtns.map(([k, l]) => `<button data-k="${k}" class="${A.market === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg" id="famSeg">${famBtns.map(([k, l]) => `<button data-k="${k}" class="${A.family === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <div class="seg" id="dirSeg">${dirBtns.map(([k, l]) => `<button data-k="${k}" class="${A.dir === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    </div>
    <details class="card rules"><summary>Regeln${A.family === 'all' ? ' der drei Musterfamilien' : ': ' + FAMILIES[A.family].name}</summary>
      ${rules.map((f) => `<div class="rule"><h4>${f.name}</h4><ol>${f.rule.long.map((r) => `<li>${esc(r)}</li>`).join('')}</ol></div>`).join('')}
      <p class="hint">Beschrieben für die Long-Seite. Die Short-Seite ist exakt gespiegelt (Hoch statt Tief). ATR = durchschnittliche Kerzenspanne der 14 Kerzen vor dem Ereignis.</p>
    </details>`;
  if (!S.lib) { el.innerHTML = html + `<div class="card note pulse">Fallsammlung wird aufgebaut …</div>`; wireAtlas(); return; }
  const cur = CURATED.map((c) => ({ ...c, snap: S.byId.get(c.id) })).filter((c) => c.snap && fam(c.snap));
  html += `<div class="section-h"><h3>Kuratiert</h3><span class="muted small">bewusst nach Ausgang gewählt</span></div>`;
  html += cur.length ? `<div class="match-grid">${cur.map((c, i) => `<button class="card match" data-cur="${i}">
      <div class="mini" data-cmini="${i}"></div>
      <div class="m-body"><div class="m-meta"><span class="tag ${c.kind === 'lehrbuch' ? 'tag-ok' : 'tag-bad'}">${c.kind === 'lehrbuch' ? 'Lehrbuch' : 'Gegenbeispiel'}</span><span>${c.snap.coin} · ${c.snap.interval} · ${fmtD.format(new Date(c.snap.time))}</span></div>
      <div class="m-title">${esc(patternTitle(c.snap))}</div>
      <div class="m-text">${esc(keyFeature(c.snap))}</div></div></button>`).join('')}</div>
      <p class="hint">Lehrbuch: sauberes Muster, Marke hielt, 2R-Ziel vor Stop. Gegenbeispiel: ebenso sauber aussehend, Marke brach, Stop zuerst. Diese Auswahl kennt den Ausgang – die automatischen Vergleichsfälle nicht.</p>`
    : `<div class="card note">Keine kuratierten Fälle für diesen Filter.</div>`;
  const auto = S.lib.filter(fam).sort((a, b) => b.time - a.time);
  html += `<div class="section-h"><h3>Automatisch erkannt</h3><span class="muted small">${auto.length.toLocaleString('de-DE')} Fälle</span></div>
    <div class="list">${auto.slice(0, A.shown).map((s) => `<button class="row-item" data-id="${s.id}">
      <span class="ri-date num">${fmtD.format(new Date(s.time))}</span>
      <span class="ri-main"><b>${esc(patternTitle(s))}</b><span class="muted">${s.coin} · ${s.interval} · ${STATE_LABEL[s.state]}</span></span>
      <svg viewBox="0 0 24 24" width="16" height="16"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
    </button>`).join('')}</div>
    ${auto.length > A.shown ? `<button class="ghost-btn wide" id="moreBtn">Weitere ${Math.min(20, auto.length - A.shown)} anzeigen</button>` : ''}`;
  el.innerHTML = html;
  cur.forEach((c, i) => {
    miniChart($(`[data-cmini="${i}"]`, el), c.snap, { future: true });
    $(`[data-cur="${i}"]`, el).addEventListener('click', () => openCase(c.snap, { context: 'atlas', label: c.kind === 'lehrbuch' ? 'Lehrbuch' : 'Gegenbeispiel' }));
  });
  $$('.row-item', el).forEach((b) => b.addEventListener('click', () => openCase(S.byId.get(b.dataset.id), { context: 'atlas', label: 'Atlas' })));
  $('#moreBtn')?.addEventListener('click', () => { A.shown += 20; renderAtlas(); });
  wireAtlas();
}
function wireAtlas() {
  $$('#mktSeg button').forEach((b) => b.addEventListener('click', () => { S.atlas.market = b.dataset.k; S.atlas.shown = 20; renderAtlas(); }));
  $$('#famSeg button').forEach((b) => b.addEventListener('click', () => { S.atlas.family = b.dataset.k; S.atlas.shown = 20; renderAtlas(); }));
  $$('#dirSeg button').forEach((b) => b.addEventListener('click', () => { S.atlas.dir = b.dataset.k; S.atlas.shown = 20; renderAtlas(); }));
}

// ================================================================ ÜBEN
let practiceChart = null;

function renderPracticeView() {
  const el = $('#view-practice');
  if (!S.lib) { el.innerHTML = `<div class="card note pulse">Fallsammlung wird aufgebaut …</div>`; return; }
  el.innerHTML = `<div class="controls"><div class="seg" id="pracMode">
      <button data-k="guess" class="${S.practiceMode === 'guess' ? 'on' : ''}">Einschätzen</button>
      <button data-k="mark" class="${S.practiceMode === 'mark' ? 'on' : ''}">Selbst markieren</button>
    </div></div><div id="pracBody"></div>`;
  $$('#pracMode button').forEach((b) => b.addEventListener('click', () => { S.practiceMode = b.dataset.k; renderPracticeView(); }));
  if (S.practiceMode === 'guess') { if (!S.practice) nextPractice(); else renderPractice(); }
  else { if (!S.mark) nextMark(); else renderMark(); }
}

// ---------- Einschätzen: Marke hält / bricht / unklar
function nextPractice() {
  const pool = S.lib.filter(hasFuture);
  S.practice = { snap: pool[Math.floor(Math.random() * pool.length)], guess: null };
  renderPractice();
}

function guessLabels(s) {
  const lw = levelWord(s);
  if (s.state === 'early') {
    const w = s.dir === 'long' ? 'über' : 'unter';
    return { hold: `Kommt zurück ${w} das ${lw}`, break: `Bleibt jenseits des ${lw}s`, unclear: 'Unklar' };
  }
  return { hold: 'Marke hält', break: 'Marke bricht', unclear: 'Unklar' };
}

function renderPractice() {
  const el = $('#pracBody');
  const P = S.practice, s = P.snap;
  const log = store.practiceLog().filter((x) => x.mode === 'guess');
  const cs = seriesOf(s);
  const off = s.decisionAbs - CASE_PRE + 1;
  const pre = cs.slice(off, s.decisionAbs + 1);
  const fut = cs.slice(s.decisionAbs + 1, s.decisionAbs + 1 + HORIZON);
  const revealed = !!P.guess;
  const lab = guessLabels(s);
  const lw = levelWord(s);
  const def = s.state === 'early'
    ? `„Kommt zurück“ heißt: In den nächsten ${HORIZON} Kerzen schließt mindestens eine Kerze wieder ${s.dir === 'long' ? 'über' : 'unter'} der Marke.`
    : `„Hält“ heißt: In den nächsten ${HORIZON} Kerzen schließt keine Kerze ${s.dir === 'long' ? 'unter' : 'über'} dem ${lw}.`;
  const hits = log.filter((x) => x.guess !== 'unclear' && x.guess === x.actual).length;
  const decided = log.filter((x) => x.guess !== 'unclear').length;
  el.innerHTML = `
    <div class="card chart-card">
      <div class="chart-head"><div class="ch-title"><b>${marketOf(s.coin).name}</b><span class="muted"> · ${s.interval} · ${revealed ? fmtDT.format(new Date(s.time)) : 'Datum verdeckt'}</span></div>
      <span class="muted small">${log.length} geübt</span></div>
      <div class="chart-host case" id="practiceChart"></div>
    </div>
    <div class="card">
      <div class="det-head"><span class="det-title">${esc(patternTitle(s))}</span><span class="badge ${s.state === 'confirmed' ? 'ok-b' : 'warn-b'}">${STATE_LABEL[s.state]}</span></div>
      <p class="m-text">${esc(keyFeature(s))}</p>
      ${revealed ? '' : `<p class="hint">Deine Einschätzung am Schluss der letzten Kerze. ${def}</p>
      <div class="choices">
        <button class="choice long" data-g="hold">${lab.hold}</button>
        <button class="choice wait" data-g="unclear">${lab.unclear}</button>
        <button class="choice short" data-g="break">${lab.break}</button>
      </div>`}
    </div>
    <div id="practiceResult"></div>
    <div class="row gap">
      <button class="ghost-btn" id="practiceNext">${revealed ? 'Nächster Fall' : 'Überspringen'}</button>
      ${revealed ? '<button class="ghost-btn" id="practiceOpen">Merken / Plan testen</button>' : ''}
    </div>
    ${log.length ? `<p class="hint">Bisher ${log.length} Einschätzungen · ${decided ? `${hits} von ${decided} festgelegten trafen zu` : 'noch keine festgelegt'} · ${log.filter((x) => x.guess === 'unclear').length}× unklar</p>` : ''}
  `;
  practiceChart?.destroy();
  practiceChart = new CandleChart($('#practiceChart'));
  practiceChart.set({
    candles: pre.concat(fut), slots: CASE_PRE + HORIZON, decision: CASE_PRE - 1, hideAfter: revealed ? null : CASE_PRE - 1,
    levels: [{ price: s.level, label: levelWord(s), fromIdx: Math.max(0, s.levelAbs - off) }],
    marks: eventMarks(s.eventsAbs || [{ kind: 'break', idx: s.eventAbs }], off, s.dir),
  });
  $$('.choice', el).forEach((b) => b.addEventListener('click', () => {
    const o = outcomeOf(s);
    P.guess = b.dataset.g; P.o = o;
    store.addPractice({ mode: 'guess', id: s.id, guess: P.guess, actual: o.levelHeld ? 'hold' : 'break', at: Date.now() });
    store.markRevealed(s.id);
    renderPractice();
  }));
  $('#practiceNext').addEventListener('click', nextPractice);
  $('#practiceOpen')?.addEventListener('click', () => openCase(s, { context: 'übung', label: 'Übungsfall' }));
  if (revealed) $('#practiceResult').innerHTML = practiceResultHtml();
}

function practiceResultHtml() {
  const P = S.practice, s = P.snap, o = P.o;
  const lab = guessLabels(s);
  const actual = o.levelHeld ? 'hold' : 'break';
  const match = P.guess === 'unclear' ? 'neutral' : P.guess === actual ? 'same' : 'other';
  return `<div class="card outcome" id="guessResult">
    <div class="vs">
      <div><span class="muted small">Deine Einschätzung</span><b>${lab[P.guess]}</b></div>
      <div><span class="muted small">Tatsächlicher Verlauf</span><b>${levelOutcome(s, o)}</b></div>
    </div>
    <p class="vs-note ${match}">${match === 'same' ? 'Deine Einschätzung passt zum Verlauf.' : match === 'other' ? 'Der Verlauf war anders als eingeschätzt.' : 'Du hast dich nicht festgelegt – auch das ist eine gültige Entscheidung.'}</p>
    <div class="kv">
      <span>Größte Gegenbewegung</span><b class="num neg">${fmtPct(-o.mae)}</b>
      <span>Bester Punkt in Musterrichtung</span><b class="num pos">${fmtPct(o.mfe)} <span class="muted">nach ${o.mfeBar} K.</span></b>
      <span>Nach ${kerzen(o.bars)}</span><b class="num">${fmtPct(o.finalPct)}</b>
    </div>
    <p class="hint">Ein einzelner Fall sagt wenig. Prüfe: Welches sichtbare Detail hätte dich zu einer anderen Einschätzung gebracht?</p></div>`;
}

// ---------- Selbst markieren
function nextMark() {
  const pool = S.lib.filter((s) => s.decisionAbs > 220);
  for (let tries = 0; tries < 50; tries++) {
    const snap = pool[Math.floor(Math.random() * pool.length)];
    const cs = seriesOf(snap);
    const extra = Math.floor(Math.random() * 4); // manchmal ein paar Kerzen mehr: Bestätigung kann schon hinter dir liegen
    for (const v of [snap.decisionAbs + extra, snap.decisionAbs]) {
      if (v >= cs.length) continue;
      const off = v - PARAMS.window + 1;
      const d = detect(cs.slice(off, v + 1)).find((x) => x.family === snap.family && x.dir === snap.dir && off + x.eventIdx === snap.eventAbs);
      if (!d) continue;
      S.mark = {
        snap, v, cs, step: 'level', userLevel: null, userCandle: undefined, done: false,
        det: { ...d, absLevel: off + d.levelIdx, eventsAbs: d.events.map((e) => ({ kind: e.kind, idx: off + e.idx })), confirmAbs: d.confirmIdx >= 0 ? off + d.confirmIdx : null, off },
      };
      renderMark();
      return;
    }
  }
}

function renderMark() {
  const el = $('#pracBody');
  const M = S.mark, s = M.snap, d = M.det;
  const off = M.v - CASE_PRE + 1;
  const vis = M.cs.slice(off, M.v + 1);
  const lw = levelWord(d);
  const stepTxt = M.done ? '' : M.step === 'level'
    ? `<b>1.</b> Tippe auf die Preislinie (das ${lw}), die bei diesem Muster getestet wird. Die Linie rastet an nahen Dochten ein.`
    : `<b>2.</b> Tippe auf die <b>erste Kerze</b>, bei deren Schluss du das Muster für bestätigt hältst – oder wähle „Noch keine Bestätigung“.`;
  el.innerHTML = `
    <div class="card chart-card">
      <div class="chart-head"><div class="ch-title"><b>${marketOf(s.coin).name}</b><span class="muted"> · ${s.interval} · ${M.done ? fmtDT.format(new Date(M.cs[M.v][0])) : 'Datum verdeckt'}</span></div></div>
      <div class="chart-host case" id="markChart"></div>
    </div>
    <div class="card">
      <div class="det-head"><span class="det-title">Gesucht: ${esc(FAMILIES[d.family].name)}</span><span class="badge muted-b">${d.dir === 'long' ? 'Long-Seite' : 'Short-Seite'}</span></div>
      ${M.done ? '' : `<p class="m-text step">${stepTxt}</p>
      <div class="kv mark-kv">
        <span>Deine Marke</span><b class="num">${M.userLevel ? fmtPrice(M.userLevel) : '–'}</b>
        <span>Deine Bestätigung</span><b>${M.userCandle === undefined ? '–' : M.userCandle === null ? 'noch keine' : fmtDM.format(new Date(M.cs[M.userCandle][0]))}</b>
      </div>
      <div class="row gap">
        ${M.step === 'level' ? `<button class="primary-btn" id="markNext" ${M.userLevel ? '' : 'disabled'}>Weiter</button>`
          : `<button class="ghost-btn" id="markNone">Noch keine Bestätigung</button><button class="primary-btn" id="markSolve" ${M.userCandle === undefined ? 'disabled' : ''}>Auflösen</button>`}
        ${M.step === 'candle' ? '<button class="ghost-btn" id="markBack">Zurück</button>' : ''}
      </div>
      <details class="why"><summary>Regel ansehen</summary><ol class="rule-list">${FAMILIES[d.family].rule.long.map((r) => `<li>${esc(r)}</li>`).join('')}</ol><p class="hint">Für die Short-Seite gespiegelt.</p></details>`}
    </div>
    <div id="markResult"></div>
    <div class="row gap"><button class="ghost-btn" id="markSkip">${M.done ? 'Nächster Fall' : 'Anderer Fall'}</button></div>`;

  const chart = new CandleChart($('#markChart'), { onTap: (hit) => markTap(hit, chart, vis, off) });
  practiceChart?.destroy(); practiceChart = chart;
  const levels = [], marks = [], highlights = [];
  if (M.userLevel) levels.push({ price: M.userLevel, label: 'Deine Marke', color: '--user', solid: true, width: 1.5 });
  if (M.userCandle != null) highlights.push({ idx: M.userCandle - off, color: '--user-shade' });
  if (M.done) {
    levels.push({ price: d.level, label: `Docht: ${levelInfo(d, M.cs).name}`, fromIdx: Math.max(0, d.absLevel - off), width: 1.5, below: M.userLevel && Math.abs(M.userLevel - d.level) / d.atr < 0.4 });
    marks.push(...eventMarks(d.eventsAbs, off, d.dir));
    if (d.confirmAbs != null) highlights.push({ idx: d.confirmAbs - off, color: '--shade-strong' });
  }
  chart.set({ candles: vis, slots: CASE_PRE + 2, levels, marks, highlights });

  $('#markSkip').addEventListener('click', nextMark);
  $('#markNext')?.addEventListener('click', () => { M.step = 'candle'; renderMark(); });
  $('#markBack')?.addEventListener('click', () => { M.step = 'level'; renderMark(); });
  $('#markNone')?.addEventListener('click', () => { M.userCandle = null; renderMark(); });
  $('#markSolve')?.addEventListener('click', () => { M.done = true; renderMark(); });
  if (M.done) $('#markResult').innerHTML = markResultHtml();
}

function markTap(hit, chart, vis, off) {
  const M = S.mark;
  if (M.done) return;
  if (M.step === 'level') {
    // An nahen Dochten einrasten (Tief oder Hoch einer Kerze in der Nähe, max. 10 px)
    let best = null;
    for (let k = Math.max(0, hit.idx - 8); k <= Math.min(vis.length - 1, hit.idx + 8); k++) {
      for (const p of [vis[k][3], vis[k][2]]) {
        const dy = Math.abs(chart.yOf(p) - hit.py);
        if (dy <= 10 && (!best || dy < best.dy)) best = { p, dy };
      }
    }
    M.userLevel = best ? best.p : hit.price;
  } else {
    if (hit.idx < 0 || hit.idx >= vis.length) return;
    M.userCandle = off + hit.idx;
  }
  renderMark();
}

/** Vergleich der eigenen Markierung mit der hinterlegten Regel – beschreibend, ohne pauschales „falsch“. */
function markFeedback(M) {
  const d = M.det, cs = M.cs, A = d.atr;
  const lw = levelWord(d);
  const isLow = lw === 'Tief';
  const beyond = d.dir === 'long' ? 'über' : 'unter';
  const out = { level: '', conf: '', headline: [] };

  // --- Marke
  const diffAtr = Math.abs(M.userLevel - d.level) / A;
  if (diffAtr <= 0.25) {
    out.level = `Gleiche Marke wie Docht: ${levelInfo(d, cs).name} bei ${fmtPrice(d.level)} (Abweichung ${num(diffAtr)} ATR).`;
    out.headline.push('Gleiche Marke erkannt');
  } else {
    // Gibt es eine andere frühere Wendemarke nahe deiner Linie?
    const win = cs.slice(d.off, M.v + 1);
    const piv = (isLow ? pivotLows(win) : pivotLows(mirror(win)).map((p) => ({ ...p, price: -p.price })))
      .map((p) => ({ ...p, abs: d.off + p.idx }));
    const near = piv.filter((p) => Math.abs(p.price - M.userLevel) / A <= 0.25).sort((a, b) => Math.abs(a.price - M.userLevel) - Math.abs(b.price - M.userLevel))[0];
    const ev = d.eventsAbs[0].idx;
    if (near) {
      const reasons = [];
      if (near.knownAt + d.off >= ev) reasons.push('es war beim Ereignis noch nicht als Wendepunkt bestätigt (dafür braucht es 4 Kerzen danach)');
      const evExt = isLow ? cs[ev][3] : cs[ev][2];
      if (d.family === 'sweep' && (isLow ? evExt >= near.price : evExt <= near.price)) reasons.push(`der Docht des Bruchs ging nicht ${isLow ? 'darunter' : 'darüber'}`);
      let used = false;
      for (let j = near.abs + 1; j < ev; j++) if (isLow ? cs[j][3] < near.price - 0.05 * A : cs[j][2] > near.price + 0.05 * A) { used = true; break; }
      if (used) reasons.push('es wurde schon vor dem Ereignis verletzt und gilt nach der Regel als verbraucht');
      if (!reasons.length && near.abs > d.absLevel) reasons.push(`unter mehreren gültigen Marken nimmt die Regel die älteste – hier das ${lw} vom ${fmtDM.format(new Date(cs[d.absLevel][0]))}`);
      out.level = `Du hast das ${lw} vom ${fmtDM.format(new Date(cs[near.abs][0]))} bei ${fmtPrice(near.price)} gewählt – eine plausible Marke. Docht nimmt ${fmtPrice(d.level)}, weil ${reasons.join('; ') || 'die Regel eine andere Marke vorgibt'}.`;
      out.headline.push('Andere plausible Marke');
    } else {
      out.level = `Deine Linie bei ${fmtPrice(M.userLevel)} liegt ${num(diffAtr)} ATR von Dochts Marke (${fmtPrice(d.level)}) entfernt und auf keinem früheren Wendepunkt. Die Regel nutzt nur frühere ${lw}s (tiefstes Tief bzw. höchstes Hoch der 20 Kerzen davor).`;
      out.headline.push(`Marke ${num(diffAtr)} ATR entfernt`);
    }
  }

  // --- Bestätigung
  const need = fmtPrice(d.needPrice);
  const dc = d.confirmAbs;
  const uc = M.userCandle;
  if (uc === null && dc == null) { out.conf = `Auch laut Regel noch keine Bestätigung. Nötig wäre ein Schluss ${beyond} ${need} (${needText(d)}).`; out.headline.push('Bestätigung gleich eingeschätzt (noch offen)'); }
  else if (uc === null) { out.conf = `Laut Regel war das Muster schon bestätigt: Die Kerze vom ${fmtDM.format(new Date(cs[dc][0]))} schloss bei ${fmtPrice(cs[dc][4])}, also ${beyond} ${need}.`; out.headline.push('Bestätigung übersehen'); }
  else if (dc == null) { out.conf = `Laut Regel noch nicht bestätigt. Deine Kerze schloss bei ${fmtPrice(cs[uc][4])}; nötig ist ein Schluss ${beyond} ${need} (${needText(d)}).`; out.headline.push('Bestätigung früher gesehen als die Regel'); }
  else {
    const diff = uc - dc;
    if (diff === 0) { out.conf = `Gleiche Bestätigungskerze: Schluss bei ${fmtPrice(cs[dc][4])}, ${beyond} ${need}.`; out.headline.push('gleiche Bestätigungskerze'); }
    else if (diff < 0) { out.conf = `Du hast die Bestätigung ${kerzen(-diff)} früher gewählt. Deine Kerze schloss bei ${fmtPrice(cs[uc][4])}; die Regel verlangt einen Schluss ${beyond} ${need} (${needText(d)}). Das passierte erst am ${fmtDM.format(new Date(cs[dc][0]))}.`; out.headline.push(`Bestätigung ${kerzen(-diff)} früher gewählt`); }
    else { out.conf = `Du hast die Bestätigung ${kerzen(diff)} später gewählt. Die Regel war schon beim Schluss der Kerze vom ${fmtDM.format(new Date(cs[dc][0]))} erfüllt (Schluss ${fmtPrice(cs[dc][4])} ${beyond} ${need}).`; out.headline.push(`Bestätigung ${kerzen(diff)} später gewählt`); }
  }
  return out;
}

function markResultHtml() {
  const M = S.mark, fb = markFeedback(M);
  const head = fb.headline.join(', ');
  if (!M.logged) { store.addPractice({ mode: 'mark', id: M.snap.id, headline: head, at: Date.now() }); M.logged = true; }
  return `<div class="card outcome" id="markFeedback">
    <h4 class="card-h">${esc(head.charAt(0).toUpperCase() + head.slice(1))}</h4>
    <div class="fb"><span class="m-k same">Marke</span><p>${esc(fb.level)}</p></div>
    <div class="fb"><span class="m-k diff">Bestätigung</span><p>${esc(fb.conf)}</p></div>
    <p class="hint">Docht wendet eine feste Regel an. Wenn du eine andere Marke oder Kerze gewählt hast, ist das kein Fehler – es zeigt dir, wo deine Lesart von der Regel abweicht.</p>
  </div>`;
}

// ================================================================ GEMERKT
function renderSaved() {
  const el = $('#view-saved');
  const favs = store.favorites();
  if (!favs.length) { el.innerHTML = `<div class="card note empty">Noch nichts gemerkt. Öffne einen Fall und tippe auf den Stern.</div>`; return; }
  if (!S.lib) { el.innerHTML = `<div class="card note pulse">Fallsammlung wird aufgebaut …</div>`; return; }
  el.innerHTML = `<div class="section-h"><h3>Gemerkt</h3><span class="muted small">nur in diesem Browser gespeichert</span></div>
    <div class="list">${favs.map((f) => {
      const s = S.byId.get(f.caseId);
      if (!s) return `<div class="row-item">Fall nicht mehr in der Sammlung (${esc(f.caseId)})</div>`;
      const plans = store.plansFor(f.caseId).length;
      return `<div class="fav-item" data-id="${esc(f.caseId)}">
        <button class="row-item" data-open="${esc(f.caseId)}">
          <span class="ri-date num">${fmtD.format(new Date(s.time))}</span>
          <span class="ri-main"><b>${esc(patternTitle(s))}</b><span class="muted">${s.coin} · ${s.interval} · ${STATE_LABEL[s.state]} · aus ${esc(f.context || '–')}${plans ? ` · ${plans} Plan-Versuch${plans > 1 ? 'e' : ''}` : ''}</span></span>
        </button>
        <div class="fav-note"><input value="${esc(f.note)}" placeholder="Notiz hinzufügen" maxlength="280" data-note="${esc(f.caseId)}"><button class="icon-btn" data-del="${esc(f.caseId)}" title="Entfernen" aria-label="Entfernen"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button></div>
      </div>`;
    }).join('')}</div>`;
  $$('[data-open]', el).forEach((b) => b.addEventListener('click', () => openCase(S.byId.get(b.dataset.open), { context: 'gemerkt', label: 'Gemerkt' })));
  $$('[data-note]', el).forEach((i) => i.addEventListener('change', () => { store.updateNote(i.dataset.note, i.value); toast('Notiz gespeichert'); }));
  $$('[data-del]', el).forEach((b) => b.addEventListener('click', () => { store.removeFavorite(b.dataset.del); renderSaved(); }));
}

// ---------------------------------------------------------------- Toast
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

// ---------------------------------------------------------------- Start
// Nur für automatische Tests: lesender Zugriff auf Zustand, Charts und Daten
window.__docht = { state: S, charts: () => sheetCharts, dataset: DATASET, renderMatches, practiceChart: () => practiceChart, chat: __chatState, historyFor };

let ctxCache = { at: 0, coin: null, px: null };
initChat({
  getChart: () => ({ coin: S.coin, interval: S.interval, closed: S.closed, dets: S.dets, sel: S.sel, matches: S.matches, source: S.live?.source }),
  setCoin: async (coin) => { if (S.coin === coin) return; S.coin = coin; store.setPrefs({ coin }); syncSeg(); await refreshLive(); },
  // aktueller Kurs: laufende Kerze des Charts, sonst Markpreis von Hyperliquid, sonst letzter mitgelieferter Schluss
  priceOf: async (coin) => {
    if (S.live && S.coin === coin) return S.live.candles[S.live.candles.length - 1][4];
    if (ctxCache.coin === coin && Date.now() - ctxCache.at < 60_000) return ctxCache.px;
    if (!FORCE_OFFLINE) { try { const c = await loadMarketCtx(coin); ctxCache = { at: Date.now(), coin, px: c.markPx }; return c.markPx; } catch { /* offline */ } }
    return DATASET.series[`${coin}_1h`].candles.at(-1)[4];
  },
  maxLevOf,
  bundledCandles: (coin, iv) => DATASET.series[`${coin}_${iv}`].candles,
  levelInfo, compareSentences, names, historyFor,
  isOffline: () => FORCE_OFFLINE,
  // Übungsmodus „Einschätzen“: Kontext des aktuellen Falls (vor dem Aufdecken nur bis zur Entscheidung)
  practiceCtx: () => {
    if (S.view !== 'practice' || S.practiceMode !== 'guess' || !S.practice?.snap) return null;
    const s = S.practice.snap;
    return { snap: s, interval: s.interval, revealed: !!S.practice.guess, candles: seriesOf(s), ivMs: IV_MS[s.interval], decisionAbs: s.decisionAbs, horizon: HORIZON };
  },
  startPick: (cb) => {
    S.picking = cb;
    $('#pickHint').hidden = false;
    liveChart.setTap((hit) => {
      const { cs, dispOff: off } = S.dispView;
      const k = off + hit.idx;
      if (k < 0 || k >= cs.length) return;
      const fn = S.picking; stopPick();
      S.whyMark = { picked: cs[k][0] }; renderLive();
      fn?.({ time: cs[k][0], interval: S.interval });
    });
  },
  stopPick: () => stopPick(),
  markMove: (mv) => { S.whyMark = mv; if (S.live) renderLive(); },
});
function stopPick() { S.picking = null; $('#pickHint').hidden = true; liveChart.setTap(null); }
$('#pickCancel').addEventListener('click', () => stopPick());
if (location.hash === '#mic') micPermissionPage();
// Web-App (iPad/Safari): Offline-Speicher registrieren – nicht in der Erweiterung und nicht bei lokalen Tests
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Service Worker', e));
syncSeg();
refreshLive();
setInterval(() => { if (!document.hidden && S.view === 'live' && sheet.hidden) refreshLive(); }, 60_000);
// LIVE: Kurs und 1-Minuten-Kerzen alle 15 s nachladen (leicht, ohne Neuauswertung)
async function refreshTick() {
  if (!S.liveMode || !S.live || FORCE_OFFLINE || document.body.dataset.loading) return;
  const coin = S.coin;
  const [a] = await Promise.allSettled([loadLive(coin, '1m', { bars: 100 }), loadFx()]);
  if (a.status !== 'fulfilled' || !S.liveMode || S.coin !== coin) return;
  S.tick = { ...a.value, coin };
  if (!S.picking) renderLive();
}
setInterval(() => { if (!document.hidden && S.view === 'live' && sheet.hidden) refreshTick(); }, 15_000);
