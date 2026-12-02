// Anzeigewährung und Zeitzone.
// Intern rechnet Docht immer in USD (so liefert Hyperliquid die Kurse). Angezeigt wird – wie in Phantom –
// standardmäßig in Euro. Umrechnung mit dem EUR/USD-Kurs von Hyperliquid (Markt xyz:EUR), live abgerufen.

export const TZ = 'Europe/Berlin';
const API = 'https://api.hyperliquid.xyz/info';
const KEY = 'docht.fx';
const FALLBACK_RATE = 1.087; // USD je 1 € (Stand 02.12.2026), nur falls nie live abgerufen

function readStore() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
function writeStore(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* privat */ } }

const saved = readStore();
export const FX = {
  ccy: saved.ccy === 'USD' ? 'USD' : 'EUR',
  rate: saved.rate > 0.5 && saved.rate < 2 ? saved.rate : FALLBACK_RATE, // USD je 1 €
  at: saved.at || 0,
  live: false,
};

export const isEur = () => FX.ccy === 'EUR';
/** USD-Preis -> Anzeigewährung */
export const toDisp = (usd) => (isEur() ? usd / FX.rate : usd);
/** Eingabe in Anzeigewährung -> USD */
export const fromDisp = (v) => (isEur() ? v * FX.rate : v);
export const cur = () => (isEur() ? '€' : '$');

export function setCcy(ccy) {
  FX.ccy = ccy === 'USD' ? 'USD' : 'EUR';
  writeStore({ ccy: FX.ccy, rate: FX.rate, at: FX.at });
}

export async function loadFx({ timeoutMs = 6000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'allMids', dex: 'xyz' }), signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const rate = +(await r.json())['xyz:EUR'];
    if (!(rate > 0.5 && rate < 2)) throw new Error('EUR-Kurs fehlt');
    FX.rate = rate; FX.at = Date.now(); FX.live = true;
    writeStore({ ccy: FX.ccy, rate, at: FX.at });
    return rate;
  } finally { clearTimeout(t); }
}

/** Für Testzwecke */
export function __setFx(rate, ccy) { FX.rate = rate; if (ccy) FX.ccy = ccy; }
