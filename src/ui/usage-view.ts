import type { AnomalyCode, RangeId, UsageStepRecord } from '../shared/types.js';
import type { TurnRow, UsageBoard, UsageCell, UsageTotals } from '../system/types.js';
import { renderHeatmapHtml, renderSparklineSvg } from './charts.js';
import { icon } from './icons.js';
import {
  badge,
  clock,
  costText,
  groupRows,
  limitRow,
  segmented,
  shortDay,
  stackChart,
  type SystemViewFormat,
  type SystemViewState,
} from './system-view.js';

export interface UsageFormat extends SystemViewFormat {
  en: boolean;
}

export interface SpeedInfo {
  meanTps: number | null;
  points: number[];
  range: string;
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

function perKey(keys: string[], cells: UsageCell[]): number[] {
  const sums = new Map(keys.map((k) => [k, 0]));
  for (const c of cells) sums.set(c.key, (sums.get(c.key) ?? 0) + (c.costUsd ?? 0));
  return keys.map((k) => sums.get(k) ?? 0);
}

export function usageScanNote(b: UsageBoard, f: UsageFormat): string {
  const say = speaker(f);
  if (b.scanning.active) {
    const pct = b.scanning.totalBytes > 0 ? ` ${Math.floor((b.scanning.doneBytes / b.scanning.totalBytes) * 100)}%` : '';
    return b.lastScan
      ? say(`Đang cập nhật${pct}`, `Updating${pct}`)
      : say(`Đang quét nhật ký lần đầu${pct}, số bên dưới chưa đủ`, `First log scan${pct}, figures below are incomplete`);
  }
  if (b.lastScan) return say(`Cập nhật ${clock(b.lastScan.at)}`, `Updated ${clock(b.lastScan.at)}`);
  return say('Chưa quét nhật ký lần nào, chưa có số toàn máy', 'Logs not scanned yet, no machine-wide figures');
}

export function renderUsageCards(b: UsageBoard, speed: SpeedInfo, f: UsageFormat): string {
  const say = speaker(f);
  const none = say('chưa có số', 'no data');
  const { today, week, weekKeys, weekSeries, latest } = b.overview;
  const tile = (label: string, value: string, tone: string, sub: string, line = '') => `
    <div class="bento-tile">
      <div class="bento-label">${label}</div>
      <div class="bento-value-row"><span class="bento-value${value === none ? ' is-missing' : tone}">${value}</span></div>
      ${line}
      <div class="bento-sub is-wrap">${sub}</div>
    </div>`;
  const ready = Boolean(b.lastScan) || week.turns > 0;
  return `
    <div class="bento-grid">
      ${tile(
        `${say('Tốc độ TB', 'Avg speed')} · ${speed.range}`,
        speed.meanTps === null ? none : `${speed.meanTps} <span class="bento-unit">tok/s</span>`,
        ' is-ok',
        speed.meanTps === null
          ? say('Nhật ký không ghi thời lượng lượt', 'Logs do not record turn duration')
          : say('Ước tính, chỉ Antigravity và API qua proxy', 'Estimated, only Antigravity and proxied API'),
        speed.points.length >= 2 ? renderSparklineSvg(speed.points, 'var(--metric-ok)') : ''
      )}
      ${tile(
        say('Hôm nay', 'Today'),
        !ready ? none : today.turns > 0 ? cost({ ...today, unpricedTurns: 0 }, f) : f.money(0),
        '',
        `${f.tokens(today.tokens)} token · ${amount(today.turns, f)} ${say('lượt, quy đổi', 'turns, equivalent')}${today.unpricedTurns > 0 && today.costUsd !== null ? say(`, thiếu ${amount(today.unpricedTurns, f)} lượt chưa có giá`, `, ${amount(today.unpricedTurns, f)} unpriced`) : ''}`,
        week.costUsd !== null ? `<div title="${say('Chi phí quy đổi từng ngày, 7 ngày', 'Daily equivalent cost, 7 days')}">${renderSparklineSvg(perKey(weekKeys, weekSeries))}</div>` : ''
      )}
      ${tile(
        `Cache hit · ${say('7 ngày', '7 days')}`,
        hitRate(week, f),
        ' is-ok',
        week.savedUsd === null ? say('Mọi agent', 'All agents') : `${say('Mọi agent, đỡ', 'All agents, saved')} ${f.money(week.savedUsd)} ${say('quy đổi', 'equivalent')}`
      )}
      ${
        latest
          ? tile(
              say('Phiên mới nhất', 'Latest session'),
              cost({ ...latest.usage, unpricedTurns: 0 }, f),
              '',
              f.esc(`${latest.label} · ${latest.turn.model} · ${f.tokens(latest.usage.tokens)} token`)
            )
          : tile(say('Phiên mới nhất', 'Latest session'), none, '', say('Chưa thấy lượt nào', 'No turns found'))
      }
    </div>`;
}

export function renderLatestContext(b: UsageBoard, f: UsageFormat): string {
  const say = speaker(f);
  const { latest } = b.overview;
  if (!latest) return '';
  const { turn } = latest;
  const used = turn.input + turn.cacheRead + turn.cacheWrite;
  const limit = turn.contextLimit;
  const denom = Math.max(limit ?? 0, used + turn.output, 1);
  const segs: Array<[string, number, string]> = [
    [say('Input mới', 'New input'), turn.input, 'var(--ctx-input)'],
    [say('Đọc cache', 'Cache read'), turn.cacheRead, 'var(--ctx-cached)'],
    [say('Ghi cache', 'Cache write'), turn.cacheWrite, 'var(--ctx-thinking)'],
    [say('Đầu ra, gồm suy luận', 'Output, incl. thinking'), turn.output, 'var(--ctx-output)'],
  ];
  return `
    <section class="panel">
      <div class="panel-header">
        <div class="panel-title">${icon('layers', 13)}<span>${say('Ngữ cảnh phiên', 'Session context')}</span><span class="badge is-accent">${f.esc(latest.label)}</span></div>
        <span class="panel-meta">${f.tokens(used)} / ${limit ? `${f.tokens(limit)} (${((used / limit) * 100).toFixed(1)}%)` : say('chưa rõ trần', 'limit unknown')}</span>
      </div>
      <div class="ctx-seg-track">
        ${segs.filter(([, n]) => n > 0).map(([label, n, color]) => `<div class="ctx-seg" style="width:${Math.max(1.2, (n / denom) * 100).toFixed(2)}%; background:${color}" title="${label}: ${f.tokens(n)}"></div>`).join('')}
      </div>
      <div class="ctx-legend-grid">
        ${segs.map(([label, n, color]) => `<div class="ctx-legend-item"><span class="ctx-legend-left"><span class="swatch" style="background:${color}"></span><span>${label}</span></span><strong>${f.tokens(n)}</strong></div>`).join('')}
      </div>
      <div class="sys-note">${f.esc(turn.model)} · ${say('phiên', 'session')} ${f.esc(latest.session.slice(0, 8))} · ${say('lượt cuối', 'last turn')} ${clock(turn.ts)}</div>
    </section>`;
}

export const measuresLimit = (b: UsageBoard, agent: string) =>
  b.overview.limits.some((g) => g.agent === agent && g.limits.some((l) => l.usedPct !== null));

export function renderLimitGroups(
  b: UsageBoard,
  antigravityRows: string,
  v: Pick<SystemViewState, 'warnPct' | 'criticalPct'>,
  f: UsageFormat
): string {
  const say = speaker(f);
  const present = new Set(b.agents.map((a) => a.id));
  const guess = measuresLimit(b, 'antigravity') ? '' : antigravityRows;
  const guessAt = b.overview.limits.find((g) => g.agent === 'antigravity');
  const shown = b.overview.limits.filter(
    (g) => present.has(g.agent) || g.limits.length > 0 || g.account !== '' || (g === guessAt && guess)
  );
  const absent = b.overview.limits.filter((g) => !shown.includes(g));
  return `
    ${shown
      .map((g) => {
        const body =
          g === guessAt && guess
            ? guess
            : g.limits.length > 0
              ? g.limits.map((l) => limitRow(l, v, f, b.generatedAt)).join('')
              : `<div class="sys-reason">${badge('unavailable')}<span class="sys-note">${f.esc(g.reason)}</span></div>`;
        return `
          <div class="sys-account">
            <div class="quota-head"><span class="quota-name">${f.esc(g.label)}</span><span class="quota-right">${f.esc(g.account)}</span></div>
            ${body}
          </div>`;
      })
      .join('')}
    ${absent.length > 0 ? `<div class="sys-note">${say('Không thấy lượt nào trong 32 ngày', 'No turns in the last 32 days')}: ${absent.map((g) => f.esc(g.label)).join(', ')}.</div>` : ''}`;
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
        <div class="sys-note" role="status">${usageScanNote(b, f)}</div>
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
