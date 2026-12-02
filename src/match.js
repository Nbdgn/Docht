// Ähnliche historische Fälle finden.
// Bewusst KEIN Import von outcome.js: Auswahl und Rangfolge kennen nur
// Merkmale und Kursform bis zum damaligen Entscheidungszeitpunkt.

import { IV_MS } from './library.js';
import { HORIZON_BARS } from './constants.js';

export const FEATURE_INFO = {
  depth: { label: 'Tiefe des Bruchs', unit: 'ATR', scale: 0.6 },
  approach: { label: 'Größe der Annäherung', unit: 'ATR', scale: 1.5 },
  wick: { label: 'Docht-Anteil der Ereigniskerze', unit: '%', scale: 0.2 },
  closePos: { label: 'Schlusslage in der Kerze', unit: '%', scale: 0.25 },
  reclaimed: { label: 'Schluss zurück über/unter Marke', unit: 'bool', scale: 0.3 },
  reclaimBars: { label: 'Kerzen bis zur Rückkehr', unit: 'n', scale: 1 },
  volRatio: { label: 'Volumen relativ zum Schnitt', unit: 'x', scale: 0.8 },
  trend: { label: 'Vorlauf der letzten 48 Kerzen', unit: 'ATR', scale: 4 },
  age: { label: 'Alter der Marke', unit: 'n', scale: 40 },
  dist: { label: 'Abstand zur Marke', unit: 'ATR', scale: 0.2 },
  touches: { label: 'frühere Berührungen der Marke', unit: 'n', scale: 1 },
  breakStrength: { label: 'Stärke des Ausbruchs', unit: 'ATR', scale: 0.5 },
  extension: { label: 'Abstand nach dem Ausbruch', unit: 'ATR', scale: 1 },
  barsSince: { label: 'Kerzen bis zum Rücktest', unit: 'n', scale: 4 },
  funding: { label: 'Funding Ø 8 h', unit: 'pa', scale: 15 },
};

export const FAMILY_FEATURES = {
  sweep: ['depth', 'approach', 'wick', 'closePos', 'reclaimed', 'reclaimBars', 'volRatio', 'trend', 'funding', 'age'],
  test: ['dist', 'approach', 'wick', 'closePos', 'touches', 'volRatio', 'trend', 'funding', 'age'],
  retest: ['dist', 'breakStrength', 'extension', 'barsSince', 'wick', 'closePos', 'volRatio', 'trend', 'funding', 'age'],
};

export const MAX_DISTANCE = 1.6; // darüber: "kein vernünftiger Treffer"

export function featureDistance(a, b, family) {
  const keys = FAMILY_FEATURES[family];
  let s = 0, n = 0;
  const parts = [];
  for (const k of keys) {
    const x = a.features[k], y = b.features[k];
    if (x == null || y == null) continue; // fehlender Wert (z. B. Funding) zählt nicht
    const zc = Math.min(Math.abs((x - y) / FEATURE_INFO[k].scale), 4);
    parts.push({ key: k, z: zc });
    s += zc * zc; n++;
  }
  return { d: n ? Math.sqrt(s / n) : 0, parts };
}

export function shapeDistance(a, b) {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.max(-12, Math.min(12, a[a.length - n + i]));
    const y = Math.max(-12, Math.min(12, b[b.length - n + i]));
    s += (x - y) ** 2;
  }
  return Math.sqrt(s / n) / 2.0;
}

export function distance(cur, cand) {
  const fd = featureDistance(cur, cand, cur.family);
  const sd = shapeDistance(cur.shape, cand.shape);
  const ivPenalty = cur.interval && cand.interval !== cur.interval ? 0.1 : 0;
  // übliche Schwankung je Kerze (ATR in % vom Kurs) – ebenfalls nur Vergangenheit
  const volPenalty = cur.atrPct && cand.atrPct ? 0.35 * Math.abs(Math.log(cur.atrPct / cand.atrPct)) : 0;
  return { d: 0.5 * fd.d + 0.5 * sd + ivPenalty + volPenalty, fd, sd, volPenalty };
}

/** Formnähe 0–100. Ausdrücklich keine Wahrscheinlichkeit. */
export function closeness(d) {
  return Math.max(0, Math.round(100 * Math.exp(-d)));
}

function caseWindow(s) {
  const ms = IV_MS[s.interval];
  return [s.time - 40 * ms, s.time + HORIZON_BARS * ms];
}

function overlaps(a, b) {
  return a[0] < b[1] && b[0] < a[1];
}

/**
 * current: { family, dir, state, features, shape, interval, windowStart, windowEnd }
 * snaps: Fallsammlung (ohne Ausgang!)
 * Gibt bis zu `max` Fälle zurück, die sich zeitlich nicht überlappen –
 * auch nicht zwischen BTC und ETH, denn beide laufen meist im Gleichschritt.
 */
export function findMatches(current, snaps, { max = 3, eligible = () => true } = {}) {
  const pool = [];
  for (const s of snaps) {
    if (s.family !== current.family || s.dir !== current.dir || s.state !== current.state) continue;
    if (!eligible(s)) continue;
    const w = caseWindow(s);
    if (current.windowStart != null && overlaps(w, [current.windowStart, current.windowEnd])) continue;
    pool.push({ snap: s, ...distance(current, s) });
  }
  pool.sort((a, b) => a.d - b.d || a.snap.time - b.snap.time);
  const picks = [];
  for (const p of pool) {
    if (p.d > MAX_DISTANCE) break;
    const w = caseWindow(p.snap);
    if (picks.some((q) => overlaps(w, caseWindow(q.snap)))) continue;
    picks.push({ ...p, closeness: closeness(p.d) });
    if (picks.length >= max) break;
  }
  let reason = null;
  if (!picks.length) {
    if (!pool.length) reason = { kind: 'empty' };
    else {
      const best = pool[0];
      const worst = [...best.fd.parts].sort((a, b) => b.z - a.z)[0];
      reason = { kind: 'far', feature: worst.key, shapeFar: best.sd > best.fd.d, best };
    }
  }
  return { picks, poolSize: pool.length, reason };
}
