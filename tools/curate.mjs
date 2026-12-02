// Wählt Lehrbuch- und Gegenbeispiele für den Atlas aus und schreibt data/curated.js.
//
// Anders als das automatische Matching nutzt diese Auswahl den späteren Ausgang
// ABSICHTLICH: Ein Lehrbuchbeispiel ist ein sauberes Muster, das funktioniert hat;
// ein Gegenbeispiel ist ein ebenso sauberes Muster, das gescheitert ist.
// Diese Fälle erscheinen nur im Atlas-Bereich "Kuratiert", nie als Vergleichsfall.
//
// Regel:
//   - nur bestätigte Muster auf 1h/4h mit vollständigen 24 Folgekerzen
//   - Sauberkeit = familienspezifischer Punktwert aus Merkmalen vor der Entscheidung
//   - Lehrbuch: Marke hielt UND 2R-Ziel vor dem Stop erreicht
//   - Gegenbeispiel: Marke brach UND Stop zuerst
//   - je Familie/Richtung der sauberste Fall jeder Sorte, zeitlich ohne Überlappung

import { writeFileSync } from 'node:fs';
import { DATASET } from '../data/dataset.js';
import { FUNDING } from '../data/funding.js';
import { buildLibrary, IV_MS } from '../src/library.js';
import { computeOutcome } from '../src/outcome.js';
import { groupOf } from '../src/markets.js';

const lib = buildLibrary(DATASET, FUNDING);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function clean(s) {
  const f = s.features;
  if (s.family === 'sweep') return clamp(f.wick, 0, 1) + 0.5 * clamp(f.closePos, 0, 1) + (f.depth >= 0.2 && f.depth <= 1.2 ? 0.5 : 0) + 0.15 * clamp(f.approach, 0, 4) + (f.reclaimBars === 0 ? 0.3 : 0);
  if (s.family === 'test') return 0.2 * clamp(f.approach, 0, 4) + clamp(f.wick, 0, 1) + 0.5 * clamp(f.closePos, 0, 1) - 0.2 * f.touches + (Math.abs(f.dist) < 0.2 ? 0.3 : 0);
  return 0.4 * clamp(f.breakStrength, 0, 2) + 0.3 * clamp(f.extension, 0, 3) + (f.dist >= -0.1 && f.dist <= 0.3 ? 0.5 : 0) + 0.2 * clamp(f.volRatio, 0, 3);
}

const win = (s) => [s.time - 60 * IV_MS[s.interval], s.time + 30 * IV_MS[s.interval]];
const ov = (a, b) => a[0] < b[1] && b[0] < a[1];
const chosen = [];
const out = [];

for (const group of ['crypto', 'index']) for (const family of ['test', 'sweep', 'retest']) {
  for (const dir of ['long', 'short']) {
    const cands = lib.snaps
      .filter((s) => groupOf(s.coin) === group && s.family === family && s.dir === dir && s.state === 'confirmed' && s.interval !== '15m')
      .map((s) => ({ s, o: computeOutcome(lib.series[s.seriesKey].candles, s), score: clean(s) }))
      .filter((x) => x.o.complete)
      .sort((a, b) => b.score - a.score);
    for (const kind of ['lehrbuch', 'gegen']) {
      const pick = cands.find((x) => (kind === 'lehrbuch' ? x.o.levelHeld && x.o.plan.hit === 'target' : !x.o.levelHeld && x.o.plan.hit === 'stop')
        && !chosen.some((c) => ov(win(c), win(x.s))));
      if (!pick) { console.warn('kein Fall für', family, dir, kind); continue; }
      chosen.push(pick.s);
      out.push({ id: pick.s.id, kind, score: +pick.score.toFixed(2) });
      console.log(kind.padEnd(9), pick.s.id, 'score', pick.score.toFixed(2), 'held', pick.o.levelHeld, pick.o.plan.hit);
    }
  }
}

const header = `// Automatisch erzeugt von tools/curate.mjs (Auswahlregel siehe dort).
// Bewusst nach Ausgang ausgewählt – nur für den Atlas, nie für das Matching.
`;
writeFileSync(new URL('../data/curated.js', import.meta.url), header + 'export const CURATED = ' + JSON.stringify(out, null, 1) + ';\n');
console.log('geschrieben:', out.length, 'Fälle');
