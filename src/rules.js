import { toDisp, cur as dispCur, TZ } from './fx.js';
// Persönliche Regeln, Positionsrechnung und Regelprüfung. Reine Funktionen, ohne DOM.
import { feesOf } from './markets.js';
import { H as HI, L as LO, C } from './patterns.js';

/** Vorschläge – erst nach deiner Auswahl gelten sie als „deine“ Regeln. */
export const RULE_DEFS = [
  { id: 'trend', label: 'Trendfilter (4h)', desc: 'Long nur, wenn der 4h-Trend nicht abwärts zeigt. Short nur, wenn er nicht aufwärts zeigt.' },
  { id: 'pattern', label: 'Musterbestätigung', desc: 'Einstieg nur nach einem bestätigten Muster in Trade-Richtung. Die Bestätigung muss vor dem Einstieg liegen.' },
  { id: 'maxRisk', label: 'Max. Verlust am Stop inkl. Gebühren', param: 'eur', def: 1, unit: '€', step: 0.1 },
  { id: 'maxFeeR', label: 'Max. Gebühren in R', param: 'r', def: 0.2, unit: 'R', step: 0.05 },
  { id: 'liq', label: 'Liquidation hinter dem Stop', param: 'pct', def: 0.5, unit: '% Abstand', step: 0.1, desc: 'Zwischen Stop und Liquidation mindestens so viel Abstand (in % vom Einstieg).' },
  { id: 'daily', label: 'Tageslimit Trades', param: 'n', def: 2, unit: 'pro Tag', step: 1, desc: 'Gezählt werden nur Trades, die du in Docht erfasst hast.' },
  { id: 'events', label: 'Ereignissperren', desc: 'Kein Einstieg im Zeitfenster um wichtige Termine.' },
];

export const DEFAULT_EVENTS = [
  // Vorschlag aus unserem Gespräch: Fed-Termin 09.12.; Uhrzeit (20:00 MEZ) bitte selbst prüfen
  { name: 'Fed-Zinsentscheid', at: '2026-12-09T20:00', before: 24, after: 24 },
];

export function defaultRules() {
  const r = { confirmed: false, active: {}, params: {}, events: DEFAULT_EVENTS.map((e) => ({ ...e })) };
  for (const d of RULE_DEFS) { r.active[d.id] = true; if (d.param) r.params[d.id] = d.def; }
  return r;
}

/** Geschätzte Liquidation (isoliert, vereinfacht) – nur als Hinweis, ersetzt nicht den Wert aus Phantom. */
export function estimateLiq(dir, entry, lev, maxLev) {
  const mmr = 1 / (2 * maxLev);
  return dir === 'long' ? (entry * (1 - 1 / lev)) / (1 - mmr) : (entry * (1 + 1 / lev)) / (1 + mmr);
}

/** Positionswert: direkt angegeben oder Margin × Hebel. */
export function notionalOf(p) {
  if (p.notional > 0) return p.notional;
  if (p.margin > 0 && p.lev > 0) return p.margin * p.lev;
  return null;
}

/**
 * Rechnet Risiko und Gebühren einer Position. Währung = Währung der Margin (€ oder USDC):
 * Gewinn/Verlust ist prozentual, daher braucht es keinen Wechselkurs.
 * Gebühr: Taker für Ein- und Ausstieg (Phantom 0,05 % + Hyperliquid 0,045 %), angenommen Market-Orders.
 */
export function positionCalc(p, current = null) {
  const out = { missing: [] };
  const notional = notionalOf(p);
  if (!p.dir) out.missing.push('dir');
  if (!(p.entry > 0)) out.missing.push('entry');
  if (!(p.stop > 0)) out.missing.push('stop');
  if (!notional) out.missing.push('size');
  out.notional = notional;
  if (out.missing.length) return out;
  const sign = p.dir === 'long' ? 1 : -1;
  const TAKER = feesOf(p.coin).takerAll;
  out.wrongSide = sign * (p.stop - p.entry) >= 0; // Stop auf der falschen Seite
  out.stopDist = Math.abs(p.stop - p.entry) / p.entry;
  out.priceRisk = notional * out.stopDist;
  out.feeIn = notional * TAKER;
  out.feeOut = notional * (p.stop / p.entry) * TAKER;
  out.feeTotal = out.feeIn + out.feeOut;
  out.feeRate = 2 * TAKER;
  out.lossAtStop = out.priceRisk + out.feeTotal; // positiv = Verlust
  out.feeR = out.feeTotal / out.priceRisk;
  if (p.target > 0) {
    out.gainAtTarget = notional * sign * (p.target - p.entry) / p.entry - out.feeIn - notional * (p.target / p.entry) * TAKER;
    out.rr = Math.abs(p.target - p.entry) / Math.abs(p.entry - p.stop);
  }
  if (current > 0) {
    out.current = current;
    out.unrealized = notional * sign * (current - p.entry) / p.entry;
    // zusätzlicher Verlust vom aktuellen Kurs bis zum Stop (reine Kursstrecke, ohne erneute Gebühren)
    out.fromCurrentToStop = notional * sign * (current - p.stop) / p.entry;
    out.sinceEntryPct = sign * (current / p.entry - 1);
  }
  return out;
}

/** 4h-Trend aus geschlossenen Kerzen bis `atTime`: SMA50 und deren Steigung über 10 Kerzen. */
export function trend4h(candles4h, atTime = Infinity) {
  const ms = 4 * 3_600_000;
  const cs = candles4h.filter((c) => c[0] + ms <= atTime);
  if (cs.length < 62) return null;
  const sma = (end) => { let s = 0; for (let i = end - 49; i <= end; i++) s += cs[i][C]; return s / 50; };
  const last = cs.length - 1;
  const now = sma(last), before = sma(last - 10), close = cs[last][C];
  let dir = 'seitwärts';
  if (close > now && now > before) dir = 'aufwärts';
  else if (close < now && now < before) dir = 'abwärts';
  return { dir, close, sma: now, at: cs[last][0] + ms };
}

const fmtE = (x, cur) => x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur === 'USDC' ? ' USDC' : ' €');
const fmtP = (x) => { x = toDisp(x); return x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 }); };
const fmtT = (ms) => new Date(ms).toLocaleString('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

/**
 * Prüft alle aktiven Regeln. Status: ok | fail | open | off.
 * ctx: { rules, pos, calc, trendNow, trendAtEntry, pattern, now, tradesToday, posLogged, maxLev, fx }
 *   pattern: { dir, state, confirmTime|null, title } für den Coin der Position (oder null)
 */
export function evaluateRules(ctx) {
  const { rules, pos, calc, now } = ctx;
  const cur = pos.ccy || '€';
  const isOpen = pos.status === 'open';
  const res = [];
  const add = (id, status, text, extra = {}) => res.push({ id, label: RULE_DEFS.find((d) => d.id === id).label, status, text, ...extra });
  const on = (id) => rules.active[id];

  // Trend
  if (!on('trend')) add('trend', 'off', 'nicht aktiv');
  else if (!pos.dir) add('trend', 'open', 'Richtung fehlt (Long oder Short?).');
  else {
    const tr = isOpen ? ctx.trendAtEntry : ctx.trendNow;
    if (isOpen && !pos.entryTime) add('trend', 'open', `Einstiegszeit fehlt – der Trend zum Einstieg lässt sich nicht prüfen${ctx.trendNow ? ` (jetzt: ${ctx.trendNow.dir})` : ''}.`);
    else if (!tr) add('trend', 'open', 'Zu wenige 4h-Daten.');
    else {
      const bad = (pos.dir === 'long' && tr.dir === 'abwärts') || (pos.dir === 'short' && tr.dir === 'aufwärts');
      add('trend', bad ? 'fail' : 'ok', `${pos.dir === 'long' ? 'Long' : 'Short'} ${bad ? 'gegen' : 'nicht gegen'} den 4h-Trend (${tr.dir}${isOpen ? ' zum Einstieg' : ''}).`);
    }
  }

  // Musterbestätigung
  if (!on('pattern')) add('pattern', 'off', 'nicht aktiv');
  else if (!pos.dir) add('pattern', 'open', 'Richtung fehlt.');
  else {
    const p = ctx.pattern;
    if (ctx.patternUnavailable) add('pattern', 'open', ctx.patternUnavailable);
    else if (!p) add('pattern', isOpen ? 'open' : 'fail', isOpen ? 'Im aktuellen Chart ist kein passendes Muster mehr zu sehen; ob beim Einstieg eins bestätigt war, ist offen.' : `Kein Muster in ${pos.dir === 'long' ? 'Long' : 'Short'}-Richtung im aktuellen Chart.`);
    else if (!p.confirmTime) add('pattern', isOpen ? (pos.entryTime ? 'fail' : 'open') : 'fail', `${p.title}: noch nicht bestätigt${isOpen && pos.entryTime ? ' – dein Einstieg lag vor einer Bestätigung' : ''}.`);
    else if (!isOpen) add('pattern', 'ok', `${p.title} bestätigt um ${fmtT(p.confirmTime)}.`);
    else if (!pos.entryTime) add('pattern', 'open', `${p.title} bestätigt um ${fmtT(p.confirmTime)}. Ohne Einstiegszeit ist offen, ob das vor deinem Einstieg war.`);
    else if (pos.entryTime >= p.confirmTime) add('pattern', 'ok', `Bestätigt um ${fmtT(p.confirmTime)}, dein Einstieg um ${fmtT(pos.entryTime)} – danach.`);
    else add('pattern', 'fail', `Bestätigung erst um ${fmtT(p.confirmTime)}, dein Einstieg war um ${fmtT(pos.entryTime)}. Eine spätere Bestätigung zählt nicht rückwirkend.`);
  }

  // Risiko inkl. Gebühren
  const limit = rules.params.maxRisk;
  if (!on('maxRisk')) add('maxRisk', 'off', 'nicht aktiv');
  else if (calc.missing.length) add('maxRisk', 'open', 'Dafür fehlen ' + missingText(calc.missing) + '.');
  else if (calc.wrongSide) add('maxRisk', 'fail', `Der Stop liegt auf der falschen Seite des Einstiegs für einen ${pos.dir === 'long' ? 'Long' : 'Short'}.`);
  else {
    const over = calc.lossAtStop - limit;
    add('maxRisk', over > 1e-9 ? 'fail' : 'ok', `Verlust am Stop ${fmtE(calc.lossAtStop, cur)} (${fmtE(calc.priceRisk, cur)} Kurs + ${fmtE(calc.feeTotal, cur)} Gebühren), Limit ${fmtE(limit, cur)}${over > 1e-9 ? ` – ${fmtE(over, cur)} darüber` : ''}.`, { over });
  }

  // Gebühren in R
  if (!on('maxFeeR')) add('maxFeeR', 'off', 'nicht aktiv');
  else if (calc.missing.length || calc.wrongSide) add('maxFeeR', 'open', 'Dafür fehlen ' + (calc.missing.length ? missingText(calc.missing) : 'ein gültiger Stop') + '.');
  else add('maxFeeR', calc.feeR > rules.params.maxFeeR + 1e-9 ? 'fail' : 'ok', `Gebühren = ${calc.feeR.toLocaleString('de-DE', { maximumFractionDigits: 2 })} R (Limit ${rules.params.maxFeeR.toLocaleString('de-DE')} R).`);

  // Liquidation
  if (!on('liq')) add('liq', 'off', 'nicht aktiv');
  else if (!(pos.stop > 0) || !(pos.entry > 0) || !pos.dir) add('liq', 'open', 'Dafür fehlen Einstieg und Stop.');
  else if (!(pos.liq > 0)) {
    const est = pos.lev > 0 && ctx.maxLev ? estimateLiq(pos.dir, pos.entry, pos.lev, ctx.maxLev) : null;
    add('liq', 'open', `Liquidationspreis fehlt – lies ihn in Phantom ab und sag ihn mir.${est ? ` Grobe Schätzung bei ${pos.lev}×: ≈ ${fmtP(est)} ${dispCur()} (ersetzt nicht den echten Wert).` : ''}`, { estimate: est });
  } else {
    const sign = pos.dir === 'long' ? 1 : -1;
    const gap = sign * (pos.stop - pos.liq) / pos.entry * 100;
    if (gap <= 0) add('liq', 'fail', `Dein Stop (${fmtP(pos.stop)}) liegt hinter der Liquidation (${fmtP(pos.liq)}) – faktisch kein Stop.`);
    else add('liq', gap >= rules.params.liq ? 'ok' : 'fail', `Stop liegt vor der Liquidation, Abstand ${gap.toLocaleString('de-DE', { maximumFractionDigits: 2 })} % (mind. ${rules.params.liq.toLocaleString('de-DE')} %).`);
  }

  // Tageslimit – nur erfasste Trades
  if (!on('daily')) add('daily', 'off', 'nicht aktiv');
  else {
    const n = ctx.tradesToday, lim = rules.params.daily;
    const basis = `Basis: ${n} heute in Docht erfasste${n === 1 ? 'r' : ''} Trade${n === 1 ? '' : 's'}. Trades nur in Phantom kennt Docht nicht.`;
    if (isOpen && !ctx.posLogged) add('daily', 'open', `Diese Position ist noch nicht erfasst. ${basis}`);
    else if (isOpen) add('daily', n <= lim ? 'ok' : 'fail', `${n} von ${lim} Trades heute. ${basis}`);
    else add('daily', n < lim ? 'ok' : 'fail', `${n} von ${lim} Trades heute – ${n < lim ? 'ein weiterer ist erlaubt' : 'Limit erreicht'}. ${basis}`);
  }

  // Ereignissperren
  if (!on('events')) add('events', 'off', 'nicht aktiv');
  else {
    const evs = (rules.events || []).map((e) => ({ ...e, t: new Date(e.at).getTime() })).filter((e) => Number.isFinite(e.t));
    const refT = isOpen ? pos.entryTime : now;
    const hit = refT ? evs.find((e) => refT >= e.t - e.before * 3_600_000 && refT <= e.t + e.after * 3_600_000) : null;
    const next = evs.filter((e) => e.t > now).sort((a, b) => a.t - b.t)[0];
    const nextTxt = next ? ` Nächster Termin: ${next.name} ${fmtT(next.t)} (in ${Math.round((next.t - now) / 3_600_000)} h).` : '';
    if (!evs.length) add('events', 'ok', 'Keine Sperren eingetragen.');
    else if (isOpen && !pos.entryTime) add('events', 'open', `Einstiegszeit fehlt.${nextTxt}`);
    else if (hit) add('events', 'fail', `${isOpen ? 'Dein Einstieg lag' : 'Jetzt ist'} im Sperrfenster um „${hit.name}“ (${hit.before} h davor bis ${hit.after} h danach).`);
    else add('events', 'ok', `Außerhalb der Sperrfenster.${nextTxt}`);
  }
  return res;
}

export function missingText(keys, kasus = 'nom') {
  const L = kasus === 'acc'
    ? { dir: 'die Richtung (Long/Short)', entry: 'deinen Einstieg', stop: 'deinen Stop', size: 'die Positionsgröße (Margin und Hebel)' }
    : { dir: 'die Richtung (Long/Short)', entry: 'dein Einstieg', stop: 'dein Stop', size: 'die Positionsgröße (Margin und Hebel)' };
  const parts = keys.map((k) => L[k] || k);
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + ' und ' + parts.at(-1) : parts[0];
}

/** Priorität für das Urteil: was am meisten schadet, zuerst. */
export const RULE_PRIORITY = ['liq', 'maxRisk', 'pattern', 'events', 'trend', 'maxFeeR', 'daily'];
