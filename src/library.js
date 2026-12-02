// Baut aus historischen Kerzen eine Fallsammlung.
// Für jede Kerze i wird detect() mit einem Fenster aufgerufen, das bei i ENDET.
// Kerzen nach i werden der Erkennung nie übergeben.

import { detect, PARAMS, T, C } from './patterns.js';
import { fundingAt } from './funding.js';

export const IV_MS = { '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };
const COOLDOWN = 12; // gleiche Musterfamilie/Richtung/Zustand: höchstens ein Fall je 12 Kerzen

export function snapId(coin, interval, d, eventTime) {
  return `${coin}_${interval}_${d.family}_${d.dir}_${d.state}_${eventTime}`;
}

export function buildSeriesSnaps(coin, interval, candles, { startAt = 60, funding = null } = {}) {
  const out = [];
  const lastByKey = new Map();
  const seenEvent = new Set();
  for (let i = startAt; i < candles.length; i++) {
    const off = Math.max(0, i - PARAMS.window + 1);
    const win = candles.slice(off, i + 1); // endet bei i -> keine Zukunft
    const dets = detect(win);
    for (const d of dets) {
      const eventAbs = off + d.eventIdx;
      const ev = `${d.family}|${d.dir}|${d.state}|${eventAbs}`;
      if (seenEvent.has(ev)) continue;
      seenEvent.add(ev);
      const k = `${d.family}|${d.dir}|${d.state}`;
      const prev = lastByKey.get(k);
      if (prev !== undefined && eventAbs - prev < COOLDOWN) continue; // überlappende Kopie derselben Bewegung
      lastByKey.set(k, eventAbs);
      out.push({
        id: snapId(coin, interval, d, candles[eventAbs][T]),
        coin, interval,
        family: d.family, dir: d.dir, state: d.state,
        decisionAbs: i, eventAbs, levelAbs: off + d.levelIdx,
        time: candles[i][T], eventTime: candles[eventAbs][T], levelTime: candles[off + d.levelIdx][T],
        level: d.level, extreme: d.extreme, atrAbs: d.atr,
        atrPct: d.atr / candles[i][C],
        // Funding: nur Stunden, die beim Schluss der Entscheidungskerze schon feststanden
        features: { ...d.features, funding: fundingAt(funding, candles[i][T] + IV_MS[interval]) },
        shape: d.shape, age: d.age,
        eventsAbs: d.events.map((e) => ({ kind: e.kind, idx: off + e.idx })),
        confirmAbs: d.confirmIdx >= 0 ? off + d.confirmIdx : null,
        needPrice: d.needPrice,
      });
    }
  }
  return out;
}

/** dataset: { series: { key: {coin, interval, candles} } }, funding: { BTC: {t0, step, rates}, ... } */
export function buildLibrary(dataset, funding = {}) {
  const snaps = [];
  const series = {};
  for (const [key, s] of Object.entries(dataset.series)) {
    series[key] = s;
    for (const snap of buildSeriesSnaps(s.coin, s.interval, s.candles, { funding: funding[s.coin] })) {
      snap.seriesKey = key;
      snaps.push(snap);
    }
  }
  const byId = new Map(snaps.map((s) => [s.id, s]));
  return { snaps, series, byId };
}
