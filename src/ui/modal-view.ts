import type { ProviderPresetMeta } from '../shared/pricing-catalog.js';
import type { DashboardPayload, ProviderKind, ProviderPublicConfig, QuotaPoolStatus } from '../shared/types.js';
import { esc } from './format.js';
import { t, type I18nDict } from './i18n.js';
import { icon, providerMonogram } from './icons.js';

export type ModalState =
  | { type: 'calibrate'; pool: QuotaPoolStatus }
  | { type: 'provider'; editing: ProviderPublicConfig | null; selectedKind: ProviderKind };

export function formatPoolTitle(pool: QuotaPoolStatus, tr: I18nDict): string {
  const win = pool.windowType === '5h' ? tr.quota5hLabel : tr.quotaWeeklyLabel;
  return `${win} (${pool.family})`;
}

export function renderModal(modal: ModalState | null, d: DashboardPayload, presets: Record<ProviderKind, ProviderPresetMeta> | null): string {
  if (!modal) return '';
  const locale = d.settings.locale;
  const tr = t(locale);

  if (modal.type === 'calibrate') {
    const pool = modal.pool;
    const defaultMins = Math.max(
      1,
      Math.round((Date.parse(pool.windowResetIso) - Date.now()) / 60_000)
    );
    return `
      <div class="modal-backdrop" data-key="modal-calibrate-${esc(pool.id)}" data-action="close-modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true">
          <div class="modal-head">
            <h3 class="modal-title">${esc(tr.calibrateTitle)}: ${esc(formatPoolTitle(pool, tr))}</h3>
            <button type="button" class="icon-btn" data-action="close-modal" aria-label="${esc(tr.cancel)}">${icon('x', 14)}</button>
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

  const editing = modal.editing;
  const kind = modal.selectedKind;
  const preset = presets?.[kind];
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
    <div class="modal-backdrop" data-key="modal-provider-${kind}-${esc(editing?.id ?? 'new')}" data-action="close-modal-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3 class="modal-title">${esc(editing ? tr.provModalEdit : tr.provModalAdd)}</h3>
          <button type="button" class="icon-btn" data-action="close-modal" aria-label="${esc(tr.cancel)}">${icon('x', 14)}</button>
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
                      <span class="prov-monogram" style="--tone:${mg.accent}">${esc(mg.code)}</span>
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
                    <strong style="color:var(--text-primary)">${esc(tr.provUseInAgyLabel)}</strong>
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
