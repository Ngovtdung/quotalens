import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { computeStepCostUsd, resolveModelPricing } from '../shared/pricing-catalog.js';
import type { ProxyRuntimeStatus, UsageStepRecord } from '../shared/types.js';
import { computeOutputTps, detectStepAnomalies, safeTokenCount } from './metrics.js';
import { parseRateLimitHeaders } from './provider-sync.js';
import type { ProviderVault, StoredProviderRecord } from './provider-vault.js';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'content-encoding',
  'accept-encoding',
]);

const PLACEHOLDER_KEY_RE = /^(?:Bearer\s+)?(?:quotalens|quotalens-managed|placeholder|managed)$/i;

export interface ExtractedApiUsage {
  model?: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  found: boolean;
}

/**
 * Extract numeric token usage from OpenAI, Anthropic, or Google Gemini JSON payloads.
 * Strictly ignores prompt/response text content — extracts only model & token counts.
 */
export function extractUsageFromPayload(payload: unknown): ExtractedApiUsage {
  const empty: ExtractedApiUsage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    found: false,
  };
  if (!payload || typeof payload !== 'object') return empty;
  const obj = payload as Record<string, unknown>;

  const model =
    typeof obj.model === 'string'
      ? obj.model
      : typeof obj.modelVersion === 'string'
        ? obj.modelVersion
        : typeof (obj.message as Record<string, unknown> | undefined)?.model === 'string'
          ? String((obj.message as Record<string, unknown>).model)
          : undefined;

  // 1. Google Gemini format: usageMetadata
  const gem = obj.usageMetadata as Record<string, unknown> | undefined;
  if (gem && typeof gem === 'object') {
    const promptTotal = safeTokenCount(gem.promptTokenCount);
    const cached = safeTokenCount(gem.cachedContentTokenCount);
    const candidates = safeTokenCount(gem.candidatesTokenCount);
    const thoughts = safeTokenCount(gem.thoughtsTokenCount);
    const uncached = Math.max(0, promptTotal - cached);
    const out = candidates + thoughts;
    if (promptTotal > 0 || out > 0) {
      return {
        model,
        inputTokens: uncached,
        cacheReadTokens: cached,
        outputTokens: out,
        thinkingTokens: thoughts,
        found: true,
      };
    }
  }

  // 2. OpenAI & Anthropic format: usage (top-level or nested inside message / response)
  const usage = (obj.usage ??
    (obj.message as Record<string, unknown> | undefined)?.usage ??
    (obj.response as Record<string, unknown> | undefined)?.usage) as Record<string, unknown> | undefined;
  if (usage && typeof usage === 'object') {
    // OpenAI Chat Completions: prompt_tokens / completion_tokens / prompt_tokens_details.cached_tokens
    if (usage.prompt_tokens !== undefined || usage.completion_tokens !== undefined) {
      const prompt = safeTokenCount(usage.prompt_tokens);
      const details = usage.prompt_tokens_details as Record<string, unknown> | undefined;
      const cached = safeTokenCount(details?.cached_tokens ?? usage.prompt_cache_hit_tokens);
      const out = safeTokenCount(usage.completion_tokens);
      const compDetails = usage.completion_tokens_details as Record<string, unknown> | undefined;
      const thoughts = safeTokenCount(compDetails?.reasoning_tokens);
      return {
        model,
        inputTokens: Math.max(0, prompt - cached),
        cacheReadTokens: cached,
        outputTokens: out,
        thinkingTokens: thoughts,
        found: true,
      };
    }

    // Anthropic Messages / OpenAI Responses: input_tokens / cache_read_input_tokens / output_tokens
    if (usage.input_tokens !== undefined || usage.output_tokens !== undefined) {
      const rawIn = safeTokenCount(usage.input_tokens);
      const cached = safeTokenCount(
        usage.cache_read_input_tokens ??
          (usage.input_tokens_details as Record<string, unknown> | undefined)?.cached_tokens
      );
      const out = safeTokenCount(usage.output_tokens);
      const thoughts = safeTokenCount(
        (usage.output_tokens_details as Record<string, unknown> | undefined)?.reasoning_tokens
      );
      // In Anthropic, input_tokens is already non-cached; in OpenAI Responses, input_tokens includes cached
      const isAnthropicShape = usage.cache_read_input_tokens !== undefined || usage.cache_creation_input_tokens !== undefined;
      const uncachedIn = isAnthropicShape ? rawIn : Math.max(0, rawIn - cached);
      return {
        model,
        inputTokens: uncachedIn,
        cacheReadTokens: cached,
        outputTokens: out,
        thinkingTokens: thoughts,
        found: true,
      };
    }
  }

  return model ? { ...empty, model } : empty;
}

/**
 * Parse SSE event stream lines to accumulate usage across OpenAI, Anthropic
 * (message_start + message_delta), and Gemini SSE chunks.
 */
export function extractUsageFromSseBuffer(rawSse: string): ExtractedApiUsage {
  const acc: ExtractedApiUsage = {
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    found: false,
  };
  for (const line of rawSse.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const dataStr = trimmed.slice(5).trim();
    if (!dataStr || dataStr === '[DONE]') continue;
    try {
      const parsed = JSON.parse(dataStr);
      const u = extractUsageFromPayload(parsed);
      if (u.model && !acc.model) acc.model = u.model;
      if (u.found) {
        acc.found = true;
        // Take latest cumulative values (Anthropic sends input in message_start, output in message_delta)
        if (u.inputTokens > 0) acc.inputTokens = u.inputTokens;
        if (u.cacheReadTokens > 0) acc.cacheReadTokens = u.cacheReadTokens;
        if (u.outputTokens > 0) acc.outputTokens = u.outputTokens;
        if (u.thinkingTokens > 0) acc.thinkingTokens = u.thinkingTokens;
      }
    } catch {
      // Ignore partial / non-JSON SSE comments
    }
  }
  return acc;
}

function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const clean = hostHeader.trim().toLowerCase();
  return /^127\.0\.0\.1(?::\d+)?$/.test(clean) || /^localhost(?::\d+)?$/.test(clean);
}

function readRequestBody(req: IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload exceeds 25 MiB limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function inferModelFromRequest(reqUrlPath: string, bodyBuf: Buffer): string {
  // Gemini path pattern: /v1beta/models/gemini-2.5-flash:generateContent
  const gemMatch = reqUrlPath.match(/\/models\/([^:/?]+)/i);
  if (gemMatch && gemMatch[1]) return gemMatch[1];

  if (bodyBuf.length > 0 && bodyBuf.length < 4 * 1024 * 1024) {
    try {
      const parsed = JSON.parse(bodyBuf.toString('utf8')) as { model?: unknown };
      if (typeof parsed.model === 'string' && parsed.model.trim()) {
        return parsed.model.trim();
      }
    } catch {
      // Non-JSON body
    }
  }
  return 'unknown';
}

export function joinUpstreamUrl(baseUrl: string, upstreamPath: string): string {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  let path = String(upstreamPath || '/');
  if (!path.startsWith('/')) path = `/${path}`;

  for (const prefix of ['/v1beta', '/v1']) {
    const baseRe = new RegExp(`${prefix}$`, 'i');
    if (baseRe.test(base)) {
      const lower = path.toLowerCase();
      if (lower === prefix) {
        path = '';
        break;
      }
      if (lower.startsWith(`${prefix}/`) || lower.startsWith(`${prefix}?`)) {
        path = path.slice(prefix.length);
        break;
      }
    }
  }

  return `${base}${path}`;
}

export interface ProxyHealthInfo {
  ok: boolean;
  mode?: string;
  pid?: number;
}

export async function probeQuotaLensProxyHealth(port: number): Promise<ProxyHealthInfo | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      ok?: unknown;
      service?: unknown;
      mode?: unknown;
      pid?: unknown;
    };
    if (body.ok !== true || body.service !== 'quotalens-metering-proxy') return null;
    return {
      ok: true,
      mode: typeof body.mode === 'string' ? body.mode : undefined,
      pid: typeof body.pid === 'number' && Number.isInteger(body.pid) ? body.pid : undefined,
    };
  } catch {
    return null;
  }
}

export async function ensureDetachedProxyRunning(
  scriptPath: string,
  dataDir: string,
  port: number
): Promise<void> {
  const existing = await probeQuotaLensProxyHealth(port);
  if (existing?.ok && existing.mode === 'standalone') {
    return;
  }
  const child = spawn(
    process.execPath,
    [scriptPath, '--proxy-only', '--data-dir', dataDir, '--port', String(port)],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }
  );
  child.unref();

  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
    const h = await probeQuotaLensProxyHealth(port);
    if (h?.ok) return;
  }
  throw new Error(`Không thể khởi động QuotaLens Proxy độc lập tại 127.0.0.1:${port}.`);
}

export async function stopDetachedProxyIfOwned(dataDir: string, port: number): Promise<boolean> {
  const pidFile = join(dataDir, 'proxy.pid');
  if (!existsSync(pidFile)) return false;
  let filePid = 0;
  try {
    const raw = readFileSync(pidFile, 'utf8').trim();
    const [pidStr] = raw.split(':');
    filePid = Number(pidStr);
  } catch {
    return false;
  }
  if (!Number.isInteger(filePid) || filePid <= 0) return false;

  const health = await probeQuotaLensProxyHealth(port);
  if (!health?.ok || health.mode !== 'standalone' || health.pid !== filePid) {
    return false;
  }

  try {
    process.kill(filePid, 'SIGTERM');
  } catch {
    // Already exited
  }
  try {
    unlinkSync(pidFile);
  } catch {
    // Ignore cleanup error
  }

  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    const after = await probeQuotaLensProxyHealth(port);
    if (!after) break;
  }
  return true;
}

export class MeteringProxyServer {
  private server: Server | null = null;
  private externalRunning = false;
  private readonly standalone: boolean;
  private port = 4319;
  private startedAt: string | null = null;
  private totalRequests = 0;
  private lastError: string | null = null;
  // Hub model -> provider routing cache (modelId -> { providerId, upstreamModelId })
  private hubModelMap = new Map<string, { providerId: string; upstreamModelId: string }>();
  private hubModelsCachedAt = 0;

  constructor(
    private readonly vault: ProviderVault,
    opts?: { standalone?: boolean; dataDir?: string }
  ) {
    this.standalone = Boolean(opts?.standalone);
  }

  isExternalRunning(): boolean {
    return this.externalRunning;
  }

  private async isExternalQuotaLensProxy(port: number): Promise<boolean> {
    const info = await probeQuotaLensProxyHealth(port);
    return Boolean(info?.ok);
  }

  getStatus(enabledInSettings: boolean, configuredPort: number): ProxyRuntimeStatus {
    const running = Boolean(this.server?.listening || this.externalRunning);
    return {
      enabled: enabledInSettings,
      running,
      host: '127.0.0.1',
      port: running ? this.port : configuredPort,
      startedAt: this.startedAt,
      totalRequests: this.totalRequests,
      error: this.lastError,
    };
  }

  async start(port: number): Promise<ProxyRuntimeStatus> {
    if (this.server?.listening && this.port === port) {
      return this.getStatus(true, port);
    }
    await this.stop();
    this.externalRunning = false;
    this.port = port;
    this.lastError = null;

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
          void this.isExternalQuotaLensProxy(port).then((isExternal) => {
            if (isExternal) {
              try {
                srv.close();
              } catch {
                // ignore
              }
              this.server = null;
              this.externalRunning = true;
              this.lastError = null;
              this.port = port;
              this.startedAt = this.startedAt || new Date().toISOString();
              resolve();
              return;
            }
            this.lastError = err.message;
            reject(err);
          });
          return;
        }
        this.lastError = err.message;
        reject(err);
      };
      srv.once('error', onErr);
      // Strictly bind to 127.0.0.1 loopback ONLY — never expose on LAN/0.0.0.0
      srv.listen(port, '127.0.0.1', () => {
        srv.off('error', onErr);
        const addr = srv.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        this.server = srv;
        this.startedAt = new Date().toISOString();
        resolve();
      });
    });

    return this.getStatus(true, this.port);
  }

  async stop(): Promise<void> {
    this.externalRunning = false;
    if (!this.server) {
      this.startedAt = null;
      return;
    }
    const srv = this.server;
    this.server = null;
    this.startedAt = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: loopback host header required' }));
      return;
    }

    const rawUrl = req.url || '/';
    if (rawUrl === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'quotalens-metering-proxy',
          mode: this.standalone ? 'standalone' : 'embedded',
          pid: process.pid,
          providers: this.vault.listRaw().filter((p) => p.enabled).length,
        })
      );
      return;
    }

    const hubMatch = rawUrl.match(/^\/hub(\/.*)?$/);
    if (hubMatch) {
      await this.handleHubRequest(req, res, hubMatch[1] || '/');
      return;
    }

    const match = rawUrl.match(/^\/p\/([a-zA-Z0-9_-]+)(\/.*)?$/);
    if (!match) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'Route not found. Use /hub/... or /p/<providerId>/... as your SDK base URL.',
        })
      );
      return;
    }

    const providerId = match[1];
    const upstreamPath = match[2] || '/';
    const provider = this.vault.getRaw(providerId);
    if (!provider || !provider.enabled) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Provider "${providerId}" not found or disabled.` }));
      return;
    }

    const method = (req.method || 'POST').toUpperCase();
    let reqBody: Buffer = Buffer.alloc(0);

    try {
      if (method !== 'GET' && method !== 'HEAD') {
        reqBody = await readRequestBody(req);
      }
    } catch (err) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Payload too large' }));
      return;
    }

    await this.forwardToProvider(req, res, provider, upstreamPath, method, reqBody);
  }

  private getHubEligibleProviders(): StoredProviderRecord[] {
    return this.vault
      .listRaw()
      .filter((p) => p.enabled && p.kind !== 'anthropic');
  }

  private getOpenAiCompatibleBaseUrl(provider: StoredProviderRecord): string {
    if (provider.kind === 'gemini') {
      return joinUpstreamUrl(provider.baseUrl, '/v1beta/openai');
    }
    return provider.baseUrl;
  }

  private async fetchHubModels(): Promise<Array<{ id: string; object: 'model'; created: number; owned_by: string }>> {
    const eligible = this.getHubEligibleProviders();
    const seen = new Set<string>();
    const combined: Array<{ id: string; object: 'model'; created: number; owned_by: string }> = [];
    const nextMap = new Map<string, { providerId: string; upstreamModelId: string }>();

    await Promise.all(
      eligible.map(async (prov) => {
        const { apiKey } = this.vault.getDecryptedCredentials(prov.id);
        const headers: Record<string, string> = {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
        };
        if (apiKey) {
          if (prov.kind === 'gemini') {
            headers['Authorization'] = `Bearer ${apiKey}`;
          } else {
            headers[prov.authHeader] = `${prov.authPrefix}${apiKey}`;
          }
        }
        const url = joinUpstreamUrl(this.getOpenAiCompatibleBaseUrl(prov), '/v1/models');
        try {
          const r = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
          if (!r.ok) return;
          const json = (await r.json()) as { data?: Array<{ id?: string; created?: number; owned_by?: string }> };
          const list = Array.isArray(json?.data) ? json.data : [];
          for (const item of list) {
            const rawId = typeof item?.id === 'string' ? item.id.trim() : '';
            if (!rawId) continue;
            // Strip leading "models/" returned by Gemini OpenAI-compat endpoint if present
            const cleanId = prov.kind === 'gemini' ? rawId.replace(/^models\//i, '') : rawId;
            let exposedId = cleanId;
            if (seen.has(exposedId)) {
              exposedId = `${prov.id}/${cleanId}`;
            }
            if (seen.has(exposedId)) continue;
            seen.add(exposedId);
            nextMap.set(exposedId, { providerId: prov.id, upstreamModelId: cleanId });
            combined.push({
              id: exposedId,
              object: 'model',
              created: typeof item.created === 'number' ? item.created : Math.floor(Date.now() / 1000),
              owned_by: item.owned_by || prov.name,
            });
          }
        } catch {
          // Skip unreachable provider without failing the rest of the hub
        }
      })
    );

    this.hubModelMap = nextMap;
    this.hubModelsCachedAt = Date.now();
    return combined;
  }

  private async handleHubRequest(
    req: IncomingMessage,
    res: ServerResponse,
    upstreamPath: string
  ): Promise<void> {
    const method = (req.method || 'POST').toUpperCase();
    const pathNoQuery = upstreamPath.split('?')[0].replace(/\/+$/, '') || '/';

    // 1. Model discovery: GET /hub/v1/models or GET /hub/models
    if (method === 'GET' && (pathNoQuery === '/v1/models' || pathNoQuery === '/models')) {
      const data = await this.fetchHubModels();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data }));
      return;
    }

    let reqBody: Buffer = Buffer.alloc(0);
    try {
      if (method !== 'GET' && method !== 'HEAD') {
        reqBody = await readRequestBody(req);
      }
    } catch (err) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Payload too large' }));
      return;
    }

    const eligible = this.getHubEligibleProviders();
    if (eligible.length === 0) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No enabled OpenAI-compatible or Gemini providers in QuotaLens Hub.' }));
      return;
    }

    const reqModel = inferModelFromRequest(upstreamPath, reqBody);
    let targetProv: StoredProviderRecord | null = null;
    let rewrittenModel: string | null = null;

    // Explicit provider prefix: "<providerId>/<modelId>"
    const slashIdx = reqModel.indexOf('/');
    if (slashIdx > 0) {
      const maybeId = reqModel.slice(0, slashIdx);
      const found = eligible.find((p) => p.id === maybeId);
      if (found) {
        targetProv = found;
        rewrittenModel = reqModel.slice(slashIdx + 1);
      }
    }

    // Cached hub model table lookup (refresh once if empty or stale > 5m)
    if (!targetProv && reqModel && reqModel !== 'unknown') {
      if (this.hubModelMap.size === 0 || Date.now() - this.hubModelsCachedAt > 300_000) {
        await this.fetchHubModels();
      }
      const mapped = this.hubModelMap.get(reqModel);
      if (mapped) {
        targetProv = eligible.find((p) => p.id === mapped.providerId) ?? null;
        if (mapped.upstreamModelId !== reqModel) {
          rewrittenModel = mapped.upstreamModelId;
        }
      }
    }

    // Heuristic fallback: route gemini-* models to Gemini provider if present, else first eligible
    if (!targetProv) {
      if (/^gemini-/i.test(reqModel)) {
        targetProv = eligible.find((p) => p.kind === 'gemini') ?? eligible[0];
      } else {
        targetProv = eligible.find((p) => p.kind !== 'gemini') ?? eligible[0];
      }
    }

    // Rewrite model field in JSON body if prefix was stripped
    let finalBody = reqBody;
    if (rewrittenModel && reqBody.length > 0) {
      try {
        const parsed = JSON.parse(reqBody.toString('utf8')) as Record<string, unknown>;
        parsed.model = rewrittenModel;
        finalBody = Buffer.from(JSON.stringify(parsed), 'utf8');
      } catch {
        // Keep original body if non-JSON
      }
    }

    await this.forwardToProvider(req, res, targetProv, upstreamPath, method, finalBody, {
      useOpenAiCompatForGemini: true,
    });
  }

  private async forwardToProvider(
    req: IncomingMessage,
    res: ServerResponse,
    provider: StoredProviderRecord,
    upstreamPath: string,
    method: string,
    reqBody: Buffer,
    opts?: { useOpenAiCompatForGemini?: boolean }
  ): Promise<void> {
    const providerId = provider.id;
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();

    const reqModel = inferModelFromRequest(upstreamPath, reqBody);
    const { apiKey } = this.vault.getDecryptedCredentials(providerId);

    const outHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || v === undefined) continue;
      outHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }
    outHeaders['accept-encoding'] = 'identity';

    const useGeminiOpenAi = Boolean(opts?.useOpenAiCompatForGemini && provider.kind === 'gemini');
    const effAuthHeader = useGeminiOpenAi ? 'Authorization' : provider.authHeader;
    const effAuthPrefix = useGeminiOpenAi ? 'Bearer ' : provider.authPrefix;

    // Inject stored key only if client omitted auth or passed a managed placeholder
    const authHeaderLower = effAuthHeader.toLowerCase();
    const existingAuthKey = Object.keys(outHeaders).find((k) => k.toLowerCase() === authHeaderLower);
    const existingVal = existingAuthKey ? outHeaders[existingAuthKey] : '';
    if (apiKey && (!existingVal || PLACEHOLDER_KEY_RE.test(existingVal.trim()))) {
      if (existingAuthKey) delete outHeaders[existingAuthKey];
      outHeaders[effAuthHeader] = `${effAuthPrefix}${apiKey}`;
    }

    // Ensure Anthropic version header is present if omitted
    if (
      provider.kind === 'anthropic' &&
      !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'anthropic-version')
    ) {
      outHeaders['anthropic-version'] = '2023-06-01';
    }

    const effectiveBase = useGeminiOpenAi
      ? this.getOpenAiCompatibleBaseUrl(provider)
      : provider.baseUrl;
    const targetUrl = joinUpstreamUrl(effectiveBase, upstreamPath);

    try {
      const upstreamRes = await fetch(targetUrl, {
        method,
        headers: outHeaders,
        body: method !== 'GET' && method !== 'HEAD' && reqBody.length > 0 ? new Uint8Array(reqBody) : undefined,
      });

      const firstByteMs = Date.now();
      const ttftMs = firstByteMs - startedMs;

      // Capture rate-limit headers immediately!
      const rl = parseRateLimitHeaders(upstreamRes.headers);
      if (rl) {
        this.vault.updateRateLimits(providerId, rl);
      }

      const respHeaders: Record<string, string> = {};
      upstreamRes.headers.forEach((value, key) => {
        if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
          respHeaders[key] = value;
        }
      });
      res.writeHead(upstreamRes.status, respHeaders);

      const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
      const isSse = contentType.includes('text/event-stream');
      const inspectChunks: Buffer[] = [];
      let inspectBytes = 0;
      const MAX_INSPECT_BYTES = 4 * 1024 * 1024;

      if (upstreamRes.body) {
        const reader = upstreamRes.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          res.write(buf);
          if (inspectBytes + buf.length <= MAX_INSPECT_BYTES) {
            inspectChunks.push(buf);
            inspectBytes += buf.length;
          } else if (isSse && buf.length < 256 * 1024) {
            // For very long SSE streams, keep the tail where usage summaries arrive
            inspectChunks.push(buf);
            while (inspectChunks.length > 16) inspectChunks.shift();
          }
        }
      }
      res.end();

      const finishedMs = Date.now();
      const durationSec = +((finishedMs - startedMs) / 1000).toFixed(3);
      this.totalRequests++;

      // Extract purely numeric usage telemetry (never store text content!)
      const rawTail = Buffer.concat(inspectChunks).toString('utf8');
      let extracted: ExtractedApiUsage = {
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        found: false,
      };
      if (isSse) {
        extracted = extractUsageFromSseBuffer(rawTail);
      } else if (contentType.includes('application/json') && rawTail.trim()) {
        try {
          extracted = extractUsageFromPayload(JSON.parse(rawTail));
        } catch {
          // Ignore non-JSON body
        }
      }

      const finalModel = extracted.model || reqModel;
      const shouldRecord = extracted.found || !upstreamRes.ok;
      if (shouldRecord) {
        const resolved = resolveModelPricing(finalModel, startedMs);
        const { costUsd, cacheSavingsUsd } = computeStepCostUsd(
          extracted.inputTokens,
          extracted.cacheReadTokens,
          extracted.outputTokens,
          resolved.pricing
        );
        const contextTokens = extracted.inputTokens + extracted.cacheReadTokens;
        const cacheHitRate =
          contextTokens > 0 ? +(extracted.cacheReadTokens / contextTokens).toFixed(4) : null;
        const contextLimit = resolved.pricing?.contextLimit ?? null;
        const contextPct =
          contextLimit && contextLimit > 0 ? +((contextTokens / contextLimit) * 100).toFixed(1) : null;
        const status: UsageStepRecord['status'] = upstreamRes.ok ? 'DONE' : 'ERROR';
        const step: UsageStepRecord = {
          id: `proxy:${providerId}:${randomUUID().slice(0, 8)}`,
          source: 'proxy',
          client: provider.name,
          sessionId: `api:${providerId}`,
          sessionTitle: `API Proxy · ${provider.name}`,
          providerId,
          stepIndex: this.totalRequests,
          type: 'API_PROXY_CALL',
          status,
          createdAt: startedIso,
          createdAtMs: startedMs,
          durationSec,
          durationEstimated: false,
          ttftMs,
          tps: computeOutputTps(extracted.outputTokens, durationSec),
          modelId: resolved.modelId,
          modelShort: resolved.short,
          family: resolved.family,
          inputTokens: extracted.inputTokens,
          cacheReadTokens: extracted.cacheReadTokens,
          contextTokens,
          outputTokens: extracted.outputTokens,
          thinkingEstTokens: extracted.thinkingTokens,
          totalTokens: contextTokens + extracted.outputTokens,
          cacheHitRate,
          costUsd,
          cacheSavingsUsd,
          contextLimit,
          contextPct,
          isCompaction: false,
          anomalies: detectStepAnomalies({
            status,
            isCompaction: false,
            contextTokens,
            cacheHitRate,
            contextPct,
            costUsd,
          }),
          ...(!upstreamRes.ok ? { errorMessage: `HTTP ${upstreamRes.status}` } : {}),
        };
        this.vault.appendProxyStep(step);
      }
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: `Upstream request failed: ${err instanceof Error ? err.message : String(err)}`,
          })
        );
      } else {
        res.end();
      }
    }
  }
}
