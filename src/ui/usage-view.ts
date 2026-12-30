import type { AnomalyCode, RangeId, UsageStepRecord } from '../shared/types.js';
import type { TurnRow, UsageBoard, UsageTotals } from '../system/types.js';
import { renderHeatmapHtml } from './charts.js';
import { icon } from './icons.js';
import {
  clock,
  costText,
  groupRows,
  shortDay,
  stackChart,
  type SystemViewFormat,
} from './system-view.js';

export interface UsageFormat extends SystemViewFormat {
  en: boolean;
}

export interface StatsState {
  metric: 'cost' | 'tokens';
  view: 'curve' | 'heatmap';
  rank: 'models' | 'sessions' | 'orca';
  sort: 'tokens' | 'cost' | 'steps' | 'tps';
  extraRank: string;
  extraRankLabel: string;
}

export interface TurnsState {
  search: string;
  flag: 'ALL' | AnomalyCode;
  expanded: string | null;
  timing: Map<string, UsageStepRecord>;
}

const ROWS_SHOWN = 40;
const RANGE_LABELS: Array<[RangeId, string, string]> = [
  ['today', 'Hôm nay', 'Today'],
  ['7d', '7 ngày', '7 days'],
  ['14d', '14 ngày', '14 days'],
  ['30d', '30 ngày', '30 days'],
  ['all', '32 ngày', '32 days'],
];

const speaker = (f: UsageFormat) => (vi: string, en: string) => (f.en ? en : vi);
const amount = (n: number, f: UsageFormat) => n.toLocaleString(f.en ? 'en-US' : 'vi-VN');

export function rangeLabel(range: RangeId, en: boolean): string {
  const found = RANGE_LABELS.find(([id]) => id === range);
  return found ? found[en ? 2 : 1] : range;
}

function cost(u: UsageTotals, f: UsageFormat): string {
  if (!f.en) return costText(u, f);
  if (u.turns === 0) return '—';
  if (u.costUsd === null) return 'no price yet';
  return f.money(u.costUsd) + (u.unpricedTurns > 0 ? `, ${amount(u.unpricedTurns, f)} turns unpriced` : '');
}

function hitRate(u: UsageTotals, f: UsageFormat): string {
  const prompt = u.input + u.cacheRead + u.cacheWrite;
  return prompt > 0 ? `${((u.cacheRead / prompt) * 100).toFixed(1)}%` : speaker(f)('chưa có số', 'no data');
}

export function agentFilter(b: UsageBoard, f: UsageFormat): string {
  const say = speaker(f);
  return `
    <label class="sys-filter"><span class="sys-note">Agent</span>
      <select id="ql-agent-filter" class="ql-select">
        <option value="">${say('Tất cả agent', 'All agents')}</option>
        ${b.agents.map((a) => `<option value="${f.esc(a.id)}"${a.id === b.agent ? ' selected' : ''}>${f.esc(a.label)}</option>`).join('')}
      </select>
    </label>`;
}

export function rangeFilter(active: RangeId, f: UsageFormat): string {
  return `
    <div class="seg-track" role="group" aria-label="${speaker(f)('Khoảng thời gian', 'Time range')}">
      ${RANGE_LABELS.map(([id]) => `<button class="seg-btn${id === active ? ' is-active' : ''}" data-action="set-range" data-range="${id}" aria-pressed="${id === active}">${rangeLabel(id, f.en)}</button>`).join('')}
    </div>`;
}

export function renderUsageStats(b: UsageBoard, v: StatsState, f: UsageFormat): string {
  const say = speaker(f);
  const u = b.totals;
  const share = (n: number) => (u.tokens > 0 ? (n / u.tokens) * 100 : 0);
  const kpi = (label: string, value: string, sub: string, dot = '') => `
    <div class="ak-item">
      <span class="ak-label">${dot ? `<i class="dot-sm" style="background:${dot}"></i>` : ''}${label}</span>
      <div class="ak-val-row"><span class="ak-val">${value}</span><span class="ak-sub">${sub}</span></div>
    </div>`;
  const money = (n: number | null) => (n === null ? say('chưa có giá', 'no price yet') : f.money(n));
  const hourly = b.range === 'today';
  const chart =
    v.view === 'heatmap'
      ? `<div class="panel-header"><span class="panel-title">${say('Mức dùng từng ngày, 32 ngày', 'Daily activity, 32 days')}</span></div>${renderHeatmapHtml(
          b.heat,
          v.metric,
          (c) => `${f.tokens(c.tokens)} token · ${money(c.costUsd)} · ${amount(c.turns, f)} ${say('lượt', 'turns')}${c.unpricedTurns > 0 && c.costUsd !== null ? ` (${say('thiếu', 'missing')} ${amount(c.unpricedTurns, f)} ${say('lượt chưa có giá', 'unpriced turns')})` : ''}`,
          say
        )}`
      : stackChart({
          title: `${v.metric === 'cost' ? say('Chi phí quy đổi', 'Equivalent cost') : 'Token'} ${hourly ? say('theo giờ', 'by hour') : say('theo ngày', 'by day')}`,
          keys: b.keys,
          label: hourly ? (k) => k.slice(11, 13) + 'h' : shortDay,
          cells: b.series.map((c) => ({ key: c.key, agent: c.agent, value: v.metric === 'cost' ? c.costUsd : c.tokens })),
          format: v.metric === 'cost' ? money : (n) => f.tokens(n ?? 0),
          keyHead: hourly ? say('Giờ', 'Hour') : say('Ngày', 'Day'),
          en: f.en,
        });
  const by = v.sort === 'cost' ? 'costUsd' : v.sort === 'steps' ? 'turns' : 'tokens';
  const rank = v.rank === 'sessions' ? 'sessions' : 'models';
  const rows = [...b[rank]].sort((x, y) => (y[by] ?? 0) - (x[by] ?? 0)).slice(0, ROWS_SHOWN);
  const button = (action: string, attr: string, id: string, label: string, on: boolean) =>
    `<button class="seg-btn${on ? ' is-active' : ''}" data-action="${action}" data-${attr}="${id}" aria-pressed="${on}">${label}</button>`;
  const missing =
    u.unpricedTurns > 0 ? say(`, thiếu ${amount(u.unpricedTurns, f)} lượt chưa có giá model`, `, missing ${amount(u.unpricedTurns, f)} turns whose model has no price`) : '';
  return `
    <div class="view-stack">
      <section class="panel">
        <div class="analytics-toolbar">
          ${rangeFilter(b.range, f)}
          ${agentFilter(b, f)}
          <span class="sys-export">
            <button class="mini-pill-btn" data-action="export" data-format="markdown" title="Markdown">${icon('download', 10)} MD</button>
            <button class="mini-pill-btn" data-action="export" data-format="csv" title="CSV">CSV</button>
            <button class="mini-pill-btn" data-action="export" data-format="json" title="JSON">JSON</button>
          </span>
        </div>
        <div class="analytics-kpi-grid">
          ${kpi(say('Tổng token', 'Total tokens'), f.tokens(u.tokens), `${amount(u.turns, f)} ${say('lượt', 'turns')}`)}
          ${kpi(say('Chi phí quy đổi', 'Equivalent cost'), cost({ ...u, unpricedTurns: 0 }, f), say('ước tính', 'estimated'))}
          ${kpi(say('Tỷ lệ cache', 'Cache rate'), hitRate(u, f), u.savedUsd === null ? '' : `${say('đỡ', 'saved')} ${f.money(u.savedUsd)}`)}
          ${kpi(say('Input mới', 'New input'), f.tokens(u.input), `${share(u.input).toFixed(1)}%`, 'var(--ctx-input)')}
          ${kpi(say('Cache đọc', 'Cache read'), f.tokens(u.cacheRead), `${share(u.cacheRead).toFixed(1)}%`, 'var(--ctx-cached)')}
          ${kpi(say('Cache ghi', 'Cache write'), f.tokens(u.cacheWrite), `${share(u.cacheWrite).toFixed(1)}%`, 'var(--ctx-thinking)')}
          ${kpi(say('Đầu ra', 'Output'), f.tokens(u.output), `${share(u.output).toFixed(1)}%`, 'var(--ctx-output)')}
        </div>
        <div class="ratio-bar">
          <div style="width:${share(u.input).toFixed(2)}%;background:var(--ctx-input)"></div>
          <div style="width:${share(u.cacheRead).toFixed(2)}%;background:var(--ctx-cached)"></div>
          <div style="width:${share(u.cacheWrite).toFixed(2)}%;background:var(--ctx-thinking)"></div>
          <div style="width:${share(u.output).toFixed(2)}%;background:var(--ctx-output)"></div>
        </div>
        <div class="sys-note">${say(`Chi phí quy đổi tính theo giá API công bố${missing}. Gói thuê bao không bị trừ số tiền này.`, `Equivalent cost uses published API prices${missing}. Subscriptions are not charged this amount.`)}</div>
      </section>

      <section class="panel">
        <div class="analytics-toolbar">
          <div class="seg-track">
            ${button('set-trend-view', 'view', 'curve', say('Biểu đồ', 'Chart'), v.view === 'curve')}
            ${button('set-trend-view', 'view', 'heatmap', say('Bản đồ nhiệt', 'Heatmap'), v.view === 'heatmap')}
          </div>
          <div class="seg-track">
            ${button('set-chart-metric', 'metric', 'cost', say('Chi phí', 'Cost'), v.metric === 'cost')}
            ${button('set-chart-metric', 'metric', 'tokens', 'Token', v.metric === 'tokens')}
          </div>
        </div>
        ${u.turns === 0 && v.view === 'curve' ? `<div class="sys-note">${say('Không có lượt nào trong khoảng này.', 'No turns in this range.')}</div>` : chart}
      </section>

      <section class="panel">
        <div class="analytics-toolbar">
          <div class="seg-track">
            ${button('set-rank-tab', 'rank-tab', 'models', 'Model', v.rank === 'models')}
            ${button('set-rank-tab', 'rank-tab', 'sessions', say('Phiên', 'Sessions'), v.rank === 'sessions')}
            ${v.extraRankLabel ? button('set-rank-tab', 'rank-tab', 'orca', f.esc(v.extraRankLabel), v.rank === 'orca') : ''}
          </div>
          ${
            v.rank === 'orca'
              ? ''
              : `<div class="seg-track">
                  ${button('set-rank-sort', 'sort', 'tokens', 'Token', by === 'tokens')}
                  ${button('set-rank-sort', 'sort', 'cost', say('Chi phí', 'Cost'), by === 'costUsd')}
                  ${button('set-rank-sort', 'sort', 'steps', say('Lượt', 'Turns'), by === 'turns')}
                </div>`
          }
        </div>
        ${
          v.rank === 'orca'
            ? v.extraRank
            : groupRows(rows, f, by) || `<div class="sys-note">${say('Không có lượt nào trong khoảng này.', 'No turns in this range.')}</div>`
        }
        ${v.rank !== 'orca' && b.hidden[rank] > 0 ? `<div class="sys-note">${say(`Còn ${amount(b.hidden[rank], f)} dòng nhỏ hơn không hiện.`, `${amount(b.hidden[rank], f)} smaller rows not shown.`)}</div>` : ''}
      </section>
    </div>`;
}

function turnRow(t: TurnRow, label: string, v: TurnsState, f: UsageFormat): string {
  const say = speaker(f);
  const none = say('chưa có số', 'no data');
  const prompt = t.input + t.cacheRead + t.cacheWrite;
  const timed = v.timing.get(t.agent === 'antigravity' || t.agent === 'agy' ? t.id.split(':').slice(1, 3).join(':') : t.id);
  const speed = timed && timed.tps !== null ? `${timed.tps}${timed.durationEstimated ? '~' : ''} tok/s` : none;
  const took = timed && timed.durationSec !== null ? `${timed.durationSec}s${timed.durationEstimated ? say(' (ước tính)', ' (estimated)') : ''}` : none;
  const line = (k: string, value: string) => `<div><span class="k">${k}</span>${value}</div>`;
  const full = (n: number) => amount(n, f);
  return `
    <div class="step-row" data-action="toggle-step" data-step-id="${f.esc(t.id)}">
      <div class="step-row-top">
        <div class="step-row-left">
          <span class="step-model">${f.esc(t.model)}</span>
          <span class="badge"><i class="sys-dot" style="background:var(--agent-${f.esc(t.agent)})"></i>${f.esc(label)}</span>
          ${t.flags.map((a) => `<span class="badge ${a === 'HIGH_COST' ? 'is-danger' : 'is-warn'}">${a}</span>`).join('')}
        </div>
        <div class="step-row-right"><strong>${t.costUsd === null ? say('chưa có giá', 'no price yet') : f.money(t.costUsd)}</strong><span class="sys-note">${clock(t.ts)}</span></div>
      </div>
      <div class="step-row-sub">
        <span>Ctx ${f.tokens(prompt)} · Out ${f.tokens(t.output)} · Cache ${prompt > 0 ? `${((t.cacheRead / prompt) * 100).toFixed(0)}%` : '—'}</span>
        <span>${say('Tốc độ', 'Speed')}: ${speed}</span>
      </div>
      ${
        v.expanded === t.id
          ? `<div class="step-detail-box">
              ${line(say('Phiên', 'Session'), f.esc(t.session.slice(0, 8)))}
              ${line(say('Thư mục', 'Folder'), f.esc(t.dir) || say('nhật ký không ghi', 'not in the log'))}
              ${line(say('Input mới', 'New input'), full(t.input))}
              ${line(say('Cache đọc', 'Cache read'), full(t.cacheRead))}
              ${line(say('Cache ghi', 'Cache write'), full(t.cacheWrite))}
              ${line(say('Đầu ra', 'Output'), full(t.output))}
              ${line(say('Thời lượng', 'Duration'), took)}
              ${line(say('Đỡ nhờ cache', 'Saved by cache'), t.savedUsd === null ? none : f.money(t.savedUsd))}
              ${line(say('Ngữ cảnh', 'Context'), t.contextLimit ? `${((prompt / t.contextLimit) * 100).toFixed(1)}%` : say('chưa rõ trần', 'limit unknown'))}
            </div>`
          : ''
      }
    </div>`;
}

export function renderUsageTurns(b: UsageBoard, v: TurnsState, f: UsageFormat): string {
  const label = (id: string) => b.agents.find((a) => a.id === id)?.label || id;
  const q = v.search.trim().toLowerCase();
  return b.turns
    .filter((t) => v.flag === 'ALL' || t.flags.includes(v.flag))
    .filter((t) => !q || `${t.model} ${label(t.agent)} ${t.agent} ${t.session} ${t.dir}`.toLowerCase().includes(q))
    .map((t) => turnRow(t, label(t.agent), v, f))
    .join('');
}
