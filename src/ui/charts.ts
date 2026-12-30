import type { DailyBucket, LocaleId } from '../shared/types.js';
import type { UsageCell } from '../system/types.js';
import type { I18nDict } from './i18n.js';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function formatAxisLabel(dateKey: string): string {
  // Hourly key format: YYYY-MM-DD HH:00
  if (dateKey.length >= 16 && dateKey.includes(' ')) {
    return dateKey.slice(11, 16);
  }
  // Daily key format: YYYY-MM-DD
  return dateKey.slice(5);
}

let gradientSeq = 0;

/**
 * Compact sparkline matching widget-bento-metrics.png (smooth curve + subtle vertical fill + end dot).
 */
export function renderSparklineSvg(values: number[], colorVar = 'var(--accent-primary)'): string {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return '';
  const id = `ql-sp-${++gradientSeq}`;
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

/**
 * Smooth SVG area spline trend chart matching analytics.png:
 * - Centered peak pill callout
 * - Faint dashed horizontal & vertical gridlines
 * - Supports both hourly (YYYY-MM-DD HH:00) and daily (YYYY-MM-DD) continuous buckets
 * - Pointer-following hover crosshair dot + floating tooltip
 */
export function renderTrendAreaChartSvg(
  series: DailyBucket[],
  metric: 'cost' | 'tokens',
  formatValue: (val: number) => string,
  tr: I18nDict
): string {
  if (!series || series.length === 0) {
    return `<div class="empty-inline">${esc(tr.trendEmpty)}</div>`;
  }

  const gradId = `ql-area-${++gradientSeq}`;
  const accent = metric === 'cost' ? 'var(--accent-primary)' : 'var(--metric-ok)';
  const width = 620;
  const height = 166;
  const padL = 14;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const baseLineY = padT + plotH;

  const vals = series.map((d) => (metric === 'cost' ? d.costUsd : d.totalTokens));
  const maxVal = Math.max(...vals, metric === 'cost' ? 0.01 : 100);

  let peakIdx = 0;
  for (let i = 1; i < vals.length; i++) {
    if (vals[i] > vals[peakIdx]) peakIdx = i;
  }
  const peakDay = series[peakIdx];
  const peakLabelShort = formatAxisLabel(peakDay.date);
  const peakText = `${tr.trendPeakPrefix} ${peakLabelShort} · ${formatValue(vals[peakIdx])}`;

  const hGridLines = [0, 0.33, 0.66, 1]
    .map((ratio) => {
      const y = padT + plotH * (1 - ratio);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}" stroke="var(--chart-grid)" stroke-width="1" stroke-dasharray="2 4"/>`;
    })
    .join('');

  if (series.length <= 2) {
    const barW = Math.min(48, plotW * 0.24);
    const bars = series
      .map((d, idx) => {
        const v = vals[idx];
        const h = Math.max(v > 0 ? 4 : 0, (v / maxVal) * plotH);
        const cx = padL + ((idx + 1) / (series.length + 1)) * plotW;
        const x = cx - barW / 2;
        const y = baseLineY - h;
        const tip = `${d.date}: ${formatValue(v)} (${d.steps} ${tr.summaryCalls})`;
        return `
          <g>
            <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="url(#${gradId})">
              <title>${esc(tip)}</title>
            </rect>
            <text x="${cx.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="10.5" fill="var(--text-muted)">${esc(formatAxisLabel(d.date))}</text>
          </g>
        `;
      })
      .join('');
    return `
      <div class="trend-chart-wrap">
        <div class="trend-peak-row"><span class="trend-peak-pill">${esc(peakText)}</span></div>
        <svg class="ql-svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(tr.trendTitle)}">
          <defs>
            <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${accent}" stop-opacity="0.9"/>
              <stop offset="100%" stop-color="${accent}" stop-opacity="0.28"/>
            </linearGradient>
          </defs>
          ${hGridLines}
          ${bars}
        </svg>
      </div>
    `;
  }

  const pts = series.map((d, i) => ({
    x: padL + (i / (series.length - 1)) * plotW,
    y: padT + (1 - vals[i] / maxVal) * plotH,
    d,
    v: vals[i],
  }));

  const linePath = buildSmoothPath(pts, padT, baseLineY);
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseLineY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseLineY.toFixed(1)} Z`;

  const desiredLabels = Math.min(5, series.length);
  const labelIndices = new Set<number>([0, series.length - 1]);
  if (desiredLabels > 2) {
    for (let k = 1; k < desiredLabels - 1; k++) {
      labelIndices.add(Math.round((k * (series.length - 1)) / (desiredLabels - 1)));
    }
  }
  const sortedLabelIdxs = [...labelIndices].sort((a, b) => a - b);

  const vGridLines = sortedLabelIdxs
    .filter((i) => i !== 0 && i !== series.length - 1)
    .map((i) => {
      const p = pts[i];
      return `<line x1="${p.x.toFixed(1)}" y1="${padT}" x2="${p.x.toFixed(1)}" y2="${baseLineY}" stroke="var(--chart-grid)" stroke-width="1" stroke-dasharray="2 4"/>`;
    })
    .join('');

  const xLabels = sortedLabelIdxs
    .map((i) => {
      const p = pts[i];
      const anchor = i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle';
      return `<text x="${p.x.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" font-size="10.5" fill="var(--text-muted)">${esc(formatAxisLabel(p.d.date))}</text>`;
    })
    .join('');

  const peakPt = pts[peakIdx];
  const peakGuide = `<line x1="${peakPt.x.toFixed(1)}" y1="${peakPt.y.toFixed(1)}" x2="${peakPt.x.toFixed(1)}" y2="${baseLineY.toFixed(1)}" stroke="${accent}" stroke-width="1" stroke-dasharray="2 3" opacity="0.45"/>`;

  const colW = plotW / Math.max(1, pts.length - 1);
  const hitCols = pts
    .map((p) => {
      const rx = Math.max(padL, p.x - colW / 2);
      const rw = Math.min(width - padR - rx, p.x === padL || p.x === width - padR ? colW / 2 : colW);
      const tip = `${formatAxisLabel(p.d.date)} · ${formatValue(p.v)} (${p.d.steps} ${tr.summaryCalls})`;
      const xPct = ((p.x / width) * 100).toFixed(2);
      return `<rect class="trend-hit" x="${rx.toFixed(1)}" y="${padT}" width="${Math.max(4, rw).toFixed(1)}" height="${plotH}" fill="transparent" data-x="${p.x.toFixed(1)}" data-y="${p.y.toFixed(1)}" data-xpct="${xPct}" data-tip="${esc(tip)}"/>`;
    })
    .join('');

  return `
    <div class="trend-chart-wrap" data-trend-interactive="true">
      <div class="trend-peak-row"><span class="trend-peak-pill">${esc(peakText)}</span></div>
      <div class="trend-tooltip" data-trend-tip></div>
      <svg class="ql-svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(tr.trendTitle)}">
        <defs>
          <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${accent}" stop-opacity="0.28"/>
            <stop offset="85%" stop-color="${accent}" stop-opacity="0.03"/>
            <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        ${hGridLines}
        ${vGridLines}
        ${peakGuide}
        <path d="${areaPath}" fill="url(#${gradId})"/>
        <path d="${linePath}" fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="${peakPt.x.toFixed(1)}" cy="${peakPt.y.toFixed(1)}" r="3.2" fill="${accent}"/>
        <line class="trend-crosshair-line" data-trend-line x1="0" y1="${padT}" x2="0" y2="${baseLineY}" stroke="${accent}" stroke-width="1" stroke-dasharray="2 3"/>
        <circle class="trend-hover-dot" data-trend-dot cx="0" cy="0" r="4" fill="${accent}" stroke="var(--surface-card)" stroke-width="1.8"/>
        ${xLabels}
        ${hitCols}
      </svg>
    </div>
  `;
}

/**
 * Fixed-pixel HTML/CSS Grid 90-day activity heatmap (NEVER upscaled by SVG viewBox!).
 * Month labels only render when spaced >= 3 columns apart so labels never overlap.
 */
export function renderHeatmap90dHtml(
  cells: Array<{ date: string; totalTokens: number; costUsd: number; steps: number }>,
  formatMoney: (usd: number) => string,
  formatTokens: (n: number) => string,
  _locale: LocaleId,
  tr: I18nDict
): string {
  const byDate = new Map(cells.map((c) => [c.date, c]));
  const maxCost = Math.max(...cells.map((c) => c.costUsd), 0.01);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today.getTime() - 90 * 24 * 3600 * 1000);
  // Align back to Sunday (row 0)
  start.setDate(start.getDate() - start.getDay());

  const cols: Array<Array<{ key: string; level: number; empty: boolean; tip: string }>> = [];
  const monthLabels: Array<{ col: number; text: string }> = [];
  let lastMonth = -1;
  let lastLabelCol = -10;
  let curCol: Array<{ key: string; level: number; empty: boolean; tip: string }> = [];

  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 1)) {
    const row = d.getDay();
    if (row === 0 && curCol.length > 0) {
      cols.push(curCol);
      curCol = [];
    }
    const colIdx = cols.length;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const key = `${y}-${m}-${day}`;

    if (d.getMonth() !== lastMonth && row <= 3 && colIdx - lastLabelCol >= 3) {
      lastMonth = d.getMonth();
      lastLabelCol = colIdx;
      monthLabels.push({ col: colIdx, text: `${y}-${m}` });
    } else if (d.getMonth() !== lastMonth) {
      lastMonth = d.getMonth();
    }

    const hit = byDate.get(key);
    let level = 0;
    if (hit && hit.steps > 0) {
      const ratio = hit.costUsd / maxCost;
      level = ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
    }
    const tip = hit
      ? `${key}: ${formatTokens(hit.totalTokens)} tok · ${formatMoney(hit.costUsd)} (${hit.steps} ${tr.summaryCalls})`
      : `${key}: ${tr.heatmapZero}`;

    curCol.push({ key, level, empty: false, tip });
  }
  if (curCol.length > 0) {
    while (curCol.length < 7) {
      curCol.push({ key: '', level: 0, empty: true, tip: '' });
    }
    cols.push(curCol);
  }

  const wdays = tr.heatmapWeekdays;
  const daySlots = [0, 1, 2, 3, 4, 5, 6]
    .map((r) => {
      const txt = r === 1 ? wdays[0] : r === 3 ? wdays[1] : r === 5 ? wdays[2] : '';
      return `<div class="hm-day-slot">${esc(txt)}</div>`;
    })
    .join('');

  const monthHtml = monthLabels
    .map((ml) => `<span class="hm-month-label" style="left:${ml.col * 14}px">${esc(ml.text)}</span>`)
    .join('');

  const colsHtml = cols
    .map(
      (col) => `
      <div class="hm-col">
        ${col
          .map((c) =>
            c.empty
              ? `<div class="hm-cell is-empty"></div>`
              : `<div class="hm-cell${c.level > 0 ? ` lv-${c.level}` : ''}" title="${esc(c.tip)}"></div>`
          )
          .join('')}
      </div>
    `
    )
    .join('');

  return `
    <div class="hm-scroll">
      <div class="hm-grid">
        <div class="hm-months">${monthHtml}</div>
        <div class="hm-body">
          <div class="hm-days">${daySlots}</div>
          <div class="hm-cols">${colsHtml}</div>
        </div>
      </div>
    </div>
    <div class="hm-footer">
      <span>${cells.length} ${esc(tr.heatmapActiveDays)}</span>
      <div class="heatmap-legend">
        <span>${esc(tr.heatmapLess)}</span>
        <div class="hm-cell"></div>
        <div class="hm-cell lv-1"></div>
        <div class="hm-cell lv-2"></div>
        <div class="hm-cell lv-3"></div>
        <div class="hm-cell lv-4"></div>
        <span>${esc(tr.heatmapMore)}</span>
      </div>
    </div>
  `;
}

export function renderHeatmapHtml(
  heat: { days: string[]; cells: UsageCell[] },
  metric: 'cost' | 'tokens',
  describe: (c: UsageCell) => string,
  say: (vi: string, en: string) => string
): string {
  const byDay = new Map<string, UsageCell>();
  for (const c of heat.cells) {
    const day = byDay.get(c.key);
    byDay.set(c.key, {
      ...c,
      turns: c.turns + (day?.turns ?? 0),
      tokens: c.tokens + (day?.tokens ?? 0),
      unpricedTurns: c.unpricedTurns + (day?.unpricedTurns ?? 0),
      costUsd: c.costUsd === null && !day?.costUsd ? null : (c.costUsd ?? 0) + (day?.costUsd ?? 0),
    });
  }
  const size = (c: UsageCell) => (metric === 'cost' ? (c.costUsd ?? 0) : c.tokens);
  const max = Math.max(...[...byDay.values()].map(size), 1e-9);
  const names = say('CN,T2,T3,T4,T5,T6,T7', 'Sun,Mon,Tue,Wed,Thu,Fri,Sat').split(',');
  const lead = new Date(`${heat.days[0]}T12:00:00`).getDay();
  const cell = (day: string) => {
    const hit = byDay.get(day);
    const ratio = hit ? size(hit) / max : 0;
    const level = !hit ? 0 : ratio >= 0.75 ? 4 : ratio >= 0.45 ? 3 : ratio >= 0.2 ? 2 : 1;
    const tip = `${day.slice(8)}/${day.slice(5, 7)}: ${hit ? describe(hit) : say('không có lượt nào', 'no turns')}`;
    return `<div class="hm-day lv-${level}" tabindex="0" title="${esc(tip)}" aria-label="${esc(tip)}">${day.slice(8)}</div>`;
  };
  return `
    <div class="hm-calendar">
      ${names.map((n) => `<div class="hm-name">${n}</div>`).join('')}
      ${'<div></div>'.repeat(lead)}
      ${heat.days.map(cell).join('')}
    </div>
    <div class="hm-footer">
      <span>${byDay.size}/${heat.days.length} ${say('ngày có dùng; chỉ mục giữ 32 ngày', 'active days; the index keeps 32 days')}</span>
      <div class="heatmap-legend">
        <span>${say('Ít', 'Less')}</span>
        ${[0, 1, 2, 3, 4].map((n) => `<div class="hm-cell${n > 0 ? ` lv-${n}` : ''}"></div>`).join('')}
        <span>${say('Nhiều', 'More')}</span>
      </div>
    </div>`;
}

// Keep alias export for any external caller
export const renderHeatmap90dSvg = renderHeatmap90dHtml;
