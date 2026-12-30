export type TabId = 'overview' | 'apis' | 'analytics' | 'steps';
export type RangeId = 'today' | '7d' | '14d' | '30d' | 'all';
export type SourceFilter = 'all' | 'local' | 'proxy';
export type LocaleId = 'vi' | 'en';
export type CurrencyCode = 'USD' | 'VND' | 'EUR' | 'JPY' | 'CNY' | 'GBP';

export type ProviderKind =
  | 'gemini'
  | 'openrouter'
  | 'deepseek'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'custom';

export type ModelFamily = 'Gemini' | 'Claude' | 'GPT' | 'DeepSeek' | 'Llama' | 'Other';

export type AnomalyCode =
  | 'ERROR'
  | 'CANCELED'
  | 'LOW_CACHE'
  | 'HIGH_CONTEXT'
  | 'HIGH_COST'
  | 'COMPACTION';

export interface PricingPhase {
  from?: string;
  until?: string;
  input: number;
  cache: number;
  output: number;
}

export interface ModelPricingEntry {
  input: number;       // USD per 1M input (uncached) tokens
  cache: number;       // USD per 1M cached input tokens
  output: number;      // USD per 1M output (incl. thinking) tokens
  contextLimit: number;
  short: string;
  family: ModelFamily;
  phases?: PricingPhase[];
}

export interface UsageStepRecord {
  id: string;
  source: 'local' | 'proxy';
  client: string; // e.g., 'antigravity', 'antigravity-ide', 'antigravity-cli', or provider name
  sessionId: string;
  sessionTitle: string;
  providerId?: string;
  stepIndex: number;
  type: string;
  status: 'DONE' | 'ERROR' | 'CANCELED' | 'INTERRUPTED';
  createdAt: string;
  createdAtMs: number;
  durationSec: number | null;
  durationEstimated: boolean;
  ttftMs: number | null;
  tps: number | null;
  modelId: string;
  modelShort: string;
  family: ModelFamily;
  inputTokens: number;       // uncached input tokens
  cacheReadTokens: number;   // cache hit tokens
  contextTokens: number;     // inputTokens + cacheReadTokens
  outputTokens: number;      // total output tokens
  thinkingEstTokens: number; // estimated thinking share when not explicitly reported
  totalTokens: number;       // input + cache + output
  cacheHitRate: number | null;
  costUsd: number | null;
  cacheSavingsUsd: number | null;
  contextLimit: number | null;
  contextPct: number | null;
  isCompaction: boolean;
  anomalies: AnomalyCode[];
  errorMessage?: string;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  client: string;
  firstAt: string;
  lastAt: string;
  lastAtMs: number;
  stepCount: number;
  compactions: number;
  errorCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  latestContextTokens: number;
  latestModelId: string;
  latestModelShort: string;
  cacheHitRate: number | null;
  meanTps: number | null;
  costUsd: number;
  cacheSavingsUsd: number;
  unresolvedCostSteps: number;
}

export interface PoolCalibration {
  remainingPct: number;     // 0..100 as observed by user in Settings > Models & Usage
  resetAtIso: string;       // ISO timestamp when the cycle resets
  calibratedAtIso: string;  // ISO timestamp when user saved the calibration
  calibratedCostUsd: number;// cumulative cost in this window at calibration time
}

export interface PlanPresetConfig {
  id: string;
  label: string;
  gemini5hBudgetUsd: number;
  geminiWeeklyBudgetUsd: number;
  thirdParty5hBudgetUsd: number;
  thirdPartyWeeklyBudgetUsd: number;
  supports5hWindow: boolean;
}

export interface QuotaPoolStatus {
  id: 'gemini_5h' | 'gemini_weekly' | 'third_party_5h' | 'third_party_weekly';
  label: string;
  family: 'Gemini' | 'Claude & GPT';
  windowType: '5h' | 'weekly';
  windowHours: number;
  windowStartIso: string;
  windowResetIso: string;
  elapsedPct: number;       // 0..100 time elapsed in cycle (for Pace Tick)
  usedUsd: number;
  budgetUsd: number;
  usedPct: number;          // 0..100+
  remainingPct: number;     // 0..100
  tokensUsed: number;
  stepCount: number;
  burnRateUsdPerHr: number;
  burnRatePctPerHr: number;
  paceDeltaPct: number;     // usedPct - elapsedPct (+ means ahead/faster than pace)
  paceStatus: 'calm' | 'on_pace' | 'fast' | 'critical';
  etaDepletionHours: number | null;
  calibrated: boolean;
  calibrationNote?: string;
}

export interface RateLimitSnapshot {
  limitRequests?: number | null;
  remainingRequests?: number | null;
  resetRequests?: string | null;
  limitTokens?: number | null;
  remainingTokens?: number | null;
  resetTokens?: string | null;
  limitInputTokens?: number | null;
  remainingInputTokens?: number | null;
  limitOutputTokens?: number | null;
  remainingOutputTokens?: number | null;
  retryAfterSec?: number | null;
  capturedAt?: string | null;
}

export interface ProviderSyncState {
  status: 'idle' | 'ok' | 'warning' | 'error';
  lastSyncedAt: string | null;
  httpStatus?: number | null;
  message: string;
  // Financial / credit balances from official endpoints
  balanceUsd?: number | null;
  balanceCurrency?: string | null;
  balanceRaw?: number | null;
  creditLimitUsd?: number | null;
  usageDailyUsd?: number | null;
  usageWeeklyUsd?: number | null;
  usageMonthlyUsd?: number | null;
  totalUsageUsd?: number | null;
  isFreeTier?: boolean | null;
  availableModelsCount?: number | null;
  tierLabel?: string | null;
  // Live rate limit headers (from sync probe or proxy traffic)
  rateLimits?: RateLimitSnapshot | null;
}

export interface ProviderPublicConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  baseUrl: string;
  authHeader: string;
  authPrefix: string;
  keyMask: string;           // e.g., "AIza...8f1Q" — NEVER the real key!
  hasKey: boolean;
  hasAdminKey: boolean;
  adminKeyMask?: string;
  tierPreset?: string;       // e.g., 'free' | 'tier1' | 'tier2' | 'tier3'
  monthlyBudgetUsd: number | null;
  rpmLimit: number | null;
  tpmLimit: number | null;
  rpdLimit: number | null;
  customBalancePath?: string;      // optional relative URL for custom provider
  customBalanceJsonPath?: string;  // optional dot path e.g. "data.balance"
  allowLocalhost?: boolean;
  createdAt: string;
  sync: ProviderSyncState;
  proxyStats: {
    requestsToday: number;
    requestsLastMin: number;
    tokensLastMin: number;
    tokensToday: number;
    costTodayUsd: number;
    costMonthUsd: number;
    unpricedMonth: number;
    lastCallAt: string | null;
  };
  proxyUrl: string;
}

export interface ProxyRuntimeStatus {
  enabled: boolean;
  running: boolean;
  host: '127.0.0.1';
  port: number;
  startedAt: string | null;
  totalRequests: number;
  error?: string | null;
}

export interface AntigravityGatewayStatus {
  configPath: string;
  enabled: boolean;
  url: string | null;
  wireProtocol: 'openai' | 'genai' | null;
  activeProviderId: string | null;
  isHubMode?: boolean;
  managedByQuotaLens: boolean;
  defaultModelId: string | null;
  customModelsCount: number;
}

export interface UserSettings {
  locale: LocaleId;
  currency: CurrencyCode;
  fxRates: Record<CurrencyCode, number>; // units per 1 USD
  planPreset: string;
  customBudgets: {
    gemini5hBudgetUsd: number;
    geminiWeeklyBudgetUsd: number;
    thirdParty5hBudgetUsd: number;
    thirdPartyWeeklyBudgetUsd: number;
  };
  calibrations: Partial<Record<QuotaPoolStatus['id'], PoolCalibration>>;
  alertWarnPct: number;
  alertCriticalPct: number;
  autoSyncIntervalSec: number; // 0 = manual only
  systemScanIntervalSec: number;
  proxyEnabled: boolean;
  proxyPort: number;
  scanTranscriptDirs: string[]; // optional extra dirs; empty = auto-detect documented Antigravity dirs
}

export interface DailyBucket {
  date: string;       // YYYY-MM-DD
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  cacheSavingsUsd: number;
  steps: number;
  localSteps: number;
  proxySteps: number;
}

export interface ModelAggregate {
  modelId: string;
  modelShort: string;
  family: ModelFamily;
  steps: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheHitRate: number | null;
  meanTps: number | null;
  costUsd: number;
  cacheSavingsUsd: number;
  unresolvedSteps: number;
}

export interface OrcaAgentSessionSummary {
  sessionId: string;
  title: string;
  agent: string;
  workspace?: string;
  branch?: string;
  messageCount?: number;
  totalTokens?: number;
  lastAt?: string;
}

export interface DashboardPayload {
  generatedAt: string;
  range: RangeId;
  sourceFilter: SourceFilter;
  settings: UserSettings;
  planPresets: PlanPresetConfig[];
  proxy: ProxyRuntimeStatus;
  scanMeta: {
    scannedDirs: string[];
    transcriptFiles: number;
    totalLocalSteps: number;
    totalProxySteps: number;
    scanDurationMs: number;
  };
  kpis: {
    totalTokens: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    cacheHitRate: number | null;
    costUsd: number;
    cacheSavingsUsd: number;
    meanTps: number | null;
    totalSteps: number;
    errorSteps: number;
    compactions: number;
    todayCostUsd: number;
    todayTokens: number;
    activeSessions: number;
  };
  latestSession: SessionSummary | null;
  quotaPools: QuotaPoolStatus[];
  providers: ProviderPublicConfig[];
  alerts: Array<{
    id: string;
    severity: 'warning' | 'critical';
    source: string;
    title: string;
    detail: string;
  }>;
  dailySeries: DailyBucket[];
  heatmap90d: Array<{ date: string; totalTokens: number; costUsd: number; steps: number }>;
  models: ModelAggregate[];
  sessions: SessionSummary[];
  recentSteps: UsageStepRecord[];
  orcaSessions?: OrcaAgentSessionSummary[];
  antigravityGateway?: AntigravityGatewayStatus;
  securityPosture: Array<{ label: string; status: 'enforced'; detail: string }>;
}
