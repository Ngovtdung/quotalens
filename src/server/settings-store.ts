import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_FX_RATES, PLAN_PRESETS } from '../shared/pricing-catalog.js';
import type { CurrencyCode, PoolCalibration, QuotaPoolStatus, UserSettings } from '../shared/types.js';

export function createDefaultSettings(): UserSettings {
  return {
    locale: 'vi',
    currency: 'USD',
    fxRates: { ...DEFAULT_FX_RATES },
    planPreset: 'ai_pro',
    customBudgets: {
      gemini5hBudgetUsd: 15,
      geminiWeeklyBudgetUsd: 90,
      thirdParty5hBudgetUsd: 10,
      thirdPartyWeeklyBudgetUsd: 55,
    },
    calibrations: {},
    alertWarnPct: 75,
    alertCriticalPct: 90,
    autoSyncIntervalSec: 300,
    systemScanIntervalSec: 300,
    proxyEnabled: false,
    proxyPort: 4319,
    scanTranscriptDirs: [],
  };
}

export function writeJsonAtomic(filePath: string, data: unknown, mode?: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', ...(mode ? { mode } : {}) });
  renameSync(tmpPath, filePath);
}

const VALID_CURRENCIES: CurrencyCode[] = ['USD', 'VND', 'EUR', 'JPY', 'CNY', 'GBP'];
const VALID_POOL_IDS: QuotaPoolStatus['id'][] = [
  'gemini_5h',
  'gemini_weekly',
  'third_party_5h',
  'third_party_weekly',
];

export function sanitizeSettings(raw: Partial<UserSettings> | null | undefined): UserSettings {
  const def = createDefaultSettings();
  if (!raw || typeof raw !== 'object') return def;

  const locale = raw.locale === 'en' ? 'en' : 'vi';
  const currency = VALID_CURRENCIES.includes(raw.currency as CurrencyCode)
    ? (raw.currency as CurrencyCode)
    : def.currency;

  const fxRates: Record<CurrencyCode, number> = { ...def.fxRates };
  if (raw.fxRates && typeof raw.fxRates === 'object') {
    for (const c of VALID_CURRENCIES) {
      const n = Number((raw.fxRates as Record<string, unknown>)[c]);
      if (Number.isFinite(n) && n > 0) fxRates[c] = n;
    }
  }
  fxRates.USD = 1;

  const validPreset = PLAN_PRESETS.some((p) => p.id === raw.planPreset)
    ? String(raw.planPreset)
    : def.planPreset;

  const cb = raw.customBudgets && typeof raw.customBudgets === 'object' ? raw.customBudgets : def.customBudgets;
  const clampBudget = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 100_000 ? n : fb;
  };

  const calibrations: Partial<Record<QuotaPoolStatus['id'], PoolCalibration>> = {};
  if (raw.calibrations && typeof raw.calibrations === 'object') {
    for (const pid of VALID_POOL_IDS) {
      const cal = (raw.calibrations as Record<string, PoolCalibration | undefined>)[pid];
      if (!cal || typeof cal !== 'object') continue;
      const rem = Number(cal.remainingPct);
      if (!Number.isFinite(rem) || rem < 0 || rem > 100) continue;
      if (typeof cal.resetAtIso !== 'string' || !Number.isFinite(Date.parse(cal.resetAtIso))) continue;
      calibrations[pid] = {
        remainingPct: +rem.toFixed(1),
        resetAtIso: cal.resetAtIso,
        calibratedAtIso:
          typeof cal.calibratedAtIso === 'string' && Number.isFinite(Date.parse(cal.calibratedAtIso))
            ? cal.calibratedAtIso
            : new Date().toISOString(),
        calibratedCostUsd: Math.max(0, Number(cal.calibratedCostUsd) || 0),
      };
    }
  }

  const warn = Number(raw.alertWarnPct);
  const crit = Number(raw.alertCriticalPct);
  const alertWarnPct = Number.isFinite(warn) && warn >= 10 && warn <= 95 ? Math.round(warn) : def.alertWarnPct;
  const alertCriticalPct =
    Number.isFinite(crit) && crit > alertWarnPct && crit <= 100 ? Math.round(crit) : Math.max(alertWarnPct + 5, def.alertCriticalPct);

  const interval = Number(raw.autoSyncIntervalSec);
  const autoSyncIntervalSec =
    Number.isFinite(interval) && (interval === 0 || (interval >= 30 && interval <= 86400))
      ? Math.round(interval)
      : def.autoSyncIntervalSec;

  const scanEvery = Number(raw.systemScanIntervalSec);
  const systemScanIntervalSec =
    raw.systemScanIntervalSec !== null && (scanEvery === 0 || (scanEvery >= 60 && scanEvery <= 86400))
      ? Math.round(scanEvery)
      : def.systemScanIntervalSec;

  const port = Number(raw.proxyPort);
  const proxyPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : def.proxyPort;

  const scanTranscriptDirs = Array.isArray(raw.scanTranscriptDirs)
    ? raw.scanTranscriptDirs.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10)
    : [];

  return {
    locale,
    currency,
    fxRates,
    planPreset: validPreset,
    customBudgets: {
      gemini5hBudgetUsd: clampBudget(cb.gemini5hBudgetUsd, def.customBudgets.gemini5hBudgetUsd),
      geminiWeeklyBudgetUsd: clampBudget(cb.geminiWeeklyBudgetUsd, def.customBudgets.geminiWeeklyBudgetUsd),
      thirdParty5hBudgetUsd: clampBudget(cb.thirdParty5hBudgetUsd, def.customBudgets.thirdParty5hBudgetUsd),
      thirdPartyWeeklyBudgetUsd: clampBudget(cb.thirdPartyWeeklyBudgetUsd, def.customBudgets.thirdPartyWeeklyBudgetUsd),
    },
    calibrations,
    alertWarnPct,
    alertCriticalPct,
    autoSyncIntervalSec,
    systemScanIntervalSec,
    proxyEnabled: Boolean(raw.proxyEnabled),
    proxyPort,
    scanTranscriptDirs,
  };
}

export class SettingsStore {
  private readonly filePath: string;
  private current: UserSettings;
  private fileSig = '';

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'settings.json');
    this.current = this.load();
  }

  private getFileSig(): string {
    try {
      const st = statSync(this.filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  }

  private syncFromDiskIfChanged(): void {
    const sig = this.getFileSig();
    if (sig && sig !== this.fileSig) {
      this.current = this.load();
    }
  }

  private load(): UserSettings {
    this.fileSig = this.getFileSig();
    if (!existsSync(this.filePath)) return createDefaultSettings();
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<UserSettings>;
      return sanitizeSettings(parsed);
    } catch {
      return createDefaultSettings();
    }
  }

  get(): UserSettings {
    this.syncFromDiskIfChanged();
    return structuredClone(this.current);
  }

  update(patch: Partial<UserSettings>): UserSettings {
    this.syncFromDiskIfChanged();
    const merged: Partial<UserSettings> = {
      ...this.current,
      ...patch,
      fxRates: { ...this.current.fxRates, ...(patch.fxRates || {}) },
      customBudgets: { ...this.current.customBudgets, ...(patch.customBudgets || {}) },
      calibrations:
        patch.calibrations !== undefined
          ? { ...this.current.calibrations, ...patch.calibrations }
          : this.current.calibrations,
    };
    this.current = sanitizeSettings(merged);
    writeJsonAtomic(this.filePath, this.current);
    this.fileSig = this.getFileSig();
    return structuredClone(this.current);
  }

  setCalibration(poolId: QuotaPoolStatus['id'], cal: PoolCalibration | null): UserSettings {
    this.syncFromDiskIfChanged();
    const nextCals = { ...this.current.calibrations };
    if (cal === null) {
      delete nextCals[poolId];
    } else {
      nextCals[poolId] = cal;
    }
    this.current = sanitizeSettings({ ...this.current, calibrations: nextCals });
    writeJsonAtomic(this.filePath, this.current);
    this.fileSig = this.getFileSig();
    return structuredClone(this.current);
  }
}
