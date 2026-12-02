// Funding-Hilfen. Alle Werte stammen von Hyperliquid (fundingHistory / metaAndAssetCtxs).
// Hyperliquid zahlt stündlich. Der neutrale Grundwert ist 0,00125 % pro Stunde ≈ 11 % p. a.

export const BASE_RATE = 0.0000125;
export const annual = (rate) => rate * 24 * 365 * 100; // in % p. a.

/**
 * Durchschnittliche Funding-Rate der letzten `hours` Stunden, die bis `time` (ms) schon feststanden.
 * f: { t0, step, rates[] } – rates[k] gehört zum Zeitpunkt t0 + k*step.
 */
export function fundingAt(f, time, hours = 8) {
  if (!f) return null;
  const k = Math.floor((time - f.t0) / f.step); // letzter Eintrag mit Zeit <= time
  if (k < 0) return null;
  const last = Math.min(k, f.rates.length - 1);
  if (k - last > 2) return null; // Historie endet zu früh -> kein Wert statt eines falschen
  let s = 0, n = 0;
  for (let j = Math.max(0, last - hours + 1); j <= last; j++) if (f.rates[j] != null) { s += f.rates[j]; n++; }
  return n ? annual(s / n) : null;
}

/** Live-Liste [{time, fundingRate}] in dasselbe Format bringen. */
export function fromHistory(rows) {
  if (!rows?.length) return null;
  const step = 3_600_000;
  const t0 = Math.floor(rows[0].time / step) * step;
  const rates = [];
  for (const r of rows) rates[Math.floor((r.time - t0) / step)] = +r.fundingRate;
  for (let i = 0; i < rates.length; i++) if (rates[i] === undefined) rates[i] = null;
  return { t0, step, rates };
}

/** Einordnung für Anfänger – nur Beschreibung, kein Signal. */
export function fundingLabel(ann, baseAnn = annual(BASE_RATE)) {
  if (ann == null) return { text: 'keine Daten', tone: 'muted' };
  ann = ann - baseAnn + annual(BASE_RATE); // auf den Normalwert des Markts beziehen
  if (ann >= 30) return { text: 'Longs zahlen deutlich mehr als üblich – viele sind long', tone: 'warn' };
  if (ann >= 15) return { text: 'Longs zahlen etwas mehr als üblich', tone: 'muted' };
  if (ann >= 5) return { text: 'Normalwert – keine Seite auffällig überfüllt', tone: 'muted' };
  if (ann >= -5) return { text: 'unter Normalwert – Long-Seite abgekühlt', tone: 'muted' };
  return { text: 'Shorts zahlen – viele sind short', tone: 'warn' };
}
