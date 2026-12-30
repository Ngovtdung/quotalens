import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { PROVIDER_PRESETS } from '../shared/pricing-catalog.js';
import type {
  CurrencyCode,
  DashboardPayload,
  OrcaAgentSessionSummary,
  ProviderKind,
  QuotaPoolStatus,
  RangeId,
  SourceFilter,
  UserSettings,
} from '../shared/types.js';
import {
  applyAntigravityGatewayForProvider,
  applyAntigravityGatewayHub,
  disableAntigravityGateway,
  readAntigravityGatewayState,
  resolveAntigravityConfigPath,
  resolveWireProtocolForKind,
} from '../server/antigravity-gateway.js';
import {
  MeteringProxyServer,
  probeQuotaLensProxyHealth,
  stopDetachedProxyIfOwned,
} from '../server/metering-proxy.js';
import { syncAllEnabledProviders, syncSingleProvider, type FetchFn } from '../server/provider-sync.js';
import { ProviderVault } from '../server/provider-vault.js';
import { buildDashboardPayload, computeQuotaPools } from '../server/quota-engine.js';
import {
  buildConciseModelSummary,
  buildMarkdownReport,
  buildStepsCsvReport,
} from '../server/report-export.js';
import { SettingsStore } from '../server/settings-store.js';
import { LocalTranscriptScanner } from '../server/transcript-scanner.js';
import { SystemMonitor, type MonitorOptions, type SnapshotInput } from '../system/monitor.js';
import type { SystemRange, SystemSnapshot, UsageBoard } from '../system/types.js';
import { usageCsv, usageJson, usageMarkdown, usageSummary } from '../system/usage-report.js';

export interface Disposable {
  dispose(): void;
}

export interface OrcaWorkerApi {
  api: { major: number; minor: number };
  grantedCapabilities?: readonly string[];
  host: {
    has(method: string): boolean;
    call<T = unknown>(
      method: string,
      params?: Record<string, unknown>,
      options?: { signal?: AbortSignal }
    ): Promise<T>;
  };
  commands: {
    register(
      id: string,
      handler: (args?: unknown, ctx?: { signal?: AbortSignal }) => unknown | Promise<unknown>
    ): Disposable;
  };
  panels: {
    handle(
      name: string,
      handler: (
        input?: Record<string, unknown>,
        ctx?: { panel?: string; signal?: AbortSignal }
      ) => unknown | Promise<unknown>
    ): Disposable;
    post(event: string, payload: unknown, options?: { panel?: string }): void;
  };
  log(message: string): void;
}

export interface OrcaWorkerOptions {
  dataDir?: string;
  geminiDir?: string;
  fetchFn?: FetchFn;
  extraTranscriptDirs?: string[];
  nowFn?: () => number;
  system?: Omit<MonitorOptions, 'dataDir' | 'now' | 'log'>;
}

export interface StatusBarPayload {
  id: string;
  text: string;
  icon: 'gauge';
  tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
  tooltip: string;
}

export interface OrcaWorkerRuntime {
  settingsStore: SettingsStore;
  vault: ProviderVault;
  scanner: LocalTranscriptScanner;
  proxy: MeteringProxyServer;
  buildSnapshot: (opts?: { range?: RangeId; sourceFilter?: SourceFilter }) => Promise<DashboardPayload>;
  updateStatusBar: (payload?: DashboardPayload) => Promise<StatusBarPayload>;
  system: SystemMonitor | null;
  dispose: () => Promise<void>;
}

const ALERT_NOTIFY_COOLDOWN_MS = 30 * 60 * 1000;
const PROXY_POLL_INTERVAL_MS = 15_000;
const RANGE_IDS: RangeId[] = ['today', '7d', '14d', '30d', 'all'];
const MIRRORED_SETTING_KEYS = [
  'currency',
  'autoSyncIntervalSec',
  'systemScanIntervalSec',
  'proxyPort',
  'alertWarnPct',
  'alertCriticalPct',
] as const;

let activeRuntime: OrcaWorkerRuntime | null = null;

export function resolveOrcaDataDir(explicitDir?: string): string {
  if (explicitDir && explicitDir.trim()) return resolve(explicitDir);
  if (process.env.QUOTALENS_DATA_DIR && !process.env.QUOTALENS_DATA_DIR.includes('${')) {
    return resolve(process.env.QUOTALENS_DATA_DIR);
  }
  // Automatically share QuotaLens vault, usage ledger, and proxy settings with Antigravity when present
  const geminiRoot = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  const sharedAgyDir = join(geminiRoot, 'antigravity', 'plugin_data', 'quota-lens');
  if (
    existsSync(join(sharedAgyDir, 'providers.enc.json')) ||
    existsSync(join(sharedAgyDir, '.vault.key')) ||
    existsSync(join(geminiRoot, 'config', 'plugins', 'quota-lens'))
  ) {
    return sharedAgyDir;
  }
  const base = process.env.ORCA_USER_DATA_PATH || join(homedir(), '.quotalens');
  return join(base, 'quotalens-data');
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function formatCompactMoney(usd: number, currency: CurrencyCode, fxRates: Record<CurrencyCode, number>): string {
  const rate = fxRates[currency] || 1;
  const val = usd * rate;
  if (currency === 'VND') return `${Math.round(val).toLocaleString('en-US')}₫`;
  if (currency === 'JPY') return `¥${Math.round(val)}`;
  const sym = currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : currency === 'CNY' ? '¥' : '$';
  return `${sym}${val < 10 ? val.toFixed(2) : val.toFixed(1)}`;
}

export function computeStatusBarState(payload: DashboardPayload): StatusBarPayload {
  const enabledProviders = payload.providers.filter((p) => p.enabled);
  const totalTodayReqs = enabledProviders.reduce((acc, p) => acc + p.proxyStats.requestsToday, 0);
  const totalTodayCost = enabledProviders.reduce((acc, p) => acc + p.proxyStats.costTodayUsd, 0);
  const apiAlerts = payload.alerts.filter((a) => a.id.startsWith('prov-'));
  const hasCriticalAlert = apiAlerts.some((a) => a.severity === 'critical');
  const hasWarnAlert = apiAlerts.some((a) => a.severity === 'warning');
  const cur = payload.settings.currency;
  const fx = payload.settings.fxRates;

  if (enabledProviders.length === 0) {
    const proxySuffix = payload.proxy.running ? ` · Proxy :${payload.proxy.port}` : '';
    return {
      id: 'api-quota',
      text: truncate(`API: +Attach${proxySuffix}`, 64),
      icon: 'gauge',
      tone: 'neutral',
      tooltip: truncate(
        'QuotaLens — Open the QuotaLens sidebar panel to attach Gemini, OpenRouter, DeepSeek, OpenAI, Anthropic, Groq, or custom APIs.',
        256
      ),
    };
  }

  // Pick tightest budget ratio or lowest live balance to highlight in the status bar
  let worstBudgetPct = -1;
  let worstBudgetStr = '';
  let lowestBalanceUsd = Infinity;
  let lowestBalanceStr = '';
  let hasSyncError = false;
  let hasSyncWarn = false;

  for (const p of enabledProviders) {
    if (p.sync.status === 'error') hasSyncError = true;
    if (p.sync.status === 'warning') hasSyncWarn = true;

    if (typeof p.sync.balanceUsd === 'number' && p.sync.balanceUsd < lowestBalanceUsd) {
      lowestBalanceUsd = p.sync.balanceUsd;
      lowestBalanceStr = formatCompactMoney(p.sync.balanceUsd, cur, fx);
    }

    const spendUnknown =
      typeof p.sync.usageMonthlyUsd !== 'number' && p.proxyStats.costMonthUsd === 0 && p.proxyStats.unpricedMonth > 0;
    if (p.monthlyBudgetUsd && p.monthlyBudgetUsd > 0 && !spendUnknown) {
      const spend = p.sync.usageMonthlyUsd ?? p.proxyStats.costMonthUsd;
      const pct = (spend / p.monthlyBudgetUsd) * 100;
      if (pct > worstBudgetPct) {
        worstBudgetPct = pct;
        worstBudgetStr = `${formatCompactMoney(spend, cur, fx)}/${formatCompactMoney(p.monthlyBudgetUsd, cur, fx)}`;
      }
    }
  }

  let text: string;
  if (worstBudgetPct >= payload.settings.alertWarnPct && worstBudgetStr) {
    text = `API ${Math.round(worstBudgetPct)}% · ${worstBudgetStr}`;
  } else if (Number.isFinite(lowestBalanceUsd)) {
    text =
      totalTodayReqs > 0
        ? `API ${lowestBalanceStr} · ${totalTodayReqs} req`
        : `API ${lowestBalanceStr}`;
  } else if (worstBudgetPct >= 0 && worstBudgetStr) {
    text =
      totalTodayReqs > 0
        ? `API ${Math.round(worstBudgetPct)}% · ${totalTodayReqs} req`
        : `API ${Math.round(worstBudgetPct)}% · ${worstBudgetStr}`;
  } else {
    text = `${enabledProviders.length} API${enabledProviders.length > 1 ? 's' : ''} · ${totalTodayReqs} req`;
  }

  let tone: StatusBarPayload['tone'] = 'success';
  if (hasCriticalAlert || hasSyncError || (Number.isFinite(lowestBalanceUsd) && lowestBalanceUsd <= 0.2)) {
    tone = 'danger';
  } else if (
    hasWarnAlert ||
    hasSyncWarn ||
    (Number.isFinite(lowestBalanceUsd) && lowestBalanceUsd <= 1.0)
  ) {
    tone = 'warning';
  }

  const tipLines = enabledProviders.slice(0, 4).map((p) => {
    const bal =
      typeof p.sync.balanceRaw === 'number' && p.sync.balanceCurrency
        ? `${p.sync.balanceRaw.toFixed(2)} ${p.sync.balanceCurrency}`
        : p.sync.message;
    return `${p.name}: ${bal}`;
  });
  const proxyInfo = payload.proxy.running
    ? `Proxy :${payload.proxy.port} (${totalTodayReqs} req, ${formatCompactMoney(totalTodayCost, cur, fx)} today)`
    : 'Proxy off';
  const tooltip = truncate(`${tipLines.join(' | ')} — ${proxyInfo} (Click to sync)`, 256);

  return {
    id: 'api-quota',
    text: truncate(text, 64),
    icon: 'gauge',
    tone,
    tooltip,
  };
}

const TONE_RANK: StatusBarPayload['tone'][] = ['neutral', 'accent', 'success', 'warning', 'danger'];

export function withTightestLimit(
  base: StatusBarPayload,
  tightest: SystemSnapshot['tightest'],
  settings: Pick<UserSettings, 'alertWarnPct' | 'alertCriticalPct'>
): StatusBarPayload {
  if (!tightest || tightest.usedPct === null) return base;
  const { usedPct, windowMinutes, resetsAt } = tightest;
  const agent = tightest.agent === 'api' ? tightest.label : tightest.agent.replace(/^./, (c) => c.toUpperCase());
  const span =
    windowMinutes === 43_200 ? 'tháng' : windowMinutes % 1440 === 0 ? `${windowMinutes / 1440}d` : `${+(windowMinutes / 60).toFixed(1)}h`;
  const reset = resetsAt
    ? new Date(resetsAt).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
    : '';
  const tone: StatusBarPayload['tone'] =
    usedPct >= settings.alertCriticalPct ? 'danger' : usedPct >= settings.alertWarnPct ? 'warning' : 'success';
  return {
    ...base,
    text: truncate(`${truncate(agent, 40)} ${span} ${Math.round(usedPct)}%`, 64),
    tone: TONE_RANK.indexOf(base.tone) > TONE_RANK.indexOf(tone) ? base.tone : tone,
    tooltip: truncate(
      `Hạn mức sát nhất: ${tightest.label}, đã dùng ${usedPct}%${reset ? `, đặt lại ${reset}` : ''} | ${base.text} | ${base.tooltip}`,
      256
    ),
  };
}

function normalizeOrcaSessions(raw: unknown): OrcaAgentSessionSummary[] {
  const list = Array.isArray((raw as { sessions?: unknown[] })?.sessions)
    ? (raw as { sessions: Record<string, unknown>[] }).sessions
    : Array.isArray(raw)
      ? (raw as Record<string, unknown>[])
      : [];

  const result: OrcaAgentSessionSummary[] = [];
  for (const item of list.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const sessionId = String(item.sessionId || item.id || '').trim();
    if (!sessionId) continue;
    const title = `Phiên ${sessionId.slice(0, 8)}`;
    const agent = String(item.agent || item.agentKind || 'agent').trim();
    const workspace = typeof item.workspace === 'string'
      ? item.workspace
      : typeof item.workspaceName === 'string'
        ? item.workspaceName
        : undefined;
    const branch = typeof item.branch === 'string' ? item.branch : undefined;
    const messageCount =
      typeof item.messageCount === 'number' && Number.isFinite(item.messageCount)
        ? item.messageCount
        : undefined;
    const tokenCount =
      typeof item.tokenCount === 'number' && Number.isFinite(item.tokenCount)
        ? item.tokenCount
        : typeof item.totalTokens === 'number' && Number.isFinite(item.totalTokens)
          ? item.totalTokens
          : undefined;
    const lastAtRaw = item.updatedAt ?? item.lastActivityAt ?? item.lastAt ?? item.createdAt;
    const lastAt =
      typeof lastAtRaw === 'string'
        ? lastAtRaw
        : typeof lastAtRaw === 'number' && Number.isFinite(lastAtRaw)
          ? new Date(lastAtRaw).toISOString()
          : undefined;
    result.push({
      sessionId,
      title: truncate(title, 80),
      agent,
      ...(workspace ? { workspace } : {}),
      ...(branch ? { branch } : {}),
      ...(messageCount !== undefined ? { messageCount } : {}),
      ...(tokenCount !== undefined ? { totalTokens: tokenCount } : {}),
      ...(lastAt ? { lastAt } : {}),
    });
  }
  return result;
}

export async function createOrcaWorkerRuntime(
  orca: OrcaWorkerApi,
  opts: OrcaWorkerOptions = {}
): Promise<OrcaWorkerRuntime> {
  const dataDir = resolveOrcaDataDir(opts.dataDir);
  mkdirSync(dataDir, { recursive: true });
  const fetchFn = opts.fetchFn || fetch;
  const nowFn = opts.nowFn || Date.now;

  const settingsStore = new SettingsStore(dataDir);
  const vault = new ProviderVault(dataDir);
  const scanner = new LocalTranscriptScanner();
  const proxy = new MeteringProxyServer(vault);

  const disposables: Disposable[] = [];
  const lastNotifiedAt = new Map<string, number>();
  let autoSyncTimer: ReturnType<typeof setInterval> | null = null;
  let proxyPollTimer: ReturnType<typeof setInterval> | null = null;
  let activeRange: RangeId = '7d';
  let activeSourceFilter: SourceFilter = 'all';
  let lastPostedSig = '';
  let disposed = false;

  const safeHostCall = async <T = unknown>(
    method: string,
    params?: Record<string, unknown>
  ): Promise<T | null> => {
    if (disposed || !orca.host.has(method)) return null;
    try {
      return await orca.host.call<T>(method, params);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      try {
        orca.log(`[quota-lens] host call ${method} failed: ${msg}`);
      } catch {
        // Ignore logging errors during shutdown
      }
      return null;
    }
  };

  // Pull declared Orca Settings into SettingsStore on boot
  const mergeHostSettings = async () => {
    const res = await safeHostCall<{ settings?: Record<string, unknown> }>('settings.get');
    const hostSettings = res?.settings;
    if (!hostSettings || typeof hostSettings !== 'object') return;
    const patch: Partial<UserSettings> = {};
    for (const key of MIRRORED_SETTING_KEYS) {
      const val = hostSettings[key];
      if (val !== undefined && val !== null) {
        (patch as Record<string, unknown>)[key] = val;
      }
    }
    if (Object.keys(patch).length > 0) {
      settingsStore.update(patch);
    }
  };

  const mirrorSettingsToHost = async (patch: Record<string, unknown>) => {
    for (const key of MIRRORED_SETTING_KEYS) {
      if (patch[key] !== undefined) {
        await safeHostCall('settings.set', { key, value: patch[key] });
      }
    }
  };

  const readOrcaSessions = async (): Promise<OrcaAgentSessionSummary[] | undefined> => {
    if (!orca.host.has('agent.listSessions')) return undefined;
    const raw = await safeHostCall('agent.listSessions');
    if (!raw) return undefined;
    return normalizeOrcaSessions(raw);
  };

  const buildSnapshot = async (snapOpts?: {
    range?: RangeId;
    sourceFilter?: SourceFilter;
  }): Promise<DashboardPayload> => {
    const settings = settingsStore.get();
    const scanDirs = [...(opts.extraTranscriptDirs || []), ...settings.scanTranscriptDirs];
    const scan = scanner.scan(scanDirs);
    const proxyStatus = proxy.getStatus(settings.proxyEnabled, settings.proxyPort);
    const providers = vault.toPublicConfigs(proxyStatus.port, nowFn());
    const payload = buildDashboardPayload({
      localSteps: scan.steps.map((s) => ({
        ...s,
        sessionTitle: `Phiên ${s.sessionId.slice(0, 8)}`,
        ...(s.errorMessage ? { errorMessage: 'Lượt bị lỗi' } : {}),
      })),
      proxySteps: vault.getProxySteps(),
      providers,
      proxy: proxyStatus,
      settings,
      scanMeta: {
        scannedDirs: scan.scannedDirs,
        transcriptFiles: scan.transcriptFiles,
        scanDurationMs: scan.scanDurationMs,
      },
      range: snapOpts?.range || '7d',
      sourceFilter: snapOpts?.sourceFilter || 'all',
      nowMs: nowFn(),
    });
    const orcaSessions = await readOrcaSessions();
    if (orcaSessions && orcaSessions.length > 0) {
      payload.orcaSessions = orcaSessions;
    }
    const agyCfgPath = resolveAntigravityConfigPath(opts.geminiDir);
    if (existsSync(agyCfgPath)) {
      payload.antigravityGateway = readAntigravityGatewayState(opts.geminiDir);
    }
    return payload;
  };

  let system: SystemMonitor | null = null;
  if (opts.system) {
    try {
      system = await SystemMonitor.create({
        ...opts.system,
        dataDir,
        now: nowFn,
        scanIntervalSec: () => settingsStore.get().systemScanIntervalSec,
        log: (m) => orca.log(`[quota-lens] ${m}`),
      });
    } catch (err) {
      orca.log(`[quota-lens] system monitor unavailable: ${err instanceof Error ? err.message : 'lỗi'}`);
    }
  }
  const systemInput = (payload?: DashboardPayload): SnapshotInput => {
    const { proxyEnabled, proxyPort } = settingsStore.get();
    const status = proxy.getStatus(proxyEnabled, proxyPort);
    return {
      providers: payload?.providers ?? vault.toPublicConfigs(status.port, nowFn()),
      proxySteps: vault.getProxySteps(),
      proxyRunning: status.running,
    };
  };
  const readUsage = (range: unknown, agent: unknown): UsageBoard => {
    if (!system) throw new Error('Không mở được kho số liệu toàn máy.');
    return system.usage(
      { range: RANGE_IDS.find((r) => r === range) ?? '7d', agent: typeof agent === 'string' ? agent.slice(0, 40) : '' },
      systemInput()
    );
  };
  const tryUsage = (range: unknown, agent: unknown): UsageBoard | null => {
    if (!system) return null;
    try {
      return readUsage(range, agent);
    } catch (err) {
      orca.log(`[quota-lens] system usage unreadable: ${err instanceof Error ? err.message : 'lỗi'}`);
      return null;
    }
  };
  let tightestFailed = false;
  const readTightest = (payload?: DashboardPayload): SystemSnapshot['tightest'] => {
    try {
      const best = system?.tightest(systemInput(payload)) ?? null;
      tightestFailed = false;
      return best;
    } catch {
      if (!tightestFailed) orca.log('[quota-lens] system index unreadable');
      tightestFailed = true;
      return null;
    }
  };
  let plainBar: StatusBarPayload | null = null;
  let sentBar = '';

  const maybeNotifyCriticalAlerts = async (payload: DashboardPayload) => {
    if (!orca.host.has('notifications.show')) return;
    const nowMs = nowFn();
    for (const alert of payload.alerts) {
      if (alert.severity !== 'critical') continue;
      if (alert.id.startsWith('pool:') && system?.measuresLimit('antigravity')) continue;
      const last = lastNotifiedAt.get(alert.id) || 0;
      if (nowMs - last < ALERT_NOTIFY_COOLDOWN_MS) continue;
      lastNotifiedAt.set(alert.id, nowMs);
      await safeHostCall('notifications.show', {
        title: `QuotaLens: ${truncate(alert.title, 90)}`,
        body: truncate(alert.detail, 180),
      });
    }
  };

  const updateStatusBar = async (given?: DashboardPayload): Promise<StatusBarPayload> => {
    const payload = given ?? (await buildSnapshot());
    plainBar = computeStatusBarState(payload);
    const sb = withTightestLimit(plainBar, readTightest(payload), payload.settings);
    sentBar = JSON.stringify(sb);
    await safeHostCall('statusBar.update', sb as unknown as Record<string, unknown>);
    await maybeNotifyCriticalAlerts(payload);
    return sb;
  };

  const snapshotSig = (p: DashboardPayload): string =>
    [
      p.range,
      p.sourceFilter,
      p.kpis.totalSteps,
      p.kpis.totalTokens,
      p.kpis.costUsd,
      p.proxy.running ? p.proxy.port : 0,
      p.providers.map((x) => `${x.id}:${x.sync.status}:${x.sync.lastSyncedAt || ''}:${x.proxyStats.requestsToday}`).join(','),
      p.alerts.length,
      p.latestSession?.lastAt || '',
      p.antigravityGateway?.enabled ? p.antigravityGateway.url || '1' : '0',
    ].join('|');

  const postUpdated = (payload: DashboardPayload, force = false) => {
    if (disposed) return;
    const sig = snapshotSig(payload);
    if (!force && sig === lastPostedSig) return;
    lastPostedSig = sig;
    try {
      orca.panels.post('quotalens.updated', { dashboard: payload });
    } catch {
      // Ignore fire-and-forget post errors when no panel is open
    }
  };

  const syncProxyPollTimer = () => {
    if (proxyPollTimer) {
      clearInterval(proxyPollTimer);
      proxyPollTimer = null;
    }
    const running = proxy.getStatus(settingsStore.get().proxyEnabled, settingsStore.get().proxyPort).running;
    if (running) {
      proxyPollTimer = setInterval(() => {
        if (disposed) return;
        void buildSnapshot({ range: activeRange, sourceFilter: activeSourceFilter })
          .then(async (snap) => {
            await updateStatusBar(snap);
            postUpdated(snap);
          })
          .catch(() => {});
      }, PROXY_POLL_INTERVAL_MS);
      proxyPollTimer.unref?.();
    }
  };

  const resetAutoSyncTimer = () => {
    if (autoSyncTimer) {
      clearInterval(autoSyncTimer);
      autoSyncTimer = null;
    }
    const sec = settingsStore.get().autoSyncIntervalSec;
    if (sec > 0) {
      autoSyncTimer = setInterval(() => {
        if (disposed) return;
        if (vault.listRaw().some((p) => p.enabled)) {
          void syncAllEnabledProviders(vault, fetchFn)
            .then(() => buildSnapshot({ range: activeRange, sourceFilter: activeSourceFilter }))
            .then(async (snap) => {
              await updateStatusBar(snap);
              postUpdated(snap);
            })
            .catch(() => {});
        }
      }, sec * 1000);
      autoSyncTimer.unref?.();
    }
  };

  const publishMutation = async (snapOpts?: { range?: RangeId; sourceFilter?: SourceFilter }) => {
    if (snapOpts?.range) activeRange = snapOpts.range;
    if (snapOpts?.sourceFilter) activeSourceFilter = snapOpts.sourceFilter;
    const dashboard = await buildSnapshot({
      range: activeRange,
      sourceFilter: activeSourceFilter,
    });
    await updateStatusBar(dashboard);
    postUpdated(dashboard, true);
    return dashboard;
  };

  // Boot: pull host settings, optionally start/adopt proxy, schedule timers, update status bar
  await mergeHostSettings();
  const initialSettings = settingsStore.get();
  const shouldAdoptExisting =
    !initialSettings.proxyEnabled &&
    initialSettings.proxyPort > 0 &&
    Boolean((await probeQuotaLensProxyHealth(initialSettings.proxyPort))?.ok);
  if (initialSettings.proxyEnabled || shouldAdoptExisting) {
    try {
      await proxy.start(initialSettings.proxyPort);
    } catch (err) {
      try {
        orca.log(`[quota-lens] proxy failed to start on boot: ${err instanceof Error ? err.message : String(err)}`);
      } catch {
        // Ignore
      }
    }
  }
  syncProxyPollTimer();
  resetAutoSyncTimer();

  // Register panel RPC handlers matching the MCP App contract
  disposables.push(
    orca.panels.handle('ql_get_dashboard', async (input) => {
      const args = (input || {}) as { range?: RangeId; sourceFilter?: SourceFilter };
      if (args.range) activeRange = args.range;
      if (args.sourceFilter) activeSourceFilter = args.sourceFilter;
      const dashboard = await buildSnapshot({
        range: activeRange,
        sourceFilter: activeSourceFilter,
      });
      lastPostedSig = snapshotSig(dashboard);
      await updateStatusBar(dashboard);
      return {
        providerPresets: PROVIDER_PRESETS,
        dashboard,
      };
    })
  );

  disposables.push(
    orca.panels.handle('ql_get_system', async (input) => {
      if (!system) throw new Error('Không mở được kho số liệu toàn máy.');
      const asked = (input as { range?: unknown } | undefined)?.range;
      const range: SystemRange = asked === 'today' || asked === '30d' ? asked : '7d';
      const orcaSessions = await readOrcaSessions();
      return { system: system.snapshot(range, { ...systemInput(), orcaSessions }) };
    })
  );

  disposables.push(
    orca.panels.handle('ql_get_usage', async (input) => {
      system?.watch(input?.fresh === true);
      return { usage: readUsage(input?.range, input?.agent) };
    })
  );

  disposables.push(
    orca.panels.handle('ql_save_settings', async (input) => {
      const args = (input || {}) as Record<string, unknown>;
      const { range, sourceFilter, ...patch } = args;
      settingsStore.update(patch as Partial<UserSettings>);
      await mirrorSettingsToHost(patch);
      resetAutoSyncTimer();
      const dashboard = await publishMutation({
        range: (range as RangeId | undefined) || '7d',
        sourceFilter: (sourceFilter as SourceFilter | undefined) || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_calibrate_pool', async (input) => {
      const args = (input || {}) as {
        poolId: QuotaPoolStatus['id'];
        remainingPct?: number;
        resetInMinutes?: number;
        resetAtIso?: string;
        clear?: boolean;
        range?: RangeId;
        sourceFilter?: SourceFilter;
      };
      const poolId = args.poolId;
      if (args.clear) {
        settingsStore.setCalibration(poolId, null);
      } else {
        const nowMs = nowFn();
        const resetAtIso =
          args.resetAtIso && Number.isFinite(Date.parse(args.resetAtIso))
            ? args.resetAtIso
            : new Date(
                nowMs +
                  (args.resetInMinutes ?? (poolId.endsWith('5h') ? 300 : 7 * 24 * 60)) * 60_000
              ).toISOString();
        const settings = settingsStore.get();
        const scanDirs = [...(opts.extraTranscriptDirs || []), ...settings.scanTranscriptDirs];
        const scan = scanner.scan(scanDirs);
        const tempSettings: UserSettings = {
          ...settings,
          calibrations: {
            ...settings.calibrations,
            [poolId]: {
              remainingPct: args.remainingPct ?? 100,
              resetAtIso,
              calibratedAtIso: new Date(nowMs).toISOString(),
              calibratedCostUsd: 0,
            },
          },
        };
        const pools = computeQuotaPools(scan.steps, tempSettings, nowMs);
        const matched = pools.find((p) => p.id === poolId);
        settingsStore.setCalibration(poolId, {
          remainingPct: args.remainingPct ?? 100,
          resetAtIso,
          calibratedAtIso: new Date(nowMs).toISOString(),
          calibratedCostUsd: matched?.usedUsd ?? 0,
        });
      }
      const dashboard = await publishMutation({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_upsert_provider', async (input) => {
      const args = (input || {}) as Record<string, unknown>;
      const record = vault.upsertProvider({
        id: typeof args.id === 'string' ? args.id : undefined,
        name: String(args.name || ''),
        kind: (args.kind as ProviderKind) || 'custom',
        enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
        baseUrl: typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
        authHeader: typeof args.authHeader === 'string' ? args.authHeader : undefined,
        authPrefix: typeof args.authPrefix === 'string' ? args.authPrefix : undefined,
        apiKey: typeof args.apiKey === 'string' ? args.apiKey : undefined,
        adminKey: typeof args.adminKey === 'string' ? args.adminKey : undefined,
        tierPreset: typeof args.tierPreset === 'string' ? args.tierPreset : undefined,
        monthlyBudgetUsd:
          args.monthlyBudgetUsd === null
            ? null
            : typeof args.monthlyBudgetUsd === 'number'
              ? args.monthlyBudgetUsd
              : undefined,
        rpmLimit:
          args.rpmLimit === null
            ? null
            : typeof args.rpmLimit === 'number'
              ? args.rpmLimit
              : undefined,
        tpmLimit:
          args.tpmLimit === null
            ? null
            : typeof args.tpmLimit === 'number'
              ? args.tpmLimit
              : undefined,
        rpdLimit:
          args.rpdLimit === null
            ? null
            : typeof args.rpdLimit === 'number'
              ? args.rpdLimit
              : undefined,
        customBalancePath:
          typeof args.customBalancePath === 'string' ? args.customBalancePath : undefined,
        customBalanceJsonPath:
          typeof args.customBalanceJsonPath === 'string' ? args.customBalanceJsonPath : undefined,
        allowLocalhost: typeof args.allowLocalhost === 'boolean' ? args.allowLocalhost : undefined,
      });

      if (args.syncNow !== false && record.enabled) {
        await syncSingleProvider(vault, record.id, fetchFn);
      }

      if (args.activateInAntigravity === true && record.enabled) {
        resolveWireProtocolForKind(record.kind);
        const port = settingsStore.get().proxyPort || 4319;
        await proxy.start(port);
        settingsStore.update({ proxyEnabled: true, proxyPort: port });
        syncProxyPollTimer();
        applyAntigravityGatewayForProvider(record, port, {
          defaultModelId: typeof args.defaultModelId === 'string' ? args.defaultModelId : undefined,
          geminiDir: opts.geminiDir,
        });
      }

      const dashboard = await publishMutation({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        savedProviderId: record.id,
        providerPresets: PROVIDER_PRESETS,
        dashboard,
      };
    })
  );

  disposables.push(
    orca.panels.handle('ql_delete_provider', async (input) => {
      const args = (input || {}) as { id?: string; range?: RangeId; sourceFilter?: SourceFilter };
      if (args.id) {
        const agyCfgPath = resolveAntigravityConfigPath(opts.geminiDir);
        if (existsSync(agyCfgPath)) {
          const gw = readAntigravityGatewayState(opts.geminiDir);
          if (gw.enabled && gw.activeProviderId === args.id) {
            disableAntigravityGateway(opts.geminiDir);
          }
        }
        vault.deleteProvider(args.id);
      }
      const dashboard = await publishMutation({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_set_antigravity_gateway', async (input) => {
      const args = (input || {}) as {
        enabled?: boolean;
        mode?: 'provider' | 'hub';
        providerId?: string;
        defaultModelId?: string;
        range?: RangeId;
        sourceFilter?: SourceFilter;
      };
      if (args.enabled) {
        const port = settingsStore.get().proxyPort || 4319;
        if (args.mode === 'hub') {
          const eligible = vault.listRaw().filter((p) => p.enabled && p.kind !== 'anthropic');
          if (eligible.length === 0) {
            throw new Error('Cần ít nhất 1 API tương thích OpenAI hoặc Gemini đang bật để chạy chế độ Multi-API Hub.');
          }
          await proxy.start(port);
          settingsStore.update({ proxyEnabled: true, proxyPort: port });
          syncProxyPollTimer();
          applyAntigravityGatewayHub(port, {
            defaultModelId: args.defaultModelId,
            geminiDir: opts.geminiDir,
          });
        } else {
          const rec = args.providerId ? vault.getRaw(args.providerId) : null;
          if (!rec) throw new Error('Provider not found.');
          resolveWireProtocolForKind(rec.kind);
          await proxy.start(port);
          settingsStore.update({ proxyEnabled: true, proxyPort: port });
          syncProxyPollTimer();
          applyAntigravityGatewayForProvider(rec, port, {
            defaultModelId: args.defaultModelId,
            geminiDir: opts.geminiDir,
          });
        }
      } else {
        disableAntigravityGateway(opts.geminiDir);
      }
      const dashboard = await publishMutation({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_sync_providers', async (input) => {
      const args = (input || {}) as { id?: string; range?: RangeId; sourceFilter?: SourceFilter };
      if (args.id) {
        await syncSingleProvider(vault, args.id, fetchFn);
      } else {
        await syncAllEnabledProviders(vault, fetchFn);
      }
      const dashboard = await publishMutation({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_toggle_proxy', async (input) => {
      const args = (input || {}) as {
        enabled?: boolean;
        port?: number;
        range?: RangeId;
        sourceFilter?: SourceFilter;
      };
      const targetPort = args.port ?? settingsStore.get().proxyPort;
      if (args.enabled) {
        await proxy.start(targetPort);
        settingsStore.update({ proxyEnabled: true, proxyPort: targetPort });
        await mirrorSettingsToHost({ proxyPort: targetPort });
      } else {
        if (proxy.isExternalRunning()) {
          await stopDetachedProxyIfOwned(dataDir, targetPort);
        }
        await proxy.stop();
        settingsStore.update({ proxyEnabled: false, proxyPort: targetPort });
      }
      syncProxyPollTimer();
      const dashboard = await publishMutation({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      return { dashboard };
    })
  );

  disposables.push(
    orca.panels.handle('ql_export_report', async (input) => {
      const args = (input || {}) as {
        format?: 'markdown' | 'csv' | 'json';
        range?: RangeId;
        sourceFilter?: SourceFilter;
        agent?: string;
      };
      const format = args.format || 'markdown';
      const payload = await buildSnapshot({
        range: args.range || '7d',
        sourceFilter: args.sourceFilter || 'all',
      });
      let text = '';
      let filename = `quotalens-${payload.range}`;
      const board = tryUsage(args.range, args.agent);
      if (format === 'markdown') {
        text = board ? usageMarkdown(board, payload) : buildMarkdownReport(payload);
        filename += '.md';
      } else if (format === 'csv') {
        text = board ? usageCsv(board) : buildStepsCsvReport(payload);
        filename += '.csv';
      } else {
        text = board ? usageJson(board, payload) : JSON.stringify(payload, null, 2);
        filename += '.json';
      }
      return { filename, format, text };
    })
  );

  // Register Orca command palette commands (also invoked by statusBarItem click)
  disposables.push(
    orca.commands.register('quotalens.syncAll', async () => {
      await syncAllEnabledProviders(vault, fetchFn);
      const dashboard = await publishMutation();
      const count = dashboard.providers.filter((p) => p.enabled).length;
      if (count === 0) {
        return 'QuotaLens: No APIs attached yet. Open the QuotaLens panel to add one.';
      }
      return `QuotaLens: Synced ${count} API${count > 1 ? 's' : ''}. ${computeStatusBarState(dashboard).text}`;
    })
  );

  disposables.push(
    orca.commands.register('quotalens.toggleProxy', async () => {
      const cur = settingsStore.get();
      if (proxy.getStatus(cur.proxyEnabled, cur.proxyPort).running) {
        if (proxy.isExternalRunning()) {
          await stopDetachedProxyIfOwned(dataDir, cur.proxyPort);
        }
        await proxy.stop();
        settingsStore.update({ proxyEnabled: false });
        syncProxyPollTimer();
        await publishMutation();
        return 'QuotaLens: Local metering proxy stopped.';
      }
      const st = await proxy.start(cur.proxyPort);
      settingsStore.update({ proxyEnabled: true, proxyPort: st.port });
      syncProxyPollTimer();
      await publishMutation();
      return `QuotaLens: Local metering proxy running at http://127.0.0.1:${st.port}`;
    })
  );

  disposables.push(
    orca.commands.register('quotalens.summary', async () => {
      const dashboard = await buildSnapshot();
      await updateStatusBar(dashboard);
      const board = tryUsage('7d', '');
      return board ? usageSummary(board, dashboard) : buildConciseModelSummary(dashboard);
    })
  );

  // Initial status bar paint
  await updateStatusBar();
  system?.start((changed) => {
    if (disposed || !plainBar) return;
    const sb = withTightestLimit(plainBar, readTightest(), settingsStore.get());
    const barChanged = JSON.stringify(sb) !== sentBar;
    if (barChanged) {
      sentBar = JSON.stringify(sb);
      void safeHostCall('statusBar.update', sb as unknown as Record<string, unknown>);
    }
    if (!changed && !barChanged) return;
    try {
      orca.panels.post('quotalens.system', { changed: true });
    } catch {
      return;
    }
  });

  const dispose = async () => {
    disposed = true;
    if (autoSyncTimer) {
      clearInterval(autoSyncTimer);
      autoSyncTimer = null;
    }
    if (proxyPollTimer) {
      clearInterval(proxyPollTimer);
      proxyPollTimer = null;
    }
    for (const d of disposables.splice(0)) {
      try {
        d.dispose();
      } catch {
        // Ignore teardown disposal errors
      }
    }
    const [closed] = await Promise.allSettled([system?.dispose(), proxy.stop()]);
    if (closed.status === 'rejected') {
      orca.log(`[quota-lens] system index close failed: ${closed.reason instanceof Error ? closed.reason.message : 'lỗi'}`);
    }
  };

  return {
    settingsStore,
    vault,
    scanner,
    proxy,
    buildSnapshot,
    updateStatusBar,
    system,
    dispose,
  };
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  if (activeRuntime) {
    await activeRuntime.dispose().catch(() => {});
    activeRuntime = null;
  }
  activeRuntime = await createOrcaWorkerRuntime(orca, { system: {} });
}

export async function deactivate(): Promise<void> {
  if (!activeRuntime) return;
  const rt = activeRuntime;
  activeRuntime = null;
  await rt.dispose().catch(() => {});
}
