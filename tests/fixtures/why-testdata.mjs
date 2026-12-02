// TESTDATEN – künstlich erzeugt für reproduzierbare Tests von „Warum bewegt sich der Kurs?“.
// Keine echten Kurse, keine echten Meldungen. Titel tragen den Präfix [TESTDATEN].
export const T0 = Date.UTC(2026, 10, 30, 9, 0); // 30.11.2026 10:00 Berlin
export const ONSET_IDX = 545;                    // 30.11. 19:05 Berlin
const MIN = 60_000;

function rng(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** 1-Minuten-Kerzen: ruhiges Rauschen, ab ONSET_IDX Anstieg um ca. 2,5 % über 45 Minuten mit hohem Volumen. */
export function candles1m({ move = 0.025, onset = ONSET_IDX, len = 600, seed = 3, base = 60000, dir = 1 } = {}) {
  const r = rng(seed);
  const out = [];
  let p = base;
  for (let i = 0; i < len; i++) {
    const o = p;
    let drift = (r() - 0.5) * 0.0008;
    let vol = 10 + r() * 5;
    if (i >= onset && i < onset + 45) { drift += dir * move / 45; vol *= 3.5; }
    p = o * (1 + drift);
    const hi = Math.max(o, p) * (1 + r() * 0.0003), lo = Math.min(o, p) * (1 - r() * 0.0003);
    out.push([T0 + i * MIN, o, hi, lo, p, vol]);
  }
  return out;
}

export const onsetTime = (idx = ONSET_IDX) => T0 + idx * MIN;

const item = (o) => ({ summary: '', eventAt: null, eventBasis: null, kind: 'news', ...o });
export const NEWS = {
  before: item({ source: 'coindesk', sourceName: 'CoinDesk', title: '[TESTDATEN] SEC approves options trading on spot bitcoin ETFs', url: 'https://example.test/a', publishedAt: onsetTime() - 13 * MIN, domain: 'coindesk.com' }),
  beforeCopy: item({ source: 'cointelegraph', sourceName: 'Cointelegraph', title: '[TESTDATEN] SEC approves options trading on spot bitcoin ETF products', url: 'https://example.test/a2', publishedAt: onsetTime() - 9 * MIN, domain: 'cointelegraph.com' }),
  late: item({ source: 'decrypt', sourceName: 'Decrypt', title: '[TESTDATEN] BlackRock buys more bitcoin for its ETF', url: 'https://example.test/b', publishedAt: onsetTime() + 15 * MIN, domain: 'decrypt.co' }),
  fedDuring: item({ source: 'fed', sourceName: 'Federal Reserve (Pressemitteilungen)', kind: 'official', title: '[TESTDATEN] Federal Reserve issues FOMC statement', url: 'https://example.test/fed', publishedAt: onsetTime() + 15 * MIN, eventAt: onsetTime() + 15 * MIN, eventBasis: 'offizielle Veröffentlichung' }),
  trumpLate: item({ source: 'coindesk', sourceName: 'CoinDesk', title: '[TESTDATEN] Trump says everyone should buy bitcoin', summary: '[TESTDATEN] "Everyone should buy bitcoin," Trump said at an event.', url: 'https://example.test/t', publishedAt: onsetTime() + 55 * MIN, eventAt: onsetTime() + 15 * MIN, eventBasis: 'Uhrzeit der Aussage laut Meldung' }),
  trumpEarlyEvent: item({ source: 'coindesk', sourceName: 'CoinDesk', title: '[TESTDATEN] Trump says everyone should buy bitcoin', url: 'https://example.test/t2', publishedAt: onsetTime() + 55 * MIN, eventAt: onsetTime() - 5 * MIN, eventBasis: 'Uhrzeit der Aussage laut Meldung' }),
  unrelated: item({ source: 'decrypt', sourceName: 'Decrypt', title: '[TESTDATEN] New NFT game launches', url: 'https://example.test/c', publishedAt: onsetTime() - 20 * MIN }),
};

/** Quellen-Antwort wie von fetchSources. */
export function sources(items, { coverageFrom = T0 - 3_600_000, failAll = false } = {}) {
  if (failAll) return { fetchedAt: onsetTime() + 60 * MIN, results: ['CoinDesk', 'Cointelegraph', 'Federal Reserve (Pressemitteilungen)'].map((name) => ({ name, status: 'error', error: 'Netzwerkfehler', items: [], coverageFrom: null })) };
  return { fetchedAt: onsetTime() + 60 * MIN, results: [{ name: 'TESTQUELLE', status: 'ok', items, coverageFrom }] };
}

// Echte Fehlerfälle aus dem Live-Test nachgestellt (als TESTDATEN gekennzeichnet)
NEWS.genericBefore = item({ source: 'decrypt', sourceName: 'Decrypt', title: '[TESTDATEN] Fireblocks pitches a quantum-safe Bitcoin fix', url: 'https://example.test/q', publishedAt: onsetTime() - 20 * MIN });
NEWS.priceReportBefore = item({ source: 'coindesk', sourceName: 'CoinDesk', title: '[TESTDATEN] Bitcoin bounces to $61,000 after worst month', url: 'https://example.test/p', publishedAt: onsetTime() - 25 * MIN });
NEWS.trumpMedia = item({ source: 'coindesk', sourceName: 'CoinDesk', title: '[TESTDATEN] Trump Media borrows $450 million against its bitcoin to pay off debt used to buy BTC', url: 'https://example.test/tm', publishedAt: onsetTime() - 10 * 60 * MIN });
