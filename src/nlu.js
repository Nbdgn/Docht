// Deutsches Satzverständnis für den Docht-Chat – regelbasiert, ohne externe KI.
// Erkennt Absichten (prüfen, Statistik, Variante …) und Werte (Einstieg, Stop, Margin, Hebel …).
// Rechnet nichts: alle Zahlen und Regeln werden danach in Code geprüft.

const NUM_WORDS = {
  null: 0, ein: 1, eins: 1, eine: 1, einen: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9,
  zehn: 10, elf: 11, zwölf: 12, dreizehn: 13, vierzehn: 14, fünfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19,
  zwanzig: 20, dreißig: 30, vierzig: 40, fünfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90, hundert: 100,
};

/** "60.000" -> 60000, "58.400,5" -> 58400.5, "1,5" -> 1.5, "60k" -> 60000, "1.5" -> 1.5 */
export function parseNumber(raw) {
  let t = String(raw).trim().toLowerCase().replace(/\s/g, '');
  let mult = 1;
  if (/k$/.test(t)) { mult = 1000; t = t.slice(0, -1); }
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const v = Number(t);
  return Number.isFinite(v) ? v * mult : NaN;
}

// Zahl mit Tausenderpunkten/Leerzeichen, Dezimalkomma oder -punkt, optional „k“
const NUM = String.raw`(\d{1,3}(?:[.  ]\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(\s?k\b)?`;

/** Zahlwörter (häufig bei Diktat) in Ziffern umwandeln: „zwanzig“ -> „20“, „einundzwanzig“ -> „21“ */
function wordsToDigits(text) {
  return text.replace(/\b([a-zäöüß]+)\b/g, (w) => {
    const lw = w.toLowerCase();
    if (lw in NUM_WORDS && !['ein', 'eine', 'einen'].includes(lw)) return String(NUM_WORDS[lw]);
    const m = lw.match(/^(ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun)und(zwanzig|dreißig|vierzig|fünfzig|sechzig|siebzig|achtzig|neunzig)$/);
    if (m) return String(NUM_WORDS[m[1]] + NUM_WORDS[m[2]]);
    const f = lw.match(/^(zwei|drei|vier|fünf|zehn|zwanzig|fünfzig)fach(e|en|er)?$/);
    if (f) return `${NUM_WORDS[f[1]]}fach`;
    return w;
  });
}

export function normalize(text) {
  let t = ' ' + String(text || '') + ' ';
  t = t.replace(/^\s*(hey|hallo|hi|ok|okay)[,!]?\s+docht[,!:]?\s*/i, ' ');
  t = wordsToDigits(t);
  t = t.replace(/€/g, ' euro ').replace(/\$/g, ' dollar ');
  t = t.replace(/(\d)\s*[x×](?=\s|$|[.,!?])/gi, '$1 x ');
  t = t.replace(/\s+/g, ' ');
  return t.toLowerCase();
}

function grab(t, re, used) {
  const m = re.exec(t);
  if (!m) return null;
  const idx = m.index + m[0].lastIndexOf(m.groups.num);
  if (used.some(([a, b]) => idx < b && a < idx + m.groups.num.length)) return null;
  used.push([idx, idx + m.groups.num.length]);
  return { value: parseNumber(m.groups.num + (m.groups.k || '')), raw: m.groups.num, unit: m.groups.unit || null };
}

/**
 * Zerlegt eine Nachricht.
 * now: Date für relative Zeitangaben.
 * Rückgabe: { intents:Set, values:{…}, coin, dir, status, variant, raw }
 */
export function parseMessage(text, { now = new Date() } = {}) {
  const t = normalize(text);
  const used = [];
  const v = {};
  const N = `(?<num>${NUM.replace('(\\s?k\\b)?', '')})(?<k>\\s?k\\b)?`;
  const CUR = `(?:\\s*(?<unit>euro|eur|usdc|usd|dollar))?`;

  // Uhrzeiten zuerst als „belegt“ markieren, damit „um 14:30“ nicht als Preis gelesen wird
  for (const m of t.matchAll(/\b(?:seit|um|ab|gegen)\s+\d{1,2}(?:[:.]\d{2})?\s*(?:uhr)?|\b\d{1,2}:\d{2}\b|\bvor\s+\d+\s*(?:minute|minuten|stunde|stunden|std)\b/g)) used.push([m.index, m.index + m[0].length]);

  // --- Werte mit Bezeichnung (Reihenfolge: spezifisch vor allgemein)
  const liq = grab(t, new RegExp(String.raw`(?:liquidation\w*|liq\b|liquidiert)\D{0,22}?${N}${CUR}`), used);
  if (liq) v.liq = liq;
  const stop = grab(t, new RegExp(String.raw`\b(?:stop|stopp|stop-?loss|sl)\b\D{0,22}?${N}${CUR}`), used);
  if (stop) v.stop = stop;
  const target = grab(t, new RegExp(String.raw`\b(?:ziel|take[- ]?profit|tp|gewinnmitnahme|kursziel)\b\D{0,22}?${N}${CUR}`), used);
  if (target) v.target = target;
  const entry = grab(t, new RegExp(String.raw`\b(?:einstieg\w*|eingestiegen|entry|eröffnet|gekauft|eingekauft)\b\D{0,22}?${N}${CUR}`), used)
    || grab(t, new RegExp(String.raw`\b(?:bei|zu)\s+${N}${CUR}\s+(?:rein|eingestiegen|gekauft|eröffnet)`), used);
  if (entry) v.entry = entry;
  const lev = grab(t, new RegExp(String.raw`${N}\s*(?:er)?[- ]?(?:hebel|fach|x\b|mal hebel)`), used)
    || grab(t, new RegExp(String.raw`\bhebel\b\D{0,12}?${N}`), used);
  if (lev) v.lev = lev;
  const notional = grab(t, new RegExp(String.raw`\b(?:positionswert|positionsgröße|position von|positionsgröße von)\D{0,10}?${N}${CUR}`), used);
  if (notional) v.notional = notional;
  const margin = grab(t, new RegExp(String.raw`${N}${CUR}\s*(?:margin|einsatz|sicherheit)`), used)
    || grab(t, new RegExp(String.raw`\b(?:margin|einsatz)\b\D{0,12}?${N}${CUR}`), used)
    || grab(t, new RegExp(String.raw`\bmit\s+${N}\s*(?<unit>euro|eur|usdc|dollar)\b`), used);
  if (margin) v.margin = margin;

  // --- Einstiegszeit
  const tm = t.match(/\b(?:seit|um|ab|gegen)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?\b/);
  const ago = t.match(/\bvor\s+(\d+)\s*(minute|minuten|stunde|stunden|std)\b/);
  if (/einstieg(szeit)?\s*(war\s*)?(jetzt|gerade|eben)|gerade eben (rein|eingestiegen)|jetzt eingestiegen/.test(t)) v.entryTime = now.getTime();
  else if (tm && (/uhr|einstieg|eingestiegen|drin|rein|eröffnet/.test(t))) {
    const d = new Date(now); d.setHours(+tm[1], tm[2] ? +tm[2] : 0, 0, 0);
    if (/gestern/.test(t) || d.getTime() > now.getTime() + 5 * 60_000) d.setDate(d.getDate() - 1);
    v.entryTime = d.getTime();
  } else if (ago) v.entryTime = now.getTime() - +ago[1] * (/min/.test(ago[2]) ? 60_000 : 3_600_000);

  // --- Coin, Richtung, Status
  let coin = null;
  const hasBtc = /\b(btc|bitcoin|bitcoins)\b/.test(t), hasEth = /\b(eth|ether|ethereum)\b/.test(t);
  const hasSp = /\bs ?& ?p\b|\bs ?und ?p\b|\bsp ?500\b|\bs ?& ?p ?500\b|\bspx\b|\bspy\b|aktienindex|us-index|\bindex\b/.test(t);
  const hits = [hasBtc && 'BTC', hasEth && 'ETH', hasSp && 'SP500'].filter(Boolean);
  if (hits.length === 1) coin = hits[0];
  let dir = null;
  if (/\blong\b|\bgekauft\b|\bkauf(e|en)?\b/.test(t)) dir = 'long';
  if (/\bshort\b|\bleerverkauf/.test(t)) dir = dir ? null : 'short';
  let status = null;
  if (/\b(bin|ist|sind|war)\s+(schon\s+|bereits\s+|jetzt\s+|gerade\s+)*(btc\s+|eth\s+|bitcoin\s+|ether\s+)?(drin|long|short|im trade|eingestiegen|positioniert)|schon drin|bereits drin|offene position|position (ist )?offen|eingestiegen|habe .{0,25}(offen|eröffnet)/.test(t)) status = 'open';
  else if (/\b(will|möchte|plane|überlege|würde|vorhaben|geplant|planung|einsteigen)\b/.test(t)) status = 'planned';
  const closed = /\b(bin raus|position (ist )?geschlossen|habe geschlossen|ausgestoppt|verkauft und raus)\b/.test(t);

  // --- Absichten
  const intents = new Set();
  if (/prüf|check|passt|regel|okay\?|ok\?|bewert|einschätz|soll ich|was sagst du/.test(t)) intents.add('check');
  if (/wie lief|bilanz|historisch|statistik|bisher|vergangenheit|trefferquote|wie oft|erfolgsquote/.test(t)) intents.add('stats');
  if (/wie alt|seit wann|wann (wurde|war|kam)|wie lange (schon|her)|alter der marke|wann bestätigt/.test(t)) intents.add('age');
  if (/erklär|vergleich|ähnlich|\bfall \d/.test(t)) intents.add('explain');
  if (/verlust|verliere|risiko|wie viel|was kostet|gebühr/.test(t)) intents.add('loss');
  if (/was wäre|was ist wenn|wenn ich|\bund mit\b|\bund bei\b|angenommen|variante|\bhalb(e|er|en)?\b|doppelt|hälfte/.test(t)) intents.add('whatif');
  if (/^\s*(ja[,!]?\s*)?(übernimm|übernehmen|variante übernehmen)/.test(t)) intents.add('apply');
  if (/zurücksetzen|vergiss (alles|die position)|neu anfangen|neue position/.test(t) || closed) intents.add('reset');
  if (/\bhilfe\b|was kannst du|wie funktioniert/.test(t)) intents.add('help');

  // --- „Warum bewegt sich der Kurs?“ und Rückfragen zur selben Bewegung
  if (/\bwarum\b|\bwieso\b|\bweshalb\b|was (war|ist|geht) (da |hier |bei |gerade |denn )*.{0,30}\blos\b|\bnews\b|nachricht|meldung|auslöser|grund (für|dafür)|woran liegt|liegt (das|es) an|was steckt dahinter/.test(t)
    || (/\b(weil|wegen)\b/.test(t) && /\?|\b(boomt|steigt|fällt|crasht|pumpt|dumpt)\b/.test(t))) intents.add('why');
  if (/(kam|war|gab es) (die |eine )?(news|nachricht|meldung|aussage) (vor|nach|erst)|vor dem (anstieg|abverkauf|dip|beginn|absturz)|zeitlich/.test(t)) intents.add('whyTiming');
  if (/mitgezogen|mitgelaufen|mitgegangen|\b(eth|ether|btc|bitcoin)\b.{0,25}\b(auch|mit|gleichzeitig|ebenfalls)\b(?!.*\b(margin|hebel)\b)/.test(t) && !intents.has('check')) intents.add('whyOther');
  if (/zeig (mir )?(die |deine )?(quelle|quellen|links?)|\bwelche quelle|\bquelle\?|\blink\b/.test(t)) intents.add('whySource');
  if (/\bdies(e|em|en|er|es)\s+(dip|anstieg|kerze|bewegung|absturz|einbruch|pump|spike|docht|sprung)\b/.test(t)) intents.add('whyPick');
  if (/squeeze|liquidation(en|swelle)|liquidiert worden/.test(t) && intents.has('why')) intents.add('whySqueeze');
  let expectDir = null;
  if (/\b(hoch|boom\w*|steig\w*|pump\w*|rall\w*|schießt|explodier\w*|anstieg)\b/.test(t)) expectDir = 'up';
  if (/\b(dip|fällt|fiel|crash\w*|runter|dump\w*|absturz|einbruch|abverkauf)\b/.test(t)) expectDir = expectDir ? null : 'down';

  // --- Varianten (nur in Was-wäre-wenn-Fragen)
  let variant = null;
  if (intents.has('whatif')) {
    variant = {};
    if (/\bhalb(e|er|en)?\b|hälfte/.test(t)) variant.size = 0.5;
    else if (/doppelt/.test(t)) variant.size = 2;
    const pct = t.match(/(\d+)\s*%\s*(der\s*)?(größe|position)/);
    if (pct) variant.size = +pct[1] / 100;
    for (const k of ['lev', 'stop', 'target', 'entry', 'margin']) if (v[k]) { variant[k] = v[k]; delete v[k]; }
    if (!Object.keys(variant).length) variant = null;
  }

  return { intents, values: v, coin, dir, status, closed, variant, normalized: t, expectDir };
}

/** Plausibilität eines Preises relativ zum Marktpreis: bei >25 % Abweichung Vorschlag mit Faktor 10. */
export function checkPrice(value, ref) {
  if (!(value > 0) || !(ref > 0)) return { ok: false, suggestion: null };
  const dev = Math.abs(value / ref - 1);
  if (dev <= 0.25) return { ok: true };
  const cands = [value * 10, value / 10, value * 100, value / 100, value * 1000].filter((x) => Math.abs(x / ref - 1) <= 0.25);
  return { ok: false, suggestion: cands[0] ?? null, dev };
}
