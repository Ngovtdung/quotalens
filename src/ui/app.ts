import type { ProviderPresetMeta } from '../shared/pricing-catalog.js';
import type {
  CurrencyCode,
  DashboardPayload,
  LocaleId,
  ProviderKind,
  RangeId,
  SourceFilter,
} from '../shared/types.js';
import { renderSparklineSvg } from './charts.js';
import { dashBoard } from './dash-board.js';
import { esc, numberFormat, type NumberFormat } from './format.js';
import { createHostBridge } from './host-bridge.js';
import {
  fmtRelativeResetLocalized,
  t,
  translateSyncMessage,
  type I18nDict,
} from './i18n.js';
import { icon, providerMonogram } from './icons.js';
import type { UsageBoard } from '../system/types.js';
import { formatPoolTitle, renderModal, type ModalState } from './modal-view.js';
import {
  contextPick,
  freshness,
  measuresLimit,
  numbered,
  readBook,
  renamed,
  renderMonitor,
  sessionTitle,
  type AccountBook,
  type ContextPick,
  type MonitorFormat,
} from './monitor-view.js';
import { patch } from './morph.js';
import { renderSettings, spendText } from './settings-view.js';
import { renderStats, type StatsState } from './stats-view.js';
import { renderTurns, type TurnsState } from './turns-view.js';

type UiTabId = 'overview' | 'analytics' | 'steps' | 'settings';

interface AppState {
  dashboard: DashboardPayload | null;
  providerPresets: Record<ProviderKind, ProviderPresetMeta> | null;
  activeTab: UiTabId;
  range: RangeId;
  sourceFilter: SourceFilter;
  stats: Pick<StatsState, 'metric' | 'view' | 'rank' | 'sort' | 'more'>;
  stepModel: string;
  stepFlag: TurnsState['flag'];
  expandedStepId: string | null;
  expandedEnvIds: Set<string>;
  showEmptyPools: boolean;
  busy: boolean;
  syncingAll: boolean;
  syncingProviderId: string | null;
  canSendMessage: boolean;
  canSaveFile: boolean;
  initialTabResolved: boolean;
  book: AccountBook;
  open: Set<string>;
  usage: { board: UsageBoard | null; error: string; agent: string };
  held: ContextPick | null;
  pinned: string;
  planDraft: string | null;
  modal: ModalState | null;
}

const state: AppState = {
  dashboard: null,
  providerPresets: null,
  activeTab: 'overview',
  range: '7d',
  sourceFilter: 'all',
  stats: { metric: 'cost', view: 'total', rank: 'models', sort: 'tokens', more: false },
  stepModel: '',
  stepFlag: 'ALL',
  expandedStepId: null,
  expandedEnvIds: new Set<string>(),
  showEmptyPools: false,
  busy: false,
  syncingAll: false,
  syncingProviderId: null,
  canSendMessage: false,
  canSaveFile: false,
  initialTabResolved: false,
  book: readBook(null),
  open: new Set<string>(),
  usage: { board: null, error: '', agent: '' },
  held: null,
  pinned: '',
  planDraft: null,
  modal: null,
};

const bridge = createHostBridge();
state.canSaveFile = bridge.canSaveFile;

function tabOf(id: unknown): UiTabId {
  if (id === 'apis' || id === 'settings') return 'settings';
  return id === 'analytics' || id === 'steps' ? id : 'overview';
}

function getLocale(): LocaleId {
  return state.dashboard?.settings.locale === 'en' ? 'en' : 'vi';
}

function getDict(): I18nDict {
  return t(getLocale());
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

function numbers(d: DashboardPayload | null = state.dashboard): NumberFormat {
  const currency: CurrencyCode = d?.settings.currency || 'USD';
  return numberFormat({ en: d?.settings.locale === 'en', currency, rate: d?.settings.fxRates?.[currency] || 1 });
}

const fmtTokens = (n: number): string => numbers().tokens(n);
const fmtMoney = (usd: number | null | undefined, d: DashboardPayload | null = state.dashboard): string => numbers(d).money(usd);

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

const POLL_MS = 15_000;
const DASHBOARD_EVERY = 4;
let systemTimer = 0;
let systemRequest = 0;
let systemBusy = false;
let polls = 0;
let onScreen = true;
let shownSince = Date.now();

const isShown = () => onScreen && document.visibilityState === 'visible';

async function refreshSystem(fresh = false): Promise<void> {
  if (bridge.host !== 'orca') return;
  window.clearTimeout(systemTimer);
  if (!isShown()) return;
  const request = ++systemRequest;
  systemBusy = true;
  const use = await bridge.callTool('ql_get_usage', { range: state.range, agent: state.usage.agent, ...(fresh ? { fresh: true } : {}) });
  if (request !== systemRequest) return;
  systemBusy = false;
  const board = use.structuredContent?.usage as UsageBoard | undefined;
  if (!use.isError && board) {
    state.usage.board = board;
    state.usage.error = '';
    const book = numbered(state.book, board.overview.limits);
    if (book !== state.book) saveBook(book);
  } else {
    state.usage.error = use.content?.find((c) => c.type === 'text')?.text || 'không rõ lý do';
  }
  if (board?.scanning.active) systemTimer = window.setTimeout(() => void refreshSystem(), 3000);
  if (!state.busy) render();
}

let bookReady = false;

function saveBook(book: AccountBook): void {
  state.book = book;
  if (bookReady) void bridge.save('accounts', book).catch(() => showToast(getDict().toastActionFailed));
}

async function pollDashboard(): Promise<void> {
  if (state.modal || state.busy) return;
  const { range, sourceFilter } = state;
  const res = await bridge.callTool('ql_get_dashboard', { range, sourceFilter });
  const incoming = res.structuredContent?.dashboard as DashboardPayload | undefined;
  if (res.isError || !incoming || state.busy || range !== state.range || sourceFilter !== state.sourceFilter) return;
  state.dashboard = incoming;
  render();
}

function wake(): void {
  if (!isShown()) return;
  shownSince = Date.now();
  polls = 0;
  void refreshSystem();
}

function startLive(): void {
  document.addEventListener('visibilitychange', wake);
  new IntersectionObserver((seen) => {
    const now = seen[seen.length - 1].isIntersecting;
    if (now === onScreen) return;
    onScreen = now;
    wake();
  }).observe(document.documentElement);
  window.setInterval(() => {
    if (!isShown() || systemBusy) return;
    void refreshSystem();
    if (++polls % DASHBOARD_EVERY === 0 || !state.dashboard) void pollDashboard();
  }, POLL_MS);
  let beat = 0;
  window.setInterval(() => {
    if (isShown() && (state.activeTab === 'overview' || ++beat % 15 === 0)) render();
  }, 1000);
}

function usageFormat(): MonitorFormat {
  return { esc, ...numbers() };
}

function usageProblem(): string {
  if (bridge.host !== 'orca') return '';
  const en = getLocale() === 'en';
  if (state.usage.error && state.usage.board) {
    return `<p class="note is-danger" data-key="stale" role="status">${en ? 'Last refresh failed' : 'Lần tải gần nhất bị lỗi'} (${esc(state.usage.error)}), ${en ? 'showing older figures' : 'đang hiện số cũ hơn'}.</p>`;
  }
  if (!state.usage.error) return '';
  return `<div class="alert-strip is-warning" data-key="no-usage"><span class="alert-strip-title">${en ? 'No machine-wide figures' : 'Không lấy được số toàn máy'}: ${esc(state.usage.error)}. ${en ? 'Figures below cover Antigravity and proxied API only.' : 'Số bên dưới chỉ gồm Antigravity và API qua proxy.'}</span></div>`;
}

function waitingForUsage(): boolean {
  if (bridge.host !== 'orca' || state.usage.error) return false;
  const b = state.usage.board;
  return !b || b.range !== state.range || b.agent !== state.usage.agent;
}

const waitingNote = () =>
  `<div class="mon" data-key="waiting"><section class="panel mon-reading" role="status"><span class="ql-spinner" aria-hidden="true"></span>${getLocale() === 'en' ? 'Reading figures' : 'Đang đọc số liệu'}</section></div>`;

async function refreshDashboard(): Promise<void> {
  state.busy = true;
  render();
  void refreshSystem(true);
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
  const orca = bridge.host === 'orca';
  const now = Date.now();
  const latest = orca ? sessionTitle(state.usage.board, state.held, now) : d.latestSession ? { name: d.latestSession.title, agent: '', live: false } : null;
  const fresh = orca ? freshness({ board: state.usage.board, error: state.usage.error, now, shownSince, en: locale === 'en' }) : null;
  const tabs: Array<[UiTabId, string, Parameters<typeof icon>[0]]> = [
    ['overview', tr.tabOverview, 'activity'],
    ['analytics', tr.tabAnalytics, 'barChart'],
    ['steps', tr.tabSteps, 'list'],
    ['settings', tr.tabSettings, 'sliders'],
  ];

  return `
    <header class="top-deck">
      <div class="top-session-bar">
        <span class="top-name" title="${esc(latest ? `${tr.latestPrefix}: ${latest.name}${latest.agent ? `, ${latest.agent}` : ''}` : 'QuotaLens')}">${latest ? `<span>${esc(tr.latestPrefix)} </span><strong>${esc(latest.name)}</strong>` : '<strong>QuotaLens</strong>'}</span>
        ${latest?.live ? `<span class="pill is-live">${icon('zap', 12)}${locale === 'en' ? 'Running' : 'Đang chạy'}</span>` : ''}
        ${fresh ? `<span class="top-fresh${fresh.late ? ' is-late' : ''}" title="${esc(state.usage.error)}">${fresh.late ? icon('alertTriangle', 12) : ''}${esc(fresh.text)}</span>` : ''}
        ${state.canSendMessage ? `<button class="icon-btn" data-action="send-chat" title="${esc(tr.sendToChat)}" aria-label="${esc(tr.sendToChat)}">${icon('send', 14)}</button>` : ''}
        <button class="icon-btn" data-action="refresh" title="${esc(tr.refresh)}" aria-label="${esc(tr.refresh)}" ${state.busy ? 'disabled' : ''}>${icon('refresh', 14, state.busy ? 'is-spinning' : '')}</button>
      </div>
      <nav class="tabs" role="tablist">
        ${tabs
          .map(([id, label, iconName]) => {
            const active = state.activeTab === id;
            return `<button class="tab${active ? ' is-active' : ''}" data-action="switch-tab" data-tab="${id}" role="tab" aria-selected="${active}" aria-label="${esc(label)}" title="${esc(label)}">${icon(iconName, 14)}<span>${esc(label)}</span></button>`;
          })
          .join('')}
      </nav>
    </header>
  `;
}

// ---------------------------------------------------------------------------
// Tab 1: Overview (modeled on context.png + widget-quota.png + widget-bento-metrics.png)
// ---------------------------------------------------------------------------
function shownAlerts(d: DashboardPayload): DashboardPayload['alerts'] {
  const real = bridge.host === 'orca' && measuresLimit(state.usage.board, 'antigravity', Date.now());
  return real ? d.alerts.filter((a) => !a.id.startsWith('pool:')) : d.alerts;
}

function renderAlerts(d: DashboardPayload): string {
  const guessed = bridge.host === 'orca' ? (d.settings.locale === 'en' ? 'Estimated: ' : 'Ước tính: ') : '';
  return shownAlerts(d)
    .slice(0, 2)
    .map(
      (a) => `
      <div class="alert-strip is-${a.severity}" data-key="alert-${esc(a.id)}" role="status">
        ${icon('alertTriangle', 14)}
        <span><strong>${a.id.startsWith('pool:') ? guessed : ''}${esc(a.title)}</strong> ${esc(a.detail)}</span>
      </div>`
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
        <span class="panel-meta">${esc(presetObj?.label || d.settings.planPreset)}</span>
      </div>

      ${
        visiblePools.length > 0
            ? poolRowsHtml
            : `<div class="empty-inline">${esc(tr.quotaEmpty)}</div>`
      }

      <div class="quota-legend">
        <div class="quota-legend-items">
          <span class="quota-legend-item"><i class="legend-bar"></i>${esc(tr.quotaLegendUsed)}</span>
          <span class="quota-legend-item"><i class="legend-tick"></i>${esc(tr.quotaLegendPace)}</span>
        </div>
        ${
          hiddenCount > 0 || state.showEmptyPools
            ? `<button class="link-btn" data-action="toggle-empty-pools">${esc(state.showEmptyPools ? tr.quotaHideEmpty : `${tr.quotaShowEmpty} (+${hiddenCount})`)}</button>`
            : ''
        }
      </div>
    </section>
  `;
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
                        ? `${spendText(p, numbers(d))} / ${fmtMoney(p.monthlyBudgetUsd, d)}`
                        : p.sync.tierLabel || translateSyncMessage(p.sync.message, p.sync.status, locale);

                  return `
                    <div class="api-glance-row" data-action="switch-tab" data-tab="settings">
                      <div class="api-glance-left">
                        <span class="prov-monogram" style="--tone:${mg.accent}">${esc(mg.code)}</span>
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
  if (bridge.host === 'orca') {
    const { board, error } = state.usage;
    const view = {
      board,
      error,
      now: Date.now(),
      book: state.book,
      open: state.open,
      shown: contextPick(board, Date.now(), state.held, state.pinned),
      pinned: state.pinned,
      warnPct: d.settings.alertWarnPct,
      dangerPct: d.settings.alertCriticalPct,
      en: getLocale() === 'en',
    };
    return renderAlerts(d) + renderMonitor(view, usageFormat());
  }
  return `
    <div class="view-stack" data-key="overview">
      ${renderAlerts(d)}
      ${renderBentoMetrics(d)}
      ${renderContextCard(d)}
      ${renderQuotaCard(d)}
      ${renderApiGlanceCard(d)}
    </div>
  `;
}

const wholeBoard = () => (bridge.host === 'orca' && state.usage.board?.range === state.range ? state.usage.board : null);

function renderStatsTab(d: DashboardPayload): string {
  if (waitingForUsage()) return waitingNote();
  const board = wholeBoard();
  const view = { ...state.stats, source: board ? null : state.sourceFilter, orca: d.orcaSessions || [] };
  return usageProblem() + renderStats(board || dashBoard(d), view, usageFormat());
}

function renderTurnsTab(d: DashboardPayload): string {
  if (waitingForUsage()) return waitingNote();
  const board = wholeBoard();
  const logged = dashBoard(d);
  const view = {
    whole: board !== null,
    model: state.stepModel,
    flag: state.stepFlag,
    expanded: state.expandedStepId,
    now: Date.now(),
    steps: d.recentSteps,
    logged: logged.turns,
  };
  return usageProblem() + renderTurns(board || logged, view, usageFormat());
}

function renderSettingsTab(d: DashboardPayload): string {
  const view = {
    orca: bridge.host === 'orca',
    planDraft: state.planDraft,
    syncingAll: state.syncingAll,
    syncingId: state.syncingProviderId,
    openEnv: state.expandedEnvIds,
  };
  return renderSettings(d, view, numbers(d));
}

// ---------------------------------------------------------------------------
// Root Render & Form Event Binding
// ---------------------------------------------------------------------------
let drawn = '';

function render(): void {
  const root = document.getElementById('app');
  if (!root) return;
  let html = `<div class="ql-loading"><div class="ql-spinner"></div><span>${esc(t('vi').loadingText)}</span></div>`;
  if (state.dashboard) {
    const d = state.dashboard;
    const tab = state.activeTab;
    state.held = contextPick(state.usage.board, Date.now(), state.held, '');
    const body =
      tab === 'overview' ? renderOverviewTab(d) : tab === 'analytics' ? renderStatsTab(d) : tab === 'steps' ? renderTurnsTab(d) : renderSettingsTab(d);
    root.className = 'app-shell';
    html = `${renderTopDeck(d)}<main class="viewport-stage" data-key="tab-${tab}">${body}</main>${renderModal(state.modal, d, state.providerPresets)}`;
  }
  if (html === drawn) return;
  drawn = html;
  const next = document.createElement('template');
  next.innerHTML = html;
  patch(root, next.content);
  showPoint();
  bindDynamicInputs();
}

const bound = new WeakSet<Element>();

function unbound<T extends HTMLElement>(id: string): T | null {
  const el = document.getElementById(id) as T | null;
  if (!el || bound.has(el)) return null;
  bound.add(el);
  return el;
}

function bindDynamicInputs(): void {
  const agentSelect = unbound<HTMLSelectElement>('ql-agent-filter');
  agentSelect?.addEventListener('change', () => {
    state.usage.agent = agentSelect.value;
    render();
    void refreshSystem();
  });

  const modelSelect = unbound<HTMLSelectElement>('ql-model-filter');
  modelSelect?.addEventListener('change', () => {
    state.stepModel = modelSelect.value;
    render();
  });

  const planSelect = unbound<HTMLSelectElement>('ql-plan-preset');
  planSelect?.addEventListener('change', () => {
    state.planDraft = planSelect.value;
    render();
  });

  const calForm = unbound<HTMLFormElement>('ql-calibrate-form');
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

  const settingsForm = unbound<HTMLFormElement>('ql-settings-form');
  if (settingsForm && state.dashboard) {
    settingsForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(settingsForm);
      const vndRate = Number(fd.get('vndRate'));
      const fxRates = {
        ...state.dashboard!.settings.fxRates,
        ...(Number.isFinite(vndRate) && vndRate > 0 ? { VND: vndRate } : {}),
      };
      const changes: Record<string, unknown> = {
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
        changes.customBudgets = {
          gemini5hBudgetUsd: Math.max(0, Number(fd.get('gemini5hBudgetUsd')) || 0),
          geminiWeeklyBudgetUsd: Math.max(0, Number(fd.get('geminiWeeklyBudgetUsd')) || 0),
          thirdParty5hBudgetUsd: Math.max(0, Number(fd.get('thirdParty5hBudgetUsd')) || 0),
          thirdPartyWeeklyBudgetUsd: Math.max(0, Number(fd.get('thirdPartyWeeklyBudgetUsd')) || 0),
        };
      }
      if (await callServer('ql_save_settings', changes)) {
        state.planDraft = null;
        showToast(getDict().toastSettingsSaved);
      }
      render();
    });
  }

  const provForm = unbound<HTMLFormElement>('ql-provider-form');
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
        state.activeTab = 'settings';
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
      state.activeTab = tabOf(target.dataset.tab);
      state.planDraft = null;
      render();
      document.querySelector(`[data-tab="${state.activeTab}"]`)?.scrollIntoView({ block: 'nearest' });
      break;
    }
    case 'refresh':
      await refreshDashboard();
      break;
    case 'toggle-open': {
      const id = target.dataset.id || '';
      if (!state.open.delete(id)) state.open.add(id);
      render();
      break;
    }
    case 'pin-session': {
      const id = target.dataset.id || '';
      state.pinned = state.pinned === id ? '' : id;
      render();
      break;
    }
    case 'toggle-more':
      state.stats.more = !state.stats.more;
      render();
      break;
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
        document.querySelector<HTMLElement>('.preset-pill.is-active')?.focus();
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
        state.stats.more = false;
        await refreshDashboard();
      }
      break;
    }
    case 'set-trend-view':
      state.stats.view = target.dataset.view as StatsState['view'];
      render();
      break;
    case 'set-source': {
      const s = target.dataset.source as SourceFilter;
      if (s && s !== state.sourceFilter) {
        state.sourceFilter = s;
        await refreshDashboard();
      }
      break;
    }
    case 'set-chart-metric':
      state.stats.metric = target.dataset.metric as StatsState['metric'];
      render();
      break;
    case 'set-rank-tab':
      state.stats.rank = target.dataset.rankTab as StatsState['rank'];
      state.stats.more = false;
      render();
      break;
    case 'set-rank-sort':
      state.stats.sort = target.dataset.sort as StatsState['sort'];
      render();
      break;
    case 'set-anomaly':
      state.stepFlag = target.dataset.anomaly as TurnsState['flag'];
      render();
      break;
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

document.addEventListener('submit', (ev) => {
  const form = ev.target as HTMLFormElement;
  if (form.dataset.form !== 'rename-account') return;
  ev.preventDefault();
  saveBook(renamed(state.book, form.dataset.id || '', String(new FormData(form).get('name') || '')));
  render();
});

let pointAt = -1;

function showPoint(): void {
  const plot = document.querySelector<HTMLElement>('[data-plot]');
  if (!plot) {
    pointAt = -1;
    return;
  }
  const hit = plot.querySelectorAll<HTMLElement>('.plot-hit')[pointAt];
  const { x = '0', y = '0', tip = '' } = hit?.dataset ?? {};
  plot.classList.toggle('is-reading', Boolean(hit));
  const line = plot.querySelector<HTMLElement>('[data-plot-cursor]')!;
  const dot = plot.querySelector<HTMLElement>('[data-plot-dot]')!;
  const box = plot.querySelector<HTMLElement>('[data-plot-tip]')!;
  line.style.left = `${x}%`;
  dot.style.left = `${x}%`;
  dot.style.top = `${y}%`;
  box.style.left = `${x}%`;
  box.style.transform = `translateX(-${x}%)`;
  if (box.textContent !== tip) box.textContent = tip;
}

function readPoint(next: number): void {
  if (next === pointAt) return;
  pointAt = next;
  showPoint();
}

document.addEventListener('pointermove', (ev) => {
  const over = ev.target as Element | null;
  if (!over?.closest?.('.plot-area')) {
    if (!document.activeElement?.closest('[data-plot]')) readPoint(-1);
    return;
  }
  const hit = over.closest('.plot-hit');
  if (hit) readPoint([...hit.parentElement!.querySelectorAll('.plot-hit')].indexOf(hit));
});

document.addEventListener('focusout', (ev) => {
  if ((ev.target as Element).closest('[data-plot]')) readPoint(-1);
});

document.addEventListener('keydown', (ev) => {
  const on = ev.target as HTMLElement;
  if (ev.key === 'Escape') {
    for (const menu of document.querySelectorAll('details.menu[open]')) menu.removeAttribute('open');
    if (state.modal) {
      state.modal = null;
      render();
    }
    return;
  }
  if (on.matches('[data-plot]') && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
    ev.preventDefault();
    const last = on.querySelectorAll('.plot-hit').length - 1;
    const from = pointAt < 0 ? last + (ev.key === 'ArrowLeft' ? 1 : 0) : pointAt;
    readPoint(Math.min(last, Math.max(0, from + (ev.key === 'ArrowLeft' ? -1 : 1))));
    return;
  }
  if (on.matches('tr[data-action]') && (ev.key === 'Enter' || ev.key === ' ')) {
    ev.preventDefault();
    on.click();
  }
});

document.addEventListener('click', (ev) => {
  const on = ev.target as Element;
  for (const menu of document.querySelectorAll('details.menu[open]')) {
    if (!menu.contains(on) || on.closest('.menu-list button')) menu.removeAttribute('open');
  }
});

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
          state.activeTab = tabOf(args.tab);
          state.initialTabResolved = true;
        }
        if (args.range) state.range = args.range;
        if (args.sourceFilter) state.sourceFilter = args.sourceFilter;
      },
      onToolResult(result) {
        const sc = result?.structuredContent ?? null;
        if (!sc) return;
        if (typeof sc.initialTab === 'string') {
          state.activeTab = tabOf(sc.initialTab);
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
    try {
      state.book = readBook(await bridge.load('accounts'));
      bookReady = true;
    } catch {
      showToast(getLocale() === 'en' ? 'Saved account names are unavailable' : 'Không đọc được tên tài khoản đã lưu');
    }
    if (!state.dashboard) {
      await refreshDashboard();
    } else {
      render();
    }

    if (bridge.host === 'orca') startLive();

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
      drawn = '';
      root.innerHTML = `<div class="panel"><div class="empty-box"><div class="empty-box-title">${esc(tr.connectErrorTitle)}</div><div>${esc(err instanceof Error ? err.message : String(err))}</div></div></div>`;
    }
  }
}

void boot();
