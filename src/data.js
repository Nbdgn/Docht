// Marktdaten: zuerst Live von Hyperliquid, sonst der mitgelieferte echte Datensatz.
import { IV_MS } from './library.js';
import { marketOf, MARKETS } from './markets.js';

export const API = 'https://api.hyperliquid.xyz/info';
const IVX = { ...IV_MS, '1m': 60_000 };
// Maximalhebel laut Hyperliquid-Endpunkt „meta“ (Stand 01.12.2026); live wird der aktuelle Wert genutzt.
export const MAX_LEV_FALLBACK = Object.fromEntries(Object.entries(MARKETS).map(([k, m]) => [k, m.maxLev]));

export async function loadLive(coin, interval, { bars = 260, timeoutMs = 8000 } = {}) {
  const now = Date.now();
  const body = { type: 'candleSnapshot', req: { coin: marketOf(coin).api, interval, startTime: now - bars * IVX[interval], endTime: now } };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rows = await r.json();
    if (!Array.isArray(rows) || rows.length < 80) throw new Error('zu wenige Kerzen');
    const candles = rows.map((x) => [x.t, +x.o, +x.h, +x.l, +x.c, +x.v]);
    const running = rows[rows.length - 1].T >= Date.now();
    return { candles, running, source: 'live', fetchedAt: Date.now() };
  } finally {
    clearTimeout(timer);
  }
}

export function loadBundled(dataset, coin, interval, bars = 260) {
  const s = dataset.series[`${coin}_${interval}`];
  return { candles: s.candles.slice(-bars), running: false, source: 'bundled', fetchedAt: dataset.meta.fetchedAt };
}

async function post(body, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(timer); }
}

/** Aktuelle Marktdaten: Funding (diese Stunde), Open Interest, Markpreis, 24-h-Volumen. */
export async function loadMarketCtx(coin) {
  const mk = marketOf(coin);
  const [meta, ctxs] = await post(mk.dex ? { type: 'metaAndAssetCtxs', dex: mk.dex } : { type: 'metaAndAssetCtxs' });
  const i = meta.universe.findIndex((u) => u.name === mk.api);
  if (i < 0) throw new Error('Coin nicht gefunden');
  const c = ctxs[i];
  return { funding: +c.funding, openInterest: +c.openInterest, markPx: +c.markPx, dayNtlVlm: +c.dayNtlVlm, maxLeverage: meta.universe[i].maxLeverage, growthMode: meta.universe[i].growthMode === 'enabled', deployerFeeScale: meta.universe[i].deployerFeeScale != null ? +meta.universe[i].deployerFeeScale : null, at: Date.now() };
}

/** Funding-Historie der letzten Stunden (für den Ø 8 h). */
export async function loadFundingHistory(coin, hours = 30) {
  return post({ type: 'fundingHistory', coin: marketOf(coin).api, startTime: Date.now() - hours * 3_600_000 });
}

/** Kerzen in einem Zeitraum (geschlossene und ggf. laufende). */
export async function loadRange(coin, interval, startTime, endTime, { timeoutMs = 9000 } = {}) {
  const rows = await post({ type: 'candleSnapshot', req: { coin: marketOf(coin).api, interval, startTime, endTime } }, timeoutMs);
  if (!Array.isArray(rows) || !rows.length) throw new Error('keine Kerzen');
  return { candles: rows.map((x) => [x.t, +x.o, +x.h, +x.l, +x.c, +x.v]), lastClose: rows[rows.length - 1].T, fetchedAt: Date.now() };
}
