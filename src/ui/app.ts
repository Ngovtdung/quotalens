import type { ProviderPresetMeta } from '../shared/pricing-catalog.js';
import type {
  AnomalyCode,
  CurrencyCode,
  DashboardPayload,
  LocaleId,
  ProviderKind,
  ProviderPublicConfig,
  QuotaPoolStatus,
  RangeId,
  SourceFilter,
  TabId,
} from '../shared/types.js';
import {
  renderHeatmap90dHtml,
  renderSparklineSvg,
  renderTrendAreaChartSvg,
} from './charts.js';
import { createHostBridge } from './host-bridge.js';
import {
  fmtEtaLocalized,
  fmtRelativeResetLocalized,
  t,
  translateSyncMessage,
  type I18nDict,
} from './i18n.js';
import { icon, providerMonogram } from './icons.js';
import type { GroupDim, SystemRange, SystemSnapshot, UsageBoard } from '../system/types.js';
import { renderSystemTab } from './system-view.js';
import {
  agentFilter,
  rangeFilter,
  rangeLabel,
  renderLatestContext,
  measuresLimit,
  renderLimitGroups,
  renderUsageCards,
  renderUsageStats,
  renderUsageTurns,
  usageScanNote,
  type UsageFormat,
} from './usage-view.js';

type UiTabId = TabId | 'settings' | 'system';
type RankTabId = 'models' | 'sessions' | 'orca';
type RankSortId = 'tokens' | 'cost' | 'tps' | 'steps';

interface AppState {
  dashboard: DashboardPayload | null;
  providerPresets: Record<ProviderKind, ProviderPresetMeta> | null;
  activeTab: UiTabId;
  range: RangeId;
  sourceFilter: SourceFilter;
  chartMetric: 'cost' | 'tokens';
  trendView: 'auto' | 'curve' | 'heatmap';
  analyticsRankTab: RankTabId;
  analyticsSort: RankSortId;
  stepSearch: string;
  stepAnomaly: 'ALL' | AnomalyCode;
  expandedStepId: string | null;
  expandedEnvIds: Set<string>;
  showEmptyPools: boolean;
  busy: boolean;
  syncingAll: boolean;
  syncingProviderId: string | null;
  canSendMessage: boolean;
  canSaveFile: boolean;
  initialTabResolved: boolean;
  system: { snapshot: SystemSnapshot | null; error: string; range: SystemRange; dim: GroupDim };
  usage: { board: UsageBoard | null; error: string; agent: string };
  modal:
    | null
    | { type: 'calibrate'; pool: QuotaPoolStatus }
    | { type: 'provider'; editing: ProviderPublicConfig | null; selectedKind: ProviderKind };
}

const state: AppState = {
  dashboard: null,
  providerPresets: null,
  activeTab: 'overview',
  range: '7d',
  sourceFilter: 'all',
  chartMetric: 'cost',
  trendView: 'auto',
  analyticsRankTab: 'models',
  analyticsSort: 'tokens',
  stepSearch: '',
  stepAnomaly: 'ALL',
  expandedStepId: null,
  expandedEnvIds: new Set<string>(),
  showEmptyPools: false,
  busy: false,
  syncingAll: false,
  syncingProviderId: null,
  canSendMessage: false,
  canSaveFile: false,
  initialTabResolved: false,
  system: { snapshot: null, error: '', range: 'today', dim: 'agent' },
  usage: { board: null, error: '', agent: '' },
  modal: null,
};

const bridge = createHostBridge();
state.canSaveFile = bridge.canSaveFile;
if (bridge.host === 'orca') {
  state.activeTab = 'system';
}

function getLocale(): LocaleId {
  return state.dashboard?.settings.locale === 'en' ? 'en' : 'vi';
}

function getDict(): I18nDict {
  return t(getLocale());
}

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg: string): void {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'ql-toast';
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

function execCopySync(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

async function copyText(text: string, label: string): Promise<void> {
  const tr = getDict();
  // Inside Orca isolated frames, navigator.clipboard is refused by permission policy;
  // execCommand('copy') works synchronously inside the user gesture.
  if (bridge.host === 'orca') {
    showToast(execCopySync(text) ? label : tr.toastCopyFailed);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    showToast(label);
  } catch {
    showToast(execCopySync(text) ? label : tr.toastCopyFailed);
  }
}

function buildProviderEnvSnippet(p: ProviderPublicConfig): string {
  if (p.kind === 'anthropic') {
    return `ANTHROPIC_BASE_URL=${p.proxyUrl}\nANTHROPIC_API_KEY=quotalens-managed`;
  }
  if (p.kind === 'gemini') {
    const base = p.proxyUrl.replace(/\/v1beta\/?$/i, '');
    return `GOOGLE_GEMINI_BASE_URL=${base}\nGEMINI_API_KEY=quotalens-managed`;
  }
  return `OPENAI_BASE_URL=${p.proxyUrl}\nOPENAI_API_KEY=quotalens-managed`;
}

function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtMoney(
  usd: number | null | undefined,
  d: DashboardPayload | null = state.dashboard
): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return '—';
  const cur: CurrencyCode = d?.settings.currency || 'USD';
  const rate = d?.settings.fxRates?.[cur] || 1;
  const val = usd * rate;
  if (cur === 'VND') return `${Math.round(val).toLocaleString('vi-VN')} ₫`;
  if (cur === 'JPY') return `¥${Math.round(val).toLocaleString('en-US')}`;
  if (cur === 'EUR') return `€${val.toFixed(val < 1 ? 3 : 2)}`;
  if (cur === 'GBP') return `£${val.toFixed(val < 1 ? 3 : 2)}`;
  if (cur === 'CNY') return `¥${val.toFixed(val < 1 ? 3 : 2)}`;
  return `$${val.toFixed(val > 0 && val < 0.01 ? 4 : val < 10 ? 3 : 2)}`;
}

function fmtTimeShort(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const dt = new Date(ms);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mo} ${hh}:${mm}`;
}

function formatPoolTitle(pool: QuotaPoolStatus, tr: I18nDict): string {
  const win = pool.windowType === '5h' ? tr.quota5hLabel : tr.quotaWeeklyLabel;
  return `${win} (${pool.family})`;
}

async function callServer(
  name: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown> | null> {
  const tr = getDict();
  try {
    const res = await bridge.callTool(name, args);
    if (res.isError) {
      const errText = res.content?.find((c) => c.type === 'text')?.text || tr.toastActionFailed;
      showToast(errText);
      return null;
    }
    const sc = (res.structuredContent ?? null) as Record<string, unknown> | null;
    if (sc?.providerPresets) {
      state.providerPresets = sc.providerPresets as Record<ProviderKind, ProviderPresetMeta>;
    }
    if (sc?.dashboard) {
      state.dashboard = sc.dashboard as DashboardPayload;
      document.documentElement.lang = state.dashboard.settings.locale;
      if (name !== 'ql_get_dashboard') void refreshSystem();
    }
    return sc;
  } catch (err) {
    showToast(err instanceof Error ? err.message : tr.toastConnectFailed);
    return null;
  }
}

let systemTimer = 0;
let systemRequest = 0;
let systemStale = false;

async function refreshSystem(): Promise<void> {
  if (bridge.host !== 'orca') return;
  window.clearTimeout(systemTimer);
  if (document.visibilityState === 'hidden') {
    systemStale = true;
    return;
  }
  systemStale = false;
  const request = ++systemRequest;
  const [res, use] = await Promise.all([
    bridge.callTool('ql_get_system', { range: state.system.range }),
    bridge.callTool('ql_get_usage', { range: state.range, agent: state.usage.agent }),
  ]);
  if (request !== systemRequest) return;
  const board = use.structuredContent?.usage as UsageBoard | undefined;
  if (!use.isError && board) {
    state.usage.board = board;
    state.usage.error = '';
  } else {
    state.usage.error = use.content?.find((c) => c.type === 'text')?.text || 'không rõ lý do';
  }
  const snapshot = res.structuredContent?.system as SystemSnapshot | undefined;
  if (!res.isError && snapshot) {
    state.system.snapshot = snapshot;
    state.system.error = '';
  } else {
    state.system.error = res.content?.find((c) => c.type === 'text')?.text || 'không rõ lý do';
  }
  if (snapshot?.scanning.active || board?.scanning.active) systemTimer = window.setTimeout(() => void refreshSystem(), 3000);
  const typing = document.activeElement?.id === 'ql-step-search';
  if (!['apis', 'settings'].includes(state.activeTab) && !state.modal && !state.busy && !typing) render();
}

document.addEventListener('visibilitychange', () => {
  if (systemStale && document.visibilityState === 'visible') void refreshSystem();
});

function usageFormat(): UsageFormat {
  return { esc, tokens: fmtTokens, money: fmtMoney, en: getLocale() === 'en' };
}

function usageProblem(): string {
  if (bridge.host !== 'orca') return '';
  const en = getLocale() === 'en';
  if (state.usage.error && state.usage.board) {
    return `<div class="sys-note">${en ? 'Last refresh failed' : 'Lần tải gần nhất bị lỗi'} (${esc(state.usage.error)}), ${en ? 'showing older figures' : 'đang hiện số cũ hơn'}.</div>`;
  }
  if (!state.usage.error) return '';
  return `<div class="alert-strip is-warning"><span class="alert-strip-title">${en ? 'No machine-wide figures' : 'Không lấy được số toàn máy'}: ${esc(state.usage.error)}. ${en ? 'Figures below cover Antigravity and proxied API only.' : 'Số bên dưới chỉ gồm Antigravity và API qua proxy.'}</span></div>`;
}

function waitingForUsage(): boolean {
  if (bridge.host !== 'orca' || state.usage.error) return false;
  const b = state.usage.board;
  return !b || b.range !== state.range || b.agent !== state.usage.agent;
}

const waitingNote = () =>
  `<div class="view-stack"><section class="panel"><div class="sys-note" role="status">${getLocale() === 'en' ? 'Loading machine-wide figures…' : 'Đang lấy số liệu toàn máy…'}</div></section></div>`;

async function refreshDashboard(): Promise<void> {
  state.busy = true;
  render();
  void refreshSystem();
  await callServer('ql_get_dashboard', {
    range: state.range,
    sourceFilter: state.sourceFilter,
  });
  state.busy = false;
  render();
}

// ---------------------------------------------------------------------------
// Top Deck: Session Status Bar + TopLongPillNav (5-tab equal grid)
// ---------------------------------------------------------------------------
function renderTopDeck(d: DashboardPayload): string {
  const locale = d.settings.locale;
  const tr = t(locale);
  const apiCount = d.providers.length;
  const alertCount = shownAlerts(d).length;

  const latest = state.usage.board?.overview.latest;
  const turnCount = bridge.host === 'orca' && !state.usage.error ? (waitingForUsage() ? 0 : state.usage.board?.totals.turns ?? 0) : d.kpis.totalSteps;
  const sessionHeadline = latest
    ? `${tr.latestPrefix}: ${latest.label} (${latest.session.slice(0, 8)})`
    : waitingForUsage()
    ? 'QuotaLens'
    : d.latestSession
    ? `${tr.latestPrefix} (${d.latestSession.title})`
    : bridge.host === 'orca'
      ? `QuotaLens · ${apiCount} ${tr.apiStatusLabel}`
      : tr.noSessionTitle;

  const tabs: Array<{ id: UiTabId; label: string; iconName: Parameters<typeof icon>[0]; badge?: string; isAlert?: boolean }> = [
    ...(bridge.host === 'orca' ? [{ id: 'system' as const, label: tr.tabSystem, iconName: 'layers' as const }] : []),
    {
      id: 'overview',
      label: tr.tabOverview,
      iconName: 'activity',
      badge: alertCount > 0 ? String(alertCount) : undefined,
      isAlert: alertCount > 0,
    },
    {
      id: 'apis',
      label: tr.tabApis,
      iconName: 'plug',
      badge: apiCount > 0 ? String(apiCount) : undefined,
    },
    { id: 'analytics', label: tr.tabAnalytics, iconName: 'barChart' },
    {
      id: 'steps',
      label: tr.tabSteps,
      iconName: 'list',
      badge: turnCount > 0 ? (bridge.host === 'orca' ? fmtTokens(turnCount) : String(turnCount)) : undefined,
    },
    { id: 'settings', label: tr.tabSettings, iconName: 'sliders' },
  ];

  const activeIdx = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === state.activeTab)
  );

  return `
    <header class="top-deck">
      <div class="top-session-bar">
        <div class="session-title-wrap">
          <svg class="brand-dot" viewBox="0 0 128 128" aria-hidden="true">
            <rect x="8" y="8" width="112" height="112" rx="28" fill="#18202A"/>
            <path d="M 34 86 A 36 36 0 1 1 94 86" fill="none" stroke="#334155" stroke-width="11" stroke-linecap="round"/>
            <path d="M 34 86 A 36 36 0 0 1 90 45" fill="none" stroke="#3B82F6" stroke-width="11" stroke-linecap="round"/>
            <line x1="64" y1="68" x2="85" y2="48" stroke="#F8FAFC" stroke-width="6" stroke-linecap="round"/>
            <circle cx="64" cy="68" r="7" fill="#F8FAFC"/>
          </svg>
          <span class="session-title-text" title="${esc(sessionHeadline)}">${esc(sessionHeadline)}</span>
        </div>

        <div class="top-actions">
          <button
            class="mini-pill-btn"
            data-action="toggle-locale"
            title="${esc(tr.langToggleTitle)}"
          >${locale === 'vi' ? 'VI' : 'EN'}</button>
          <button
            class="mini-pill-btn"
            data-action="toggle-currency"
            title="${esc(tr.currencyToggleTitle)}"
          >${esc(d.settings.currency)}</button>
          ${
            state.canSendMessage
              ? `<button class="icon-btn" data-action="send-chat" title="${esc(tr.sendToChat)}">${icon('send', 13)}</button>`
              : ''
          }
          <button
            class="icon-btn"
            data-action="refresh"
            title="${esc(tr.refresh)}"
            ${state.busy ? 'disabled' : ''}
          >${icon('refresh', 13, state.busy ? 'is-spinning' : '')}</button>
        </div>
      </div>

      <nav class="top-pill-nav" role="tablist" style="--pill-count:${tabs.length};--active-index:${activeIdx}">
        <div class="pill-glider" aria-hidden="true"></div>
        ${tabs
          .map(
            (tab) => `
          <button
            class="pill-tab ${state.activeTab === tab.id ? 'is-active' : ''}"
            data-action="switch-tab"
            data-tab="${tab.id}"
            role="tab"
            aria-selected="${state.activeTab === tab.id}"
            title="${esc(tab.label)}"
          >
            ${icon(tab.iconName, 13)}
            <span class="pill-tab-label">${esc(tab.label)}</span>
            ${tab.badge ? `<span class="pill-tab-badge${tab.isAlert ? ' is-alert' : ''}">${esc(tab.badge)}</span>` : ''}
          </button>
        `
          )
          .join('')}
      </nav>
    </header>
  `;
}

// ---------------------------------------------------------------------------
// Tab 1: Overview (modeled on context.png + widget-quota.png + widget-bento-metrics.png)
// ---------------------------------------------------------------------------
function shownAlerts(d: DashboardPayload): DashboardPayload['alerts'] {
  const board = bridge.host === 'orca' ? state.usage.board : null;
  return board && measuresLimit(board, 'antigravity') ? d.alerts.filter((a) => !a.id.startsWith('pool:')) : d.alerts;
}

function renderAlerts(d: DashboardPayload): string {
  const alerts = shownAlerts(d);
  if (!alerts.length) return '';
  return alerts
    .slice(0, 2)
    .map(
      (a) => `
      <div class="alert-strip is-${a.severity}">
        <div class="alert-strip-left">
          ${icon('alertTriangle', 13)}
          <span class="alert-strip-title">${esc(a.title)}</span>
          <span class="alert-strip-detail">${esc(a.detail)}</span>
          ${bridge.host === 'orca' && a.id.startsWith('pool:') ? `<span class="badge is-warn">${d.settings.locale === 'en' ? 'Estimated' : 'Ước tính'}</span>` : ''}
        </div>
        <span class="badge is-${a.severity === 'critical' ? 'danger' : 'warn'}">${esc(a.source)}</span>
      </div>
    `
    )
    .join('');
}

function renderBentoMetrics(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const costSeries = d.dailySeries.slice(-10).map((b) => b.costUsd);
  const recentTps = d.recentSteps
    .slice(0, 14)
    .reverse()
    .map((s) => s.tps ?? 0)
    .filter((v) => v > 0);
  const cachePctNum = d.kpis.cacheHitRate !== null ? d.kpis.cacheHitRate * 100 : null;
  const speedText = d.kpis.meanTps !== null ? `${d.kpis.meanTps}` : '—';
  const cacheText = cachePctNum !== null ? `${cachePctNum.toFixed(1)}%` : '—';
  const latestCost = d.latestSession ? fmtMoney(d.latestSession.costUsd, d) : '—';
  const latestSub = d.latestSession
    ? `${d.latestSession.latestModelShort} · ${fmtTokens(d.latestSession.totalTokens)}`
    : tr.kpiNoData;

  return `
    <div class="bento-grid">
      <div class="bento-tile">
        <div class="bento-label">${esc(tr.kpiSpeed)}</div>
        <div class="bento-value-row">
          <span class="bento-value is-ok">${esc(speedText)}</span>
          ${d.kpis.meanTps !== null ? '<span class="bento-unit">tok/s</span>' : ''}
        </div>
        ${
          recentTps.length >= 2
            ? renderSparklineSvg(recentTps, 'var(--metric-ok)')
            : `<div class="bento-sub">${d.kpis.totalSteps} ${esc(tr.kpiStepsSub)}</div>`
        }
      </div>

      <div class="bento-tile">
        <div class="bento-label">${esc(tr.kpiToday)}</div>
        <div class="bento-value-row">
          <span class="bento-value">${esc(fmtMoney(d.kpis.todayCostUsd, d))}</span>
        </div>
        ${
          costSeries.length >= 2
            ? renderSparklineSvg(costSeries, 'var(--accent-primary)')
            : `<div class="bento-sub">${esc(fmtTokens(d.kpis.todayTokens))} ${esc(tr.kpiTokensSub)}</div>`
        }
      </div>

      <div class="bento-tile">
        <div class="bento-label">${esc(tr.kpiCacheHit)}</div>
        <div class="bento-value-row">
          <span class="bento-value is-ok">${esc(cacheText)}</span>
        </div>
        <div class="bento-sub">${esc(tr.kpiSaved)} ${esc(fmtMoney(d.kpis.cacheSavingsUsd, d))}</div>
      </div>

      <div class="bento-tile">
        <div class="bento-label">${esc(tr.kpiSessionCost)}</div>
        <div class="bento-value-row">
          <span class="bento-value">${esc(latestCost)}</span>
        </div>
        <div class="bento-sub" title="${esc(d.latestSession?.title || '')}">${esc(latestSub)}</div>
      </div>
    </div>
  `;
}

function renderContextCard(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const latest = d.latestSession;
  if (!latest) return '';

  const latestStep = d.recentSteps.find((s) => s.sessionId === latest.sessionId) ?? null;
  const inTok = latestStep ? latestStep.inputTokens : latest.inputTokens;
  const cacheTok = latestStep ? latestStep.cacheReadTokens : latest.cacheReadTokens;
  const thinkTok = latestStep ? latestStep.thinkingEstTokens : 0;
  const outTok = latestStep ? Math.max(0, latestStep.outputTokens - thinkTok) : latest.outputTokens;
  const ctxLimit = latestStep?.contextLimit ?? 1_000_000;
  const ctxTotal = latestStep ? latestStep.contextTokens : latest.latestContextTokens;
  const ctxPct = ctxLimit > 0 ? Math.min(100, (ctxTotal / ctxLimit) * 100) : 0;
  const denom = Math.max(ctxLimit, ctxTotal, 1);

  const segs = [
    { val: inTok, color: 'var(--ctx-input)', label: tr.ctxInputNew },
    { val: cacheTok, color: 'var(--ctx-cached)', label: tr.ctxCacheRead },
    { val: thinkTok, color: 'var(--ctx-thinking)', label: tr.ctxThinking },
    { val: outTok, color: 'var(--ctx-output)', label: tr.ctxOutput },
  ];

  return `
    <section class="panel">
      <div class="panel-header">
        <div class="panel-title">
          ${icon('layers', 13)}
          <span>${esc(tr.contextTitle)}</span>
          <span class="badge is-accent">${esc(latest.latestModelShort)}</span>
        </div>
        <span class="panel-meta">${esc(fmtTokens(ctxTotal))} / ${esc(fmtTokens(ctxLimit))} (${ctxPct.toFixed(1)}%)</span>
      </div>

      <div class="ctx-seg-track">
        ${segs
          .filter((s) => s.val > 0)
          .map(
            (s) =>
              `<div class="ctx-seg" style="width:${Math.max(1.2, (s.val / denom) * 100).toFixed(2)}%; background:${s.color}" title="${esc(`${s.label}: ${fmtTokens(s.val)}`)}"></div>`
          )
          .join('')}
      </div>

      <div class="ctx-legend-grid">
        ${segs
          .map(
            (s) => `
          <div class="ctx-legend-item">
            <span class="ctx-legend-left">
              <span class="swatch" style="background:${s.color}"></span>
              <span>${esc(s.label)}</span>
            </span>
            <strong>${esc(fmtTokens(s.val))}</strong>
          </div>
        `
          )
          .join('')}
      </div>
    </section>
  `;
}

function renderQuotaCard(d: DashboardPayload): string {
  const locale = d.settings.locale;
  const tr = t(locale);
  const presetObj = d.planPresets.find((p) => p.id === d.settings.planPreset);

  const visiblePools = state.showEmptyPools
    ? d.quotaPools
    : d.quotaPools.filter(
        (p) => p.family === 'Gemini' || p.usedPct > 0 || p.stepCount > 0 || p.calibrated
      );
  const hiddenCount = d.quotaPools.length - visiblePools.length;
  const board = bridge.host === 'orca' ? state.usage.board : null;
  const measured = Boolean(board && measuresLimit(board, 'antigravity'));
  const guessed = locale === 'en' ? 'Estimated' : 'Ước tính';

  let prevFamily = '';
  const poolRowsHtml = visiblePools
    .map((pool) => {
      const hasDivider = Boolean(prevFamily && prevFamily !== pool.family);
      prevFamily = pool.family;
      const fillCls =
        pool.paceStatus === 'critical'
          ? 'is-critical'
          : pool.paceStatus === 'fast'
            ? 'is-warn'
            : '';
      const clampedFill = Math.min(100, Math.max(0, pool.usedPct));
      const clampedTick = Math.min(99, Math.max(1, pool.elapsedPct));
      const tickTip = `${tr.quotaLegendPace}: ${pool.elapsedPct}% · ${tr.quotaUsedPrefix} ${pool.usedPct}% (${pool.paceDeltaPct >= 0 ? '+' : ''}${pool.paceDeltaPct}%)`;

      return `
        <div class="quota-row${hasDivider ? ' has-divider' : ''}">
          <div class="quota-head">
            <div class="quota-left">
              <span class="quota-name">${esc(formatPoolTitle(pool, tr))}</span>
              <span class="quota-inline-usage">· ${esc(fmtTokens(pool.tokensUsed))} (${esc(fmtMoney(pool.usedUsd, d))})</span>
              ${bridge.host === 'orca' ? `<span class="badge is-warn">${guessed}</span>` : ''}
              ${pool.calibrated ? `<span class="badge is-ok">${esc(tr.quotaCalibrated)}</span>` : ''}
            </div>
            <div class="quota-right">
              <span>${esc(tr.quotaResetPrefix)} <strong>${esc(fmtRelativeResetLocalized(pool.windowResetIso, locale))}</strong> · ${esc(tr.quotaUsedPrefix)} <strong>${pool.usedPct.toFixed(1)}%</strong></span>
              <button
                class="icon-btn"
                style="width:20px;height:20px"
                data-action="open-calibrate"
                data-pool="${pool.id}"
                title="${esc(tr.quotaCalibrate)}"
              >${icon('target', 12)}</button>
            </div>
          </div>

          <div class="quota-track" title="${esc(tickTip)}">
            <div class="quota-fill ${fillCls}" style="width:${clampedFill}%"></div>
            <div class="quota-pace-tick" style="left:${clampedTick}%" title="${esc(tickTip)}"></div>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <section class="panel">
      <div class="panel-header">
        <div class="panel-title">
          ${icon('activity', 13)}
          <span>${esc(tr.quotaTitle)}</span>
          <span title="${esc(tr.quotaPaceHint)}" style="color:var(--text-muted);display:inline-flex;cursor:help">${icon('helpCircle', 12)}</span>
        </div>
        <span class="panel-meta">${board ? '' : esc(presetObj?.label || d.settings.planPreset)}</span>
      </div>

      ${
        board
          ? renderLimitGroups(
              board,
              poolRowsHtml &&
                `<div class="sys-note">${locale === 'en' ? 'Computed from a guessed ceiling for plan' : 'Tính từ mức trần đoán trước của gói'} ${esc(presetObj?.label || d.settings.planPreset)}</div>${poolRowsHtml}`,
              { warnPct: d.settings.alertWarnPct, criticalPct: d.settings.alertCriticalPct },
              usageFormat()
            )
          : visiblePools.length > 0
            ? poolRowsHtml
            : `<div class="empty-inline">${esc(tr.quotaEmpty)}</div>`
      }

      <div class="quota-legend">
        <div class="quota-legend-items">
          <span class="quota-legend-item"><i class="legend-bar"></i>${esc(tr.quotaLegendUsed)}</span>
          ${measured ? '' : `<span class="quota-legend-item"><i class="legend-tick"></i>${esc(tr.quotaLegendPace)}</span>`}
        </div>
        ${
          !measured && (hiddenCount > 0 || state.showEmptyPools)
            ? `<button class="link-btn" data-action="toggle-empty-pools">${esc(state.showEmptyPools ? tr.quotaHideEmpty : `${tr.quotaShowEmpty} (+${hiddenCount})`)}</button>`
            : ''
        }
      </div>
    </section>
  `;
}

function spendUnknown(p: ProviderPublicConfig): boolean {
  return typeof p.sync.usageMonthlyUsd !== 'number' && p.proxyStats.costMonthUsd === 0 && p.proxyStats.unpricedMonth > 0;
}

function spendText(p: ProviderPublicConfig, d: DashboardPayload): string {
  if (spendUnknown(p)) return d.settings.locale === 'en' ? 'no price yet' : 'chưa có giá';
  return fmtMoney(p.sync.usageMonthlyUsd ?? p.proxyStats.costMonthUsd, d);
}

function renderApiGlanceCard(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const locale = d.settings.locale;

  return `
    <section class="panel">
      <div class="panel-header">
        <div class="panel-title">
          ${icon('plug', 13)}
          <span>${esc(tr.apisTitle)}</span>
          ${d.providers.length > 0 ? `<span class="badge">${d.providers.length}</span>` : ''}
        </div>
        <div style="display:inline-flex;align-items:center;gap:5px">
          ${
            d.providers.length > 0
              ? `<button class="btn btn-sm" data-action="sync-all" ${state.syncingAll ? 'disabled' : ''}>${icon('refresh', 11, state.syncingAll ? 'is-spinning' : '')} ${esc(state.syncingAll ? tr.syncing : tr.syncAll)}</button>`
              : ''
          }
          <button class="btn btn-primary btn-sm" data-action="open-add-provider">${icon('plus', 11)} ${esc(tr.addApi)}</button>
        </div>
      </div>

      ${
        d.providers.length === 0
          ? `
            <div class="empty-invite">
              <span>${esc(tr.noApisDesc)}</span>
            </div>
          `
          : `
            <div class="api-glance-list">
              ${d.providers
                .map((p) => {
                  const mg = providerMonogram(p.kind);
                  const dotCls =
                    p.sync.status === 'ok'
                      ? 'dot-ok'
                      : p.sync.status === 'warning'
                        ? 'dot-warn'
                        : p.sync.status === 'error'
                          ? 'dot-danger'
                          : 'dot-idle';
                  const balText =
                    typeof p.sync.balanceRaw === 'number' && p.sync.balanceCurrency
                      ? `${p.sync.balanceRaw.toFixed(2)} ${p.sync.balanceCurrency}`
                      : p.monthlyBudgetUsd
                        ? `${spendText(p, d)} / ${fmtMoney(p.monthlyBudgetUsd, d)}`
                        : p.sync.tierLabel || translateSyncMessage(p.sync.message, p.sync.status, locale);

                  return `
                    <div class="api-glance-row" data-action="switch-tab" data-tab="apis">
                      <div class="api-glance-left">
                        <span class="prov-monogram" style="background:color-mix(in srgb, ${mg.accent} 18%, transparent); color:${mg.accent}">${esc(mg.code)}</span>
                        <span class="dot-sm ${dotCls}"></span>
                        <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.name)}</strong>
                      </div>
                      <div class="api-glance-right">
                        <span style="font-weight:600;color:var(--text-primary)">${esc(balText)}</span>
                        ${p.proxyStats.requestsToday > 0 ? `<span class="badge">${p.proxyStats.requestsToday} ${esc(tr.proxyReqShort)}</span>` : ''}
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
      }
    </section>
  `;
}

function renderOverviewTab(d: DashboardPayload): string {
  const board = bridge.host === 'orca' ? state.usage.board : null;
  if (!board && waitingForUsage()) return waitingNote();
  const f = usageFormat();
  const speed = {
    meanTps: d.kpis.meanTps,
    points: d.recentSteps.slice(0, 14).reverse().map((s) => s.tps ?? 0).filter((v) => v > 0),
    range: rangeLabel(d.range, f.en),
  };
  return `
    <div class="view-stack">
      ${usageProblem()}
      ${renderAlerts(d)}
      ${board ? `<div class="sys-note" role="status">${usageScanNote(board, f)}</div>${renderUsageCards(board, speed, f)}` : renderBentoMetrics(d)}
      ${board ? renderLatestContext(board, f) : renderContextCard(d)}
      ${renderQuotaCard(d)}
      ${renderApiGlanceCard(d)}
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 2: APIs & Proxy (clean monogram cards + collapsible Env drawer)
// ---------------------------------------------------------------------------
function renderProviderCard(p: ProviderPublicConfig, d: DashboardPayload): string {
  const locale = d.settings.locale;
  const tr = t(locale);
  const mg = providerMonogram(p.kind);
  const dotCls =
    p.sync.status === 'ok'
      ? 'dot-ok'
      : p.sync.status === 'warning'
        ? 'dot-warn'
        : p.sync.status === 'error'
          ? 'dot-danger'
          : 'dot-idle';

  const rl = p.sync.rateLimits;
  const reqLimit = rl?.limitRequests ?? p.rpmLimit;
  const reqRem =
    rl?.remainingRequests !== null && rl?.remainingRequests !== undefined
      ? rl.remainingRequests
      : p.rpmLimit !== null
        ? Math.max(0, p.rpmLimit - p.proxyStats.requestsLastMin)
        : null;

  const tokLimit = rl?.limitTokens ?? p.tpmLimit;
  const tokRem =
    rl?.remainingTokens !== null && rl?.remainingTokens !== undefined
      ? rl.remainingTokens
      : p.tpmLimit !== null
        ? Math.max(0, p.tpmLimit - p.proxyStats.tokensLastMin)
        : null;

  const spendMonth = p.sync.usageMonthlyUsd ?? p.proxyStats.costMonthUsd;
  const budgetPct =
    !spendUnknown(p) && p.monthlyBudgetUsd && p.monthlyBudgetUsd > 0
      ? Math.min(100, (spendMonth / p.monthlyBudgetUsd) * 100)
      : null;

  const creditPct =
    typeof p.sync.balanceUsd === 'number' &&
    typeof p.sync.creditLimitUsd === 'number' &&
    p.sync.creditLimitUsd > 0
      ? Math.min(100, Math.max(0, (p.sync.balanceUsd / p.sync.creditLimitUsd) * 100))
      : null;

  const isSyncing = state.syncingProviderId === p.id;
  const envOpen = state.expandedEnvIds.has(p.id);
  const syncMsg = translateSyncMessage(p.sync.message, p.sync.status, locale);
  const envSnippet = buildProviderEnvSnippet(p);

  const heroVal =
    typeof p.sync.balanceRaw === 'number' && p.sync.balanceCurrency
      ? `${p.sync.balanceRaw.toFixed(2)} ${p.sync.balanceCurrency}`
      : p.monthlyBudgetUsd
        ? spendText(p, d)
        : '';

  const heroSub =
    typeof p.sync.balanceRaw === 'number' && p.sync.creditLimitUsd
      ? `/ $${p.sync.creditLimitUsd.toFixed(2)}`
      : p.monthlyBudgetUsd
        ? `/ ${fmtMoney(p.monthlyBudgetUsd, d)} (${tr.apiBudgetLabel})`
        : '';

  const heroTone =
    budgetPct !== null && budgetPct >= d.settings.alertCriticalPct
      ? 'is-danger'
      : budgetPct !== null && budgetPct >= d.settings.alertWarnPct
        ? 'is-warn'
        : typeof p.sync.balanceUsd === 'number' && p.sync.balanceUsd <= 0.2
          ? 'is-danger'
          : typeof p.sync.balanceUsd === 'number' && p.sync.balanceUsd <= 1
            ? 'is-warn'
            : '';

  const barPct = creditPct !== null ? creditPct : budgetPct;
  const barCls =
    budgetPct !== null && creditPct === null
      ? budgetPct >= d.settings.alertCriticalPct
        ? 'is-critical'
        : budgetPct >= d.settings.alertWarnPct
          ? 'is-warn'
          : ''
      : '';

  const isAgyActive = Boolean(
    d.antigravityGateway?.enabled &&
      (d.antigravityGateway?.activeProviderId === p.id ||
        (d.antigravityGateway?.isHubMode && p.enabled && p.kind !== 'anthropic'))
  );
  const canUseInAgy = Boolean(d.antigravityGateway && !isAgyActive && p.kind !== 'anthropic');

  return `
    <div class="prov-card">
      <div class="prov-head">
        <div class="prov-ident">
          <span class="prov-monogram" style="background:color-mix(in srgb, ${mg.accent} 18%, transparent); color:${mg.accent}">${esc(mg.code)}</span>
          <div class="prov-title-block">
            <div class="prov-name-line">
              <span class="dot-sm ${dotCls}"></span>
              <span class="prov-name">${esc(p.name)}</span>
              ${isAgyActive ? `<span class="badge is-ok">${icon('zap', 10)} ${esc(tr.agyGwActiveBadge)}</span>` : ''}
              ${p.hasAdminKey ? `<span class="badge is-accent">${esc(tr.apiAdminBadge)}</span>` : ''}
            </div>
            <div class="prov-sub">
              ${esc(syncMsg)}${p.keyMask ? ` · <span class="ql-mono">${esc(p.keyMask)}</span>` : ''}${p.sync.lastSyncedAt ? ` · ${esc(fmtTimeShort(p.sync.lastSyncedAt))}` : ''}
            </div>
          </div>
        </div>

        <div class="prov-actions">
          <button class="icon-btn" data-action="sync-one" data-id="${esc(p.id)}" title="${esc(tr.syncOne)}" ${isSyncing ? 'disabled' : ''}>
            ${icon('refresh', 13, isSyncing ? 'is-spinning' : '')}
          </button>
          <button class="icon-btn${envOpen ? ' is-active' : ''}" data-action="toggle-env" data-id="${esc(p.id)}" title="${esc(tr.envToggle)}">
            ${icon('code', 13)}
          </button>
          <button class="icon-btn" data-action="edit-provider" data-id="${esc(p.id)}" title="${esc(tr.editApi)}">
            ${icon('edit', 13)}
          </button>
          <button class="icon-btn is-danger" data-action="delete-provider" data-id="${esc(p.id)}" title="${esc(tr.deleteApi)}">
            ${icon('trash', 13)}
          </button>
        </div>
      </div>

      ${
        heroVal
          ? `
            <div class="prov-hero-row">
              <div>
                <span class="prov-hero-val ${heroTone}">${esc(heroVal)}</span>
                ${heroSub ? `<span class="panel-meta" style="margin-left:5px">${esc(heroSub)}</span>` : ''}
              </div>
              <span class="badge">${p.proxyStats.requestsToday} ${esc(tr.proxyReqShort)} · ${esc(fmtMoney(p.proxyStats.costTodayUsd, d))}</span>
            </div>
            ${
              barPct !== null
                ? `<div class="quota-track" style="height:5px"><div class="quota-fill ${barCls}" style="width:${barPct.toFixed(1)}%"></div></div>`
                : ''
            }
          `
          : ''
      }

      <div class="prov-chip-row">
        ${
          reqLimit !== null
            ? `<span class="metric-chip">${esc(tr.apiRpmLabel)} <strong>${reqRem !== null ? reqRem : '—'}/${reqLimit}</strong></span>`
            : ''
        }
        ${
          tokLimit !== null
            ? `<span class="metric-chip">${esc(tr.apiTpmLabel)} <strong>${tokRem !== null ? esc(fmtTokens(tokRem)) : '—'}/${esc(fmtTokens(tokLimit))}</strong></span>`
            : ''
        }
        <span class="metric-chip">${esc(tr.apiTodayLabel)} <strong>${p.proxyStats.requestsToday}${p.rpdLimit ? `/${p.rpdLimit}` : ''}</strong> · ${esc(fmtTokens(p.proxyStats.tokensToday))}</span>
        ${
          canUseInAgy
            ? `<button class="btn btn-sm btn-primary" style="margin-left:auto" data-action="use-in-agy" data-id="${esc(p.id)}">${icon('zap', 11)} ${esc(tr.agyGwUseBtn)}</button>`
            : d.antigravityGateway && p.kind === 'anthropic'
              ? `<span class="badge" style="margin-left:auto" title="${esc(tr.agyGwAnthropicHint)}">${esc(tr.agyGwAnthropicHint)}</span>`
              : ''
        }
      </div>

      ${
        envOpen
          ? `
            <div class="env-drawer">
              <pre>${esc(envSnippet)}</pre>
              <div class="env-drawer-actions">
                <span class="ql-mono" style="color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px" title="${esc(p.proxyUrl)}">${esc(p.proxyUrl)}</span>
                <div style="display:inline-flex;gap:5px">
                  <button class="btn btn-sm" data-action="copy-text" data-text="${esc(p.proxyUrl)}" data-label="${esc(tr.toastCopiedProxy)}">${icon('copy', 11)} ${esc(tr.copyProxyUrl)}</button>
                  <button class="btn btn-primary btn-sm" data-action="copy-text" data-text="${esc(envSnippet)}" data-label="${esc(tr.toastCopiedEnv)}">${icon('code', 11)} ${esc(tr.copyEnv)}</button>
                </div>
              </div>
            </div>
          `
          : ''
      }
    </div>
  `;
}

function renderApisTab(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const running = d.proxy.running;

  return `
    <div class="view-stack">
      <div class="proxy-bar">
        <div class="proxy-bar-left">
          <div class="proxy-bar-title">
            <span class="dot-sm ${running ? 'dot-ok' : 'dot-idle'}"></span>
            <span>${esc(tr.proxyTitle)}</span>
            <span class="badge ${running ? 'is-ok' : ''}">${esc(running ? `${tr.proxyRunning} :${d.proxy.port}` : tr.proxyStopped)}</span>
          </div>
          <div class="field-help">${esc(tr.proxyHelp)}</div>
          ${d.proxy.error ? `<div class="field-help" style="color:var(--metric-danger)">${esc(d.proxy.error)}</div>` : ''}
        </div>

        <div class="proxy-bar-right">
          <input id="ql-proxy-port" class="port-input" type="number" min="1024" max="65535" value="${d.proxy.port}" title="${esc(tr.proxyPort)}" />
          <button
            type="button"
            role="switch"
            aria-checked="${running}"
            class="ql-switch${running ? ' is-on' : ''}"
            data-action="toggle-proxy"
            data-next="${running ? 'off' : 'on'}"
            title="${esc(running ? tr.proxyRunning : tr.proxyStopped)}"
          >
            <span class="ql-switch-thumb"></span>
          </button>
        </div>
      </div>

      ${
        d.antigravityGateway
          ? (() => {
              const gw = d.antigravityGateway!;
              const activeProv = gw.activeProviderId
                ? d.providers.find((x) => x.id === gw.activeProviderId)
                : null;
              const activeLabel = gw.isHubMode
                ? tr.agyGwHubLabel
                : activeProv?.name || gw.activeProviderId || gw.url || 'Custom Gateway';
              const hubEligibleCount = d.providers.filter((x) => x.enabled && x.kind !== 'anthropic').length;
              return `
                <div class="gw-bar${gw.enabled ? ' is-active' : ''}">
                  <div class="proxy-bar-left">
                    <div class="proxy-bar-title">
                      <span class="dot-sm ${gw.enabled ? 'dot-ok' : 'dot-idle'}"></span>
                      <span>${esc(tr.agyGwTitle)}</span>
                      ${
                        gw.enabled
                          ? `<span class="badge is-ok">${esc(tr.agyGwActive)}: ${esc(activeLabel)}</span>`
                          : ''
                      }
                    </div>
                    <div class="field-help">${esc(gw.enabled ? tr.agyGwRestartHint : tr.agyGwInactive)}</div>
                  </div>
                  <div class="proxy-bar-right">
                    ${
                      hubEligibleCount >= 2 && (!gw.enabled || !gw.isHubMode)
                        ? `<button class="btn btn-sm btn-primary" data-action="use-hub-in-agy">${icon('layers', 11)} ${esc(tr.agyGwHubBtn)}</button>`
                        : ''
                    }
                    ${
                      gw.enabled
                        ? `<button class="btn btn-sm" data-action="disable-agy-gateway">${icon('x', 11)} ${esc(tr.agyGwDisableBtn)}</button>`
                        : ''
                    }
                  </div>
                </div>
              `;
            })()
          : ''
      }

      <div class="panel-header" style="padding:2px 2px 0">
        <div class="panel-title">
          <span>${esc(tr.apisTitle)}</span>
          <span class="badge">${d.providers.length}</span>
        </div>
        <div style="display:inline-flex;gap:5px">
          ${
            d.providers.length > 0
              ? `<button class="btn btn-sm" data-action="sync-all" ${state.syncingAll ? 'disabled' : ''}>${icon('refresh', 11, state.syncingAll ? 'is-spinning' : '')} ${esc(state.syncingAll ? tr.syncing : tr.syncAll)}</button>`
              : ''
          }
          <button class="btn btn-primary btn-sm" data-action="open-add-provider">${icon('plus', 11)} ${esc(tr.addApi)}</button>
        </div>
      </div>

      ${
        d.providers.length === 0
          ? `
            <div class="panel">
              <div class="empty-box">
                <div class="empty-box-title">${esc(tr.noApisTitle)}</div>
                <div style="max-width:340px">${esc(tr.noApisDesc)}</div>
                <button class="btn btn-primary" style="margin-top:6px" data-action="open-add-provider">${icon('plus', 13)} ${esc(tr.addApi)}</button>
              </div>
            </div>
          `
          : d.providers.map((p) => renderProviderCard(p, d)).join('')
      }
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 3: Analytics (exact layout of analytics.png)
// ---------------------------------------------------------------------------
function renderAnalyticsTab(d: DashboardPayload): string {
  const locale = d.settings.locale;
  const tr = t(locale);

  const ranges: Array<{ id: RangeId; label: string }> = [
    { id: 'today', label: tr.rangeToday },
    { id: '7d', label: tr.range7d },
    { id: '14d', label: tr.range14d },
    { id: '30d', label: tr.range30d },
    { id: 'all', label: tr.rangeAll },
  ];
  const sources: Array<{ id: SourceFilter; label: string }> = [
    { id: 'all', label: tr.sourceAll },
    { id: 'local', label: tr.sourceLocal },
    { id: 'proxy', label: tr.sourceProxy },
  ];

  const totTok = Math.max(1, d.kpis.totalTokens);
  const inPct = (d.kpis.inputTokens / totTok) * 100;
  const cachePct = (d.kpis.cacheReadTokens / totTok) * 100;
  const outPct = (d.kpis.outputTokens / totTok) * 100;
  const cacheHitLabel = d.kpis.cacheHitRate !== null ? `${(d.kpis.cacheHitRate * 100).toFixed(1)}%` : '—';

  const activeTrendView: 'curve' | 'heatmap' =
    state.trendView === 'auto' ? (d.range === 'all' ? 'heatmap' : 'curve') : state.trendView;

  const trendSvg =
    activeTrendView === 'curve'
      ? renderTrendAreaChartSvg(
          d.dailySeries,
          state.chartMetric,
          state.chartMetric === 'cost' ? (v) => fmtMoney(v, d) : fmtTokens,
          tr
        )
      : renderHeatmap90dHtml(
          d.heatmap90d,
          (usd) => fmtMoney(usd, d),
          fmtTokens,
          locale,
          tr
        );

  const hasOrca = Boolean(d.orcaSessions && d.orcaSessions.length > 0);
  if (state.analyticsRankTab === 'orca' && !hasOrca) {
    state.analyticsRankTab = 'models';
  }

  let rankBody = '';
  if (state.analyticsRankTab === 'models') {
    const metricVal = (m: DashboardPayload['models'][number]): number => {
      if (state.analyticsSort === 'cost') return m.costUsd;
      if (state.analyticsSort === 'tps') return m.meanTps ?? 0;
      if (state.analyticsSort === 'steps') return m.steps;
      return m.totalTokens;
    };
    const sorted = [...d.models].sort((a, b) => metricVal(b) - metricVal(a));
    const maxRef = Math.max(...sorted.map((m) => metricVal(m)), 1e-9);
    const totalMetricSum = Math.max(
      sorted.reduce((sum, m) => sum + metricVal(m), 0),
      1e-9
    );
    rankBody =
      sorted.length === 0
        ? `<div class="empty-inline">${esc(tr.rankEmpty)}</div>`
        : `<div class="rank-list">${sorted
            .map((m) => {
              const curVal = metricVal(m);
              const barW = curVal > 0 ? Math.max(3, (curVal / maxRef) * 100) : 2;
              const mt = Math.max(1, m.totalTokens);

              // Highlight primary badge & bar matching the active sort criterion
              let primaryBadge = '';
              let barInner = '';
              if (state.analyticsSort === 'cost') {
                const share = (m.costUsd / totalMetricSum) * 100;
                primaryBadge = `<span class="badge is-accent">${share.toFixed(1)}%</span>`;
                barInner = `<div style="width:100%;background:var(--accent-primary)"></div>`;
              } else if (state.analyticsSort === 'tps') {
                primaryBadge = `<span class="badge is-accent">${m.meanTps !== null ? `${m.meanTps} tok/s` : '—'}</span>`;
                barInner = `<div style="width:100%;background:var(--metric-ok)"></div>`;
              } else if (state.analyticsSort === 'steps') {
                const share = (m.steps / totalMetricSum) * 100;
                primaryBadge = `<span class="badge is-accent">${m.steps} ${esc(tr.rankCalls.toLowerCase())} (${share.toFixed(0)}%)</span>`;
                barInner = `<div style="width:100%;background:var(--ctx-output)"></div>`;
              } else {
                const sharePct = (m.totalTokens / totTok) * 100;
                primaryBadge = `<span class="badge is-ok">${sharePct.toFixed(1)}%</span>`;
                barInner = `
                  <div style="width:${((m.inputTokens / mt) * 100).toFixed(1)}%;background:var(--ctx-input)"></div>
                  <div style="width:${((m.cacheReadTokens / mt) * 100).toFixed(1)}%;background:var(--ctx-cached)"></div>
                  <div style="width:${((m.outputTokens / mt) * 100).toFixed(1)}%;background:var(--ctx-output)"></div>
                `;
              }

              return `
                <div class="rank-item">
                  <div class="rank-top">
                    <span class="rank-name" title="${esc(m.modelId)}">${esc(m.modelShort)}</span>
                    <div class="rank-right">
                      ${primaryBadge}
                      <span style="color:var(--text-secondary)">${esc(fmtTokens(m.totalTokens))}</span>
                      <span class="rank-cost">${m.unresolvedSteps === m.steps ? esc(tr.rankUnpriced) : esc(fmtMoney(m.costUsd, d))}</span>
                    </div>
                  </div>
                  <div class="ratio-bar" style="width:${barW.toFixed(1)}%">
                    ${barInner}
                  </div>
                  <div class="rank-meta">
                    <div class="rank-meta-dots">
                      <span class="rank-dot-stat"><i class="dot-sm" style="background:var(--ctx-input)"></i>${esc(fmtTokens(m.inputTokens))}</span>
                      <span class="rank-dot-stat"><i class="dot-sm" style="background:var(--ctx-cached)"></i>${esc(fmtTokens(m.cacheReadTokens))}</span>
                      <span class="rank-dot-stat"><i class="dot-sm" style="background:var(--ctx-output)"></i>${esc(fmtTokens(m.outputTokens))}</span>
                      ${m.meanTps !== null ? `<span>${m.meanTps} tok/s</span>` : ''}
                    </div>
                    <span>${esc(tr.rankCalls)} ${m.steps}</span>
                  </div>
                </div>
              `;
            })
            .join('')}</div>`;
  } else if (state.analyticsRankTab === 'sessions') {
    const sessVal = (s: DashboardPayload['sessions'][number]): number => {
      if (state.analyticsSort === 'cost') return s.costUsd;
      if (state.analyticsSort === 'tps') return s.meanTps ?? 0;
      if (state.analyticsSort === 'steps') return s.stepCount;
      return s.totalTokens;
    };
    const sorted = [...d.sessions].sort((a, b) => sessVal(b) - sessVal(a));
    const maxRef = Math.max(...sorted.map((s) => sessVal(s)), 1e-9);
    const barColor =
      state.analyticsSort === 'tps'
        ? 'var(--metric-ok)'
        : state.analyticsSort === 'steps'
          ? 'var(--ctx-output)'
          : 'var(--accent-primary)';
    rankBody =
      sorted.length === 0
        ? `<div class="empty-inline">${esc(tr.rankEmpty)}</div>`
        : `<div class="rank-list">${sorted
            .slice(0, 15)
            .map((s) => {
              const curVal = sessVal(s);
              const barW = curVal > 0 ? Math.max(3, (curVal / maxRef) * 100) : 2;
              const sortBadge =
                state.analyticsSort === 'tps'
                  ? `<span class="badge is-accent">${s.meanTps !== null ? `${s.meanTps} tok/s` : '—'}</span>`
                  : state.analyticsSort === 'steps'
                    ? `<span class="badge is-accent">${s.stepCount} ${esc(tr.rankCalls.toLowerCase())}</span>`
                    : '';
              return `
                <div class="rank-item">
                  <div class="rank-top">
                    <span class="rank-name" title="${esc(s.title)}">${esc(s.title)}</span>
                    <div class="rank-right">
                      ${sortBadge}
                      <span style="color:var(--text-secondary)">${esc(fmtTokens(s.totalTokens))}</span>
                      <span class="rank-cost">${esc(fmtMoney(s.costUsd, d))}</span>
                    </div>
                  </div>
                  <div class="ratio-bar" style="width:${barW.toFixed(1)}%">
                    <div style="width:100%;background:${barColor}"></div>
                  </div>
                  <div class="rank-meta">
                    <span>${esc(s.latestModelShort)} · ${esc(s.client)} · ${esc(fmtTimeShort(s.lastAt))}${s.meanTps !== null ? ` · ${s.meanTps} tok/s` : ''}</span>
                    <span>${esc(tr.rankCalls)} ${s.stepCount}</span>
                  </div>
                </div>
              `;
            })
            .join('')}</div>`;
  } else {
    const list = d.orcaSessions || [];
    rankBody =
      list.length === 0
        ? `<div class="empty-inline">${esc(tr.rankEmpty)}</div>`
        : `<div class="rank-list">${list
            .slice(0, 15)
            .map(
              (os) => `
              <div class="rank-item">
                <div class="rank-top">
                  <span class="rank-name">${esc(os.title)}</span>
                  <div class="rank-right">
                    <span class="badge is-accent">${esc(os.agent)}</span>
                    ${os.totalTokens !== undefined ? `<span>${esc(fmtTokens(os.totalTokens))}</span>` : ''}
                  </div>
                </div>
                <div class="rank-meta">
                  <span>${esc(os.workspace || '—')}${os.branch ? ` (${esc(os.branch)})` : ''}</span>
                  <span>${os.lastAt ? esc(fmtTimeShort(os.lastAt)) : '—'}</span>
                </div>
              </div>
            `
            )
            .join('')}</div>`;
  }

  if (waitingForUsage()) return waitingNote();
  const board = bridge.host === 'orca' ? state.usage.board : null;
  if (board && !waitingForUsage() && board.range === state.range) {
    const stats = renderUsageStats(
      board,
      {
        metric: state.chartMetric,
        view: state.trendView === 'heatmap' ? 'heatmap' : 'curve',
        rank: state.analyticsRankTab,
        sort: state.analyticsSort,
        extraRank: rankBody,
        extraRankLabel: hasOrca ? `${tr.rankOrca} (${d.orcaSessions!.length})` : '',
      },
      usageFormat()
    );
    return usageProblem() + stats;
  }

  return `
    <div class="view-stack">
      ${usageProblem()}
      <section class="panel">
        <div class="analytics-toolbar">
          <div class="seg-track">
            ${ranges
              .map(
                (r) =>
                  `<button class="seg-btn${state.range === r.id ? ' is-active' : ''}" data-action="set-range" data-range="${r.id}">${esc(r.label)}</button>`
              )
              .join('')}
          </div>
          <div style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap">
            <div class="seg-track">
              ${sources
                .map(
                  (s) =>
                    `<button class="seg-btn${state.sourceFilter === s.id ? ' is-active' : ''}" data-action="set-source" data-source="${s.id}">${esc(s.label)}</button>`
                )
                .join('')}
            </div>
            <button class="mini-pill-btn" data-action="export" data-format="markdown" title="Markdown">${icon('download', 10)} ${esc(tr.exportMd)}</button>
            <button class="mini-pill-btn" data-action="export" data-format="csv" title="CSV">${esc(tr.exportCsv)}</button>
            <button class="mini-pill-btn" data-action="export" data-format="json" title="JSON">${esc(tr.exportJson)}</button>
          </div>
        </div>

        <div class="analytics-kpi-grid">
          <div class="ak-item">
            <span class="ak-label">${esc(tr.summaryTotalTok)}</span>
            <div class="ak-val-row">
              <span class="ak-val">${esc(fmtTokens(d.kpis.totalTokens))}</span>
              <span class="ak-sub">${d.kpis.totalSteps} ${esc(tr.summaryCalls)}</span>
            </div>
          </div>
          <div class="ak-item">
            <span class="ak-label">${esc(tr.summaryEstCost)}</span>
            <div class="ak-val-row">
              <span class="ak-val is-accent">${esc(fmtMoney(d.kpis.costUsd, d))}</span>
            </div>
          </div>
          <div class="ak-item">
            <span class="ak-label"><i class="dot-sm" style="background:var(--ctx-cached)"></i>${esc(tr.summaryCacheHit)}</span>
            <div class="ak-val-row">
              <span class="ak-val is-accent">${esc(cacheHitLabel)}</span>
              <span class="ak-sub">${esc(tr.summaryCacheSaved)} ${esc(fmtMoney(d.kpis.cacheSavingsUsd, d))}</span>
            </div>
          </div>

          <div class="ak-item">
            <span class="ak-label"><i class="dot-sm" style="background:var(--ctx-input)"></i>${esc(tr.summaryInputNew)}</span>
            <div class="ak-val-row">
              <span class="ak-val">${esc(fmtTokens(d.kpis.inputTokens))}</span>
              <span class="ak-sub">${inPct.toFixed(1)}%</span>
            </div>
          </div>
          <div class="ak-item">
            <span class="ak-label"><i class="dot-sm" style="background:var(--ctx-cached)"></i>${esc(tr.summaryCacheRead)}</span>
            <div class="ak-val-row">
              <span class="ak-val">${esc(fmtTokens(d.kpis.cacheReadTokens))}</span>
              <span class="ak-sub">${cachePct.toFixed(1)}%</span>
            </div>
          </div>
          <div class="ak-item">
            <span class="ak-label"><i class="dot-sm" style="background:var(--ctx-output)"></i>${esc(tr.summaryOutput)}</span>
            <div class="ak-val-row">
              <span class="ak-val">${esc(fmtTokens(d.kpis.outputTokens))}</span>
              <span class="ak-sub">${outPct.toFixed(1)}%</span>
            </div>
          </div>
        </div>

        <div class="ratio-bar">
          <div style="width:${inPct.toFixed(2)}%;background:var(--ctx-input)"></div>
          <div style="width:${cachePct.toFixed(2)}%;background:var(--ctx-cached)"></div>
          <div style="width:${outPct.toFixed(2)}%;background:var(--ctx-output)"></div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header" style="flex-wrap:wrap">
          <div class="panel-title">
            <span>${esc(activeTrendView === 'curve' ? tr.trendTitle : tr.heatmapTitle)}</span>
            <span class="badge">${esc(activeTrendView === 'curve' ? d.range : '90d')}</span>
          </div>
          <div style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap">
            <div class="seg-track">
              <button class="seg-btn${activeTrendView === 'curve' ? ' is-active' : ''}" data-action="set-trend-view" data-view="curve">${esc(tr.trendViewCurve)}</button>
              <button class="seg-btn${activeTrendView === 'heatmap' ? ' is-active' : ''}" data-action="set-trend-view" data-view="heatmap">${esc(tr.trendViewHeatmap)}</button>
            </div>
            ${
              activeTrendView === 'curve'
                ? `
                  <div class="seg-track">
                    <button class="seg-btn${state.chartMetric === 'cost' ? ' is-active' : ''}" data-action="set-chart-metric" data-metric="cost">${esc(tr.trendMetricCost)}</button>
                    <button class="seg-btn${state.chartMetric === 'tokens' ? ' is-active' : ''}" data-action="set-chart-metric" data-metric="tokens">${esc(tr.trendMetricTokens)}</button>
                  </div>
                `
                : ''
            }
          </div>
        </div>
        ${trendSvg}
      </section>

      <section class="panel">
        <div class="analytics-toolbar">
          <div class="seg-track">
            <button class="seg-btn${state.analyticsRankTab === 'models' ? ' is-active' : ''}" data-action="set-rank-tab" data-rank-tab="models">${esc(tr.rankModels)} (${d.models.length})</button>
            <button class="seg-btn${state.analyticsRankTab === 'sessions' ? ' is-active' : ''}" data-action="set-rank-tab" data-rank-tab="sessions">${esc(tr.rankSessions)} (${d.sessions.length})</button>
            ${
              hasOrca
                ? `<button class="seg-btn${state.analyticsRankTab === 'orca' ? ' is-active' : ''}" data-action="set-rank-tab" data-rank-tab="orca">${esc(tr.rankOrca)} (${d.orcaSessions!.length})</button>`
                : ''
            }
          </div>
          ${
            state.analyticsRankTab !== 'orca'
              ? `
                <div class="seg-track">
                  <button class="seg-btn${state.analyticsSort === 'tokens' ? ' is-active' : ''}" data-action="set-rank-sort" data-sort="tokens">${esc(tr.sortTokens)}</button>
                  <button class="seg-btn${state.analyticsSort === 'cost' ? ' is-active' : ''}" data-action="set-rank-sort" data-sort="cost">${esc(tr.sortCost)}</button>
                  <button class="seg-btn${state.analyticsSort === 'tps' ? ' is-active' : ''}" data-action="set-rank-sort" data-sort="tps">${esc(tr.sortTps)}</button>
                  <button class="seg-btn${state.analyticsSort === 'steps' ? ' is-active' : ''}" data-action="set-rank-sort" data-sort="steps">${esc(tr.sortSteps)}</button>
                </div>
              `
              : ''
          }
        </div>
        ${rankBody}
      </section>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 4: Steps Timeline (zero horizontal scroll!)
// ---------------------------------------------------------------------------
function renderStepsTab(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const q = state.stepSearch.trim().toLowerCase();
  const filtered = d.recentSteps.filter((s) => {
    if (state.stepAnomaly !== 'ALL' && !s.anomalies.includes(state.stepAnomaly)) return false;
    if (q) {
      const hay = `${s.modelId} ${s.modelShort} ${s.sessionTitle} ${s.client} ${s.source}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filters: Array<{ id: 'ALL' | AnomalyCode; label: string }> = [
    { id: 'ALL', label: tr.anomalyAll },
    { id: 'ERROR', label: tr.anomalyError },
    { id: 'LOW_CACHE', label: tr.anomalyLowCache },
    { id: 'HIGH_CONTEXT', label: tr.anomalyHighCtx },
    { id: 'COMPACTION', label: tr.anomalyCompaction },
    { id: 'HIGH_COST', label: tr.anomalyHighCost },
  ];

  if (waitingForUsage()) return waitingNote();
  const f = usageFormat();
  const board = bridge.host === 'orca' && state.usage.board?.range === state.range ? state.usage.board : null;
  const logOnly = state.stepAnomaly === 'ERROR' || state.stepAnomaly === 'COMPACTION';
  const turnsHtml =
    board && !logOnly
      ? renderUsageTurns(
          board,
          {
            search: state.stepSearch,
            flag: state.stepAnomaly,
            expanded: state.expandedStepId,
            timing: new Map(d.recentSteps.map((s) => [s.source === 'local' ? `${s.sessionId}:${s.stepIndex}` : s.id, s])),
          },
          f
        )
      : '';
  const stepNote = !board
    ? ''
    : logOnly
      ? f.en
        ? 'Errors and compactions are only recorded by Antigravity and proxied API.'
        : 'Lỗi và điểm nén chỉ có ở nhật ký Antigravity và API qua proxy.'
      : f.en
        ? `Latest ${board.turns.length} of ${board.totals.turns.toLocaleString('en-US')} turns. Speed is only available for Antigravity and proxied API.`
        : `${board.turns.length} lượt mới nhất trong ${board.totals.turns.toLocaleString('vi-VN')} lượt. Tốc độ chỉ có ở Antigravity và API qua proxy.`;

  return `
    <div class="view-stack">
      ${usageProblem()}
      <div class="panel">
        ${board ? `<div class="analytics-toolbar">${rangeFilter(state.range, f)}${agentFilter(board, f)}</div><div class="sys-note">${stepNote}</div>` : ''}
        <div class="step-toolbar">
          <input
            id="ql-step-search"
            class="ql-input"
            placeholder="${esc(tr.searchStepsPlaceholder)}"
            value="${esc(state.stepSearch)}"
          />
          <div class="chip-scroll">
            ${filters
              .map(
                (f) =>
                  `<button class="filter-chip${state.stepAnomaly === f.id ? ' is-active' : ''}" data-action="set-anomaly" data-anomaly="${f.id}">${esc(f.label)}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="step-list">
          ${
            turnsHtml
              ? turnsHtml
              : filtered.length === 0 || (board && !logOnly)
              ? `<div class="empty-inline">${esc(tr.stepsEmpty)}</div>`
              : filtered
                  .map((s) => {
                    const isExp = state.expandedStepId === s.id;
                    const badges = s.anomalies
                      .map(
                        (a) =>
                          `<span class="badge ${a === 'ERROR' || a === 'HIGH_COST' ? 'is-danger' : 'is-warn'}">${esc(a)}</span>`
                      )
                      .join('');
                    return `
                      <div class="step-row" data-action="toggle-step" data-step-id="${esc(s.id)}">
                        <div class="step-row-top">
                          <div class="step-row-left">
                            <span class="step-model">${esc(s.modelShort)}</span>
                            <span class="badge">${esc(s.source === 'proxy' ? s.client : tr.stepLocal)}</span>
                            ${badges}
                          </div>
                          <div class="step-row-right">
                            <strong>${esc(fmtMoney(s.costUsd, d))}</strong>
                            <span style="color:var(--text-muted);font-size:10.5px">${esc(fmtTimeShort(s.createdAt))}</span>
                          </div>
                        </div>
                        <div class="step-row-sub">
                          <span>Ctx ${esc(fmtTokens(s.contextTokens))} · Out ${esc(fmtTokens(s.outputTokens))} · Cache ${s.cacheHitRate !== null ? `${(s.cacheHitRate * 100).toFixed(0)}%` : '—'}</span>
                          <span>${s.tps !== null ? `${s.tps}${s.durationEstimated ? '~' : ''} tok/s` : '—'}</span>
                        </div>
                        ${
                          isExp
                            ? `
                              <div class="step-detail-box">
                                <div><span class="k">${esc(tr.stepSession)}</span>${esc(s.sessionTitle)}</div>
                                <div><span class="k">${esc(tr.stepModelId)}</span><span class="ql-mono">${esc(s.modelId)}</span></div>
                                <div><span class="k">${esc(tr.stepNewIn)}</span>${s.inputTokens.toLocaleString()}</div>
                                <div><span class="k">${esc(tr.stepCacheRead)}</span>${s.cacheReadTokens.toLocaleString()}</div>
                                <div><span class="k">${esc(tr.stepOutThink)}</span>${s.outputTokens.toLocaleString()} / ${s.thinkingEstTokens.toLocaleString()}</div>
                                <div><span class="k">${esc(tr.stepDuration)}</span>${s.durationSec !== null ? `${s.durationSec}s${s.durationEstimated ? ` ${tr.stepEstSuffix}` : ''}` : '—'}${s.ttftMs !== null ? ` · TTFT ${s.ttftMs}ms` : ''}</div>
                                <div><span class="k">${esc(tr.stepSaved)}</span>${esc(fmtMoney(s.cacheSavingsUsd, d))}</div>
                                <div><span class="k">${esc(tr.stepContextPct)}</span>${s.contextPct !== null ? `${s.contextPct}%` : '—'}</div>
                              </div>
                              ${s.errorMessage ? `<div style="margin-top:4px;font-size:11px;color:var(--metric-danger)">${esc(tr.stepErrorLabel)}: ${esc(s.errorMessage)}</div>` : ''}
                            `
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Tab 5: Settings (integrated right into TopLongPillNav like Controls tab!)
// ---------------------------------------------------------------------------
function renderSettingsTab(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const s = d.settings;
  const isCustomPlan = s.planPreset === 'custom';

  return `
    <form id="ql-settings-form" class="view-stack">
      <section class="panel">
        <div class="panel-header">
          <div class="panel-title"><span>${esc(tr.settingsGeneralTitle)}</span></div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>${esc(tr.settingsLanguage)}</label>
            <select class="ql-select" name="locale">
              <option value="vi" ${s.locale === 'vi' ? 'selected' : ''}>Tiếng Việt</option>
              <option value="en" ${s.locale === 'en' ? 'selected' : ''}>English</option>
            </select>
          </div>
          <div class="field">
            <label>${esc(tr.settingsCurrency)}</label>
            <select class="ql-select" name="currency">
              ${(['USD', 'VND', 'EUR', 'JPY', 'CNY', 'GBP'] as CurrencyCode[])
                .map((c) => `<option value="${c}" ${s.currency === c ? 'selected' : ''}>${c}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field is-full">
            <label>${esc(tr.settingsVndRate)}</label>
            <input class="ql-input" type="number" name="vndRate" min="1000" step="50" value="${s.fxRates.VND || 25450}" />
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div class="panel-title"><span>${esc(tr.settingsQuotaTitle)}</span></div>
        </div>
        <div class="form-grid">
          <div class="field is-full">
            <label>${esc(tr.settingsPlanPreset)}</label>
            <select class="ql-select" name="planPreset" id="ql-plan-preset">
              ${d.planPresets
                .map(
                  (p) =>
                    `<option value="${esc(p.id)}" ${s.planPreset === p.id ? 'selected' : ''}>${esc(p.label)}</option>`
                )
                .join('')}
            </select>
          </div>
          ${
            isCustomPlan
              ? `
                <div class="field">
                  <label>${esc(tr.settingsCustomG5h)}</label>
                  <input class="ql-input" type="number" min="0" step="1" name="gemini5hBudgetUsd" value="${s.customBudgets.gemini5hBudgetUsd}" />
                </div>
                <div class="field">
                  <label>${esc(tr.settingsCustomG7d)}</label>
                  <input class="ql-input" type="number" min="0" step="1" name="geminiWeeklyBudgetUsd" value="${s.customBudgets.geminiWeeklyBudgetUsd}" />
                </div>
                <div class="field">
                  <label>${esc(tr.settingsCustom3p5h)}</label>
                  <input class="ql-input" type="number" min="0" step="1" name="thirdParty5hBudgetUsd" value="${s.customBudgets.thirdParty5hBudgetUsd}" />
                </div>
                <div class="field">
                  <label>${esc(tr.settingsCustom3p7d)}</label>
                  <input class="ql-input" type="number" min="0" step="1" name="thirdPartyWeeklyBudgetUsd" value="${s.customBudgets.thirdPartyWeeklyBudgetUsd}" />
                </div>
              `
              : ''
          }
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div class="panel-title"><span>${esc(tr.settingsAlertsTitle)}</span></div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>${esc(tr.settingsWarnPct)}</label>
            <input class="ql-input" type="number" name="alertWarnPct" min="10" max="95" value="${s.alertWarnPct}" />
          </div>
          <div class="field">
            <label>${esc(tr.settingsCritPct)}</label>
            <input class="ql-input" type="number" name="alertCriticalPct" min="15" max="100" value="${s.alertCriticalPct}" />
          </div>
          <div class="field is-full">
            <label>${esc(tr.settingsAutoSync)}</label>
            <select class="ql-select" name="autoSyncIntervalSec">
              <option value="0" ${s.autoSyncIntervalSec === 0 ? 'selected' : ''}>${esc(tr.syncManual)}</option>
              <option value="60" ${s.autoSyncIntervalSec === 60 ? 'selected' : ''}>${esc(tr.sync1m)}</option>
              <option value="300" ${s.autoSyncIntervalSec === 300 ? 'selected' : ''}>${esc(tr.sync5m)}</option>
              <option value="900" ${s.autoSyncIntervalSec === 900 ? 'selected' : ''}>${esc(tr.sync15m)}</option>
              <option value="1800" ${s.autoSyncIntervalSec === 1800 ? 'selected' : ''}>${esc(tr.sync30m)}</option>
            </select>
          </div>
          ${
            bridge.host === 'orca'
              ? `<div class="field is-full">
            <label for="ql-system-scan">${esc(tr.settingsSystemScan)}</label>
            <select class="ql-select" id="ql-system-scan" name="systemScanIntervalSec">
              ${[...new Set([0, 60, 300, 900, 1800, s.systemScanIntervalSec])]
                .sort((x, y) => x - y)
                .map((sec) => `<option value="${sec}" ${s.systemScanIntervalSec === sec ? 'selected' : ''}>${sec === 0 ? esc(tr.scanOff) : `${sec / 60} ${esc(tr.scanMinutes)}`}</option>`)
                .join('')}
            </select>
          </div>`
              : ''
          }
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px">
          <span class="field-help">${esc(tr.settingsScanInfo)}: ${d.scanMeta.transcriptFiles} transcripts (${d.scanMeta.scanDurationMs}ms)</span>
          <button type="submit" class="btn btn-primary">${icon('check', 13)} ${esc(tr.saveChanges)}</button>
        </div>
      </section>

      <section class="panel">
        <div class="panel-header">
          <div class="panel-title">
            ${icon('shield', 13)}
            <span>${esc(tr.settingsSecurityTitle)}</span>
          </div>
        </div>
        <div class="sec-list">
          ${d.securityPosture
            .map(
              (item) => `
            <div class="sec-item">
              ${icon('check', 13)}
              <div>
                <strong>${esc(item.label)}</strong>
                <div class="field-help">${esc(item.detail)}</div>
              </div>
            </div>
          `
            )
            .join('')}
        </div>
      </section>
    </form>
  `;
}

// ---------------------------------------------------------------------------
// Modals (Calibrate Pool & Add/Edit API Provider)
// ---------------------------------------------------------------------------
function renderModal(d: DashboardPayload): string {
  if (!state.modal) return '';
  const locale = d.settings.locale;
  const tr = t(locale);

  if (state.modal.type === 'calibrate') {
    const pool = state.modal.pool;
    const defaultMins = Math.max(
      1,
      Math.round((Date.parse(pool.windowResetIso) - Date.now()) / 60_000)
    );
    return `
      <div class="modal-backdrop" data-action="close-modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3 class="modal-title">${esc(tr.calibrateTitle)}: ${esc(formatPoolTitle(pool, tr))}</h3>
            <button class="icon-btn" data-action="close-modal">${icon('x', 14)}</button>
          </div>
          <p class="field-help" style="margin:0">${esc(tr.calibrateHint)}</p>
          <form id="ql-calibrate-form" style="display:flex;flex-direction:column;gap:10px">
            <input type="hidden" name="poolId" value="${pool.id}" />
            <div class="form-grid">
              <div class="field">
                <label>${esc(tr.calibrateRemPct)}</label>
                <input class="ql-input" type="number" name="remainingPct" min="0" max="100" step="0.5" value="${pool.remainingPct}" required />
              </div>
              <div class="field">
                <label>${esc(tr.calibrateResetMins)}</label>
                <input class="ql-input" type="number" name="resetInMinutes" min="1" max="10080" value="${Math.min(10080, defaultMins)}" required />
              </div>
            </div>
            <div class="modal-foot">
              ${
                pool.calibrated
                  ? `<button type="button" class="btn btn-danger" data-action="clear-calibration" data-pool="${pool.id}">${esc(tr.calibrateClear)}</button>`
                  : ''
              }
              <button type="button" class="btn" data-action="close-modal">${esc(tr.cancel)}</button>
              <button type="submit" class="btn btn-primary">${esc(tr.calibrateSave)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  const editing = state.modal.editing;
  const kind = state.modal.selectedKind;
  const preset = state.providerPresets?.[kind];
  const allKinds: ProviderKind[] = [
    'custom',
    'openrouter',
    'openai',
    'deepseek',
    'groq',
    'gemini',
    'anthropic',
  ];
  const supportsAgyGw = Boolean(d.antigravityGateway && kind !== 'anthropic');
  const existingDefaultModel =
    editing && d.antigravityGateway?.activeProviderId === editing.id
      ? d.antigravityGateway.defaultModelId || ''
      : '';
  const hasAdvancedValues = Boolean(
    editing &&
      (editing.monthlyBudgetUsd ||
        editing.rpmLimit ||
        editing.tpmLimit ||
        editing.rpdLimit ||
        editing.customBalancePath ||
        editing.allowLocalhost ||
        existingDefaultModel)
  );

  return `
    <div class="modal-backdrop" data-action="close-modal-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">${esc(editing ? tr.provModalEdit : tr.provModalAdd)}</h3>
          <button class="icon-btn" data-action="close-modal">${icon('x', 14)}</button>
        </div>
        <form id="ql-provider-form" style="display:flex;flex-direction:column;gap:9px">
          ${editing ? `<input type="hidden" name="id" value="${esc(editing.id)}" />` : ''}
          <input type="hidden" name="kind" value="${kind}" />

          <div class="field">
            <label>${esc(tr.provPresetLabel)}</label>
            <div class="preset-grid">
              ${allKinds
                .map((k) => {
                  const mg = providerMonogram(k);
                  const shortLabel =
                    k === 'gemini'
                      ? 'Gemini'
                      : k === 'openrouter'
                        ? 'OpenRouter'
                        : k === 'deepseek'
                          ? 'DeepSeek'
                          : k === 'openai'
                            ? 'OpenAI'
                            : k === 'anthropic'
                              ? 'Anthropic'
                              : k === 'groq'
                                ? 'Groq'
                                : 'Custom';
                  return `
                    <button type="button" class="preset-pill${k === kind ? ' is-active' : ''}" data-action="pick-provider-kind" data-kind="${k}">
                      <span class="prov-monogram" style="width:19px;height:19px;font-size:8.5px;border-radius:5px;background:color-mix(in srgb, ${mg.accent} 20%, transparent);color:${mg.accent}">${esc(mg.code)}</span>
                      <span>${shortLabel}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>

          <div class="field-help">${esc(tr.provQuickHint)}</div>

          <div class="form-grid">
            <div class="field is-full">
              <label>${esc(tr.provBaseUrl)}</label>
              <input class="ql-input ql-mono" name="baseUrl" value="${esc(editing?.baseUrl || preset?.defaultBaseUrl || '')}" placeholder="https://api.example.com" required />
            </div>

            <div class="field is-full">
              <label>${esc(tr.provApiKey)}${editing?.hasKey ? ` (${esc(tr.provApiKeyKeep)}: ${esc(editing.keyMask)} — ${esc(tr.provApiKeyKeepHint)})` : ''}</label>
              <input class="ql-input ql-mono" type="password" name="apiKey" autocomplete="off" placeholder="${esc(preset?.keyHint || 'sk-...')}" ${editing?.hasKey || kind === 'custom' ? '' : 'required'} />
              <span class="field-help">${esc(tr.provVaultNote)}</span>
            </div>
          </div>

          ${
            supportsAgyGw
              ? `
                <label class="checkbox-row" style="align-items:flex-start;padding:7px 9px;border-radius:var(--radius-xs);background:var(--surface-muted)">
                  <input type="checkbox" name="activateInAntigravity" style="margin-top:2px" ${!editing || d.antigravityGateway?.activeProviderId === editing.id ? 'checked' : ''} />
                  <span style="display:flex;flex-direction:column;gap:1px">
                    <strong style="color:var(--text-primary);font-size:11.5px">${esc(tr.provUseInAgyLabel)}</strong>
                    <span class="field-help">${esc(tr.provUseInAgyHelp)}</span>
                  </span>
                </label>
              `
              : kind === 'anthropic'
                ? `<div class="field-help">${esc(tr.agyGwAnthropicHint)}</div>`
                : ''
          }

          <details class="ql-advanced"${hasAdvancedValues ? ' open' : ''}>
            <summary>${esc(tr.provAdvancedToggle)}</summary>
            <div class="form-grid" style="margin-top:9px">
              ${
                preset
                  ? `<div class="field is-full"><div class="field-help">${esc(locale === 'en' ? preset.notesEn : preset.notesVi)}</div></div>`
                  : ''
              }

              <div class="field is-full">
                <label>${esc(tr.provDisplayName)}</label>
                <input class="ql-input" name="name" value="${esc(editing?.name || '')}" placeholder="${esc(tr.provDisplayPlaceholder)}" />
              </div>

              ${
                supportsAgyGw
                  ? `
                    <div class="field is-full">
                      <label>${esc(tr.provDefaultModel)}</label>
                      <input class="ql-input ql-mono" name="defaultModelId" value="${esc(existingDefaultModel)}" placeholder="${esc(tr.provDefaultModelPlaceholder)}" />
                    </div>
                  `
                  : ''
              }

              ${
                preset?.supportsAdminUsageApi
                  ? `
                    <div class="field is-full">
                      <label>${esc(tr.provAdminKey)}</label>
                      <input class="ql-input ql-mono" type="password" name="adminKey" autocomplete="off" placeholder="${kind === 'anthropic' ? 'sk-ant-admin-...' : 'sk-admin-...'}" />
                    </div>
                  `
                  : ''
              }

              ${
                preset?.tierPresets
                  ? `
                    <div class="field is-full">
                      <label>${esc(tr.provTierPreset)}</label>
                      <select class="ql-select" name="tierPreset">
                        <option value="">${esc(tr.provTierNone)}</option>
                        ${preset.tierPresets
                          .map(
                            (tp) =>
                              `<option value="${esc(tp.id)}" ${editing?.tierPreset === tp.id ? 'selected' : ''}>${esc(tp.label)}</option>`
                          )
                          .join('')}
                      </select>
                    </div>
                  `
                  : ''
              }

              <div class="field">
                <label>${esc(tr.provBudget)}</label>
                <input class="ql-input" type="number" step="0.5" min="0" name="monthlyBudgetUsd" value="${editing?.monthlyBudgetUsd ?? ''}" placeholder="${esc(tr.provBudgetPlaceholder)}" />
              </div>
              <div class="field">
                <label>${esc(tr.provRpm)}</label>
                <input class="ql-input" type="number" min="1" name="rpmLimit" value="${editing?.rpmLimit ?? ''}" />
              </div>
              <div class="field">
                <label>${esc(tr.provTpm)}</label>
                <input class="ql-input" type="number" min="1" name="tpmLimit" value="${editing?.tpmLimit ?? ''}" />
              </div>
              <div class="field">
                <label>${esc(tr.provRpd)}</label>
                <input class="ql-input" type="number" min="1" name="rpdLimit" value="${editing?.rpdLimit ?? ''}" />
              </div>

              ${
                kind === 'custom'
                  ? `
                    <div class="field">
                      <label>${esc(tr.provAuthHeader)}</label>
                      <input class="ql-input ql-mono" name="authHeader" value="${esc(editing?.authHeader || 'Authorization')}" />
                    </div>
                    <div class="field">
                      <label>${esc(tr.provAuthPrefix)}</label>
                      <input class="ql-input ql-mono" name="authPrefix" value="${esc(editing?.authPrefix ?? 'Bearer ')}" />
                    </div>
                    <div class="field">
                      <label>${esc(tr.provCustomBalPath)}</label>
                      <input class="ql-input ql-mono" name="customBalancePath" value="${esc(editing?.customBalancePath || '')}" placeholder="/v1/balance" />
                    </div>
                    <div class="field">
                      <label>${esc(tr.provCustomBalJson)}</label>
                      <input class="ql-input ql-mono" name="customBalanceJsonPath" value="${esc(editing?.customBalanceJsonPath || '')}" placeholder="data.balance" />
                    </div>
                    <div class="field is-full">
                      <label class="checkbox-row">
                        <input type="checkbox" name="allowLocalhost" ${editing?.allowLocalhost ? 'checked' : ''} />
                        <span>${esc(tr.provAllowLocalhost)}</span>
                      </label>
                    </div>
                  `
                  : ''
              }
            </div>
          </details>

          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modal">${esc(tr.cancel)}</button>
            <button type="submit" class="btn btn-primary">${icon('check', 13)} ${esc(!editing && supportsAgyGw ? tr.provSaveActivate : tr.provSave)}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Root Render & Form Event Binding
// ---------------------------------------------------------------------------
function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  if (!state.dashboard) {
    root.innerHTML = `<div class="ql-loading"><div class="ql-spinner"></div><span>${esc(t('vi').loadingText)}</span></div>`;
    return;
  }

  const d = state.dashboard;
  let body = '';
  if (state.activeTab === 'system') {
    body = renderSystemTab(
      { ...state.system, warnPct: d.settings.alertWarnPct, criticalPct: d.settings.alertCriticalPct },
      { esc, tokens: fmtTokens, money: fmtMoney }
    );
  } else if (state.activeTab === 'overview') body = renderOverviewTab(d);
  else if (state.activeTab === 'apis') body = renderApisTab(d);
  else if (state.activeTab === 'analytics') body = renderAnalyticsTab(d);
  else if (state.activeTab === 'steps') body = renderStepsTab(d);
  else body = renderSettingsTab(d);

  const prevStage = root.querySelector('.viewport-stage') as HTMLElement | null;
  const savedScrollTop = prevStage ? prevStage.scrollTop : 0;

  root.className = 'app-shell';
  root.innerHTML = `${renderTopDeck(d)}<main class="viewport-stage">${body}</main>${renderModal(d)}`;

  const nextStage = root.querySelector('.viewport-stage') as HTMLElement | null;
  if (nextStage && savedScrollTop > 0) {
    nextStage.scrollTop = savedScrollTop;
  }
  bindDynamicInputs();
}

function bindDynamicInputs(): void {
  const agentSelect = document.getElementById('ql-agent-filter') as HTMLSelectElement | null;
  agentSelect?.addEventListener('change', () => {
    state.usage.agent = agentSelect.value;
    render();
    void refreshSystem();
  });

  const searchEl = document.getElementById('ql-step-search') as HTMLInputElement | null;
  if (searchEl) {
    searchEl.addEventListener('input', () => {
      state.stepSearch = searchEl.value;
      render();
      const restored = document.getElementById('ql-step-search') as HTMLInputElement | null;
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    });
  }

  const planSelect = document.getElementById('ql-plan-preset') as HTMLSelectElement | null;
  if (planSelect && state.dashboard) {
    planSelect.addEventListener('change', () => {
      if (!state.dashboard) return;
      state.dashboard.settings.planPreset = planSelect.value;
      render();
    });
  }

  const calForm = document.getElementById('ql-calibrate-form') as HTMLFormElement | null;
  if (calForm) {
    calForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(calForm);
      state.modal = null;
      render();
      await callServer('ql_calibrate_pool', {
        poolId: String(fd.get('poolId')),
        remainingPct: Number(fd.get('remainingPct')),
        resetInMinutes: Number(fd.get('resetInMinutes')),
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      showToast(getDict().toastCalSaved);
      render();
    });
  }

  const settingsForm = document.getElementById('ql-settings-form') as HTMLFormElement | null;
  if (settingsForm && state.dashboard) {
    settingsForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(settingsForm);
      const vndRate = Number(fd.get('vndRate'));
      const fxRates = {
        ...state.dashboard!.settings.fxRates,
        ...(Number.isFinite(vndRate) && vndRate > 0 ? { VND: vndRate } : {}),
      };
      const patch: Record<string, unknown> = {
        locale: String(fd.get('locale')),
        currency: String(fd.get('currency')),
        planPreset: String(fd.get('planPreset')),
        alertWarnPct: Number(fd.get('alertWarnPct')),
        alertCriticalPct: Number(fd.get('alertCriticalPct')),
        autoSyncIntervalSec: Number(fd.get('autoSyncIntervalSec')),
        ...(fd.has('systemScanIntervalSec') ? { systemScanIntervalSec: Number(fd.get('systemScanIntervalSec')) } : {}),
        fxRates,
        range: state.range,
        sourceFilter: state.sourceFilter,
      };
      if (fd.has('gemini5hBudgetUsd')) {
        patch.customBudgets = {
          gemini5hBudgetUsd: Math.max(0, Number(fd.get('gemini5hBudgetUsd')) || 0),
          geminiWeeklyBudgetUsd: Math.max(0, Number(fd.get('geminiWeeklyBudgetUsd')) || 0),
          thirdParty5hBudgetUsd: Math.max(0, Number(fd.get('thirdParty5hBudgetUsd')) || 0),
          thirdPartyWeeklyBudgetUsd: Math.max(0, Number(fd.get('thirdPartyWeeklyBudgetUsd')) || 0),
        };
      }
      await callServer('ql_save_settings', patch);
      showToast(getDict().toastSettingsSaved);
      render();
    });
  }

  const provForm = document.getElementById('ql-provider-form') as HTMLFormElement | null;
  if (provForm) {
    provForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(provForm);
      const optNum = (key: string): number | null => {
        const raw = String(fd.get(key) ?? '').trim();
        if (!raw) return null;
        const n = Number(raw);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const payload: Record<string, unknown> = {
        name: String(fd.get('name') || '').trim(),
        kind: String(fd.get('kind') || 'custom'),
        baseUrl: String(fd.get('baseUrl') || '').trim(),
        monthlyBudgetUsd: optNum('monthlyBudgetUsd'),
        rpmLimit: optNum('rpmLimit'),
        tpmLimit: optNum('tpmLimit'),
        rpdLimit: optNum('rpdLimit'),
        syncNow: true,
        range: state.range,
        sourceFilter: state.sourceFilter,
      };
      const id = String(fd.get('id') || '').trim();
      if (id) payload.id = id;
      const apiKey = String(fd.get('apiKey') || '').trim();
      if (apiKey) payload.apiKey = apiKey;
      const adminKey = String(fd.get('adminKey') || '').trim();
      if (adminKey) payload.adminKey = adminKey;
      const tierPreset = String(fd.get('tierPreset') || '').trim();
      if (tierPreset) payload.tierPreset = tierPreset;
      const authHeader = String(fd.get('authHeader') || '').trim();
      if (authHeader) payload.authHeader = authHeader;
      if (fd.has('authPrefix')) payload.authPrefix = String(fd.get('authPrefix') || '');
      const cPath = String(fd.get('customBalancePath') || '').trim();
      if (cPath) payload.customBalancePath = cPath;
      const cJson = String(fd.get('customBalanceJsonPath') || '').trim();
      if (cJson) payload.customBalanceJsonPath = cJson;
      if (fd.get('allowLocalhost') === 'on') payload.allowLocalhost = true;
      const activateInAgy = fd.get('activateInAntigravity') === 'on';
      if (activateInAgy) payload.activateInAntigravity = true;
      const defaultModelId = String(fd.get('defaultModelId') || '').trim();
      if (defaultModelId) payload.defaultModelId = defaultModelId;

      state.modal = null;
      state.busy = true;
      render();
      const res = await callServer('ql_upsert_provider', payload);
      state.busy = false;
      if (res) {
        const tr = getDict();
        showToast(activateInAgy ? tr.toastAgyGwEnabled : tr.toastProvSaved);
        state.activeTab = 'apis';
      }
      render();
    });
  }
}

// Delegated click handler
document.addEventListener('click', async (ev) => {
  const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  if (action === 'close-modal-backdrop' && ev.target !== target) return;

  switch (action) {
    case 'switch-tab': {
      const tab = target.dataset.tab as UiTabId;
      if (tab) {
        state.activeTab = tab;
        render();
        const stage = document.querySelector('.viewport-stage') as HTMLElement | null;
        if (stage) stage.scrollTop = 0;
      }
      break;
    }
    case 'refresh':
      await refreshDashboard();
      break;
    case 'system-range':
      state.system.range = target.dataset.value as SystemRange;
      state.system.snapshot = null;
      render();
      await refreshSystem();
      break;
    case 'system-dim':
      state.system.dim = target.dataset.value as GroupDim;
      render();
      break;
    case 'toggle-locale': {
      if (!state.dashboard) break;
      const nextLocale: LocaleId = state.dashboard.settings.locale === 'vi' ? 'en' : 'vi';
      await callServer('ql_save_settings', {
        locale: nextLocale,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      render();
      break;
    }
    case 'toggle-currency': {
      if (!state.dashboard) break;
      const next: CurrencyCode = state.dashboard.settings.currency === 'USD' ? 'VND' : 'USD';
      await callServer('ql_save_settings', {
        currency: next,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      render();
      break;
    }
    case 'toggle-empty-pools':
      state.showEmptyPools = !state.showEmptyPools;
      render();
      break;
    case 'toggle-env': {
      const id = target.dataset.id;
      if (!id) break;
      if (state.expandedEnvIds.has(id)) state.expandedEnvIds.delete(id);
      else state.expandedEnvIds.add(id);
      render();
      break;
    }
    case 'close-modal':
    case 'close-modal-backdrop':
      state.modal = null;
      render();
      break;
    case 'open-calibrate': {
      const poolId = target.dataset.pool;
      const pool = state.dashboard?.quotaPools.find((p) => p.id === poolId);
      if (pool) {
        state.modal = { type: 'calibrate', pool };
        render();
      }
      break;
    }
    case 'clear-calibration': {
      const poolId = target.dataset.pool;
      if (!poolId) break;
      state.modal = null;
      render();
      await callServer('ql_calibrate_pool', {
        poolId,
        clear: true,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      showToast(getDict().toastCalCleared);
      render();
      break;
    }
    case 'open-add-provider':
      state.modal = { type: 'provider', editing: null, selectedKind: 'custom' };
      render();
      break;
    case 'pick-provider-kind': {
      const kind = target.dataset.kind as ProviderKind;
      if (kind && state.modal?.type === 'provider') {
        state.modal = { type: 'provider', editing: state.modal.editing, selectedKind: kind };
        render();
      }
      break;
    }
    case 'edit-provider': {
      const id = target.dataset.id;
      const found = state.dashboard?.providers.find((p) => p.id === id);
      if (found) {
        state.modal = { type: 'provider', editing: found, selectedKind: found.kind };
        render();
      }
      break;
    }
    case 'delete-provider': {
      const id = target.dataset.id;
      if (!id) break;
      await callServer('ql_delete_provider', {
        id,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.expandedEnvIds.delete(id);
      showToast(getDict().toastProvDeleted);
      render();
      break;
    }
    case 'sync-one': {
      const id = target.dataset.id;
      if (!id) break;
      state.syncingProviderId = id;
      render();
      await callServer('ql_sync_providers', {
        id,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.syncingProviderId = null;
      showToast(getDict().toastSyncedOne);
      render();
      break;
    }
    case 'sync-all': {
      state.syncingAll = true;
      render();
      await callServer('ql_sync_providers', {
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.syncingAll = false;
      showToast(getDict().toastSyncedAll);
      render();
      break;
    }
    case 'toggle-proxy': {
      const nextOn = target.dataset.next === 'on';
      const portInput = document.getElementById('ql-proxy-port') as HTMLInputElement | null;
      const port = portInput ? Number(portInput.value) : state.dashboard?.proxy.port || 4319;
      await callServer('ql_toggle_proxy', {
        enabled: nextOn,
        port: Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 4319,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      const tr = getDict();
      showToast(nextOn ? tr.toastProxyOn : tr.toastProxyOff);
      render();
      break;
    }
    case 'use-in-agy': {
      const id = target.dataset.id;
      if (!id) break;
      state.busy = true;
      render();
      const res = await callServer('ql_set_antigravity_gateway', {
        enabled: true,
        mode: 'provider',
        providerId: id,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.busy = false;
      if (res) showToast(getDict().toastAgyGwEnabled);
      render();
      break;
    }
    case 'use-hub-in-agy': {
      state.busy = true;
      render();
      const res = await callServer('ql_set_antigravity_gateway', {
        enabled: true,
        mode: 'hub',
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.busy = false;
      if (res) showToast(getDict().toastAgyGwEnabled);
      render();
      break;
    }
    case 'disable-agy-gateway': {
      state.busy = true;
      render();
      const res = await callServer('ql_set_antigravity_gateway', {
        enabled: false,
        range: state.range,
        sourceFilter: state.sourceFilter,
      });
      state.busy = false;
      if (res) showToast(getDict().toastAgyGwDisabled);
      render();
      break;
    }
    case 'set-range': {
      const r = target.dataset.range as RangeId;
      if (r && r !== state.range) {
        state.range = r;
        state.trendView = 'auto';
        await refreshDashboard();
      }
      break;
    }
    case 'set-trend-view': {
      const v = target.dataset.view as 'curve' | 'heatmap';
      if (v) {
        state.trendView = v;
        render();
      }
      break;
    }
    case 'set-source': {
      const s = target.dataset.source as SourceFilter;
      if (s && s !== state.sourceFilter) {
        state.sourceFilter = s;
        await refreshDashboard();
      }
      break;
    }
    case 'set-chart-metric': {
      const m = target.dataset.metric as 'cost' | 'tokens';
      if (m) {
        state.chartMetric = m;
        render();
      }
      break;
    }
    case 'set-rank-tab': {
      const rt = target.dataset.rankTab as RankTabId;
      if (rt) {
        state.analyticsRankTab = rt;
        render();
      }
      break;
    }
    case 'set-rank-sort': {
      const rs = target.dataset.sort as RankSortId;
      if (rs) {
        state.analyticsSort = rs;
        render();
      }
      break;
    }
    case 'set-anomaly': {
      state.stepAnomaly = (target.dataset.anomaly || 'ALL') as 'ALL' | AnomalyCode;
      render();
      break;
    }
    case 'toggle-step': {
      const sid = target.dataset.stepId || null;
      state.expandedStepId = state.expandedStepId === sid ? null : sid;
      render();
      break;
    }
    case 'copy-text': {
      const text = target.dataset.text || '';
      const label = target.dataset.label || getDict().toastCopiedReport;
      if (text) await copyText(text, label);
      break;
    }
    case 'export': {
      const fmt = target.dataset.format as 'markdown' | 'csv' | 'json';
      if (!fmt) break;
      const res = await callServer('ql_export_report', {
        format: fmt,
        range: state.range,
        sourceFilter: state.sourceFilter,
        ...(bridge.host === 'orca' ? { agent: state.usage.agent } : {}),
      });
      if (res && typeof res.text === 'string') {
        const tr = getDict();
        if (state.canSaveFile) {
          const mime =
            fmt === 'json' ? 'application/json' : fmt === 'csv' ? 'text/csv' : 'text/markdown';
          const filename =
            typeof res.filename === 'string'
              ? res.filename
              : `quotalens.${fmt === 'markdown' ? 'md' : fmt}`;
          try {
            const status = await bridge.saveFile(filename, mime, res.text);
            if (status === 'saved') {
              showToast(`${tr.toastSavedFile} ${filename}`);
              break;
            }
            if (status === 'cancelled') break;
          } catch {
            // Fall back to copy
          }
        }
        await copyText(res.text, `${tr.toastCopiedReport} ${fmt.toUpperCase()}`);
      }
      break;
    }
    case 'send-chat': {
      if (!state.canSendMessage || !state.dashboard) break;
      const res = await callServer('ql_export_report', {
        format: 'markdown',
        range: state.range,
        sourceFilter: state.sourceFilter,
        ...(bridge.host === 'orca' ? { agent: state.usage.agent } : {}),
      });
      if (res && typeof res.text === 'string') {
        await bridge.sendMessage(res.text);
        showToast(getDict().toastSentChat);
      }
      break;
    }
  }
});

// Interactive pointer-following hover tooltip on Trend Area Chart
document.addEventListener('mousemove', (ev) => {
  const hit = (ev.target as Element | null)?.closest?.('.trend-hit') as SVGElement | null;
  if (!hit) return;
  const wrap = hit.closest('[data-trend-interactive]') as HTMLElement | null;
  if (!wrap) return;
  const line = wrap.querySelector('[data-trend-line]') as SVGElement | null;
  const dot = wrap.querySelector('[data-trend-dot]') as SVGElement | null;
  const tip = wrap.querySelector('[data-trend-tip]') as HTMLElement | null;
  const x = hit.getAttribute('data-x') || '0';
  const y = hit.getAttribute('data-y') || '0';
  const xPct = Number(hit.getAttribute('data-xpct') || '50');
  const text = hit.getAttribute('data-tip') || '';
  if (line) {
    line.setAttribute('x1', x);
    line.setAttribute('x2', x);
    line.style.opacity = '0.6';
  }
  if (dot) {
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', y);
    dot.style.opacity = '1';
  }
  if (tip) {
    tip.textContent = text;
    tip.style.left = `${Math.min(86, Math.max(14, xPct))}%`;
    tip.classList.add('is-visible');
  }
});

document.addEventListener('mouseleave', (ev) => {
  const wrap = (ev.target as Element | null)?.closest?.('[data-trend-interactive]') as HTMLElement | null;
  if (!wrap) return;
  const line = wrap.querySelector('[data-trend-line]') as SVGElement | null;
  const dot = wrap.querySelector('[data-trend-dot]') as SVGElement | null;
  const tip = wrap.querySelector('[data-trend-tip]') as HTMLElement | null;
  if (line) line.style.opacity = '0';
  if (dot) dot.style.opacity = '0';
  if (tip) tip.classList.remove('is-visible');
}, true);

function isDashboardUnchanged(cur: DashboardPayload | null, incoming: DashboardPayload): boolean {
  if (!cur) return false;
  return (
    cur.range === incoming.range &&
    cur.sourceFilter === incoming.sourceFilter &&
    cur.kpis.totalSteps === incoming.kpis.totalSteps &&
    cur.kpis.totalTokens === incoming.kpis.totalTokens &&
    cur.kpis.costUsd === incoming.kpis.costUsd &&
    cur.proxy.running === incoming.proxy.running &&
    cur.proxy.port === incoming.proxy.port &&
    cur.providers.length === incoming.providers.length &&
    cur.alerts.length === incoming.alerts.length &&
    cur.latestSession?.lastAt === incoming.latestSession?.lastAt &&
    cur.antigravityGateway?.enabled === incoming.antigravityGateway?.enabled &&
    cur.antigravityGateway?.url === incoming.antigravityGateway?.url
  );
}

// ---------------------------------------------------------------------------
// Dual-Host Lifecycle (Antigravity MCP App + Orca Isolated Panel)
// ---------------------------------------------------------------------------
async function boot(): Promise<void> {
  try {
    await bridge.connect({
      onToolInput(args) {
        if (args.tab) {
          state.activeTab = args.tab;
          state.initialTabResolved = true;
        }
        if (args.range) state.range = args.range;
        if (args.sourceFilter) state.sourceFilter = args.sourceFilter;
      },
      onToolResult(result) {
        const sc = result?.structuredContent ?? null;
        if (!sc) return;
        if (typeof sc.initialTab === 'string') {
          state.activeTab = sc.initialTab as UiTabId;
          state.initialTabResolved = true;
        }
        if (sc.providerPresets) {
          state.providerPresets = sc.providerPresets as Record<ProviderKind, ProviderPresetMeta>;
        }
        if (sc.dashboard) {
          state.dashboard = sc.dashboard as DashboardPayload;
          state.range = state.dashboard.range;
          state.sourceFilter = state.dashboard.sourceFilter;
          document.documentElement.lang = state.dashboard.settings.locale;
          render();
        }
      },
      onDashboardPush(payload) {
        if (!payload.dashboard || state.modal || state.busy) return;
        const incoming = payload.dashboard as DashboardPayload;
        // Never let a mismatched background push overwrite the user's selected range or source filter
        if (incoming.range !== state.range || incoming.sourceFilter !== state.sourceFilter) {
          return;
        }
        if (isDashboardUnchanged(state.dashboard, incoming)) {
          return;
        }
        state.dashboard = incoming;
        document.documentElement.lang = state.dashboard.settings.locale;
        render();
        void refreshSystem();
      },
      onSystemChanged() {
        void refreshSystem();
      },
    });
    state.canSendMessage = bridge.canSendMessage;
    state.canSaveFile = bridge.canSaveFile;
    if (!state.dashboard) {
      await refreshDashboard();
      if (bridge.host === 'orca' && !state.initialTabResolved) {
        state.activeTab = 'system';
        state.initialTabResolved = true;
        render();
      }
    } else {
      render();
    }

    // Quiet 15s live auto-refresh on Antigravity (Orca already pushes via worker timer)
    if (bridge.host !== 'orca') {
      let pollInFlight = false;
      window.setInterval(() => {
        if (
          pollInFlight ||
          document.visibilityState !== 'visible' ||
          state.modal ||
          state.busy ||
          state.syncingAll ||
          state.syncingProviderId
        ) {
          return;
        }
        pollInFlight = true;
        const reqRange = state.range;
        const reqSource = state.sourceFilter;
        void bridge
          .callTool('ql_get_dashboard', { range: reqRange, sourceFilter: reqSource })
          .then((res) => {
            if (res.isError) return;
            const sc = (res.structuredContent ?? null) as Record<string, unknown> | null;
            const incoming = sc?.dashboard as DashboardPayload | undefined;
            if (!incoming) return;
            if (incoming.range !== state.range || incoming.sourceFilter !== state.sourceFilter) return;
            if (state.modal || state.busy || isDashboardUnchanged(state.dashboard, incoming)) return;
            state.dashboard = incoming;
            document.documentElement.lang = state.dashboard.settings.locale;
            render();
          })
          .catch(() => {})
          .finally(() => {
            pollInFlight = false;
          });
      }, 15_000);
    }
  } catch (err) {
    const root = document.getElementById('app');
    if (root) {
      const tr = getDict();
      root.innerHTML = `<div class="panel"><div class="empty-box"><div class="empty-box-title">${esc(tr.connectErrorTitle)}</div><div>${esc(err instanceof Error ? err.message : String(err))}</div></div></div>`;
    }
  }
}

void boot();
