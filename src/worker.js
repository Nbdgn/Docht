// Baut die Fallsammlung im Hintergrund, damit der Chart sofort erscheint.
import { DATASET } from '../data/dataset.js';
import { FUNDING } from '../data/funding.js';
import { buildLibrary } from './library.js';

const t0 = performance.now();
const lib = buildLibrary(DATASET, FUNDING);
postMessage({ snaps: lib.snaps, ms: Math.round(performance.now() - t0) });
