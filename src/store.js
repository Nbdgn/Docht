// Lokale Ablage (nur in diesem Browser). Keine Wallet-, Konto- oder Trade-Daten.
const KEY_FAV = 'docht.favorites.v1';
const KEY_PRACTICE = 'docht.practice.v1';
const KEY_PREFS = 'docht.prefs.v1';

function read(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export const favorites = () => read(KEY_FAV, []);
export const isFavorite = (caseId) => favorites().some((f) => f.caseId === caseId);
export function saveFavorite(caseId, note, context) {
  const list = favorites().filter((f) => f.caseId !== caseId);
  list.unshift({ caseId, note: (note || '').slice(0, 280), context, savedAt: Date.now() });
  return write(KEY_FAV, list);
}
export function updateNote(caseId, note) {
  write(KEY_FAV, favorites().map((f) => (f.caseId === caseId ? { ...f, note: note.slice(0, 280) } : f)));
}
export function removeFavorite(caseId) { write(KEY_FAV, favorites().filter((f) => f.caseId !== caseId)); }

export const practiceLog = () => read(KEY_PRACTICE, []);
export function addPractice(entry) { const l = practiceLog(); l.push(entry); write(KEY_PRACTICE, l.slice(-500)); }

export const prefs = () => read(KEY_PREFS, { coin: 'BTC', interval: '1h' });
export const setPrefs = (p) => write(KEY_PREFS, { ...prefs(), ...p });

// Open Interest: Hyperliquid liefert keine Historie. Docht merkt sich deshalb lokal
// alle 10 Minuten einen Wert (max. 8 Tage), solange die App offen ist.
const KEY_OI = 'docht.oi.v1';
export function recordOI(coin, oi, at = Date.now()) {
  const all = read(KEY_OI, {});
  const list = (all[coin] || []).filter((x) => at - x[0] < 8 * 86_400_000);
  if (!list.length || at - list[list.length - 1][0] >= 10 * 60_000) list.push([at, oi]);
  all[coin] = list;
  write(KEY_OI, all);
}
/** Veränderung ggü. dem Wert von vor ~24 h (oder dem ältesten, wenn mind. 1 h alt). */
export function oiChange(coin, oi, now = Date.now()) {
  const list = read(KEY_OI, {})[coin] || [];
  if (!list.length) return null;
  const day = list.filter((x) => now - x[0] >= 20 * 3_600_000);
  const ref = day.length ? day[day.length - 1] : list[0];
  if (now - ref[0] < 3_600_000) return null;
  return { pct: oi / ref[1] - 1, since: ref[0] };
}

// Aufgedeckte Fälle: ab dann zählt jeder neue Plan als „nach dem Aufdecken“.
const KEY_REVEALED = 'docht.revealed.v1';
export const isRevealed = (caseId) => read(KEY_REVEALED, []).includes(caseId);
export function markRevealed(caseId) {
  const l = read(KEY_REVEALED, []);
  if (!l.includes(caseId)) { l.push(caseId); write(KEY_REVEALED, l.slice(-2000)); }
}

// Eigene Pläne je Fall. Jede Speicherung ist ein eigener Versuch; nichts wird überschrieben.
const KEY_PLANS = 'docht.plans.v1';
export const plansFor = (caseId) => read(KEY_PLANS, {})[caseId] || [];
export function savePlan(caseId, plan) {
  const all = read(KEY_PLANS, {});
  const list = all[caseId] || [];
  const entry = { n: list.length + 1, plan, savedAt: Date.now(), afterReveal: isRevealed(caseId) };
  list.push(entry);
  all[caseId] = list.slice(-20);
  write(KEY_PLANS, all);
  return entry;
}

export const fxRate = () => read(KEY_PREFS, {}).fx ?? null;
export const setFxRate = (fx) => setPrefs({ fx });

// Persönliche Regeln (erst nach „Regeln übernehmen“ als bestätigt markiert)
const KEY_RULES = 'docht.rules.v1';
export const loadRules = (fallback) => read(KEY_RULES, null) || fallback;
export const saveRules = (r) => write(KEY_RULES, r);

// In Docht erfasste Trades (Grundlage für das Tageslimit)
const KEY_TRADES = 'docht.trades.v1';
export const trades = () => read(KEY_TRADES, []);
export function logTrade(t) { const l = trades(); l.push({ ...t, loggedAt: Date.now() }); write(KEY_TRADES, l.slice(-500)); return l.length; }
export function tradesOn(day = new Date()) {
  const k = day.toDateString();
  return trades().filter((t) => new Date(t.at ?? t.loggedAt).toDateString() === k);
}
