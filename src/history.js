// Historische Bilanz des Standardplans je Muster (Familie, Richtung, Zustand).
// Wird zur Laufzeit aus dem mitgelieferten Datensatz berechnet – keine fest eingebauten Zahlen.
// Dieselbe Funktion speist die Musterkarte und den Chat.
import { computeOutcome, HORIZON } from './outcome.js';
import { groupOf, feesOf, GROUP_LABEL } from './markets.js';

/**
 * snaps: Fallsammlung; candlesOf(snap) liefert die Kerzen der Serie.
 * Ergebnis:
 *   n          Fälle mit vollständigen HORIZON Folgekerzen
 *   incomplete Fälle am Datenende (ausgeschlossen)
 *   target     Ziel vor Stop      stop  Stop vor Ziel
 *   ambiguous  Stop und Ziel in derselben Kerze (Reihenfolge unklar, ausgeschlossen)
 *   open       weder Stop noch Ziel in HORIZON Kerzen (zum Schluss bewertet)
 *   hitRate    target / (target + stop)   denom = target + stop
 *   avgNetR    Ø Netto-R nach Gebühren über target + stop + open (ohne ambiguous)
 */
export function patternHistory(snaps, candlesOf, { family, dir, state, coin = 'BTC' }) {
  const group = groupOf(coin);
  const out = { family, dir, state, group, groupLabel: GROUP_LABEL[group], n: 0, incomplete: 0, target: 0, stop: 0, ambiguous: 0, open: 0, sumR: 0, nR: 0, from: Infinity, to: -Infinity, coins: new Set(), intervals: new Set() };
  for (const s of snaps) {
    if (s.family !== family || s.dir !== dir || s.state !== state || groupOf(s.coin) !== group) continue;
    const o = computeOutcome(candlesOf(s), s);
    if (!o.complete) { out.incomplete++; continue; }
    out.n++;
    out.from = Math.min(out.from, s.time); out.to = Math.max(out.to, s.time);
    out.coins.add(s.coin); out.intervals.add(s.interval);
    const h = o.plan.hit;
    if (h === 'target') out.target++;
    else if (h === 'stop') out.stop++;
    else if (h === 'ambiguous') out.ambiguous++;
    else out.open++;
    if (o.plan.netR != null) { out.sumR += o.plan.netR; out.nR++; }
  }
  out.denom = out.target + out.stop;
  out.hitRate = out.denom ? out.target / out.denom : null;
  out.avgNetR = out.nR ? out.sumR / out.nR : null;
  out.coins = [...out.coins].sort();
  out.intervals = ['15m', '1h', '4h'].filter((x) => out.intervals.has(x));
  out.horizon = HORIZON;
  out.fee = feesOf(coin).roundtrip;
  return out;
}

export const STANDARD_PLAN = {
  entry: 'Einstieg zum Schlusskurs der Entscheidungskerze (Market).',
  stop: 'Stop 0,1 ATR hinter dem Extrem des Musters (tiefster Docht bei Long, höchster bei Short).',
  target: 'Ziel 2R: doppelter Stop-Abstand in Trade-Richtung.',
  fees: 'Gebühren für Ein- und Ausstieg zusammen (Taker) je nach Markt, umgerechnet in R.',
  window: `Beobachtung ${HORIZON} Kerzen nach der Entscheidung. Treffen Stop und Ziel dieselbe Kerze, ist die Reihenfolge unklar – solche Fälle zählen nicht mit.`,
};

const pctTxt = (x) => Math.round(x * 100) + ' %';
const rTxt = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' R';
const monthTxt = (ms) => new Date(ms).toLocaleDateString('de-DE', { month: '2-digit', year: 'numeric' });

/** Gemeinsame Texte für Musterkarte und Chat – identische Zahlen an beiden Stellen. */
export function historyText(h) {
  if (!h || !h.n) return { empty: true, line: 'Für dieses Muster gibt es im Datensatz keine abgeschlossenen Fälle.' };
  const quote = h.denom ? `${pctTxt(h.hitRate)} Ziel vor Stop (${h.target} von ${h.denom})` : 'keine entschiedenen Fälle';
  const avg = h.avgNetR != null ? `Ø ${rTxt(h.avgNetR)} netto` : 'kein Durchschnitt';
  const sign = h.avgNetR == null ? 'ohne Ergebnis' : h.avgNetR < 0 ? 'nach Gebühren historisch negativ' : 'nach Gebühren historisch positiv';
  return {
    empty: false,
    quote, avg, sign,
    line: `${quote} · ${avg} · ${h.n} Fälle`,
    period: `${monthTxt(h.from)}–${monthTxt(h.to)} · ${h.coins.join(' + ')} · ${h.intervals.join(', ')} · Gebühren ${(h.fee * 100).toLocaleString('de-DE', { maximumFractionDigits: 3 })} % hin und zurück`,
    split: `Entschieden ${h.denom} · offen nach ${h.horizon} Kerzen ${h.open} · uneindeutig ${h.ambiguous}${h.incomplete ? ` · am Datenende ohne volle ${h.horizon} Kerzen ${h.incomplete} (nicht gezählt)` : ''}`,
    sentence: h.avgNetR == null ? 'Zu wenige Fälle für eine Aussage.'
      : `Von ${h.denom} entschiedenen Fällen erreichte der Standardplan ${h.target}-mal zuerst das Ziel; über alle ${h.nR} gewerteten Fälle brachte ein Trade im Schnitt ${rTxt(h.avgNetR)} nach Gebühren.`,
  };
}
