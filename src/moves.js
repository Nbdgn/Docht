// Findet die Kursbewegung, nach der gefragt wird – nur aus Kerzen, ohne Wertung der Frage.
// Kerze: [zeitMs, open, high, low, close, volumen]. Reine Funktionen.

const O = 1, H = 2, L = 3, C = 4, V = 5;

function std(xs) {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Übliche Schwankung je Kerze (Standardabweichung der Log-Renditen) aus den Kerzen [from, to). */
export function barVol(c, from, to) {
  const r = [];
  for (let i = Math.max(1, from); i < to; i++) r.push(Math.log(c[i][C] / c[i - 1][C]));
  return std(r);
}

function volumeRatio(c, s, e, baseFrom) {
  let sum = 0; for (let i = s; i <= e; i++) sum += c[i][V];
  let bs = 0, bn = 0; for (let i = Math.max(0, baseFrom); i < s; i++) { bs += c[i][V]; bn++; }
  if (!bn || !(bs > 0)) return null;
  return sum / (e - s + 1) / (bs / bn);
}

/**
 * Beginn = erste Kerze, ab der der Kurs nachhaltig in Bewegungsrichtung läuft:
 * die nächsten 5 Kerzen bewegen sich um mehr als 2,5 übliche Schwankungen, und der Kurs fällt danach
 * nicht mehr deutlich unter den Ausgangspunkt zurück. So zieht ein zufälliges Tief davor den Beginn nicht nach vorn.
 */
function refine(c, s, e, dir, vol) {
  const sg = dir === 'up' ? 1 : -1;
  const theta = 2.5 * vol * Math.sqrt(5);
  // Knick-Suche: Steigung der 8 Kerzen danach minus Steigung der 8 Kerzen davor – größter Unterschied = Beginn
  let a = s, bestK = -Infinity;
  for (let i = Math.max(9, s - 15); i <= Math.min(e - 2, s + 15); i++) {
    const after = sg * Math.log(c[Math.min(e, i + 7)][C] / c[i - 1][C]);
    if (after < theta) continue;
    let holds = true;
    for (let j = i; j <= e && holds; j++) if (sg * Math.log(c[j][C] / c[i - 1][C]) < -2 * vol) holds = false;
    if (!holds) continue;
    const before = sg * Math.log(c[i - 1][C] / c[i - 9][C]);
    const k = after - before;
    if (k > bestK) { bestK = k; a = i; }
  }
  let b = e;
  for (let i = a; i <= e; i++) if (dir === 'up' ? c[i][H] > c[b][H] : c[i][L] < c[b][L]) b = i;
  return [a, b];
}

function describe(c, a, b, dir, ivMs, baseFrom, z) {
  const startPx = c[a - 1] ? c[a - 1][C] : c[a][O]; // Ausgangspunkt: Schluss der Kerze vor dem Beginn
  const endPx = dir === 'up' ? c[b][H] : c[b][L];
  const lastPx = c[c.length - 1][C];
  return {
    notable: true, dir,
    startIdx: a, endIdx: b,
    start: c[a][0], end: c[b][0] + ivMs, ivMs,
    startPx, endPx, pct: endPx / startPx - 1,
    lastPx, sinceStartPct: lastPx / startPx - 1,
    volRatio: volumeRatio(c, a, b, baseFrom),
    z,
  };
}

/**
 * Jüngste auffällige Bewegung.
 * c: Kerzen (aufsteigend), ivMs: Kerzenlänge.
 * opts.lookback: wie weit zurück gesucht wird (Kerzen), opts.maxLen: max. Länge der Bewegung,
 * opts.minPct: Mindestgröße, opts.minZ: Mindeststärke relativ zur üblichen Schwankung.
 */
export function latestMove(c, ivMs, { lookback = 180, maxLen = 90, minPct = 0.006, minZ = 3.5 } = {}) {
  const n = c.length;
  if (n < 60) return { notable: false, reason: 'zu wenige Kerzen' };
  const baseFrom = Math.max(1, n - lookback - 24 * 3_600_000 / ivMs);
  const vol = barVol(c, baseFrom, Math.max(baseFrom + 10, n - lookback)) || barVol(c, 1, n);
  let best = null;
  for (let e = n - 1; e >= Math.max(1, n - lookback); e--) {
    for (let s = Math.max(1, e - maxLen); s <= e - 2; s++) {
      const r = Math.log(c[e][C] / c[s - 1][C]);
      const z = Math.abs(r) / (vol * Math.sqrt(e - s + 1));
      if (z < minZ || Math.abs(Math.expm1(r)) < minPct) continue;
      // jüngere Bewegungen bevorzugen: erste gefundene Endkerze (von hinten) mit höchster Stärke
      if (!best || z > best.z) best = { s, e, z, dir: r > 0 ? 'up' : 'down' };
    }
    if (best) break; // jüngste Endkerze mit auffälliger Bewegung gefunden
  }
  if (!best) {
    const w = Math.min(n - 1, Math.round(2 * 3_600_000 / ivMs));
    let hi = -Infinity, lo = Infinity;
    for (let i = n - w; i < n; i++) { hi = Math.max(hi, c[i][H]); lo = Math.min(lo, c[i][L]); }
    return {
      notable: false, reason: 'normal',
      windowMs: w * ivMs, rangePct: hi / lo - 1, typicalPct: Math.expm1(vol * Math.sqrt(w)) * 2,
      changePct: c[n - 1][C] / c[n - 1 - w][C] - 1, from: c[n - w][0], to: c[n - 1][0] + ivMs,
    };
  }
  // Ausdehnung: so lange erweitern, wie der Kurs in dieselbe Richtung weiterläuft
  const [a, b] = refine(c, best.s, best.e, best.dir, vol);
  return describe(c, a, b, best.dir, ivMs, baseFrom, best.z);
}

/**
 * Bewegung um eine angeklickte Kerze (Zeitpunkt t, Chart-Intervall chartIv) – z. B. „dieser Dip“.
 * Sucht im Fenster [t - 6 Chart-Kerzen, t + 1 Chart-Kerze] die größte Strecke Hoch→Tief bzw. Tief→Hoch.
 */
export function moveAround(c, ivMs, t, chartIvMs) {
  const from = t - 6 * chartIvMs, to = t + 2 * chartIvMs;
  const idx = [];
  for (let i = 0; i < c.length; i++) if (c[i][0] >= from && c[i][0] < to) idx.push(i);
  if (idx.length < 3) return { notable: false, reason: 'keine Daten für diesen Zeitpunkt' };
  let bestDown = null, bestUp = null;
  let peak = idx[0], trough = idx[0];
  for (const i of idx) {
    if (c[i][H] > c[peak][H]) peak = i;
    if (c[i][L] < c[trough][L]) trough = i;
    const dd = c[i][L] / c[peak][H] - 1; if (!bestDown || dd < bestDown.pct) bestDown = { a: peak, b: i, pct: dd };
    const ru = c[i][H] / c[trough][L] - 1; if (!bestUp || ru > bestUp.pct) bestUp = { a: trough, b: i, pct: ru };
  }
  const pick = Math.abs(bestDown.pct) >= bestUp.pct ? { ...bestDown, dir: 'down' } : { ...bestUp, dir: 'up' };
  const vol = barVol(c, Math.max(1, idx[0] - 288), idx[0]) || barVol(c, 1, c.length);
  const z = Math.abs(Math.log(1 + pick.pct)) / (vol * Math.sqrt(pick.b - pick.a + 1) || 1);
  const out = describe(c, pick.a, pick.b, pick.dir, ivMs, pick.a - Math.round(24 * 3_600_000 / ivMs), z);
  out.notable = z >= 2.5 && Math.abs(pick.pct) >= 0.004;
  out.picked = t;
  return out;
}

/** Veränderung eines anderen Markts im selben Zeitraum (nächstgelegene Kerzen). */
export function changeBetween(c, ivMs, start, end) {
  if (!c?.length) return null;
  const at = (t) => { let k = -1; for (let i = 0; i < c.length; i++) { if (c[i][0] <= t) k = i; else break; } return k; };
  const a = at(start), b = at(end - ivMs);
  if (a < 0 || b < 0 || b <= a) return null;
  return c[b][C] / c[a][O] - 1;
}
