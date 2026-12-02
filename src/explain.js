import { toDisp, cur } from './fx.js';
// Erklärt eine Kursbewegung anhand von Meldungen – reine Funktionen, ohne Netz und DOM.
// Grundsätze: Ereigniszeit schlägt Veröffentlichungszeit; fehlt sie, bleibt die Zuordnung offen.
// Zeitliche Nähe ist nie ein Beweis. Kopien derselben Meldung zählen als eine Quelle.

export const TZ = 'Europe/Berlin';
const hmFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dmhFmt = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
export const hm = (ms) => hmFmt.format(new Date(ms));
export const dmh = (ms) => dmhFmt.format(new Date(ms));
const pctTxt = (x, d = 1) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x * 100).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %';
const pxTxt = (x) => { x = toDisp(x); return x.toLocaleString('de-DE', { maximumFractionDigits: x >= 1000 ? 0 : 2 }); };

// Als möglicher Auslöser zählt nur, was kurz vor dem Beginn kam
const LOOKBACK = { news: 30 * 60_000, official: 60 * 60_000 };

// ---------------------------------------------------------------- Relevanz
const COIN_RE = { BTC: /\bbitcoin\b|\bbtc\b/i, ETH: /\bethereum\b|\bether\b|\beth\b/i, SP500: /s&p ?500|\bspx\b|\bstocks?\b|wall street|equit(y|ies)|nasdaq|dow jones|stock market|treasury yields?/i };
const CRYPTO_RE = /\bcrypto|\bkrypto|digital asset|stablecoin/i;
const MACRO_RE = /\bfomc\b|\bfed\b|federal reserve|powell|interest rate|rate (cut|hike)|federal funds|inflation|\bcpi\b|consumer price|payrolls?|jobs report|tariff|treasury|\bsec\b|\betf\b|monetary policy/i;
const FED_POLICY_RE = /monetary policy|fomc|federal funds|interest rate|statement|minutes|discount rate|economic projections/i;
// BEA: BIP, Einkommen/PCE-Inflation, Handel – zur festen Uhrzeit veröffentlicht, bewegen Zinsen und Aktien
const BEA_RE = /\bgdp\b|gross domestic product|personal income and outlays|\bpce\b|international trade|trade in goods and services|corporate profits/i;
const OFFICIAL_RE = new RegExp(`${FED_POLICY_RE.source}|${BEA_RE.source}`, 'i');

// Inhalt: marktbewegendes Ereignis („catalyst“) oder Bericht über Kursbewegungen („report“)?
const CATALYST_RE = /\betfs?\b|inflows?|outflows?|\bsec\b|approv(es|ed|al)|\bbans?\b|regulat|lawsuit|\bsues?\b|court (rules|ruling|blocks)|\bhacked\b|exploit|drained|stolen|liquidat|tariff|\bfed\b|fomc|powell|rate (cut|hike)|interest rate|inflation|\bcpi\b|jobs report|payrolls?|strategic reserve|treasury|\bbuys?\b|bought|purchas|acquir|\bsells?\b|\bsold\b|whale|government|president|trump|congress|senate|executive order|blackrock|microstrategy|saylor|tether|bankrupt|halt|outage|delist|sanction/i;
const PRICE_REPORT_RE = /\b(price|prices|bounces?|rebounds?|rall(y|ies|ied)|surges?|surged|jumps?|jumped|climbs?|soars?|slides?|slumps?|drops?|dropped|falls?|fell|tumbles?|plunges?|reclaims?|tops|hits \$|above \$|below \$|live updates|market (update|wrap)|technical analysis|price analysis|looks like a market)\b/i;
export function contentClass(item) {
  if (item.kind === 'official') return OFFICIAL_RE.test(item.title) ? 'catalyst' : 'other';
  if (PRICE_REPORT_RE.test(item.title)) return 'report';
  if (CATALYST_RE.test(item.title)) return 'catalyst'; // nur der Titel – Beiwörter im Text machen keinen Auslöser
  return 'other';
}

export function relevance(item, coin) {
  const t = `${item.title} ${item.summary || ''}`;
  if (item.kind === 'official') return OFFICIAL_RE.test(item.title) ? 3 : 0;
  if (COIN_RE[coin]?.test(t)) return 3;
  if (MACRO_RE.test(t)) return 2.5;
  if (coin === 'SP500') return 0;    // reine Krypto-Themen bewegen den S&P 500 nicht   // Fed, Inflation, Zölle … betreffen den ganzen Markt
  if (CRYPTO_RE.test(t)) return 2;    // allgemeine Krypto-Themen: nur Umfeld, kein Auslöser
  return 0;
}

// ---------------------------------------------------------------- Kopien zusammenfassen
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'after', 'over', 'amid', 'says', 'said', 'will', 'have', 'has', 'are', 'was', 'its', 'their']);
const tokens = (s) => new Set(String(s).toLowerCase().replace(/[^a-z0-9äöüß ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)));
function jaccard(a, b) { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); }

/** Gleiche Meldung auf mehreren Portalen (z. B. Agenturtext) -> ein Eintrag mit Liste der Portale. */
export function cluster(items) {
  const out = [];
  for (const it of [...items].sort((a, b) => a.publishedAt - b.publishedAt)) {
    const tk = tokens(it.title);
    const c = out.find((x) => x.url === it.url || jaccard(x.tk, tk) >= 0.5);
    if (c) { c.copies.push(it); c.portals.add(it.domain || it.source); continue; }
    out.push({ ...it, tk, copies: [it], portals: new Set([it.domain || it.source]) });
  }
  return out.map((c) => ({ ...c, portals: [...c.portals] }));
}

// ---------------------------------------------------------------- Zeitliche Einordnung
/** before | tooEarly | during | after | pubAfter (veröffentlicht nach Beginn, Ereigniszeit unbelegt) */
export function timing(item, move) {
  const look = LOOKBACK[item.kind] || LOOKBACK.news;
  if (item.eventAt != null) {
    if (item.eventAt <= move.start) return move.start - item.eventAt <= look ? 'before' : 'tooEarly';
    if (item.eventAt <= move.end) return 'during';
    return 'after';
  }
  if (item.publishedAt <= move.start) return move.start - item.publishedAt <= look ? 'before' : 'tooEarly';
  return 'pubAfter';
}

export const TIMING_TEXT = {
  before: 'vor dem Beginn',
  tooEarly: 'deutlich vor dem Beginn',
  during: 'während der Bewegung – erklärt nicht den Beginn',
  after: 'erst nach der Bewegung',
  pubAfter: 'nach dem Beginn veröffentlicht – wann das Ereignis war, ist nicht belegt',
};

// ---------------------------------------------------------------- Behauptungen
const ACTORS = ['trump', 'biden', 'powell', 'yellen', 'bessent', 'gensler', 'atkins', 'saylor', 'musk', 'blackrock', 'fink', 'lagarde', 'xi', 'putin', 'coinbase', 'binance', 'tether', 'microstrategy', 'strategy', 'fed', 'sec', 'ecb', 'ezb'];
const DE_EN = { kaufen: 'buy', kauft: 'buy', verkaufen: 'sell', verbot: 'ban', verbieten: 'ban', reserve: 'reserve', reserven: 'reserve', steuer: 'tax', steuern: 'tax', zoll: 'tariff', zölle: 'tariff', zinsen: 'rate', zins: 'rate', zinssenkung: 'cut', zinserhöhung: 'hike', genehmigt: 'approve', genehmigung: 'approval' };

/** „…, weil Trump gesagt hat, jeder soll Bitcoin kaufen?“ -> { text, actors, words } oder null */
export function extractClaim(text) {
  const m = String(text).match(/\b(?:weil|wegen|da|nachdem|ist das wegen|liegt das an|stimmt es,? dass)\s+(.{6,200})/i);
  if (!m) return null;
  const claim = m[1].replace(/[?.!]+\s*$/, '').trim();
  const low = claim.toLowerCase();
  const actors = ACTORS.filter((a) => new RegExp(`\\b${a}\\b`).test(low));
  const words = Object.entries(DE_EN).filter(([de]) => new RegExp(`\\b${de}\\b`).test(low)).map(([, en]) => en);
  const coin = /\bbitcoin|\bbtc\b/.test(low) ? 'BTC' : /\bethereum|\beth\b|\bether\b/.test(low) ? 'ETH' : null;
  const statement = /\b(gesagt|sagt|sagte|meint|meinte|fordert|forderte|aufgerufen|ruft|twittert|getwittert|gepostet|postet|geschrieben|schreibt|erklärt|verkündet|angekündigt)\b/.test(low);
  return { text: claim, actors, words, coin, statement };
}

export function matchClaim(claim, clusters, coin) {
  const coinRe = COIN_RE[claim.coin || coin];
  return clusters.filter((c) => {
    const t = `${c.title} ${c.summary || ''}`.toLowerCase();
    if (claim.actors.length && !claim.actors.every((a) => new RegExp(`\\b${a}\\b(?!\\s*(media|family|organization|group|-linked|'s company))`).test(t))) return false;
    if (claim.statement && claim.actors.length && !claim.actors.every((a) => new RegExp(`\\b${a}\\b\\W+(?:\\w+\\W+){0,3}?(says|said|saying|urges?|urged|calls? on|told|tells|posted|posts|wrote|writes|declares?|declared|announced?)\\b|\\b(says|said)\\W+(?:\\w+\\W+){0,2}?${a}\\b`).test(t))) return false;
    if (!claim.actors.length && !claim.words.length) return false;
    if (coinRe && !coinRe.test(t) && !CRYPTO_RE.test(t)) return false;
    if (claim.words.length && !claim.words.some((w) => t.includes(w))) return false;
    return true;
  });
}

// ---------------------------------------------------------------- Gesamturteil
/**
 * ctx: { coin, move, other: {coin, pct}|null, news: {results, fetchedAt}|null, claim|null,
 *        expectDir: 'up'|'down'|null, cutoff: ms|null (Übungsmodus: nur bis dahin Veröffentlichtes), dataNote }
 */
export function explainMove(ctx) {
  const { coin, move } = ctx;
  const out = { lines: {}, timeline: [], sources: [], status: null };

  // --- Quellenlage
  const results = ctx.news?.results || [];
  const okSrc = results.filter((r) => r.status === 'ok');
  let items = okSrc.flatMap((r) => r.items);
  if (ctx.cutoff != null) items = items.filter((i) => i.publishedAt <= ctx.cutoff && (i.eventAt == null || i.eventAt <= ctx.cutoff));
  const refStart = move.notable ? move.start : (move.from ?? Date.now());
  const needFrom = refStart - LOOKBACK.news;
  const covering = okSrc.filter((r) => r.coverageFrom != null && r.coverageFrom <= needFrom);
  // Momentaufnahme älter als der Beginn der Bewegung -> neuere Meldungen fehlen noch
  const fresh = covering.filter((r) => r.fetchedAt == null || r.fetchedAt >= refStart);
  out.newsAsOf = okSrc.length ? Math.max(...okSrc.map((r) => r.fetchedAt ?? 0)) || null : null;
  out.status = !results.length ? 'unchecked' : !okSrc.length ? 'unreachable' : !covering.length ? 'notCovered' : !fresh.length ? 'stale' : 'checked';
  const visible = (r) => (ctx.cutoff != null ? r.items.filter((i) => i.publishedAt <= ctx.cutoff) : r.items);
  out.sources = results.map((r) => ({
    name: r.name, home: r.home, status: r.status, error: r.error, count: visible(r).length, fetchedAt: r.fetchedAt ?? null,
    coverageFrom: r.coverageFrom, covers: r.status === 'ok' && r.coverageFrom != null && r.coverageFrom <= needFrom,
  }));

  const clusters = cluster(items.filter((i) => relevance(i, coin) > 0)).map((c) => ({ ...c, rel: relevance(c, coin) }));

  // --- Keine auffällige Bewegung
  if (!move.notable) {
    out.head = `${coin} bewegt sich gerade im üblichen Rahmen – keine auffällige Bewegung.`;
    out.tone = 'neutral';
    if (move.reason === 'normal') out.lines.move = `In den letzten ${Math.round(move.windowMs / 3_600_000)} h: Spanne ${pctTxt(move.rangePct).replace('+', '')}, Veränderung ${pctTxt(move.changePct)} – üblich wären etwa ±${pctTxt(move.typicalPct / 2).replace('+', '')}.`;
    else out.lines.move = `Keine Bewegung auswertbar: ${move.reason}.`;
    if (ctx.expectDir) out.lines.trigger = 'Deine Frage geht von einer starken Bewegung aus – in den Kursdaten ist keine zu sehen.';
    return withClaim(out, ctx, clusters, move);
  }

  // --- Bewegung beschreiben (Richtung aus den Daten, nicht aus der Frage)
  const verb = move.dir === 'up' ? 'stieg' : 'fiel';
  const running = ctx.runningEnd && move.end >= ctx.runningEnd;
  const other = ctx.other && ctx.other.pct != null
    ? ` · ${ctx.other.coin} im selben Zeitraum ${pctTxt(ctx.other.pct)}${Math.sign(ctx.other.pct) === Math.sign(move.pct) && Math.abs(ctx.other.pct) >= Math.abs(move.pct) * 0.5 ? ' (zog mit)' : ' (lief kaum mit)'}`
    : '';
  out.lines.move = `${coin} ${pctTxt(move.pct)} (${pxTxt(move.startPx)} → ${pxTxt(move.endPx)} ${cur()}) von ${hm(move.start)} bis ${hm(move.end)} Uhr${running ? ' (läuft noch)' : ''}${move.volRatio ? ` · Volumen ${move.volRatio.toLocaleString('de-DE', { maximumFractionDigits: 1 })}× des Schnitts davor` : ''}${other}`;
  out.timeline.push({ t: move.start, label: `Beginn der Bewegung (${move.dir === 'up' ? 'Tief' : 'Hoch'} ${pxTxt(move.startPx)} ${cur()})`, kind: 'move' });
  out.timeline.push({ t: move.end, label: `${move.dir === 'up' ? 'Hoch' : 'Tief'} ${pxTxt(move.endPx)} ${cur()}`, kind: 'move' });

  // --- Meldungen zeitlich einordnen
  const classified = clusters.map((c) => ({ ...c, timing: timing(c, move), content: contentClass(c) }))
    .filter((c) => c.content !== 'other')
    .filter((c) => { const t = c.eventAt ?? c.publishedAt; return t >= move.start - 3 * 3_600_000 && t <= move.end + 2 * 3_600_000; })
    .filter((c) => c.content === 'catalyst' || (c.eventAt ?? c.publishedAt) >= move.start - 30 * 60_000);
  const near = classified.filter((x) => x.rel >= 2.5 && (x.content === 'catalyst' ? ['before', 'during', 'pubAfter'].includes(x.timing) : x.timing !== 'tooEarly'))
    .sort((a, b) => Math.abs((a.eventAt ?? a.publishedAt) - move.start) - Math.abs((b.eventAt ?? b.publishedAt) - move.start)).slice(0, 6);
  for (const c of near) {
    const lbl = c.content === 'report' ? 'Bericht über Kursbewegung' : c.eventAt != null ? 'Ereignis' : 'veröffentlicht';
    out.timeline.push({ t: c.eventAt ?? c.publishedAt, label: `${lbl}: ${c.sourceName} – ${c.title}`, kind: c.kind, url: c.url });
  }
  out.timeline.sort((a, b) => a.t - b.t);
  out.news = classified;
  const trigger = classified.filter((c) => c.timing === 'before' && c.rel >= 2.5 && c.content === 'catalyst')
    .sort((a, b) => (b.kind === 'official') - (a.kind === 'official') || b.rel - a.rel || (b.eventAt ?? b.publishedAt) - (a.eventAt ?? a.publishedAt))[0] || null;
  out.trigger = trigger;

  const mismatch = ctx.expectDir && ctx.expectDir !== move.dir ? ` Deine Frage ging von einem ${ctx.expectDir === 'up' ? 'Anstieg' : 'Rückgang'} aus – die Kursdaten zeigen das Gegenteil.` : '';
  const sinceTxt = `${coin} ${verb} ab ${hm(move.start)} Uhr um ${pctTxt(move.pct).replace(/^[+−]/, '')}`;
  if (trigger) {
    const t = trigger.eventAt ?? trigger.publishedAt;
    out.head = `${sinceTxt}. Plausibler Auslöser: ${trigger.sourceName}, ${trigger.eventAt != null ? '' : 'veröffentlicht '}${hm(t)} Uhr – kurz vor dem Beginn.${mismatch}`;
    out.tone = 'ok';
    out.lines.trigger = `„${trigger.title}“ (${trigger.sourceName}, ${trigger.eventAt != null ? `${trigger.eventBasis} ${hm(t)}` : `veröffentlicht ${hm(t)}`} Uhr${trigger.portals.length > 1 ? `, auf ${trigger.portals.length} Portalen` : ''})`;
    out.lines.open = 'Zeitliche Nähe beweist keine Ursache. Liquidationsdaten liegen Docht nicht vor.';
  } else {
    out.tone = 'open';
    out.head = `${sinceTxt}. Bewegung sichtbar, Auslöser offen.${mismatch}`;
    const late = classified.filter((c) => c.rel >= 2.5 && c.content === 'catalyst' && ['during', 'after', 'pubAfter'].includes(c.timing));
    if (out.status === 'unreachable') out.lines.trigger = 'Nachrichtenquellen nicht erreichbar – Auslöser nicht geprüft.';
    else if (out.status === 'notCovered') out.lines.trigger = 'Die erreichbaren Quellen decken diesen Zeitraum nicht ab – Auslöser nicht prüfbar.';
    else if (out.status === 'stale') out.lines.trigger = `Nachrichtenstand ${hm(out.newsAsOf)} Uhr ist älter als der Beginn der Bewegung – neuere Meldungen sind noch nicht abgerufen (alle 30 Minuten).`;
    else if (late.length) out.lines.trigger = `Keine passende Meldung vor dem Beginn. ${late.length} Meldung${late.length > 1 ? 'en kamen' : ' kam'} erst danach, z. B. ${late[0].sourceName} ${hm(late[0].eventAt ?? late[0].publishedAt)} Uhr.`;
    else out.lines.trigger = 'Quellen geprüft – keine passende Meldung gefunden (Kursberichte und allgemeine Artikel zählen nicht als Auslöser).';
    out.lines.open = out.status === 'checked'
      ? (late.some((c) => c.timing === 'pubAfter') ? 'Bei später veröffentlichten Meldungen ist die Uhrzeit des Ereignisses selbst nicht belegt.' : 'Möglich sind Gründe ohne Meldung, z. B. große Orders. Liquidationsdaten liegen Docht nicht vor.')
      : `Geprüft: ${okSrc.length} von ${results.length} Quellen erreichbar.`;
  }
  return withClaim(out, ctx, clusters, move);
}

function withClaim(out, ctx, clusters, move) {
  const claim = ctx.claim;
  if (!claim) return out;
  const hits = matchClaim(claim, clusters, ctx.coin);
  const r = { text: claim.text, hits };
  if (out.status === 'unreachable' || out.status === 'unchecked' || out.status === 'stale') {
    r.verdict = 'unchecked';
    out.head = `Die Behauptung „${claim.text}“ kann ich gerade nicht prüfen – ${out.status === 'stale' ? 'der Nachrichtenstand ist älter als die Bewegung' : 'Quellen nicht erreichbar'}. ` + out.head;
  } else if (!hits.length) {
    r.verdict = 'notFound';
    out.head = `Für „${claim.text}“ finde ich keine belastbare Quelle. ` + (move.notable ? out.head.replace(/ Plausibler Auslöser:.*$/, ' Ein anderer Auslöser ist möglich, siehe unten.') : out.head);
    out.tone = 'bad';
  } else {
    const h = hits[0];
    const t = h.eventAt ?? h.publishedAt;
    r.verdict = 'found';
    r.timing = move.notable ? timing(h, move) : null;
    const when = h.eventAt != null ? `belegt um ${hm(t)} Uhr` : `veröffentlicht um ${hm(t)} Uhr, Uhrzeit der Aussage selbst nicht belegt`;
    let rel = '';
    if (move.notable) {
      if (r.timing === 'before') rel = 'Sie lag vor dem Beginn der Bewegung – zeitlich passend, aber kein Beweis.';
      else if (r.timing === 'during' || r.timing === 'after') rel = `Die Bewegung begann schon um ${hm(move.start)} Uhr – die Aussage kann den Beginn nicht erklären.`;
      else if (r.timing === 'pubAfter') rel = `Die Bewegung begann um ${hm(move.start)} Uhr; ob die Aussage davor fiel, ist offen.`;
      else rel = 'Die Meldung liegt lange vor der Bewegung.';
    }
    out.head = `Dazu gibt es eine Meldung (${h.sourceName}, ${when}). ${rel}`;
    out.lines.claim = `Laut ${h.sourceName}: „${h.title}“${h.summary ? ` – ${h.summary.slice(0, 160)}${h.summary.length > 160 ? '…' : ''}` : ''}`;
  }
  out.claim = r;
  return out;
}
