import { DEFAULT_FX_RATES, PROVIDER_PRESETS } from '../shared/pricing-catalog.js';
import type { ProviderSyncState, RateLimitSnapshot } from '../shared/types.js';
import { joinUpstreamUrl } from './metering-proxy.js';
import type { ProviderVault, StoredProviderRecord } from './provider-vault.js';

export type FetchFn = typeof fetch;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse standard OpenAI/Groq (`x-ratelimit-*`) and Anthropic (`anthropic-ratelimit-*`)
 * response headers into a normalized RateLimitSnapshot.
 */
export function parseRateLimitHeaders(
  headers: Headers | Record<string, string | string[] | undefined>
): RateLimitSnapshot | null {
  const get = (name: string): string | null => {
    if (headers instanceof Headers) {
      return headers.get(name);
    }
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) {
        return Array.isArray(v) ? v[0] ?? null : v ?? null;
      }
    }
    return null;
  };

  const limitRequests =
    toNum(get('x-ratelimit-limit-requests')) ??
    toNum(get('anthropic-ratelimit-requests-limit'));
  const remainingRequests =
    toNum(get('x-ratelimit-remaining-requests')) ??
    toNum(get('anthropic-ratelimit-requests-remaining'));
  const resetRequests =
    get('x-ratelimit-reset-requests') ??
    get('anthropic-ratelimit-requests-reset');

  const limitTokens =
    toNum(get('x-ratelimit-limit-tokens')) ??
    toNum(get('anthropic-ratelimit-tokens-limit'));
  const remainingTokens =
    toNum(get('x-ratelimit-remaining-tokens')) ??
    toNum(get('anthropic-ratelimit-tokens-remaining'));
  const resetTokens =
    get('x-ratelimit-reset-tokens') ??
    get('anthropic-ratelimit-tokens-reset');

  const limitInputTokens = toNum(get('anthropic-ratelimit-input-tokens-limit'));
  const remainingInputTokens = toNum(get('anthropic-ratelimit-input-tokens-remaining'));
  const limitOutputTokens = toNum(get('anthropic-ratelimit-output-tokens-limit'));
  const remainingOutputTokens = toNum(get('anthropic-ratelimit-output-tokens-remaining'));
  const retryAfterSec = toNum(get('retry-after'));

  const hasAny =
    limitRequests !== null ||
    remainingRequests !== null ||
    limitTokens !== null ||
    remainingTokens !== null ||
    limitInputTokens !== null ||
    limitOutputTokens !== null ||
    retryAfterSec !== null;

  if (!hasAny) return null;

  return {
    limitRequests,
    remainingRequests,
    resetRequests,
    limitTokens,
    remainingTokens,
    resetTokens,
    limitInputTokens,
    remainingInputTokens,
    limitOutputTokens,
    remainingOutputTokens,
    retryAfterSec,
    capturedAt: new Date().toISOString(),
  };
}

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function extractDotPath(obj: unknown, dotPath: string): unknown {
  if (!obj || typeof obj !== 'object' || !dotPath) return undefined;
  let cur: unknown = obj;
  for (const seg of dotPath.split('.').map((s) => s.trim()).filter(Boolean)) {
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) return undefined;
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

async function fetchJsonSafe(
  fetchFn: FetchFn,
  url: string,
  headers: Record<string, string>,
  timeoutMs = 10_000
): Promise<{ ok: boolean; status: number; data: unknown; headers: Headers; errorText?: string }> {
  const res = await fetchFn(url, {
    method: 'GET',
    headers: { Accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data: unknown = null;
  let errorText: string | undefined;
  const text = await res.text();
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    errorText = text.slice(0, 180);
  }
  if (!res.ok && !errorText) {
    const errObj = data as { error?: { message?: string } | string; message?: string } | null;
    errorText =
      (typeof errObj?.error === 'object' ? errObj?.error?.message : errObj?.error) ||
      errObj?.message ||
      `HTTP ${res.status}`;
  }
  return { ok: res.ok, status: res.status, data, headers: res.headers, errorText };
}

function buildAuthHeaders(rec: StoredProviderRecord, apiKey: string): Record<string, string> {
  if (!apiKey) return {};
  return { [rec.authHeader]: `${rec.authPrefix}${apiKey}` };
}

export async function syncSingleProvider(
  vault: ProviderVault,
  providerId: string,
  fetchFn: FetchFn = fetch
): Promise<ProviderSyncState> {
  const rec = vault.getRaw(providerId);
  if (!rec) {
    throw new Error(`Provider not found: ${providerId}`);
  }
  const { apiKey, adminKey } = vault.getDecryptedCredentials(providerId);
  const nowIso = new Date().toISOString();

  if (!apiKey && !rec.allowLocalhost) {
    const state: ProviderSyncState = {
      ...rec.sync,
      status: 'warning',
      lastSyncedAt: nowIso,
      httpStatus: null,
      message: 'Chưa gắn API key',
    };
    vault.updateSyncState(providerId, state);
    return state;
  }

  try {
    let nextState: ProviderSyncState;
    switch (rec.kind) {
      case 'openrouter':
        nextState = await syncOpenRouter(rec, apiKey, nowIso, fetchFn);
        break;
      case 'deepseek':
        nextState = await syncDeepSeek(rec, apiKey, nowIso, fetchFn);
        break;
      case 'gemini':
        nextState = await syncGemini(rec, apiKey, nowIso, fetchFn);
        break;
      case 'openai':
        nextState = await syncOpenAI(rec, apiKey, adminKey, nowIso, fetchFn);
        break;
      case 'anthropic':
        nextState = await syncAnthropic(rec, apiKey, adminKey, nowIso, fetchFn);
        break;
      case 'groq':
        nextState = await syncGroq(rec, apiKey, nowIso, fetchFn);
        break;
      default:
        nextState = await syncCustom(rec, apiKey, nowIso, fetchFn);
        break;
    }

    // Preserve previously captured proxy rate limits if this probe did not return rate-limit headers
    if (!nextState.rateLimits && rec.sync.rateLimits) {
      nextState.rateLimits = rec.sync.rateLimits;
    }
    vault.updateSyncState(providerId, nextState);
    return nextState;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const state: ProviderSyncState = {
      ...rec.sync,
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: null,
      message: `Lỗi kết nối: ${msg.slice(0, 140)}`,
    };
    vault.updateSyncState(providerId, state);
    return state;
  }
}

async function syncOpenRouter(
  rec: StoredProviderRecord,
  apiKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const headers = buildAuthHeaders(rec, apiKey);
  const keyRes = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1/auth/key'), headers);
  const rl = parseRateLimitHeaders(keyRes.headers);
  if (!keyRes.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: keyRes.status,
      message: keyRes.errorText || `HTTP ${keyRes.status}`,
      rateLimits: rl,
    };
  }

  const keyData = ((keyRes.data as { data?: Record<string, unknown> })?.data ?? {}) as Record<string, unknown>;
  let creditBalance: number | null = toNum(keyData.limit_remaining);
  let creditLimit: number | null = toNum(keyData.limit);
  let totalUsage: number | null = toNum(keyData.usage);

  // Also fetch account-level credits endpoint (best effort)
  try {
    const credRes = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1/credits'), headers, 6_000);
    if (credRes.ok && credRes.data && typeof credRes.data === 'object') {
      const cd = ((credRes.data as { data?: Record<string, unknown> })?.data ?? {}) as Record<string, unknown>;
      const totCred = toNum(cd.total_credits);
      const totUse = toNum(cd.total_usage);
      if (totCred !== null && totUse !== null) {
        const acctRem = Math.max(0, +(totCred - totUse).toFixed(4));
        if (creditBalance === null) creditBalance = acctRem;
        if (creditLimit === null) creditLimit = totCred;
        if (totalUsage === null) totalUsage = totUse;
      }
    }
  } catch {
    // /v1/credits may require management permissions; key endpoint already succeeded
  }

  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: keyRes.status,
    message:
      creditBalance !== null
        ? `Còn $${creditBalance.toFixed(2)} USD`
        : keyData.is_free_tier
          ? 'OpenRouter Free Tier — Healthy'
          : 'OpenRouter — Healthy',
    balanceUsd: creditBalance,
    balanceCurrency: 'USD',
    balanceRaw: creditBalance,
    creditLimitUsd: creditLimit,
    usageDailyUsd: toNum(keyData.usage_daily),
    usageWeeklyUsd: toNum(keyData.usage_weekly),
    usageMonthlyUsd: toNum(keyData.usage_monthly),
    totalUsageUsd: totalUsage,
    isFreeTier: Boolean(keyData.is_free_tier),
    tierLabel: keyData.is_free_tier ? 'Free Tier' : 'Paid Credits',
    rateLimits: rl,
  };
}

async function syncDeepSeek(
  rec: StoredProviderRecord,
  apiKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const headers = buildAuthHeaders(rec, apiKey);
  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/user/balance'), headers);
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }

  const body = (res.data ?? {}) as {
    is_available?: boolean;
    balance_infos?: Array<{
      currency?: string;
      total_balance?: string | number;
      granted_balance?: string | number;
      topped_up_balance?: string | number;
    }>;
  };
  const infos = Array.isArray(body.balance_infos) ? body.balance_infos : [];
  const preferred = infos.find((b) => b.currency === 'USD') ?? infos[0];
  const currency = preferred?.currency || 'USD';
  const rawBal = toNum(preferred?.total_balance) ?? 0;
  const usdBal = currency === 'CNY' ? +(rawBal / DEFAULT_FX_RATES.CNY).toFixed(4) : rawBal;
  const available = body.is_available !== false;

  return {
    status: available ? 'ok' : 'warning',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message: available
      ? `Số dư: ${rawBal.toFixed(2)} ${currency}`
      : `Hết số dư khả dụng (${rawBal.toFixed(2)} ${currency})`,
    balanceUsd: usdBal,
    balanceCurrency: currency,
    balanceRaw: rawBal,
    tierLabel: available ? 'Available' : 'Exhausted',
    rateLimits: rl,
  };
}

async function syncGemini(
  rec: StoredProviderRecord,
  apiKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  // Official Gemini API key header (never pass key in URL query string!)
  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1beta/models?pageSize=100'), {
    'x-goog-api-key': apiKey,
  });
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }
  const models = Array.isArray((res.data as { models?: unknown[] })?.models)
    ? (res.data as { models: unknown[] }).models.length
    : 0;
  const tierMeta = PROVIDER_PRESETS.gemini.tierPresets?.find((t) => t.id === rec.tierPreset);

  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message: `Key hợp lệ • ${models} models khả dụng`,
    availableModelsCount: models,
    tierLabel: tierMeta ? tierMeta.id.toUpperCase() : 'AI Studio',
    rateLimits: rl,
  };
}

async function syncOpenAI(
  rec: StoredProviderRecord,
  apiKey: string,
  adminKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1/models'), buildAuthHeaders(rec, apiKey));
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }
  const modelsCount = Array.isArray((res.data as { data?: unknown[] })?.data)
    ? (res.data as { data: unknown[] }).data.length
    : 0;

  let usageMonthlyUsd: number | null = null;
  let adminNote = '';
  if (adminKey) {
    try {
      const startOfMonth = new Date();
      startOfMonth.setUTCDate(1);
      startOfMonth.setUTCHours(0, 0, 0, 0);
      const startEpoch = Math.floor(startOfMonth.getTime() / 1000);
      const costRes = await fetchJsonSafe(
        fetchFn,
        joinUpstreamUrl(rec.baseUrl, `/v1/organization/costs?start_time=${startEpoch}&limit=31`),
        { Authorization: `Bearer ${adminKey}` },
        8_000
      );
      if (costRes.ok && costRes.data && typeof costRes.data === 'object') {
        const buckets = ((costRes.data as { data?: Array<{ results?: Array<{ amount?: { value?: number } }> }> }).data ?? []);
        let sum = 0;
        for (const b of buckets) {
          for (const r of b.results ?? []) {
            sum += toNum(r.amount?.value) ?? 0;
          }
        }
        usageMonthlyUsd = +sum.toFixed(4);
        adminNote = ` • Chi tháng này: $${usageMonthlyUsd.toFixed(2)}`;
      }
    } catch {
      adminNote = ' • Không đọc được Org Costs';
    }
  }

  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message: `Key hợp lệ • ${modelsCount} models${adminNote}`,
    availableModelsCount: modelsCount,
    usageMonthlyUsd,
    tierLabel: adminKey ? 'Org Costs Synced' : 'Standard Key',
    rateLimits: rl,
  };
}

async function syncAnthropic(
  rec: StoredProviderRecord,
  apiKey: string,
  adminKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1/models'), {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
  });
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }
  const modelsCount = Array.isArray((res.data as { data?: unknown[] })?.data)
    ? (res.data as { data: unknown[] }).data.length
    : 0;

  let usageMonthlyUsd: number | null = null;
  let adminNote = '';
  if (adminKey) {
    try {
      const startOfMonth = new Date();
      startOfMonth.setUTCDate(1);
      startOfMonth.setUTCHours(0, 0, 0, 0);
      const url = joinUpstreamUrl(rec.baseUrl, `/v1/organizations/cost_report?starting_at=${encodeURIComponent(startOfMonth.toISOString())}`);
      const costRes = await fetchJsonSafe(
        fetchFn,
        url,
        { 'x-api-key': adminKey, 'anthropic-version': '2023-06-01' },
        8_000
      );
      if (costRes.ok && costRes.data && typeof costRes.data === 'object') {
        const buckets = ((costRes.data as { data?: Array<{ results?: Array<{ amount?: string | number }> }> }).data ?? []);
        let sumCents = 0;
        for (const b of buckets) {
          for (const r of b.results ?? []) {
            sumCents += toNum(r.amount) ?? 0;
          }
        }
        // Anthropic cost_report amounts are returned in USD decimal strings or cents depending on schema
        usageMonthlyUsd = +(sumCents / 100).toFixed(4);
        adminNote = ` • Chi tháng này: $${usageMonthlyUsd.toFixed(2)}`;
      }
    } catch {
      adminNote = ' • Không đọc được Cost Report';
    }
  }

  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message: `Key hợp lệ • ${modelsCount} models${adminNote}`,
    availableModelsCount: modelsCount,
    usageMonthlyUsd,
    tierLabel: adminKey ? 'Admin Synced' : 'Standard Key',
    rateLimits: rl,
  };
}

async function syncGroq(
  rec: StoredProviderRecord,
  apiKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, '/v1/models'), buildAuthHeaders(rec, apiKey));
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }
  const modelsCount = Array.isArray((res.data as { data?: unknown[] })?.data)
    ? (res.data as { data: unknown[] }).data.length
    : 0;
  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message: `Key hợp lệ • ${modelsCount} models khả dụng`,
    availableModelsCount: modelsCount,
    tierLabel: rec.tierPreset ? rec.tierPreset.toUpperCase() : 'Groq Cloud',
    rateLimits: rl,
  };
}

async function syncCustom(
  rec: StoredProviderRecord,
  apiKey: string,
  nowIso: string,
  fetchFn: FetchFn
): Promise<ProviderSyncState> {
  const headers = buildAuthHeaders(rec, apiKey);
  const path = rec.customBalancePath
    ? rec.customBalancePath.startsWith('/')
      ? rec.customBalancePath
      : `/${rec.customBalancePath}`
    : '/v1/models';

  const res = await fetchJsonSafe(fetchFn, joinUpstreamUrl(rec.baseUrl, path), headers);
  const rl = parseRateLimitHeaders(res.headers);
  if (!res.ok) {
    return {
      status: 'error',
      lastSyncedAt: nowIso,
      httpStatus: res.status,
      message: res.errorText || `HTTP ${res.status}`,
      rateLimits: rl,
    };
  }

  let balanceUsd: number | null = null;
  if (rec.customBalancePath && rec.customBalanceJsonPath) {
    const val = extractDotPath(res.data, rec.customBalanceJsonPath);
    balanceUsd = toNum(val);
  }

  const modelsCount = Array.isArray((res.data as { data?: unknown[] })?.data)
    ? (res.data as { data: unknown[] }).data.length
    : null;

  return {
    status: 'ok',
    lastSyncedAt: nowIso,
    httpStatus: res.status,
    message:
      balanceUsd !== null
        ? `Số dư: $${balanceUsd.toFixed(2)}`
        : modelsCount !== null && modelsCount > 0
          ? `Kết nối ổn định • ${modelsCount} models`
          : 'Kết nối ổn định (HTTP 200)',
    balanceUsd,
    balanceCurrency: balanceUsd !== null ? 'USD' : null,
    balanceRaw: balanceUsd,
    availableModelsCount: modelsCount,
    tierLabel: 'Custom API',
    rateLimits: rl,
  };
}

export async function syncAllEnabledProviders(
  vault: ProviderVault,
  fetchFn: FetchFn = fetch
): Promise<Record<string, ProviderSyncState>> {
  const enabled = vault.listRaw().filter((p) => p.enabled);
  const results: Record<string, ProviderSyncState> = {};
  await Promise.all(
    enabled.map(async (prov) => {
      results[prov.id] = await syncSingleProvider(vault, prov.id, fetchFn);
    })
  );
  return results;
}
