import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AntigravityGatewayStatus, ProviderKind } from '../shared/types.js';
import type { StoredProviderRecord } from './provider-vault.js';
import { writeJsonAtomic } from './settings-store.js';

const QUOTALENS_GATEWAY_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/p\/([a-zA-Z0-9_-]+)\/?$/i;
const QUOTALENS_HUB_URL_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+\/hub\/?$/i;

export function resolveAntigravityConfigPath(geminiDirOverride?: string): string {
  const geminiRoot = geminiDirOverride || process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  return join(geminiRoot, 'config', 'config.json');
}

function readConfigObject(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

export function readAntigravityGatewayState(geminiDirOverride?: string): AntigravityGatewayStatus {
  const configPath = resolveAntigravityConfigPath(geminiDirOverride);
  const obj = readConfigObject(configPath);
  const gw =
    obj.gateway && typeof obj.gateway === 'object' && !Array.isArray(obj.gateway)
      ? (obj.gateway as Record<string, unknown>)
      : null;
  const models =
    obj.models && typeof obj.models === 'object' && !Array.isArray(obj.models)
      ? (obj.models as Record<string, unknown>)
      : null;

  const url = typeof gw?.url === 'string' && gw.url.trim() ? gw.url.trim() : null;
  const wireProtocol =
    gw?.wireProtocol === 'openai' || gw?.wireProtocol === 'genai' ? gw.wireProtocol : null;
  const match = url ? url.match(QUOTALENS_GATEWAY_URL_RE) : null;
  const isHubMode = Boolean(url && QUOTALENS_HUB_URL_RE.test(url));
  const activeProviderId = match?.[1] ?? null;
  const list = Array.isArray(models?.list) ? models.list : [];

  return {
    configPath,
    enabled: Boolean(gw?.enabled === true),
    url,
    wireProtocol,
    activeProviderId,
    isHubMode,
    managedByQuotaLens: Boolean(activeProviderId || isHubMode),
    defaultModelId:
      typeof models?.defaultModelId === 'string' && models.defaultModelId.trim()
        ? models.defaultModelId.trim()
        : null,
    customModelsCount: list.length,
  };
}

export function applyAntigravityGatewayHub(
  proxyPort: number,
  opts?: { defaultModelId?: string; geminiDir?: string }
): AntigravityGatewayStatus {
  const configPath = resolveAntigravityConfigPath(opts?.geminiDir);
  const obj = readConfigObject(configPath);

  obj.gateway = {
    enabled: true,
    url: `http://127.0.0.1:${proxyPort}/hub`,
    apiKey: 'quotalens',
    wireProtocol: 'openai',
  };

  const trimmedModel = opts?.defaultModelId?.trim();
  if (trimmedModel) {
    const existingModels =
      obj.models && typeof obj.models === 'object' && !Array.isArray(obj.models)
        ? { ...(obj.models as Record<string, unknown>) }
        : {};
    const existingList = Array.isArray(existingModels.list)
      ? [...(existingModels.list as Array<Record<string, unknown>>)]
      : [];
    const alreadyExists = existingList.some(
      (entry) => entry && typeof entry === 'object' && entry.modelId === trimmedModel
    );
    if (!alreadyExists) {
      existingList.push({
        modelId: trimmedModel,
        displayName: trimmedModel,
        provider: /^gemini-/i.test(trimmedModel) ? 'google' : 'openai',
      });
    }
    existingModels.defaultModelId = trimmedModel;
    existingModels.list = existingList;
    obj.models = existingModels;
  }

  writeJsonAtomic(configPath, obj);
  return readAntigravityGatewayState(opts?.geminiDir);
}

export function resolveWireProtocolForKind(kind: ProviderKind): 'openai' | 'genai' {
  if (kind === 'gemini') return 'genai';
  if (kind === 'anthropic') {
    throw new Error(
      'Anthropic API gốc dùng /v1/messages (chưa tương thích trực tiếp wireProtocol openai). Hãy nối qua OpenRouter hoặc LiteLLM.'
    );
  }
  return 'openai';
}

export function applyAntigravityGatewayForProvider(
  provider: Pick<StoredProviderRecord, 'id' | 'kind' | 'name'>,
  proxyPort: number,
  opts?: { defaultModelId?: string; geminiDir?: string }
): AntigravityGatewayStatus {
  const wireProtocol = resolveWireProtocolForKind(provider.kind);
  const configPath = resolveAntigravityConfigPath(opts?.geminiDir);
  const obj = readConfigObject(configPath);

  obj.gateway = {
    enabled: true,
    url: `http://127.0.0.1:${proxyPort}/p/${provider.id}`,
    apiKey: 'quotalens',
    wireProtocol,
  };

  const trimmedModel = opts?.defaultModelId?.trim();
  if (trimmedModel) {
    const existingModels =
      obj.models && typeof obj.models === 'object' && !Array.isArray(obj.models)
        ? { ...(obj.models as Record<string, unknown>) }
        : {};
    const existingList = Array.isArray(existingModels.list)
      ? [...(existingModels.list as Array<Record<string, unknown>>)]
      : [];
    const alreadyExists = existingList.some(
      (entry) => entry && typeof entry === 'object' && entry.modelId === trimmedModel
    );
    if (!alreadyExists) {
      existingList.push({
        modelId: trimmedModel,
        displayName: trimmedModel,
        provider: provider.kind === 'gemini' ? 'google' : 'openai',
      });
    }
    existingModels.defaultModelId = trimmedModel;
    existingModels.list = existingList;
    obj.models = existingModels;
  }

  writeJsonAtomic(configPath, obj);
  return readAntigravityGatewayState(opts?.geminiDir);
}

export function disableAntigravityGateway(geminiDirOverride?: string): AntigravityGatewayStatus {
  const configPath = resolveAntigravityConfigPath(geminiDirOverride);
  const obj = readConfigObject(configPath);
  if (obj.gateway && typeof obj.gateway === 'object' && !Array.isArray(obj.gateway)) {
    obj.gateway = {
      ...(obj.gateway as Record<string, unknown>),
      enabled: false,
    };
    writeJsonAtomic(configPath, obj);
  }
  return readAntigravityGatewayState(geminiDirOverride);
}
