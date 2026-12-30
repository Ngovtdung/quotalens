import type {
  AccountCard,
  GroupDim,
  GroupRow,
  Limit,
  Measure,
  MeasureStatus,
  SystemRange,
  SystemSnapshot,
  UsageTotals,
} from '../system/types.js';
import { icon } from './icons.js';

export interface SystemViewState {
  snapshot: SystemSnapshot | null;
  error: string;
  range: SystemRange;
  dim: GroupDim;
  warnPct: number;
  criticalPct: number;
}

export interface SystemViewFormat {
  esc(v: unknown): string;
  tokens(n: number): string;
  money(usd: number | null): string;
}

const RANGES: Array<[SystemRange, string]> = [
  ['today', 'Hôm nay'],
  ['7d', '7 ngày'],
  ['30d', '30 ngày'],
];
const DIMS: Array<[GroupDim, string]> = [
  ['agent', 'Agent'],
  ['account', 'Tài khoản'],
  ['model', 'Model'],
  ['bot', 'Bot'],
  ['session', 'Phiên'],
  ['workspace', 'Thư mục'],
];
export const AGENTS: Array<[string, string]> = [
  ['claude', 'Claude Code'],
  ['codex', 'Codex'],
  ['antigravity', 'Antigravity'],
  ['agy', 'agy'],
  ['api', 'API gắn khoá'],
  ['opencode', 'OpenCode'],
  ['gemini', 'Gemini CLI'],
];
const STATUS: Record<MeasureStatus, [string, string]> = {
  measured: ['Đo thật', 'is-ok'],
  estimated: ['Ước tính', 'is-warn'],
  unavailable: ['Chưa lấy được', ''],
};

const two = (n: number) => String(n).padStart(2, '0');

export function clock(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}`;
}

function countdown(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)} ngày ${Math.floor((minutes % 1440) / 60)} giờ`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút` : `${minutes} phút`;
}

export function windowLabel(minutes: number): string {
  if (minutes === 43_200) return 'tháng';
  if (minutes % 1440 === 0) return `${minutes / 1440} ngày`;
  return minutes % 60 === 0 ? `${minutes / 60} giờ` : `${minutes} phút`;
}

export const badge = (status: MeasureStatus) => `<span class="badge ${STATUS[status][1]}">${STATUS[status][0]}</span>`;

export const segmented = (action: string, name: string, items: Array<[string, string]>, active: string) => `
  <div class="seg-track" role="group" aria-label="${name}">
    ${items
      .map(
        ([id, label]) =>
          `<button class="seg-btn${id === active ? ' is-active' : ''}" data-action="${action}" data-value="${id}" aria-pressed="${id === active}">${label}</button>`
      )
      .join('')}
  </div>`;

export function limitRow(l: Limit, v: Pick<SystemViewState, 'warnPct' | 'criticalPct'>, f: SystemViewFormat, now: number): string {
  const name = [l.pool, windowLabel(l.windowMinutes)].filter(Boolean).join(' · ');
  if (l.usedPct === null) {
    return `
      <div class="quota-row">
        <div class="quota-head"><span class="quota-name">${f.esc(name)}</span>${badge('unavailable')}</div>
        <div class="sys-note">${f.esc(l.reason || '')}</div>
      </div>`;
  }
  const level = l.usedPct >= v.criticalPct ? ' is-critical' : l.usedPct >= v.warnPct ? ' is-warn' : '';
  const left = Math.max(0, Math.round((100 - l.usedPct) * 10) / 10);
  const reset = l.resetsAt ? `Đặt lại ${clock(l.resetsAt)}, còn ${countdown(l.resetsAt - now)}` : 'Nguồn không ghi giờ đặt lại';
  return `
    <div class="quota-row">
      <div class="quota-head">
        <span class="quota-name">${f.esc(name)}</span>
        <span class="quota-right">Đã dùng <strong>${l.usedPct}%</strong> · còn <strong>${left}%</strong> ${badge(l.status)}</span>
      </div>
      <div class="quota-track" role="meter" aria-label="${f.esc(name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, l.usedPct)}">
        <div class="quota-fill${level}" style="width:${Math.min(100, l.usedPct)}%"></div>
      </div>
      <div class="sys-note">${reset} · số ghi lúc ${clock(l.readAt)}${l.reason ? `. ${f.esc(l.reason)}` : ''}</div>
    </div>`;
}

function hero(s: SystemSnapshot, v: SystemViewState, f: SystemViewFormat): string {
  const l = s.tightest;
  if (!l || l.usedPct === null) {
    return `
      <section class="panel">
        <div class="panel-header"><span class="panel-title">Hạn mức sát nhất</span>${badge('unavailable')}</div>
        <div class="sys-note">Chưa nguồn nào có số hạn mức còn hiệu lực. Lý do từng nguồn ở bảng cuối trang.</div>
      </section>`;
  }
  const warn = l.usedPct >= v.warnPct;
  const agent = s.sources.find((x) => x.id === l.agent)?.label || l.agent;
  return `
    <section class="panel">
      <div class="panel-header"><span class="panel-title">Hạn mức sát nhất</span>${badge(l.status)}</div>
      <div class="sys-hero">
        <span class="sys-hero-num">${warn ? icon('alertTriangle', 20) : ''}${l.usedPct}%</span>
        <span class="sys-hero-text">${f.esc(agent)} · ${f.esc([l.pool, windowLabel(l.windowMinutes)].filter(Boolean).join(' · '))}<br/><span class="sys-note">${f.esc(l.label)}${l.resetsAt ? ` · đặt lại ${clock(l.resetsAt)}` : ''}</span></span>
      </div>
      <div class="sys-note">Mỗi agent chỉ xét hồ sơ có số mới nhất.</div>
    </section>`;
}

export function costText(u: UsageTotals, f: SystemViewFormat): string {
  if (u.turns === 0) return '—';
  if (u.costUsd === null) return 'chưa có giá';
  const missing = u.unpricedTurns > 0 ? `, thiếu ${u.unpricedTurns.toLocaleString('vi-VN')} lượt chưa có giá` : '';
  return f.money(u.costUsd) + missing;
}

function totals(s: SystemSnapshot, f: SystemViewFormat): string {
  const u = s.totals;
  const tile = (label: string, value: string, sub: string) =>
    `<div class="sys-tile"><span class="sys-note">${label}</span><strong>${value}</strong><span class="sys-note">${sub}</span></div>`;
  const missing = u.unpricedTurns > 0 ? `; thiếu ${u.unpricedTurns.toLocaleString('vi-VN')} lượt chưa có giá model` : '';
  return `
    <section class="panel">
      <div class="panel-header"><span class="panel-title">Đã dùng, cộng mọi agent</span></div>
      <div class="sys-tiles">
        ${tile('Token', f.tokens(u.tokens), `${u.turns.toLocaleString('vi-VN')} lượt`)}
        ${tile('Vào', f.tokens(u.input), 'không kể cache')}
        ${tile('Ra', f.tokens(u.output), 'gồm suy luận')}
        ${tile('Cache', f.tokens(u.cacheRead), `đọc; ghi ${f.tokens(u.cacheWrite)}`)}
        ${tile('Quy đổi', costText({ ...u, unpricedTurns: 0 }, f), 'ước tính')}
        ${tile('API gắn khoá', costText(s.apiTotals, f), `${s.apiTotals.turns.toLocaleString('vi-VN')} lượt qua proxy, đã nằm trong tổng`)}
      </div>
      <div class="sys-note">Chi phí quy đổi tính theo giá API công bố${missing}. Gói thuê bao không bị trừ số tiền này.</div>
    </section>`;
}

export interface StackChart {
  title: string;
  keys: string[];
  label(key: string): string;
  cells: Array<{ key: string; agent: string; value: number | null }>;
  format(value: number | null): string;
  keyHead: string;
  en?: boolean;
}

export function stackChart(c: StackChart): string {
  const present = AGENTS.filter(([id]) => c.cells.some((x) => x.agent === id));
  const at = new Map(c.cells.map((x) => [`${x.key}|${x.agent}`, x.value]));
  const of = (key: string, agent: string) => {
    const value = at.get(`${key}|${agent}`);
    return value === undefined ? 0 : value;
  };
  const sum = (key: string) => {
    const known = present.map(([id]) => of(key, id));
    return known.includes(null) && known.every((n) => !n) ? null : known.reduce<number>((n, x) => n + (x ?? 0), 0);
  };
  const max = Math.max(1e-9, ...c.keys.map((k) => sum(k) ?? 0));
  const every = Math.ceil(c.keys.length / 7);
  return `
    <div class="panel-header"><span class="panel-title">${c.title}</span><span class="panel-meta">${c.en ? 'peak' : 'cao nhất'} ${c.format(max < 1e-8 ? 0 : max)}</span></div>
    <div class="sys-legend">
      ${present.map(([id, label]) => `<span><i class="sys-dot" style="background:var(--agent-${id})"></i>${label}</span>`).join('')}
    </div>
    <div class="sys-days">
      ${c.keys
        .map((key, i) => {
          const parts = present.map(([id, label]) => ({ id, label, value: of(key, id) })).filter((p) => p.value !== 0);
          const side = i < c.keys.length / 3 ? ' is-left' : i > (c.keys.length * 2) / 3 ? ' is-right' : '';
          return `
            <div class="sys-day" tabindex="0" aria-label="${c.label(key)}: ${c.format(sum(key))}">
              <div class="sys-stack">
                ${parts.filter((p) => p.value).map((p) => `<i style="height:${(((p.value ?? 0) / max) * 100).toFixed(2)}%;background:var(--agent-${p.id})"></i>`).join('')}
              </div>
              <span class="sys-tick">${i % every === 0 ? c.label(key) : ''}</span>
              <div class="sys-tip${side}"><strong>${c.label(key)} · ${c.format(sum(key))}</strong>${parts.map((p) => `<span>${p.label}: ${c.format(p.value)}</span>`).join('')}</div>
            </div>`;
        })
        .join('')}
    </div>
    <details class="sys-details">
      <summary>${c.en ? 'Show as table' : 'Xem dạng bảng'}</summary>
      <div class="sys-scroll"><table class="sys-table">
        <thead><tr><th>${c.keyHead}</th>${present.map(([, label]) => `<th>${label}</th>`).join('')}</tr></thead>
        <tbody>${c.keys.map((key) => `<tr><td>${c.label(key)}</td>${present.map(([id]) => `<td>${c.format(of(key, id))}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>
    </details>`;
}

export const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

function dayChart(s: SystemSnapshot, f: SystemViewFormat): string {
  const keys = [...new Set(s.days.map((d) => d.day))];
  if (keys.length < 2) return '';
  return `<section class="panel">${stackChart({
    title: 'Token theo ngày',
    keys,
    label: shortDay,
    cells: s.days.map((d) => ({ key: d.day, agent: d.agent, value: d.tokens })),
    format: (n) => f.tokens(n ?? 0),
    keyHead: 'Ngày',
  })}</section>`;
}

function accountPanel(c: AccountCard, s: SystemSnapshot, v: SystemViewState, f: SystemViewFormat): string {
  const agent = s.sources.find((x) => x.id === c.agent)?.label || c.agent;
  const use = c.usage
    ? `${f.tokens(c.usage.tokens)} token · ${c.usage.turns.toLocaleString('vi-VN')} lượt · ${c.agent === 'api' ? '' : 'quy đổi '}${costText(c.usage, f)}`
    : c.agent !== 'api' && c.key.split('|')[1]
      ? ''
      : 'Không có lượt nào trong khoảng này';
  return `
    <div class="sys-account">
      <div class="quota-head"><span class="quota-name">${f.esc(agent)}</span><span class="quota-right">${use}</span></div>
      <div class="sys-note">${f.esc([c.label, c.note].filter(Boolean).join(' · '))}</div>
      ${
        c.limits.length > 0
          ? c.limits.map((l) => limitRow(l, v, f, s.generatedAt)).join('')
          : c.limitReason
            ? `<div class="sys-reason">${badge('unavailable')}<span class="sys-note">Hạn mức: ${f.esc(c.limitReason)}</span></div>`
            : '<div class="sys-note">Hạn mức: xem từng hồ sơ của agent này.</div>'
      }
    </div>`;
}

export function groupRows(rows: GroupRow[], f: SystemViewFormat, by: 'tokens' | 'costUsd' | 'turns' = 'tokens'): string {
  const size = (r: GroupRow) => r[by] ?? 0;
  const max = Math.max(1e-9, ...rows.map(size));
  return rows
    .map(
      (r) => `
      <div class="sys-group">
        <div class="quota-head">
          <span class="quota-left"><span class="quota-name sys-clip" title="${f.esc(r.label)}">${f.esc(r.label)}</span></span>
          <span class="quota-right"><strong>${f.tokens(r.tokens)}</strong> · ${costText(r, f)}</span>
        </div>
        ${r.sub ? `<div class="sys-note sys-clip" title="${f.esc(r.sub)}">${f.esc(r.sub)}</div>` : ''}
        <div class="sys-bar"><i style="width:${((size(r) / max) * 100).toFixed(2)}%"></i></div>
        <div class="sys-note">Vào ${f.tokens(r.input)} · ra ${f.tokens(r.output)} · cache đọc ${f.tokens(r.cacheRead)}, ghi ${f.tokens(r.cacheWrite)} · ${r.turns.toLocaleString('vi-VN')} lượt</div>
      </div>`
    )
    .join('');
}

function sources(s: SystemSnapshot, f: SystemViewFormat): string {
  const cell = (name: string, m: Measure) =>
    `<div class="sys-reason"><span class="sys-source-kind">${name}</span>${badge(m.status)}<span class="sys-note">${f.esc(m.reason)}</span></div>`;
  return `
    <section class="panel">
      <div class="panel-header"><span class="panel-title">Nguồn số liệu</span></div>
      ${s.sources
        .map(
          (x) => `
          <div class="sys-account">
            <div class="quota-head"><span class="quota-name">${f.esc(x.label)}</span><span class="quota-right">${x.lastTs ? `lượt cuối ${clock(x.lastTs)}` : ''}</span></div>
            ${cell('Token', x.usage)}${cell('Hạn mức', x.limits)}
          </div>`
        )
        .join('')}
    </section>`;
}

function scanLine(s: SystemSnapshot): string {
  if (s.scanning.active) {
    const pct = s.scanning.totalBytes > 0 ? ` ${Math.floor((s.scanning.doneBytes / s.scanning.totalBytes) * 100)}%` : '';
    return s.lastScan ? `Đang cập nhật${pct}` : `Đang quét nhật ký lần đầu${pct}, số bên dưới chưa đủ`;
  }
  return s.lastScan ? `Cập nhật ${clock(s.lastScan.at)}` : 'Chưa quét xong lần nào';
}

export function renderSystemTab(v: SystemViewState, f: SystemViewFormat): string {
  const s = v.snapshot;
  const bar = `
    <div class="sys-toolbar">
      ${segmented('system-range', 'Khoảng thời gian', RANGES, v.range)}
      <span class="sys-note" role="status">${s ? scanLine(s) : ''}</span>
    </div>`;
  if (!s) {
    const text = v.error ? `Không lấy được số liệu toàn máy: ${f.esc(v.error)}` : 'Đang lấy số liệu toàn máy…';
    return `<div class="view-stack">${bar}<section class="panel"><div class="sys-note">${text}</div></section></div>`;
  }
  const rows = s.groups[v.dim];
  return `
    <div class="view-stack">
      ${bar}
      ${v.error ? `<div class="sys-note">Lần tải gần nhất bị lỗi (${f.esc(v.error)}), đang hiện số lúc ${clock(s.generatedAt)}.</div>` : ''}
      ${hero(s, v, f)}
      ${totals(s, f)}
      <section class="panel">
        <div class="panel-header"><span class="panel-title">Tài khoản và hạn mức</span></div>
        ${s.accounts.map((c) => accountPanel(c, s, v, f)).join('') || '<div class="sys-note">Chưa thấy tài khoản nào.</div>'}
      </section>
      ${dayChart(s, f)}
      <section class="panel">
        <div class="panel-header"><span class="panel-title">Chia theo</span></div>
        ${segmented('system-dim', 'Chia theo', DIMS, v.dim)}
        ${groupRows(rows, f) || '<div class="sys-note">Không có lượt nào trong khoảng này.</div>'}
        ${s.hidden[v.dim] > 0 ? `<div class="sys-note">Còn ${s.hidden[v.dim].toLocaleString('vi-VN')} dòng nhỏ hơn không hiện.</div>` : ''}
      </section>
      ${sources(s, f)}
    </div>`;
}
