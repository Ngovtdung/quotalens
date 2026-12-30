import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROVIDER_PRESETS } from '../shared/pricing-catalog.js';
import type {
  ProviderKind,
  ProviderPublicConfig,
  ProviderSyncState,
  RateLimitSnapshot,
  UsageStepRecord,
} from '../shared/types.js';
import { writeJsonAtomic } from './settings-store.js';

interface EncryptedBlob {
  iv: string;
  tag: string;
  data: string;
}

export interface StoredProviderRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  baseUrl: string;
  authHeader: string;
  authPrefix: string;
  apiKeyEnc: EncryptedBlob | null;
  adminKeyEnc: EncryptedBlob | null;
  tierPreset?: string;
  monthlyBudgetUsd: number | null;
  rpmLimit: number | null;
  tpmLimit: number | null;
  rpdLimit: number | null;
  customBalancePath?: string;
  customBalanceJsonPath?: string;
  allowLocalhost?: boolean;
  createdAt: string;
  sync: ProviderSyncState;
}

export interface ProviderInput {
  id?: string;
  name: string;
  kind: ProviderKind;
  enabled?: boolean;
  baseUrl?: string;
  authHeader?: string;
  authPrefix?: string;
  apiKey?: string;
  adminKey?: string;
  tierPreset?: string;
  monthlyBudgetUsd?: number | null;
  rpmLimit?: number | null;
  tpmLimit?: number | null;
  rpdLimit?: number | null;
  customBalancePath?: string;
  customBalanceJsonPath?: string;
  allowLocalhost?: boolean;
}

export function maskSecret(secret: string): string {
  const s = String(secret || '').trim();
  if (!s) return '';
  if (s.length <= 10) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  '100.100.100.200',
]);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost')) return true;
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  if (/^(?:fc|fd|fe80)/i.test(h)) return true;
  return false;
}

export function validateProviderBaseUrl(rawUrl: string, allowLocalhost = false): string {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Base URL không hợp lệ (cần dạng https://...).');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Chỉ hỗ trợ giao thức http:// hoặc https://.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (CLOUD_METADATA_HOSTS.has(host)) {
    throw new Error('Không cho phép kết nối tới địa chỉ Cloud Metadata.');
  }
  if (isPrivateOrLocalHostname(host)) {
    if (!allowLocalhost) {
      throw new Error('Địa chỉ mạng nội bộ/localhost bị chặn mặc định. Bật tùy chọn "Cho phép localhost" nếu bạn dùng Ollama/vLLM cục bộ.');
    }
  } else if (parsed.protocol !== 'https:') {
    throw new Error('API bên ngoài bắt buộc dùng HTTPS để bảo vệ API key.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function createIdleSyncState(): ProviderSyncState {
  return {
    status: 'idle',
    lastSyncedAt: null,
    httpStatus: null,
    message: 'Chưa đồng bộ',
    rateLimits: null,
  };
}

export class ProviderVault {
  private readonly keyPath: string;
  private readonly providersPath: string;
  private readonly usageLedgerPath: string;
  private masterKey: Buffer;
  private providers: StoredProviderRecord[] = [];
  private proxySteps: UsageStepRecord[] = [];
  private providersFileSig = '';
  private ledgerFileSig = '';

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.keyPath = join(dataDir, '.vault.key');
    this.providersPath = join(dataDir, 'providers.enc.json');
    this.usageLedgerPath = join(dataDir, 'proxy-usage.jsonl');
    this.masterKey = this.loadOrCreateMasterKey();
    this.providers = this.loadProviders();
    this.proxySteps = this.loadProxySteps();
  }

  private loadOrCreateMasterKey(): Buffer {
    if (existsSync(this.keyPath)) {
      const hex = readFileSync(this.keyPath, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    const key = randomBytes(32);
    mkdirSync(dirname(this.keyPath), { recursive: true });
    writeFileSync(this.keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    return key;
  }

  encryptSecret(plain: string): EncryptedBlob {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: encrypted.toString('base64'),
    };
  }

  decryptSecret(blob: EncryptedBlob | null | undefined): string {
    if (!blob || !blob.iv || !blob.tag || !blob.data) return '';
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.masterKey,
        Buffer.from(blob.iv, 'base64')
      );
      decipher.setAuthTag(Buffer.from(blob.tag, 'base64'));
      const out = Buffer.concat([
        decipher.update(Buffer.from(blob.data, 'base64')),
        decipher.final(),
      ]);
      return out.toString('utf8');
    } catch {
      return '';
    }
  }

  private getFileSig(filePath: string): string {
    try {
      const st = statSync(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  }

  syncFromDiskIfChanged(): void {
    const provSig = this.getFileSig(this.providersPath);
    if (provSig && provSig !== this.providersFileSig) {
      this.providers = this.loadProviders();
    }
    const ledSig = this.getFileSig(this.usageLedgerPath);
    if (ledSig && ledSig !== this.ledgerFileSig) {
      this.proxySteps = this.loadProxySteps();
    }
  }

  private loadProviders(): StoredProviderRecord[] {
    this.providersFileSig = this.getFileSig(this.providersPath);
    if (!existsSync(this.providersPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.providersPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((p) => p && typeof p.id === 'string' && typeof p.kind === 'string');
    } catch {
      return [];
    }
  }

  private saveProviders(): void {
    writeJsonAtomic(this.providersPath, this.providers, 0o600);
    this.providersFileSig = this.getFileSig(this.providersPath);
  }

  private loadProxySteps(): UsageStepRecord[] {
    this.ledgerFileSig = this.getFileSig(this.usageLedgerPath);
    if (!existsSync(this.usageLedgerPath)) return [];
    const steps: UsageStepRecord[] = [];
    try {
      const text = readFileSync(this.usageLedgerPath, 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const obj = JSON.parse(trimmed) as UsageStepRecord;
          if (obj && typeof obj.id === 'string' && Number.isFinite(obj.createdAtMs)) {
            steps.push(obj);
          }
        } catch {
          // Skip malformed trailing line
        }
      }
    } catch {
      return [];
    }
    return steps.slice(-20_000);
  }

  appendProxyStep(step: UsageStepRecord): void {
    this.proxySteps.push(step);
    if (this.proxySteps.length > 20_000) {
      this.proxySteps = this.proxySteps.slice(-20_000);
    }
    try {
      appendFileSync(this.usageLedgerPath, `${JSON.stringify(step)}\n`, { encoding: 'utf8', mode: 0o600 });
      this.ledgerFileSig = this.getFileSig(this.usageLedgerPath);
    } catch {
      // Non-fatal persistence failure
    }
  }

  getProxySteps(): UsageStepRecord[] {
    this.syncFromDiskIfChanged();
    return this.proxySteps;
  }

  listRaw(): StoredProviderRecord[] {
    this.syncFromDiskIfChanged();
    return this.providers;
  }

  getRaw(id: string): StoredProviderRecord | null {
    this.syncFromDiskIfChanged();
    return this.providers.find((p) => p.id === id) ?? null;
  }

  getDecryptedCredentials(id: string): { apiKey: string; adminKey: string } {
    const rec = this.getRaw(id);
    if (!rec) return { apiKey: '', adminKey: '' };
    return {
      apiKey: this.decryptSecret(rec.apiKeyEnc),
      adminKey: this.decryptSecret(rec.adminKeyEnc),
    };
  }

  upsertProvider(input: ProviderInput): StoredProviderRecord {
    this.syncFromDiskIfChanged();
    const preset = PROVIDER_PRESETS[input.kind] ?? PROVIDER_PRESETS.custom;
    const existing = input.id ? this.getRaw(input.id) : null;
    const allowLocalhost = Boolean(input.allowLocalhost ?? existing?.allowLocalhost ?? false);
    const baseUrl = validateProviderBaseUrl(
      input.baseUrl?.trim() || existing?.baseUrl || preset.defaultBaseUrl,
      allowLocalhost
    );

    let fallbackHostName = '';
    try {
      fallbackHostName = new URL(baseUrl).hostname;
    } catch {
      fallbackHostName = '';
    }
    const cleanName = String(input.name || '').trim() || fallbackHostName || preset.label;
    const authHeader = String(input.authHeader ?? existing?.authHeader ?? preset.authHeader).trim() || 'Authorization';
    const authPrefix = input.authPrefix !== undefined ? String(input.authPrefix) : existing?.authPrefix ?? preset.authPrefix;

    let apiKeyEnc = existing?.apiKeyEnc ?? null;
    if (typeof input.apiKey === 'string' && input.apiKey.trim().length > 0) {
      apiKeyEnc = this.encryptSecret(input.apiKey.trim());
    }

    let adminKeyEnc = existing?.adminKeyEnc ?? null;
    if (typeof input.adminKey === 'string') {
      adminKeyEnc = input.adminKey.trim().length > 0 ? this.encryptSecret(input.adminKey.trim()) : null;
    }

    // Apply tier default RPM/TPM/RPD when selected and user hasn't specified explicit numbers
    const tierPreset = input.tierPreset ?? existing?.tierPreset;
    const matchedTier = preset.tierPresets?.find((t) => t.id === tierPreset);
    const normalizePositive = (v: number | null | undefined, fb: number | null): number | null => {
      if (v === null) return null;
      if (v === undefined) return fb;
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : null;
    };

    const record: StoredProviderRecord = {
      id: existing?.id ?? `prov_${randomUUID().slice(0, 8)}`,
      name: cleanName.slice(0, 64),
      kind: input.kind,
      enabled: input.enabled ?? existing?.enabled ?? true,
      baseUrl,
      authHeader,
      authPrefix,
      apiKeyEnc,
      adminKeyEnc,
      tierPreset,
      monthlyBudgetUsd: normalizePositive(input.monthlyBudgetUsd, existing?.monthlyBudgetUsd ?? null),
      rpmLimit: normalizePositive(input.rpmLimit, existing?.rpmLimit ?? matchedTier?.rpm ?? null),
      tpmLimit: normalizePositive(input.tpmLimit, existing?.tpmLimit ?? matchedTier?.tpm ?? null),
      rpdLimit: normalizePositive(input.rpdLimit, existing?.rpdLimit ?? matchedTier?.rpd ?? null),
      customBalancePath:
        input.customBalancePath !== undefined
          ? String(input.customBalancePath).trim() || undefined
          : existing?.customBalancePath,
      customBalanceJsonPath:
        input.customBalanceJsonPath !== undefined
          ? String(input.customBalanceJsonPath).trim() || undefined
          : existing?.customBalanceJsonPath,
      allowLocalhost,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      sync: existing?.sync ?? createIdleSyncState(),
    };

    if (existing) {
      this.providers = this.providers.map((p) => (p.id === existing.id ? record : p));
    } else {
      this.providers = [...this.providers, record];
    }
    this.saveProviders();
    return record;
  }

  deleteProvider(id: string): boolean {
    this.syncFromDiskIfChanged();
    const before = this.providers.length;
    this.providers = this.providers.filter((p) => p.id !== id);
    if (this.providers.length !== before) {
      this.saveProviders();
      return true;
    }
    return false;
  }

  updateSyncState(id: string, sync: ProviderSyncState): void {
    this.syncFromDiskIfChanged();
    const rec = this.getRaw(id);
    if (!rec) return;
    rec.sync = sync;
    this.saveProviders();
  }

  updateRateLimits(id: string, snapshot: RateLimitSnapshot): void {
    this.syncFromDiskIfChanged();
    const rec = this.getRaw(id);
    if (!rec) return;
    rec.sync = {
      ...rec.sync,
      rateLimits: {
        ...(rec.sync.rateLimits || {}),
        ...snapshot,
        capturedAt: snapshot.capturedAt || new Date().toISOString(),
      },
    };
    this.saveProviders();
  }

  toPublicConfigs(proxyPort: number, nowMs = Date.now()): ProviderPublicConfig[] {
    this.syncFromDiskIfChanged();
    const startOfDay = new Date(nowMs);
    startOfDay.setHours(0, 0, 0, 0);
    const dayMs = startOfDay.getTime();
    const startOfMonth = new Date(nowMs);
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const monthMs = startOfMonth.getTime();
    const oneMinAgo = nowMs - 60_000;

    return this.providers.map((rec) => {
      const apiKey = this.decryptSecret(rec.apiKeyEnc);
      const adminKey = this.decryptSecret(rec.adminKeyEnc);

      let requestsToday = 0;
      let requestsLastMin = 0;
      let tokensLastMin = 0;
      let tokensToday = 0;
      let costTodayUsd = 0;
      let costMonthUsd = 0;
      let unpricedMonth = 0;
      let lastCallAt: string | null = null;

      for (const s of this.proxySteps) {
        if (s.providerId !== rec.id) continue;
        if (s.createdAtMs >= monthMs) {
          costMonthUsd += s.costUsd ?? 0;
          if (s.costUsd === null) unpricedMonth++;
        }
        if (s.createdAtMs >= dayMs) {
          requestsToday++;
          tokensToday += s.totalTokens;
          costTodayUsd += s.costUsd ?? 0;
        }
        if (s.createdAtMs >= oneMinAgo) {
          requestsLastMin++;
          tokensLastMin += s.totalTokens;
        }
        if (!lastCallAt || s.createdAt > lastCallAt) {
          lastCallAt = s.createdAt;
        }
      }

      const suffix = rec.kind === 'gemini' ? '/v1beta' : rec.kind === 'anthropic' ? '' : '/v1';
      return {
        id: rec.id,
        name: rec.name,
        kind: rec.kind,
        enabled: rec.enabled,
        baseUrl: rec.baseUrl,
        authHeader: rec.authHeader,
        authPrefix: rec.authPrefix,
        keyMask: apiKey ? maskSecret(apiKey) : '',
        hasKey: apiKey.length > 0,
        hasAdminKey: adminKey.length > 0,
        ...(adminKey ? { adminKeyMask: maskSecret(adminKey) } : {}),
        ...(rec.tierPreset ? { tierPreset: rec.tierPreset } : {}),
        monthlyBudgetUsd: rec.monthlyBudgetUsd,
        rpmLimit: rec.rpmLimit,
        tpmLimit: rec.tpmLimit,
        rpdLimit: rec.rpdLimit,
        ...(rec.customBalancePath ? { customBalancePath: rec.customBalancePath } : {}),
        ...(rec.customBalanceJsonPath ? { customBalanceJsonPath: rec.customBalanceJsonPath } : {}),
        allowLocalhost: Boolean(rec.allowLocalhost),
        createdAt: rec.createdAt,
        sync: rec.sync,
        proxyStats: {
          requestsToday,
          requestsLastMin,
          tokensLastMin,
          tokensToday,
          costTodayUsd: +costTodayUsd.toFixed(6),
          costMonthUsd: +costMonthUsd.toFixed(6),
          unpricedMonth,
          lastCallAt,
        },
        proxyUrl: `http://127.0.0.1:${proxyPort}/p/${rec.id}${suffix}`,
      };
    });
  }
}
