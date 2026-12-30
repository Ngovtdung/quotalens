import type { UsageCell } from '../system/types.js';
import { AGENTS, agentShort, agentTone } from './agents.js';

export type Metric = 'cost' | 'tokens';
type Point = [x: number, y: number];
type Say = (vi: string, en: string) => string;

export interface PlotOptions {
  title: string;
  keys: string[];
  cells: UsageCell[];
  metric: Metric;
  byAgent: boolean;
  format(value: number | null): string;
  say: Say;
}

const WIDE = 1000;
const TALL = 100;
const HEAD = 5;

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function smoothPath(points: Point[]): string {
  if (points.length === 0) return '';
  const rise = points.slice(1).map(([, y], i) => y - points[i][1]);
  const slope = points.map((_, i) => {
    const before = rise[i - 1] ?? rise[i] ?? 0;
    const after = rise[i] ?? before;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  const n = (v: number) => v.toFixed(2);
  const [[x0, y0]] = points;
  return points.slice(1).reduce((path, [x, y], i) => {
    const [px, py] = points[i];
    const third = (x - px) / 3;
    return `${path} C${n(px + third)} ${n(py + slope[i] / 3)} ${n(x - third)} ${n(y - slope[i + 1] / 3)} ${n(x)} ${n(y)}`;
  }, `M${n(x0)} ${n(y0)}`);
}

const valueOf = (c: UsageCell, metric: Metric) => (metric === 'cost' ? c.costUsd : c.tokens);

function added(cells: UsageCell[], metric: Metric): number | null {
  const known = cells.map((c) => valueOf(c, metric)).filter((v): v is number => v !== null);
  return cells.length > 0 && known.length === 0 ? null : known.reduce((n, v) => n + v, 0);
}

export const keyLabel = (key: string): string => (key.length > 10 ? `${key.slice(11, 13)}h` : `${key.slice(8, 10)}/${key.slice(5, 7)}`);

function ticks(count: number): number[] {
  const step = Math.max(1, Math.ceil((count - 1) / 4));
  return Array.from({ length: count }, (_, i) => i).filter((i) => (count - 1 - i) % step === 0);
}

export function renderPlot(o: PlotOptions): string {
  const { keys, metric, say } = o;
  const byKey = new Map<string, UsageCell[]>(keys.map((k) => [k, []]));
  for (const c of o.cells) byKey.get(c.key)?.push(c);
  const sums = keys.map((k) => added(byKey.get(k)!, metric));
  const present = o.byAgent ? AGENTS.map(([id]) => id).filter((id) => o.cells.some((c) => c.agent === id)) : [];
  const of = (key: string, agent: string) => added(byKey.get(key)!.filter((c) => c.agent === agent), metric);
  const lines = o.byAgent ? present.map((id) => ({ tone: agentTone(id), values: keys.map((k) => of(k, id)) })) : [{ tone: 'var(--accent-primary)', values: sums }];
  const top = Math.max(...lines.flatMap((l) => l.values.map((v) => v ?? 0)), 1e-9);
  const x = (i: number) => (keys.length > 1 ? (i / (keys.length - 1)) * WIDE : WIDE / 2);
  const y = (v: number | null) => TALL - ((v ?? 0) / top) * (TALL - HEAD);
  const peak = sums.reduce<number>((best, v, i) => ((v ?? 0) > (sums[best] ?? 0) ? i : best), 0);
  const marks = ticks(keys.length);
  const wide = 100 / Math.max(1, keys.length - 1);
  const drawn = lines
    .map(({ tone, values }) => {
      const line = smoothPath(values.map((v, i): Point => [x(i), y(v)]));
      const area = o.byAgent ? '' : `<path class="plot-fill" d="${line} L${x(keys.length - 1)} ${TALL} L${x(0)} ${TALL} Z" />`;
      return `${area}<path class="plot-line" style="stroke:${tone}" d="${line}" />`;
    })
    .join('');
  const hits = keys
    .map((k, i) => {
      const turns = byKey.get(k)!.reduce((n, c) => n + c.turns, 0);
      const split = present.map((id) => [id, of(k, id)] as const).filter(([, v]) => v === null || v > 0);
      const text = [
        `${keyLabel(k)}: ${o.format(sums[i])}`,
        ...(o.byAgent ? split.map(([id, v]) => `${agentShort(id)} ${o.format(v)}`) : [`${turns.toLocaleString(say('vi-VN', 'en-US'))} ${say('lượt', 'turns')}`]),
      ].join('\n');
      const at = (x(i) / WIDE) * 100;
      const from = Math.max(0, at - wide / 2);
      return `<span class="plot-hit" style="left:${from.toFixed(2)}%;width:${(Math.min(100, at + wide / 2) - from).toFixed(2)}%" data-x="${at.toFixed(2)}" data-y="${y(o.byAgent ? Math.max(...lines.map((l) => l.values[i] ?? 0)) : sums[i]).toFixed(2)}" data-tip="${esc(text)}"></span>`;
    })
    .join('');
  const total = (id: string) => o.format(added(o.cells.filter((c) => c.agent === id), metric));
  return `
    <div class="plot" data-plot data-key="plot-${metric}-${o.byAgent ? 'agents' : 'total'}" tabindex="0" role="group" aria-label="${esc(`${o.title}. ${say('Phím trái phải để xem từng điểm', 'Use the left and right keys to read each point')}`)}">
      <div class="plot-head"><span class="pill is-accent">${esc(`${say('Cao nhất', 'Peak')} ${keyLabel(keys[peak])}, ${o.format(sums[peak])}`)}</span></div>
      <div class="plot-area">
        <svg viewBox="0 0 ${WIDE} ${TALL}" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="ql-plot-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent-primary)" stop-opacity="0.34" /><stop offset="1" stop-color="var(--accent-primary)" stop-opacity="0" /></linearGradient></defs>
          ${[HEAD, 36, 68, TALL].map((at) => `<line class="plot-grid" x1="0" x2="${WIDE}" y1="${at}" y2="${at}" />`).join('')}
          ${marks.map((i) => `<line class="plot-grid" x1="${x(i)}" x2="${x(i)}" y1="0" y2="${TALL}" />`).join('')}
          ${drawn}
        </svg>
        ${o.byAgent ? '' : `<i class="plot-peak" style="left:${x(peak) / 10}%;top:${y(sums[peak]).toFixed(2)}%"></i>`}
        ${hits}
        <i class="plot-cursor" data-plot-cursor></i><i class="plot-dot" data-plot-dot></i>
        <div class="plot-tip" data-plot-tip role="status"></div>
      </div>
      <div class="plot-x">${marks.map((i) => `<span style="left:${x(i) / 10}%">${keyLabel(keys[i])}</span>`).join('')}</div>
      ${o.byAgent ? `<ul class="legend">${present.map((id) => `<li><i style="background:${agentTone(id)}"></i>${esc(agentShort(id))} <strong>${esc(total(id))}</strong></li>`).join('')}</ul>` : ''}
    </div>`;
}

export function renderHeatmapHtml(
  heat: { days: string[]; cells: UsageCell[] },
  metric: Metric,
  describe: (cells: UsageCell[]) => string,
  say: Say
): string {
  const byDay = new Map<string, UsageCell[]>();
  for (const c of heat.cells) byDay.set(c.key, [...(byDay.get(c.key) || []), c]);
  const size = (cells: UsageCell[]) => added(cells, metric) ?? 0;
  const max = Math.max(...[...byDay.values()].map(size), 1e-9);
  const names = say('CN,T2,T3,T4,T5,T6,T7', 'Sun,Mon,Tue,Wed,Thu,Fri,Sat').split(',');
  const lead = new Date(`${heat.days[0]}T12:00:00`).getDay();
  const cell = (day: string) => {
    const hit = byDay.get(day);
    const ratio = hit ? size(hit) / max : 0;
    const level = !hit ? 0 : ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
    const tip = `${keyLabel(day)}: ${hit ? describe(hit) : say('không có lượt nào', 'no turns')}`;
    return `<div class="hm-day lv-${level}" tabindex="0" title="${esc(tip)}" aria-label="${esc(tip)}">${day.slice(8) === '01' ? keyLabel(day) : day.slice(8)}</div>`;
  };
  return `
    <div class="hm-calendar">
      ${names.map((n) => `<div class="hm-name">${n}</div>`).join('')}
      ${'<div></div>'.repeat(lead)}
      ${heat.days.map(cell).join('')}
    </div>
    <div class="hm-footer">
      <span>${byDay.size}/${heat.days.length} ${say('ngày có dùng', 'active days')}</span>
      <span class="hm-scale">${say('Ít', 'Less')}${[0, 1, 2, 3, 4].map((n) => `<i class="hm-day lv-${n}"></i>`).join('')}${say('Nhiều', 'More')}</span>
    </div>`;
}

// Convert points into a smooth cubic-bezier SVG path (Catmull-Rom style, clamped vertically)
function buildSmoothPath(
  pts: Array<{ x: number; y: number }>,
  minY: number,
  maxY: number
): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  const clamp = (v: number) => Math.max(minY, Math.min(maxY, v));
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clamp(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clamp(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Compact sparkline matching widget-bento-metrics.png (smooth curve + subtle vertical fill + end dot).
 */
export function renderSparklineSvg(values: number[], colorVar = 'var(--accent-primary)'): string {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return '';
  const id = `ql-sp-${colorVar.replace(/\W/g, '')}`;
  const w = 120;
  const h = 28;
  const padX = 2;
  const padTop = 4;
  const padBottom = 3;
  const maxV = Math.max(...clean, 1e-6);
  const minV = Math.min(...clean, 0);
  const span = Math.max(maxV - minV, maxV * 0.25, 1e-6);

  const pts = clean.map((v, i) => ({
    x: padX + (i / (clean.length - 1)) * (w - padX * 2),
    y: padTop + (1 - (v - minV) / span) * (h - padTop - padBottom),
  }));

  const linePath = buildSmoothPath(pts, padTop, h - padBottom);
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${h} L ${pts[0].x.toFixed(1)} ${h} Z`;
  const last = pts[pts.length - 1];

  return `
    <svg class="sparkline-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${colorVar}" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="${colorVar}" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      <path d="${areaPath}" fill="url(#${id})"/>
      <path d="${linePath}" fill="none" stroke="${colorVar}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="2.4" fill="${colorVar}"/>
    </svg>
  `;
}
