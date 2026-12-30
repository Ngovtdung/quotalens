import type { OrcaAgentSessionSummary, RangeId, SourceFilter } from '../shared/types.js';
import type { GroupRow, UsageBoard, UsageCell, UsageTotals } from '../system/types.js';
import { agentPill } from './agents.js';
import { renderHeatmapHtml, renderPlot, type Metric } from './charts.js';
import { clock } from './format.js';
import { icon } from './icons.js';
import type { MonitorFormat } from './monitor-view.js';

export type StatsData = Pick<
  UsageBoard,
  'range' | 'agent' | 'agents' | 'totals' | 'keys' | 'series' | 'heat' | 'models' | 'sessions' | 'folders' | 'hidden'
>;

export interface StatsState {
  metric: Metric;
  view: 'total' | 'agents' | 'heat';
  rank: 'models' | 'sessions' | 'folders' | 'orca';
  sort: 'tokens' | 'cost' | 'turns';
  more: boolean;
  source: SourceFilter | null;
  orca: OrcaAgentSessionSummary[];
}

export const ROWS_FIRST = 6;

const RANGES: Array<[RangeId, string, string]> = [
  ['today', 'Hôm nay', 'Today'],
  ['7d', '7 ngày', '7 days'],
  ['14d', '14 ngày', '14 days'],
  ['30d', '30 ngày', '30 days'],
  ['all', '32 ngày', '32 days'],
];
const PARTS: Array<[key: 'input' | 'cacheRead' | 'cacheWrite' | 'output', vi: string, en: string, tone: string]> = [
  ['input', 'Vào', 'Input', 'var(--ctx-input)'],
  ['cacheRead', 'Đọc cache', 'Cache read', 'var(--ctx-cached)'],
  ['cacheWrite', 'Ghi cache', 'Cache write', 'var(--ctx-thinking)'],
  ['output', 'Ra', 'Output', 'var(--ctx-output)'],
];

const speaker = (f: MonitorFormat) => (vi: string, en: string) => (f.en ? en : vi);

export function pills(name: string, action: string, attr: string, active: string, items: Array<[id: string, label: string]>, f: MonitorFormat): string {
  return `<div class="pills" role="group" aria-label="${f.esc(name)}">${items
    .map(([id, label]) => `<button type="button" class="chip${id === active ? ' is-active' : ''}" data-action="${action}" data-${attr}="${f.esc(id)}" aria-pressed="${id === active}">${f.esc(label)}</button>`)
    .join('')}</div>`;
}

export const rangePills = (active: RangeId, whole: boolean, f: MonitorFormat): string => {
  const say = speaker(f);
  return pills(say('Khoảng thời gian', 'Time range'), 'set-range', 'range', active, RANGES.map(([id, vi, en]) => [id, id === 'all' && !whole ? say('Tất cả', 'All') : say(vi, en)]), f);
};

export function agentSelect(b: Pick<UsageBoard, 'agents' | 'agent'>, f: MonitorFormat): string {
  if (b.agents.length < 2 && !b.agent) return '';
  const say = speaker(f);
  return `<select id="ql-agent-filter" class="chip-select${b.agent ? ' is-active' : ''}" aria-label="Agent">
    <option value="">${say('Mọi agent', 'All agents')}</option>
    ${b.agents.map((a) => `<option value="${f.esc(a.id)}"${a.id === b.agent ? ' selected' : ''}>${f.esc(a.label)}</option>`).join('')}
  </select>`;
}

export function exportMenu(f: MonitorFormat): string {
  const say = speaker(f);
  const label = say('Xuất số liệu', 'Export figures');
  return `<details class="menu" data-key="menu"><summary class="icon-btn" aria-label="${label}" title="${label}">${icon('more', 16)}</summary><div class="menu-list">${[
    ['markdown', 'Markdown'],
    ['csv', 'CSV'],
    ['json', 'JSON'],
  ]
    .map(([id, name]) => `<button type="button" data-action="export" data-format="${id}">${icon('download', 13)}${say('Xuất', 'Export')} ${name}</button>`)
    .join('')}</div></details>`;
}

const prompt = (u: UsageTotals) => u.input + u.cacheRead + u.cacheWrite;

function mix(u: UsageTotals, f: MonitorFormat, width = 100): string {
  const whole = Math.max(1, u.input + u.cacheRead + u.cacheWrite + u.output);
  return `<div class="mix" style="width:${width.toFixed(1)}%">${PARTS.filter(([key]) => u[key] > 0)
    .map(([key, vi, en, tone]) => `<i style="width:${((u[key] / whole) * 100).toFixed(2)}%;background:${tone}" title="${speaker(f)(vi, en)}: ${f.tokens(u[key])}"></i>`)
    .join('')}</div>`;
}

function price(u: Pick<UsageTotals, 'turns' | 'costUsd'>, f: MonitorFormat): string {
  return u.costUsd === null && u.turns > 0 ? speaker(f)('chưa có giá', 'no price') : f.money(u.costUsd ?? 0);
}

function summary(b: StatsData, v: StatsState, f: MonitorFormat): string {
  const say = speaker(f);
  const u = b.totals;
  const share = (n: number) => f.pct(u.tokens > 0 ? (n / u.tokens) * 100 : 0);
  const cell = (label: string, value: string, sub: string, tone = '') =>
    `<div><dt>${tone ? `<i style="background:${tone}"></i>` : ''}${label}</dt><dd><strong>${value}</strong><span>${sub}</span></dd></div>`;
  const missing = u.unpricedTurns > 0 ? say(`, thiếu ${f.count(u.unpricedTurns)} lượt chưa có giá`, `, ${f.count(u.unpricedTurns)} turns unpriced`) : '';
  return `
    <section class="panel" data-key="summary">
      <div class="filters">
        ${rangePills(b.range, v.source === null, f)}
        ${agentSelect(b, f)}
        ${v.source === null ? '' : pills(say('Nguồn', 'Source'), 'set-source', 'source', v.source, [['all', say('Mọi nguồn', 'All sources')], ['local', 'Antigravity'], ['proxy', 'Proxy']], f)}
        ${exportMenu(f)}
      </div>
      <dl class="nums">
        ${cell('Token', f.tokens(u.tokens), `${f.count(u.turns)} ${say('lượt', 'turns')}`)}
        ${cell(say('Tiền quy đổi', 'Equivalent cost'), price(u, f), u.costUsd === null ? '' : say('ước tính', 'estimated'))}
        ${cell('Cache', prompt(u) > 0 ? f.pct((u.cacheRead / prompt(u)) * 100) : '—', u.savedUsd === null ? '' : `${say('đỡ', 'saved')} ${f.money(u.savedUsd)}`)}
        ${PARTS.filter(([key]) => key !== 'cacheWrite').map(([key, vi, en, tone]) => cell(say(vi, en), f.tokens(u[key]), share(u[key]), tone)).join('')}
      </dl>
      ${mix(u, f)}
      <p class="note">${u.cacheWrite > 0 ? `<i style="background:${PARTS[2][3]}"></i>${say('Ghi cache', 'Cache write')} ${f.tokens(u.cacheWrite)} (${share(u.cacheWrite)}). ` : ''}${say(`Tiền tính theo giá API công bố${missing}; gói thuê bao không bị trừ số tiền này.`, `Cost uses list API prices${missing}; subscriptions are not charged this amount.`)}</p>
    </section>`;
}

function trend(b: StatsData, v: StatsState, f: MonitorFormat): string {
  const say = speaker(f);
  const view = v.view === 'agents' && b.agents.length < 2 ? 'total' : v.view;
  const format = (n: number | null) => (n === null ? say('chưa có giá', 'no price') : v.metric === 'cost' ? f.money(n) : f.tokens(n));
  const name = v.metric === 'cost' ? say('Tiền quy đổi', 'Equivalent cost') : 'Token';
  const title = view === 'heat' ? say(`${name} từng ngày`, `${name} by day`) : b.range === 'today' ? say(`${name} theo giờ`, `${name} by hour`) : say(`${name} theo ngày`, `${name} by day`);
  const describe = (cells: UsageCell[]) => {
    const known = cells.filter((c) => c.costUsd !== null);
    const cost = known.length > 0 ? f.money(known.reduce((n, c) => n + c.costUsd!, 0)) : say('chưa có giá', 'no price');
    const sum = (key: 'tokens' | 'turns') => cells.reduce((n, c) => n + c[key], 0);
    return `${f.tokens(sum('tokens'))} token, ${cost}, ${f.count(sum('turns'))} ${say('lượt', 'turns')}`;
  };
  const views: Array<[string, string]> = [
    ['total', say('Tổng', 'Total')],
    ...(b.agents.length > 1 ? [['agents', say('Theo agent', 'By agent')] as [string, string]] : []),
    ['heat', say('Bản đồ nhiệt', 'Heatmap')],
  ];
  const body =
    view === 'heat'
      ? renderHeatmapHtml(b.heat, v.metric, describe, say)
      : b.totals.turns === 0 || b.keys.length === 0
        ? `<p class="mon-empty">${say('Không có lượt nào trong khoảng này.', 'No turns in this range.')}</p>`
        : renderPlot({ title, keys: b.keys, cells: b.series, metric: v.metric, byAgent: view === 'agents', format, say });
  return `
    <section class="panel" data-key="trend">
      <h2 class="mon-title">${icon('activity', 15)}<span>${title}</span></h2>
      <div class="filters">
        ${pills(say('Kiểu xem', 'View'), 'set-trend-view', 'view', view, views, f)}
        ${pills(say('Số đo', 'Measure'), 'set-chart-metric', 'metric', v.metric, [['cost', say('Tiền', 'Cost')], ['tokens', 'Token']], f)}
      </div>
      ${body}
    </section>`;
}

function named(r: GroupRow, rank: StatsState['rank'], say: (vi: string, en: string) => string): [name: string, sub: string, title: string] {
  if (rank !== 'folders') return [r.label, r.sub, [r.label, r.sub].filter(Boolean).join(', ')];
  if (!r.key) return [say('Nhật ký không ghi thư mục', 'Folder not in the log'), '', ''];
  const parts = r.label.split(/[\\/]/).filter(Boolean);
  return [parts.pop() || r.label, parts.join('\\'), r.label];
}

function rankRow(r: GroupRow, v: StatsState, sums: { of: (r: GroupRow) => number; total: number; top: number }, f: MonitorFormat): string {
  const say = speaker(f);
  const [name, sub, title] = named(r, v.rank, say);
  const missing = r.unpricedTurns > 0 && r.costUsd !== null ? say(`Thiếu ${f.count(r.unpricedTurns)} lượt chưa có giá`, `${f.count(r.unpricedTurns)} turns unpriced`) : '';
  return `
    <li class="rank" data-key="${f.esc(`${v.rank}|${r.key}`)}">
      <div class="rank-top">
        <span class="rank-name" title="${f.esc(title)}"><strong>${f.esc(name)}</strong>${sub ? `<span>${f.esc(sub)}</span>` : ''}</span>
        <span class="pill is-accent">${f.pct(sums.total > 0 ? (sums.of(r) / sums.total) * 100 : 0)}</span>
        <span class="rank-tokens">${f.tokens(r.tokens)}</span>
        <strong class="rank-cost" title="${f.esc(missing)}">${price(r, f)}${missing ? '*' : ''}</strong>
      </div>
      <div class="rank-bar">${mix(r, f, Math.max(2, (sums.of(r) / Math.max(sums.top, 1e-9)) * 100))}</div>
      <div class="rank-foot">${PARTS.filter(([key]) => r[key] > 0).map(([key, vi, en, tone]) => `<span title="${say(vi, en)}"><i style="background:${tone}"></i><em>${say(vi, en).replace(/ cache$|^Cache /, '')}</em>${f.tokens(r[key])}</span>`).join('')}<span>${f.count(r.turns)} ${say('lượt', 'turns')}</span></div>
    </li>`;
}

function orcaRow(s: OrcaAgentSessionSummary, f: MonitorFormat): string {
  const at = s.lastAt ? Date.parse(s.lastAt) : NaN;
  return `
    <li class="rank" data-key="${f.esc(`orca|${s.sessionId}`)}">
      <div class="rank-top">
        <span class="rank-name" title="${f.esc(s.title)}"><strong>${f.esc(s.title)}</strong></span>
        ${agentPill(s.agent, s.agent, f.esc)}
        <span class="rank-tokens">${s.totalTokens === undefined ? '—' : f.tokens(s.totalTokens)}</span>
      </div>
      <div class="rank-foot"><span>${f.esc([s.workspace, s.branch].filter(Boolean).join(', '))}</span><span>${Number.isFinite(at) ? clock(at) : ''}</span></div>
    </li>`;
}

function ranking(b: StatsData, v: StatsState, f: MonitorFormat): string {
  const say = speaker(f);
  const total = (rank: 'models' | 'sessions' | 'folders') => b[rank].length + b.hidden[rank];
  const tabs: Array<[string, string]> = [
    ['models', `Model ${f.count(total('models'))}`],
    ['sessions', `${say('Phiên', 'Sessions')} ${f.count(total('sessions'))}`],
    ...(b.folders.length > 0 ? [['folders', `${say('Thư mục', 'Folders')} ${f.count(total('folders'))}`] as [string, string]] : []),
    ...(v.orca.length > 0 ? [['orca', `Orca ${f.count(v.orca.length)}`] as [string, string]] : []),
  ];
  const rank = tabs.some(([id]) => id === v.rank) ? v.rank : 'models';
  const of = (r: UsageTotals) => (v.sort === 'cost' ? (r.costUsd ?? 0) : v.sort === 'turns' ? r.turns : r.tokens);
  const all = rank === 'orca' ? v.orca.map((s) => orcaRow(s, f)) : [...b[rank]].sort((x, y) => of(y) - of(x)).map((r, _, list) => rankRow(r, { ...v, rank }, { of, total: of(b.totals), top: of(list[0]) }, f));
  const rows = v.more ? all : all.slice(0, ROWS_FIRST);
  const cut = rank === 'orca' ? 0 : b.hidden[rank];
  const starred = rows.some((r) => r.includes('*</strong>'));
  return `
    <section class="panel" data-key="rank">
      <div class="filters">
        ${pills(say('Xếp hạng theo', 'Rank'), 'set-rank-tab', 'rank-tab', rank, tabs, f)}
        ${rank === 'orca' ? '' : pills(say('Sắp theo', 'Sort by'), 'set-rank-sort', 'sort', v.sort, [['tokens', 'Token'], ['cost', say('Tiền', 'Cost')], ['turns', say('Lượt', 'Turns')]], f)}
      </div>
      ${rows.length > 0 ? `<ul class="ranks">${rows.join('')}</ul>` : `<p class="mon-empty">${say('Không có lượt nào trong khoảng này.', 'No turns in this range.')}</p>`}
      ${all.length > ROWS_FIRST ? `<button type="button" class="chip more" data-action="toggle-more" aria-expanded="${v.more}">${v.more ? say('Thu gọn', 'Show fewer') : say(`Xem thêm ${f.count(all.length - ROWS_FIRST)}`, `Show ${f.count(all.length - ROWS_FIRST)} more`)}</button>` : ''}
      ${starred || (v.more && cut > 0) ? `<p class="note">${[starred ? say('* có lượt chưa có giá, chưa cộng vào tiền.', '* some turns have no price and are not in the cost.') : '', v.more && cut > 0 ? say(`Còn ${f.count(cut)} dòng nhỏ hơn không hiện.`, `${f.count(cut)} smaller rows not shown.`) : ''].filter(Boolean).join(' ')}</p>` : ''}
    </section>`;
}

export function renderStats(b: StatsData, v: StatsState, f: MonitorFormat): string {
  return `<div class="mon is-stats" data-key="stats">${summary(b, v, f)}${trend(b, v, f)}${ranking(b, v, f)}</div>`;
}
