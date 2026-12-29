import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { PROVIDER_PRESETS } from '../shared/pricing-catalog.js';
import type { DashboardPayload, ProviderKind, QuotaPoolStatus, RangeId, SourceFilter } from '../shared/types.js';
import {
  applyAntigravityGatewayForProvider,
  applyAntigravityGatewayHub,
  disableAntigravityGateway,
  readAntigravityGatewayState,
  resolveWireProtocolForKind,
} from './antigravity-gateway.js';
import {
  ensureDetachedProxyRunning,
  MeteringProxyServer,
  stopDetachedProxyIfOwned,
} from './metering-proxy.js';
import { syncAllEnabledProviders, syncSingleProvider, type FetchFn } from './provider-sync.js';
import { ProviderVault } from './provider-vault.js';
import { buildDashboardPayload, computeQuotaPools } from './quota-engine.js';
import { buildConciseModelSummary, buildMarkdownReport, buildStepsCsvReport } from './report-export.js';
import { SettingsStore } from './settings-store.js';
import { LocalTranscriptScanner } from './transcript-scanner.js';

export const APP_RESOURCE_URI = 'ui://quotalens/app.html';
export const APP_RESOURCE_MIME = 'text/html;profile=mcp-app';

const RANGE_ENUM = z.enum(['today', '7d', '14d', '30d', 'all']);
const SOURCE_ENUM = z.enum(['all', 'local', 'proxy']);
const TAB_ENUM = z.enum(['overview', 'apis', 'analytics', 'steps']);
const PROVIDER_KIND_ENUM = z.enum([
  'gemini',
  'openrouter',
  'deepseek',
  'openai',
  'anthropic',
  'groq',
  'custom',
]);
const POOL_ID_ENUM = z.enum(['gemini_5h', 'gemini_weekly', 'third_party_5h', 'third_party_weekly']);

export interface QuotaLensServerOptions {
  dataDir: string;
  htmlPath?: string;
  fetchFn?: FetchFn;
  extraTranscriptDirs?: string[];
  geminiDir?: string;
  useInProcessProxyForGateway?: boolean;
}

export interface QuotaLensRuntime {
  server: McpServer;
  settingsStore: SettingsStore;
  vault: ProviderVault;
  scanner: LocalTranscriptScanner;
  proxy: MeteringProxyServer;
  buildSnapshot: (opts?: { range?: RangeId; sourceFilter?: SourceFilter }) => DashboardPayload;
  dispose: () => Promise<void>;
}

function resolveDefaultDataDir(): string {
  const idx = process.argv.indexOf('--data-dir');
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].includes('${')) {
    return resolve(process.argv[idx + 1]);
  }
  if (process.env.QUOTALENS_DATA_DIR && !process.env.QUOTALENS_DATA_DIR.includes('${')) {
    return resolve(process.env.QUOTALENS_DATA_DIR);
  }
  const geminiRoot = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  return join(geminiRoot, 'antigravity', 'sidecar_data', 'quota-lens');
}

function resolveDefaultHtmlPath(): string {
  if (process.env.QUOTALENS_APP_HTML) {
    return resolve(process.env.QUOTALENS_APP_HTML);
  }
  return join(dirname(fileURLToPath(import.meta.url)), 'app.html');
}

export function createQuotaLensRuntime(options: QuotaLensServerOptions): QuotaLensRuntime {
  mkdirSync(options.dataDir, { recursive: true });
  const htmlPath = options.htmlPath || resolveDefaultHtmlPath();
  const fetchFn = options.fetchFn || fetch;

  const settingsStore = new SettingsStore(options.dataDir);
  const vault = new ProviderVault(options.dataDir);
  const scanner = new LocalTranscriptScanner();
  const proxy = new MeteringProxyServer(vault);

  const server = new McpServer(
    { name: 'quota-lens', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {} } }
  );

  let autoSyncTimer: ReturnType<typeof setInterval> | null = null;

  const buildSnapshot = (opts?: { range?: RangeId; sourceFilter?: SourceFilter }): DashboardPayload => {
    const settings = settingsStore.get();
    const scanDirs = [...(options.extraTranscriptDirs || []), ...settings.scanTranscriptDirs];
    const scan = scanner.scan(scanDirs);
    const proxyStatus = proxy.getStatus(settings.proxyEnabled, settings.proxyPort);
    const providers = vault.toPublicConfigs(proxyStatus.port);
    const payload = buildDashboardPayload({
      localSteps: scan.steps,
      proxySteps: vault.getProxySteps(),
      providers,
      proxy: proxyStatus,
      settings,
      scanMeta: {
        scannedDirs: scan.scannedDirs,
        transcriptFiles: scan.transcriptFiles,
        scanDurationMs: scan.scanDurationMs,
      },
      range: opts?.range || '7d',
      sourceFilter: opts?.sourceFilter || 'all',
    });
    payload.antigravityGateway = readAntigravityGatewayState(options.geminiDir);
    return payload;
  };

  const ensureProxyReadyForGateway = async (): Promise<number> => {
    const port = settingsStore.get().proxyPort || 4319;
    if (options.useInProcessProxyForGateway) {
      await proxy.start(port);
    } else {
      if (!proxy.isExternalRunning()) {
        await proxy.stop();
      }
      await ensureDetachedProxyRunning(fileURLToPath(import.meta.url), options.dataDir, port);
      await proxy.start(port);
    }
    settingsStore.update({ proxyEnabled: true, proxyPort: port });
    return port;
  };

  const activateProviderInAntigravity = async (providerId: string, defaultModelId?: string) => {
    const record = vault.getRaw(providerId);
    if (!record) {
      throw new Error(`Provider not found: ${providerId}`);
    }
    resolveWireProtocolForKind(record.kind);
    const port = await ensureProxyReadyForGateway();
    return applyAntigravityGatewayForProvider(record, port, {
      defaultModelId,
      geminiDir: options.geminiDir,
    });
  };

  const activateHubInAntigravity = async (defaultModelId?: string) => {
    const eligible = vault.listRaw().filter((p) => p.enabled && p.kind !== 'anthropic');
    if (eligible.length === 0) {
      throw new Error('Cần ít nhất 1 API tương thích OpenAI hoặc Gemini đang bật để chạy chế độ Multi-API Hub.');
    }
    const port = await ensureProxyReadyForGateway();
    return applyAntigravityGatewayHub(port, {
      defaultModelId,
      geminiDir: options.geminiDir,
    });
  };

  const resetAutoSyncTimer = () => {
    if (autoSyncTimer) {
      clearInterval(autoSyncTimer);
      autoSyncTimer = null;
    }
    const sec = settingsStore.get().autoSyncIntervalSec;
    if (sec > 0) {
      autoSyncTimer = setInterval(() => {
        if (vault.listRaw().some((p) => p.enabled)) {
          void syncAllEnabledProviders(vault, fetchFn).catch(() => {});
        }
      }, sec * 1000);
      autoSyncTimer.unref();
    }
  };

  // Start proxy if user had previously enabled it
  const initialSettings = settingsStore.get();
  if (initialSettings.proxyEnabled) {
    const startPort = initialSettings.proxyPort || 4319;
    void (async () => {
      if (!options.useInProcessProxyForGateway) {
        const scriptPath = fileURLToPath(import.meta.url);
        if (existsSync(scriptPath)) {
          await ensureDetachedProxyRunning(scriptPath, options.dataDir, startPort).catch(() => {});
        }
      }
      await proxy.start(startPort);
    })().catch(() => {});
  }
  resetAutoSyncTimer();

  // -------------------------------------------------------------------------
  // 1. Register MCP App UI Resource (ui://quotalens/app.html)
  // -------------------------------------------------------------------------
  server.registerResource(
    'quotalens_ui',
    APP_RESOURCE_URI,
    {
      title: 'QuotaLens Dashboard',
      description: 'Interactive Antigravity quota, burn-rate, and attached AI API monitor UI.',
      mimeType: APP_RESOURCE_MIME,
    },
    async () => {
      const html = existsSync(htmlPath)
        ? readFileSync(htmlPath, 'utf8')
        : '<!doctype html><html><body><p>QuotaLens UI bundle not found. Run npm run build.</p></body></html>';
      return {
        contents: [
          {
            uri: APP_RESOURCE_URI,
            mimeType: APP_RESOURCE_MIME,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    }
  );

  // -------------------------------------------------------------------------
  // 2. Model-Visible Tools (sanitized, secret-free!)
  // -------------------------------------------------------------------------
  const PANE_META = {
    ui: { resourceUri: APP_RESOURCE_URI },
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'QuotaLens' },
        { type: 'global', title: 'QuotaLens' },
      ],
    },
  };

  server.registerTool(
    'open_quota_dashboard',
    {
      title: 'QuotaLens',
      description:
        'Open the interactive QuotaLens dashboard in Antigravity to view local token/cost usage, rolling 5h/7d quota burn-rate gauges, and attached external AI API balances/rate limits.',
      inputSchema: {
        tab: TAB_ENUM.optional().describe('Initial tab to open: overview, apis, analytics, or steps.'),
        range: RANGE_ENUM.optional().describe('Time range: today, 7d, 14d, 30d, or all.'),
        sourceFilter: SOURCE_ENUM.optional().describe('Filter steps by source: all, local, or proxy.'),
      },
      annotations: { readOnlyHint: true },
      _meta: PANE_META,
    },
    async (args) => {
      const range = (args?.range as RangeId | undefined) || '7d';
      const sourceFilter = (args?.sourceFilter as SourceFilter | undefined) || 'all';
      const initialTab = args?.tab || 'overview';
      const payload = buildSnapshot({ range, sourceFilter });
      return {
        content: [{ type: 'text', text: buildConciseModelSummary(payload) }],
        structuredContent: {
          initialTab,
          providerPresets: PROVIDER_PRESETS,
          dashboard: payload,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'get_quota_summary',
    {
      title: 'Get Quota & API Summary',
      description:
        'Fetch a secret-free summary of local Antigravity token usage, equivalent cost, quota pool pace, and attached external API balances/rate-limit health.',
      inputSchema: {
        range: RANGE_ENUM.optional().describe('Time range: today, 7d, 14d, 30d, or all (default: 7d).'),
        syncApis: z
          .boolean()
          .optional()
          .describe('If true, refresh enabled attached external APIs before summarizing.'),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      if (args?.syncApis) {
        await syncAllEnabledProviders(vault, fetchFn);
      }
      const range = (args?.range as RangeId | undefined) || '7d';
      const payload = buildSnapshot({ range, sourceFilter: 'all' });
      return {
        content: [{ type: 'text', text: buildConciseModelSummary(payload) }],
        structuredContent: {
          range: payload.range,
          kpis: payload.kpis,
          quotaPools: payload.quotaPools,
          providers: payload.providers.map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            enabled: p.enabled,
            syncStatus: p.sync.status,
            message: p.sync.message,
            balanceUsd: p.sync.balanceUsd ?? null,
            balanceCurrency: p.sync.balanceCurrency ?? null,
            monthlyBudgetUsd: p.monthlyBudgetUsd,
            requestsToday: p.proxyStats.requestsToday,
            costMonthUsd: p.proxyStats.costMonthUsd,
          })),
          alerts: payload.alerts,
        },
      };
    }
  );

  // -------------------------------------------------------------------------
  // 3. App-Only Tools (visibility: ["app"]) — Hidden from LLM, Zero Secret Leak!
  // -------------------------------------------------------------------------
  const APP_ONLY_META = { ui: { visibility: ['app'] } };

  server.registerTool(
    'ql_get_dashboard',
    {
      title: 'Refresh Dashboard Data',
      description: 'App-only tool to fetch full live dashboard telemetry.',
      inputSchema: {
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const payload = buildSnapshot({
        range: (args?.range as RangeId | undefined) || '7d',
        sourceFilter: (args?.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          providerPresets: PROVIDER_PRESETS,
          dashboard: payload,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_save_settings',
    {
      title: 'Save Settings',
      description: 'App-only tool to persist user display, quota preset, currency, and alert settings.',
      inputSchema: {
        locale: z.enum(['vi', 'en']).optional(),
        currency: z.enum(['USD', 'VND', 'EUR', 'JPY', 'CNY', 'GBP']).optional(),
        fxRates: z.record(z.string(), z.number().positive()).optional(),
        planPreset: z.string().optional(),
        customBudgets: z
          .object({
            gemini5hBudgetUsd: z.number().min(0),
            geminiWeeklyBudgetUsd: z.number().min(0),
            thirdParty5hBudgetUsd: z.number().min(0),
            thirdPartyWeeklyBudgetUsd: z.number().min(0),
          })
          .optional(),
        alertWarnPct: z.number().min(10).max(95).optional(),
        alertCriticalPct: z.number().min(15).max(100).optional(),
        autoSyncIntervalSec: z.number().min(0).max(86400).optional(),
        scanTranscriptDirs: z.array(z.string()).optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { range, sourceFilter, ...patch } = args || {};
      settingsStore.update(patch as Record<string, unknown>);
      resetAutoSyncTimer();
      const payload = buildSnapshot({
        range: (range as RangeId | undefined) || '7d',
        sourceFilter: (sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: 'settings saved' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_calibrate_pool',
    {
      title: 'Calibrate Quota Pool',
      description: 'App-only tool to anchor or reset a manual calibration checkpoint for a quota pool.',
      inputSchema: {
        poolId: POOL_ID_ENUM,
        remainingPct: z.number().min(0).max(100).optional(),
        resetInMinutes: z.number().min(1).max(10_080).optional(),
        resetAtIso: z.string().optional(),
        clear: z.boolean().optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const poolId = args.poolId as QuotaPoolStatus['id'];
      if (args.clear) {
        settingsStore.setCalibration(poolId, null);
      } else {
        const nowMs = Date.now();
        const resetAtIso =
          args.resetAtIso && Number.isFinite(Date.parse(args.resetAtIso))
            ? args.resetAtIso
            : new Date(
                nowMs +
                  (args.resetInMinutes ?? (poolId.endsWith('5h') ? 300 : 7 * 24 * 60)) * 60_000
              ).toISOString();

        // Snapshot current window cost right now so subsequent steps increment cleanly from anchor
        const settings = settingsStore.get();
        const scanDirs = [...(options.extraTranscriptDirs || []), ...settings.scanTranscriptDirs];
        const scan = scanner.scan(scanDirs);
        const tempSettings = {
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

      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: 'calibrated' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_upsert_provider',
    {
      title: 'Add or Update API Provider',
      description: 'App-only tool to securely store an external API provider and encrypted credentials.',
      inputSchema: {
        id: z.string().optional(),
        name: z.string().max(64).optional(),
        kind: PROVIDER_KIND_ENUM,
        enabled: z.boolean().optional(),
        baseUrl: z.string().optional(),
        authHeader: z.string().optional(),
        authPrefix: z.string().optional(),
        apiKey: z.string().optional(),
        adminKey: z.string().optional(),
        tierPreset: z.string().optional(),
        monthlyBudgetUsd: z.number().min(0).nullable().optional(),
        rpmLimit: z.number().min(1).nullable().optional(),
        tpmLimit: z.number().min(1).nullable().optional(),
        rpdLimit: z.number().min(1).nullable().optional(),
        customBalancePath: z.string().optional(),
        customBalanceJsonPath: z.string().optional(),
        allowLocalhost: z.boolean().optional(),
        syncNow: z.boolean().optional(),
        activateInAntigravity: z.boolean().optional(),
        defaultModelId: z.string().max(128).optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const record = vault.upsertProvider({
        id: args.id,
        name: args.name || '',
        kind: args.kind as ProviderKind,
        enabled: args.enabled,
        baseUrl: args.baseUrl,
        authHeader: args.authHeader,
        authPrefix: args.authPrefix,
        apiKey: args.apiKey,
        adminKey: args.adminKey,
        tierPreset: args.tierPreset,
        monthlyBudgetUsd: args.monthlyBudgetUsd,
        rpmLimit: args.rpmLimit,
        tpmLimit: args.tpmLimit,
        rpdLimit: args.rpdLimit,
        customBalancePath: args.customBalancePath,
        customBalanceJsonPath: args.customBalanceJsonPath,
        allowLocalhost: args.allowLocalhost,
      });

      if (args.syncNow !== false && record.enabled) {
        await syncSingleProvider(vault, record.id, fetchFn);
      }

      if (args.activateInAntigravity === true && record.enabled) {
        await activateProviderInAntigravity(record.id, args.defaultModelId);
      }

      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: `provider saved: ${record.id}` }],
        structuredContent: {
          savedProviderId: record.id,
          dashboard: payload,
        } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_delete_provider',
    {
      title: 'Delete API Provider',
      description: 'App-only tool to remove a stored API provider and its encrypted key.',
      inputSchema: {
        id: z.string().min(1),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const gwState = readAntigravityGatewayState(options.geminiDir);
      if (gwState.enabled && gwState.activeProviderId === args.id) {
        disableAntigravityGateway(options.geminiDir);
      }
      vault.deleteProvider(args.id);
      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: 'deleted' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_sync_providers',
    {
      title: 'Sync API Providers',
      description: 'App-only tool to trigger official quota, balance, and health sync for attached APIs.',
      inputSchema: {
        id: z.string().optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      if (args?.id) {
        await syncSingleProvider(vault, args.id, fetchFn);
      } else {
        await syncAllEnabledProviders(vault, fetchFn);
      }
      const payload = buildSnapshot({
        range: (args?.range as RangeId | undefined) || '7d',
        sourceFilter: (args?.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: 'synced' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_toggle_proxy',
    {
      title: 'Toggle Local Metering Proxy',
      description: 'App-only tool to start or stop the opt-in 127.0.0.1 loopback metering proxy.',
      inputSchema: {
        enabled: z.boolean(),
        port: z.number().int().min(1024).max(65535).optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const targetPort = args.port ?? settingsStore.get().proxyPort;
      if (args.enabled) {
        if (!options.useInProcessProxyForGateway) {
          const scriptPath = fileURLToPath(import.meta.url);
          if (existsSync(scriptPath)) {
            if (!proxy.isExternalRunning()) await proxy.stop();
            await ensureDetachedProxyRunning(scriptPath, options.dataDir, targetPort);
          }
        }
        await proxy.start(targetPort);
        settingsStore.update({ proxyEnabled: true, proxyPort: targetPort });
      } else {
        if (proxy.isExternalRunning()) {
          await stopDetachedProxyIfOwned(options.dataDir, targetPort);
        }
        await proxy.stop();
        settingsStore.update({ proxyEnabled: false, proxyPort: targetPort });
      }
      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: args.enabled ? 'proxy started' : 'proxy stopped' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_set_antigravity_gateway',
    {
      title: 'Set Antigravity Gateway',
      description:
        'App-only tool to activate a QuotaLens provider in Antigravity config.json gateway or revert to the default plan.',
      inputSchema: {
        enabled: z.boolean(),
        mode: z.enum(['provider', 'hub']).optional(),
        providerId: z.string().optional(),
        defaultModelId: z.string().max(128).optional(),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      if (args.enabled) {
        if (args.mode === 'hub') {
          await activateHubInAntigravity(args.defaultModelId);
        } else {
          if (!args.providerId) {
            throw new Error('providerId is required when enabling Antigravity gateway.');
          }
          await activateProviderInAntigravity(args.providerId, args.defaultModelId);
        }
      } else {
        disableAntigravityGateway(options.geminiDir);
      }
      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      return {
        content: [{ type: 'text', text: args.enabled ? 'gateway enabled' : 'gateway disabled' }],
        structuredContent: { dashboard: payload } as unknown as Record<string, unknown>,
      };
    }
  );

  server.registerTool(
    'ql_export_report',
    {
      title: 'Export Usage Report',
      description: 'App-only tool to generate a Markdown, CSV, or JSON usage report.',
      inputSchema: {
        format: z.enum(['markdown', 'csv', 'json']),
        range: RANGE_ENUM.optional(),
        sourceFilter: SOURCE_ENUM.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const payload = buildSnapshot({
        range: (args.range as RangeId | undefined) || '7d',
        sourceFilter: (args.sourceFilter as SourceFilter | undefined) || 'all',
      });
      let text = '';
      let filename = `quotalens-${payload.range}`;
      if (args.format === 'markdown') {
        text = buildMarkdownReport(payload);
        filename += '.md';
      } else if (args.format === 'csv') {
        text = buildStepsCsvReport(payload);
        filename += '.csv';
      } else {
        text = JSON.stringify(payload, null, 2);
        filename += '.json';
      }
      return {
        content: [{ type: 'text', text: filename }],
        structuredContent: { filename, format: args.format, text },
      };
    }
  );

  const dispose = async () => {
    if (autoSyncTimer) {
      clearInterval(autoSyncTimer);
      autoSyncTimer = null;
    }
    await proxy.stop();
    await server.close().catch(() => {});
  };

  return {
    server,
    settingsStore,
    vault,
    scanner,
    proxy,
    buildSnapshot,
    dispose,
  };
}

export { resolveModelPricing, computeStepCostUsd } from '../shared/pricing-catalog.js';
export { requestDurationSec, computeWeightedMeanTps } from './metrics.js';
export { parseTranscriptJsonlContent, LocalTranscriptScanner } from './transcript-scanner.js';
export { computeQuotaPools, buildDashboardPayload, deduplicateLocalProxyOverlap } from './quota-engine.js';
export { ProviderVault, validateProviderBaseUrl, maskSecret } from './provider-vault.js';
export { syncSingleProvider, syncAllEnabledProviders, parseRateLimitHeaders, extractDotPath } from './provider-sync.js';
export {
  MeteringProxyServer,
  ensureDetachedProxyRunning,
  extractUsageFromPayload,
  extractUsageFromSseBuffer,
  joinUpstreamUrl,
  probeQuotaLensProxyHealth,
  stopDetachedProxyIfOwned,
} from './metering-proxy.js';
export {
  applyAntigravityGatewayForProvider,
  applyAntigravityGatewayHub,
  disableAntigravityGateway,
  readAntigravityGatewayState,
  resolveAntigravityConfigPath,
  resolveWireProtocolForKind,
} from './antigravity-gateway.js';

// Entrypoint when launched directly via stdio (node dist/server.mjs)
const isMain =
  process.argv[1] &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  const proxyOnly = process.argv.includes('--proxy-only');
  const dataDir = resolveDefaultDataDir();

  if (proxyOnly) {
    mkdirSync(dataDir, { recursive: true });
    const settingsStore = new SettingsStore(dataDir);
    const vault = new ProviderVault(dataDir);
    const proxy = new MeteringProxyServer(vault, { standalone: true, dataDir });

    const portIdx = process.argv.indexOf('--port');
    let port = settingsStore.get().proxyPort || 4319;
    if (portIdx !== -1 && process.argv[portIdx + 1]) {
      const parsed = Number(process.argv[portIdx + 1]);
      if (Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535) {
        port = parsed;
      }
    }

    proxy
      .start(port)
      .then((status) => {
        if (proxy.isExternalRunning()) {
          console.log(`[quota-lens] Metering proxy is already running at http://127.0.0.1:${status.port}`);
          process.exit(0);
          return;
        }
        const pidFile = join(dataDir, 'proxy.pid');
        try {
          writeFileSync(pidFile, `${process.pid}:${status.port}`, { encoding: 'utf8', mode: 0o600 });
        } catch {
          // Non-fatal pid file write failure
        }
        console.log(`[quota-lens] Standalone metering proxy listening at http://127.0.0.1:${status.port}`);
        console.log(`[quota-lens] Health:   http://127.0.0.1:${status.port}/health`);
        console.log(`[quota-lens] Data dir: ${dataDir}`);
        const enabledProviders = vault.listRaw().filter((p) => p.enabled);
        if (enabledProviders.length === 0) {
          console.log('[quota-lens] No enabled providers found yet. Add one in QuotaLens -> API.');
        } else {
          console.log('[quota-lens] Enabled providers:');
          for (const p of enabledProviders) {
            console.log(`  - ${p.name} (${p.id}) -> http://127.0.0.1:${status.port}/p/${p.id}`);
          }
        }
        const shutdown = () => {
          try {
            if (existsSync(pidFile)) unlinkSync(pidFile);
          } catch {
            // ignore
          }
          void proxy.stop().finally(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
      })
      .catch((err) => {
        console.error('[quota-lens] Standalone metering proxy failed to start:', err);
        process.exit(1);
      });
  } else {
    const runtime = createQuotaLensRuntime({ dataDir });
    const transport = new StdioServerTransport();

    const shutdown = () => {
      void runtime.dispose().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.stdin.on('end', shutdown);

    runtime.server.connect(transport).catch((err) => {
      console.error('[quota-lens] MCP server failed to start:', err);
      process.exit(1);
    });
  }
}
