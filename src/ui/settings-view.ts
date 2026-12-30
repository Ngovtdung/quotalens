import type { CurrencyCode, DashboardPayload, ProviderPublicConfig } from '../shared/types.js';
import { clock, esc, type NumberFormat } from './format.js';
import { t, translateSyncMessage } from './i18n.js';
import { icon, providerMonogram } from './icons.js';

export interface SettingsState {
  orca: boolean;
  planDraft: string | null;
  syncingAll: boolean;
  syncingId: string | null;
  openEnv: Set<string>;
}

const CURRENCIES: CurrencyCode[] = ['USD', 'VND', 'EUR', 'JPY', 'CNY', 'GBP'];

const option = (value: string | number, label: string, chosen: boolean) =>
  `<option value="${esc(value)}"${chosen ? ' selected' : ''}>${esc(label)}</option>`;

const row = (label: string, control: string) => `<label class="set"><span>${esc(label)}</span>${control}</label>`;

function envSnippet(p: ProviderPublicConfig): string {
  if (p.kind === 'anthropic') {
    return `ANTHROPIC_BASE_URL=${p.proxyUrl}\nANTHROPIC_API_KEY=quotalens-managed`;
  }
  if (p.kind === 'gemini') {
    const base = p.proxyUrl.replace(/\/v1beta\/?$/i, '');
    return `GOOGLE_GEMINI_BASE_URL=${base}\nGEMINI_API_KEY=quotalens-managed`;
  }
  return `OPENAI_BASE_URL=${p.proxyUrl}\nOPENAI_API_KEY=quotalens-managed`;
}

const spendUnknown = (p: ProviderPublicConfig) =>
  typeof p.sync.usageMonthlyUsd !== 'number' && p.proxyStats.costMonthUsd === 0 && p.proxyStats.unpricedMonth > 0;

export function spendText(p: ProviderPublicConfig, f: NumberFormat): string {
  if (spendUnknown(p)) return f.en ? 'no price yet' : 'chưa có giá';
  return f.money(p.sync.usageMonthlyUsd ?? p.proxyStats.costMonthUsd);
}

function provider(p: ProviderPublicConfig, d: DashboardPayload, v: SettingsState, f: NumberFormat): string {
  const { locale, alertWarnPct, alertCriticalPct } = d.settings;
  const tr = t(locale);
  const mark = providerMonogram(p.kind);
  const { sync, proxyStats: used } = p;
  const limits = sync.rateLimits;
  const left = (remaining: number | null | undefined, cap: number | null, lately: number) =>
    remaining ?? (cap !== null ? Math.max(0, cap - lately) : null);
  const reqLimit = limits?.limitRequests ?? p.rpmLimit;
  const reqLeft = left(limits?.remainingRequests, p.rpmLimit, used.requestsLastMin);
  const tokLimit = limits?.limitTokens ?? p.tpmLimit;
  const tokLeft = left(limits?.remainingTokens, p.tpmLimit, used.tokensLastMin);
  const spent = sync.usageMonthlyUsd ?? used.costMonthUsd;
  const budgetPct = !spendUnknown(p) && p.monthlyBudgetUsd ? Math.min(100, (spent / p.monthlyBudgetUsd) * 100) : null;
  const balance = typeof sync.balanceUsd === 'number' ? sync.balanceUsd : null;
  const creditPct = balance !== null && sync.creditLimitUsd ? Math.min(100, Math.max(0, (balance / sync.creditLimitUsd) * 100)) : null;
  const hasBalance = typeof sync.balanceRaw === 'number' && Boolean(sync.balanceCurrency);
  const hero = hasBalance ? `${sync.balanceRaw!.toFixed(2)} ${sync.balanceCurrency}` : p.monthlyBudgetUsd ? spendText(p, f) : '';
  const heroOf = hasBalance && sync.creditLimitUsd ? `/ $${sync.creditLimitUsd.toFixed(2)}` : !hasBalance && p.monthlyBudgetUsd ? `/ ${f.money(p.monthlyBudgetUsd)} (${tr.apiBudgetLabel})` : '';
  const budgetTone = budgetPct === null ? '' : budgetPct >= alertCriticalPct ? ' is-danger' : budgetPct >= alertWarnPct ? ' is-warn' : '';
  const heroTone = budgetTone || (balance === null ? '' : balance <= 0.2 ? ' is-danger' : balance <= 1 ? ' is-warn' : '');
  const barPct = creditPct ?? budgetPct;
  const gateway = d.antigravityGateway;
  const inUse = Boolean(gateway?.enabled && (gateway.activeProviderId === p.id || (gateway.isHubMode && p.enabled && p.kind !== 'anthropic')));
  const opened = v.openEnv.has(p.id);
  const busy = v.syncingId === p.id;
  const at = sync.lastSyncedAt ? Date.parse(sync.lastSyncedAt) : NaN;
  const snippet = envSnippet(p);
  const action = (name: string, label: string, art: string, extra = '') =>
    `<button type="button" class="icon-btn" data-action="${name}" data-id="${esc(p.id)}" title="${esc(label)}" aria-label="${esc(`${label}: ${p.name}`)}"${extra}>${art}</button>`;
  return `
    <li class="prov" data-key="${esc(p.id)}">
      <div class="prov-head">
        <span class="prov-monogram" style="--tone:${mark.accent}">${esc(mark.code)}</span>
        <div class="prov-title">
          <div><strong>${esc(p.name)}</strong>${inUse ? `<span class="pill is-live">${icon('zap', 12)}${esc(tr.agyGwActiveBadge)}</span>` : ''}${p.hasAdminKey ? `<span class="pill is-accent">${esc(tr.apiAdminBadge)}</span>` : ''}</div>
          <p class="prov-state is-${esc(sync.status)}">${sync.status === 'error' || sync.status === 'warning' ? icon('alertTriangle', 12) : ''}<span>${esc([translateSyncMessage(sync.message, sync.status, locale), p.keyMask, Number.isFinite(at) ? clock(at) : ''].filter(Boolean).join(', '))}</span></p>
        </div>
        <div class="prov-actions">
          ${action('sync-one', tr.syncOne, icon('refresh', 14, busy ? 'is-spinning' : ''), busy ? ' disabled' : '')}
          ${action('toggle-env', tr.envToggle, icon('code', 14), ` aria-expanded="${opened}"`)}
          ${action('edit-provider', tr.editApi, icon('edit', 14))}
          ${action('delete-provider', tr.deleteApi, icon('trash', 14))}
        </div>
      </div>
      ${hero ? `<p class="prov-hero"><strong class="${heroTone.trim()}">${esc(hero)}</strong> ${esc(heroOf)}</p>` : ''}
      ${barPct === null ? '' : `<div class="bar"><i class="bar-fill${creditPct === null ? budgetTone : ''}" style="width:${barPct.toFixed(1)}%"></i></div>`}
      <dl class="prov-stats">
        ${reqLimit === null ? '' : `<div><dt>${esc(tr.apiRpmLabel)}</dt><dd>${reqLeft === null ? '—' : f.count(reqLeft)}/${f.count(reqLimit)}</dd></div>`}
        ${tokLimit === null ? '' : `<div><dt>${esc(tr.apiTpmLabel)}</dt><dd>${tokLeft === null ? '—' : f.tokens(tokLeft)}/${f.tokens(tokLimit)}</dd></div>`}
        <div><dt>${esc(tr.apiTodayLabel)}</dt><dd>${f.count(used.requestsToday)}${p.rpdLimit ? `/${f.count(p.rpdLimit)}` : ''} ${esc(tr.proxyReqShort)}, ${f.tokens(used.tokensToday)}, ${f.money(used.costTodayUsd)}</dd></div>
      </dl>
      ${
        gateway && !inUse && p.kind !== 'anthropic'
          ? `<button type="button" class="btn" data-action="use-in-agy" data-id="${esc(p.id)}">${icon('zap', 13)}${esc(tr.agyGwUseBtn)}</button>`
          : gateway && p.kind === 'anthropic'
            ? `<p class="note">${esc(tr.agyGwAnthropicHint)}</p>`
            : ''
      }
      ${
        opened
          ? `<div class="prov-env"><pre>${esc(snippet)}</pre><div class="filters">
              <button type="button" class="btn" data-action="copy-text" data-text="${esc(p.proxyUrl)}" data-label="${esc(tr.toastCopiedProxy)}">${icon('copy', 13)}${esc(tr.copyProxyUrl)}</button>
              <button type="button" class="btn" data-action="copy-text" data-text="${esc(snippet)}" data-label="${esc(tr.toastCopiedEnv)}">${icon('code', 13)}${esc(tr.copyEnv)}</button>
            </div></div>`
          : ''
      }
    </li>`;
}

function apis(d: DashboardPayload, v: SettingsState, f: NumberFormat): string {
  const tr = t(d.settings.locale);
  const any = d.providers.length > 0;
  return `
    <section class="panel" data-key="apis">
      <div class="set-head">
        <h2 class="mon-title">${icon('plug', 15)}<span>${esc(tr.apisTitle)}</span>${any ? `<span class="mon-count">${d.providers.length}</span>` : ''}</h2>
        ${any ? `<button type="button" class="btn" data-action="sync-all"${v.syncingAll ? ' disabled' : ''}>${icon('refresh', 13, v.syncingAll ? 'is-spinning' : '')}${esc(v.syncingAll ? tr.syncing : tr.syncAll)}</button>` : ''}
        <button type="button" class="btn btn-primary" data-action="open-add-provider">${icon('plus', 13)}${esc(tr.addApi)}</button>
      </div>
      ${any ? `<ul class="provs">${d.providers.map((p) => provider(p, d, v, f)).join('')}</ul>` : `<p class="mon-empty">${esc(tr.noApisDesc)}</p>`}
    </section>`;
}

function proxy(d: DashboardPayload): string {
  const tr = t(d.settings.locale);
  const { running, port, error } = d.proxy;
  return `
    <section class="panel" data-key="proxy">
      <div class="set-head">
        <h2 class="mon-title">${icon('activity', 15)}<span>${esc(tr.proxyTitle)}</span></h2>
        <span class="set-state${running ? ' is-ok' : ''}">${esc(running ? tr.proxyRunning : tr.proxyStopped)}</span>
        <input id="ql-proxy-port" class="ql-input port-input" type="number" min="1024" max="65535" value="${port}" aria-label="${esc(tr.proxyPort)}" title="${esc(tr.proxyPort)}" />
        <button type="button" role="switch" aria-checked="${running}" class="ql-switch${running ? ' is-on' : ''}" data-action="toggle-proxy" data-next="${running ? 'off' : 'on'}" aria-label="${esc(tr.proxyTitle)}"><span class="ql-switch-thumb"></span></button>
      </div>
      <p class="note">${esc(tr.proxyHelp)}</p>
      ${error ? `<p class="note is-danger">${esc(error)}</p>` : ''}
    </section>`;
}

function gateway(d: DashboardPayload): string {
  const gw = d.antigravityGateway;
  if (!gw) return '';
  const tr = t(d.settings.locale);
  const active = gw.isHubMode ? tr.agyGwHubLabel : d.providers.find((x) => x.id === gw.activeProviderId)?.name || gw.activeProviderId || gw.url || 'Custom Gateway';
  const canHub = d.providers.filter((x) => x.enabled && x.kind !== 'anthropic').length >= 2 && (!gw.enabled || !gw.isHubMode);
  return `
    <section class="panel" data-key="gateway">
      <div class="set-head">
        <h2 class="mon-title">${icon('zap', 15)}<span>${esc(tr.agyGwTitle)}</span></h2>
        ${gw.enabled ? `<span class="set-state is-ok">${esc(tr.agyGwActive)}: ${esc(active)}</span>` : ''}
        ${canHub ? `<button type="button" class="btn btn-primary" data-action="use-hub-in-agy">${icon('layers', 13)}${esc(tr.agyGwHubBtn)}</button>` : ''}
        ${gw.enabled ? `<button type="button" class="btn" data-action="disable-agy-gateway">${icon('x', 13)}${esc(tr.agyGwDisableBtn)}</button>` : ''}
      </div>
      <p class="note">${esc(gw.enabled ? tr.agyGwRestartHint : tr.agyGwInactive)}</p>
    </section>`;
}

function form(d: DashboardPayload, v: SettingsState): string {
  const tr = t(d.settings.locale);
  const s = d.settings;
  const plan = v.planDraft ?? s.planPreset;
  const number = (name: string, value: number, rest: string) => `<input class="ql-input" type="number" name="${name}" value="${value}" ${rest} />`;
  const budgets: Array<[string, keyof typeof s.customBudgets]> = [
    [tr.settingsCustomG5h, 'gemini5hBudgetUsd'],
    [tr.settingsCustomG7d, 'geminiWeeklyBudgetUsd'],
    [tr.settingsCustom3p5h, 'thirdParty5hBudgetUsd'],
    [tr.settingsCustom3p7d, 'thirdPartyWeeklyBudgetUsd'],
  ];
  const syncs: Array<[number, string]> = [[0, tr.syncManual], [60, tr.sync1m], [300, tr.sync5m], [900, tr.sync15m], [1800, tr.sync30m]];
  const scans = [...new Set([0, 60, 300, 900, 1800, s.systemScanIntervalSec])].sort((x, y) => x - y);
  return `
    <form id="ql-settings-form" class="set-form" data-key="settings-form">
      <section class="panel" data-key="general">
        <h2 class="mon-title">${icon('sliders', 15)}<span>${esc(tr.settingsGeneralTitle)}</span></h2>
        ${row(tr.settingsLanguage, `<select class="ql-select" name="locale">${option('vi', 'Tiếng Việt', s.locale === 'vi')}${option('en', 'English', s.locale === 'en')}</select>`)}
        ${row(tr.settingsCurrency, `<select class="ql-select" name="currency">${CURRENCIES.map((c) => option(c, c, s.currency === c)).join('')}</select>`)}
        ${row(tr.settingsVndRate, number('vndRate', s.fxRates.VND || 25450, 'min="1000" step="50"'))}
      </section>
      <section class="panel" data-key="alerts">
        <h2 class="mon-title">${icon('alertTriangle', 15)}<span>${esc(tr.settingsAlertsTitle)}</span></h2>
        ${row(tr.settingsWarnPct, number('alertWarnPct', s.alertWarnPct, 'min="10" max="95"'))}
        ${row(tr.settingsCritPct, number('alertCriticalPct', s.alertCriticalPct, 'min="15" max="100"'))}
        ${row(tr.settingsAutoSync, `<select class="ql-select" name="autoSyncIntervalSec">${syncs.map(([sec, label]) => option(sec, label, s.autoSyncIntervalSec === sec)).join('')}</select>`)}
        ${v.orca ? row(tr.settingsSystemScan, `<select class="ql-select" id="ql-system-scan" name="systemScanIntervalSec">${scans.map((sec) => option(sec, sec === 0 ? tr.scanOff : `${sec / 60} ${tr.scanMinutes}`, s.systemScanIntervalSec === sec)).join('')}</select>`) : ''}
      </section>
      <section class="panel" data-key="plan">
        <h2 class="mon-title">${icon('target', 15)}<span>${esc(tr.settingsQuotaTitle)}</span></h2>
        ${row(tr.settingsPlanPreset, `<select class="ql-select" name="planPreset" id="ql-plan-preset">${d.planPresets.map((p) => option(p.id, p.label, plan === p.id)).join('')}</select>`)}
        ${plan === 'custom' ? budgets.map(([label, key]) => row(label, number(key, s.customBudgets[key], 'min="0" step="1"'))).join('') : ''}
      </section>
      <div class="set-save" data-key="save">
        <span class="note">${esc(tr.settingsScanInfo)}: ${d.scanMeta.transcriptFiles} transcripts (${d.scanMeta.scanDurationMs} ms)</span>
        <button type="submit" class="btn btn-primary">${icon('check', 13)}${esc(tr.saveChanges)}</button>
      </div>
    </form>`;
}

export function renderSettings(d: DashboardPayload, v: SettingsState, f: NumberFormat): string {
  const tr = t(d.settings.locale);
  return `
    <div class="mon is-settings" data-key="settings">
      <div class="mon-side" data-key="apis-side">${apis(d, v, f)}${proxy(d)}${gateway(d)}</div>
      <div class="mon-side" data-key="form-side">
        ${form(d, v)}
        <details class="panel sec" data-key="security">
          <summary class="mon-title">${icon('shield', 15)}<span>${esc(tr.settingsSecurityTitle)}</span>${icon('chevronRight', 12, 'acct-arrow')}</summary>
          <dl>${d.securityPosture.map((item) => `<div><dt>${esc(item.label)}</dt><dd>${esc(item.detail)}</dd></div>`).join('')}</dl>
        </details>
      </div>
    </div>`;
}
