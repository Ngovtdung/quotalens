import type { DashboardPayload } from '../shared/types.js';
import { buildMarkdownReport, csvCell, fmtMoney, fmtTokens } from '../server/report-export.js';
import type { UsageBoard, UsageTotals } from './types.js';

const RANGE_NAMES: Record<UsageBoard['range'], string> = {
  today: 'hôm nay',
  '7d': '7 ngày',
  '14d': '14 ngày',
  '30d': '30 ngày',
  all: '32 ngày',
};

function costText(u: UsageTotals, payload: DashboardPayload): string {
  if (u.turns === 0) return '—';
  if (u.costUsd === null) return 'chưa có giá';
  return fmtMoney(u.costUsd, payload) + (u.unpricedTurns > 0 ? ` (thiếu ${u.unpricedTurns} lượt chưa có giá)` : '');
}

export function usageMarkdown(board: UsageBoard, payload: DashboardPayload): string {
  const label = (id: string) => board.agents.find((a) => a.id === id)?.label || id;
  const table = (name: string, rows: Array<UsageTotals & { label: string; sub?: string }>) => [
    `| ${name} | Lượt | Token | Vào | Cache đọc | Cache ghi | Ra | Quy đổi |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(
      (r) =>
        `| ${[r.label, r.sub].filter(Boolean).join(' · ').replace(/[|\r\n]/g, ' ')} | ${r.turns} | ${fmtTokens(r.tokens)} | ${fmtTokens(r.input)} | ${fmtTokens(r.cacheRead)} | ${fmtTokens(r.cacheWrite)} | ${fmtTokens(r.output)} | ${costText(r, payload)} |`
    ),
    '',
  ];
  const rest = buildMarkdownReport({ ...payload, models: [] });
  const pools = rest.indexOf('## Antigravity Quota Pools');
  const apis = rest.indexOf('## Attached External APIs');
  const tail = pools >= 0 ? pools : apis;
  return [
    `# QuotaLens toàn máy (${RANGE_NAMES[board.range]}, ${board.agent ? label(board.agent) : 'mọi agent'})`,
    `Lập lúc: ${new Date(board.generatedAt).toISOString()}`,
    '',
    'Chi phí quy đổi theo giá API công bố, gói thuê bao không bị trừ số tiền này.',
    '',
    ...table('Khoảng này', [{ ...board.totals, label: 'Tổng' }]),
    ...table('Model', board.models.slice(0, 15)),
    ...(tail >= 0 ? ['Hạn mức Antigravity dưới đây là ước tính từ mức trần đoán trước.', '', rest.slice(tail)] : []),
  ].join('\n');
}

export function usageCsv(board: UsageBoard): string {
  const header = 'timestamp,agent,session_id,model,input_tokens,cache_read_tokens,cache_write_tokens,output_tokens,total_tokens,cost_usd,flags';
  const rows = board.turns.map((t) =>
    [new Date(t.ts).toISOString(), t.agent, t.session, t.model, t.input, t.cacheRead, t.cacheWrite, t.output, t.tokens, t.costUsd ?? '', t.flags.join('|')]
      .map(csvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

export function usageJson(board: UsageBoard, payload: DashboardPayload): string {
  const { kpis, dailySeries, heatmap90d, models, sessions, recentSteps, latestSession, ...rest } = payload;
  return JSON.stringify({ ...rest, usage: board }, null, 2);
}

export function usageSummary(board: UsageBoard, payload: DashboardPayload): string {
  const { today, week } = board.overview;
  return `QuotaLens toàn máy: hôm nay ${fmtTokens(today.tokens)} token, ${today.turns} lượt, quy đổi ${costText(today, payload)}; 7 ngày ${fmtTokens(week.tokens)} token, ${week.turns} lượt, quy đổi ${costText(week, payload)}.`;
}
