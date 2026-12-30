import type { DashboardPayload, UsageStepRecord } from '../shared/types.js';
import type { GroupRow, TurnRow, UsageCell, UsageTotals } from '../system/types.js';
import type { StatsData } from './stats-view.js';

const agentOf = (s: UsageStepRecord) => (s.source === 'proxy' ? 'api' : s.client === 'antigravity-cli' ? 'agy' : 'antigravity');

const turnOf = (s: UsageStepRecord): TurnRow => ({
  id: s.id,
  agent: agentOf(s),
  ts: s.createdAtMs,
  session: s.sessionTitle,
  dir: '',
  model: s.modelId,
  input: s.inputTokens,
  cacheRead: s.cacheReadTokens,
  cacheWrite: 0,
  output: s.outputTokens,
  tokens: s.totalTokens,
  costUsd: s.costUsd,
  savedUsd: s.cacheSavingsUsd,
  contextLimit: s.contextLimit,
  flags: s.anomalies,
});

interface Counted {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  cacheSavingsUsd: number;
}

const totalsOf = (c: Counted, turns: number, unpricedTurns: number, lastTs = 0): UsageTotals => ({
  turns,
  input: c.inputTokens,
  cacheRead: c.cacheReadTokens,
  cacheWrite: 0,
  output: c.outputTokens,
  tokens: c.totalTokens,
  costUsd: turns > 0 && unpricedTurns >= turns ? null : c.costUsd,
  savedUsd: turns > 0 && unpricedTurns >= turns ? null : c.cacheSavingsUsd,
  unpricedTurns,
  lastTs,
});

const cellOf = (key: string, c: { totalTokens: number; costUsd: number; steps: number }): UsageCell => ({
  key,
  agent: 'antigravity',
  turns: c.steps,
  tokens: c.totalTokens,
  costUsd: c.costUsd,
  unpricedTurns: 0,
});

function daysOf(cells: DashboardPayload['heatmap90d'], until: Date): string[] {
  const first = cells[0]?.date;
  const pad = (n: number) => String(n).padStart(2, '0');
  const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const last = key(until);
  const days: string[] = [];
  for (const d = new Date(`${first ?? last}T12:00:00`); key(d) <= last; d.setDate(d.getDate() + 1)) days.push(key(d));
  return days;
}

export function dashBoard(d: DashboardPayload): StatsData & { turns: TurnRow[] } {
  const models = d.models.map((m): GroupRow => ({ key: m.modelId, label: m.modelId, sub: '', ...totalsOf(m, m.steps, m.unresolvedSteps) }));
  const sessions = d.sessions.map((s): GroupRow => ({ key: s.sessionId, label: s.title, sub: s.client, ...totalsOf(s, s.stepCount, s.unresolvedCostSteps, s.lastAtMs) }));
  const unpriced = models.reduce((n, m) => n + m.unpricedTurns, 0);
  return {
    range: d.range,
    agent: '',
    agents: [],
    totals: totalsOf(d.kpis, d.kpis.totalSteps, unpriced),
    keys: d.dailySeries.map((x) => x.date),
    series: d.dailySeries.map((x) => cellOf(x.date, x)),
    heat: { days: daysOf(d.heatmap90d, new Date(d.generatedAt)), cells: d.heatmap90d.map((x) => cellOf(x.date, x)) },
    models,
    sessions,
    folders: [],
    hidden: { models: 0, sessions: 0, folders: 0 },
    turns: d.recentSteps.map(turnOf),
  };
}
