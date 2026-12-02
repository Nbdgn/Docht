// „Warum bewegt sich der Kurs gerade so?“ – Daten holen, Bewegung finden, Meldungen einordnen, Antwort bauen.
import { latestMove, moveAround, changeBetween } from './moves.js';
import { explainMove, extractClaim, hm, dmh, TIMING_TEXT } from './explain.js';
import { fetchSources } from './news.js';
import { loadRange } from './data.js';
import { marketOf } from './markets.js';

const IV = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000 };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pctTxt = (x) => (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x * 100).toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
const newsCache = new Map();

async function news(coin, from, to, offline) {
  if (offline) return { fetchedAt: Date.now(), results: [{ name: 'Alle Quellen', status: 'error', error: 'Offline-Modus', items: [], coverageFrom: null }] };
  const key = `${coin}|${Math.floor(from / 3_600_000)}|${Math.floor(to / 300_000)}`;
  const c = newsCache.get(key);
  if (c && Date.now() - c.at < 180_000) return c.data;
  const data = await fetchSources({ coin, from, to });
  newsCache.set(key, { at: Date.now(), data });
  return data;
}

/**
 * Analysiert die gemeinte Bewegung.
 * env: { coin, chartIv, offline, bundled(coin, iv), practice?: {snap, revealed, candles, ivMs, decisionAbs, horizon} }
 */
export async function analyzeWhy(env, text, parsed, picked = null) {
  const coin = env.coin;
  const other = marketOf(coin).compare;
  const claim = extractClaim(text);
  const meta = { coin, picked: !!picked };
  let c, ivMs, move, otherPct = null, cutoff = null, runningEnd = null;

  if (env.practice) {
    // Übungsmodus: vor dem Aufdecken nur Kerzen und Meldungen bis zum Entscheidungszeitpunkt
    const P = env.practice;
    ivMs = P.ivMs;
    const end = P.revealed ? Math.min(P.candles.length - 1, P.decisionAbs + P.horizon) : P.decisionAbs;
    c = P.candles.slice(Math.max(0, end - 300), end + 1);
    cutoff = P.revealed ? null : P.candles[P.decisionAbs][0] + ivMs;
    move = picked ? moveAround(c, ivMs, picked.time, ivMs) : latestMove(c, ivMs, { lookback: 24, maxLen: 12, minPct: 0.01, minZ: 3 });
    const oc = env.bundled(other, P.interval);
    if (move.notable) otherPct = changeBetween(oc, ivMs, move.start, move.end);
    meta.data = `Übungsfall: mitgelieferte Hyperliquid-Kerzen (${P.interval})${P.revealed ? '' : `, nur bis zum Entscheidungszeitpunkt ${dmh(cutoff)}`}`;
    meta.practice = { revealed: P.revealed, cutoff };
  } else {
    const now = Date.now();
    let iv = '1m', range;
    if (picked) {
      const age = now - picked.time;
      iv = age < 3.3 * 86_400_000 ? '1m' : age < 16 * 86_400_000 ? '5m' : age < 50 * 86_400_000 ? '15m' : '1h';
      range = [picked.time - 6 * env.chartIvMs - 26 * 3_600_000, Math.min(now, picked.time + 2 * env.chartIvMs)];
    } else range = [now - 28 * 3_600_000, now];
    ivMs = IV[iv];
    let src = null;
    if (!env.offline) {
      try { src = await loadRange(coin, iv, range[0], range[1]); } catch { /* weiter mit Rückfall */ }
      if (!src && iv === '1m') { try { iv = '5m'; ivMs = IV[iv]; src = await loadRange(coin, iv, range[0] - 24 * 3_600_000, range[1]); } catch { /* offline */ } }
    }
    if (src) {
      c = src.candles;
      runningEnd = src.lastClose >= Date.now() ? c[c.length - 1][0] + ivMs : null;
      meta.data = `Hyperliquid ${coin}-Perp, ${iv}-Kerzen live, Stand ${hm(src.fetchedAt)} Uhr`;
    } else {
      iv = '15m'; ivMs = IV[iv];
      c = env.bundled(coin, iv);
      meta.data = `Live-Kurse nicht erreichbar – mitgelieferte 15m-Kerzen, Stand ${dmh(c[c.length - 1][0] + ivMs)} (veraltet)`;
      meta.stale = true;
    }
    const L = { '1m': [180, 90, 0.006, 3.5], '5m': [36, 24, 0.008, 3.5], '15m': [16, 12, 0.01, 3.2], '1h': [12, 8, 0.012, 3] }[iv];
    move = picked ? moveAround(c, ivMs, picked.time, env.chartIvMs) : latestMove(c, ivMs, { lookback: L[0], maxLen: L[1], minPct: L[2], minZ: L[3] });
    if (move.notable) {
      try {
        const oc = src ? (await loadRange(other, iv, move.start - 2 * ivMs, move.end + ivMs)).candles : env.bundled(other, iv);
        otherPct = changeBetween(oc, ivMs, move.start, move.end);
      } catch { otherPct = null; }
    }
    meta.iv = iv;
  }

  const from = (move.notable ? move.start : (cutoff ?? Date.now())) - 24 * 3_600_000;
  const to = cutoff ?? Date.now();
  const newsData = await news(coin, from, to, env.offline);
  const result = explainMove({
    coin, move, other: otherPct != null ? { coin: other, pct: otherPct } : null, news: newsData,
    claim, expectDir: parsed.expectDir, cutoff, runningEnd,
  });
  return { coin, other, move, result, meta, otherPct, claim, newsMode: newsData.mode || 'direct' };
}

// ------------------------------------------------------------------ Antworten
const SRC_STATUS = {
  checked: (n, m) => `${n} von ${m} Quellen erreichbar`,
  unreachable: () => 'Quellen nicht erreichbar',
  notCovered: () => 'Quellen erreichbar, Zeitraum nicht abgedeckt',
  stale: () => 'Nachrichtenstand älter als die Bewegung',
  unchecked: () => 'nicht geprüft',
};

export function whyHtml(w) {
  const r = w.result;
  const ok = r.sources.filter((s) => s.status === 'ok').length;
  const lines = [
    ['Bewegung', r.lines.move],
    w.claim ? ['Behauptung', r.lines.claim || (r.claim?.verdict === 'notFound' ? `In den geprüften Quellen keine Meldung dazu.${r.lines.trigger ? ' ' + r.lines.trigger.replace(/^Quellen geprüft – keine passende Meldung gefunden\./, '') : ''}` : r.lines.trigger)]
      : ['Möglicher Auslöser', r.lines.trigger],
    ['Offen', r.lines.open],
  ].filter(([, v]) => v);
  const tl = r.timeline.length ? `<details class="ans-block"><summary>Zeitlinie (Uhrzeit Berlin)</summary><ol class="why-tl">${r.timeline.map((e) => `<li><span class="num">${dmh(e.t)}</span> ${e.url ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.label)}</a>` : esc(e.label)}</li>`).join('')}</ol></details>` : '';
  return `<div class="ans why" data-why-status="${r.status}">
    <p class="verdict ${r.tone === 'ok' ? 'ok' : r.tone === 'bad' ? 'bad' : 'open'}">${esc(r.head)}</p>
    <ul class="why-lines">${lines.map(([k, v]) => `<li><b>${k}:</b> ${esc(v)}</li>`).join('')}</ul>
    ${w.meta.practice && !w.meta.practice.revealed ? `<p class="muted small">Übungsmodus: nur Meldungen, die bis ${dmh(w.meta.practice.cutoff)} veröffentlicht waren. Spätere Rückblicke erst nach dem Aufdecken.</p>` : ''}
    ${tl}
    <details class="ans-block"><summary>Quellen · ${SRC_STATUS[r.status](ok, r.sources.length)}</summary>${sourcesHtml(w)}</details>
    <p class="muted small">Daten: ${esc(w.meta.data)}. Liquidationsdaten: nicht verfügbar.</p>
    <div class="chips-row">
      <button class="chip-btn" data-act="ask" data-text="Kam die News vor dem ${w.move.dir === 'down' ? 'Abverkauf' : 'Anstieg'}?">Kam die News vorher?</button>
      <button class="chip-btn" data-act="ask" data-text="Ist ${w.other} mitgezogen?">Ist ${w.other} mitgezogen?</button>
      <button class="chip-btn" data-act="ask" data-text="Zeig mir die Quelle">Quelle zeigen</button>
    </div>
  </div>`;
}

function sourcesHtml(w) {
  const r = w.result;
  const asOf = r.newsAsOf && w.newsMode === 'snapshot' ? `<p class="small">Nachrichtenstand: ${dmh(r.newsAsOf)} Uhr (Abruf alle 30 Minuten über GitHub).</p>` : '';
  const rows = r.sources.map((s) => `<li class="src-${s.status}"><b>${esc(s.name)}</b> – ${s.status === 'ok'
    ? `${s.count} Meldungen${s.coverageFrom ? `, reicht zurück bis ${dmh(s.coverageFrom)}` : ''}${s.covers ? '' : ' (deckt den Zeitraum nicht ab)'}`
    : `nicht erreichbar (${esc(s.error)})`}</li>`).join('');
  const rel = (r.news || []).filter((c) => c.rel >= 2.5).slice(0, 6);
  return `${asOf}<ul class="plain-s">${rows}</ul>${rel.length ? `<p class="small"><b>Meldungen im Umfeld (3 h davor bis 2 h danach)</b></p><ul class="plain-s">${rel.map(newsLi).join('')}</ul>` : ''}
    <p class="muted small">Gleiche Meldung auf mehreren Portalen zählt als eine Quelle. Uhrzeiten in Berlin. „Veröffentlicht“ ist nicht der Zeitpunkt des Ereignisses.</p>`;
}

function newsLi(c) {
  const t = c.eventAt ?? c.publishedAt;
  return `<li><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title)}</a> <span class="muted">· ${esc(c.sourceName)} · ${c.eventAt != null ? `${esc(c.eventBasis)} ${dmh(t)}` : `veröffentlicht ${dmh(t)}`}${c.portals?.length > 1 ? ` · ${c.portals.length} Portale` : ''}${c.timing ? ` · ${esc(TIMING_TEXT[c.timing])}` : ''}</span></li>`;
}

/** Rückfragen zur selben Bewegung */
export function followUp(kind, w) {
  const r = w.result, m = w.move;
  if (kind === 'squeeze') return `<p>Ob ein Short Squeeze mitwirkte, kann ich nicht prüfen: Hyperliquid stellt keine marktweiten Liquidationsdaten öffentlich bereit. Belegbar ist nur Kurs und Volumen${m.volRatio ? ` (Volumen ${m.volRatio.toLocaleString('de-DE', { maximumFractionDigits: 1 })}× des Schnitts)` : ''}.</p>`;
  if (!m.notable) return `<p>Es gab keine auffällige Bewegung – ${esc(r.lines.move || '')}</p>`;
  if (kind === 'timing') {
    if (r.status === 'unreachable') return '<p>Das kann ich nicht prüfen: Die Nachrichtenquellen sind nicht erreichbar.</p>';
    if (r.status === 'notCovered') return '<p>Das kann ich nicht prüfen: Die erreichbaren Quellen reichen nicht so weit zurück.</p>';
    const focus = r.claim?.hits?.[0] || r.trigger;
    if (focus) {
      const t = focus.eventAt ?? focus.publishedAt;
      const d = Math.round((m.start - t) / 60_000);
      const basis = focus.eventAt != null ? 'belegte Uhrzeit' : 'Veröffentlichung';
      if (t <= m.start) return `<p><b>Ja.</b> ${esc(focus.sourceName)}: ${basis} ${hm(t)} Uhr, die Bewegung begann um ${hm(m.start)} Uhr – ${d} Minuten später. Das passt zeitlich, beweist aber keine Ursache.</p>`;
      if (focus.eventAt == null) return `<p><b>Offen.</b> ${esc(focus.sourceName)} veröffentlichte um ${hm(t)} Uhr, die Bewegung begann um ${hm(m.start)} Uhr. Wann das Ereignis selbst war, steht nicht in der Meldung.</p>`;
      return `<p><b>Nein.</b> ${esc(focus.sourceName)}: ${basis} ${hm(t)} Uhr – ${-d} Minuten <i>nach</i> dem Beginn um ${hm(m.start)} Uhr. Den Beginn kann das nicht erklären.</p>`;
    }
    const first = (r.news || []).filter((c) => c.rel >= 2.5 && c.content === 'catalyst').sort((a, b) => (a.eventAt ?? a.publishedAt) - (b.eventAt ?? b.publishedAt)).find((c) => (c.eventAt ?? c.publishedAt) > m.start);
    return first ? `<p><b>Nein.</b> Die erste passende Meldung kam um ${hm(first.eventAt ?? first.publishedAt)} Uhr (${esc(first.sourceName)}), die Bewegung begann schon um ${hm(m.start)} Uhr.</p>`
      : '<p>In den geprüften Quellen gibt es keine passende Meldung – weder davor noch danach.</p>';
  }
  if (kind === 'other') {
    if (w.otherPct == null) return `<p>Für ${w.other} habe ich für diesen Zeitraum keine Kursdaten.</p>`;
    const same = Math.sign(w.otherPct) === Math.sign(m.pct) && Math.abs(w.otherPct) >= Math.abs(m.pct) * 0.5;
    return `<p>${w.other} von ${hm(m.start)} bis ${hm(m.end)} Uhr: <b>${pctTxt(w.otherPct)}</b> (${w.coin} ${pctTxt(m.pct)}). ${same
      ? `${w.other} lief mit – das spricht eher für eine marktweite Bewegung als für eine reine ${w.coin}-Nachricht.`
      : `${w.other} lief kaum mit – die Bewegung betraf vor allem ${w.coin}.`}</p>`;
  }
  if (kind === 'source') {
    const list = [...(r.claim?.hits || []), ...(r.trigger ? [r.trigger] : []), ...(r.news || [])];
    const uniq = list.filter((x) => x.rel == null || x.rel >= 2.5).filter((x, i, l) => l.findIndex((y) => y.url === x.url) === i).slice(0, 5);
    if (!uniq.length) return r.status === 'unreachable' ? '<p>Keine Quelle: Die Nachrichtenquellen waren nicht erreichbar.</p>' : '<p>Ich habe keine passende Meldung gefunden – es gibt also keine Quelle, die ich zeigen kann.</p>';
    return `<p>Die passenden Meldungen (Uhrzeit Berlin):</p><ul class="plain-s">${uniq.map(newsLi).join('')}</ul>`;
  }
  return '';
}
