import type { AnomalyCode, UsageStepRecord } from '../shared/types.js';
import type { TurnRow, UsageBoard } from '../system/types.js';
import { agentPill } from './agents.js';
import { clock } from './format.js';
import type { MonitorFormat } from './monitor-view.js';
import { agentSelect, exportMenu, pills, rangePills } from './stats-view.js';

export type TurnsData = Pick<UsageBoard, 'range' | 'agent' | 'agents' | 'totals' | 'turns'>;

export interface TurnsState {
  whole: boolean;
  model: string;
  flag: 'ALL' | AnomalyCode;
  expanded: string | null;
  now: number;
  steps: UsageStepRecord[];
  logged: TurnRow[];
}

const FLAGS: Array<[AnomalyCode, string, string]> = [
  ['LOW_CACHE', 'Cache thấp', 'Low cache'],
  ['HIGH_COST', 'Tốn nhiều', 'High cost'],
  ['HIGH_CONTEXT', 'Ngữ cảnh đầy', 'Context nearly full'],
  ['ERROR', 'Lỗi', 'Errors'],
  ['COMPACTION', 'Đã nén', 'Compacted'],
  ['CANCELED', 'Đã huỷ', 'Cancelled'],
];
const LOG_ONLY: AnomalyCode[] = ['ERROR', 'COMPACTION'];

const speaker = (f: MonitorFormat) => (vi: string, en: string) => (f.en ? en : vi);
const prompt = (t: TurnRow) => t.input + t.cacheRead + t.cacheWrite;
const cacheTone = (pct: number) => (pct >= 80 ? ' is-ok' : pct >= 50 ? '' : pct > 0 ? ' is-warn' : ' is-danger');
const shortModel = (t: TurnRow) => (t.agent === 'claude' ? t.model.replace(/^claude-/, '') : t.model);

export function timingOf(steps: UsageStepRecord[]): (t: TurnRow) => UsageStepRecord | undefined {
  const byId = new Map<string, UsageStepRecord>();
  for (const s of steps) {
    byId.set(s.id, s);
    if (s.source === 'local') byId.set(`${s.sessionId}:${s.stepIndex}`, s);
  }
  return (t) => byId.get(t.id) || (t.agent === 'antigravity' || t.agent === 'agy' ? byId.get(t.id.split(':').slice(1, 3).join(':')) : undefined);
}

function speedText(s: UsageStepRecord | undefined, f: MonitorFormat): string {
  return s && s.tps !== null ? `${s.durationEstimated ? '≈' : ''}${f.count(s.tps)}` : '';
}

function details(t: TurnRow, s: UsageStepRecord | undefined, v: TurnsState, f: MonitorFormat): string {
  const say = speaker(f);
  const none = say('chưa có số', 'no data');
  const flags = FLAGS.filter(([id]) => t.flags.includes(id)).map(([, vi, en]) => say(vi, en));
  const speed = speedText(s, f);
  const rows: Array<[string, string]> = [
    [say('Phiên', 'Session'), f.esc(v.whole ? t.session.slice(0, 8) : t.session)],
    ['Model', f.esc(t.model)],
    [say('Thư mục', 'Folder'), f.esc(t.dir) || say('nhật ký không ghi', 'not in the log')],
    [say('Vào mới', 'New input'), f.count(t.input)],
    [say('Đọc cache', 'Cache read'), f.count(t.cacheRead)],
    [say('Ghi cache', 'Cache write'), f.count(t.cacheWrite)],
    [say('Ra', 'Output'), f.count(t.output)],
    [say('Ngữ cảnh', 'Context'), t.contextLimit ? f.pct((prompt(t) / t.contextLimit) * 100) : say('chưa rõ trần', 'limit unknown')],
    [say('Đỡ nhờ cache', 'Saved by cache'), t.savedUsd === null ? none : f.money(t.savedUsd)],
    [say('Thời lượng', 'Duration'), s && s.durationSec !== null ? `${s.durationEstimated ? '≈' : ''}${s.durationSec} s` : none],
    [say('Tốc độ', 'Speed'), speed ? `${speed} tok/s` : none],
    ...(s && s.ttftMs !== null ? [[say('Chờ chữ đầu', 'First token'), `${f.count(s.ttftMs)} ms`] as [string, string]] : []),
    ...(flags.length > 0 ? [[say('Cần chú ý', 'Attention'), flags.join(', ')] as [string, string]] : []),
    ...(s?.errorMessage ? [[say('Lỗi', 'Error'), f.esc(s.errorMessage)] as [string, string]] : []),
  ];
  return `<dl class="turn-more">${rows.map(([k, value]) => `<div><dt>${k}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

export function renderTurns(b: TurnsData, v: TurnsState, f: MonitorFormat): string {
  const say = speaker(f);
  const label = (id: string) => b.agents.find((a) => a.id === id)?.label || id;
  const source = LOG_ONLY.includes(v.flag as AnomalyCode) ? v.logged.filter((t) => !b.agent || t.agent === b.agent) : b.turns;
  const models = [...new Set([...source.map((t) => t.model), ...(v.model ? [v.model] : [])])].sort();
  const rows = source.filter((t) => (v.flag === 'ALL' || t.flags.includes(v.flag)) && (!v.model || t.model === v.model));
  const timing = timingOf(v.steps);
  const known = [...b.turns, ...v.logged];
  const flags = FLAGS.filter(([id]) => id === 'LOW_CACHE' || id === 'HIGH_COST' || id === v.flag || known.some((t) => t.flags.includes(id)));
  const today = clock(v.now).slice(6);
  const has = {
    speed: rows.some((t) => speedText(timing(t), f)),
    cost: rows.some((t) => t.costUsd !== null),
    cache: rows.some((t) => prompt(t) > 0),
  };
  const columns: Array<{ id: string; name: string; show: boolean; cell(t: TurnRow): string }> = [
    { id: 'agent', name: 'Agent', show: true, cell: (t) => agentPill(t.agent, label(t.agent), f.esc) },
    { id: 'time', name: say('Giờ', 'Time'), show: true, cell: (t) => (clock(t.ts).slice(6) === today ? clock(t.ts).slice(0, 5) : `${clock(t.ts).slice(0, 5)} <span>${clock(t.ts).slice(6)}</span>`) },
    { id: 'model', name: 'Model', show: true, cell: (t) => `<span title="${f.esc(t.model)}">${f.esc(shortModel(t))}</span>` },
    { id: 'ctx', name: say('Ngữ cảnh', 'Context'), show: true, cell: (t) => f.tokens(prompt(t)) },
    { id: 'out', name: say('Ra', 'Output'), show: true, cell: (t) => f.tokens(t.output) },
    {
      id: 'cache',
      name: 'Cache',
      show: has.cache,
      cell: (t) => {
        if (prompt(t) === 0) return '—';
        const pct = (t.cacheRead / prompt(t)) * 100;
        return `<span class="turn-cache${cacheTone(pct)}">${f.count(Math.floor(pct))}%</span>`;
      },
    },
    { id: 'speed', name: 'tok/s', show: has.speed, cell: (t) => speedText(timing(t), f) || '—' },
    { id: 'cost', name: say('Tiền', 'Cost'), show: has.cost, cell: (t) => (t.costUsd === null ? `<span class="turn-none">${say('chưa có giá', 'no price')}</span>` : `<strong>${f.money(t.costUsd)}</strong>`) },
  ];
  const shown = columns.filter((c) => c.show);
  const row = (t: TurnRow, i: number) => {
    const open = v.expanded === t.id;
    const id = f.esc(t.id);
    return `<tr class="turn${i % 2 ? ' is-odd' : ''}${open ? ' is-open' : ''}" data-key="${id}" data-action="toggle-step" data-step-id="${id}" tabindex="0" aria-expanded="${open}">${shown.map((c) => `<td class="t-${c.id}">${c.cell(t)}</td>`).join('')}</tr>${open ? `<tr class="turn-open" data-key="${id}|more"><td colspan="${shown.length}">${details(t, timing(t), v, f)}</td></tr>` : ''}`;
  };
  const note = LOG_ONLY.includes(v.flag as AnomalyCode) && v.whole
    ? say('Lỗi và điểm nén chỉ có ở nhật ký Antigravity và API qua proxy.', 'Errors and compactions are only recorded by Antigravity and proxied API.')
    : say(`${f.count(rows.length)} trong ${f.count(b.turns.length)} lượt mới nhất; cả kỳ có ${f.count(b.totals.turns)} lượt.`, `${f.count(rows.length)} of the latest ${f.count(b.turns.length)} turns; ${f.count(b.totals.turns)} in the whole range.`);
  return `
    <div class="mon" data-key="turns">
      <section class="panel turns">
        <div class="filters">${rangePills(b.range, v.whole, f)}</div>
        <div class="filters">
          ${agentSelect(b, f)}
          <select id="ql-model-filter" class="chip-select${v.model ? ' is-active' : ''}" aria-label="Model">
            <option value="">${say('Mọi model', 'All models')}</option>
            ${models.map((m) => `<option value="${f.esc(m)}"${m === v.model ? ' selected' : ''}>${f.esc(m)}</option>`).join('')}
          </select>
          ${exportMenu(f)}
        </div>
        <div class="filters">
          ${pills(say('Lọc lượt', 'Filter turns'), 'set-anomaly', 'anomaly', v.flag, [['ALL', say('Mọi lượt', 'All turns')], ...flags.map(([id, vi, en]) => [id, say(vi, en)] as [string, string])], f)}
        </div>
        ${
          rows.length === 0
            ? `<p class="mon-empty">${say('Không có lượt nào khớp bộ lọc.', 'No turns match the filters.')}</p>`
            : `<table class="turn-table"><thead><tr>${shown.map((c) => `<th scope="col" class="t-${c.id}">${c.name}</th>`).join('')}</tr></thead><tbody>${rows.map(row).join('')}</tbody></table>`
        }
        <p class="note">${note}</p>
      </section>
    </div>`;
}
