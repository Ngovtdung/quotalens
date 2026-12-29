import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = process.cwd();
const RELEASE = join(ROOT, 'release');
const ORCA_DIR = join(RELEASE, 'quotalens-orca');
const AGY_DIR = join(RELEASE, 'quotalens-antigravity');

function makeTempDir(prefix = 'quotalens-orca-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createMockOrcaWorkerApi({ hostSettings = {}, orcaSessions = [], failHost = false } = {}) {
  const calls = [];
  const posts = [];
  const logs = [];
  const panelHandlers = new Map();
  const commands = new Map();
  const allowedMethods = new Set([
    'settings.get',
    'settings.set',
    'statusBar.update',
    'notifications.show',
    'agent.listSessions',
  ]);

  const api = {
    api: { major: 1, minor: 10 },
    grantedCapabilities: ['storage:own', 'secrets:own', 'settings:own', 'notifications:show', 'history:read'],
    host: {
      has(method) {
        return allowedMethods.has(method);
      },
      async call(method, params) {
        calls.push({ method, params });
        if (failHost) {
          const err = new Error('host unavailable');
          err.code = 'unavailable';
          throw err;
        }
        if (method === 'settings.get') {
          return { settings: { ...hostSettings } };
        }
        if (method === 'settings.set') {
          hostSettings[params.key] = params.value;
          return { ok: true };
        }
        if (method === 'statusBar.update') {
          return { ok: true };
        }
        if (method === 'notifications.show') {
          return { delivered: true };
        }
        if (method === 'agent.listSessions') {
          return { sessions: orcaSessions };
        }
        throw new Error(`Unexpected method: ${method}`);
      },
    },
    commands: {
      register(id, handler) {
        commands.set(id, handler);
        return { dispose() { commands.delete(id); } };
      },
    },
    panels: {
      handle(name, handler) {
        panelHandlers.set(name, handler);
        return { dispose() { panelHandlers.delete(name); } };
      },
      post(event, payload) {
        posts.push({ event, payload });
      },
    },
    log(msg) {
      logs.push(msg);
    },
  };

  return { api, calls, posts, logs, panelHandlers, commands, hostSettings };
}

test('Orca release manifest strictly complies with v2 schema and asset requirements', () => {
  const manifestPath = join(ORCA_DIR, 'orca-plugin.json');
  assert.ok(existsSync(manifestPath), 'Missing release/quotalens-orca/orca-plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

  const allowedTopKeys = new Set([
    '$schema',
    'manifestVersion',
    'execution',
    'id',
    'name',
    'version',
    'description',
    'license',
    'icon',
    'engines',
    'pluginApi',
    'main',
    'contributes',
    'capabilities',
  ]);
  for (const key of Object.keys(manifest)) {
    assert.ok(allowedTopKeys.has(key), `Unexpected top-level manifest key: ${key}`);
  }
  assert.equal('publisher' in manifest, false, 'Deprecated publisher field must be omitted');
  assert.equal(manifest.manifestVersion, 2);
  assert.equal(manifest.execution, 'trusted-worker');
  assert.equal(manifest.pluginApi, 1);
  assert.match(manifest.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.equal(manifest.id.startsWith('orca-'), false);
  assert.equal(manifest.engines?.orca, '>=1.4.259');

  // Strict panel & statusBarItem checks
  assert.equal(manifest.contributes.panels.length, 1);
  assert.equal('whenHidden' in manifest.contributes.panels[0], false);
  assert.equal(manifest.contributes.statusBarItems.length, 1);
  assert.equal('alignment' in manifest.contributes.statusBarItems[0], false);
  assert.equal(manifest.contributes.statusBarItems[0].id, 'api-quota');
  assert.equal(manifest.contributes.statusBarItems[0].command, 'quotalens.syncAll');

  // Referenced files exist
  assert.ok(existsSync(join(ORCA_DIR, manifest.main)), 'Missing main.mjs');
  assert.ok(existsSync(join(ORCA_DIR, manifest.contributes.panels[0].entry)), 'Missing panel.html');
  assert.ok(existsSync(join(ORCA_DIR, manifest.icon)), 'Missing assets/icon.png');

  // Validate PNG magic signature, 128x128 IHDR, <= 256 KB
  const iconBuf = readFileSync(join(ORCA_DIR, manifest.icon));
  assert.ok(iconBuf.length > 0 && iconBuf.length <= 256 * 1024, 'Icon size out of bounds');
  const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(iconBuf.subarray(0, 8), pngMagic, 'Invalid PNG signature');
  assert.equal(iconBuf.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(iconBuf.readUInt32BE(16), 128, 'Icon width must be 128');
  assert.equal(iconBuf.readUInt32BE(20), 128, 'Icon height must be 128');

  // Validate bundled dual-host panel.html
  const html = readFileSync(join(ORCA_DIR, 'panel.html'), 'utf8');
  assert.equal(html.includes('<!-- INLINE_SCRIPT -->'), false);
  assert.equal(html.includes('<!-- INLINE_STYLES -->'), false);
  assert.ok(html.includes('--orca-background'), 'Missing Orca theme token mapping');
  assert.ok(html.includes('execCommand'), 'Missing Orca synchronous copy fallback');
  assert.ok(html.includes('saveAs'), 'Missing Orca native Save-As integration');
  assert.ok(html.includes('viewport-stage'), 'Missing viewport-locked scrolling stage');
  assert.ok(html.includes('hm-cell'), 'Missing fixed-pixel CSS grid heatmap');
  assert.equal(/--font-sans\s*:\s*var\([^;]*--font-sans/.test(html), false, 'Cyclic --font-sans definition breaks typography');
  assert.equal(/--font-mono\s*:\s*var\([^;]*--font-mono/.test(html), false, 'Cyclic --font-mono definition breaks monospace font');
  assert.equal(
    /--accent-primary:\s*var\(--orca-primary/.test(html),
    false,
    'Accent color must not inherit monochrome --orca-primary (breaks dark-theme primary button contrast)'
  );
  const scriptMatch = html.match(/<script>\n([\s\S]*?)\n<\/script>/);
  assert.ok(scriptMatch && scriptMatch[1].length > 5000);
  assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
});

test('Bundled Orca worker handles status bar, API sync, critical alert cooldown, proxy toggle, sessions, and safe teardown', async () => {
  const workerPath = join(ORCA_DIR, 'main.mjs');
  const workerMod = await import(pathToFileURL(workerPath).href);
  assert.equal(typeof workerMod.default, 'function', 'Worker must default-export activate');
  assert.equal(typeof workerMod.deactivate, 'function', 'Worker must export deactivate');

  const dataDir = makeTempDir();
  const probeSrv = createServer();
  await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
  const freePort = probeSrv.address().port;
  await new Promise((r) => probeSrv.close(r));

  const mock = createMockOrcaWorkerApi({
    hostSettings: { currency: 'USD', autoSyncIntervalSec: 0, proxyPort: freePort, alertWarnPct: 75, alertCriticalPct: 90 },
    orcaSessions: [
      {
        sessionId: 'orca-sess-1',
        title: 'Refactor auth middleware',
        agent: 'claude-code',
        workspace: 'api-server',
        branch: 'feat/auth',
        totalTokens: 42000,
        updatedAt: '2026-12-29T01:00:00Z',
      },
    ],
  });

  let balanceUsd = 25.0;
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/v1/auth/key')) {
      return new Response(
        JSON.stringify({
          data: { limit: 50, limit_remaining: balanceUsd, usage: 50 - balanceUsd, is_free_tier: false },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (u.endsWith('/v1/credits')) {
      return new Response(
        JSON.stringify({ data: { total_credits: 50, total_usage: 50 - balanceUsd } }),
        { status: 200 }
      );
    }
    return new Response('not found', { status: 404 });
  };

  let nowMs = Date.parse('2026-12-29T02:00:00Z');
  const rt = await workerMod.createOrcaWorkerRuntime(mock.api, {
    dataDir,
    fetchFn: mockFetch,
    extraTranscriptDirs: [],
    nowFn: () => nowMs,
  });

  try {
    // 1. Initial status bar says +Attach
    const bootSb = mock.calls.findLast((c) => c.method === 'statusBar.update')?.params;
    assert.ok(bootSb);
    assert.equal(bootSb.tone, 'neutral');
    assert.ok(bootSb.text.includes('+Attach'));

    // 2. Dashboard surfaces sanitized Orca agent sessions
    const dashRes = await mock.panelHandlers.get('ql_get_dashboard')({});
    assert.equal(dashRes.dashboard.orcaSessions?.length, 1);
    assert.equal(dashRes.dashboard.orcaSessions[0].agent, 'claude-code');

    // 3. Upsert OpenRouter provider -> status bar shows balance & success tone, pushes update
    const upsertRes = await mock.panelHandlers.get('ql_upsert_provider')({
      name: 'OpenRouter Main',
      kind: 'openrouter',
      apiKey: 'sk-or-v1-test-orca-secret',
      syncNow: true,
    });
    assert.ok(upsertRes.savedProviderId);
    const sbAfterAdd = mock.calls.findLast((c) => c.method === 'statusBar.update')?.params;
    assert.equal(sbAfterAdd.tone, 'success');
    assert.ok(sbAfterAdd.text.includes('$25.0'));
    assert.ok(mock.posts.some((p) => p.event === 'quotalens.updated'));

    // Ensure key is never exposed in panel responses or posts
    assert.equal(JSON.stringify(upsertRes).includes('sk-or-v1-test-orca-secret'), false);
    assert.equal(JSON.stringify(mock.posts).includes('sk-or-v1-test-orca-secret'), false);

    // 4. Mirror settings back to Orca host
    await mock.panelHandlers.get('ql_save_settings')({ currency: 'VND', alertWarnPct: 70 });
    assert.equal(mock.hostSettings.currency, 'VND');
    assert.equal(mock.hostSettings.alertWarnPct, 70);
    // Restore USD for clear balance assertions
    await mock.panelHandlers.get('ql_save_settings')({ currency: 'USD' });

    // 5. Critical low balance fires desktop notification ONCE per cooldown window
    balanceUsd = 0.1;
    await mock.commands.get('quotalens.syncAll')();
    const sbCrit = mock.calls.findLast((c) => c.method === 'statusBar.update')?.params;
    assert.equal(sbCrit.tone, 'danger');
    const notifs1 = mock.calls.filter(
      (c) => c.method === 'notifications.show' && c.params?.title?.includes('OpenRouter Main')
    );
    assert.equal(notifs1.length, 1);

    // Re-sync 5 minutes later -> cooldown suppresses duplicate notification
    nowMs += 5 * 60 * 1000;
    await mock.commands.get('quotalens.syncAll')();
    const notifs2 = mock.calls.filter(
      (c) => c.method === 'notifications.show' && c.params?.title?.includes('OpenRouter Main')
    );
    assert.equal(notifs2.length, 1);

    // 6. Toggle proxy command starts & stops loopback proxy
    const startMsg = await mock.commands.get('quotalens.toggleProxy')();
    assert.ok(String(startMsg).includes('http://127.0.0.1:'));
    assert.equal(rt.proxy.getStatus(true, 0).running, true);
    const stopMsg = await mock.commands.get('quotalens.toggleProxy')();
    assert.ok(String(stopMsg).includes('stopped'));
    assert.equal(rt.proxy.getStatus(false, 0).running, false);

    // 7. Summary command returns concise string
    const summaryText = await mock.commands.get('quotalens.summary')();
    assert.ok(String(summaryText).includes('OpenRouter Main'));

    // 8. Export report returns filename & text
    const exp = await mock.panelHandlers.get('ql_export_report')({ format: 'markdown', range: '7d' });
    assert.equal(exp.filename, 'quotalens-7d.md');
    assert.ok(exp.text.includes('QuotaLens Usage & API Report'));

    // 9. Panel range & sourceFilter persist across background sync pushes (never resets to 7d/all)
    const filteredRes = await mock.panelHandlers.get('ql_get_dashboard')({
      range: 'all',
      sourceFilter: 'proxy',
    });
    assert.equal(filteredRes.dashboard.range, 'all');
    assert.equal(filteredRes.dashboard.sourceFilter, 'proxy');
    const postsBeforeSync = mock.posts.length;
    await mock.commands.get('quotalens.syncAll')();
    assert.ok(mock.posts.length > postsBeforeSync);
    const lastPush = mock.posts[mock.posts.length - 1].payload.dashboard;
    assert.equal(lastPush.range, 'all');
    assert.equal(lastPush.sourceFilter, 'proxy');
  } finally {
    await rt.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Orca worker tolerates host rejecting with unavailable without crashing', async () => {
  const workerPath = join(ORCA_DIR, 'main.mjs');
  const workerMod = await import(pathToFileURL(workerPath).href);
  const dataDir = makeTempDir();
  const mock = createMockOrcaWorkerApi({ failHost: true });
  const rt = await workerMod.createOrcaWorkerRuntime(mock.api, { dataDir });
  try {
    assert.ok(mock.logs.some((l) => l.includes('unavailable')));
  } finally {
    await rt.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Release installer artifacts exist and are non-empty for both Antigravity and Orca', () => {
  const expectedFiles = [
    join(RELEASE, 'quotalens-antigravity.zip'),
    join(RELEASE, 'quotalens-orca.zip'),
    join(AGY_DIR, 'install-antigravity.bat'),
    join(AGY_DIR, 'install-antigravity.ps1'),
    join(AGY_DIR, 'dist', 'server.mjs'),
    join(AGY_DIR, 'dist', 'app.html'),
    join(ORCA_DIR, 'orca-plugin.json'),
    join(ORCA_DIR, 'main.mjs'),
    join(ORCA_DIR, 'panel.html'),
    join(ORCA_DIR, 'assets', 'icon.png'),
  ];
  for (const f of expectedFiles) {
    assert.ok(existsSync(f), `Missing release artifact: ${f}`);
    assert.ok(statSync(f).size > 0, `Empty release artifact: ${f}`);
  }
});

test('resolveOrcaDataDir shares Antigravity plugin_data when present and falls back otherwise', async () => {
  const workerPath = join(ORCA_DIR, 'main.mjs');
  const workerMod = await import(pathToFileURL(workerPath).href);
  const tmpGem = makeTempDir('quotalens-gem-');
  const tmpOrca = makeTempDir('quotalens-orca-user-');
  const prevGem = process.env.ANTIGRAVITY_GEMINI_DIR;
  const prevOrca = process.env.ORCA_USER_DATA_PATH;
  const prevData = process.env.QUOTALENS_DATA_DIR;

  try {
    delete process.env.QUOTALENS_DATA_DIR;
    process.env.ANTIGRAVITY_GEMINI_DIR = tmpGem;
    process.env.ORCA_USER_DATA_PATH = tmpOrca;

    // Without Antigravity quota-lens installed, falls back to Orca user data dir
    assert.equal(workerMod.resolveOrcaDataDir(), join(tmpOrca, 'quotalens-data'));

    // Once Antigravity plugin_data/quota-lens has .vault.key, Orca shares it automatically
    const sharedDir = join(tmpGem, 'antigravity', 'plugin_data', 'quota-lens');
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(sharedDir, '.vault.key'), '0'.repeat(64), 'utf8');
    assert.equal(workerMod.resolveOrcaDataDir(), sharedDir);
  } finally {
    if (prevGem === undefined) delete process.env.ANTIGRAVITY_GEMINI_DIR;
    else process.env.ANTIGRAVITY_GEMINI_DIR = prevGem;
    if (prevOrca === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = prevOrca;
    if (prevData === undefined) delete process.env.QUOTALENS_DATA_DIR;
    else process.env.QUOTALENS_DATA_DIR = prevData;
    rmSync(tmpGem, { recursive: true, force: true });
    rmSync(tmpOrca, { recursive: true, force: true });
  }
});
