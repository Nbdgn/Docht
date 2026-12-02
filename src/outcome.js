// Was NACH dem Entscheidungszeitpunkt passierte.
// Wird ausschließlich zum Aufdecken, für Übungs-Feedback und für die bewusst
// kuratierten Atlas-Beispiele benutzt – niemals für Auswahl oder Ranking der
// ähnlichen Fälle (match.js importiert dieses Modul nicht).

import { T, O, H as HI, L as LO, C, atr } from './patterns.js';

import { HORIZON_BARS } from './constants.js';
import { feesOf } from './markets.js';
export const HORIZON = HORIZON_BARS;
// Gebühren bei Phantom (Hyperliquid-Perps): Builder-Fee 0,05 % + Hyperliquid 0,045 % Taker / 0,015 % Maker
export const FEES = { builder: 0.0005, taker: 0.00045, maker: 0.00015 };
export const TAKER = FEES.builder + FEES.taker; // 0,095 %
export const MAKER = FEES.builder + FEES.maker; // 0,065 %
export const FEE_ROUNDTRIP = 2 * TAKER;          // Market rein und raus: 0,19 %

/**
 * Regel-Plan: Einstieg = Schluss der Entscheidungskerze, Stop hinter dem Extrem, Ziel = 2R.
 * Treffen Stop und Ziel dieselbe Kerze, ist die Reihenfolge unbekannt -> 'ambiguous', kein Ergebnis in R.
 */
export function planResult(candles, i, side, stop, horizon = HORIZON, fees = feesOf('BTC')) {
  const entry = candles[i][C];
  const sign = side === 'long' ? 1 : -1;
  const risk = Math.abs(entry - stop);
  const target = entry + sign * 2 * risk;
  const end = Math.min(candles.length - 1, i + horizon);
  let hit = 'none', hitBar = null;
  for (let j = i + 1; j <= end; j++) {
    const x = candles[j];
    const stopHit = side === 'long' ? x[LO] <= stop : x[HI] >= stop;
    const tgtHit = side === 'long' ? x[HI] >= target : x[LO] <= target;
    if (stopHit && tgtHit) { hit = 'ambiguous'; hitBar = j - i; break; }
    if (stopHit) { hit = 'stop'; hitBar = j - i; break; }
    if (tgtHit) { hit = 'target'; hitBar = j - i; break; }
  }
  const riskPct = risk / entry;
  const lastClose = candles[end][C];
  const openR = hit === 'none' ? (sign * (lastClose - entry)) / risk : null;
  const grossR = hit === 'target' ? 2 : hit === 'stop' ? -1 : openR;
  const feeR = fees.roundtrip / riskPct;
  return { entry, stop, target, riskPct, hit, hitBar, grossR, feeR, netR: grossR == null ? null : grossR - feeR };
}

export function computeOutcome(candles, snap, horizon = HORIZON) {
  const i = snap.decisionAbs;
  const end = Math.min(candles.length - 1, i + horizon);
  const complete = end - i >= horizon;
  const entry = candles[i][C];
  const sign = snap.dir === 'long' ? 1 : -1;
  let mfe = 0, mae = 0, mfeBar = 0, maeBeforeMfe = 0, runMae = 0;
  for (let j = i + 1; j <= end; j++) {
    const x = candles[j];
    const fav = sign > 0 ? (x[HI] - entry) / entry : (entry - x[LO]) / entry;
    const adv = sign > 0 ? (entry - x[LO]) / entry : (x[HI] - entry) / entry;
    runMae = Math.max(runMae, adv);
    if (fav > mfe) { mfe = fav; mfeBar = j - i; maeBeforeMfe = runMae; }
    mae = Math.max(mae, adv);
  }
  let levelHeld = true, breakBar = null;
  if (snap.state === 'early') {
    // Kurs steht schon jenseits der Marke: Frage ist, ob er zurückkommt (Reclaim)
    levelHeld = false;
    for (let j = i + 1; j <= end; j++) {
      const c = candles[j][C];
      if (sign > 0 ? c > snap.level : c < snap.level) { levelHeld = true; breakBar = j - i; break; }
    }
  } else {
    for (let j = i + 1; j <= end; j++) {
      const c = candles[j][C];
      if (sign > 0 ? c < snap.level : c > snap.level) { levelHeld = false; breakBar = j - i; break; }
    }
  }
  const A = snap.atrAbs ?? atr(candles, i);
  const stop = snap.extreme - sign * 0.1 * A;
  const plan = planResult(candles, i, snap.dir, stop, horizon, feesOf(snap.coin));
  return {
    complete, bars: end - i,
    finalPct: (sign * (candles[end][C] - entry)) / entry,
    mfe, mfeBar, mae, maeBeforeMfe, levelHeld, breakBar, plan,
    endTime: candles[end][T],
  };
}


// ------------------------------------------------------------------ Eigener Plan
/**
 * Geschätzter Liquidationspreis (isolierte Margin, vereinfacht):
 * Erhaltungsmarge = halbe Anfangsmarge bei Maximalhebel. Ohne Gebühren und Funding.
 */
export function liquidationPrice(side, entry, lev, maxLev) {
  const mmr = 1 / (2 * maxLev);
  return side === 'long' ? (entry * (1 - 1 / lev)) / (1 - mmr) : (entry * (1 + 1 / lev)) / (1 + mmr);
}

export function validatePlan(p) {
  const errs = [];
  for (const k of ['entry', 'stop', 'target', 'margin', 'lev']) if (!(p[k] > 0)) errs.push(`${k} fehlt`);
  if (errs.length) return errs;
  if (p.side === 'long' && !(p.stop < p.entry && p.entry < p.target)) errs.push('Long: Stop < Einstieg < Ziel');
  if (p.side === 'short' && !(p.stop > p.entry && p.entry > p.target)) errs.push('Short: Stop > Einstieg > Ziel');
  if (p.maxLev && p.lev > p.maxLev) errs.push(`Hebel über Maximum (${p.maxLev}×)`);
  return errs;
}

/** Ordnung: market (sofort zum Schluss), limit (wartet auf besseren Preis), stop (wartet auf Ausbruch). */
export function entryType(p, close) {
  if (Math.abs(p.entry / close - 1) < 1e-4) return 'market';
  const better = p.side === 'long' ? p.entry < close : p.entry > close;
  return better ? 'limit' : 'stop';
}

/** Kosten- und Ergebnisvorschau vor dem Aufdecken (keine Kursdaten nach der Entscheidung). */
export function planPreview(p, close, fees = feesOf(p.coin)) {
  const type = entryType(p, close);
  const entryRate = type === 'limit' ? fees.makerAll : fees.takerAll;
  const TAKER = fees.takerAll;
  const notional = p.margin * p.lev;
  const qty = notional / p.entry;
  const sign = p.side === 'long' ? 1 : -1;
  const feeIn = notional * entryRate;
  const feeOutT = qty * p.target * TAKER, feeOutS = qty * p.stop * TAKER;
  const liq = liquidationPrice(p.side, p.entry, p.lev, p.maxLev || 40);
  const stopBeyondLiq = p.side === 'long' ? p.stop <= liq : p.stop >= liq;
  return {
    type, entryRate, notional, qty, feeIn, feeOutT, feeOutS, liq, stopBeyondLiq,
    winAtTarget: sign * qty * (p.target - p.entry) - feeIn - feeOutT,
    lossAtStop: sign * qty * (p.stop - p.entry) - feeIn - feeOutS,
  };
}

function fundingCost(funding, side, qty, price, fromMs, toMs) {
  if (!funding) return { cost: 0, hours: 0, known: false };
  let sum = 0, hours = 0;
  const k0 = Math.floor((fromMs - funding.t0) / funding.step) + 1;
  const k1 = Math.floor((toMs - funding.t0) / funding.step);
  for (let k = k0; k <= k1; k++) {
    const r = funding.rates[k];
    if (r == null) continue;
    sum += r; hours++;
  }
  // positiv = Kosten: Longs zahlen bei positiver Rate
  return { cost: (side === 'long' ? 1 : -1) * sum * qty * price, hours, known: true };
}

/**
 * Simuliert den eigenen Plan auf den Kerzen NACH der Entscheidung (Index i).
 * Reihenfolge: erst prüfen, ob der Einstieg erreicht wurde, danach Stop/Ziel/Liquidation.
 * Lässt sich die Reihenfolge innerhalb einer Kerze nicht bestimmen -> exit 'ambiguous'.
 */
export function simulatePlan(candles, i, p, { horizon = HORIZON, ivMs, funding = null, fees = feesOf(p.coin) } = {}) {
  const TAKER = fees.takerAll, MAKER = fees.makerAll;
  const close = candles[i][C];
  const sign = p.side === 'long' ? 1 : -1;
  const type = entryType(p, close);
  const end = Math.min(candles.length - 1, i + horizon);
  const notional = p.margin * p.lev;
  const liq = liquidationPrice(p.side, p.entry, p.lev, p.maxLev || 40);
  const liqFirst = p.side === 'long' ? liq > p.stop : liq < p.stop; // Liquidation läge vor dem Stop
  const lossTrig = liqFirst ? liq : p.stop;
  const below = (x, lvl) => (p.side === 'long' ? x[LO] <= lvl : x[HI] >= lvl); // Verlustseite berührt
  const above = (x, lvl) => (p.side === 'long' ? x[HI] >= lvl : x[LO] <= lvl); // Gewinnseite berührt
  const notes = [];
  if (liqFirst) notes.push('Dein Stop liegt hinter der geschätzten Liquidation – die Position wäre vorher liquidiert worden.');

  let fillBar = null, fillPrice = null;
  let exit = null, exitBar = null, exitPrice = null;
  if (type === 'market') { fillBar = 0; fillPrice = close; }

  for (let j = i + 1; j <= end; j++) {
    const x = candles[j];
    let fillCandle = false;
    if (fillBar == null) {
      const touched = type === 'limit' ? below(x, p.entry) : above(x, p.entry);
      if (!touched) continue;
      fillBar = j - i; fillCandle = true;
      const gap = type === 'limit' ? (p.side === 'long' ? x[O] <= p.entry : x[O] >= p.entry) : (p.side === 'long' ? x[O] >= p.entry : x[O] <= p.entry);
      fillPrice = gap ? x[O] : p.entry;
      if (gap) notes.push('Einstieg durch Kurslücke zum Eröffnungskurs der Kerze.');
    }
    const lossHit = below(x, lossTrig), winHit = above(x, p.target);
    if (!lossHit && !winHit) continue;
    if (fillCandle) {
      // Innerhalb der Einstiegskerze ist nur die Seite sicher, auf die sich der Kurs beim Einstieg zubewegte.
      const certainLoss = type === 'limit' && lossHit && !winHit;
      const certainWin = type === 'stop' && winHit && !lossHit;
      if (!certainLoss && !certainWin) { exit = 'ambiguous'; exitBar = j - i; break; }
    } else if (lossHit && winHit) { exit = 'ambiguous'; exitBar = j - i; break; }
    exitBar = j - i;
    if (lossHit) {
      exit = liqFirst ? 'liquidation' : 'stop';
      const gapped = p.side === 'long' ? x[O] < lossTrig : x[O] > lossTrig;
      exitPrice = !fillCandle && gapped ? x[O] : lossTrig;
      if (!fillCandle && gapped) notes.push('Kurslücke über den Stop: Ausführung zum Eröffnungskurs, schlechter als geplant.');
    } else { exit = 'target'; exitPrice = p.target; }
    break;
  }
  if (fillBar == null) {
    return { filled: false, type, notional, liq, notes, exit: 'none', bars: end - i, complete: end - i >= horizon };
  }
  if (!exit) { exit = 'open'; exitBar = end - i; exitPrice = candles[end][C]; }

  const qty = notional / fillPrice;
  const entryRate = type === 'limit' ? MAKER : TAKER;
  const feeIn = notional * entryRate;
  const pnlAt = (px, kind) => {
    if (kind === 'liquidation') return { gross: -p.margin, feeOut: 0 }; // isoliert: Margin weg
    return { gross: sign * qty * (px - fillPrice), feeOut: qty * px * TAKER };
  };
  const tFill = fillBar === 0 ? candles[i][T] + ivMs : candles[i + fillBar][T];
  const tExit = candles[i + exitBar][T] + (exit === 'open' ? ivMs : ivMs / 2);
  const fund = fundingCost(funding, p.side, qty, fillPrice, tFill, tExit);
  const res = { filled: true, type, notional, qty, fillBar, fillPrice, exit, exitBar, exitPrice, liq, feeIn, entryRate, funding: fund, notes, bars: end - i, complete: end - i >= horizon };
  if (exit === 'ambiguous') {
    const a = pnlAt(lossTrig, liqFirst ? 'liquidation' : 'stop'), b = pnlAt(p.target, 'target');
    res.netIfLoss = a.gross - feeIn - a.feeOut - fund.cost;
    res.netIfWin = b.gross - feeIn - b.feeOut - fund.cost;
    res.net = null; // kein eindeutiges Ergebnis
  } else {
    const r = pnlAt(exitPrice, exit);
    res.gross = r.gross; res.feeOut = r.feeOut;
    res.net = r.gross - feeIn - r.feeOut - fund.cost;
  }
  return res;
}
