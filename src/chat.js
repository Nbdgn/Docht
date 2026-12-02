import { FX, cur, fromDisp, TZ } from './fx.js';
// Kompakter Chat unten im Seitenbereich: Text oder Diktat, Antworten aus geprüften Rechnungen.
// Sprachverständnis: nlu.js (regelbasiert). Zahlen: rules.js, history.js. Keine externe KI.
import { parseMessage, checkPrice } from './nlu.js';
import { RULE_DEFS, RULE_PRIORITY, defaultRules, positionCalc, evaluateRules, trend4h, missingText, notionalOf } from './rules.js';
import { historyText, STANDARD_PLAN } from './history.js';
import { patternTitle, levelWord, STATE_LABEL, EVENT_LABEL, mergeEvents } from './patterns.js';
import { IV_MS } from './library.js';
import { loadLive } from './data.js';
import { fmtPrice } from './chart.js';
import * as store from './store.js';
import { analyzeWhy, whyHtml, followUp } from './why.js';
import { extractClaim } from './explain.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 2) => x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (x, ccy = '€', sign = false) => (sign && x > 0 ? '+' : x < 0 ? '−' : '') + num(Math.abs(x)) + (ccy === 'USDC' ? ' USDC' : ' €');
const pct = (x, d = 2) => (x > 0 ? '+' : x < 0 ? '−' : '') + num(Math.abs(x * 100), d) + ' %';
const fmtT = (ms) => new Date(ms).toLocaleString('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const kerzen = (n) => `${n} ${n === 1 ? 'Kerze' : 'Kerzen'}`;

let api;          // vom Hauptmodul: Chart-Zustand und Hilfen
const C = {       // Gesprächszustand (bleibt beim Einklappen erhalten)
  open: false, msgs: [], pos: {}, undo: [], pendingVariant: null, pendingAsk: null, lastIntent: null, logged: false,
  why: null, // zuletzt erklärte Bewegung (für Rückfragen)
};
let rules = store.loadRules(defaultRules());
const fourH = new Map(); // Coin -> {at, candles}

// ------------------------------------------------------------------ Aufbau
export function initChat(a) {
  api = a;
  const root = document.createElement('div');
  root.innerHTML = `
    <button class="chat-fab" id="chatFab" aria-label="Chat mit Docht öffnen" title="Chat mit Docht">
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.6a.5.5 0 0 1-.8-.4V16h-.5A2.5 2.5 0 0 1 2 13.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" transform="translate(1 0)"/><circle cx="9" cy="9.5" r="1.1" fill="currentColor"/><circle cx="13" cy="9.5" r="1.1" fill="currentColor"/><circle cx="17" cy="9.5" r="1.1" fill="currentColor"/></svg>
      <span class="chat-dot" id="chatDot" hidden></span>
    </button>
    <section class="chat" id="chat" hidden aria-label="Chat mit Docht">
      <header class="chat-top">
        <b>Docht</b>
        <button class="chat-link" id="chatRulesBtn" type="button">Regeln</button>
        <button class="icon-btn" id="chatMin" type="button" aria-label="Chat einklappen" title="Einklappen"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </header>
      <div class="chat-rules" id="chatRules" hidden></div>
      <div class="chat-log" id="chatLog" role="log" aria-live="polite"></div>
      <div class="chat-dictate" id="chatDictate" hidden></div>
      <div class="chat-ctx" id="chatCtx"></div>
      <form class="chat-input" id="chatForm" autocomplete="off">
        <input id="chatText" type="text" enterkeyhint="send" placeholder="Frag Docht … z. B. „Prüf meinen BTC-Long“" aria-label="Nachricht an Docht">
        <button class="icon-btn mic" id="chatMic" type="button" aria-label="Diktat starten" title="Diktat (Deutsch)"><svg viewBox="0 0 24 24" width="19" height="19"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
        <button class="icon-btn send" id="chatSend" type="submit" aria-label="Senden"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M4 12l15-7-6 15-2-6-7-2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></button>
      </form>
    </section>`;
  document.body.append(...root.children);
  $('#chatFab').addEventListener('click', () => setOpen(true));
  $('#chatMin').addEventListener('click', () => setOpen(false));
  $('#chatRulesBtn').addEventListener('click', () => toggleRules());
  $('#chatForm').addEventListener('submit', (e) => { e.preventDefault(); const t = $('#chatText').value.trim(); if (!t) return; $('#chatText').value = ''; send(t, 'text'); });
  $('#chatLog').addEventListener('click', onLogClick);
  initSpeech();
  if (!C.msgs.length) say(introHtml());
  refreshContext();
}

function setOpen(open) {
  C.open = open;
  $('#chat').hidden = !open;
  $('#chatFab').hidden = open;
  document.body.classList.toggle('chat-open', open);
  if (open) {
    // Chart soll beim Chatten sichtbar bleiben: liegt er oberhalb des Bildausschnitts, dorthin scrollen
    const chart = document.querySelector('#liveChart');
    if (chart && document.querySelector('#view-live.on') && chart.getBoundingClientRect().top < 0) window.scrollTo({ top: 0, behavior: 'smooth' });
    $('#chatDot').hidden = true; refreshContext(); scrollLog(); setTimeout(() => $('#chatText').focus({ preventScroll: true }), 50); }
  else stopRecording(true);
}

/** Vom Hauptmodul aufgerufen, wenn sich Coin/Zeitraum/Chart ändern. */
export function refreshContext() {
  if (!api || !$('#chatCtx')) return;
  const ch = api.getChart();
  const p = C.pos;
  const posTxt = !p.dir && !p.entry && !notionalOf(p) ? 'keine Position'
    : `${p.status === 'open' ? 'offene Position' : p.status === 'planned' ? 'Einstieg geplant' : 'Position'}${p.dir ? ` (${p.dir === 'long' ? 'Long' : 'Short'})` : ''}`;
  const coinNote = p.coin && p.coin !== ch.coin ? ` · <span class="warn-t">Position ${p.coin}, Chart ${ch.coin}</span>` : '';
  $('#chatCtx').innerHTML = `<span>${ch.coin} · ${ch.interval}${ch.source === 'bundled' ? ' · offline' : ''} · ${posTxt}</span>${coinNote}`;
}

// ------------------------------------------------------------------ Nachrichten
function say(html, { who = 'docht' } = {}) {
  C.msgs.push({ who, html });
  const el = document.createElement('div');
  el.className = `msg ${who}`;
  el.innerHTML = html;
  $('#chatLog').appendChild(el);
  scrollLog();
  if (!C.open && who === 'docht') $('#chatDot').hidden = false;
  return el;
}
function scrollLog() { const l = $('#chatLog'); if (l) l.scrollTop = l.scrollHeight; }

function introHtml() {
  return `<p><b>Hallo, ich prüfe deine Trades gegen deine Regeln.</b> Sag z. B. „Prüf meinen BTC-Long, 5 € Margin, 20er-Hebel“ oder „Wie lief dieses Muster bisher?“.</p>
    ${rules.confirmed ? '' : `<p class="muted">Deine Regeln sind noch nicht festgelegt – bis dahin prüfe ich mit Vorschlägen. <button class="chip-btn" data-act="rules">Regeln festlegen</button></p>`}`;
}

async function send(text, source) {
  say(esc(text), { who: 'me' });
  try { await handle(text, source); } catch (e) { console.error(e); say(`<p>Da ist etwas schiefgelaufen: ${esc(e.message)}</p>`); }
  refreshContext();
}

// ------------------------------------------------------------------ Verstehen
async function handle(text, source, { forceCoin = null } = {}) {
  const m = parseMessage(text);
  // Preise nennt man in der Anzeigewährung (wie in Phantom) – intern rechnet Docht in USD
  // Einheit: ausdrücklich „Dollar“/„Euro“ (gilt dann für alle Preise der Nachricht), sonst Anzeigewährung
  for (const o of [m.values, m.variant]) {
    if (!o) continue;
    const PX = ['entry', 'stop', 'target', 'liq'];
    const msgUnit = PX.map((k) => o[k]?.unit).find(Boolean);
    for (const k of PX) {
      if (!(o[k]?.value > 0)) continue;
      const u = o[k].unit || msgUnit || '';
      o[k].value = /usd|dollar/.test(u) ? o[k].value : /eur/.test(u) ? o[k].value * FX.rate : fromDisp(o[k].value);
    }
  }
  const ch = api.getChart();

  // „Warum bewegt sich der Kurs?“ – ändert nie die Positionsdaten; anderer Coin wird direkt analysiert
  const WHY = ['why', 'whyTiming', 'whyOther', 'whySource', 'whyPick', 'whySqueeze'];
  if (WHY.some((i) => m.intents.has(i)) && !m.intents.has('check')) return handleWhy(text, m, forceCoin);

  // Coin-Zuordnung klären, wenn die Nachricht einen anderen Coin nennt als der Chart
  const mentioned = forceCoin || m.coin;
  if (!forceCoin && m.coin && m.coin !== ch.coin && m.coin !== C.pos.coin) {
    C.pendingAsk = { text, source };
    say(`<p>Im Chart ist gerade <b>${ch.coin}</b> offen. Meinst du <b>${m.coin}</b>?</p>
      <div class="chips-row"><button class="chip-btn" data-act="coin-switch" data-coin="${m.coin}">Chart auf ${m.coin} wechseln</button><button class="chip-btn" data-act="coin-stay" data-coin="${ch.coin}">Nein, ${ch.coin}</button></div>`);
    return;
  }

  if (m.intents.has('reset')) {
    C.pos = {}; C.pendingVariant = null; C.logged = false;
    say(`<p>${m.closed ? 'Alles klar, Position als geschlossen notiert.' : 'Position zurückgesetzt.'} Ich habe keine Positionsdaten mehr gespeichert.</p>`);
    return;
  }
  if (m.intents.has('apply')) {
    if (!C.pendingVariant) { say('<p>Es gibt gerade keine Variante zum Übernehmen.</p>'); return; }
    applyVariant(); return;
  }

  // Werte übernehmen (mit Plausibilitätsprüfung, nie still)
  const applied = await applyValues(m, mentioned || C.pos.coin || ch.coin, source);
  if (applied === 'asked') return;

  let intent = m.variant ? 'whatif'
    : m.intents.has('stats') ? 'stats'
      : m.intents.has('age') ? 'age'
        : m.intents.has('explain') ? 'explain'
          : m.intents.has('help') ? 'help'
            : (m.intents.has('check') || m.intents.has('loss')) ? 'check'
              : applied ? (C.lastIntent && C.lastIntent !== 'help' ? (['stats', 'age', 'explain'].includes(C.lastIntent) ? 'check' : C.lastIntent) : 'check') : null;
  if (!intent) { say(helpHtml(true)); return; }
  C.lastIntent = intent === 'whatif' ? 'check' : intent;
  if (intent === 'whatif') return say(await whatIfHtml(m.variant));
  if (intent === 'stats') return say(statsHtml());
  if (intent === 'age') return say(ageHtml());
  if (intent === 'explain') return say(explainHtml(m.normalized));
  if (intent === 'help') return say(helpHtml());
  return say(await checkHtml(applied));
}

const FIELD_LABEL = { entry: 'Einstieg', stop: 'Stop', target: 'Ziel', liq: 'Liquidation', margin: 'Margin', lev: 'Hebel', notional: 'Positionswert' };

async function applyValues(m, coin, source) {
  const v = m.values;
  const before = JSON.parse(JSON.stringify(C.pos));
  let next = { ...C.pos };
  const changes = [];
  if (m.coin && next.coin && m.coin !== next.coin && (next.entry || next.stop || notionalOf(next))) {
    // anderer Coin: eigene Position, die bisherige bleibt über „Rückgängig“ erreichbar
    changes.push(`neue ${m.coin}-Position (deine ${next.coin}-Angaben sind zurückgestellt)`);
    next = { coin: m.coin };
    C.logged = false;
  } else if (coin && (m.coin || !next.coin)) { if (next.coin !== coin) changes.push(`Coin ${coin}`); next.coin = coin; }
  if (m.dir && next.dir !== m.dir) { next.dir = m.dir; changes.push(m.dir === 'long' ? 'Long' : 'Short'); }
  if (m.status && next.status !== m.status) { next.status = m.status; changes.push(m.status === 'open' ? 'Position offen' : 'Einstieg geplant'); }
  const ref = await api.priceOf(next.coin || coin);
  const bad = [];
  for (const k of ['entry', 'stop', 'target', 'liq']) {
    if (!v[k]) continue;
    const chk = checkPrice(v[k].value, ref);
    if (!chk.ok) { bad.push({ k, value: v[k].value, suggestion: chk.suggestion }); continue; }
    next[k] = v[k].value; changes.push(`${FIELD_LABEL[k]} ${fmtPrice(v[k].value)} ${cur()}`);
  }
  if (v.margin) {
    next.margin = v.margin.value; next.notional = null;
    next.ccy = /usd/.test(v.margin.unit || '') || v.margin.unit === 'dollar' ? 'USDC' : '€';
    changes.push(`Margin ${money(next.margin, next.ccy)}`);
  }
  if (v.notional) { next.notional = v.notional.value; next.ccy = /usd|dollar/.test(v.notional.unit || '') ? 'USDC' : (next.ccy || '€'); changes.push(`Positionswert ${money(next.notional, next.ccy)}`); }
  if (v.lev) {
    const maxLev = api.maxLevOf(next.coin || coin);
    if (v.lev.value > maxLev || v.lev.value < 1) bad.push({ k: 'lev', value: v.lev.value, note: `Hyperliquid erlaubt bei ${next.coin || coin} höchstens ${maxLev}×.` });
    else { next.lev = v.lev.value; next.notional = v.margin ? null : next.notional; changes.push(`Hebel ${v.lev.value}×`); }
  }
  if (v.entryTime) { next.entryTime = v.entryTime; changes.push(`Einstiegszeit ${fmtT(v.entryTime)}`); if (!next.status) next.status = 'open'; }

  if (bad.length) {
    // Unplausible Werte nie still übernehmen – nachfragen
    C.pendingFix = bad.filter((b) => b.suggestion);
    say(`<p><b>Das habe ich nicht übernommen:</b></p><ul>${bad.map((b) => b.k === 'lev'
      ? `<li>Hebel ${esc(b.value)}× – ${esc(b.note)}</li>`
      : `<li>${FIELD_LABEL[b.k]} ${fmtPrice(b.value)} ${cur()} liegt weit vom aktuellen ${esc(next.coin || coin)}-Kurs (≈ ${fmtPrice(ref)} ${cur()}) entfernt.${b.suggestion ? ` Meintest du <b>${fmtPrice(b.suggestion)} ${cur()}</b>?` : ''}</li>`).join('')}</ul>
      ${C.pendingFix.length ? `<div class="chips-row">${C.pendingFix.map((b, i) => `<button class="chip-btn" data-act="fix" data-i="${i}">${FIELD_LABEL[b.k]} ${fmtPrice(b.suggestion)} ${cur()} übernehmen</button>`).join('')}</div>` : ''}
      ${source === 'voice' ? '<p class="muted small">Bei Diktat verrutschen manchmal Tausenderpunkte. Prüfe die Zahl im Text.</p>' : ''}`);
  }
  if (!changes.length) return bad.length ? 'asked' : false;
  C.undo.push(before);
  C.pos = next;
  say(`<p class="echo">Übernommen${source === 'voice' ? ' (aus Diktat)' : ''}: ${changes.map(esc).join(' · ')} <button class="chip-btn ghost" data-act="undo">Rückgängig</button></p>`);
  refreshContext();
  return true;
}

function onLogClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'undo') {
    if (C.undo.length) { C.pos = C.undo.pop(); say('<p class="echo">Rückgängig gemacht. Deine Position steht wieder wie vorher.</p>'); refreshContext(); }
  } else if (act === 'rules') toggleRules(true);
  else if (act === 'coin-switch' || act === 'coin-stay') {
    const pend = C.pendingAsk; C.pendingAsk = null;
    $$('[data-act^="coin-"]').forEach((x) => { x.disabled = true; });
    const go = async () => {
      if (act === 'coin-switch') await api.setCoin(b.dataset.coin);
      if (pend) { await handle(pend.text, pend.source, { forceCoin: b.dataset.coin }); refreshContext(); }
    };
    go();
  } else if (act === 'apply-variant') applyVariant();
  else if (act === 'pick-cancel') { api.stopPick(); b.disabled = true; say('<p class="echo">Auswahl abgebrochen.</p>'); }
  else if (act === 'log-trade') {
    store.logTrade({ coin: C.pos.coin, dir: C.pos.dir, entry: C.pos.entry, at: C.pos.entryTime || Date.now() });
    C.logged = true; b.disabled = true;
    say(`<p class="echo">Als Trade für heute erfasst. Heute erfasst: ${store.tradesOn().length}.</p>`);
  } else if (act === 'ask') { send(b.dataset.text, 'text'); }
  else if (act === 'fix') {
    const f = C.pendingFix?.[+b.dataset.i]; if (!f) return;
    C.undo.push(JSON.parse(JSON.stringify(C.pos)));
    C.pos[f.k] = f.suggestion; b.disabled = true;
    say(`<p class="echo">Übernommen: ${FIELD_LABEL[f.k]} ${fmtPrice(f.suggestion)} ${cur()} <button class="chip-btn ghost" data-act="undo">Rückgängig</button></p>`);
    refreshContext();
  }
}

// ------------------------------------------------------------------ Prüfen
async function trendOf(coin, atTime) {
  let c = fourH.get(coin);
  if (!c || Date.now() - c.at > 10 * 60_000) {
    let candles = null;
    try { const r = await loadLive(coin, '4h', { bars: 140, timeoutMs: 6000 }); candles = r.running ? r.candles.slice(0, -1) : r.candles; } catch { /* offline */ }
    if (!candles) candles = api.bundledCandles(coin, '4h');
    c = { at: Date.now(), candles }; fourH.set(coin, c);
  }
  // Für frühere Zeitpunkte reichen die Live-Kerzen ggf. nicht – dann mitgelieferte Daten ergänzen
  let cs = c.candles;
  if (atTime && atTime < cs[0][0] + 62 * 4 * 3_600_000) cs = api.bundledCandles(coin, '4h');
  return trend4h(cs, atTime ?? Infinity);
}

/** Muster im aktiven Chart für Coin und Richtung der Position. */
function patternFor(pos) {
  const ch = api.getChart();
  if (pos.coin && pos.coin !== ch.coin) return { unavailable: `Der Chart zeigt ${ch.coin}, deine Position ist ${pos.coin}. Wechsle den Chart auf ${pos.coin}, damit ich das Muster prüfen kann.` };
  const d = ch.dets[ch.sel]?.dir === pos.dir ? ch.dets[ch.sel] : ch.dets.find((x) => x.dir === pos.dir);
  if (!d) return { det: null };
  const confirmTime = d.confirmAbs != null ? ch.closed[d.confirmAbs][0] + IV_MS[ch.interval] : null;
  return { det: d, info: { dir: d.dir, state: d.state, confirmTime, title: `${patternTitle(d)} (${ch.interval})` } };
}

async function evaluate(pos) {
  const coin = pos.coin || api.getChart().coin;
  const price = await api.priceOf(coin);
  const calc = positionCalc(pos, pos.status === 'open' ? price : null);
  const pat = patternFor(pos);
  const [trendNow, trendAtEntry] = await Promise.all([trendOf(coin), pos.entryTime ? trendOf(coin, pos.entryTime) : null]);
  const results = evaluateRules({
    rules, pos, calc, now: Date.now(), trendNow, trendAtEntry,
    pattern: pat.info || null, patternUnavailable: pat.unavailable || null,
    tradesToday: store.tradesOn().length, posLogged: C.logged, maxLev: api.maxLevOf(coin),
  });
  return { calc, results, pat, price, coin };
}

function verdictOf(pos, calc, results) {
  const isOpen = pos.status === 'open';
  const active = results.filter((r) => r.status !== 'off');
  const fails = RULE_PRIORITY.map((id) => results.find((r) => r.id === id && r.status === 'fail')).filter(Boolean);
  const opens = active.filter((r) => r.status === 'open');
  if (calc.missing.length) return { tone: 'open', text: `Für die Prüfung ${calc.missing.length > 1 ? 'fehlen' : 'fehlt'} ${missingText(calc.missing)}` };
  if (fails.length) {
    const f = fails[0];
    const head = {
      liq: /hinter der Liquidation/.test(f.text) ? 'Dein Stop liegt hinter der Liquidation' : 'Zu wenig Abstand zwischen Stop und Liquidation',
      maxRisk: calc.wrongSide ? 'Dein Stop liegt auf der falschen Seite' : `Dein ${isOpen ? 'Trade' : 'Plan'} überschreitet dein Risikolimit um ${money(f.over, pos.ccy)}`,
      pattern: isOpen ? 'Einstieg ohne vorher bestätigtes Muster' : 'Abwarten – Bestätigung fehlt',
      events: 'Sperrfenster: kein Einstieg jetzt',
      trend: 'Gegen den 4h-Trend',
      maxFeeR: 'Gebühren zu hoch im Verhältnis zum Risiko',
      daily: 'Tageslimit erreicht',
    }[f.id];
    return { tone: 'bad', text: head, fails, opens };
  }
  if (opens.length) return { tone: 'open', text: `Keine aktive Regel verletzt – ${opens.length} ${opens.length === 1 ? 'Punkt ist' : 'Punkte sind'} offen`, fails, opens };
  return { tone: 'ok', text: `${isOpen ? 'Dein Trade' : 'Dein Plan'} erfüllt deine aktiven Regeln (${active.length} von ${active.length})`, fails, opens };
}

const STATUS_ICON = { ok: '✓', fail: '✕', open: '?', off: '–' };
function rulesListHtml(results) {
  const act = results.filter((r) => r.status !== 'off');
  const cnt = (s) => act.filter((r) => r.status === s).length;
  return `<details class="ans-block"><summary>Deine Regeln · ${cnt('ok')} erfüllt · ${cnt('fail')} verletzt · ${cnt('open')} offen</summary>
    <ul class="rule-res">${results.map((r) => `<li class="rs-${r.status}"><span class="ri">${STATUS_ICON[r.status]}</span><span><b>${esc(r.label)}</b> ${r.status === 'off' ? '<span class="muted">nicht aktiv</span>' : r.status === 'open' ? '<span class="muted">offen – </span>' + esc(r.text) : esc(r.text)}</span></li>`).join('')}</ul>
    ${rules.confirmed ? '' : '<p class="muted small">Geprüft mit Regel-Vorschlägen. <button class="chip-btn" data-act="rules">Regeln festlegen</button></p>'}
  </details>`;
}

function histBlockHtml(det, pos, { open = false } = {}) {
  if (!det) return '';
  const h = api.historyFor(det);
  if (!h) return '<div class="ans-block muted small">Historische Bilanz: Fallsammlung wird noch aufgebaut …</div>';
  const t = historyText(h);
  const dev = deviationNotes(det, pos);
  return `<details class="ans-block hist" ${open ? 'open' : ''}><summary>Historische Bilanz · ${esc(patternTitle(det))} · ${esc(STATE_LABEL[det.state])}</summary>
    <p class="hist-line">${esc(t.line)}</p>
    <p class="muted small">${esc(t.period)} · ${esc(t.split)}</p>
    ${dev.length ? `<p class="small"><b>Dein Plan weicht vom getesteten Standardplan ab:</b> ${dev.map(esc).join(' ')}</p>` : ''}
    <p class="muted small">Ein historischer Durchschnitt des Standardplans ist keine Prognose für deine konkrete Position.</p>
  </details>`;
}

/** Wo weicht die eigene Position vom Standardplan ab? */
function deviationNotes(det, pos) {
  if (!pos || (!pos.dir && !pos.entry)) return [];
  const out = [];
  const ch = api.getChart();
  if (pos.dir && pos.dir !== det.dir) out.push(`Das Muster ist ${det.dir === 'long' ? 'Long' : 'Short'}, deine Position ${pos.dir === 'long' ? 'Long' : 'Short'}.`);
  const stdEntry = ch.closed?.at(-1)?.[4];
  const stdStop = det.extreme - (det.dir === 'long' ? 1 : -1) * 0.1 * det.atr;
  if (pos.status === 'open' && pos.entry) out.push(`Du bist bei ${fmtPrice(pos.entry)} ${cur()} eingestiegen, der Standardplan beim Schluss der Entscheidungskerze${stdEntry ? ` (${fmtPrice(stdEntry)} ${cur()})` : ''}.`);
  if (pos.entry && pos.stop && stdEntry) {
    const mine = Math.abs(pos.stop - pos.entry) / pos.entry, std = Math.abs(stdStop - stdEntry) / stdEntry;
    if (Math.abs(mine - std) > 0.001) out.push(`Dein Stop-Abstand ${num(mine * 100)} %, Standard ${num(std * 100)} % (0,1 ATR hinter dem Extrem).`);
  }
  if (pos.target && pos.entry && pos.stop) {
    const rr = Math.abs(pos.target - pos.entry) / Math.abs(pos.entry - pos.stop);
    if (Math.abs(rr - 2) > 0.05) out.push(`Dein Ziel liegt bei ${num(rr, 1)}R statt 2R.`);
  } else if (pos.entry) out.push('Du hast kein Ziel angegeben; der Standardplan nutzt 2R.');
  return out;
}

async function checkHtml(appliedNow) {
  const pos = C.pos;
  const { calc, results, pat } = await evaluate(pos);
  const v = verdictOf(pos, calc, results);
  const ccy = pos.ccy || '€';
  const reasons = [];
  const isOpen = pos.status === 'open';
  if (calc.missing.length) {
    if (calc.notional) reasons.push(`Positionswert: ${money(calc.notional, ccy)}${pos.margin && pos.lev ? ` (${money(pos.margin, ccy)} × ${pos.lev})` : ''}.`);
    const checkable = results.filter((r) => r.status === 'ok' || r.status === 'fail');
    if (checkable.length) reasons.push(`Schon prüfbar: ${checkable.slice(0, 3).map((r) => `${r.label} ${r.status === 'ok' ? '✓' : '✕'}`).join(' · ')}.`);
  } else {
    reasons.push(`Stop-Abstand ${num(calc.stopDist * 100)} % → ${money(calc.priceRisk, ccy)} Kursrisiko + ${money(calc.feeTotal, ccy)} Gebühren (${num(calc.feeRate * 100)} % für Ein- und Ausstieg) = <b>${money(calc.lossAtStop, ccy)}</b> am Stop.`);
    const second = (v.fails || []).find((f) => f.id !== 'maxRisk') || null;
    if (second) reasons.push(esc(second.text));
    else if (isOpen && calc.current) reasons.push(`Vom aktuellen Kurs ${fmtPrice(calc.current)} ${cur()} bis zum Stop: noch ${money(-calc.fromCurrentToStop, ccy, true)}${calc.unrealized > 0 ? ' (dein Buchgewinn geht dabei verloren)' : ''}.`);
    else if ((v.opens || []).length) reasons.push(`Offen: ${v.opens.map((o) => o.label).join(', ')}.`);
  }
  // nächste Prüfung
  let next = '';
  if (calc.missing.length) {
    const ask = [];
    if (!pos.status) ask.push('Bist du schon drin oder planst du den Einstieg?');
    ask.push(`Nenn mir ${missingText(calc.missing, 'acc')}.`);
    next = ask.join(' ');
  } else if (v.fails?.[0]?.id === 'maxRisk') next = 'Prüf eine kleinere Position, z. B. „Und mit halber Größe?“.';
  else if ((v.opens || []).some((o) => o.id === 'liq')) next = 'Sag mir den Liquidationspreis aus Phantom.';
  else if ((v.opens || []).some((o) => ['pattern', 'trend', 'events'].includes(o.id)) && isOpen && !pos.entryTime) next = 'Sag mir deine Einstiegszeit, z. B. „Einstieg um 14:30“.';

  const posBlock = !calc.missing.length && isOpen && calc.current ? `<div class="ans-block pos-block">
      <div><span class="muted">Seit Einstieg</span> <b>${pct(calc.sinceEntryPct)}</b> <span class="muted">(${money(calc.unrealized, ccy, true)})</span></div>
      <div><span class="muted">Gesamt am Stop ab Einstieg</span> <b class="neg">${money(-calc.lossAtStop, ccy, true)}</b> <span class="muted">inkl. Gebühren</span></div>
      <div><span class="muted">Zusätzlich ab jetzt bis Stop</span> <b>${money(-calc.fromCurrentToStop, ccy, true)}</b></div>
      <div><span class="muted">Geplanter Ausstieg</span> Stop ${fmtPrice(pos.stop)} ${cur()}${pos.target ? ` · Ziel ${fmtPrice(pos.target)} ${cur()}` : ' · Ziel offen'}</div>
    </div>` : '';

  const quick = [];
  if (!calc.missing.length && v.fails?.some((f) => f.id === 'maxRisk')) quick.push(['ask', 'Und mit halber Größe?']);
  if (isOpen && !pos.entryTime) quick.push(['ask', 'Einstieg war gerade eben']);
  const logBtn = isOpen && !C.logged && pos.entry ? '<button class="chip-btn" data-act="log-trade">Als heutigen Trade erfassen</button>' : '';
  return `<div class="ans">
    <p class="verdict ${v.tone}">${esc(v.text)}</p>
    ${reasons.length ? `<ul class="reasons">${reasons.slice(0, 2).map((r) => `<li>${r}</li>`).join('')}</ul>` : ''}
    ${next ? `<p class="next">${esc(next)}</p>` : ''}
    ${posBlock}
    ${rulesListHtml(results)}
    ${histBlockHtml(pat.det, pos)}
    ${quick.length || logBtn ? `<div class="chips-row">${quick.map(([a, t]) => `<button class="chip-btn" data-act="${a}" data-text="${esc(t)}">${esc(t)}</button>`).join('')}${logBtn}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------------ Warum bewegt sich der Kurs?
async function handleWhy(text, m, forceCoin) {
  const ch = api.getChart();
  const coin = forceCoin || m.coin || ch.coin;
  const kinds = [['whyTiming', 'timing'], ['whyOther', 'other'], ['whySource', 'source'], ['whySqueeze', 'squeeze']].filter(([i]) => m.intents.has(i)).map(([, k]) => k);
  const isFollow = C.why && kinds.length && !m.intents.has('whyPick') && !extractClaim(text) && (!m.coin || m.coin === C.why.coin || kinds.includes('other'));
  if (isFollow) { say(`<div class="ans">${kinds.map((k) => followUp(k, C.why)).join('')}</div>`); return; }
  if (m.intents.has('whyPick') && !api.practiceCtx()) {
    say(`<p>Tippe im Chart auf die Kerze, die du meinst. <button class="chip-btn ghost" data-act="pick-cancel">Abbrechen</button></p>`);
    api.startPick(async (pick) => {
      const el = say('<p class="muted pulse">Ich schaue mir die Bewegung um diese Kerze an …</p>');
      await runWhy(el, text, m, coin, pick);
    });
    return;
  }
  const el = say('<p class="muted pulse">Ich prüfe Kurs, Markt und Nachrichtenquellen …</p>');
  await runWhy(el, text, m, coin, null);
}

async function runWhy(el, text, m, coin, picked) {
  const ch = api.getChart();
  const practice = api.practiceCtx();
  const env = { coin: practice ? practice.snap.coin : coin, chartIvMs: IV_MS[ch.interval], offline: ch.source === 'bundled' && api.isOffline(), bundled: api.bundledCandles, practice };
  try {
    const w = await analyzeWhy(env, text, m, picked);
    C.why = w;
    el.innerHTML = whyHtml(w);
    if (!practice) api.markMove(w.move.notable ? { start: w.move.start, end: w.move.end, picked: picked?.time } : null);
    else if (C.why) api.markMove(null);
  } catch (e) {
    console.error(e);
    el.innerHTML = `<p>Die Analyse ist fehlgeschlagen: ${esc(e.message)}</p>`;
  }
  scrollLog();
}

// ------------------------------------------------------------------ Varianten
async function whatIfHtml(variant) {
  const base = C.pos;
  const vp = { ...base };
  const desc = [];
  if (variant.size) {
    if (base.margin) vp.margin = base.margin * variant.size; else if (base.notional) vp.notional = base.notional * variant.size;
    desc.push(variant.size === 0.5 ? 'halbe Größe' : variant.size === 2 ? 'doppelte Größe' : `${Math.round(variant.size * 100)} % der Größe`);
  }
  const ref = await api.priceOf(base.coin || api.getChart().coin);
  for (const k of ['lev', 'stop', 'target', 'entry', 'margin']) {
    if (!variant[k]) continue;
    if (['stop', 'target', 'entry'].includes(k) && !checkPrice(variant[k].value, ref).ok) return `<p>${FIELD_LABEL[k]} ${fmtPrice(variant[k].value)} ${cur()} wirkt unplausibel (Kurs ≈ ${fmtPrice(ref)} ${cur()}). Bitte prüfe die Zahl.</p>`;
    vp[k] = variant[k].value;
    if (k === 'margin') vp.notional = null;
    desc.push(`${FIELD_LABEL[k]} ${k === 'lev' ? variant[k].value + '×' : k === 'margin' ? money(variant[k].value, base.ccy) : fmtPrice(variant[k].value) + ' ' + cur()}`);
  }
  const a = positionCalc(base), b = positionCalc(vp);
  if (b.missing.length) return `<p>Für die Variante fehlt noch etwas: Nenn mir zuerst ${missingText(b.missing, 'acc')}.</p>`;
  const { results, calc } = await evaluate(vp);
  const v = verdictOf(vp, calc, results);
  const ccy = base.ccy || '€';
  C.pendingVariant = { pos: vp, desc: desc.join(', ') };
  const isOpen = base.status === 'open';
  const limitRes = results.find((r) => r.id === 'maxRisk');
  const head = limitRes?.status === 'ok' ? `Variante „${desc.join(', ')}“: Verlust am Stop ${money(b.lossAtStop, ccy)} – innerhalb deines Limits`
    : limitRes?.status === 'fail' ? `Variante „${desc.join(', ')}“: Verlust am Stop ${money(b.lossAtStop, ccy)} – immer noch über deinem Limit`
      : `Variante „${desc.join(', ')}“: ${v.text}`;
  const reasons = [`Positionswert ${money(b.notional, ccy)} statt ${money(a.notional || 0, ccy)} · Verlust am Stop ${money(b.lossAtStop, ccy)} statt ${a.lossAtStop != null ? money(a.lossAtStop, ccy) : 'offen'} (inkl. ${money(b.feeTotal, ccy)} Gebühren).`];
  if (isOpen && variant.size && variant.size < 1) reasons.push(`Bei offener Position hieße das: ${variant.size === 0.5 ? 'die Hälfte' : 'einen Teil'} schließen – Ausstiegsgebühr dafür ≈ ${money((a.notional - b.notional) * 0.00095, ccy)}.`);
  else if (v.fails?.length && v.fails[0].id !== 'maxRisk') reasons.push(esc(v.fails[0].text));
  return `<div class="ans">
    <p class="verdict ${limitRes?.status === 'ok' && !(v.fails || []).length ? 'ok' : limitRes?.status === 'fail' ? 'bad' : v.tone}">${esc(head)}</p>
    <ul class="reasons">${reasons.slice(0, 2).map((r) => `<li>${r}</li>`).join('')}</ul>
    <p class="next">Dein gespeicherter ${isOpen ? 'Trade' : 'Plan'} bleibt unverändert, bis du die Variante übernimmst.</p>
    ${rulesListHtml(results)}
    <div class="chips-row"><button class="chip-btn" data-act="apply-variant">Variante übernehmen</button></div>
  </div>`;
}

function applyVariant() {
  if (!C.pendingVariant) return;
  C.undo.push(JSON.parse(JSON.stringify(C.pos)));
  C.pos = C.pendingVariant.pos;
  say(`<p class="echo">Variante übernommen: ${esc(C.pendingVariant.desc)}. <button class="chip-btn ghost" data-act="undo">Rückgängig</button></p>`);
  C.pendingVariant = null;
  refreshContext();
}

// ------------------------------------------------------------------ Bilanz, Alter, Vergleich, Hilfe
function currentDet() {
  const ch = api.getChart();
  return ch.dets[ch.sel] || null;
}

function statsHtml() {
  const ch = api.getChart();
  const det = currentDet();
  if (!det) return `<p>Im Chart (${ch.coin} ${ch.interval}) ist gerade kein Muster erkannt – deshalb gibt es keine Bilanz. Probier einen anderen Zeitraum, z. B. 4h.</p>`;
  const h = api.historyFor(det);
  if (!h) return '<p>Die Fallsammlung wird noch aufgebaut. Frag gleich noch einmal.</p>';
  const t = historyText(h);
  return `<div class="ans">
    <p class="verdict ${h.avgNetR < 0 ? 'bad' : 'ok'}">Standardplan bei „${esc(patternTitle(det))}“ (${esc(STATE_LABEL[det.state])}): ${esc(t.sign)}</p>
    <p class="hist-line">${esc(t.line)}</p>
    <p>${esc(t.sentence)}</p>
    ${histBlockHtml(det, C.pos, { open: false }).replace('<details class="ans-block hist" >', '<details class="ans-block hist">')}
    <details class="ans-block"><summary>Was genau getestet wurde</summary><ul class="plain-s">${Object.values(STANDARD_PLAN).map((x) => `<li>${esc(x)}</li>`).join('')}<li>Datengrundlage: ${esc(t.period)}.</li></ul></details>
  </div>`;
}

function ageHtml() {
  const ch = api.getChart();
  const d = currentDet();
  if (!d) return `<p>Im Chart (${ch.coin} ${ch.interval}) ist gerade kein Muster erkannt.</p>`;
  const li = api.levelInfo(d, ch.closed);
  const lastI = ch.closed.length - 1;
  const iv = IV_MS[ch.interval];
  const tl = mergeEvents(d.eventsAbs).map((g) => `${g.kinds.map((k) => EVENT_LABEL[k]).join(' + ')} ${fmtT(ch.closed[g.idx][0])}`).join(' · ');
  const conf = d.confirmAbs != null
    ? `Bestätigt mit dem Schluss der Kerze ${fmtT(ch.closed[d.confirmAbs][0])}–${new Date(ch.closed[d.confirmAbs][0] + iv).toLocaleTimeString('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })}, also vor ${kerzen(lastI - d.confirmAbs)}.`
    : `Noch nicht bestätigt – nötig ist ein Schluss ${d.dir === 'long' ? 'über' : 'unter'} ${fmtPrice(d.needPrice)} ${cur()}.`;
  return `<div class="ans">
    <p class="verdict open">${esc(patternTitle(d))} · ${esc(STATE_LABEL[d.state])}</p>
    <ul class="reasons">
      <li>Marke: ${esc(li.name)} bei ${fmtPrice(d.level)} ${cur()}, gebildet ${fmtT(ch.closed[d.absLevel][0])} – ${kerzen(d.eventsAbs[0].idx - d.absLevel)} vor dem ${esc(EVENT_LABEL[d.eventsAbs[0].kind])}.</li>
      <li>${esc(conf)}</li>
    </ul>
    <p class="muted small">${esc(tl)}</p>
  </div>`;
}

function explainHtml(t) {
  const ch = api.getChart();
  const n = +(t.match(/fall\s*(\d)/)?.[1] || 1);
  const picks = ch.matches || [];
  const det = currentDet();
  if (!det || !picks.length) return '<p>Gerade gibt es keine Vergleichsfälle im Chart-Tab. Sobald ein Muster erkannt ist, erkläre ich sie dir.</p>';
  const p = picks[Math.min(n, picks.length) - 1];
  const [nowName, thenName] = api.names({ ...det, coin: ch.coin }, p.snap);
  const s = api.compareSentences({ ...det, coin: ch.coin }, p.snap, nowName, thenName);
  return `<div class="ans">
    <p class="verdict open">Fall ${Math.min(n, picks.length)}: ${esc(p.snap.coin)} · ${esc(p.snap.interval)} · ${new Date(p.snap.time).toLocaleDateString('de-DE', { timeZone: TZ })}</p>
    <ul class="reasons">${s.common ? `<li>Gleich: ${esc(s.common)}</li>` : ''}${s.diff ? `<li>Anders: ${esc(s.diff)}</li>` : ''}</ul>
    <p class="muted small">Formnähe ${p.closeness} misst nur Ähnlichkeit bis zur Entscheidung, keine Erfolgschance. Den Ausgang zeige ich hier nicht – deck ihn im Vergleich selbst auf.</p>
  </div>`;
}

function helpHtml(unclear = false) {
  return `<div class="ans">${unclear ? '<p>Das habe ich nicht sicher verstanden.</p>' : ''}
    <p>Das kann ich für dich tun:</p>
    <ul class="plain-s">
      <li>„Prüf meinen BTC-Long, 5 € Margin, 20er-Hebel“</li>
      <li>„Bin schon drin, Einstieg 60.000, Stop 59.400“</li>
      <li>„Und mit halber Größe?“ · „Was wäre mit 10er-Hebel?“</li>
      <li>„Wie lief dieses Muster bisher?“ · „Wie alt ist der Sweep?“</li>
      <li>„Erklär mir Fall 2“ · „Liquidation bei 58.100“ · „Bin raus“</li>
      <li>„Warum schießt BTC gerade hoch?“ · „Was war bei diesem Dip los?“ · „Gibt’s News dazu?“</li>
    </ul></div>`;
}

// ------------------------------------------------------------------ Regeln festlegen
function toggleRules(force) {
  const el = $('#chatRules');
  const show = force ?? el.hidden;
  el.hidden = !show;
  if (show) renderRules();
}

function renderRules() {
  const el = $('#chatRules');
  const r = rules;
  el.innerHTML = `<p class="small">${r.confirmed ? 'Deine aktiven Regeln. Änderungen gelten ab „Speichern“.' : 'Vorschläge aus unserem Gespräch – wähle aus, was für dich gelten soll.'}</p>
    <ul class="rule-edit">${RULE_DEFS.map((d) => `<li>
      <label class="re-row"><input type="checkbox" id="rule_${d.id}" ${r.active[d.id] ? 'checked' : ''}> <span><b>${esc(d.label)}</b>${d.desc ? `<span class="muted small"> · ${esc(d.desc)}</span>` : ''}</span></label>
      ${d.param ? `<label class="re-param">Wert <input type="number" id="ruleP_${d.id}" step="${d.step}" min="0" value="${r.params[d.id]}"> <span class="muted small">${esc(d.unit)}</span></label>` : ''}
      ${d.id === 'events' ? `<div class="re-events" id="ruleEvents">${(r.events || []).map((e, i) => eventRow(e, i)).join('')}</div><button type="button" class="chip-btn ghost" id="addEvent">+ Termin</button><p class="muted small">Die Uhrzeit des Fed-Vorschlags (20:00 MEZ) bitte selbst prüfen.</p>` : ''}
    </li>`).join('')}</ul>
    <p class="muted small">Erfasste Trades heute: ${store.tradesOn().length}. Diktat: Chrome schickt die Aufnahme zur Umwandlung an Google-Server; Docht speichert kein Audio.</p>
    <div class="chips-row"><button type="button" class="primary-btn" id="saveRules">${r.confirmed ? 'Speichern' : 'Regeln übernehmen'}</button><button type="button" class="ghost-btn" id="closeRules">Schließen</button></div>`;
  $('#addEvent').addEventListener('click', () => { collectRules(); rules.events.push({ name: 'Termin', at: '', before: 12, after: 12 }); renderRules(); });
  $$('[data-del-ev]', el).forEach((b) => b.addEventListener('click', () => { collectRules(); rules.events.splice(+b.dataset.delEv, 1); renderRules(); }));
  $('#saveRules').addEventListener('click', () => {
    collectRules(); rules.confirmed = true; store.saveRules(rules);
    toggleRules(false);
    say(`<p class="echo">Regeln gespeichert: ${RULE_DEFS.filter((d) => rules.active[d.id]).map((d) => esc(d.label) + (d.param ? ` (${num(rules.params[d.id], d.param === 'n' ? 0 : 2)} ${esc(d.unit)})` : '')).join(' · ') || 'keine aktiv'}.</p>`);
  });
  $('#closeRules').addEventListener('click', () => toggleRules(false));
}
function eventRow(e, i) {
  return `<div class="ev-row"><input id="evName_${i}" value="${esc(e.name)}" aria-label="Name"><input id="evAt_${i}" type="datetime-local" value="${esc(e.at)}" aria-label="Zeitpunkt"><label class="small">± <input id="evB_${i}" type="number" min="0" value="${e.before}" aria-label="Stunden davor">/<input id="evA_${i}" type="number" min="0" value="${e.after}" aria-label="Stunden danach"> h</label><button type="button" class="icon-btn" data-del-ev="${i}" aria-label="Termin entfernen">×</button></div>`;
}
function collectRules() {
  for (const d of RULE_DEFS) {
    const cb = $(`#rule_${d.id}`); if (cb) rules.active[d.id] = cb.checked;
    const p = $(`#ruleP_${d.id}`); if (p && p.value !== '') rules.params[d.id] = Number(p.value);
  }
  rules.events = (rules.events || []).map((e, i) => ({
    name: $(`#evName_${i}`)?.value ?? e.name, at: $(`#evAt_${i}`)?.value ?? e.at,
    before: Number($(`#evB_${i}`)?.value ?? e.before), after: Number($(`#evA_${i}`)?.value ?? e.after),
  })).filter((e) => e.at);
}

// ------------------------------------------------------------------ Diktat
let rec = null, recState = 'idle', finalText = '', privacyShown = false;

function initSpeech() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = $('#chatMic');
  if (!SR) {
    mic.disabled = true;
    mic.title = 'Diktat wird von diesem Browser nicht unterstützt – du kannst einfach tippen.';
    mic.classList.add('unsupported');
    return;
  }
  mic.addEventListener('click', () => (recState === 'rec' ? stopRecording() : startRecording(SR)));
}

function dictate(html) { const d = $('#chatDictate'); d.hidden = !html; d.innerHTML = html || ''; }

function startRecording(SR) {
  finalText = '';
  rec = new SR();
  rec.lang = 'de-DE'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
  recState = 'rec';
  $('#chatMic').classList.add('rec');
  $('#chatMic').setAttribute('aria-label', 'Diktat stoppen');
  dictate(`<div class="rec-row"><span class="rec-dot"></span><b>Aufnahme läuft …</b><button type="button" class="chip-btn" id="recStop">Stopp</button></div>
    <p class="rec-live" id="recLive">Sprich jetzt. Nichts wird automatisch gesendet.</p>
    ${privacyShown ? '' : '<p class="muted small">Hinweis: Chrome schickt die Aufnahme zur Umwandlung an Google-Server. Docht speichert kein Audio.</p>'}`);
  privacyShown = true;
  $('#recStop').addEventListener('click', () => stopRecording());
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    const live = $('#recLive'); if (live) live.textContent = (finalText + interim).trim() || '…';
  };
  rec.onerror = (e) => { recState = 'error'; showRecError(e.error); };
  rec.onend = () => {
    $('#chatMic').classList.remove('rec');
    $('#chatMic').setAttribute('aria-label', 'Diktat starten');
    if (recState === 'error') return;
    recState = 'idle';
    showTranscript(finalText.trim());
  };
  try { rec.start(); } catch (err) { recState = 'error'; showRecError('start'); }
}

function stopRecording(silent) {
  if (!rec || recState !== 'rec') { if (silent) dictate(''); return; }
  if (silent) { recState = 'error'; rec.abort?.(); dictate(''); return; }
  rec.stop();
}

function showTranscript(text) {
  if (!text) { dictate('<p class="small">Nichts erkannt. Noch einmal aufs Mikrofon tippen – oder einfach tippen.</p>'); return; }
  dictate(`<label class="small muted" for="recEdit">Erkannter Text – prüfe vor allem Zahlen, dann senden:</label>
    <textarea id="recEdit" rows="2">${esc(text)}</textarea>
    <div class="chips-row"><button type="button" class="primary-btn" id="recSend">Senden</button><button type="button" class="ghost-btn" id="recDrop">Verwerfen</button></div>`);
  $('#recEdit').focus();
  $('#recSend').addEventListener('click', () => { const t = $('#recEdit').value.trim(); dictate(''); if (t) send(t, 'voice'); });
  $('#recDrop').addEventListener('click', () => dictate(''));
}

function showRecError(code) {
  $('#chatMic').classList.remove('rec');
  const inExt = location.protocol === 'chrome-extension:';
  const msgs = {
    'not-allowed': inExt
      ? 'Das Mikrofon ist für Docht gesperrt. Im Seitenbereich kann Chrome oft nicht nach der Erlaubnis fragen. Erteile sie einmal in einem Tab, danach funktioniert das Mikrofon auch hier.'
      : 'Das Mikrofon ist gesperrt. Erlaube es über das Symbol links in der Adresszeile.',
    'service-not-allowed': 'Die Spracherkennung ist in diesem Browser gesperrt.',
    'audio-capture': 'Kein Mikrofon gefunden.',
    network: 'Die Spracherkennung braucht eine Internetverbindung (Google-Server).',
    'no-speech': 'Nichts gehört. Noch einmal versuchen?',
    aborted: 'Aufnahme abgebrochen.',
    start: 'Die Aufnahme ließ sich nicht starten.',
  };
  dictate(`<p class="small warn-t">${esc(msgs[code] || 'Diktat nicht verfügbar.')} Tippen geht jederzeit.</p>
    ${code === 'not-allowed' && inExt ? '<div class="chips-row"><button type="button" class="chip-btn" id="micTab">Zugriff in neuem Tab erteilen</button></div>' : ''}`);
  $('#micTab')?.addEventListener('click', () => {
    const url = (window.chrome?.runtime?.getURL ? chrome.runtime.getURL('app.html') : location.href.split('#')[0]) + '#mic';
    if (window.chrome?.tabs?.create) chrome.tabs.create({ url }); else window.open(url, '_blank');
  });
}

/** Seite app.html#mic: Mikrofon-Freigabe für die Erweiterung in einem normalen Tab erteilen. */
export function micPermissionPage() {
  const box = document.createElement('div');
  box.className = 'mic-perm';
  box.innerHTML = `<div class="card"><h3>Mikrofon für Docht freigeben</h3>
    <p class="small">Docht nutzt das Mikrofon nur, wenn du im Chat aufs Mikrofon tippst. Die Umwandlung in Text übernimmt Chrome (Google-Server). Docht speichert kein Audio.</p>
    <button class="primary-btn" id="micGrant">Mikrofon freigeben</button><p class="small" id="micMsg"></p></div>`;
  document.body.appendChild(box);
  $('#micGrant').addEventListener('click', async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      $('#micMsg').textContent = 'Freigegeben. Du kannst diesen Tab schließen und im Seitenbereich aufs Mikrofon tippen.';
    } catch {
      $('#micMsg').textContent = 'Abgelehnt. Klick auf das Symbol links in der Adresszeile und erlaube das Mikrofon.';
    }
  });
}

// Nur für Tests
export const __chatState = () => ({ pos: C.pos, pendingVariant: C.pendingVariant, msgs: C.msgs.length, rules });
