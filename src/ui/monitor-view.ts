import type { ActiveSession, AgentLimits, Limit, TurnRow, UsageBoard, UsageCell } from '../system/types.js';
import { agentPill, agentShort } from './agents.js';
import { clock, type NumberFormat } from './format.js';
import { icon } from './icons.js';

export interface AccountBook {
  order: Record<string, string[]>;
  names: Record<string, string>;
}

export interface AccountStatus {
  kind: 'ok' | 'renewed' | 'low' | 'out' | 'none';
  until: number | null;
  tight: Limit | null;
}

export interface AccountUnit {
  key: string;
  account: string;
  group: AgentLimits;
  pool: string;
  main: Limit[];
  extra: Limit[];
  status: AccountStatus;
  active: boolean;
  readAt: number;
}

export interface MonitorView {
  board: UsageBoard | null;
  error: string;
  now: number;
  book: AccountBook;
  open: Set<string>;
  shown: ContextPick | null;
  pinned: string;
  warnPct: number;
  dangerPct: number;
  en: boolean;
}

export interface ContextPick {
  key: string;
  turn: TurnRow;
}

export interface MonitorFormat extends NumberFormat {
  esc(v: unknown): string;
}

export const NAME_MAX = 24;
const AGED_MS = 3_600_000;
const LIVE_MS = 60_000;
const LATE_MS = 120_000;
const HOLD_MS = 120_000;
const RANK: Record<AccountStatus['kind'], number> = { ok: 0, renewed: 0, low: 1, out: 2, none: 3 };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const cut = (name: string) => [...name.trim()].slice(0, NAME_MAX).join('');
const accountKey = (g: Pick<AgentLimits, 'agent' | 'id'>) => `${g.agent}|${g.id}`;
const live = (l: Limit, now: number) => l.usedPct !== null && (l.resetsAt === null || l.resetsAt > now);
const passed = (l: Limit, now: number) => l.resetsAt !== null && l.resetsAt <= now;
const folder = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() || '';

const orderOf = (book: Pick<AccountBook, 'order'>, agent: string): string[] => (Object.hasOwn(book.order, agent) ? book.order[agent] : []);

export function readBook(raw: unknown): AccountBook {
  const book: AccountBook = { order: {}, names: {} };
  if (!isRecord(raw)) return book;
  for (const [agent, ids] of Object.entries(isRecord(raw.order) ? raw.order : {})) {
    if (Array.isArray(ids)) book.order[agent] = ids.filter((id): id is string => typeof id === 'string');
  }
  for (const [key, name] of Object.entries(isRecord(raw.names) ? raw.names : {})) {
    if (typeof name === 'string' && cut(name)) book.names[key] = cut(name);
  }
  return book;
}

export function numbered(book: AccountBook, groups: AgentLimits[]): AccountBook {
  const order = { ...book.order };
  let changed = false;
  for (const { agent, id } of [...groups].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (!id || id === 'default' || agent === 'api' || orderOf({ order }, agent).includes(id)) continue;
    order[agent] = [...orderOf({ order }, agent), id];
    changed = true;
  }
  return changed ? { ...book, order } : book;
}

export function renamed(book: AccountBook, key: string, name: string): AccountBook {
  const names = { ...book.names };
  if (cut(name)) names[key] = cut(name);
  else delete names[key];
  return { ...book, names };
}

function plainName(g: AgentLimits, book: AccountBook, en: boolean): string {
  if (g.agent === 'api') return g.id ? g.account : g.label;
  const short = agentShort(g.agent, g.label);
  if (!g.id) return short;
  if (g.id === 'default') return `${short} ${en ? 'default' : 'mặc định'}`;
  return `${short} ${orderOf(book, g.agent).indexOf(g.id) + 1 || ''}`.trim();
}

export const accountName = (g: AgentLimits, book: AccountBook, en: boolean): string =>
  book.names[accountKey(g)] || plainName(g, book, en);

export function elapsedPct(l: Limit, now: number): number | null {
  if (l.resetsAt === null || l.resetsAt <= now) return null;
  const pct = 100 - ((l.resetsAt - now) / (l.windowMinutes * 60_000)) * 100;
  return Math.round(Math.min(100, Math.max(0, pct)) * 10) / 10;
}

export function measuresLimit(board: UsageBoard | null, agent: string, now: number): boolean {
  return Boolean(board?.overview.limits.some((g) => g.agent === agent && g.limits.some((l) => l.status === 'measured' && live(l, now))));
}

export function statusOf(limits: Limit[], now: number, warnPct: number): AccountStatus {
  const running = limits.filter((l) => live(l, now)).sort((a, b) => b.usedPct! - a.usedPct! || (b.resetsAt ?? 0) - (a.resetsAt ?? 0));
  const tight = running[0] || null;
  const full = running.filter((l) => l.usedPct! >= 100);
  if (full.length > 0) {
    const resets = full.map((l) => l.resetsAt);
    return { kind: 'out', until: resets.includes(null) ? null : Math.max(...(resets as number[])), tight };
  }
  if (tight) return { kind: tight.usedPct! >= warnPct ? 'low' : 'ok', until: tight.resetsAt, tight };
  const over = limits.filter((l) => passed(l, now)).map((l) => l.resetsAt!);
  return { kind: over.length > 0 ? 'renewed' : 'none', until: over.length > 0 ? Math.max(...over) : null, tight: null };
}

export function accountUnits(board: UsageBoard, now: number, warnPct: number): { units: AccountUnit[]; silent: AgentLimits[] } {
  const { limits: groups, latest } = board.overview;
  const units: AccountUnit[] = [];
  const silent: AgentLimits[] = [];
  const used = new Set(board.agents.map((a) => a.id));
  for (const group of groups) {
    const pools = [...new Set(group.limits.map((l) => l.pool))];
    const mains = pools.includes('') ? [''] : pools;
    const account = accountKey(group);
    const readAt = Math.max(0, ...group.limits.map((l) => l.readAt));
    const own = mains
      .map((pool): AccountUnit => {
        const main = group.limits.filter((l) => l.pool === pool);
        const extra = pool === '' ? group.limits.filter((l) => l.pool !== '') : [];
        return { key: `${account}|${pool}`, account, group, pool, main, extra, status: statusOf(main, now, warnPct), active: false, readAt };
      })
      .filter((u) => u.status.kind !== 'none');
    if (own.length === 0 && group.renewedAt !== null) {
      own.push({ key: `${account}|`, account, group, pool: '', main: [], extra: [], status: { kind: 'renewed', until: group.renewedAt, tight: null }, active: false, readAt });
    }
    units.push(...own);
    if (own.length === 0 && (group.id || used.has(group.agent)) && group.agent !== 'agy') silent.push(group);
  }
  const readAt = (u: AccountUnit) => Math.max(0, ...u.main.map((l) => l.readAt));
  const agent = latest?.agent === 'agy' ? 'antigravity' : latest?.agent;
  const poolNow = latest && /gemini/i.test(latest.turn.model) ? 'Gemini' : 'Claude & GPT';
  const measured = units.filter((u) => u.status.tight);
  const same = measured.filter((u) => u.group.agent === agent);
  const [current] = (same.length > 0 ? same : measured).sort((a, b) => readAt(b) - readAt(a) || Number(b.pool === poolNow) - Number(a.pool === poolNow));
  if (current) current.active = true;
  const pct = (u: AccountUnit) => u.status.tight?.usedPct ?? 0;
  units.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      RANK[a.status.kind] - RANK[b.status.kind] ||
      (a.status.kind === 'out' ? (a.status.until ?? Infinity) - (b.status.until ?? Infinity) : pct(a) - pct(b)) ||
      (a.key < b.key ? -1 : 1)
  );
  return { units, silent };
}

function span(ms: number, en: boolean): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const [d, h, m] = en ? ['d', 'h', 'm'] : [' ngày', ' giờ', ' phút'];
  if (days > 0) return `${days}${d}${hours > 0 ? ` ${hours}${h}` : ''}`;
  return hours > 0 ? `${hours}${h}${rest > 0 ? ` ${rest}${m}` : ''}` : `${rest}${m}`;
}

function ago(ms: number, en: boolean): string {
  if (ms < 60_000) return en ? 'just now' : 'vừa xong';
  const minutes = Math.floor(ms / 60_000);
  const text = minutes >= 1440 ? span(Math.floor(minutes / 1440) * 86_400_000, en) : minutes >= 60 ? span(Math.floor(minutes / 60) * 3_600_000, en) : span(minutes * 60_000, en);
  return en ? `${text} ago` : `${text} trước`;
}

function old(ms: number, en: boolean): string {
  const text = ms >= 86_400_000 ? span(Math.floor(ms / 86_400_000) * 86_400_000, en) : span(Math.floor(ms / 3_600_000) * 3_600_000, en);
  return en ? `${text} old` : `cũ ${text}`;
}

function when(at: number, now: number): string {
  const text = clock(at);
  return text.slice(6) === clock(now).slice(6) ? text.slice(0, 5) : text;
}

export function freshness(v: { board: UsageBoard | null; error: string; now: number; shownSince: number; en: boolean }): { text: string; late: boolean } {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const last = v.board?.lastScan?.at ?? 0;
  if (v.error && !last) return { text: say('Không đọc được số liệu', 'Cannot read figures'), late: true };
  if (v.board?.scanOff) return { text: say('Đã tắt quét nhật ký', 'Log scan is off'), late: false };
  if (!last) return { text: say('Đang đọc số liệu', 'Reading figures'), late: false };
  const age = v.now - last;
  if (v.error || (age > LATE_MS && v.now - v.shownSince > LATE_MS)) {
    return { text: say(`Chưa có số mới từ ${when(last, v.now)}`, `No new figures since ${when(last, v.now)}`), late: true };
  }
  return { text: age < 60_000 ? say('Vừa cập nhật', 'Just updated') : say(`Cập nhật ${ago(age, false)}`, `Updated ${ago(age, true)}`), late: false };
}

const sessionKey = (s: Pick<ActiveSession, 'agent' | 'session'>) => `${s.agent}|${s.session}`;

export function contextPick(board: UsageBoard | null, now: number, held: ContextPick | null, pinned: string): ContextPick | null {
  const latest = board?.overview.latest;
  if (!latest) return null;
  const { active } = board.overview;
  const fresh = (ts: number) => now - ts < HOLD_MS;
  const session =
    active.find((s) => sessionKey(s) === pinned) ||
    active.find((s) => sessionKey(s) === held?.key && fresh(s.lastTs)) ||
    active.find((s) => sessionKey(s) === sessionKey(latest));
  if (!session) return { key: sessionKey(latest), turn: latest.turn };
  const key = sessionKey(session);
  const same = held?.key === key ? session.turns.find((t) => t.model === held.turn.model && fresh(t.ts)) : undefined;
  return { key, turn: same || session.turns[0] || latest.turn };
}

export function sessionTitle(board: UsageBoard | null, pick: ContextPick | null, now: number): { name: string; agent: string; live: boolean } | null {
  if (!board || !pick) return null;
  const { turn } = pick;
  const label = board.agents.find((a) => a.id === turn.agent)?.label || turn.agent;
  return { name: folder(turn.dir) || turn.session.slice(0, 8), agent: label, live: now - turn.ts < LIVE_MS };
}

const windowName = (l: Limit, en: boolean) => {
  const m = l.windowMinutes;
  if (m === 43_200) return en ? 'Month' : 'Tháng';
  if (m % 1440 === 0) return en ? `${m / 1440} days` : `${m / 1440} ngày`;
  return m % 60 === 0 ? (en ? `${m / 60} hours` : `${m / 60} giờ`) : en ? `${m} min` : `${m} phút`;
};
function spark(points: number[]): string {
  const top = Math.max(...points);
  const y = (n: number) => 22 - (n / top) * 20;
  const line = points.map((n, i) => `${((i / (points.length - 1)) * 100).toFixed(1)},${y(n).toFixed(1)}`).join(' ');
  return `<span class="tile-line"><svg viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><polyline points="${line}" /></svg><i style="top:${((y(points[points.length - 1]) / 24) * 100).toFixed(1)}%"></i></span>`;
}
const level = (pct: number, v: MonitorView) => (pct >= v.dangerPct ? ' is-danger' : pct >= v.warnPct ? ' is-warn' : '');
const poolName = (pool: string, en: boolean) => (pool === 'Claude & GPT' && !en ? 'Claude và GPT' : pool);

function tiles(v: MonitorView, b: UsageBoard, f: MonitorFormat): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const { today, weekKeys, weekSeries, weekCache } = b.overview;
  const daily = (read: (c: UsageCell) => number) => weekKeys.map((day) => weekSeries.filter((c) => c.key === day).reduce((n, c) => n + read(c), 0));
  const prompt = today.input + today.cacheRead + today.cacheWrite;
  const cache = prompt > 0 ? (today.cacheRead / prompt) * 100 : null;
  const unpriced = today.unpricedTurns > 0 ? say(`, thiếu ${f.count(today.unpricedTurns)} lượt chưa có giá`, `, ${f.count(today.unpricedTurns)} turns unpriced`) : '';
  const tile = (label: string, value: string, tone: string, title: string, points: number[]) => `
    <div class="tile" title="${f.esc(title)}">
      <span class="tile-label">${label}</span>
      <span class="tile-value${tone}">${value}</span>
      ${points.length > 1 && points.some((n) => n > 0) ? spark(points) : ''}
    </div>`;
  const week = say('Đường nhỏ là 7 ngày gần đây.', 'The line shows the last 7 days.');
  return `
    <section class="tiles" data-key="tiles">
      ${tile(
        say('Tốn hôm nay', 'Cost today'),
        today.costUsd === null && today.turns > 0 ? say('chưa có giá', 'no price') : f.money(today.costUsd ?? 0),
        '',
        `${say('Quy đổi theo giá API công bố, gói thuê bao không bị trừ số tiền này', 'Equivalent at list API prices, not charged to subscriptions')}${unpriced}. ${week}`,
        daily((c) => c.costUsd ?? 0)
      )}
      ${tile(say('Token hôm nay', 'Tokens today'), f.tokens(today.tokens), '', `${f.count(today.turns)} ${say('lượt, cộng mọi agent', 'turns, all agents')}. ${week}`, daily((c) => c.tokens))}
      ${tile('Cache', cache === null ? '—' : f.pct(cache), cache !== null && cache >= 80 ? ' is-ok' : '', `${say('Phần đầu vào hôm nay lấy lại từ cache', 'Share of today’s input served from cache')}. ${week}`, weekCache.map((n) => n ?? 0))}
      ${tile(say('Lượt hôm nay', 'Turns today'), f.count(today.turns), '', `${say('Số lượt gọi, cộng mọi agent', 'Model calls, all agents')}. ${week}`, daily((c) => c.turns))}
    </section>`;
}

function limitLine(l: Limit, readAt: number, v: MonitorView, f: MonitorFormat): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const name = [poolName(l.pool === 'Gemini' || l.pool === 'Claude & GPT' ? '' : l.pool, v.en), windowName(l, v.en)].filter(Boolean).join(' ');
  const row = (right: string, bar: string, title: string) => `
    <div class="lim" title="${f.esc(title)}">
      <div class="lim-text"><span class="lim-name">${f.esc(name)}</span><span class="lim-right">${right}</span></div>
      ${bar}
    </div>`;
  if (!live(l, v.now)) {
    const text = passed(l, v.now) ? say(`đã hồi lúc ${when(l.resetsAt!, v.now)}, chờ số mới`, `reset at ${when(l.resetsAt!, v.now)}, waiting for a new reading`) : say('chưa có số mới', 'no new reading');
    return row(text, '<div class="bar"></div>', l.reason || text);
  }
  const pct = l.usedPct!;
  const time = elapsedPct(l, v.now);
  const aged = pct < 100 && v.now - readAt >= AGED_MS;
  const how = l.status === 'estimated' ? say('Ước tính', 'Estimated') : say('Đo thật', 'Measured');
  const title = [
    `${how}, ${say('số ghi lúc', 'read at')} ${clock(l.readAt)}`,
    time === null ? say('Nguồn không ghi giờ đặt lại', 'The source gives no reset time') : `${say('Cửa sổ đã trôi', 'Window elapsed')} ${f.pct(time)}, ${say('đặt lại lúc', 'resets at')} ${clock(l.resetsAt!)}`,
    l.reason,
  ].filter(Boolean).join('. ');
  const right = [
    aged ? say(`số từ ${ago(v.now - readAt, false)}`, `read ${ago(v.now - readAt, true)}`) : '',
    l.status === 'estimated' ? say('ước tính', 'estimated') : '',
    l.resetsAt === null ? '' : say(`hồi sau ${span(l.resetsAt - v.now, false)}`, `resets in ${span(l.resetsAt - v.now, true)}`),
    `${say('đã dùng', 'used')} <strong class="${level(pct, v).trim()}">${f.pct(pct)}</strong>`,
  ].filter(Boolean).join(', ');
  return row(
    right,
    `<div class="bar" role="meter" aria-label="${f.esc(name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i class="bar-fill${level(pct, v)}" style="width:${pct}%"></i>${time === null ? '' : `<b class="bar-time" style="left:${Math.min(99.5, time)}%"></b>`}</div>`,
    title
  );
}

function statusText(u: AccountUnit, v: MonitorView): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const { kind, until } = u.status;
  if (kind === 'out') return until === null ? say('Hết', 'Used up') : say(`Hết, hồi ${when(until, v.now)}`, `Used up, back ${when(until, v.now)}`);
  if (kind === 'low') return say('Sắp hết', 'Almost used up');
  if (kind === 'renewed') return say(`Dùng được, hồi lúc ${when(until!, v.now)}`, `Available, reset ${when(until!, v.now)}`);
  return say('Dùng được', 'Available');
}

function account(u: AccountUnit, v: MonitorView, f: MonitorFormat): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const opened = v.open.has(u.key);
  const { tight, kind } = u.status;
  const aged = kind !== 'out' && tight && v.now - u.readAt >= AGED_MS ? old(v.now - u.readAt, v.en) : '';
  const tone = kind === 'out' ? ' is-danger' : kind === 'low' ? (tight!.usedPct! >= v.dangerPct ? ' is-danger' : ' is-warn') : '';
  const lines = u.active || opened ? `<div class="acct-lines">${[...u.main, ...u.extra].map((l) => limitLine(l, u.readAt, v, f)).join('')}</div>` : '';
  const rename = opened
    ? `<form class="acct-form" data-form="rename-account" data-id="${f.esc(u.account)}">
        <input class="ql-input" name="name" maxlength="${NAME_MAX}" aria-label="${say('Tên tài khoản', 'Account name')}" value="${f.esc(v.book.names[u.account] || '')}" placeholder="${f.esc(plainName(u.group, v.book, v.en))}" />
        <button type="submit" class="btn">${say('Lưu tên', 'Save name')}</button>
      </form>`
    : '';
  return `
    <div class="acct${u.active ? ' is-active' : ''}" data-key="${f.esc(u.key)}">
      <button type="button" class="acct-row" data-action="toggle-open" data-id="${f.esc(u.key)}" aria-expanded="${opened}" title="${f.esc([u.group.label, u.group.account, aged && say(`số ${aged}`, `reading ${aged}`)].filter(Boolean).join(', '))}">
        <span class="acct-name"><strong>${f.esc(accountName(u.group, v.book, v.en))}</strong>${u.pool ? `<span>${f.esc(poolName(u.pool, v.en))}</span>` : ''}</span>
        <span class="acct-status${tone}">${statusText(u, v)}${aged ? `<span class="acct-aged">, ${aged}</span>` : ''}</span>
        <span class="acct-tight">${tight && !u.active ? `<span>${f.esc(windowName(tight, v.en))} </span><strong>${f.pct(tight.usedPct!)}</strong>` : ''}</span>
        ${icon('chevronRight', 12, 'acct-arrow')}
      </button>
      ${lines}${rename}
    </div>`;
}

function limits(v: MonitorView, b: UsageBoard, f: MonitorFormat): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  const { units, silent } = accountUnits(b, v.now, v.warnPct);
  const opened = v.open.has('silent');
  const hint = say('Vạch nhỏ trên thanh là thời gian đã trôi của cửa sổ. Thanh vượt vạch là đang dùng nhanh hơn nhịp.', 'The small tick is how much of the window has passed. A bar beyond the tick is burning faster than time.');
  return `
    <section class="panel mon-limits" data-key="limits">
      <h2 class="mon-title">${icon('activity', 15)}<span>${say('Hạn mức', 'Limits')}</span><span class="mon-hint" tabindex="0" role="note" aria-label="${hint}" title="${hint}">${icon('helpCircle', 13)}</span></h2>
      ${units.map((u) => account(u, v, f)).join('') || `<p class="mon-empty">${say('Chưa nguồn nào có số hạn mức còn hiệu lực.', 'No source has a current limit reading.')}</p>`}
      ${
        silent.length > 0
          ? `<div class="acct" data-key="silent">
              <button type="button" class="acct-row is-quiet" data-action="toggle-open" data-id="silent" aria-expanded="${opened}">
                <span>${silent.length} ${say('nguồn chưa có số mới', 'sources without a new reading')}</span>${icon('chevronRight', 12, 'acct-arrow')}
              </button>
              ${opened ? `<dl class="acct-why">${silent.map((g) => `<div><dt>${f.esc(accountName(g, v.book, v.en))}</dt><dd>${f.esc(g.reason)}</dd></div>`).join('')}</dl>` : ''}
            </div>`
          : ''
      }
    </section>`;
}

function context(v: MonitorView, b: UsageBoard, f: MonitorFormat): string {
  const say = (vi: string, en: string) => (v.en ? en : vi);
  if (!v.shown) return '';
  const { turn } = v.shown;
  const used = turn.input + turn.cacheRead + turn.cacheWrite;
  const limit = turn.contextLimit;
  const whole = Math.max(limit ?? 0, used + turn.output, 1);
  const parts: Array<[string, number, string]> = [
    [say('Đọc cache', 'Cache read'), turn.cacheRead, 'cached'],
    [say('Ghi cache', 'Cache write'), turn.cacheWrite, 'thinking'],
    [say('Vào mới', 'New input'), turn.input, 'input'],
    [say('Ra', 'Output'), turn.output, 'output'],
  ];
  return `
    <section class="panel" data-key="context">
      <h2 class="mon-title">${icon('layers', 15)}<span>${say('Ngữ cảnh phiên', 'Session context')}</span><span class="pill is-accent mon-model" title="${f.esc(turn.model)}">${f.esc(turn.model)}</span>
        <span class="mon-meta">${f.tokens(used)} / ${limit ? `${f.tokens(limit)} (${f.pct((used / limit) * 100)})` : say('chưa rõ trần', 'limit unknown')}</span></h2>
      <div class="ctx-bar">${parts.filter(([, n]) => n > 0).map(([label, n, tone]) => `<i style="width:${((n / whole) * 100).toFixed(2)}%;background:var(--ctx-${tone})" title="${label}: ${f.tokens(n)}"></i>`).join('')}</div>
      <dl class="ctx-list">${parts.map(([label, n, tone]) => `<div><dt><i style="background:var(--ctx-${tone})"></i>${label}</dt><dd>${f.tokens(n)}</dd></div>`).join('')}</dl>
    </section>`;
}

function running(v: MonitorView, b: UsageBoard, f: MonitorFormat): string {
  const rows = b.overview.active.filter((s) => v.now - s.lastTs < 600_000);
  if (rows.length === 0) return '';
  const say = (vi: string, en: string) => (v.en ? en : vi);
  return `
    <section class="panel" data-key="running">
      <h2 class="mon-title">${icon('zap', 15)}<span>${v.en ? 'Running' : 'Đang chạy'}</span></h2>
      <ul class="run-list">${rows
        .map((s) => {
          const key = sessionKey(s);
          return `<li data-key="${f.esc(key)}"><button type="button" class="run-row${v.shown?.key === key ? ' is-shown' : ''}" data-action="pin-session" data-id="${f.esc(key)}" aria-pressed="${v.pinned === key}" title="${v.pinned === key ? say('Bấm lại để về tự động', 'Press again to follow automatically') : say('Bấm để xem ngữ cảnh phiên này', 'Show this session’s context')}">${agentPill(s.agent, s.label, f.esc)}<strong title="${f.esc(s.dir)}">${f.esc(folder(s.dir) || s.session.slice(0, 8))}</strong><span class="run-model">${f.esc(s.model)}</span><time>${ago(v.now - s.lastTs, v.en)}</time></button></li>`;
        })
        .join('')}</ul>
    </section>`;
}

export function renderMonitor(v: MonitorView, f: MonitorFormat): string {
  const b = v.board;
  const pct = b && b.scanning.totalBytes > 0 ? ` ${Math.floor((b.scanning.doneBytes / b.scanning.totalBytes) * 100)}%` : '';
  const reading = `<section class="panel mon-reading" data-key="reading" role="status"><span class="ql-spinner" aria-hidden="true"></span>${v.en ? 'Reading figures' : 'Đang đọc số liệu'}${pct}</section>`;
  const failed = `<section class="panel mon-reading is-late" role="alert">${icon('alertTriangle', 14)}<span>${v.en ? 'Cannot read figures' : 'Không đọc được số liệu'}: ${f.esc(v.error)}. ${v.en ? 'Trying again every 15 seconds.' : 'Tự thử lại mỗi 15 giây.'}</span></section>`;
  if (!b && v.error) return `<div class="mon" data-key="mon">${failed}</div>`;
  if (!b) return `<div class="mon" data-key="mon">${reading}</div>`;
  const ready = b.lastScan || b.scanOff;
  return `
    <div class="mon" data-key="mon">
      ${ready ? tiles(v, b, f) : reading}
      ${limits(v, b, f)}
      <div class="mon-side" data-key="side">${ready ? context(v, b, f) + running(v, b, f) : ''}</div>
    </div>`;
}
