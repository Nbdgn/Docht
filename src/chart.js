// Leichter Canvas-Kerzenchart ohne Abhängigkeiten.
// Kerze: [zeitMs, open, high, low, close, volumen]

import { toDisp, fromDisp, TZ } from './fx.js';

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const fmtTime = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit' });
const fmtHour = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });

export function fmtPrice(p) {
  p = toDisp(p); // Anzeige in € oder $ (intern immer USD)
  const d = Math.abs(p) >= 1000 ? 0 : Math.abs(p) >= 100 ? 1 : 2;
  return p.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtPct(x, digits = 1) {
  const s = (x * 100).toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return (x > 0 ? '+' : '') + s + ' %';
}

function fmtAtr(v) {
  return (v > 0 ? '+' : '') + v.toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' ATR';
}

export class CandleChart {
  /**
   * opts: { compact: bool (keine Achsen/Tooltip), height }
   */
  constructor(host, opts = {}) {
    this.host = host;
    this.opts = opts;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'chart-canvas';
    host.appendChild(this.canvas);
    if (!opts.compact) {
      this.tip = document.createElement('div');
      this.tip.className = 'chart-tip';
      this.tip.hidden = true;
      host.appendChild(this.tip);
      this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
      this.canvas.addEventListener('pointerdown', (e) => this.onMove(e));
      this.canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; this.draw(); });
    }
    if (opts.onTap) this.setTap(opts.onTap);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(host);
    this.data = null;
  }

  /**
   * data: {
   *   candles,            // sichtbare Kerzen
   *   slots,              // Gesamtzahl Plätze auf der x-Achse (>= candles.length)
   *   pct: base|null,     // Prozent-Modus relativ zu diesem Preis
   *   yRange: [lo, hi],   // optional (Prozent-Modus: Anteile, z. B. -0.05)
   *   decision: idx,      // senkrechte Linie nach dieser Kerze
   *   hideAfter: idx,     // Kerzen danach werden verdeckt (nicht gezeichnet, nicht skaliert)
   *   running: bool,      // letzte Kerze läuft noch
   *   levels: [{price, label, kind}],
   *   marks: [{idx, dir:'up'|'down'}],
   *   shade: [fromIdx, toIdx]
   * }
   */
  set(data) { this.data = data; this.draw(); }

  val(p) { const b = this.data.pct; return b ? (p / b - 1) / (this.data.div || 1) : p; }

  layout() {
    const r = this.host.getBoundingClientRect();
    const w = Math.max(80, r.width), h = this.opts.height || Math.max(60, r.height);
    const compact = this.opts.compact;
    return { w, h, left: compact ? 2 : 4, right: compact ? 2 : 58, top: compact ? 4 : 10, bottom: compact ? 4 : 20 };
  }

  draw() {
    const d = this.data; if (!d) return;
    const g = this.layout();
    const dpr = window.devicePixelRatio || 1;
    const cv = this.canvas;
    cv.width = Math.round(g.w * dpr); cv.height = Math.round(g.h * dpr);
    cv.style.width = g.w + 'px'; cv.style.height = g.h + 'px';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, g.w, g.h);

    const C = {
      up: css('--up'), down: css('--down'), grid: css('--grid'), text: css('--muted'), accent: css('--accent'),
      level: css('--level'), bg: css('--surface'), hidden: css('--hidden'), textStrong: css('--text'),
    };
    const cs = d.candles;
    const slots = Math.max(d.slots || cs.length, cs.length);
    const visEnd = d.hideAfter != null ? Math.min(d.hideAfter, cs.length - 1) : cs.length - 1;
    const pw = g.w - g.left - g.right, ph = g.h - g.top - g.bottom;
    const sw = pw / slots;
    this.geom = { g, sw, slots, visEnd };

    // y-Bereich nur aus sichtbaren Kerzen (verdeckte verraten sonst den Verlauf)
    let lo = Infinity, hi = -Infinity;
    if (d.yRange) [lo, hi] = d.yRange;
    else {
      for (let i = 0; i <= visEnd; i++) { lo = Math.min(lo, this.val(cs[i][3])); hi = Math.max(hi, this.val(cs[i][2])); }
      for (const lv of d.levels || []) { const v = this.val(lv.price); if (v > lo - (hi - lo) * 0.6 && v < hi + (hi - lo) * 0.6) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
      const pad = (hi - lo) * (this.opts.compact ? 0.16 : 0.08) || Math.abs(hi) * 0.01 || 1;
      lo -= pad; hi += pad;
    }
    this.yr = [lo, hi];
    const y = (v) => g.top + (1 - (v - lo) / (hi - lo)) * ph;
    const x = (i) => g.left + (i + 0.5) * sw;
    this.x = x; this.y = y;

    // Raster + Achse
    if (!this.opts.compact) {
      ctx.font = '10.5px ' + css('--font-num');
      ctx.textBaseline = 'middle';
      const nT = Math.max(3, Math.floor(ph / 46));
      // Preisachse: runde Werte in der Anzeigewährung
      const ticks = d.div || d.pct ? niceTicks(lo, hi, nT) : niceTicks(toDisp(lo), toDisp(hi), nT).map(fromDisp);
      for (const t of ticks) {
        const yy = Math.round(y(t)) + 0.5;
        ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.left, yy); ctx.lineTo(g.w - g.right, yy); ctx.stroke();
        ctx.fillStyle = C.text; ctx.textAlign = 'left';
        ctx.fillText(d.div ? fmtAtr(t) : d.pct ? fmtPct(t, Math.abs(hi - lo) < 0.03 ? 1 : 0).replace(' %', '%') : fmtPrice(t), g.w - g.right + 6, yy);
      }
      // Zeitachse
      ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
      const step = Math.max(1, Math.ceil(70 / sw));
      const spanMs = cs.length > 1 ? cs[cs.length - 1][0] - cs[0][0] : 0;
      for (let i = step; i < cs.length; i += step) {
        const t = new Date(cs[i][0]);
        const lbl = spanMs > 2.5 * 86400000 ? fmtDay.format(t) : fmtHour.format(t);
        ctx.fillStyle = C.text; ctx.fillText(lbl, x(i), g.h - 6);
      }
    }

    // Schattierung (z. B. Ereignisbereich)
    if (d.shade) {
      const [a, b] = d.shade;
      ctx.fillStyle = css('--shade');
      ctx.fillRect(x(a) - sw / 2, g.top, (b - a + 1) * sw, ph);
    }

    // Verdeckter Bereich
    if (d.hideAfter != null && d.hideAfter < slots - 1) {
      const x0 = x(d.hideAfter) + sw / 2, x1 = g.w - g.right;
      ctx.save();
      ctx.beginPath(); ctx.rect(x0, g.top, x1 - x0, ph); ctx.clip();
      ctx.fillStyle = C.hidden; ctx.fillRect(x0, g.top, x1 - x0, ph);
      ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
      for (let k = -ph; k < x1 - x0; k += 9) { ctx.beginPath(); ctx.moveTo(x0 + k, g.top + ph); ctx.lineTo(x0 + k + ph, g.top); ctx.stroke(); }
      ctx.restore();
      if (!this.opts.compact && x1 - x0 > 50) {
        ctx.fillStyle = C.text; ctx.font = '11px ' + css('--font'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(d.hiddenLabel || 'verdeckt', (x0 + x1) / 2, g.top + ph / 2);
      }
    }

    // Marken
    for (const lv of d.levels || []) {
      const v = this.val(lv.price); if (v < lo || v > hi) continue;
      const yy = Math.round(y(v)) + 0.5;
      const lc = lv.color ? css(lv.color) : C.level;
      ctx.strokeStyle = lc; ctx.lineWidth = lv.width || 1; ctx.setLineDash(lv.solid ? [] : [4, 3]);
      const xs = lv.fromIdx != null ? x(lv.fromIdx) : g.left;
      ctx.beginPath(); ctx.moveTo(xs, yy); ctx.lineTo(g.w - g.right, yy); ctx.stroke();
      ctx.setLineDash([]);
      if (lv.fromIdx != null) { ctx.fillStyle = lc; ctx.beginPath(); ctx.arc(xs, yy, 2.5, 0, Math.PI * 2); ctx.fill(); }
      if (!this.opts.compact && lv.label) {
        ctx.font = '10px ' + css('--font'); ctx.textBaseline = lv.below ? 'top' : 'bottom';
        ctx.fillStyle = lc;
        // Linie beginnt weit rechts -> Beschriftung links davon, damit sie nicht mit Ereignis-Labels kollidiert
        const rightSide = lv.fromIdx != null && xs > g.left + (g.w - g.left - g.right) * 0.6;
        ctx.textAlign = rightSide ? 'right' : 'left';
        ctx.fillText(lv.label, rightSide ? xs - 6 : Math.max(g.left + 2, xs + 4), lv.below ? yy + 2 : yy - 2);
      }
    }

    // Hervorgehobene Kerzen (z. B. eigene Auswahl)
    for (const hl of d.highlights || []) {
      if (hl.idx < 0 || hl.idx > visEnd) continue;
      ctx.fillStyle = css(hl.color || '--shade');
      ctx.fillRect(x(hl.idx) - sw / 2, g.top, sw, ph);
    }

    // Kerzen
    const bw = Math.max(1, Math.min(14, sw * 0.68));
    for (let i = 0; i <= visEnd; i++) {
      const c = cs[i];
      const o = this.val(c[1]), h = this.val(c[2]), l = this.val(c[3]), cl = this.val(c[4]);
      const up = cl >= o;
      const col = up ? C.up : C.down;
      const xx = Math.round(x(i)) + 0.5;
      ctx.globalAlpha = d.running && i === cs.length - 1 ? 0.5 : (d.dimBefore != null && i < d.dimBefore ? 0.45 : 1);
      ctx.strokeStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xx, Math.round(y(h))); ctx.lineTo(xx, Math.round(y(l))); ctx.stroke();
      const yt = y(Math.max(o, cl)), yb = y(Math.min(o, cl));
      const bh = Math.max(1, yb - yt);
      ctx.fillStyle = col;
      const bx = Math.round(x(i) - bw / 2);
      ctx.fillRect(bx, Math.round(yt), Math.max(1, Math.round(bw)), Math.max(1, Math.round(bh)));
      ctx.globalAlpha = 1;
    }

    // Ereignis-Marker (optional beschriftet; Beschriftungen werden gestaffelt, damit sie sich nicht überlagern)
    const placed = [];
    for (const m of d.marks || []) {
      if (m.idx < 0 || m.idx > visEnd) continue;
      const c = cs[m.idx];
      const xx = x(m.idx);
      const col = m.color ? css(m.color) : C.accent;
      ctx.fillStyle = col;
      ctx.beginPath();
      let ty;
      if (m.dir === 'up') { const yy = y(this.val(c[3])) + 5; ctx.moveTo(xx, yy); ctx.lineTo(xx - 4, yy + 6); ctx.lineTo(xx + 4, yy + 6); ty = yy + 8; }
      else { const yy = y(this.val(c[2])) - 5; ctx.moveTo(xx, yy); ctx.lineTo(xx - 4, yy - 6); ctx.lineTo(xx + 4, yy - 6); ty = yy - 8; }
      ctx.closePath(); ctx.fill();
      if (m.label && !this.opts.compact) {
        ctx.font = '600 9.5px ' + css('--font');
        const tw = ctx.measureText(m.label).width + 8;
        let bx = Math.min(Math.max(g.left, xx - tw / 2), g.w - g.right - tw);
        let by = m.dir === 'up' ? ty : ty - 14;
        // Staffeln bei Überlappung; stößt die Beschriftung an den Rand, in die Gegenrichtung ausweichen
        const hits = (yy) => placed.some((p) => bx < p[0] + p[2] && p[0] < bx + tw && Math.abs(p[1] - yy) < 14);
        const minY = g.top, maxY = g.top + ph - 14;
        let step = m.dir === 'up' ? 15 : -15;
        by = Math.min(Math.max(minY, by), maxY);
        for (let k = 0; k < 8 && hits(by); k++) {
          let next = by + step;
          if (next > maxY || next < minY) { step = -step; next = by + step; }
          by = Math.min(Math.max(minY, next), maxY);
        }
        placed.push([bx, by, tw]);
        ctx.fillStyle = 'rgba(20,20,26,0.88)'; roundRect(ctx, bx, by, tw, 14, 4); ctx.fill();
        ctx.fillStyle = col; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(m.label, bx + 4, by + 7.5);
      }
    }

    // Entscheidungslinie
    if (d.decision != null) {
      const xx = Math.round(x(d.decision) + sw / 2) + 0.5;
      ctx.strokeStyle = C.accent; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(xx, g.top); ctx.lineTo(xx, g.top + ph); ctx.stroke(); ctx.setLineDash([]);
      if (!this.opts.compact) {
        ctx.font = '10px ' + css('--font'); ctx.fillStyle = C.accent; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillText(d.decisionLabel || 'Entscheidung', xx - 4, g.top + 2);
      }
    }

    // Letzter Kurs
    if (!this.opts.compact && d.showLast !== false && visEnd >= 0) {
      const lc = this.val(cs[visEnd][4]);
      const yy = Math.round(y(lc));
      ctx.fillStyle = C.accent;
      roundRect(ctx, g.w - g.right + 2, yy - 8, g.right - 4, 16, 4); ctx.fill();
      ctx.fillStyle = css('--on-accent'); ctx.font = '600 10.5px ' + css('--font-num'); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(d.div ? fmtAtr(lc) : d.pct ? fmtPct(lc).replace(' %', '%') : fmtPrice(cs[visEnd][4]), g.w - g.right + 6, yy + 0.5);
    }

    // Fadenkreuz
    if (this.hover != null && this.hover <= visEnd) {
      const xx = Math.round(x(this.hover)) + 0.5;
      ctx.strokeStyle = css('--crosshair'); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(xx, g.top); ctx.lineTo(xx, g.top + ph); ctx.stroke();
    }
  }

  /** Antippen aktivieren/ändern (null = aus). */
  setTap(fn) {
    this.tapFn = fn;
    if (!this.tapBound) {
      let start = null;
      this.canvas.addEventListener('pointerdown', (e) => { start = [e.clientX, e.clientY]; });
      this.canvas.addEventListener('pointerup', (e) => {
        if (!this.tapFn || !start || Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 10) return;
        const hit = this.hitTest(e);
        if (hit) this.tapFn(hit);
      });
      this.tapBound = true;
    }
    this.canvas.style.cursor = fn ? 'crosshair' : '';
  }

  /** Bildschirmposition -> {idx (Kerze, kann leer sein), price (echter Preis)} */
  hitTest(e) {
    if (!this.data || !this.geom) return null;
    const r = this.canvas.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const { g, sw } = this.geom;
    if (px < g.left || px > g.w - g.right || py < g.top || py > g.h - g.bottom) return null;
    const idx = Math.floor((px - g.left) / sw);
    const [lo, hi] = this.yr;
    const v = lo + (1 - (py - g.top) / (g.h - g.top - g.bottom)) * (hi - lo);
    const b = this.data.pct;
    const price = b ? b * (1 + v * (this.data.div || 1)) : v;
    return { idx, price, py };
  }

  /** Preis -> y in Pixel (für Einrasten) */
  yOf(price) { return this.y ? this.y(this.val(price)) : null; }

  onMove(e) {
    if (!this.data || !this.geom) return;
    const r = this.canvas.getBoundingClientRect();
    const px = e.clientX - r.left;
    const { g, sw, visEnd } = this.geom;
    const i = Math.floor((px - g.left) / sw);
    if (i < 0 || i > visEnd) { this.hover = null; this.tip.hidden = true; this.draw(); return; }
    this.hover = i; this.draw();
    const c = this.data.candles[i];
    const ch = c[4] / c[1] - 1;
    const rows = [
      ['O', fmtPrice(c[1])], ['H', fmtPrice(c[2])], ['L', fmtPrice(c[3])], ['C', fmtPrice(c[4])],
    ];
    let extra = `<span class="${ch >= 0 ? 'pos' : 'neg'}">${fmtPct(ch, 2)}</span>`;
    if (this.data.pct) extra += ` <span class="muted">· ${fmtPct(c[4] / this.data.pct - 1, 1)} ggü. Entsch.</span>`;
    const running = this.data.running && i === this.data.candles.length - 1 ? ' <span class="muted">· läuft</span>' : '';
    this.tip.innerHTML = `<div class="tip-time">${fmtTime.format(new Date(c[0]))}${running}</div>
      <div class="tip-grid">${rows.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('')}</div><div class="tip-ch">${extra}</div>`;
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth;
    const left = px > g.w / 2 ? Math.max(4, this.x(i) - tw - 12) : Math.min(g.w - tw - 4, this.x(i) + 12);
    this.tip.style.left = left + 'px';
    this.tip.style.top = '8px';
  }

  destroy() { this.ro.disconnect(); this.host.innerHTML = ''; }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function niceTicks(lo, hi, n) {
  const span = hi - lo; if (!(span > 0)) return [lo];
  const raw = span / n;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const out = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(+t.toFixed(10));
  return out;
}
