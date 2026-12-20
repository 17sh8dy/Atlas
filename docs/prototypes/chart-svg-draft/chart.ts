/**
 * Charts and flow diagrams drawn by CODE from what the person gave (2.10, P5).
 *
 * A model asked to "draw a bar chart of 3, 5 and 12" as SVG can make the 12 bar shorter than the 5: a picture of
 * numbers is exactly where a small model invents things. So the model (or the person) supplies only the data — labels
 * and numbers, or a list of steps — and this file does the geometry. The result is plain SVG built from a few
 * elements, escaped here and then run through the same `sanitizeSvg` as any drawing before it is saved.
 *
 * No dependency, no script, no external reference, no font file: system font names only.
 */

export type ChartKind = 'bar' | 'line' | 'pie';

export interface ChartData {
  kind: ChartKind;
  title?: string;
  labels: string[];
  values: number[];
}

/** Text for an SVG text node or attribute: only the five entities the sanitiser accepts. */
export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** "Jan, Feb, Mar" / "Jan\nFeb" / "Jan | Feb" -> ["Jan","Feb","Mar"]. */
export function splitList(raw: string): string[] {
  const sep = raw.includes('\n') ? /\n/ : raw.includes('|') ? /\|/ : raw.includes(';') ? /;/ : /,/;
  return raw
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "3, 5, 12.5" -> [3,5,12.5]. Thousands separators are not guessed at: "1,000" in a comma list is two values. */
export function parseValues(raw: string): number[] | null {
  const parts = splitList(raw);
  const out: number[] = [];
  for (const p of parts) {
    const n = Number(p.replace(/[%\s]/g, ''));
    if (!Number.isFinite(n)) return null;
    out.push(n);
  }
  return out;
}

const W = 640;
const H = 400;
const FONT = 'Segoe UI, Arial, sans-serif';
const PALETTE = ['#4C78A8', '#F58518', '#54A24B', '#E45756', '#72B7B2', '#B279A2', '#EECA3B', '#9D755D', '#BAB0AC', '#FF9DA6'];
const MAX_ITEMS = 40;

function round(n: number): string {
  return String(Math.round(n * 10) / 10);
}

function shorten(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** A "nice" axis step for a range: 1, 2 or 5 times a power of ten. */
export function niceStep(range: number, ticks = 5): number {
  if (!(range > 0)) return 1;
  const raw = range / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}

function fmt(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${round(n / 1e9)}B`;
  if (a >= 1e6) return `${round(n / 1e6)}M`;
  if (a >= 1e4) return `${round(n / 1e3)}k`;
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

export type ChartCheck = { ok: true } | { ok: false; reason: string };

export function checkChart(d: ChartData): ChartCheck {
  if (d.values.length === 0) return { ok: false, reason: 'there are no numbers to chart' };
  if (d.values.length > MAX_ITEMS) return { ok: false, reason: `that is more than ${MAX_ITEMS} values for one chart` };
  if (d.labels.length !== d.values.length)
    return { ok: false, reason: `there are ${d.labels.length} labels but ${d.values.length} numbers; they must pair up` };
  if (d.kind === 'pie') {
    if (d.values.some((v) => v < 0)) return { ok: false, reason: 'a pie chart cannot show negative numbers' };
    if (d.values.every((v) => v === 0)) return { ok: false, reason: 'every number is zero, so there is no pie to draw' };
  }
  return { ok: true };
}

function frame(title: string | undefined, body: string): string {
  const head = title ? `<text x="${W / 2}" y="30" text-anchor="middle" font-family="${FONT}" font-size="18" font-weight="600" fill="#222222">${esc(shorten(title, 70))}</text>` : '';
  const t = title ? `<title>${esc(shorten(title, 120))}</title>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${t}<rect x="0" y="0" width="${W}" height="${H}" fill="#FFFFFF"/>${head}${body}</svg>`;
}

/** Bar and line charts share axes: a value range that always includes zero, nice ticks, labels under the plot. */
function axes(values: number[], labels: string[]) {
  const left = 64;
  const right = W - 24;
  const top = 56;
  const bottom = H - 64;
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (lo === hi) hi = lo + 1;
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  let grid = '';
  for (let v = lo; v <= hi + step / 2; v += step) {
    const yy = round(y(v));
    grid += `<line x1="${left}" y1="${yy}" x2="${right}" y2="${yy}" stroke="${Math.abs(v) < step / 1e6 ? '#888888' : '#E5E5E5'}" stroke-width="1"/>`;
    grid += `<text x="${left - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle" font-family="${FONT}" font-size="11" fill="#555555">${esc(fmt(v))}</text>`;
  }
  const n = labels.length;
  const slot = (right - left) / n;
  const maxChars = Math.max(3, Math.floor(slot / 7));
  const xLabels = labels
    .map((l, i) => `<text x="${round(left + slot * (i + 0.5))}" y="${bottom + 18}" text-anchor="middle" font-family="${FONT}" font-size="11" fill="#333333">${esc(shorten(l, maxChars))}</text>`)
    .join('');
  return { left, right, top, bottom, y, slot, grid, xLabels };
}

export function chartSvg(d: ChartData): string {
  if (d.kind === 'pie') return pieSvg(d);
  const a = axes(d.values, d.labels);
  let marks = '';
  if (d.kind === 'bar') {
    const bw = Math.max(2, a.slot * 0.64);
    d.values.forEach((v, i) => {
      const x = a.left + a.slot * (i + 0.5) - bw / 2;
      const y0 = a.y(0);
      const y1 = a.y(v);
      const top = Math.min(y0, y1);
      const h = Math.max(0.5, Math.abs(y1 - y0));
      marks += `<rect x="${round(x)}" y="${round(top)}" width="${round(bw)}" height="${round(h)}" fill="${PALETTE[0]}"/>`;
      marks += `<text x="${round(x + bw / 2)}" y="${round(v >= 0 ? top - 5 : top + h + 13)}" text-anchor="middle" font-family="${FONT}" font-size="11" fill="#333333">${esc(fmt(v))}</text>`;
    });
  } else {
    const pts = d.values.map((v, i) => `${round(a.left + a.slot * (i + 0.5))},${round(a.y(v))}`);
    marks += `<polyline points="${pts.join(' ')}" fill="none" stroke="${PALETTE[0]}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    d.values.forEach((v, i) => {
      const cx = round(a.left + a.slot * (i + 0.5));
      const cy = a.y(v);
      marks += `<circle cx="${cx}" cy="${round(cy)}" r="3.5" fill="${PALETTE[0]}"/>`;
      marks += `<text x="${cx}" y="${round(cy - 9)}" text-anchor="middle" font-family="${FONT}" font-size="11" fill="#333333">${esc(fmt(v))}</text>`;
    });
  }
  return frame(d.title, `${a.grid}${marks}${a.xLabels}`);
}

function pieSvg(d: ChartData): string {
  const total = d.values.reduce((s, v) => s + v, 0);
  const cx = 200;
  const cy = 220;
  const r = 140;
  let angle = -Math.PI / 2;
  let slices = '';
  let legend = '';
  d.values.forEach((v, i) => {
    const color = PALETTE[i % PALETTE.length]!;
    const share = v / total;
    const pct = `${Math.round(share * 1000) / 10}%`;
    if (share >= 0.9999) {
      slices += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`;
    } else if (share > 0) {
      const end = angle + share * Math.PI * 2;
      const large = share > 0.5 ? 1 : 0;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(end);
      const y2 = cy + r * Math.sin(end);
      slices += `<path d="M ${cx} ${cy} L ${round(x1)} ${round(y1)} A ${r} ${r} 0 ${large} 1 ${round(x2)} ${round(y2)} Z" fill="${color}" stroke="#FFFFFF" stroke-width="1.5"/>`;
      angle = end;
    }
    const ly = 80 + i * 22;
    if (ly < H - 16) {
      legend += `<rect x="380" y="${ly - 10}" width="14" height="14" fill="${color}"/>`;
      legend += `<text x="402" y="${ly + 1}" font-family="${FONT}" font-size="12" fill="#333333">${esc(shorten(d.labels[i] ?? '', 24))} — ${esc(fmt(v))} (${pct})</text>`;
    }
  });
  return frame(d.title, `${slices}${legend}`);
}

/** A left-to-right (or, past four steps, top-to-bottom) flow of boxes joined by arrows. */
export function flowSvg(steps: string[], title?: string): string {
  const n = steps.length;
  const vertical = n > 4;
  const bw = vertical ? 300 : Math.min(150, (W - 40 - (n - 1) * 30) / n);
  const bh = vertical ? 36 : 64;
  const gap = vertical ? Math.min(28, (H - 70 - n * bh) / Math.max(1, n - 1)) : 30;
  const height = vertical ? Math.max(H, 70 + n * bh + (n - 1) * 22 + 20) : H;
  let body = '';
  steps.forEach((s, i) => {
    const x = vertical ? (W - bw) / 2 : 20 + i * (bw + gap);
    const y = vertical ? 56 + i * (bh + Math.max(gap, 22)) : height / 2 - bh / 2;
    body += `<rect x="${round(x)}" y="${round(y)}" width="${round(bw)}" height="${bh}" rx="8" ry="8" fill="#EEF3FA" stroke="${PALETTE[0]}" stroke-width="1.5"/>`;
    body += `<text x="${round(x + bw / 2)}" y="${round(y + bh / 2)}" text-anchor="middle" dominant-baseline="middle" font-family="${FONT}" font-size="12" fill="#222222">${esc(shorten(s, vertical ? 40 : Math.max(6, Math.floor(bw / 7))))}</text>`;
    if (i < n - 1) {
      if (vertical) {
        const ax = W / 2;
        const ay1 = y + bh;
        const ay2 = y + bh + Math.max(gap, 22);
        body += `<line x1="${ax}" y1="${round(ay1)}" x2="${ax}" y2="${round(ay2 - 6)}" stroke="#666666" stroke-width="1.5"/>`;
        body += `<polygon points="${ax - 5},${round(ay2 - 7)} ${ax + 5},${round(ay2 - 7)} ${ax},${round(ay2)}" fill="#666666"/>`;
      } else {
        const ax1 = x + bw;
        const ax2 = x + bw + gap;
        const ay = y + bh / 2;
        body += `<line x1="${round(ax1)}" y1="${round(ay)}" x2="${round(ax2 - 7)}" y2="${round(ay)}" stroke="#666666" stroke-width="1.5"/>`;
        body += `<polygon points="${round(ax2 - 8)},${round(ay - 5)} ${round(ax2 - 8)},${round(ay + 5)} ${round(ax2)},${round(ay)}" fill="#666666"/>`;
      }
    }
  });
  const svg = frame(title, body);
  return vertical ? svg.replace(`viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"`, `viewBox="0 0 ${W} ${round(height)}" width="${W}" height="${round(height)}"`).replace(`height="${H}" fill="#FFFFFF"`, `height="${round(height)}" fill="#FFFFFF"`) : svg;
}
