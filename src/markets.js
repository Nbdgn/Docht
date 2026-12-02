// Alle Märkte von Docht an einer Stelle: API-Name, Gebühren, Hebel, Funding-Normalwert, Vergleichsmarkt.
// group trennt Märkte, deren Muster und Statistiken nicht vermischt werden (Krypto vs. Aktienindex).

const CRYPTO_FEES = { builder: 0.0005, taker: 0.00045, maker: 0.00015 };

/**
 * HIP-3-Perps (z. B. SP500 auf dem XYZ-Markt): Gebührenformel laut offizieller Hyperliquid-Doku (Trading → Fees).
 * scale = deployerFeeScale < 1 ? scale + 1 : scale * 2;  Growth Mode: × 0,1.
 * Die Phantom-Builder-Gebühr ist für diese Märkte nicht dokumentiert – angenommen wie bei Krypto (0,05 %).
 */
export function hip3Fees(deployerFeeScale = 1, growthMode = true) {
  const scale = deployerFeeScale < 1 ? deployerFeeScale + 1 : deployerFeeScale * 2;
  const g = growthMode ? 0.1 : 1;
  return { builder: 0.0005, taker: 0.00045 * scale * g, maker: 0.00015 * scale * g, builderAssumed: true, growthMode };
}

export const MARKETS = {
  BTC: {
    id: 'BTC', api: 'BTC', dex: '', label: 'BTC', name: 'Bitcoin', head: 'BTC-USD Perp',
    contract: 'BTC-USD Perpetual (USDC)', group: 'crypto', compare: 'ETH', maxLev: 40,
    fees: CRYPTO_FEES, baseFunding: 0.0000125,
  },
  ETH: {
    id: 'ETH', api: 'ETH', dex: '', label: 'ETH', name: 'Ethereum', head: 'ETH-USD Perp',
    contract: 'ETH-USD Perpetual (USDC)', group: 'crypto', compare: 'BTC', maxLev: 25,
    fees: CRYPTO_FEES, baseFunding: 0.0000125,
  },
  SP500: {
    id: 'SP500', api: 'xyz:SP500', dex: 'xyz', label: 'SP500', name: 'S&P 500', head: 'S&P 500 · XYZ-Perp',
    contract: 'S&P 500 Perpetual (XYZ-Markt, HIP-3, USDC)', group: 'index', compare: 'BTC', maxLev: 50,
    fees: hip3Fees(1, true), baseFunding: 0.00000625, usSession: true,
  },
};

export const COINS = Object.keys(MARKETS);
export const marketOf = (coin) => MARKETS[coin] || MARKETS.BTC;
export const groupOf = (coin) => marketOf(coin).group;
export const GROUP_LABEL = { crypto: 'Krypto (BTC + ETH)', index: 'S&P 500' };

/** Gebühren eines Markts inkl. Phantom-Builder-Gebühr, je Seite und für Ein- und Ausstieg zusammen. */
export function feesOf(coin) {
  const f = marketOf(coin).fees;
  return { ...f, takerAll: f.builder + f.taker, makerAll: f.builder + f.maker, roundtrip: 2 * (f.builder + f.taker) };
}

/** Live-Metadaten (Growth Mode, Gebührenfaktor) übernehmen, falls Hyperliquid sie ändert. */
export function applyLiveMeta(coin, meta) {
  const m = MARKETS[coin];
  if (!m || !m.dex || meta?.deployerFeeScale == null) return;
  m.fees = hip3Fees(Number(meta.deployerFeeScale), !!meta.growthMode);
}

/** US-Börse (NYSE) geöffnet? Mo–Fr 9:30–16:00 New Yorker Zeit, ohne Feiertage. */
export function usMarketOpen(ms = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  if (['Sat', 'Sun'].includes(p.weekday)) return false;
  const min = (+p.hour % 24) * 60 + +p.minute;
  return min >= 570 && min < 960;
}
