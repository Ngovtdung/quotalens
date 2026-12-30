import type { DashboardPayload } from '../shared/types.js';

export function fmtMoney(usd: number, payload: DashboardPayload): string {
  const cur = payload.settings.currency;
  const rate = payload.settings.fxRates[cur] || 1;
  const val = usd * rate;
  if (cur === 'VND' || cur === 'JPY') {
    return `${Math.round(val).toLocaleString('en-US')} ${cur}`;
  }
  return `${cur === 'USD' ? '$' : ''}${val.toFixed(cur === 'USD' ? 4 : 2)}${cur === 'USD' ? '' : ` ${cur}`}`;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function buildMarkdownReport(payload: DashboardPayload): string {
  const lines: string[] = [];
  lines.push(`# QuotaLens Usage & API Report (${payload.range})`);
  lines.push(`Generated: ${payload.generatedAt}`);
  lines.push('');
  lines.push('## Summary');
  lines.push(`- Total tokens: **${fmtTokens(payload.kpis.totalTokens)}** (In: ${fmtTokens(payload.kpis.inputTokens)} | Cache: ${fmtTokens(payload.kpis.cacheReadTokens)} | Out: ${fmtTokens(payload.kpis.outputTokens)})`);
  lines.push(`- Cache hit rate: **${payload.kpis.cacheHitRate !== null ? `${(payload.kpis.cacheHitRate * 100).toFixed(1)}%` : 'N/A'}**`);
  lines.push(`- Estimated equivalent cost: **${fmtMoney(payload.kpis.costUsd, payload)}** (Cache saved: ${fmtMoney(payload.kpis.cacheSavingsUsd, payload)})`);
  lines.push(`- Steps: **${payload.kpis.totalSteps}** (Errors: ${payload.kpis.errorSteps}, Compactions: ${payload.kpis.compactions})`);
  lines.push('');

  if (payload.quotaPools.length > 0) {
    lines.push('## Antigravity Quota Pools');
    lines.push('| Pool | Used % | Remaining % | Est. Cost | Pace Delta | Reset |');
    lines.push('| --- | ---: | ---: | ---: | ---: | --- |');
    for (const p of payload.quotaPools) {
      lines.push(
        `| ${p.label} | ${p.usedPct}% | ${p.remainingPct}% | ${fmtMoney(p.usedUsd, payload)} | ${p.paceDeltaPct >= 0 ? '+' : ''}${p.paceDeltaPct}% | ${p.windowResetIso} |`
      );
    }
    lines.push('');
  }

  if (payload.providers.length > 0) {
    lines.push('## Attached External APIs');
    lines.push('| Provider | Kind | Status | Balance / Info | Proxy Calls Today |');
    lines.push('| --- | --- | --- | --- | ---: |');
    for (const p of payload.providers) {
      const bal =
        typeof p.sync.balanceRaw === 'number' && p.sync.balanceCurrency
          ? `${p.sync.balanceRaw.toFixed(2)} ${p.sync.balanceCurrency}`
          : p.sync.message;
      lines.push(`| ${p.name} | ${p.kind} | ${p.sync.status} | ${bal} | ${p.proxyStats.requestsToday} |`);
    }
    lines.push('');
  }

  if (payload.models.length > 0) {
    lines.push('## Top Models');
    lines.push('| Model | Steps | Total Tokens | Cache Hit | Mean TPS | Est. Cost |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const m of payload.models.slice(0, 15)) {
      lines.push(
        `| ${m.modelShort} | ${m.steps} | ${fmtTokens(m.totalTokens)} | ${m.cacheHitRate !== null ? `${(m.cacheHitRate * 100).toFixed(1)}%` : '—'} | ${m.meanTps !== null ? `${m.meanTps} tok/s` : '—'} | ${fmtMoney(m.costUsd, payload)} |`
      );
    }
  }

  return lines.join('\n');
}

export function csvCell(v: unknown): string {
  const raw = v === null || v === undefined ? '' : String(v);
  const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildStepsCsvReport(payload: DashboardPayload): string {
  const header = [
    'timestamp',
    'source',
    'client',
    'session_id',
    'model',
    'family',
    'status',
    'input_tokens',
    'cache_read_tokens',
    'output_tokens',
    'total_tokens',
    'cache_hit_rate',
    'duration_sec',
    'tps',
    'cost_usd',
    'anomalies',
  ];
  const rows = [header.join(',')];
  for (const s of payload.recentSteps) {
    rows.push(
      [
        s.createdAt,
        s.source,
        s.client,
        s.sessionId,
        s.modelId,
        s.family,
        s.status,
        s.inputTokens,
        s.cacheReadTokens,
        s.outputTokens,
        s.totalTokens,
        s.cacheHitRate ?? '',
        s.durationSec ?? '',
        s.tps ?? '',
        s.costUsd ?? '',
        s.anomalies.join('|'),
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return rows.join('\n');
}

export function buildConciseModelSummary(payload: DashboardPayload): string {
  const parts: string[] = [];
  parts.push(
    `QuotaLens (${payload.range}): ${fmtTokens(payload.kpis.totalTokens)} tokens (${payload.kpis.totalSteps} steps), est. ${fmtMoney(payload.kpis.costUsd, payload)}, today ${fmtMoney(payload.kpis.todayCostUsd, payload)}.`
  );
  if (payload.kpis.cacheHitRate !== null) {
    parts.push(`Cache hit ${(payload.kpis.cacheHitRate * 100).toFixed(1)}% (saved ${fmtMoney(payload.kpis.cacheSavingsUsd, payload)}).`);
  }
  if (payload.quotaPools.length > 0) {
    const poolStr = payload.quotaPools
      .map((p) => `${p.label}: ${p.usedPct}% used (${p.remainingPct}% rem)`)
      .join('; ');
    parts.push(`Pools: ${poolStr}.`);
  }
  if (payload.providers.length > 0) {
    const provStr = payload.providers
      .map((p) => `${p.name} [${p.sync.status}: ${p.sync.message}]`)
      .join('; ');
    parts.push(`Attached APIs (${payload.providers.length}): ${provStr}.`);
  } else {
    parts.push('Attached APIs: none configured yet (open the API & Proxy tab to add keys securely).');
  }
  if (payload.alerts.length > 0) {
    parts.push(`Alerts (${payload.alerts.length}): ${payload.alerts.map((a) => a.title).join(' | ')}.`);
  }
  return parts.join(' ');
}
