import { PLAN_PRESETS } from '../shared/pricing-catalog.js';
import type {
  DailyBucket,
  DashboardPayload,
  ModelAggregate,
  ProviderPublicConfig,
  ProxyRuntimeStatus,
  QuotaPoolStatus,
  RangeId,
  SessionSummary,
  SourceFilter,
  UsageStepRecord,
  UserSettings,
} from '../shared/types.js';
import { computeWeightedMeanTps, parseIsoMs, toLocalDateKey } from './metrics.js';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const SECURITY_POSTURE: DashboardPayload['securityPosture'] = [
  {
    label: 'Zero CDP / Electron Injection',
    status: 'enforced',
    detail: 'Never enables --remote-debugging-port, never edits IDE shortcuts/argv.json, never injects scripts into Electron windows.',
  },
  {
    label: 'Read-Only Documented Transcripts',
    status: 'enforced',
    detail: 'Reads only documented local transcript.jsonl files with size caps; never calls undocumented host RPCs or modifies session DBs.',
  },
  {
    label: 'Zero-Leak App-Only Secret Vault',
    status: 'enforced',
    detail: 'API keys are encrypted at rest (AES-256-GCM) and managed solely via app-only MCP tools; the LLM model never receives raw keys.',
  },
  {
    label: 'Opt-In Loopback Proxy Only',
    status: 'enforced',
    detail: 'Metering proxy is OFF by default, binds strictly to 127.0.0.1 with Host-header validation, and never logs prompt/response bodies.',
  },
];

export function resolvePlanBudgets(settings: UserSettings): {
  gemini5hBudgetUsd: number;
  geminiWeeklyBudgetUsd: number;
  thirdParty5hBudgetUsd: number;
  thirdPartyWeeklyBudgetUsd: number;
  supports5hWindow: boolean;
} {
  if (settings.planPreset === 'custom') {
    return {
      ...settings.customBudgets,
      supports5hWindow: true,
    };
  }
  const preset = PLAN_PRESETS.find((p) => p.id === settings.planPreset) ?? PLAN_PRESETS[2];
  return {
    gemini5hBudgetUsd: preset.gemini5hBudgetUsd,
    geminiWeeklyBudgetUsd: preset.geminiWeeklyBudgetUsd,
    thirdParty5hBudgetUsd: preset.thirdParty5hBudgetUsd,
    thirdPartyWeeklyBudgetUsd: preset.thirdPartyWeeklyBudgetUsd,
    supports5hWindow: preset.supports5hWindow,
  };
}

function buildSinglePool(params: {
  id: QuotaPoolStatus['id'];
  label: string;
  family: 'Gemini' | 'Claude & GPT';
  windowType: '5h' | 'weekly';
  windowHours: number;
  budgetUsd: number;
  localSteps: UsageStepRecord[];
  settings: UserSettings;
  nowMs: number;
}): QuotaPoolStatus {
  const { id, label, family, windowType, windowHours, budgetUsd, localSteps, settings, nowMs } = params;
  const windowMs = windowHours * HOUR_MS;
  const cal = settings.calibrations?.[id];
  const calResetMs = cal ? parseIsoMs(cal.resetAtIso) : 0;
  const hasActiveCal = Boolean(cal && calResetMs > nowMs && calResetMs <= nowMs + windowMs + DAY_MS);

  let windowStartMs: number;
  let windowResetMs: number;

  if (hasActiveCal) {
    windowResetMs = calResetMs;
    windowStartMs = calResetMs - windowMs;
  } else {
    // Rolling window anchored on earliest step in last windowHours, or ending now
    const rollingStart = nowMs - windowMs;
    const inRolling = localSteps.filter((s) => s.createdAtMs >= rollingStart);
    if (inRolling.length > 0) {
      windowStartMs = inRolling[0].createdAtMs;
      windowResetMs = windowStartMs + windowMs;
    } else {
      windowStartMs = rollingStart;
      windowResetMs = nowMs + windowMs;
    }
  }

  const familySteps = localSteps.filter((s) => {
    const matchesFamily =
      family === 'Gemini'
        ? s.family === 'Gemini'
        : s.family === 'Claude' || s.family === 'GPT';
    return matchesFamily && s.createdAtMs >= windowStartMs && s.createdAtMs <= nowMs;
  });

  let usedUsd = 0;
  let tokensUsed = 0;
  for (const s of familySteps) {
    usedUsd += s.costUsd ?? 0;
    tokensUsed += s.totalTokens;
  }

  const elapsedMs = Math.max(0, Math.min(windowMs, nowMs - windowStartMs));
  const elapsedPct = +((elapsedMs / windowMs) * 100).toFixed(1);
  const effectiveElapsedHrs = Math.max(elapsedMs / HOUR_MS, 0.25);

  let usedPct: number;
  let remainingPct: number;
  let calibrated = false;
  let calibrationNote: string | undefined;

  if (hasActiveCal && cal) {
    calibrated = true;
    const deltaCostUsd = Math.max(0, usedUsd - cal.calibratedCostUsd);
    const baseUsedPct = 100 - cal.remainingPct;
    const deltaPct = budgetUsd > 0 ? (deltaCostUsd / budgetUsd) * 100 : 0;
    usedPct = +Math.min(100, Math.max(0, baseUsedPct + deltaPct)).toFixed(1);
    remainingPct = +Math.max(0, 100 - usedPct).toFixed(1);
    calibrationNote = `Calibrated ${cal.remainingPct}% rem`;
  } else {
    usedPct = budgetUsd > 0 ? +Math.min(150, (usedUsd / budgetUsd) * 100).toFixed(1) : 0;
    remainingPct = +Math.max(0, 100 - usedPct).toFixed(1);
  }

  // Burn rate based on recent 2h activity (for 5h) or 24h activity (for weekly), fallback to elapsed
  const recentLookbackHrs = windowType === '5h' ? Math.min(2, effectiveElapsedHrs) : Math.min(24, effectiveElapsedHrs);
  const recentCutoff = nowMs - recentLookbackHrs * HOUR_MS;
  const recentCostUsd = familySteps
    .filter((s) => s.createdAtMs >= recentCutoff)
    .reduce((acc, s) => acc + (s.costUsd ?? 0), 0);
  const burnRateUsdPerHr = recentCostUsd > 0 ? +(recentCostUsd / recentLookbackHrs).toFixed(4) : +(usedUsd / effectiveElapsedHrs).toFixed(4);
  const burnRatePctPerHr = budgetUsd > 0 ? +((burnRateUsdPerHr / budgetUsd) * 100).toFixed(2) : 0;

  const etaDepletionHours =
    burnRatePctPerHr > 0.05 && remainingPct > 0
      ? +(remainingPct / burnRatePctPerHr).toFixed(2)
      : null;

  const paceDeltaPct = +(usedPct - elapsedPct).toFixed(1);
  let paceStatus: QuotaPoolStatus['paceStatus'] = 'calm';
  if (usedPct >= settings.alertCriticalPct) {
    paceStatus = 'critical';
  } else if (usedPct >= settings.alertWarnPct || paceDeltaPct >= 18) {
    paceStatus = 'fast';
  } else if (paceDeltaPct >= -8) {
    paceStatus = 'on_pace';
  }

  return {
    id,
    label,
    family,
    windowType,
    windowHours,
    windowStartIso: new Date(windowStartMs).toISOString(),
    windowResetIso: new Date(windowResetMs).toISOString(),
    elapsedPct,
    usedUsd: +usedUsd.toFixed(4),
    budgetUsd,
    usedPct,
    remainingPct,
    tokensUsed,
    stepCount: familySteps.length,
    burnRateUsdPerHr,
    burnRatePctPerHr,
    paceDeltaPct,
    paceStatus,
    etaDepletionHours,
    calibrated,
    ...(calibrationNote ? { calibrationNote } : {}),
  };
}

export function computeQuotaPools(
  localSteps: UsageStepRecord[],
  settings: UserSettings,
  nowMs = Date.now()
): QuotaPoolStatus[] {
  const budgets = resolvePlanBudgets(settings);
  const pools: QuotaPoolStatus[] = [];

  if (budgets.supports5hWindow && budgets.gemini5hBudgetUsd > 0) {
    pools.push(
      buildSinglePool({
        id: 'gemini_5h',
        label: 'Gemini Pool (5h)',
        family: 'Gemini',
        windowType: '5h',
        windowHours: 5,
        budgetUsd: budgets.gemini5hBudgetUsd,
        localSteps,
        settings,
        nowMs,
      })
    );
  }

  if (budgets.geminiWeeklyBudgetUsd > 0) {
    pools.push(
      buildSinglePool({
        id: 'gemini_weekly',
        label: 'Gemini Pool (7d)',
        family: 'Gemini',
        windowType: 'weekly',
        windowHours: 168,
        budgetUsd: budgets.geminiWeeklyBudgetUsd,
        localSteps,
        settings,
        nowMs,
      })
    );
  }

  const has3pSteps = localSteps.some((s) => s.family === 'Claude' || s.family === 'GPT');
  if (budgets.thirdParty5hBudgetUsd > 0 && (budgets.supports5hWindow || has3pSteps)) {
    pools.push(
      buildSinglePool({
        id: 'third_party_5h',
        label: 'Claude & GPT Pool (5h)',
        family: 'Claude & GPT',
        windowType: '5h',
        windowHours: 5,
        budgetUsd: budgets.thirdParty5hBudgetUsd,
        localSteps,
        settings,
        nowMs,
      })
    );
  }

  if (budgets.thirdPartyWeeklyBudgetUsd > 0 && (has3pSteps || budgets.thirdPartyWeeklyBudgetUsd > 0)) {
    pools.push(
      buildSinglePool({
        id: 'third_party_weekly',
        label: 'Claude & GPT Pool (7d)',
        family: 'Claude & GPT',
        windowType: 'weekly',
        windowHours: 168,
        budgetUsd: budgets.thirdPartyWeeklyBudgetUsd,
        localSteps,
        settings,
        nowMs,
      })
    );
  }

  return pools;
}

export function getRangeCutoffMs(range: RangeId, nowMs = Date.now()): number {
  const now = new Date(nowMs);
  if (range === 'today') {
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return startOfDay;
  }
  if (range === '7d') return nowMs - 7 * DAY_MS;
  if (range === '14d') return nowMs - 14 * DAY_MS;
  if (range === '30d') return nowMs - 30 * DAY_MS;
  return 0;
}

/**
 * When Antigravity routes through QuotaLens's local metering proxy, the same LLM turn is recorded
 * both in Antigravity's transcript.jsonl (source: 'local') and proxy-usage.jsonl (source: 'proxy').
 * Match 1-to-1 within ±120s by exact outputTokens and close totalTokens so we never double-count
 * tokens/cost or falsely charge external API calls against local subscription quota pools.
 */
export function deduplicateLocalProxyOverlap(
  localSteps: UsageStepRecord[],
  proxySteps: UsageStepRecord[]
): UsageStepRecord[] {
  if (localSteps.length === 0 || proxySteps.length === 0) return localSteps;
  const matchedProxy = new Uint8Array(proxySteps.length);
  const pureLocal: UsageStepRecord[] = [];

  for (const l of localSteps) {
    let isOverlap = false;
    if (l.outputTokens > 0) {
      let bestIdx = -1;
      let bestDelta = Infinity;
      for (let i = 0; i < proxySteps.length; i++) {
        if (matchedProxy[i]) continue;
        const p = proxySteps[i];
        if (p.outputTokens !== l.outputTokens) continue;
        const dt = Math.abs(l.createdAtMs - p.createdAtMs);
        if (dt > 120_000) continue;
        const maxTok = Math.max(l.totalTokens, p.totalTokens);
        const tokTol = Math.max(2000, Math.round(maxTok * 0.05));
        if (Math.abs(l.totalTokens - p.totalTokens) > tokTol) continue;
        if (dt < bestDelta) {
          bestDelta = dt;
          bestIdx = i;
        }
      }
      if (bestIdx !== -1) {
        matchedProxy[bestIdx] = 1;
        isOverlap = true;
      }
    }
    if (!isOverlap) pureLocal.push(l);
  }

  return pureLocal;
}

export function buildDashboardPayload(params: {
  localSteps: UsageStepRecord[];
  proxySteps: UsageStepRecord[];
  providers: ProviderPublicConfig[];
  proxy: ProxyRuntimeStatus;
  settings: UserSettings;
  scanMeta: { scannedDirs: string[]; transcriptFiles: number; scanDurationMs: number };
  range?: RangeId;
  sourceFilter?: SourceFilter;
  nowMs?: number;
}): DashboardPayload {
  const {
    localSteps,
    proxySteps,
    providers,
    proxy,
    settings,
    scanMeta,
    range = '7d',
    sourceFilter = 'all',
    nowMs = Date.now(),
  } = params;

  const pureLocalSteps = deduplicateLocalProxyOverlap(localSteps, proxySteps);
  const combinedAll = [...pureLocalSteps, ...proxySteps].sort((a, b) => a.createdAtMs - b.createdAtMs);
  const sourceSteps =
    sourceFilter === 'local'
      ? pureLocalSteps
      : sourceFilter === 'proxy'
        ? proxySteps
        : combinedAll;

  const cutoffMs = getRangeCutoffMs(range, nowMs);
  const filteredSteps = sourceSteps.filter((s) => s.createdAtMs >= cutoffMs);

  const todayCutoffMs = getRangeCutoffMs('today', nowMs);
  let todayCostUsd = 0;
  let todayTokens = 0;
  for (const s of sourceSteps) {
    if (s.createdAtMs >= todayCutoffMs) {
      todayCostUsd += s.costUsd ?? 0;
      todayTokens += s.totalTokens;
    }
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let cacheSavingsUsd = 0;
  let errorSteps = 0;
  let compactions = 0;
  const activeSessionIds = new Set<string>();

  for (const s of filteredSteps) {
    inputTokens += s.inputTokens;
    cacheReadTokens += s.cacheReadTokens;
    outputTokens += s.outputTokens;
    costUsd += s.costUsd ?? 0;
    cacheSavingsUsd += s.cacheSavingsUsd ?? 0;
    if (s.status === 'ERROR') errorSteps++;
    if (s.isCompaction) compactions++;
    activeSessionIds.add(s.sessionId);
  }

  const totalContext = inputTokens + cacheReadTokens;
  const cacheHitRate = totalContext > 0 ? +(cacheReadTokens / totalContext).toFixed(4) : null;
  const meanTps = computeWeightedMeanTps(filteredSteps);

  // Continuous trend series (hourly for 'today', continuous daily for 7d/14d/30d and <=90d 'all')
  const makeEmptyBucket = (key: string): DailyBucket => ({
    date: key,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    cacheSavingsUsd: 0,
    steps: 0,
    localSteps: 0,
    proxySteps: 0,
  });

  const toLocalHourKey = (ms: number): string => {
    const dt = new Date(ms);
    const h = String(dt.getHours()).padStart(2, '0');
    return `${toLocalDateKey(ms)} ${h}:00`;
  };

  const dailyMap = new Map<string, DailyBucket>();
  if (range === 'today') {
    const nowDt = new Date(nowMs);
    const startOfDay = new Date(nowDt.getFullYear(), nowDt.getMonth(), nowDt.getDate()).getTime();
    const maxHour = Math.min(23, Math.max(5, nowDt.getHours()));
    for (let h = 0; h <= maxHour; h++) {
      const key = `${toLocalDateKey(startOfDay)} ${String(h).padStart(2, '0')}:00`;
      dailyMap.set(key, makeEmptyBucket(key));
    }
  } else if (range === '7d' || range === '14d' || range === '30d') {
    const days = range === '7d' ? 7 : range === '14d' ? 14 : 30;
    const todayDt = new Date(nowMs);
    todayDt.setHours(0, 0, 0, 0);
    for (let offset = days - 1; offset >= 0; offset--) {
      const d = new Date(todayDt.getTime() - offset * DAY_MS);
      const key = toLocalDateKey(d.getTime());
      dailyMap.set(key, makeEmptyBucket(key));
    }
  }

  for (const s of filteredSteps) {
    const key = range === 'today' ? toLocalHourKey(s.createdAtMs) : toLocalDateKey(s.createdAtMs);
    let bucket = dailyMap.get(key);
    if (!bucket) {
      bucket = makeEmptyBucket(key);
      dailyMap.set(key, bucket);
    }
    bucket.inputTokens += s.inputTokens;
    bucket.cacheReadTokens += s.cacheReadTokens;
    bucket.outputTokens += s.outputTokens;
    bucket.totalTokens += s.totalTokens;
    bucket.costUsd = +(bucket.costUsd + (s.costUsd ?? 0)).toFixed(6);
    bucket.cacheSavingsUsd = +(bucket.cacheSavingsUsd + (s.cacheSavingsUsd ?? 0)).toFixed(6);
    bucket.steps++;
    if (s.source === 'local') bucket.localSteps++;
    else bucket.proxySteps++;
  }

  // For 'all', fill missing intermediate calendar days when span <= 90 days for smooth spacing
  if (range === 'all' && dailyMap.size >= 2) {
    const sortedKeys = [...dailyMap.keys()].sort();
    const firstMs = Date.parse(`${sortedKeys[0]}T00:00:00`);
    const lastMs = Date.parse(`${sortedKeys[sortedKeys.length - 1]}T00:00:00`);
    const spanDays = Math.round((lastMs - firstMs) / DAY_MS);
    if (Number.isFinite(spanDays) && spanDays > 0 && spanDays <= 90) {
      for (let i = 0; i <= spanDays; i++) {
        const key = toLocalDateKey(firstMs + i * DAY_MS);
        if (!dailyMap.has(key)) dailyMap.set(key, makeEmptyBucket(key));
      }
    }
  }

  const dailySeries = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  // 90-day heatmap (always spans last 90 days across sourceSteps)
  const heatmapCutoff = nowMs - 90 * DAY_MS;
  const heatMap = new Map<string, { date: string; totalTokens: number; costUsd: number; steps: number }>();
  for (const s of sourceSteps) {
    if (s.createdAtMs < heatmapCutoff) continue;
    const key = toLocalDateKey(s.createdAtMs);
    let cell = heatMap.get(key);
    if (!cell) {
      cell = { date: key, totalTokens: 0, costUsd: 0, steps: 0 };
      heatMap.set(key, cell);
    }
    cell.totalTokens += s.totalTokens;
    cell.costUsd = +(cell.costUsd + (s.costUsd ?? 0)).toFixed(4);
    cell.steps++;
  }
  const heatmap90d = [...heatMap.values()].sort((a, b) => a.date.localeCompare(b.date));

  // Model leaderboard
  const modelMap = new Map<string, { agg: ModelAggregate; steps: UsageStepRecord[] }>();
  for (const s of filteredSteps) {
    const key = s.modelId;
    let entry = modelMap.get(key);
    if (!entry) {
      entry = {
        agg: {
          modelId: s.modelId,
          modelShort: s.modelShort,
          family: s.family,
          steps: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cacheHitRate: null,
          meanTps: null,
          costUsd: 0,
          cacheSavingsUsd: 0,
          unresolvedSteps: 0,
        },
        steps: [],
      };
      modelMap.set(key, entry);
    }
    entry.steps.push(s);
    entry.agg.steps++;
    entry.agg.inputTokens += s.inputTokens;
    entry.agg.cacheReadTokens += s.cacheReadTokens;
    entry.agg.outputTokens += s.outputTokens;
    entry.agg.totalTokens += s.totalTokens;
    if (s.costUsd === null) entry.agg.unresolvedSteps++;
    else entry.agg.costUsd = +(entry.agg.costUsd + s.costUsd).toFixed(6);
    entry.agg.cacheSavingsUsd = +(entry.agg.cacheSavingsUsd + (s.cacheSavingsUsd ?? 0)).toFixed(6);
  }
  const models: ModelAggregate[] = [...modelMap.values()]
    .map(({ agg, steps }) => {
      const ctx = agg.inputTokens + agg.cacheReadTokens;
      agg.cacheHitRate = ctx > 0 ? +(agg.cacheReadTokens / ctx).toFixed(4) : null;
      agg.meanTps = computeWeightedMeanTps(steps);
      return agg;
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  // Session summaries (all sessions for latestSession, filtered for leaderboard)
  const buildSessions = (list: UsageStepRecord[]): SessionSummary[] => {
    const map = new Map<string, { sum: SessionSummary; steps: UsageStepRecord[] }>();
    for (const s of list) {
      let item = map.get(s.sessionId);
      if (!item) {
        item = {
          sum: {
            sessionId: s.sessionId,
            title: s.sessionTitle,
            client: s.client,
            firstAt: s.createdAt,
            lastAt: s.createdAt,
            lastAtMs: s.createdAtMs,
            stepCount: 0,
            compactions: 0,
            errorCount: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            latestContextTokens: 0,
            latestModelId: s.modelId,
            latestModelShort: s.modelShort,
            cacheHitRate: null,
            meanTps: null,
            costUsd: 0,
            cacheSavingsUsd: 0,
            unresolvedCostSteps: 0,
          },
          steps: [],
        };
        map.set(s.sessionId, item);
      }
      item.steps.push(s);
      item.sum.stepCount++;
      if (s.isCompaction) item.sum.compactions++;
      if (s.status === 'ERROR') item.sum.errorCount++;
      item.sum.inputTokens += s.inputTokens;
      item.sum.cacheReadTokens += s.cacheReadTokens;
      item.sum.outputTokens += s.outputTokens;
      item.sum.totalTokens += s.totalTokens;
      if (s.costUsd === null) item.sum.unresolvedCostSteps++;
      else item.sum.costUsd = +(item.sum.costUsd + s.costUsd).toFixed(6);
      item.sum.cacheSavingsUsd = +(item.sum.cacheSavingsUsd + (s.cacheSavingsUsd ?? 0)).toFixed(6);
      if (s.createdAtMs >= item.sum.lastAtMs) {
        item.sum.lastAt = s.createdAt;
        item.sum.lastAtMs = s.createdAtMs;
        item.sum.latestContextTokens = s.contextTokens;
        item.sum.latestModelId = s.modelId;
        item.sum.latestModelShort = s.modelShort;
      }
    }
    return [...map.values()]
      .map(({ sum, steps }) => {
        const ctx = sum.inputTokens + sum.cacheReadTokens;
        sum.cacheHitRate = ctx > 0 ? +(sum.cacheReadTokens / ctx).toFixed(4) : null;
        sum.meanTps = computeWeightedMeanTps(steps);
        return sum;
      })
      .sort((a, b) => b.lastAtMs - a.lastAtMs);
  };

  const allSessions = buildSessions(sourceSteps);
  const latestSession = allSessions[0] ?? null;
  const sessions = buildSessions(filteredSteps).slice(0, 30);

  // Quota Pools (derived strictly from pure local Antigravity subscription traffic, excluding proxy-routed calls)
  const quotaPools = computeQuotaPools(pureLocalSteps, settings, nowMs);

  // Alerts across both quota pools and attached external APIs
  const alerts: DashboardPayload['alerts'] = [];
  for (const pool of quotaPools) {
    if (pool.usedPct >= settings.alertCriticalPct) {
      alerts.push({
        id: `pool:${pool.id}`,
        severity: 'critical',
        source: pool.label,
        title: `${pool.label} đã dùng ${pool.usedPct}%`,
        detail: `Còn ${pool.remainingPct}% • tốc độ đốt $${pool.burnRateUsdPerHr.toFixed(2)}/h`,
      });
    } else if (pool.usedPct >= settings.alertWarnPct) {
      alerts.push({
        id: `pool:${pool.id}`,
        severity: 'warning',
        source: pool.label,
        title: `${pool.label} đạt ${pool.usedPct}%`,
        detail: `Nhịp tiêu thụ ${pool.paceDeltaPct >= 0 ? '+' : ''}${pool.paceDeltaPct}% so với thời gian chu kỳ`,
      });
    }
  }

  for (const prov of providers) {
    if (!prov.enabled) continue;
    if (prov.sync.status === 'error') {
      alerts.push({
        id: `prov-err:${prov.id}`,
        severity: 'warning',
        source: prov.name,
        title: `${prov.name}: lỗi đồng bộ`,
        detail: prov.sync.message,
      });
    }
    if (
      typeof prov.sync.balanceUsd === 'number' &&
      typeof prov.sync.creditLimitUsd === 'number' &&
      prov.sync.creditLimitUsd > 0
    ) {
      const usedPct = ((prov.sync.creditLimitUsd - prov.sync.balanceUsd) / prov.sync.creditLimitUsd) * 100;
      if (usedPct >= settings.alertCriticalPct) {
        alerts.push({
          id: `prov-bal:${prov.id}`,
          severity: 'critical',
          source: prov.name,
          title: `${prov.name} sắp hết credit ($${prov.sync.balanceUsd.toFixed(2)} còn lại)`,
          detail: `Đã dùng ${usedPct.toFixed(1)}% hạn mức $${prov.sync.creditLimitUsd.toFixed(2)}`,
        });
      }
    } else if (typeof prov.sync.balanceUsd === 'number' && prov.sync.balanceUsd <= 1.0) {
      alerts.push({
        id: `prov-low:${prov.id}`,
        severity: prov.sync.balanceUsd <= 0.2 ? 'critical' : 'warning',
        source: prov.name,
        title: `${prov.name} số dư thấp ($${prov.sync.balanceUsd.toFixed(2)})`,
        detail: 'Kiểm tra và nạp thêm credit để tránh gián đoạn API.',
      });
    }
    if (prov.monthlyBudgetUsd && prov.monthlyBudgetUsd > 0) {
      const spend = prov.sync.usageMonthlyUsd ?? prov.proxyStats.costMonthUsd;
      const pct = (spend / prov.monthlyBudgetUsd) * 100;
      if (pct >= settings.alertWarnPct) {
        alerts.push({
          id: `prov-budget:${prov.id}`,
          severity: pct >= settings.alertCriticalPct ? 'critical' : 'warning',
          source: prov.name,
          title: `${prov.name} chạm ${pct.toFixed(0)}% ngân sách tháng`,
          detail: `$${spend.toFixed(2)} / $${prov.monthlyBudgetUsd.toFixed(2)}`,
        });
      }
    }
    const rl = prov.sync.rateLimits;
    if (rl?.limitRequests && rl.remainingRequests != null && rl.limitRequests > 0) {
      const usedRlPct = ((rl.limitRequests - rl.remainingRequests) / rl.limitRequests) * 100;
      if (usedRlPct >= settings.alertCriticalPct) {
        alerts.push({
          id: `prov-rl:${prov.id}`,
          severity: 'critical',
          source: prov.name,
          title: `${prov.name} cận giới hạn RPM (${rl.remainingRequests}/${rl.limitRequests})`,
          detail: rl.resetRequests ? `Reset: ${rl.resetRequests}` : 'Giảm tần suất gọi API.',
        });
      }
    }
  }

  // Keep payload well under Antigravity's 1 MiB CallToolResult cap (max 150 most recent steps)
  const recentSteps = filteredSteps.slice(-150).reverse();

  return {
    generatedAt: new Date(nowMs).toISOString(),
    range,
    sourceFilter,
    settings,
    planPresets: PLAN_PRESETS,
    proxy,
    scanMeta: {
      scannedDirs: scanMeta.scannedDirs,
      transcriptFiles: scanMeta.transcriptFiles,
      totalLocalSteps: pureLocalSteps.length,
      totalProxySteps: proxySteps.length,
      scanDurationMs: scanMeta.scanDurationMs,
    },
    kpis: {
      totalTokens: inputTokens + cacheReadTokens + outputTokens,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      cacheHitRate,
      costUsd: +costUsd.toFixed(6),
      cacheSavingsUsd: +cacheSavingsUsd.toFixed(6),
      meanTps,
      totalSteps: filteredSteps.length,
      errorSteps,
      compactions,
      todayCostUsd: +todayCostUsd.toFixed(6),
      todayTokens,
      activeSessions: activeSessionIds.size,
    },
    latestSession,
    quotaPools,
    providers,
    alerts,
    dailySeries,
    heatmap90d,
    models,
    sessions,
    recentSteps,
    securityPosture: SECURITY_POSTURE,
  };
}
