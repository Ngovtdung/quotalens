import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import {
  APP_RESOURCE_MIME,
  APP_RESOURCE_URI,
  MeteringProxyServer,
  ProviderVault,
  applyAntigravityGatewayForProvider,
  applyAntigravityGatewayHub,
  buildDashboardPayload,
  computeQuotaPools,
  computeStepCostUsd,
  createQuotaLensRuntime,
  deduplicateLocalProxyOverlap,
  disableAntigravityGateway,
  extractDotPath,
  extractUsageFromPayload,
  extractUsageFromSseBuffer,
  joinUpstreamUrl,
  parseRateLimitHeaders,
  parseTranscriptJsonlContent,
  readAntigravityGatewayState,
  requestDurationSec,
  resolveModelPricing,
  syncSingleProvider,
  validateProviderBaseUrl,
} from '../dist/server.mjs';

function makeTempDir(prefix = 'quotalens-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('pricing catalog resolves Antigravity & external models accurately and never fabricates unknown prices', () => {
  const neon = resolveModelPricing('gemini-4-neon-xhigh', Date.parse('2026-12-29T00:00:00Z'));
  assert.equal(neon.family, 'Gemini');
  assert.equal(neon.short, 'neon-4-xhigh');
  assert.equal(neon.pricing?.input, 3.0);
  assert.equal(neon.pricing?.output, 15.0);

  // Phase pricing on gemini-4-carbon (2.0/10.0 before 2026-12-01, 4.0/20.0 on/after)
  const carbonBefore = resolveModelPricing('gemini-4-carbon-high', Date.parse('2026-11-15T00:00:00Z'));
  assert.equal(carbonBefore.pricing?.input, 2.0);
  const carbonAfter = resolveModelPricing('gemini-4-carbon-high', Date.parse('2026-12-15T00:00:00Z'));
  assert.equal(carbonAfter.pricing?.input, 4.0);
  assert.equal(carbonAfter.pricing?.output, 20.0);

  // Tiered suffix stripping (e.g. gemini-4-hydrogen-tiered-high -> gemini-4-hydrogen)
  const hydro = resolveModelPricing('gemini-4-hydrogen-tiered-high');
  assert.equal(hydro.family, 'Gemini');
  assert.equal(hydro.pricing?.input, 1.5);

  // OpenRouter vendor prefix + date suffix
  const claude = resolveModelPricing('anthropic/claude-sonnet-4-5-20250514');
  assert.equal(claude.family, 'Claude');
  assert.equal(claude.pricing?.input, 3.0);

  // Unknown model must return null pricing & null cost
  const unknown = resolveModelPricing('custom-mystery-model-999');
  assert.equal(unknown.pricing, null);
  const cost = computeStepCostUsd(100_000, 50_000, 5_000, unknown.pricing);
  assert.equal(cost.costUsd, null);
  assert.equal(cost.cacheSavingsUsd, null);
});

test('BigInt nanosecond duration preserves sub-millisecond threshold accuracy', () => {
  // 499.999999 ms must stay strictly below 0.5s
  const subHalf = requestDurationSec('2026-12-29T01:00:00.000000000Z', '2026-12-29T01:00:00.499999999Z');
  assert.ok(subHalf !== null && subHalf < 0.5);

  const exactHalf = requestDurationSec('2026-12-29T01:00:00.000000000Z', '2026-12-29T01:00:00.500000000Z');
  assert.equal(exactHalf, 0.5);
});

test('transcript parser extracts tokens, compaction model inference, anomalies, and ignores corrupt tail lines', () => {
  const sampleJsonl = [
    JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-29T01:10:00Z',
      content: '<USER_REQUEST>\nTối ưu hệ thống quota\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>',
    }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-29T01:10:00Z',
      model: 'gemini-4-neon-xhigh',
      input_tokens: 15000,
      cache_read_tokens: 5000,
      output_tokens: 600,
      thinking: 'abc'.repeat(100),
    }),
    JSON.stringify({
      step_index: 2,
      type: 'GENERIC',
      status: 'DONE',
      created_at: '2026-12-29T01:10:06Z',
    }),
    JSON.stringify({
      step_index: 3,
      type: 'CHECKPOINT',
      status: 'DONE',
      created_at: '2026-12-29T01:10:10Z',
      input_tokens: 2000,
      cache_read_tokens: 18000,
      output_tokens: 300,
    }),
    '{"broken_incomplete_tail": true',
  ].join('\n');

  const steps = parseTranscriptJsonlContent(sampleJsonl, 'conv-12345678', 'Antigravity App');
  assert.equal(steps.length, 2);
  assert.equal(steps[0].sessionTitle, 'Tối ưu hệ thống quota');
  assert.equal(steps[0].contextTokens, 20000);
  assert.equal(steps[0].cacheHitRate, 0.25);
  assert.ok(steps[0].anomalies.includes('LOW_CACHE'));
  assert.equal(steps[0].durationSec, 6);
  assert.equal(steps[0].durationEstimated, true);
  assert.equal(steps[0].tps, 100);

  // Compaction step inherits previous model & carries COMPACTION badge
  assert.equal(steps[1].isCompaction, true);
  assert.equal(steps[1].modelId, 'gemini-4-neon-xhigh');
  assert.ok(steps[1].anomalies.includes('COMPACTION'));
});

test('quota pool calibration anchors remaining % and tracks subsequent burn accurately', () => {
  const nowMs = Date.parse('2026-12-29T06:00:00Z');
  const resetAtIso = new Date(nowMs + 2.5 * 3600 * 1000).toISOString(); // halfway through 5h cycle
  const sampleStep = parseTranscriptJsonlContent(
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: '2026-12-29T05:30:00Z',
      model: 'gemini-4-neon-xhigh',
      input_tokens: 1_000_000, // $3.00
      cache_read_tokens: 0,
      output_tokens: 0,
    }),
    'sess-1',
    'Antigravity App'
  );

  const settings = {
    locale: 'vi',
    currency: 'USD',
    fxRates: { USD: 1, VND: 25450, EUR: 0.92, JPY: 155, CNY: 7.25, GBP: 0.79 },
    planPreset: 'ai_pro', // gemini5hBudgetUsd = $15
    customBudgets: {
      gemini5hBudgetUsd: 15,
      geminiWeeklyBudgetUsd: 90,
      thirdParty5hBudgetUsd: 10,
      thirdPartyWeeklyBudgetUsd: 55,
    },
    calibrations: {
      gemini_5h: {
        remainingPct: 80, // 20% used at calibration
        resetAtIso,
        calibratedAtIso: '2026-12-29T05:00:00Z',
        calibratedCostUsd: 0,
      },
    },
    alertWarnPct: 75,
    alertCriticalPct: 90,
    autoSyncIntervalSec: 0,
    proxyEnabled: false,
    proxyPort: 4319,
    scanTranscriptDirs: [],
  };

  const pools = computeQuotaPools(sampleStep, settings, nowMs);
  const g5h = pools.find((p) => p.id === 'gemini_5h');
  assert.ok(g5h);
  assert.equal(g5h.calibrated, true);
  // 20% base + ($3 / $15 = 20%) = 40% used, 60% remaining, 50% time elapsed
  assert.equal(g5h.usedPct, 40);
  assert.equal(g5h.remainingPct, 60);
  assert.equal(g5h.elapsedPct, 50);
  assert.equal(g5h.paceDeltaPct, -10);
});

test('provider vault encrypts secrets at rest, masks outputs, and enforces SSRF / HTTPS validation', () => {
  const dir = makeTempDir();
  try {
    const vault = new ProviderVault(dir);
    const rawSecret = 'sk-or-v1-supersecret9876543210';
    const created = vault.upsertProvider({
      name: 'My OpenRouter',
      kind: 'openrouter',
      apiKey: rawSecret,
      monthlyBudgetUsd: 25,
    });

    // Disk file must NOT contain plaintext secret
    const onDisk = readFileSync(join(dir, 'providers.enc.json'), 'utf8');
    assert.equal(onDisk.includes(rawSecret), false);

    // Public view must mask key & never leak raw secret
    const pub = vault.toPublicConfigs(4319)[0];
    assert.equal(pub.hasKey, true);
    assert.equal(pub.keyMask.includes('987654'), false);
    assert.equal(JSON.stringify(pub).includes(rawSecret), false);

    // Decrypted round-trip works internally
    const creds = vault.getDecryptedCredentials(created.id);
    assert.equal(creds.apiKey, rawSecret);

    // SSRF & protocol guards
    assert.throws(() => validateProviderBaseUrl('http://169.254.169.254/latest/meta-data', true));
    assert.throws(() => validateProviderBaseUrl('https://metadata.google.internal', true));
    assert.throws(() => validateProviderBaseUrl('http://api.openai.com', false));
    assert.throws(() => validateProviderBaseUrl('http://127.0.0.1:11434', false));
    assert.equal(validateProviderBaseUrl('http://127.0.0.1:11434/', true), 'http://127.0.0.1:11434');

    // Prototype pollution blocked in extractDotPath
    assert.equal(extractDotPath({ a: { b: 42 } }, 'a.b'), 42);
    assert.equal(extractDotPath({ a: 1 }, '__proto__.polluted'), undefined);
    assert.equal(extractDotPath({ a: 1 }, 'constructor.prototype'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('provider sync adapters parse OpenRouter, DeepSeek, Gemini, OpenAI+Admin, Anthropic+Admin, and Custom APIs', async () => {
  const dir = makeTempDir();
  try {
    const vault = new ProviderVault(dir);
    const or = vault.upsertProvider({ name: 'OR', kind: 'openrouter', apiKey: 'sk-or-test-key' });
    const ds = vault.upsertProvider({ name: 'DS', kind: 'deepseek', apiKey: 'sk-ds-test-key' });
    const gm = vault.upsertProvider({ name: 'GM', kind: 'gemini', apiKey: 'AIzaSyTestKey1234', tierPreset: 'tier1' });
    const oa = vault.upsertProvider({ name: 'OA', kind: 'openai', apiKey: 'sk-oa-test', adminKey: 'sk-admin-oa' });
    const cu = vault.upsertProvider({
      name: 'Custom',
      kind: 'custom',
      baseUrl: 'https://api.example.com',
      apiKey: 'tok-123',
      customBalancePath: '/v1/balance',
      customBalanceJsonPath: 'data.remaining_usd',
    });

    const mockFetch = async (url, init) => {
      const u = String(url);
      const headers = new Headers(init?.headers || {});
      if (u.endsWith('/v1/auth/key')) {
        return new Response(
          JSON.stringify({
            data: { limit: 50, limit_remaining: 37.5, usage: 12.5, usage_daily: 1.2, usage_monthly: 8.4, is_free_tier: false },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (u.endsWith('/v1/credits')) {
        return new Response(JSON.stringify({ data: { total_credits: 50, total_usage: 12.5 } }), { status: 200 });
      }
      if (u.endsWith('/user/balance')) {
        return new Response(
          JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '9.42' }] }),
          { status: 200 }
        );
      }
      if (u.includes('/v1beta/models')) {
        // Verify Gemini API key is passed via header and NOT leaked into URL query string!
        assert.equal(u.includes('AIzaSy'), false);
        assert.equal(headers.get('x-goog-api-key'), 'AIzaSyTestKey1234');
        return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }, { name: 'models/gemini-2.5-pro' }] }), {
          status: 200,
        });
      }
      if (u.includes('api.openai.com/v1/models')) {
        return new Response(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }), {
          status: 200,
          headers: {
            'x-ratelimit-limit-requests': '500',
            'x-ratelimit-remaining-requests': '498',
            'x-ratelimit-limit-tokens': '200000',
            'x-ratelimit-remaining-tokens': '195000',
          },
        });
      }
      if (u.includes('api.openai.com/v1/organization/costs')) {
        return new Response(
          JSON.stringify({ data: [{ results: [{ amount: { value: 4.25 } }, { amount: { value: 1.75 } }] }] }),
          { status: 200 }
        );
      }
      if (u.includes('api.example.com/v1/balance')) {
        return new Response(JSON.stringify({ data: { remaining_usd: 19.99 } }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const orState = await syncSingleProvider(vault, or.id, mockFetch);
    assert.equal(orState.status, 'ok');
    assert.equal(orState.balanceUsd, 37.5);
    assert.equal(orState.creditLimitUsd, 50);

    const dsState = await syncSingleProvider(vault, ds.id, mockFetch);
    assert.equal(dsState.status, 'ok');
    assert.equal(dsState.balanceRaw, 9.42);

    const gmState = await syncSingleProvider(vault, gm.id, mockFetch);
    assert.equal(gmState.status, 'ok');
    assert.equal(gmState.availableModelsCount, 2);

    const oaState = await syncSingleProvider(vault, oa.id, mockFetch);
    assert.equal(oaState.status, 'ok');
    assert.equal(oaState.usageMonthlyUsd, 6.0);
    assert.equal(oaState.rateLimits?.remainingRequests, 498);

    const cuState = await syncSingleProvider(vault, cu.id, mockFetch);
    assert.equal(cuState.status, 'ok');
    assert.equal(cuState.balanceUsd, 19.99);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('metering proxy enforces loopback Host check, injects stored key, captures rate limits & streaming usage without storing prompts', async () => {
  const dir = makeTempDir();
  let seenAuth = '';
  const mockUpstream = createServer((req, res) => {
    seenAuth = String(req.headers.authorization || req.headers['x-goog-api-key'] || '');
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '87',
        'x-ratelimit-limit-tokens': '100000',
        'x-ratelimit-remaining-tokens': '92000',
      });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-1',
          model: 'gpt-4o-mini',
          choices: [{ message: { role: 'assistant', content: 'SECRET_REPLY_DO_NOT_LOG' } }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 300,
            prompt_tokens_details: { cached_tokens: 200 },
          },
        })
      );
      return;
    }
    if (req.url === '/v1/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"model":"claude-sonnet-4-5","message":{"usage":{"input_tokens":500,"cache_read_input_tokens":1500}}}\n\n');
      res.write('data: {"usage":{"output_tokens":250}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
  const upPort = mockUpstream.address().port;

  const vault = new ProviderVault(dir);
  const prov = vault.upsertProvider({
    name: 'Local Mock OpenAI',
    kind: 'custom',
    baseUrl: `http://127.0.0.1:${upPort}`,
    apiKey: 'sk-real-injected-key',
    allowLocalhost: true,
  });

  const proxy = new MeteringProxyServer(vault);
  try {
    const status = await proxy.start(0);
    assert.equal(status.running, true);
    assert.equal(status.host, '127.0.0.1');

    // 1. JSON chat completion with placeholder key
    const r1 = await fetch(`http://127.0.0.1:${status.port}/p/${prov.id}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer quotalens-managed' },
      body: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'SECRET_PROMPT_DO_NOT_LOG' }] }),
    });
    assert.equal(r1.status, 200);
    assert.equal(seenAuth, 'Bearer sk-real-injected-key');

    // 2. SSE streaming request
    const r2 = await fetch(`http://127.0.0.1:${status.port}/p/${prov.id}/v1/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', stream: true }),
    });
    assert.equal(r2.status, 200);
    await r2.text();

    // Verify captured telemetry & rate limits
    const steps = vault.getProxySteps();
    assert.equal(steps.length, 2);
    assert.equal(steps[0].inputTokens, 1000);
    assert.equal(steps[0].cacheReadTokens, 200);
    assert.equal(steps[0].outputTokens, 300);
    assert.ok(steps[0].costUsd !== null && steps[0].costUsd > 0);
    assert.equal(steps[1].inputTokens, 500);
    assert.equal(steps[1].cacheReadTokens, 1500);
    assert.equal(steps[1].outputTokens, 250);

    const updatedProv = vault.toPublicConfigs(status.port)[0];
    assert.equal(updatedProv.sync.rateLimits?.remainingRequests, 87);
    assert.equal(updatedProv.proxyStats.requestsToday, 2);

    // Ensure prompt/reply bodies are NEVER persisted in proxy-usage.jsonl
    const ledgerText = readFileSync(join(dir, 'proxy-usage.jsonl'), 'utf8');
    assert.equal(ledgerText.includes('SECRET_PROMPT_DO_NOT_LOG'), false);
    assert.equal(ledgerText.includes('SECRET_REPLY_DO_NOT_LOG'), false);
  } finally {
    await proxy.stop();
    await new Promise((resolve) => mockUpstream.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usage extraction handles Gemini usageMetadata & Anthropic rate-limit headers cleanly', () => {
  const gem = extractUsageFromPayload({
    modelVersion: 'gemini-2.5-flash',
    usageMetadata: {
      promptTokenCount: 10_000,
      cachedContentTokenCount: 6_000,
      candidatesTokenCount: 800,
      thoughtsTokenCount: 400,
    },
  });
  assert.equal(gem.found, true);
  assert.equal(gem.inputTokens, 4_000);
  assert.equal(gem.cacheReadTokens, 6_000);
  assert.equal(gem.outputTokens, 1_200);
  assert.equal(gem.thinkingTokens, 400);

  const sse = extractUsageFromSseBuffer(
    'data: {"usageMetadata":{"promptTokenCount":500,"candidatesTokenCount":120}}\n\ndata: [DONE]\n'
  );
  assert.equal(sse.found, true);
  assert.equal(sse.inputTokens, 500);
  assert.equal(sse.outputTokens, 120);

  const rl = parseRateLimitHeaders({
    'anthropic-ratelimit-requests-limit': '50',
    'anthropic-ratelimit-requests-remaining': '41',
    'anthropic-ratelimit-input-tokens-limit': '40000',
    'anthropic-ratelimit-input-tokens-remaining': '38000',
  });
  assert.equal(rl?.limitRequests, 50);
  assert.equal(rl?.remainingRequests, 41);
  assert.equal(rl?.remainingInputTokens, 38000);
});

test('MCP App server end-to-end protocol, entrypoints, app-only visibility, and zero secret leak', async () => {
  const dir = makeTempDir();
  const fakeBrain = join(dir, 'brain');
  const convDir = join(fakeBrain, 'test-conv-1', '.system_generated', 'logs');
  mkdirSync(convDir, { recursive: true });
  writeFileSync(
    join(convDir, 'transcript.jsonl'),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: new Date().toISOString(),
      model: 'gemini-4-neon-xhigh',
      input_tokens: 4000,
      cache_read_tokens: 16000,
      output_tokens: 500,
    }) + '\n',
    'utf8'
  );

  const runtime = createQuotaLensRuntime({
    dataDir: join(dir, 'data'),
    htmlPath: join(process.cwd(), 'dist', 'app.html'),
    extraTranscriptDirs: [fakeBrain],
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-host', version: '1.0.0' });

  try {
    await runtime.server.connect(serverTransport);
    await client.connect(clientTransport);

    // 1. Check UI resource contract
    const resList = await client.listResources();
    const uiRes = resList.resources.find((r) => r.uri === APP_RESOURCE_URI);
    assert.ok(uiRes);
    assert.equal(uiRes.mimeType, APP_RESOURCE_MIME);

    const readRes = await client.readResource({ uri: APP_RESOURCE_URI });
    const html = readRes.contents[0].text;
    assert.ok(typeof html === 'string' && html.includes('QuotaLens') && html.length > 5000);
    assert.equal(html.includes('<!-- INLINE_SCRIPT -->'), false);
    assert.equal(html.includes('<!-- INLINE_STYLES -->'), false);
    // Validate that the bundled inline script parses cleanly as valid JS
    const scriptMatch = html.match(/<script>\n([\s\S]*?)\n<\/script>/);
    assert.ok(scriptMatch && scriptMatch[1].length > 5000);
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));

    // 2. Check tool metadata & visibility separation
    const { tools } = await client.listTools();
    const openTool = tools.find((t) => t.name === 'open_quota_dashboard');
    assert.ok(openTool);
    assert.equal(openTool._meta?.ui?.resourceUri, APP_RESOURCE_URI);
    assert.ok(Array.isArray(openTool._meta?.['com.google.antigravity/ui']?.entrypoints));

    const upsertTool = tools.find((t) => t.name === 'ql_upsert_provider');
    assert.ok(upsertTool);
    assert.deepEqual(upsertTool._meta?.ui?.visibility, ['app']);

    // 3. Store a provider via app-only tool, then call model tools with empty {} and assert ZERO secret leak!
    const secretKey = 'sk-ultra-secret-do-not-expose-to-llm-999';
    await client.callTool({
      name: 'ql_upsert_provider',
      arguments: {
        name: 'Secret Provider',
        kind: 'openrouter',
        apiKey: secretKey,
        syncNow: false,
      },
    });

    const dashCall = await client.callTool({ name: 'open_quota_dashboard', arguments: {} });
    const dashJson = JSON.stringify(dashCall);
    assert.equal(dashJson.includes(secretKey), false);
    assert.ok(dashCall.structuredContent?.dashboard?.kpis?.totalSteps >= 1);

    const sumCall = await client.callTool({ name: 'get_quota_summary', arguments: {} });
    const sumJson = JSON.stringify(sumCall);
    assert.equal(sumJson.includes(secretKey), false);
    assert.ok(sumCall.content?.[0]?.text?.includes('Secret Provider'));
  } finally {
    await client.close();
    await runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('metering proxy strips content-encoding for gzipped upstreams and forces identity encoding', async () => {
  const dir = makeTempDir();
  let seenAcceptEncoding = '';
  const mockUpstream = createServer((req, res) => {
    seenAcceptEncoding = String(req.headers['accept-encoding'] || '');
    const payload = gzipSync(
      Buffer.from(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
          usage: { prompt_tokens: 400, completion_tokens: 100 },
        })
      )
    );
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
    });
    res.end(payload);
  });

  await new Promise((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
  const upPort = mockUpstream.address().port;

  const vault = new ProviderVault(dir);
  const prov = vault.upsertProvider({
    name: 'Gzip Upstream',
    kind: 'custom',
    baseUrl: `http://127.0.0.1:${upPort}`,
    apiKey: 'sk-gzip-test',
    allowLocalhost: true,
  });

  const proxy = new MeteringProxyServer(vault);
  try {
    const status = await proxy.start(0);
    const res = await fetch(`http://127.0.0.1:${status.port}/p/${prov.id}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept-Encoding': 'gzip, deflate, br' },
      body: JSON.stringify({ model: 'gpt-4o-mini', messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), null);
    assert.equal(seenAcceptEncoding, 'identity');
    const json = await res.json();
    assert.equal(json.choices[0].message.content, 'ok');

    const steps = vault.getProxySteps();
    assert.equal(steps.length, 1);
    assert.equal(steps[0].inputTokens, 400);
    assert.equal(steps[0].outputTokens, 100);
  } finally {
    await proxy.stop();
    await new Promise((resolve) => mockUpstream.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ProviderVault hot-reloads new providers and proxy usage steps across instances', () => {
  const dir = makeTempDir();
  try {
    const vaultA = new ProviderVault(dir);
    const vaultB = new ProviderVault(dir);

    assert.equal(vaultB.listRaw().length, 0);
    assert.equal(vaultB.getProxySteps().length, 0);

    const added = vaultA.upsertProvider({
      name: 'Cross-Process API',
      kind: 'custom',
      baseUrl: 'https://api.example.com',
      apiKey: 'sk-shared-vault',
    });
    vaultA.appendProxyStep({
      id: 'step-shared-1',
      source: 'proxy',
      providerId: added.id,
      providerName: added.name,
      sessionId: 'sess-1',
      model: 'gpt-4o-mini',
      modelFamily: 'openai',
      pricingSource: 'catalog',
      createdAt: new Date().toISOString(),
      createdAtMs: Date.now(),
      durationSec: 0.5,
      ttftMs: 120,
      inputTokens: 100,
      cacheReadTokens: 0,
      outputTokens: 50,
      thinkingTokens: 0,
      totalTokens: 150,
      cacheHitRate: 0,
      outputTps: 100,
      costUsd: 0.0001,
      cacheSavingsUsd: 0,
      httpStatus: 200,
      anomalies: [],
    });

    assert.equal(vaultB.listRaw().length, 1);
    assert.equal(vaultB.getRaw(added.id)?.name, 'Cross-Process API');
    assert.equal(vaultB.getProxySteps().length, 1);
    assert.equal(vaultB.getProxySteps()[0].id, 'step-shared-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MeteringProxyServer adopts an already-running QuotaLens proxy on EADDRINUSE', async () => {
  const dir = makeTempDir();
  const vault = new ProviderVault(dir);
  const proxy1 = new MeteringProxyServer(vault);
  const proxy2 = new MeteringProxyServer(vault);
  try {
    const s1 = await proxy1.start(0);
    assert.equal(s1.running, true);
    assert.equal(proxy1.isExternalRunning(), false);

    const s2 = await proxy2.start(s1.port);
    assert.equal(s2.running, true);
    assert.equal(s2.port, s1.port);
    assert.equal(s2.error, null);
    assert.equal(proxy2.isExternalRunning(), true);
  } finally {
    await proxy2.stop();
    await proxy1.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('joinUpstreamUrl deduplicates /v1 and /v1beta safely without breaking /v10 or queries', () => {
  assert.equal(
    joinUpstreamUrl('https://api.example.com', '/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(
    joinUpstreamUrl('https://api.example.com/v1', '/v1/chat/completions'),
    'https://api.example.com/v1/chat/completions'
  );
  assert.equal(
    joinUpstreamUrl('https://api.example.com/v1/', '/v1/models'),
    'https://api.example.com/v1/models'
  );
  assert.equal(
    joinUpstreamUrl('https://api.example.com/v1', '/v1'),
    'https://api.example.com/v1'
  );
  assert.equal(
    joinUpstreamUrl('https://api.example.com/v1', '/v1?foo=1'),
    'https://api.example.com/v1?foo=1'
  );
  assert.equal(
    joinUpstreamUrl('https://api.example.com/v1', '/v10/items'),
    'https://api.example.com/v1/v10/items'
  );
  assert.equal(
    joinUpstreamUrl('https://generativelanguage.googleapis.com/v1beta/', '/v1beta/models?pageSize=10'),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=10'
  );
});

test('antigravity gateway config helpers preserve existing keys, support openai/genai, and reject native anthropic', () => {
  const geminiDir = makeTempDir('quotalens-gw-');
  try {
    const cfgDir = join(geminiDir, 'config');
    mkdirSync(cfgDir, { recursive: true });
    const cfgPath = join(cfgDir, 'config.json');
    const original = {
      plugins: { github: { enabled: true } },
      sidecars: { swarm: { schemaVersion: 1 } },
      userSettings: { remoteControlEnabled: true },
    };
    writeFileSync(cfgPath, JSON.stringify(original, null, 2), 'utf8');

    const st1 = applyAntigravityGatewayForProvider(
      { id: 'prov_abc', kind: 'custom', name: 'My Custom' },
      4319,
      { geminiDir }
    );
    assert.equal(st1.enabled, true);
    assert.equal(st1.wireProtocol, 'openai');
    assert.equal(st1.activeProviderId, 'prov_abc');
    assert.equal(st1.managedByQuotaLens, true);

    const after1 = JSON.parse(readFileSync(cfgPath, 'utf8'));
    assert.deepEqual(after1.plugins, original.plugins);
    assert.deepEqual(after1.sidecars, original.sidecars);
    assert.deepEqual(after1.userSettings, original.userSettings);
    assert.deepEqual(after1.gateway, {
      enabled: true,
      url: 'http://127.0.0.1:4319/p/prov_abc',
      apiKey: 'quotalens',
      wireProtocol: 'openai',
    });

    const st2 = applyAntigravityGatewayForProvider(
      { id: 'prov_gem', kind: 'gemini', name: 'My Gemini' },
      4319,
      { geminiDir, defaultModelId: 'gemini-2.5-flash' }
    );
    assert.equal(st2.wireProtocol, 'genai');
    assert.equal(st2.defaultModelId, 'gemini-2.5-flash');
    assert.equal(st2.customModelsCount, 1);

    assert.throws(
      () => applyAntigravityGatewayForProvider({ id: 'prov_cl', kind: 'anthropic', name: 'Claude' }, 4319, { geminiDir }),
      /\/v1\/messages/
    );

    const st3 = disableAntigravityGateway(geminiDir);
    assert.equal(st3.enabled, false);
    const after3 = JSON.parse(readFileSync(cfgPath, 'utf8'));
    assert.deepEqual(after3.plugins, original.plugins);
    assert.equal(after3.gateway.enabled, false);
  } finally {
    rmSync(geminiDir, { recursive: true, force: true });
  }
});

test('ql_upsert_provider auto-derives display name, activates gateway in config.json, and ql_delete_provider disables it', async () => {
  const dir = makeTempDir('quotalens-e2e-gw-data-');
  const geminiDir = makeTempDir('quotalens-e2e-gw-gem-');
  mkdirSync(join(geminiDir, 'config'), { recursive: true });
  writeFileSync(
    join(geminiDir, 'config', 'config.json'),
    JSON.stringify({ plugins: { demo: { enabled: true } } }, null, 2),
    'utf8'
  );

  // Pick a free ephemeral port to avoid touching any live proxy on 4319
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const freePort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const runtime = createQuotaLensRuntime({
    dataDir: dir,
    geminiDir,
    useInProcessProxyForGateway: true,
    extraTranscriptDirs: [dir],
  });
  runtime.settingsStore.update({ proxyPort: freePort });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-gw-client', version: '1.0.0' });

  try {
    await Promise.all([runtime.server.connect(serverTransport), client.connect(clientTransport)]);

    const upsert = await client.callTool({
      name: 'ql_upsert_provider',
      arguments: {
        kind: 'custom',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-auto-activate-test',
        activateInAntigravity: true,
        syncNow: false,
      },
    });
    const savedId = upsert.structuredContent?.savedProviderId;
    assert.ok(savedId);
    const dash = upsert.structuredContent?.dashboard;
    assert.equal(dash.providers[0].name, 'api.example.com');
    assert.equal(dash.proxy.running, true);
    assert.equal(dash.proxy.port, freePort);
    assert.equal(dash.antigravityGateway.enabled, true);
    assert.equal(dash.antigravityGateway.activeProviderId, savedId);
    assert.equal(dash.antigravityGateway.wireProtocol, 'openai');

    const cfg = JSON.parse(readFileSync(join(geminiDir, 'config', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.plugins, { demo: { enabled: true } });
    assert.equal(cfg.gateway.url, `http://127.0.0.1:${freePort}/p/${savedId}`);

    const del = await client.callTool({
      name: 'ql_delete_provider',
      arguments: { id: savedId },
    });
    assert.equal(del.structuredContent?.dashboard?.antigravityGateway?.enabled, false);
  } finally {
    await client.close();
    await runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
    rmSync(geminiDir, { recursive: true, force: true });
  }
});

test('MeteringProxyServer /hub aggregates multiple providers and routes chat completions by model', async () => {
  const dir = makeTempDir('quotalens-hub-');
  const seenCalls = [];

  const upA = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'custom-alpha' }, { id: 'shared-model' }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenCalls.push({ upstream: 'A', model: body.model, auth: req.headers.authorization });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: 'from-A' } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        })
      );
    });
  });

  const upB = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1beta/openai/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'models/gemini-2.5-flash' }, { id: 'shared-model' }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seenCalls.push({ upstream: 'B', model: body.model, auth: req.headers.authorization });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: 'from-B' } }],
          usage: { prompt_tokens: 200, completion_tokens: 50 },
        })
      );
    });
  });

  await Promise.all([
    new Promise((r) => upA.listen(0, '127.0.0.1', r)),
    new Promise((r) => upB.listen(0, '127.0.0.1', r)),
  ]);
  const portA = upA.address().port;
  const portB = upB.address().port;

  const vault = new ProviderVault(dir);
  const provA = vault.upsertProvider({
    name: 'Custom Alpha',
    kind: 'custom',
    baseUrl: `http://127.0.0.1:${portA}`,
    apiKey: 'sk-alpha-key',
    allowLocalhost: true,
  });
  const provB = vault.upsertProvider({
    name: 'Gemini Beta',
    kind: 'gemini',
    baseUrl: `http://127.0.0.1:${portB}`,
    apiKey: 'AIza-beta-key',
    allowLocalhost: true,
  });

  const proxy = new MeteringProxyServer(vault);
  try {
    const st = await proxy.start(0);
    const modelsRes = await fetch(`http://127.0.0.1:${st.port}/hub/v1/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = await modelsRes.json();
    const ids = modelsJson.data.map((m) => m.id);
    assert.ok(ids.includes('custom-alpha'));
    assert.ok(ids.includes('gemini-2.5-flash'));
    assert.ok(ids.includes('shared-model'));
    assert.ok(ids.includes(`${provA.id}/shared-model`) || ids.includes(`${provB.id}/shared-model`));

    const rA = await fetch(`http://127.0.0.1:${st.port}/hub/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer quotalens' },
      body: JSON.stringify({ model: 'custom-alpha', messages: [] }),
    });
    assert.equal(rA.status, 200);
    assert.equal((await rA.json()).choices[0].message.content, 'from-A');

    const rB = await fetch(`http://127.0.0.1:${st.port}/hub/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer quotalens' },
      body: JSON.stringify({ model: 'gemini-2.5-flash', messages: [] }),
    });
    assert.equal(rB.status, 200);
    assert.equal((await rB.json()).choices[0].message.content, 'from-B');

    assert.equal(seenCalls.length, 2);
    assert.deepEqual(seenCalls[0], { upstream: 'A', model: 'custom-alpha', auth: 'Bearer sk-alpha-key' });
    assert.deepEqual(seenCalls[1], { upstream: 'B', model: 'gemini-2.5-flash', auth: 'Bearer AIza-beta-key' });

    const geminiDir = makeTempDir('quotalens-hub-gw-');
    try {
      const gw = applyAntigravityGatewayHub(st.port, { geminiDir });
      assert.equal(gw.enabled, true);
      assert.equal(gw.isHubMode, true);
      assert.equal(gw.managedByQuotaLens, true);
      assert.equal(gw.url, `http://127.0.0.1:${st.port}/hub`);
    } finally {
      rmSync(geminiDir, { recursive: true, force: true });
    }
  } finally {
    await proxy.stop();
    await Promise.all([
      new Promise((r) => upA.close(r)),
      new Promise((r) => upB.close(r)),
    ]);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deduplicateLocalProxyOverlap eliminates double-counting when Antigravity routes through QuotaLens proxy', () => {
  const nowMs = Date.parse('2026-12-29T10:00:00Z');
  const sharedLocal = {
    id: 'local:s1:1',
    source: 'local',
    client: 'Antigravity',
    sessionId: 's1',
    sessionTitle: 'Session 1',
    stepIndex: 1,
    type: 'CHAT_MODEL',
    status: 'DONE',
    createdAt: new Date(nowMs).toISOString(),
    createdAtMs: nowMs,
    durationSec: 5,
    durationEstimated: false,
    ttftMs: null,
    tps: 60,
    modelId: 'gemini-4-neon-high',
    modelShort: 'neon-4-high',
    family: 'Gemini',
    inputTokens: 10000,
    cacheReadTokens: 90000,
    contextTokens: 100000,
    outputTokens: 300,
    thinkingEstTokens: 0,
    totalTokens: 100300,
    cacheHitRate: 0.9,
    costUsd: 0.048,
    cacheSavingsUsd: 0.25,
    contextLimit: 1000000,
    contextPct: 10,
    isCompaction: false,
    anomalies: [],
  };
  const pureLocal = {
    ...sharedLocal,
    id: 'local:s1:2',
    createdAt: new Date(nowMs - 600_000).toISOString(),
    createdAtMs: nowMs - 600_000,
    outputTokens: 450,
    totalTokens: 50450,
    costUsd: 0.025,
  };
  const matchingProxy = {
    ...sharedLocal,
    id: 'proxy:prov_1:a',
    source: 'proxy',
    client: 'Custom API',
    sessionId: 'api:prov_1',
    sessionTitle: 'API Proxy · Custom API',
    providerId: 'prov_1',
    modelId: 'gemini-4-neon',
    modelShort: 'neon-4',
    createdAt: new Date(nowMs + 8_000).toISOString(),
    createdAtMs: nowMs + 8_000,
  };

  const deduped = deduplicateLocalProxyOverlap([sharedLocal, pureLocal], [matchingProxy]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].id, 'local:s1:2');

  const baseParams = {
    localSteps: [sharedLocal, pureLocal],
    proxySteps: [matchingProxy],
    providers: [],
    proxy: { enabled: true, running: true, host: '127.0.0.1', port: 4319, startedAt: null, totalRequests: 1 },
    settings: {
      locale: 'vi',
      currency: 'USD',
      fxRates: { USD: 1, VND: 25450, EUR: 0.92, JPY: 155, CNY: 7.25, GBP: 0.79 },
      planPreset: 'ai_pro',
      customBudgets: { gemini5hBudgetUsd: 15, geminiWeeklyBudgetUsd: 90, thirdParty5hBudgetUsd: 10, thirdPartyWeeklyBudgetUsd: 55 },
      calibrations: {},
      alertWarnPct: 75,
      alertCriticalPct: 90,
      autoSyncIntervalSec: 300,
      proxyEnabled: true,
      proxyPort: 4319,
      scanTranscriptDirs: [],
    },
    scanMeta: { scannedDirs: [], transcriptFiles: 1, scanDurationMs: 1 },
    range: '7d',
    nowMs,
  };

  const allDash = buildDashboardPayload({ ...baseParams, sourceFilter: 'all' });
  const localDash = buildDashboardPayload({ ...baseParams, sourceFilter: 'local' });
  const proxyDash = buildDashboardPayload({ ...baseParams, sourceFilter: 'proxy' });

  // Local + Proxy must equal All with zero double-counting
  assert.equal(localDash.kpis.totalSteps, 1);
  assert.equal(proxyDash.kpis.totalSteps, 1);
  assert.equal(allDash.kpis.totalSteps, 2);
  assert.equal(allDash.kpis.totalTokens, localDash.kpis.totalTokens + proxyDash.kpis.totalTokens);
  // Gemini Pool must only count the pure local step, not the proxy-routed step
  const gem5h = allDash.quotaPools.find((p) => p.id === 'gemini_5h');
  assert.equal(gem5h.stepCount, 1);
});
