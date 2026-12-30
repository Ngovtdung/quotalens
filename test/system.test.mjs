import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';

const work = mkdtempSync(join(tmpdir(), 'quotalens-system-'));
const bundle = join(work, 'system.mjs');
await build({
  entryPoints: ['src/system/monitor.ts'],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'error',
});
const S = await import(pathToFileURL(bundle).href);
test.after(() => rmSync(work, { recursive: true, force: true }));

const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
let seq = 0;
const tempDir = () => {
  const dir = join(work, `t${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const writeLines = (file, rows) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
};

function claudeRow(id, over = {}) {
  const { usage, model, ...rest } = over;
  return {
    parentUuid: null,
    isSidechain: false,
    message: {
      model: model || 'claude-opus-5-6',
      id,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'NOI-DUNG-BI-MAT' }],
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 1000,
        cache_creation_input_tokens: 300,
        cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 },
        output_tokens: 50,
        ...usage,
      },
    },
    type: 'assistant',
    timestamp: iso(NOW - HOUR),
    cwd: 'C:\\Users\\nguoi-dung\\.orca\\bots\\lead',
    sessionId: 'ses-1',
    ...rest,
  };
}

const codexTotal = (input, cached, output) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  cache_write_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});
const codexMeta = (id, extra = {}) => ({
  timestamp: iso(NOW - HOUR),
  type: 'session_meta',
  payload: { id, cwd: 'E:\\DU-AN', creator_account_id: 'ws-1', ...extra },
});
const codexTurn = (model) => ({ timestamp: iso(NOW - HOUR), type: 'turn_context', payload: { model, cwd: 'E:\\DU-AN' } });
const codexCount = (total, last, limits = null, at = NOW - HOUR) => ({
  timestamp: iso(at),
  type: 'event_msg',
  payload: { type: 'token_count', info: total && { total_token_usage: total, last_token_usage: last }, rate_limits: limits },
});

function roots(over = {}) {
  return { claude: [], codex: [], antigravity: [], gemini: [], opencodeDb: null, ...over };
}
async function openStore(dir) {
  return S.UsageStore.open(join(dir, 'index.db'));
}
const totals = (store, since = 0) =>
  store.query(since, NOW + HOUR).reduce(
    (a, r) => ({
      turns: a.turns + r.turns,
      input: a.input + r.input,
      cacheRead: a.cacheRead + r.cacheRead,
      cacheWrite: a.cacheWrite + r.cacheWrite5m + r.cacheWrite1h,
      output: a.output + r.output,
    }),
    { turns: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  );

test('Claude: một lượt ghi nhiều dòng chỉ tính một lần, lấy số lớn nhất', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [
    claudeRow('m1', { usage: { output_tokens: 3 } }),
    claudeRow('m1', { usage: { output_tokens: 50 } }),
    claudeRow('m1', { usage: { output_tokens: 50 } }),
    claudeRow('m2'),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.deepEqual(totals(store), { turns: 2, input: 20, cacheRead: 2000, cacheWrite: 600, output: 100 });
  store.close();
});

test('Claude: bỏ dòng <synthetic>, dòng không phải lượt trả lời và chữ giả trong kết quả công cụ', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [
    claudeRow('m0', { model: '<synthetic>' }),
    { type: 'user', timestamp: iso(NOW), toolUseResult: JSON.stringify(claudeRow('gia')) },
    { type: 'api-request-blob', message: claudeRow('blob').message },
    claudeRow('m1'),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 1);
  store.close();
});

test('Claude: phiên con đếm riêng lượt nhưng thuộc phiên cha', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  writeLines(join(root, 'p', 'ses-1', 'subagents', 'agent-a.jsonl'), [claudeRow('m2', { isSidechain: true, agentId: 'a' })]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  const rows = store.query(0, NOW);
  assert.deepEqual([...new Set(rows.map((r) => r.session))], ['ses-1']);
  assert.equal(totals(store).turns, 2);
  store.close();
});

test('Cùng nhật ký ở hai thư mục và qua junction chỉ tính một lần', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [claudeRow('m1'), claudeRow('m2')]);
  const copy = join(dir, 'copy');
  cpSync(root, copy, { recursive: true });
  const link = join(dir, 'link');
  symlinkSync(root, link, 'junction');
  const store = await openStore(dir);
  const res = await store.scan(roots({ claude: [root, link, copy] }), NOW);
  assert.equal(totals(store).turns, 2);
  assert.equal(res.files, 2);
  store.close();
});

test('Phiên chép lại dưới mã mới: lượt cũ vẫn thuộc phiên gốc', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  await new Promise((r) => setTimeout(r, 30));
  writeLines(join(root, 'p', 'ses-2.jsonl'), [
    claudeRow('m1', { sessionId: 'ses-2' }),
    claudeRow('m2', { sessionId: 'ses-2' }),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  const by = Object.fromEntries(store.query(0, NOW).map((r) => [r.session, r.turns]));
  assert.deepEqual(by, { 'ses-1': 1, 'ses-2': 1 });
  store.close();
});

test('Quét lại chỉ đọc phần mới; dòng đang ghi dở chờ lần sau', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  const file = join(root, 'p', 'ses-1.jsonl');
  writeLines(file, [claudeRow('m1')]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  const half = JSON.stringify(claudeRow('m2'));
  appendFileSync(file, half.slice(0, 200));
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 1);
  appendFileSync(file, half.slice(200) + '\n');
  const res = await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 2);
  assert.ok(res.bytes <= half.length + 1, `đọc lại ${res.bytes} byte`);
  store.close();
  const again = await openStore(dir);
  const idle = await again.scan(roots({ claude: [root] }), NOW);
  assert.equal(idle.bytes, 0);
  assert.equal(totals(again).turns, 2);
  again.close();
});

test('Tệp bị thay bằng nội dung khác thì đọc lại từ đầu, không đếm trùng', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  const file = join(root, 'p', 'ses-1.jsonl');
  writeLines(file, [claudeRow('m1'), claudeRow('m2')]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  writeLines(file, [claudeRow('m9'), claudeRow('m1'), claudeRow('m2'), claudeRow('m3')]);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 4);
  store.close();
});

test('Dòng dài hơn một khối đọc vẫn được tính', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  const big = claudeRow('m1');
  big.message.content = [{ type: 'text', text: 'x'.repeat(5 * 1024 * 1024) }];
  writeLines(join(root, 'p', 'ses-1.jsonl'), [{ type: 'user', pad: 'y'.repeat(3 * 1024 * 1024) }, big, claudeRow('m2')]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 2);
  store.close();
});

test('Codex: bỏ bản ghi lặp, tách cache khỏi đầu vào, giữ hạn mức mới nhất', async () => {
  const dir = tempDir();
  const root = join(dir, 'sessions');
  const limits = {
    primary: { used_percent: 12, window_minutes: 300, resets_at: NOW / 1000 + 3600 },
    secondary: { used_percent: 66, window_minutes: 10080, resets_at: NOW / 1000 + 86400 },
  };
  writeLines(join(root, 'a.jsonl'), [
    codexMeta('cx-1'),
    codexTurn('gpt-6.3-astra'),
    codexCount(codexTotal(100, 40, 10), codexTotal(100, 40, 10), limits),
    codexCount(codexTotal(100, 40, 10), codexTotal(100, 40, 10), limits),
    codexCount(codexTotal(300, 140, 30), codexTotal(200, 100, 20), limits),
    codexCount(null, null),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  assert.deepEqual(totals(store), { turns: 2, input: 160, cacheRead: 140, cacheWrite: 0, output: 30 });
  assert.deepEqual(
    store.codexLimits().map((l) => [l.windowMinutes, l.usedPct]).sort((a, b) => a[0] - b[0]),
    [[300, 12], [10080, 66]]
  );
  store.close();
});

test('Codex: phiên con chép lại lịch sử của phiên cha không bị tính lại', async () => {
  const dir = tempDir();
  const root = join(dir, 'sessions');
  writeLines(join(root, 'a.jsonl'), [
    codexMeta('cha'),
    codexTurn('gpt-6.3-astra'),
    codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10)),
    codexCount(codexTotal(300, 0, 30), codexTotal(200, 0, 20)),
  ]);
  await new Promise((r) => setTimeout(r, 30));
  writeLines(join(root, 'b.jsonl'), [
    codexMeta('con', { forked_from_id: 'cha' }),
    codexMeta('cha'),
    codexTurn('gpt-6.3-astra'),
    codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10), null, NOW),
    codexCount(codexTotal(300, 0, 30), codexTotal(200, 0, 20), null, NOW),
    codexCount(codexTotal(700, 0, 70), codexTotal(400, 0, 40), null, NOW),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  assert.deepEqual(totals(store), { turns: 3, input: 700, cacheRead: 0, cacheWrite: 0, output: 70 });
  store.close();
});

test('Codex: tổng mang sang từ phiên khác chỉ làm mốc, không tính là lượt', async () => {
  const dir = tempDir();
  const root = join(dir, 'sessions');
  writeLines(join(root, 'a.jsonl'), [
    codexMeta('guard'),
    codexTurn('gpt-6.3-astra'),
    codexCount(codexTotal(9000, 0, 900), codexTotal(500, 0, 50)),
    codexCount(codexTotal(9100, 0, 910), codexTotal(100, 0, 10)),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  assert.deepEqual(totals(store), { turns: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 10 });
  store.close();
});

test('Codex: đọc tiếp giữa chừng vẫn nhớ model và mốc tổng', async () => {
  const dir = tempDir();
  const root = join(dir, 'sessions');
  const file = join(root, 'a.jsonl');
  writeLines(file, [codexMeta('cx'), codexTurn('gpt-6.3-astra'), codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10))]);
  let store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  store.close();
  appendFileSync(file, JSON.stringify(codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10))) + '\n');
  appendFileSync(file, JSON.stringify(codexCount(codexTotal(150, 0, 15), codexTotal(50, 0, 5))) + '\n');
  store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  assert.equal(totals(store).turns, 2);
  assert.deepEqual([...new Set(store.query(0, NOW).map((r) => r.model))], ['gpt-6.3-astra']);
  store.close();
});

test('Antigravity: cùng hội thoại ở hai thư mục tính một lần, điểm nén lấy model gần nhất', async () => {
  const dir = tempDir();
  const rows = [
    { step_index: 1, type: 'USER_INPUT', created_at: iso(NOW - HOUR), content: 'BI-MAT' },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: iso(NOW - HOUR), model: 'gemini-4-neon-high', input_tokens: 100, cache_read_tokens: 20, output_tokens: 5 },
    { step_index: 3, type: 'CHECKPOINT', created_at: iso(NOW - HOUR), input_tokens: '50', output_tokens: '5' },
  ];
  const a = join(dir, 'app', 'brain');
  const b = join(dir, 'orca', 'brain');
  writeLines(join(a, 'conv-1', '.system_generated', 'logs', 'transcript.jsonl'), rows);
  writeLines(join(b, 'conv-1', '.system_generated', 'logs', 'transcript.jsonl'), rows);
  const store = await openStore(dir);
  await store.scan(roots({ antigravity: [{ dir: a, agent: 'antigravity' }, { dir: b, agent: 'agy' }] }), NOW);
  assert.deepEqual(totals(store), { turns: 2, input: 150, cacheRead: 20, cacheWrite: 0, output: 10 });
  assert.deepEqual([...new Set(store.query(0, NOW).map((r) => r.model))], ['gemini-4-neon-high']);
  store.close();
});

test('Gemini CLI: token có trong lượt trả lời; phiên không có token được báo riêng', async () => {
  const dir = tempDir();
  const root = join(dir, 'tmp');
  writeLines(join(root, 'du-an', 'chats', 'session-1.jsonl'), [
    { sessionId: 'g1', projectHash: 'x', startTime: iso(NOW - HOUR) },
    { id: 'u', type: 'user', timestamp: iso(NOW - HOUR), content: [{ text: 'BI-MAT' }] },
    { id: 'r1', type: 'gemini', timestamp: iso(NOW - HOUR), model: 'gemini-2.5-pro', tokens: { input: 100, cached: 30, output: 10, thoughts: 5, tool: 0, total: 115 } },
    { id: 'r1', type: 'gemini', timestamp: iso(NOW - HOUR), model: 'gemini-2.5-pro', tokens: { input: 100, cached: 30, output: 10, thoughts: 5, tool: 0, total: 115 } },
  ]);
  writeLines(join(root, 'du-an', 'chats', 'session-2.jsonl'), [{ sessionId: 'g2', startTime: iso(NOW - HOUR) }]);
  const store = await openStore(dir);
  const res = await store.scan(roots({ gemini: [root] }), NOW);
  assert.deepEqual(totals(store), { turns: 1, input: 70, cacheRead: 30, cacheWrite: 0, output: 15 });
  assert.equal(res.perAgent.gemini.files, 2);
  store.close();
});

test('OpenCode: đọc số đếm từ cơ sở dữ liệu, không cần nội dung', async () => {
  const dir = tempDir();
  const file = join(dir, 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec('create table message (id text primary key, session_id text, time_created integer, data text)');
  db.prepare('insert into message values (?,?,?,?)').run('o1', 's1', NOW - HOUR, JSON.stringify({ role: 'assistant', modelID: 'gpt-5', tokens: { input: 10, output: 4, reasoning: 1, cache: { read: 3, write: 2 } } }));
  db.prepare('insert into message values (?,?,?,?)').run('o2', 's1', NOW - HOUR, JSON.stringify({ role: 'user' }));
  db.close();
  const store = await openStore(dir);
  await store.scan(roots({ opencodeDb: file }), NOW);
  await store.scan(roots({ opencodeDb: file }), NOW);
  assert.deepEqual(totals(store), { turns: 1, input: 10, cacheRead: 3, cacheWrite: 2, output: 5 });
  store.close();
});

test('Chỉ mục không chứa nội dung hội thoại', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  store.close();
  assert.equal(readFileSync(join(dir, 'index.db')).includes('NOI-DUNG-BI-MAT'), false);
});

test('Một phiên đổi tài khoản giữa chừng: mỗi lượt về đúng tài khoản lúc chạy', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  writeLines(join(root, 'p', 'ses-1.jsonl'), [
    claudeRow('m0', { timestamp: iso(NOW - 6 * HOUR) }),
    claudeRow('m1', { timestamp: iso(NOW - 4 * HOUR) }),
    claudeRow('m2', { timestamp: iso(NOW - HOUR) }),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  store.saveLaunches({
    launches: [
      { session: 'ses-1', fromTs: NOW - 5 * HOUR, account: 'acc-A' },
      { session: 'ses-1', fromTs: NOW - 2 * HOUR, account: 'acc-B' },
    ],
    dirs: [],
  });
  const by = Object.fromEntries(store.query(0, NOW).map((r) => [r.account, r.turns]));
  assert.deepEqual(by, { '': 1, 'acc-A': 1, 'acc-B': 1 });
  store.close();
});

const limit = (over) => ({ agent: 'codex', account: '', pool: '', windowMinutes: 300, usedPct: 10, resetsAt: NOW + HOUR, readAt: NOW - HOUR, status: 'measured', source: 'x', ...over });

test('Hạn mức: số mới thay số cũ, số quá giờ đặt lại không được dùng', () => {
  const merged = S.mergeLimits(
    [
      limit({ usedPct: 18, readAt: NOW - 1000 }),
      limit({ usedPct: 11 }),
      limit({ windowMinutes: 10080, usedPct: 99, resetsAt: NOW - 1000 }),
      limit({ account: 'b', usedPct: 40, resetsAt: null, readAt: NOW - 6 * HOUR }),
    ],
    NOW
  );
  assert.deepEqual(merged.map((l) => l.usedPct), [18, null, null]);
  assert.match(merged[1].reason, /đặt lại/);
  assert.equal(S.tightestLimit(merged).usedPct, 18);
  assert.equal(S.tightestLimit([merged[1]]), null);
});

function makeMonitor(dir, over = {}) {
  return S.SystemMonitor.create({
    dataDir: join(dir, 'data'),
    home: join(dir, 'home'),
    orcaDir: join(dir, 'orca'),
    now: () => NOW,
    ...over,
  });
}
const noInput = { providers: [], proxySteps: [] };

test('Ảnh chụp: gộp theo từng chiều, thiếu giá thì chi phí để trống, hồ sơ Claude ghi rõ gộp chung', async () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'orca', 'claude-profiles', 'ho-so-1'), { recursive: true });
  mkdirSync(join(dir, 'orca', 'claude-profiles', 'ho-so-2'), { recursive: true });
  const million = { input_tokens: 1e6, cache_read_input_tokens: 1e6, cache_creation_input_tokens: 2e6, cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 1e6 }, output_tokens: 1e6 };
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [
    claudeRow('m1', { usage: million }),
    claudeRow('m2', { timestamp: iso(NOW - 72 * HOUR), model: 'model-la' }),
  ]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const today = mon.snapshot('today', noInput);
  assert.equal(today.totals.turns, 1);
  assert.equal(today.totals.costUsd, 37.2);
  assert.match(today.groups.account[0].label, /Gộp chung 2 hồ sơ/);
  assert.equal(today.groups.bot[0].label, 'lead');
  assert.equal(today.groups.workspace[0].label, 'C:\\Users\\nguoi-dung\\.orca\\bots\\lead');
  const week = mon.snapshot('7d', noInput);
  assert.equal(week.totals.turns, 2);
  assert.equal(week.totals.unpricedTurns, 1);
  assert.equal(week.groups.model.find((m) => m.label === 'model-la').costUsd, null);
  assert.equal(week.tightest, null);
  const src = Object.fromEntries(week.sources.map((s) => [s.id, s]));
  assert.equal(src.claude.usage.status, 'measured');
  assert.deepEqual(src.claude.limits, { status: 'unavailable', reason: 'Chưa lấy được, chờ duyệt nguồn' });
  assert.equal(src.codex.usage.status, 'unavailable');
  assert.match(src.gemini.limits.reason, /không ghi hạn mức/);
  assert.equal(JSON.stringify(week).includes('BI-MAT'), false);
  await mon.dispose();
});

test('Thêm nguồn hạn mức và tài khoản không phải sửa bộ đọc', async () => {
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  const good = {
    id: 'thu',
    collect: async () => ({
      limits: [limit({ agent: 'claude', account: 'acc-A', usedPct: 88 })],
      launches: { launches: [{ session: 'ses-1', fromTs: 0, account: 'acc-A' }], dirs: [] },
    }),
  };
  const bad = { id: 'hong', collect: async () => { throw new Error('x'); } };
  const mon = await makeMonitor(dir, { sources: [bad, good] });
  await mon.refresh();
  const snap = mon.snapshot('today', noInput);
  assert.equal(snap.tightest.usedPct, 88);
  assert.equal(snap.accounts[0].usage.turns, 1);
  assert.equal(snap.accounts[0].limits.length, 1);
  await mon.dispose();
});

test('Lượt đi qua proxy không tính hai lần', async () => {
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const step = { source: 'proxy', client: 'A', sessionId: 'px', providerId: 'pa', createdAtMs: NOW - HOUR + 5000, modelId: 'claude-opus-5-6', inputTokens: 310, cacheReadTokens: 1000, outputTokens: 50, totalTokens: 1360, costUsd: 0.01 };
  const snap = mon.snapshot('today', { providers: [{ id: 'pa', name: 'Khoá A' }], proxySteps: [step, { ...step, outputTokens: 77 }] });
  assert.deepEqual(Object.fromEntries(snap.groups.agent.map((a) => [a.key, a.turns])), { claude: 1, api: 1 });
  assert.equal(snap.apiTotals.turns, 1);
  await mon.dispose();
});

async function load(entry, name) {
  const outfile = join(work, name);
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'error',
    banner: { js: "import { createRequire as __c } from 'node:module';\nconst require = __c(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}

function mockOrca() {
  const handlers = new Map();
  const bars = [];
  const posts = [];
  return {
    handlers,
    bars,
    posts,
    api: {
      api: { major: 1, minor: 0 },
      host: {
        has: () => true,
        call: async (method, params) => {
          if (method === 'statusBar.update') bars.push(params);
          if (method === 'agent.listSessions') return { sessions: [{ id: 'orca-ses-1', title: 'BI-MAT-TIEU-DE', agent: 'copilot', tokenCount: 1234 }] };
          return {};
        },
      },
      commands: { register: () => ({ dispose() {} }) },
      panels: {
        handle: (name, fn) => {
          handlers.set(name, fn);
          return { dispose() {} };
        },
        post: (event) => posts.push(event),
      },
      log() {},
    },
  };
}

test('Worker: trả số toàn máy, thanh trạng thái hiện hạn mức sát nhất, không lộ nội dung phiên', async () => {
  const W = await load('src/orca/worker.ts', 'worker.mjs');
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  const brain = join(dir, 'home', '.gemini', 'antigravity', 'brain', 'conv-1', '.system_generated', 'logs');
  writeLines(join(brain, 'transcript.jsonl'), [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(NOW - HOUR), content: '<USER_REQUEST>BI-MAT-CAU-HOI</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'ERROR', created_at: iso(NOW - HOUR + 5000), content: 'BI-MAT-TRA-LOI', error: 'BI-MAT-LOI', model: 'gemini-3-pro', input_tokens: 5, cache_read_tokens: 0, output_tokens: 6 },
  ]);
  const mock = mockOrca();
  const rt = await W.createOrcaWorkerRuntime(mock.api, {
    dataDir: join(dir, 'data'),
    geminiDir: join(dir, 'home', '.gemini'),
    extraTranscriptDirs: [join(dir, 'home', '.gemini', 'antigravity', 'brain')],
    nowFn: () => NOW,
    system: {
      home: join(dir, 'home'),
      orcaDir: join(dir, 'orca'),
      sources: [{ id: 'thu', collect: async () => ({ limits: [limit({ usedPct: 83 })] }) }],
    },
  });
  try {
    await rt.system.refresh();
    await rt.updateStatusBar();
    assert.equal(mock.bars.at(-1).text, 'Codex 5h 83%');
    assert.equal(mock.bars.at(-1).tone, 'warning');
    const { system } = await mock.handlers.get('ql_get_system')({ range: 'today' });
    assert.equal(system.groups.agent.find((a) => a.key === 'claude').turns, 1);
    assert.match(system.sources.find((s) => s.id === 'copilot').usage.reason, /1\.234 token/);
    const { dashboard } = await mock.handlers.get('ql_get_dashboard')({ range: '30d' });
    assert.equal(dashboard.orcaSessions[0].title, 'Phiên orca-ses');
    for (const out of [system, dashboard]) assert.equal(/BI-MAT/.test(JSON.stringify(out)), false);
  } finally {
    await rt.dispose();
  }
});

test('Worker: không mở được kho số liệu thì báo lỗi, phần cũ vẫn chạy', async () => {
  const W = await load('src/orca/worker.ts', 'worker2.mjs');
  const dir = tempDir();
  const mock = mockOrca();
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'data'), geminiDir: join(dir, 'g'), nowFn: () => NOW });
  await assert.rejects(mock.handlers.get('ql_get_system')({}), /kho số liệu/);
  assert.ok((await mock.handlers.get('ql_get_dashboard')({})).dashboard);
  await rt.dispose();
});

test('Màn hình: số thiếu hiện lý do chứ không hiện 0, chi phí quy đổi ghi rõ không phải tiền bị trừ', async () => {
  const V = await load('src/ui/system-view.ts', 'view.mjs');
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [
    claudeRow('m1', { model: 'model-la', cwd: 'C:\\<img src=x>' }),
    claudeRow('m2', { timestamp: iso(NOW - 30 * HOUR), sessionId: 'ses-2' }),
  ]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const view = (range, dim) =>
    V.renderSystemTab(
      { snapshot: mon.snapshot(range, noInput), error: '', range, dim, warnPct: 75, criticalPct: 90 },
      { esc: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), tokens: String, money: (n) => `$${n}` }
    );
  const today = view('today', 'workspace');
  assert.match(today, /chưa có giá/);
  assert.match(today, /Gói thuê bao không bị trừ số tiền này/);
  assert.match(today, /chờ duyệt nguồn/);
  assert.match(today, /&lt;img src=x&gt;/);
  assert.equal(today.includes('<img'), false);
  assert.equal(today.includes('Token theo ngày'), false);
  assert.match(view('7d', 'agent'), /Token theo ngày/);
  await mon.dispose();
});
