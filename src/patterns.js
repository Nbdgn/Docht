// Mustererkennung. Reine Funktionen ohne DOM.
//
// Grundsatz: detect(window) bekommt ausschließlich abgeschlossene Kerzen bis
// einschließlich der Entscheidungskerze (letztes Element). Spätere Kerzen
// existieren für diese Funktion nicht – damit kann kein Blick in die Zukunft
// in Erkennung oder Merkmale einfließen.
//
// Kerze: [zeitMs, open, high, low, close, volumen]

export const T = 0, O = 1, H = 2, L = 3, C = 4, V = 5;

export const PARAMS = {
  atrLen: 14,
  pivotK: 4,          // Kerzen rechts vom Pivot -> ein Tief ist erst k Kerzen später "bekannt"
  pivotLeft: 20,      // Pivot muss tiefstes Tief der 20 Kerzen davor sein (signifikant)
  lookback: 150,      // wie alt eine Marke höchstens sein darf (Kerzen)
  minAge: 8,          // wie alt eine Marke mindestens sein muss
  window: 200,        // so viele Kerzen bekommt detect() höchstens
  shapeLen: 40,       // Länge des Kursverlaufs für den Formvergleich
};

export const FAMILIES = {
  test: {
    key: 'test', name: 'Test & Abprall',
    long: 'Test einer Unterstützung', short: 'Test eines Widerstands',
    rule: {
      long: [
        'Marke = früheres Tief (tiefstes der 20 Kerzen davor), mind. 4 Kerzen vor dem Test bestätigt und seitdem nicht unterschritten.',
        'Annäherung von oben: In den 12 Kerzen davor lag der Kurs mind. 1,2 ATR über der Marke; die 5 Kerzen davor berührten sie nicht.',
        'Testkerze: Tief zwischen 0,1 ATR unter und 0,35 ATR über der Marke, Schluss über der Marke.',
        'Bestätigt, sobald eine spätere Kerze über dem Hoch der Testkerze schließt. Ungültig bei Schluss > 0,1 ATR unter der Marke.',
      ],
    },
  },
  sweep: {
    key: 'sweep', name: 'Sweep & Reclaim',
    long: 'Sweep unter ein Tief', short: 'Sweep über ein Hoch',
    rule: {
      long: [
        'Marke = früheres Tief, mind. 4 Kerzen vor dem Sweep bestätigt und seitdem unberührt.',
        'Annäherung von oben: In den 12 Kerzen davor lag der Kurs mind. 1 ATR über der Marke.',
        'Sweep: Tief mind. 0,1 ATR unter der Marke, aber höchstens 2,5 ATR (sonst eher echter Bruch).',
        'Reclaim: Schluss zurück über der Marke innerhalb von 2 Kerzen. Ohne Schluss darüber ist es nur ein Bruch ("Reclaim offen").',
        'Bestätigt, sobald eine spätere Kerze über dem Hoch der Reclaim-Kerze schließt. Ungültig bei erneutem Schluss unter der Marke.',
      ],
    },
  },
  retest: {
    key: 'retest', name: 'Ausbruch & Rücktest',
    long: 'Ausbruch nach oben, Rücktest von oben', short: 'Ausbruch nach unten, Rücktest von unten',
    rule: {
      long: [
        'Marke = früheres Hoch, vor dem Ausbruch bestätigt.',
        'Ausbruch: erster Schluss mind. 0,25 ATR über der Marke (die 8 Kerzen davor schlossen darunter).',
        'Danach Abstand: Hoch mind. 1 ATR über der Marke.',
        'Rücktest: Kurs kommt von oben bis auf 0,4 ATR an die Marke zurück; kein Schluss mehr als 0,25 ATR darunter.',
        'Bestätigt, sobald eine spätere Kerze über dem Hoch der Rücktest-Kerze schließt.',
      ],
    },
  },
};

export const EVENT_LABEL = {
  break: 'Bruch', reclaim: 'Rückeroberung', confirm: 'Bestätigung',
  touch: 'Test', breakout: 'Ausbruch', retest: 'Rücktest',
};
export const EVENT_SHORT = {
  break: 'Bruch', reclaim: 'Zurück', confirm: 'Bestätigt', touch: 'Test', breakout: 'Ausbruch', retest: 'Rücktest',
};

/** Ereignisse auf derselben Kerze zusammenfassen: [{idx, kinds:[…]}] */
export function mergeEvents(events) {
  const m = new Map();
  for (const e of events) { if (!m.has(e.idx)) m.set(e.idx, []); m.get(e.idx).push(e.kind); }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([idx, kinds]) => ({ idx, kinds }));
}

export const STATE_LABEL = {
  early: 'Entsteht · Reclaim offen',
  forming: 'Entsteht',
  confirmed: 'Bestätigt',
};

// ---------- Hilfsfunktionen ----------

export function atr(a, end, len = PARAMS.atrLen) {
  const from = Math.max(1, end - len + 1);
  let sum = 0, n = 0;
  for (let j = from; j <= end; j++) {
    const pc = a[j - 1][C];
    sum += Math.max(a[j][H] - a[j][L], Math.abs(a[j][H] - pc), Math.abs(a[j][L] - pc));
    n++;
  }
  return n ? sum / n : a[end][H] - a[end][L];
}

function minLow(a, from, to) { let m = Infinity; for (let j = Math.max(0, from); j <= to; j++) m = Math.min(m, a[j][L]); return m; }
function maxHigh(a, from, to) { let m = -Infinity; for (let j = Math.max(0, from); j <= to; j++) m = Math.max(m, a[j][H]); return m; }

// Signifikante Tiefs: tiefer als die 20 Kerzen davor, nicht unterboten in den k Kerzen danach.
export function pivotLows(a, k = PARAMS.pivotK, left = PARAMS.pivotLeft) {
  const out = [];
  for (let p = left; p <= a.length - 1 - k; p++) {
    const lo = a[p][L];
    let ok = true;
    for (let j = p - left; j < p && ok; j++) if (a[j][L] <= lo) ok = false;
    for (let j = p + 1; j <= p + k && ok; j++) if (a[j][L] < lo) ok = false;
    if (ok) out.push({ idx: p, price: lo, knownAt: p + k });
  }
  return out;
}

// Spiegelung an der Nulllinie: aus einer Short-Situation wird eine Long-Situation.
// So gilt exakt dieselbe Regel für beide Richtungen.
export function mirror(a) {
  return a.map((x) => [x[T], -x[O], -x[L], -x[H], -x[C], x[V]]);
}

function volRatio(a, e) {
  let s = 0, n = 0;
  for (let j = Math.max(0, e - 20); j < e; j++) { s += a[j][V]; n++; }
  return n && s > 0 ? a[e][V] / (s / n) : 1;
}

function candleShape(x) {
  const range = Math.max(x[H] - x[L], 1e-9);
  return {
    lowerWick: (Math.min(x[O], x[C]) - x[L]) / range, // Anteil unterer Docht
    closePos: (x[C] - x[L]) / range,                  // 0 = Schluss am Tief, 1 = am Hoch
  };
}

function trendAtr(a, e, A) {
  const from = Math.max(0, e - 48);
  return (a[e][C] - a[from][C]) / A;
}

// Kursverlauf vor der Entscheidung, relativ zur Marke in ATR-Einheiten.
function shapeOf(a, last, level, A) {
  const n = PARAMS.shapeLen;
  const out = [];
  for (let j = last - n + 1; j <= last; j++) {
    const x = a[Math.max(0, j)];
    out.push(+((x[C] - level) / A).toFixed(3));
  }
  return out;
}

// ---------- Long-Regeln (Short = gespiegelt) ----------

function detectSweepLong(a, lows) {
  const last = a.length - 1;
  const { minAge, lookback } = PARAMS;
  for (let s = last; s >= last - 6 && s > 30; s--) {
    const A = atr(a, s - 1);
    let best = null;
    for (const lv of lows) {
      if (lv.knownAt >= s || s - lv.idx < minAge || s - lv.idx > lookback) continue;
      if (minLow(a, lv.idx + 1, s - 1) < lv.price - 0.05 * A) continue; // Marke schon vorher verletzt
      if (!(a[s][L] < lv.price - 0.1 * A)) continue;
      const depth = (lv.price - a[s][L]) / A;
      if (depth > 2.5) continue;
      const approach = (maxHigh(a, s - 12, s - 1) - lv.price) / A;
      if (approach < 1.0) continue;
      let r = -1;
      for (let j = s; j <= Math.min(last, s + 2); j++) if (a[j][C] > lv.price) { r = j; break; }
      let state, confirmIdx = -1;
      if (r < 0) {
        if (last - s > 1) continue; // kein Reclaim -> Bruch, kein Sweep
        state = 'early';
      } else {
        let failed = false, confirmed = false;
        for (let j = r + 1; j <= last; j++) {
          if (a[j][C] < lv.price) { failed = true; break; }
          if (a[j][C] > a[r][H]) { confirmed = true; confirmIdx = j; break; }
        }
        if (failed) continue;
        if (!confirmed && last - r > 4) continue; // zu alt, keine Folgebewegung
        state = confirmed ? 'confirmed' : 'forming';
      }
      const age = s - lv.idx;
      if (!best || age > best.age) {
        const cs = candleShape(a[s]);
        best = {
          family: 'sweep', state, level: lv.price, levelIdx: lv.idx, levelKnownAt: lv.knownAt,
          eventIdx: s, reclaimIdx: r, confirmIdx, atr: A, age,
          // Schluss, der für den nächsten Schritt nötig ist
          needPrice: r < 0 ? lv.price : a[r][H],
          events: [{ kind: 'break', idx: s }, ...(r >= 0 ? [{ kind: 'reclaim', idx: r }] : []), ...(confirmIdx >= 0 ? [{ kind: 'confirm', idx: confirmIdx }] : [])],
          extreme: minLow(a, s, last),
          features: {
            depth, approach, wick: cs.lowerWick, closePos: cs.closePos,
            reclaimed: r >= 0 ? 1 : 0, reclaimBars: r >= 0 ? r - s : 3,
            volRatio: volRatio(a, s), trend: trendAtr(a, s - 1, A), age,
          },
        };
      }
    }
    if (best) return best;
  }
  return null;
}

function detectTestLong(a, lows) {
  const last = a.length - 1;
  const { minAge, lookback } = PARAMS;
  for (let t = last; t >= last - 4 && t > 30; t--) {
    const A = atr(a, t - 1);
    let best = null;
    for (const lv of lows) {
      if (lv.knownAt >= t || t - lv.idx < minAge || t - lv.idx > lookback) continue;
      if (minLow(a, lv.idx + 1, t - 1) < lv.price - 0.1 * A) continue;
      if (minLow(a, t - 5, t - 1) <= lv.price + 0.35 * A) continue; // frische Ankunft
      const dist = (a[t][L] - lv.price) / A;
      if (dist > 0.35 || dist < -0.1) continue;
      if (a[t][C] < lv.price) continue;
      const approach = (maxHigh(a, t - 12, t - 1) - lv.price) / A;
      if (approach < 1.2) continue;
      let failed = false, confirmed = false, confirmIdx = -1;
      for (let j = t + 1; j <= last; j++) {
        if (a[j][C] < lv.price - 0.1 * A) { failed = true; break; }
        if (a[j][C] > a[t][H]) { confirmed = true; confirmIdx = j; break; }
      }
      if (failed) continue;
      let touches = 0;
      for (let j = lv.knownAt + 1; j < t - 5; j++) if (Math.abs(a[j][L] - lv.price) <= 0.35 * A) touches++;
      const age = t - lv.idx;
      if (!best || age > best.age) {
        const cs = candleShape(a[t]);
        best = {
          family: 'test', state: confirmed ? 'confirmed' : 'forming', level: lv.price, levelIdx: lv.idx,
          levelKnownAt: lv.knownAt, eventIdx: t, confirmIdx, atr: A, age, extreme: minLow(a, t, last),
          needPrice: a[t][H],
          events: [{ kind: 'touch', idx: t }, ...(confirmIdx >= 0 ? [{ kind: 'confirm', idx: confirmIdx }] : [])],
          features: {
            dist, approach, wick: cs.lowerWick, closePos: cs.closePos, touches: Math.min(touches, 5),
            volRatio: volRatio(a, t), trend: trendAtr(a, t - 1, A), age,
          },
        };
      }
    }
    if (best) return best;
  }
  return null;
}

function detectRetestLong(a, highs) {
  const last = a.length - 1;
  const { minAge, lookback } = PARAMS;
  let best = null;
  for (let b = last - 1; b >= last - 30 && b > 30; b--) {
    const A = atr(a, b - 1);
    for (const lv of highs) {
      if (lv.knownAt >= b || b - lv.idx < minAge || b - lv.idx > lookback) continue;
      if (!(a[b][C] > lv.price + 0.25 * A)) continue;
      let first = true;
      for (let j = Math.max(lv.knownAt, b - 8); j < b; j++) if (a[j][C] > lv.price) { first = false; break; }
      if (!first) continue;
      let e = -1;
      for (let j = b; j <= last; j++) if (a[j][H] >= lv.price + 1.0 * A) { e = j; break; }
      if (e < 0) continue;
      let r = -1;
      for (let j = e + 1; j <= last; j++) if (a[j][L] <= lv.price + 0.4 * A) { r = j; break; }
      if (r < 0 || r < last - 3) continue;
      let held = true;
      for (let j = b; j <= last; j++) if (a[j][C] < lv.price - 0.25 * A) { held = false; break; }
      if (!held) continue;
      let confirmed = false, confirmIdx = -1;
      for (let j = r + 1; j <= last; j++) if (a[j][C] > a[r][H]) { confirmed = true; confirmIdx = j; break; }
      const cs = candleShape(a[r]);
      const cand = {
        family: 'retest', state: confirmed ? 'confirmed' : 'forming', level: lv.price, levelIdx: lv.idx,
        levelKnownAt: lv.knownAt, eventIdx: r, breakoutIdx: b, confirmIdx, atr: A, age: b - lv.idx,
        needPrice: a[r][H],
        events: [{ kind: 'breakout', idx: b }, { kind: 'retest', idx: r }, ...(confirmIdx >= 0 ? [{ kind: 'confirm', idx: confirmIdx }] : [])],
        extreme: minLow(a, r, last),
        features: {
          dist: (a[r][L] - lv.price) / A,
          breakStrength: (a[b][C] - lv.price) / A,
          extension: (maxHigh(a, b, r - 1) - lv.price) / A,
          barsSince: r - b, wick: cs.lowerWick, closePos: cs.closePos,
          volRatio: volRatio(a, b), trend: trendAtr(a, b - 1, A), age: b - lv.idx,
        },
      };
      if (!best || cand.eventIdx > best.eventIdx || (cand.eventIdx === best.eventIdx && cand.age > best.age)) best = cand;
    }
  }
  return best;
}

function detectLongSide(a) {
  const lows = pivotLows(a);
  const highs = pivotLows(mirror(a)).map((p) => ({ ...p, price: -p.price }));
  return [detectSweepLong(a, lows), detectTestLong(a, lows), detectRetestLong(a, highs)].filter(Boolean);
}

function finish(d, a, dir) {
  const sign = dir === 'long' ? 1 : -1;
  const last = a.length - 1;
  // a ist ggf. gespiegelt -> Preise zurückdrehen
  const out = {
    ...d,
    dir,
    level: d.level * sign,
    extreme: d.extreme * sign,
    needPrice: d.needPrice * sign,
    decisionIdx: last,
    shape: shapeOf(a, last, d.level, d.atr),
  };
  return out;
}

/**
 * Erkennt Muster in einem Fenster abgeschlossener Kerzen.
 * Letzte Kerze = Entscheidungszeitpunkt. Indizes im Ergebnis beziehen sich auf das Fenster.
 */
export function detect(window) {
  if (!window || window.length < 60) return [];
  const a = window;
  const m = mirror(a);
  const res = [];
  for (const d of detectLongSide(a)) res.push(finish(d, a, 'long'));
  for (const d of detectLongSide(m)) res.push(finish(d, m, 'short'));
  // bestätigte zuerst, dann jüngstes Ereignis
  const rank = { confirmed: 0, forming: 1, early: 2 };
  res.sort((x, y) => rank[x.state] - rank[y.state] || y.eventIdx - x.eventIdx);
  return res;
}

// ---------- Texte ----------

const f1 = (x) => x.toLocaleString('de-DE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const pct0 = (x) => Math.round(x * 100) + ' %';

export function patternTitle(d) {
  return FAMILIES[d.family][d.dir];
}

export function levelWord(d) {
  const support = (d.family === 'retest') ? d.dir === 'short' : d.dir === 'long';
  return support ? 'Tief' : 'Hoch';
}

/** Ein Satz: das entscheidende Merkmal. */
export function keyFeature(d) {
  const f = d.features, lw = levelWord(d);
  const wickName = d.dir === 'long' ? 'unterer Docht' : 'oberer Docht';
  if (d.family === 'sweep') {
    if (!f.reclaimed) return `${f1(f.depth)} ATR durch das ${d.age} Kerzen alte ${lw} – Schluss noch auf der falschen Seite.`;
    return `${f1(f.depth)} ATR durch das ${d.age} Kerzen alte ${lw}, ${f.reclaimBars === 0 ? 'Schluss in derselben Kerze zurück' : `Rückkehr nach ${f.reclaimBars} Kerze(n)`}, Docht ${pct0(f.wick)} der Kerze.`;
  }
  if (d.family === 'test') {
    return `Test nach ${f1(f.approach)}-ATR-Bewegung zur Marke, Abstand ${f1(f.dist)} ATR, ${wickName} ${pct0(f.wick)} der Kerze.`;
  }
  return `Ausbruch ${f1(f.breakStrength)} ATR, Rücktest nach ${f.barsSince} Kerzen bis ${f1(f.dist)} ATR an die Marke.`;
}

/** "Dafür spricht" und "Noch offen" – nur aus Daten bis zur Entscheidung. */
export function explain(d) {
  const f = d.features, pro = [], open = [];
  const lw = levelWord(d);
  const back = d.dir === 'long' ? 'oberhalb' : 'unterhalb';
  const closeGood = f.closePos; // gespiegelt berechnet -> 1 = Schluss in Trade-Richtung
  if (d.family === 'sweep') {
    pro.push(`Marke war ${d.age} Kerzen alt und vor dem Sweep bekannt.`);
    if (f.reclaimed) pro.push(`Schluss zurück ${back} des ${lw}s nach ${f.reclaimBars} Kerze(n).`);
    if (f.wick >= 0.45) pro.push(`Langer Docht (${pct0(f.wick)} der Kerze) – Gegenseite hat übernommen.`);
    if (f.depth <= 1.2) pro.push(`Bruch nur ${f1(f.depth)} ATR tief – typisch für einen Stop-Sweep.`);
    if (!f.reclaimed) open.push(`Kein Schluss zurück ${back} der Marke – bisher nur ein Bruch.`);
    if (f.depth > 1.2) open.push(`Bruch ${f1(f.depth)} ATR tief – kann auch echter Ausbruch sein.`);
  if (f.wick < 0.3 && f.reclaimed) open.push(f.reclaimBars === 0 ? `Kurzer Docht (${pct0(f.wick)}) – wenig sichtbare Ablehnung.` : `Sweep-Kerze schloss schwach (Docht ${pct0(f.wick)}); die Rückkehr kam erst ${f.reclaimBars} Kerze(n) später.`);
  } else if (d.family === 'test') {
    pro.push(`Marke war ${d.age} Kerzen alt und seitdem nicht verletzt.`);
    pro.push(`Schluss ${back} der Marke, Abstand ${f1(f.dist)} ATR.`);
    if (f.wick >= 0.4) pro.push(`Docht ${pct0(f.wick)} der Kerze zeigt Gegenwehr.`);
    if (f.touches >= 2) open.push(`Marke schon ${f.touches}× berührt – häufige Tests schwächen sie oft.`);
    if (f.approach > 4) open.push(`Sehr schnelle Annäherung (${f1(f.approach)} ATR) – Schwung kann durchziehen.`);
  } else {
    pro.push(`Ausbruch ${f1(f.breakStrength)} ATR jenseits der Marke mit Schluss.`);
    pro.push(`Rücktest nach ${f.barsSince} Kerzen, Abstand ${f1(f.dist)} ATR.`);
    if (f.volRatio >= 1.5) pro.push(`Ausbruchskerze mit ${f1(f.volRatio)}× üblichem Volumen.`);
    if (f.dist < -0.1) open.push(`Kurs ist schon leicht zurück durch die Marke.`);
    if (f.extension < 1.5) open.push(`Nur ${f1(f.extension)} ATR Abstand nach dem Ausbruch – schwacher Impuls.`);
  }
  // Trend-Kontext (Kurs der letzten 48 Kerzen in ATR)
  const withTrend = f.trend; // bereits in Trade-Richtung (Short-Seite wurde gespiegelt)
  if (withTrend < -6) open.push(`Gegen den laufenden Trend (${f1(Math.abs(withTrend))} ATR Gegenbewegung in 48 Kerzen).`);
  else if (withTrend > 4) pro.push(`Mit dem Trend der letzten 48 Kerzen.`);
  if (d.state === 'confirmed') pro.push(`Bestätigt: Eine Folgekerze schloss ${d.dir === 'long' ? 'über dem Hoch' : 'unter dem Tief'} der Ereigniskerze.`);
  else open.push('Noch keine Bestätigung durch eine Folgekerze.');
  if (closeGood < 0.4 && d.family === 'test') open.push('Testkerze schloss im schwachen Teil ihrer Spanne.');
  return { pro, open };
}

/** Wenn nichts erkannt wurde: welche Marke ist am nächsten, welches Merkmal fehlt? */
export function describeMissing(window) {
  if (!window || window.length < 60) return ['Zu wenige Kerzen für eine Analyse.'];
  const a = window, last = a.length - 1, A = atr(a, last), c = a[last][C];
  const lows = pivotLows(a).filter((p) => last - p.idx <= PARAMS.lookback && p.knownAt < last);
  const highs = pivotLows(mirror(a)).map((p) => ({ ...p, price: -p.price })).filter((p) => last - p.idx <= PARAMS.lookback && p.knownAt < last);
  const out = [];
  const below = lows.filter((p) => p.price < c).sort((x, y) => y.price - x.price)[0];
  const above = highs.filter((p) => p.price > c).sort((x, y) => x.price - y.price)[0];
  const brokenLow = lows.filter((p) => p.price > c && minLow(a, p.idx + 1, last) < p.price).sort((x, y) => x.price - y.price)[0];
  if (below) {
    const d = (c - below.price) / A;
    out.push({ side: 'long', level: below.price, idx: below.idx, text: `Nächstes bekanntes Tief liegt ${f1(d)} ATR unter dem Schluss. Für einen Test fehlt die Berührung (≤ 0,35 ATR), für einen Sweep ein Docht darunter mit Schluss zurück darüber.` });
  }
  if (above) {
    const d = (above.price - c) / A;
    out.push({ side: 'short', level: above.price, idx: above.idx, text: `Nächstes bekanntes Hoch liegt ${f1(d)} ATR über dem Schluss. Für einen Test fehlt die Berührung, für einen Sweep ein Docht darüber mit Schluss zurück darunter.` });
  }
  if (brokenLow && last - brokenLow.idx <= 60) {
    out.push({ side: 'long', level: brokenLow.price, idx: brokenLow.idx, text: `Ein früheres Tief wurde unterschritten, ohne dass ein Schluss zurück darüber kam – das ist (noch) ein Bruch, kein Sweep.` });
  }
  if (!out.length) out.push({ text: 'Keine bekannte Marke in den letzten 150 Kerzen in Reichweite – der Kurs bewegt sich im freien Raum.' });
  return out;
}
