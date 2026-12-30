import type { ModelFamily, ModelPricingEntry, PlanPresetConfig, ProviderKind } from './types.js';

export const DEFAULT_FX_RATES = {
  USD: 1,
  VND: 25450,
  EUR: 0.92,
  JPY: 155,
  CNY: 7.25,
  GBP: 0.79,
} as const;

export const PLAN_PRESETS: PlanPresetConfig[] = [
  {
    id: 'starter',
    label: 'Free / Starter Quota',
    gemini5hBudgetUsd: 3,
    geminiWeeklyBudgetUsd: 12,
    thirdParty5hBudgetUsd: 0,
    thirdPartyWeeklyBudgetUsd: 0,
    supports5hWindow: false,
  },
  {
    id: 'ai_plus',
    label: 'Google AI Plus',
    gemini5hBudgetUsd: 8,
    geminiWeeklyBudgetUsd: 35,
    thirdParty5hBudgetUsd: 0,
    thirdPartyWeeklyBudgetUsd: 0,
    supports5hWindow: false,
  },
  {
    id: 'ai_pro',
    label: 'Google AI Pro',
    gemini5hBudgetUsd: 15,
    geminiWeeklyBudgetUsd: 90,
    thirdParty5hBudgetUsd: 10,
    thirdPartyWeeklyBudgetUsd: 55,
    supports5hWindow: true,
  },
  {
    id: 'ai_ultra_5x',
    label: 'Google AI Ultra (5x)',
    gemini5hBudgetUsd: 75,
    geminiWeeklyBudgetUsd: 450,
    thirdParty5hBudgetUsd: 40,
    thirdPartyWeeklyBudgetUsd: 240,
    supports5hWindow: true,
  },
  {
    id: 'ai_ultra_20x',
    label: 'Google AI Ultra (20x)',
    gemini5hBudgetUsd: 250,
    geminiWeeklyBudgetUsd: 1500,
    thirdParty5hBudgetUsd: 120,
    thirdPartyWeeklyBudgetUsd: 750,
    supports5hWindow: true,
  },
  {
    id: 'team_standard',
    label: 'Team Standard (Workspace)',
    gemini5hBudgetUsd: 15,
    geminiWeeklyBudgetUsd: 90,
    thirdParty5hBudgetUsd: 15,
    thirdPartyWeeklyBudgetUsd: 90,
    supports5hWindow: false,
  },
  {
    id: 'team_premium',
    label: 'Team Premium (Workspace)',
    gemini5hBudgetUsd: 75,
    geminiWeeklyBudgetUsd: 450,
    thirdParty5hBudgetUsd: 60,
    thirdPartyWeeklyBudgetUsd: 360,
    supports5hWindow: false,
  },
  {
    id: 'custom',
    label: 'Custom Reference Caps',
    gemini5hBudgetUsd: 25,
    geminiWeeklyBudgetUsd: 150,
    thirdParty5hBudgetUsd: 20,
    thirdPartyWeeklyBudgetUsd: 120,
    supports5hWindow: true,
  },
];

export interface ProviderPresetMeta {
  kind: ProviderKind;
  label: string;
  defaultBaseUrl: string;
  authHeader: string;
  authPrefix: string;
  keyHint: string;
  supportsBalanceApi: boolean;
  supportsAdminUsageApi: boolean;
  tierPresets?: Array<{ id: string; label: string; rpm: number; tpm: number; rpd: number }>;
  notesVi: string;
  notesEn: string;
}

export const PROVIDER_PRESETS: Record<ProviderKind, ProviderPresetMeta> = {
  gemini: {
    kind: 'gemini',
    label: 'Google Gemini API (AI Studio)',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    authHeader: 'x-goog-api-key',
    authPrefix: '',
    keyHint: 'AIzaSy...',
    supportsBalanceApi: false,
    supportsAdminUsageApi: false,
    tierPresets: [
      { id: 'free', label: 'Free Tier (15 RPM / 1M TPM / 1.5K RPD)', rpm: 15, tpm: 1_000_000, rpd: 1500 },
      { id: 'tier1', label: 'Tier 1 Paid (150 RPM / 2M TPM / 10K RPD)', rpm: 150, tpm: 2_000_000, rpd: 10000 },
      { id: 'tier2', label: 'Tier 2 Paid (1000 RPM / 4M TPM / 50K RPD)', rpm: 1000, tpm: 4_000_000, rpd: 50000 },
      { id: 'tier3', label: 'Tier 3 Paid (2000 RPM / 8M TPM / 100K RPD)', rpm: 2000, tpm: 8_000_000, rpd: 100000 },
    ],
    notesVi: 'Kiểm tra sức khỏe key & danh sách model qua v1beta/models (0 token). Bật Proxy để tự đo chính xác token, RPM/TPM/RPD và chi phí thực tế.',
    notesEn: 'Verifies key health & models via v1beta/models (0 tokens). Enable the local proxy to meter exact tokens, RPM/TPM/RPD, and cost.',
  },
  openrouter: {
    kind: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    keyHint: 'sk-or-v1-...',
    supportsBalanceApi: true,
    supportsAdminUsageApi: false,
    notesVi: 'Tự đồng bộ chính xác số dư credit, giới hạn key, chi tiêu ngày/tuần/tháng qua /api/v1/auth/key & /api/v1/credits.',
    notesEn: 'Automatically syncs exact credit balance, key limits, and daily/weekly/monthly spend via /api/v1/auth/key & /api/v1/credits.',
  },
  deepseek: {
    kind: 'deepseek',
    label: 'DeepSeek API',
    defaultBaseUrl: 'https://api.deepseek.com',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    keyHint: 'sk-...',
    supportsBalanceApi: true,
    supportsAdminUsageApi: false,
    notesVi: 'Tự đồng bộ chính xác số dư tài khoản (USD/CNY, balance tặng & nạp) qua /user/balance.',
    notesEn: 'Automatically syncs exact account balance (USD/CNY, granted & topped-up balance) via /user/balance.',
  },
  openai: {
    kind: 'openai',
    label: 'OpenAI API',
    defaultBaseUrl: 'https://api.openai.com',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    keyHint: 'sk-proj-...',
    supportsBalanceApi: false,
    supportsAdminUsageApi: true,
    notesVi: 'Kiểm tra key qua /v1/models; gắn thêm Admin Key (sk-admin-...) để đồng bộ chi phí tháng qua Organization Costs API, hoặc dùng Proxy để bắt x-ratelimit-* thời gian thực.',
    notesEn: 'Checks key via /v1/models; optionally attach an Admin Key (sk-admin-...) for Organization Costs API sync, or use the proxy to capture live x-ratelimit-* headers.',
  },
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic (Claude API)',
    defaultBaseUrl: 'https://api.anthropic.com',
    authHeader: 'x-api-key',
    authPrefix: '',
    keyHint: 'sk-ant-api03-...',
    supportsBalanceApi: false,
    supportsAdminUsageApi: true,
    notesVi: 'Kiểm tra key qua /v1/models; gắn thêm Admin Key (sk-ant-admin-...) để kéo báo cáo chi phí, hoặc dùng Proxy để bắt anthropic-ratelimit-* theo từng request.',
    notesEn: 'Checks key via /v1/models; optionally attach an Admin Key (sk-ant-admin-...) for Cost Report sync, or use the proxy to capture live anthropic-ratelimit-* headers.',
  },
  groq: {
    kind: 'groq',
    label: 'Groq Cloud',
    defaultBaseUrl: 'https://api.groq.com/openai',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    keyHint: 'gsk_...',
    supportsBalanceApi: false,
    supportsAdminUsageApi: false,
    tierPresets: [
      { id: 'free', label: 'Free Tier (30 RPM / 15K TPM / 1K RPD)', rpm: 30, tpm: 15_000, rpd: 1000 },
      { id: 'dev', label: 'Developer Tier (1000 RPM / 250K TPM / 50K RPD)', rpm: 1000, tpm: 250_000, rpd: 50000 },
    ],
    notesVi: 'Kiểm tra key qua /openai/v1/models và bắt header x-ratelimit-remaining-requests/tokens trực tiếp qua Proxy.',
    notesEn: 'Checks key via /openai/v1/models and captures x-ratelimit-remaining-requests/tokens headers directly via the proxy.',
  },
  custom: {
    kind: 'custom',
    label: 'Custom OpenAI-Compatible API',
    defaultBaseUrl: 'https://api.example.com',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    keyHint: 'your-api-key',
    supportsBalanceApi: true,
    supportsAdminUsageApi: false,
    notesVi: 'Hỗ trợ mọi gateway/API tương thích OpenAI (Mistral, xAI, Together, Fireworks, LiteLLM, vLLM...). Có thể nhập endpoint số dư & đường dẫn JSON tùy chỉnh.',
    notesEn: 'Supports any OpenAI-compatible gateway/API (Mistral, xAI, Together, Fireworks, LiteLLM, vLLM...). Optionally configure a custom balance endpoint & JSON path.',
  },
};

/**
 * Public reference API pricing catalog (USD per 1M tokens) for equivalent cost calculation.
 * Never fabricates pricing for unknown models: unresolved IDs explicitly return null cost.
 */
export const MODEL_PRICING_CATALOG: Record<string, ModelPricingEntry> = {
  // --- Google Antigravity / Gemini 4 Series ---
  'gemini-4-neon': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'neon-4', family: 'Gemini' },
  'gemini-4-neon-xhigh': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'neon-4-xhigh', family: 'Gemini' },
  'gemini-4-neon-high': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'neon-4-high', family: 'Gemini' },
  'gemini-4-neon-medium': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'neon-4', family: 'Gemini' },
  'gemini-4-neon-low': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'neon-4-low', family: 'Gemini' },
  'gemini-4-carbon': {
    input: 2.0, cache: 0.1, output: 10.0, contextLimit: 1_000_000, short: 'carbon-4', family: 'Gemini',
    phases: [
      { until: '2026-12-01T00:00:00Z', input: 2.0, cache: 0.1, output: 10.0 },
      { from: '2026-12-01T00:00:00Z', input: 4.0, cache: 0.2, output: 20.0 },
    ],
  },
  'gemini-4-argon': {
    input: 2.0, cache: 0.1, output: 10.0, contextLimit: 1_000_000, short: 'argon-4', family: 'Gemini',
    phases: [
      { until: '2026-12-01T00:00:00Z', input: 2.0, cache: 0.1, output: 10.0 },
      { from: '2026-12-01T00:00:00Z', input: 4.0, cache: 0.2, output: 20.0 },
    ],
  },
  'gemini-4-hydrogen': { input: 1.5, cache: 0.075, output: 7.5, contextLimit: 1_000_000, short: 'hydrogen-4', family: 'Gemini' },
  'gemini-4-helium': { input: 1.5, cache: 0.075, output: 7.5, contextLimit: 1_000_000, short: 'helium-4', family: 'Gemini' },
  'gemini-helium': { input: 1.5, cache: 0.075, output: 7.5, contextLimit: 1_000_000, short: 'helium', family: 'Gemini' },
  'gemini-4-helix': { input: 0.3, cache: 0.015, output: 2.5, contextLimit: 1_000_000, short: 'helix-4', family: 'Gemini' },
  'gemini-pro-orchestrator': {
    input: 2.0, cache: 0.1, output: 10.0, contextLimit: 1_000_000, short: 'orch-carbon', family: 'Gemini',
    phases: [
      { until: '2026-12-01T00:00:00Z', input: 2.0, cache: 0.1, output: 10.0 },
      { from: '2026-12-01T00:00:00Z', input: 4.0, cache: 0.2, output: 20.0 },
    ],
  },
  'gemini-pro-orchestrator-neon': { input: 3.0, cache: 0.15, output: 15.0, contextLimit: 1_000_000, short: 'orch-neon', family: 'Gemini' },
  'gemini-flash-worker-agy': { input: 1.5, cache: 0.075, output: 7.5, contextLimit: 1_000_000, short: 'worker-hydrogen', family: 'Gemini' },

  // --- Gemini 3.x / 2.5 Series ---
  'gemini-3.8-flash': {
    input: 0.75, cache: 0.075, output: 3.75, contextLimit: 1_000_000, short: 'flash-3.8', family: 'Gemini',
    phases: [
      { until: '2027-01-01T00:00:00Z', input: 0.75, cache: 0.075, output: 3.75 },
      { from: '2027-01-01T00:00:00Z', input: 1.5, cache: 0.15, output: 7.5 },
    ],
  },
  'gemini-3.8-flash-low': { input: 0.3, cache: 0.03, output: 2.5, contextLimit: 1_000_000, short: 'flash-3.8-low', family: 'Gemini' },
  'gemini-3.7-flash': { input: 0.75, cache: 0.075, output: 3.75, contextLimit: 1_000_000, short: 'flash-3.7', family: 'Gemini' },
  'gemini-3.6-flash': { input: 0.75, cache: 0.075, output: 3.75, contextLimit: 1_000_000, short: 'flash-3.6', family: 'Gemini' },
  'gemini-3.5-flash': { input: 1.5, cache: 0.15, output: 9.0, contextLimit: 1_000_000, short: 'flash-3.5', family: 'Gemini' },
  'gemini-3.5-flash-lite': { input: 0.3, cache: 0.03, output: 2.5, contextLimit: 1_000_000, short: 'flash-3.5-lite', family: 'Gemini' },
  'gemini-3.1-pro': { input: 2.0, cache: 0.2, output: 12.0, contextLimit: 1_000_000, short: 'pro-3.1', family: 'Gemini' },
  'gemini-3.1-flash-lite': { input: 0.25, cache: 0.025, output: 1.5, contextLimit: 1_000_000, short: 'flash-3.1-lite', family: 'Gemini' },
  'gemini-3-flash': { input: 0.5, cache: 0.05, output: 3.0, contextLimit: 1_000_000, short: 'flash-3', family: 'Gemini' },
  'gemini-2.5-pro': { input: 1.25, cache: 0.125, output: 10.0, contextLimit: 1_000_000, short: 'pro-2.5', family: 'Gemini' },
  'gemini-2.5-flash': { input: 0.3, cache: 0.03, output: 2.5, contextLimit: 1_000_000, short: 'flash-2.5', family: 'Gemini' },
  'gemini-2.5-flash-lite': { input: 0.1, cache: 0.01, output: 0.4, contextLimit: 1_000_000, short: 'flash-2.5-lite', family: 'Gemini' },
  'gemini-2.0-flash': { input: 0.1, cache: 0.025, output: 0.4, contextLimit: 1_000_000, short: 'flash-2.0', family: 'Gemini' },

  // --- Anthropic Claude Series ---
  'claude-fable-5-2': { input: 8.0, cache: 0.2, output: 40.0, contextLimit: 1_000_000, short: 'fable-5.2', family: 'Claude' },
  'claude-fable-5-1': { input: 10.0, cache: 0.25, output: 50.0, contextLimit: 1_000_000, short: 'fable-5.1', family: 'Claude' },
  'claude-fable-5': { input: 10.0, cache: 1.0, output: 50.0, contextLimit: 1_000_000, short: 'fable-5', family: 'Claude' },
  'claude-opus-5-6': { input: 4.0, cache: 0.2, output: 20.0, contextLimit: 1_000_000, short: 'opus-5.6', family: 'Claude' },
  'claude-opus-5-5': { input: 4.0, cache: 0.2, output: 20.0, contextLimit: 1_000_000, short: 'opus-5.5', family: 'Claude' },
  'claude-opus-5': { input: 5.0, cache: 0.5, output: 25.0, contextLimit: 1_000_000, short: 'opus-5', family: 'Claude' },
  'claude-opus-4-8': { input: 5.0, cache: 0.5, output: 25.0, contextLimit: 1_000_000, short: 'opus-4.8', family: 'Claude' },
  'claude-opus-4-7': { input: 5.0, cache: 0.5, output: 25.0, contextLimit: 1_000_000, short: 'opus-4.7', family: 'Claude' },
  'claude-opus-4-6': { input: 5.0, cache: 0.5, output: 25.0, contextLimit: 1_000_000, short: 'opus-4.6', family: 'Claude' },
  'claude-opus-4-5': { input: 5.0, cache: 0.5, output: 25.0, contextLimit: 200_000, short: 'opus-4.5', family: 'Claude' },
  'claude-sonnet-5-6': { input: 2.0, cache: 0.1, output: 10.0, contextLimit: 1_000_000, short: 'sonnet-5.6', family: 'Claude' },
  'claude-sonnet-5-5': { input: 2.0, cache: 0.1, output: 10.0, contextLimit: 1_000_000, short: 'sonnet-5.5', family: 'Claude' },
  'claude-sonnet-5': { input: 2.0, cache: 0.2, output: 10.0, contextLimit: 1_000_000, short: 'sonnet-5', family: 'Claude' },
  'claude-sonnet-4-6': { input: 3.0, cache: 0.3, output: 15.0, contextLimit: 1_000_000, short: 'sonnet-4.6', family: 'Claude' },
  'claude-sonnet-4-5': { input: 3.0, cache: 0.3, output: 15.0, contextLimit: 200_000, short: 'sonnet-4.5', family: 'Claude' },
  'claude-3-7-sonnet': { input: 3.0, cache: 0.3, output: 15.0, contextLimit: 200_000, short: 'sonnet-3.7', family: 'Claude' },
  'claude-3-5-sonnet': { input: 3.0, cache: 0.3, output: 15.0, contextLimit: 200_000, short: 'sonnet-3.5', family: 'Claude' },
  'claude-haiku-5-5': { input: 0.1, cache: 0.01, output: 0.5, contextLimit: 1_000_000, short: 'haiku-5.5', family: 'Claude' },
  'claude-haiku-4-5': { input: 1.0, cache: 0.1, output: 5.0, contextLimit: 200_000, short: 'haiku-4.5', family: 'Claude' },
  'claude-3-5-haiku': { input: 0.8, cache: 0.08, output: 4.0, contextLimit: 200_000, short: 'haiku-3.5', family: 'Claude' },

  // --- OpenAI GPT / o-Series ---
  'gpt-6.3-astra': { input: 8.0, cache: 0.4, output: 40.0, contextLimit: 400_000, short: 'gpt-6.3-astra', family: 'GPT' },
  'gpt-6.2-astra': { input: 8.0, cache: 0.4, output: 40.0, contextLimit: 400_000, short: 'gpt-6.2-astra', family: 'GPT' },
  'gpt-6-luna': { input: 0.1, cache: 0.01, output: 0.5, contextLimit: 400_000, short: 'gpt-6-luna', family: 'GPT' },
  'gpt-5.6-luna': { input: 0.2, cache: 0.02, output: 1.2, contextLimit: 400_000, short: 'gpt-5.6-luna', family: 'GPT' },
  'gpt-6.2-sol': { input: 2.0, cache: 0.1, output: 10.0, contextLimit: 400_000, short: 'gpt-6.2-sol', family: 'GPT' },
  'gpt-5.4': { input: 2.5, cache: 0.25, output: 15.0, contextLimit: 400_000, short: 'gpt-5.4', family: 'GPT' },
  'gpt-5.4-mini': { input: 0.75, cache: 0.075, output: 4.5, contextLimit: 400_000, short: 'gpt-5.4-mini', family: 'GPT' },
  'gpt-5': { input: 1.25, cache: 0.125, output: 10.0, contextLimit: 400_000, short: 'gpt-5', family: 'GPT' },
  'gpt-5-mini': { input: 0.25, cache: 0.025, output: 2.0, contextLimit: 400_000, short: 'gpt-5-mini', family: 'GPT' },
  'gpt-4.1': { input: 2.0, cache: 0.5, output: 8.0, contextLimit: 1_000_000, short: 'gpt-4.1', family: 'GPT' },
  'gpt-4.1-mini': { input: 0.4, cache: 0.1, output: 1.6, contextLimit: 1_000_000, short: 'gpt-4.1-mini', family: 'GPT' },
  'gpt-4o': { input: 2.5, cache: 1.25, output: 10.0, contextLimit: 128_000, short: 'gpt-4o', family: 'GPT' },
  'gpt-4o-mini': { input: 0.15, cache: 0.075, output: 0.6, contextLimit: 128_000, short: 'gpt-4o-mini', family: 'GPT' },
  'o3': { input: 2.0, cache: 0.5, output: 8.0, contextLimit: 200_000, short: 'o3', family: 'GPT' },
  'o4-mini': { input: 1.1, cache: 0.275, output: 4.4, contextLimit: 200_000, short: 'o4-mini', family: 'GPT' },

  // --- DeepSeek ---
  'deepseek-chat': { input: 0.27, cache: 0.07, output: 1.1, contextLimit: 128_000, short: 'deepseek-v3', family: 'DeepSeek' },
  'deepseek-reasoner': { input: 0.55, cache: 0.14, output: 2.19, contextLimit: 128_000, short: 'deepseek-r1', family: 'DeepSeek' },
  'deepseek-v3': { input: 0.27, cache: 0.07, output: 1.1, contextLimit: 128_000, short: 'deepseek-v3', family: 'DeepSeek' },
  'deepseek-r1': { input: 0.55, cache: 0.14, output: 2.19, contextLimit: 128_000, short: 'deepseek-r1', family: 'DeepSeek' },

  // --- Groq / Llama / Open models ---
  'llama-3.3-70b-versatile': { input: 0.59, cache: 0.59, output: 0.79, contextLimit: 128_000, short: 'llama-3.3-70b', family: 'Llama' },
  'llama-3.1-8b-instant': { input: 0.05, cache: 0.05, output: 0.08, contextLimit: 128_000, short: 'llama-3.1-8b', family: 'Llama' },
  'llama-4-scout': { input: 0.11, cache: 0.11, output: 0.34, contextLimit: 128_000, short: 'llama-4-scout', family: 'Llama' },
  'llama-4-maverick': { input: 0.2, cache: 0.2, output: 0.6, contextLimit: 128_000, short: 'llama-4-mav', family: 'Llama' },
};

const EFFORT_TIER_RE = /-(?:tiered|xhigh|high|medium|low|max|extra-low|preview|thinking|latest|fast|customtools)$/i;

/**
 * Resolve model pricing & identity cleanly from raw model ID (handles OpenRouter vendor prefixes,
 * `models/` Gemini prefixes, date suffixes, and effort/tier suffixes like `-tiered-high` or `-xhigh`).
 */
export function resolveModelPricing(rawModelId: string, timestampMs?: number): {
  modelId: string;
  short: string;
  family: ModelFamily;
  pricing: { input: number; cache: number; output: number; contextLimit: number } | null;
} {
  const clean = String(rawModelId || 'unknown').trim();
  if (!clean || clean === 'unknown') {
    return { modelId: 'unknown', short: 'unknown', family: 'Other', pricing: null };
  }

  // Strip vendor prefix (e.g. "google/gemini-2.5-pro", "anthropic/claude-sonnet-4-5", "models/gemini-2.5-flash")
  let normalized = clean
    .replace(/^models\//i, '')
    .replace(/^(?:google|anthropic|openai|deepseek|meta-llama|groq)\//i, '')
    .replace(/:\w+$/, '') // OpenRouter ":free", ":nitro"
    .toLowerCase();

  // Extract effort suffix for nice compact display if we fall back to base key
  const effortMatch = normalized.match(/-(xhigh|high|medium|low|max)$/i);
  const effortSuffix = effortMatch ? `-${effortMatch[1].toLowerCase()}` : '';

  const tryLookup = (key: string): ModelPricingEntry | null => MODEL_PRICING_CATALOG[key] ?? null;

  let entry = tryLookup(normalized);

  // Strip date suffixes like -20250514 or -2025-05-14
  if (!entry) {
    const noDate = normalized.replace(/-\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
    entry = tryLookup(noDate);
    if (entry) normalized = noDate;
  }

  // Progressively strip effort/tier modifiers (e.g. gemini-4-hydrogen-tiered-high -> gemini-4-hydrogen)
  if (!entry) {
    let candidate = normalized.replace(/-\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
    for (let i = 0; i < 4; i++) {
      const stripped = candidate.replace(EFFORT_TIER_RE, '');
      if (stripped === candidate) break;
      candidate = stripped;
      const found = tryLookup(candidate);
      if (found) {
        entry = found;
        break;
      }
    }
  }

  // Prefix fallback only for very close version aliases (longest key match)
  if (!entry) {
    let bestKey = '';
    for (const k of Object.keys(MODEL_PRICING_CATALOG)) {
      if (normalized.startsWith(k + '-') && k.length > bestKey.length) {
        bestKey = k;
      }
    }
    if (bestKey) entry = MODEL_PRICING_CATALOG[bestKey];
  }

  if (!entry) {
    const family = inferFamilyFromId(normalized);
    return {
      modelId: clean,
      short: compactFallbackName(normalized),
      family,
      pricing: null,
    };
  }

  let input = entry.input;
  let cache = entry.cache;
  let output = entry.output;
  if (entry.phases && entry.phases.length > 0 && Number.isFinite(timestampMs)) {
    const ts = Number(timestampMs);
    for (const phase of entry.phases) {
      const fromMs = phase.from ? Date.parse(phase.from) : -Infinity;
      const untilMs = phase.until ? Date.parse(phase.until) : Infinity;
      if (ts >= fromMs && ts < untilMs) {
        input = phase.input;
        cache = phase.cache;
        output = phase.output;
        break;
      }
    }
  }

  const short =
    effortSuffix && !entry.short.endsWith(effortSuffix) && effortSuffix !== '-medium'
      ? `${entry.short}${effortSuffix}`
      : entry.short;

  return {
    modelId: clean,
    short,
    family: entry.family,
    pricing: { input, cache, output, contextLimit: entry.contextLimit },
  };
}

export function inferFamilyFromId(modelId: string): ModelFamily {
  const s = modelId.toLowerCase();
  if (/gemini|gemma|neon|carbon|hydrogen|helium|argon|helix|orchestrator/.test(s)) return 'Gemini';
  if (/claude|opus|sonnet|haiku|fable/.test(s)) return 'Claude';
  if (/\bgpt\b|gpt-|chatgpt|\bo[134](?:-|$)/.test(s)) return 'GPT';
  if (/deepseek/.test(s)) return 'DeepSeek';
  if (/llama|mixtral|mistral|qwen/.test(s)) return 'Llama';
  return 'Other';
}

function compactFallbackName(id: string): string {
  const trimmed = id.replace(/^(?:gemini|claude|openai)-/i, '');
  return trimmed.length > 26 ? `${trimmed.slice(0, 24)}…` : trimmed;
}

export function computeStepCostUsd(
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  pricing: { input: number; cache: number; output: number } | null
): { costUsd: number | null; cacheSavingsUsd: number | null } {
  if (!pricing) return { costUsd: null, cacheSavingsUsd: null };
  const inCost = (Math.max(0, inputTokens) / 1_000_000) * pricing.input;
  const cacheCost = (Math.max(0, cacheReadTokens) / 1_000_000) * pricing.cache;
  const outCost = (Math.max(0, outputTokens) / 1_000_000) * pricing.output;
  const savings = (Math.max(0, cacheReadTokens) / 1_000_000) * Math.max(0, pricing.input - pricing.cache);
  return {
    costUsd: +(inCost + cacheCost + outCost).toFixed(6),
    cacheSavingsUsd: +savings.toFixed(6),
  };
}
