import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { parse } from './mini-dom.mjs';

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
  assert.deepEqual(src.claude.limits, { status: 'unavailable', reason: 'Chưa lấy được: không thấy tệp hạn mức của Orca' });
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

function mockOrca(settings = {}) {
  const calls = [];
  const logs = [];
  const handlers = new Map();
  const bars = [];
  const posts = [];
  return {
    calls,
    logs,
    handlers,
    bars,
    posts,
    api: {
      api: { major: 1, minor: 0 },
      host: {
        has: () => true,
        call: async (method, params) => {
          calls.push(method);
          if (method === 'settings.get') return { settings };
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
      log: (m) => logs.push(m),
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
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [
    claudeRow('m1', { model: 'model-la', cwd: 'C:\\<img src=x>' }),
    claudeRow('m2', { timestamp: iso(NOW - 30 * HOUR), sessionId: 'ses-2' }),
  ]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const today = await statsHtml('view.mjs', mon.usage({ range: 'today', agent: '' }, noInput), { rank: 'folders' });
  assert.match(today, /chưa có giá/);
  assert.match(today, /gói thuê bao không bị trừ số tiền này/);
  assert.match(today, /&lt;img src=x&gt;/);
  assert.equal(today.includes('<img'), false);
  assert.match(today, /theo giờ/);
  assert.match(await statsHtml('view.mjs', mon.usage({ range: '7d', agent: '' }, noInput)), /theo ngày/);
  await mon.dispose();
});

test('Một tệp đọc lỗi: các tệp khác vẫn được tính, cuối lượt ghi một dòng log', async () => {
  const dir = tempDir();
  const root = join(dir, 'home', '.claude', 'projects', 'p');
  writeLines(join(root, 'hong.jsonl'), [claudeRow('m1')]);
  writeLines(join(root, 'tot.jsonl'), [claudeRow('m2', { sessionId: 'ses-2' })]);
  const logs = [];
  const mon = await makeMonitor(dir, { log: (m) => logs.push(m) });
  const { openSync } = fs;
  fs.openSync = (path, ...rest) => {
    if (String(path).endsWith('hong.jsonl')) throw Object.assign(new Error('bận'), { code: 'EBUSY' });
    return openSync(path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await mon.refresh();
  } finally {
    fs.openSync = openSync;
    syncBuiltinESMExports();
  }
  assert.equal(mon.snapshot('today', noInput).totals.turns, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /1 tệp/);
  await mon.refresh();
  assert.equal(mon.snapshot('today', noInput).totals.turns, 2);
  assert.equal(logs.length, 1);
  await mon.dispose();
});

test('Trạng thái đọc dở bị hỏng: tệp được đọc lại, lượt quét không dừng', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  const file = join(root, 'a.jsonl');
  writeLines(file, [claudeRow('m1')]);
  let store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  store.close();
  const db = new DatabaseSync(join(dir, 'index.db'));
  db.exec("update files set state = '{hong'");
  db.close();
  appendFileSync(file, JSON.stringify(claudeRow('m2')) + '\n');
  store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 2);
  store.close();
});

test('Chỉ mục hỏng: worker vẫn khởi động, bảng cũ và thanh trạng thái vẫn chạy', async () => {
  const W = await load('src/orca/worker.ts', 'worker3.mjs');
  for (const kind of ['bảng sai cột', 'tệp rác']) {
    const dir = tempDir();
    mkdirSync(join(dir, 'data'), { recursive: true });
    const index = join(dir, 'data', 'system-index.db');
    if (kind === 'tệp rác') writeFileSync(index, 'khong phai co so du lieu '.repeat(200));
    else {
      const db = new DatabaseSync(index);
      db.exec('create table launches (x)');
      db.close();
    }
    const mock = mockOrca();
    const rt = await W.createOrcaWorkerRuntime(mock.api, {
      dataDir: join(dir, 'data'),
      geminiDir: join(dir, 'g'),
      nowFn: () => NOW,
      system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca') },
    });
    assert.ok((await mock.handlers.get('ql_get_dashboard')({})).dashboard, kind);
    assert.equal(mock.bars.at(-1).text, 'API: +Attach', kind);
    assert.ok(mock.logs.some((l) => /system/.test(l)), kind);
    await rt.dispose();
  }
});

test('Ngân sách API: không có số chi tiêu và proxy tắt thì báo không lấy được, không hiện 0%', async () => {
  const dir = tempDir();
  const mon = await makeMonitor(dir);
  const key = (over = {}) => ({ id: 'pa', name: 'Khoá A', enabled: true, monthlyBudgetUsd: 10, sync: {}, proxyStats: { costMonthUsd: 0 }, ...over });
  const read = (provider, proxyRunning) =>
    mon.snapshot('today', { ...noInput, providers: [provider], proxyRunning }).accounts.find((a) => a.agent === 'api').limits[0];
  const missing = read(key(), false);
  assert.equal(missing.usedPct, null);
  assert.equal(missing.status, 'unavailable');
  assert.match(missing.reason, /chi tiêu/);
  assert.equal(mon.tightest({ ...noInput, providers: [key()], proxyRunning: false }), null);
  assert.deepEqual([read(key(), true).usedPct, read(key(), true).status], [0, 'estimated']);
  assert.equal(read(key({ proxyStats: { costMonthUsd: 4 } }), false).usedPct, 40);
  assert.deepEqual([read(key({ sync: { usageMonthlyUsd: 0 } }), false).usedPct, read(key({ sync: { usageMonthlyUsd: 0 } }), false).status], [0, 'measured']);
  await mon.dispose();
});

const until = async (ok) => {
  for (let i = 0; i < 400; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail('chờ quá lâu');
};
const settle = () => new Promise((r) => setTimeout(r, 120));

async function tickingWorker(t, name, settings, limits) {
  const W = await load('src/orca/worker.ts', name);
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [claudeRow('m1')]);
  const mock = mockOrca(settings);
  const clock = { now: NOW };
  let scans = 0;
  t.mock.timers.enable({ apis: ['setInterval'] });
  const rt = await W.createOrcaWorkerRuntime(mock.api, {
    dataDir: join(dir, 'data'),
    geminiDir: join(dir, 'g'),
    nowFn: () => clock.now,
    system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca'), sources: [{ id: 'thu', collect: async () => (scans++, { limits }) }] },
  });
  return { rt, mock, clock, scans: () => scans, lastScan: () => rt.system.snapshot('today', noInput).lastScan };
}

test('Nhịp nền: quét lần đầu sau một phút, chỉ gửi thanh trạng thái khi đổi, không dựng lại bảng cũ', async (t) => {
  const w = await tickingWorker(t, 'worker4.mjs', {}, [limit({ usedPct: 83, resetsAt: NOW + 10 * 60_000 })]);
  await settle();
  t.mock.timers.tick(59_000);
  await settle();
  assert.equal(w.scans(), 0);
  const rebuilt = () => w.mock.calls.filter((c) => c === 'agent.listSessions').length;
  const before = rebuilt();
  t.mock.timers.tick(1_000);
  await until(() => w.mock.bars.at(-1).text === 'Codex 5h 83%');
  assert.equal(w.scans(), 1);
  const sent = w.mock.bars.length;
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(w.mock.bars.length, sent);
  w.clock.now = NOW + 11 * 60_000;
  t.mock.timers.tick(60_000);
  await until(() => w.mock.bars.at(-1).text === 'API: +Attach');
  assert.equal(w.scans(), 1);
  assert.equal(w.mock.bars.length, sent + 1);
  assert.equal(rebuilt(), before);
  t.mock.timers.tick(180_000);
  await until(() => w.scans() === 2);
  await w.rt.dispose();
});

test('Chu kỳ quét đặt 0 thì không quét và màn hình nói rõ là đã tắt', async (t) => {
  const w = await tickingWorker(t, 'worker5.mjs', { systemScanIntervalSec: 0 }, []);
  t.mock.timers.tick(1_800_000);
  await settle();
  assert.equal(w.scans(), 0);
  assert.equal(w.lastScan(), null);
  const { system } = await w.mock.handlers.get('ql_get_system')({});
  assert.match(system.sources.find((s) => s.id === 'claude').usage.reason, /tắt/);
  await w.mock.handlers.get('ql_save_settings')({ systemScanIntervalSec: 300 });
  t.mock.timers.tick(60_000);
  await until(() => w.scans() === 1);
  await w.rt.dispose();
});

test('Chỉ báo thay đổi khi có lượt hoặc hạn mức mới', async () => {
  const dir = tempDir();
  const file = join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl');
  writeLines(file, [claudeRow('m1')]);
  const mon = await makeMonitor(dir);
  assert.equal(await mon.refresh(), true);
  appendFileSync(file, JSON.stringify({ type: 'user', timestamp: iso(NOW) }) + '\n');
  assert.equal(await mon.refresh(), false);
  appendFileSync(file, JSON.stringify(claudeRow('m2')) + '\n');
  assert.equal(await mon.refresh(), true);
  assert.equal(mon.snapshot('today', noInput).totals.turns, 2);
  await mon.dispose();
});

test('Không đi theo symlink tới tệp ngoài thư mục nhật ký', async (t) => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  mkdirSync(root, { recursive: true });
  writeLines(join(dir, 'ngoai.jsonl'), [claudeRow('m1')]);
  try {
    symlinkSync(join(dir, 'ngoai.jsonl'), join(root, 'a.jsonl'), 'file');
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    t.skip('Máy không cho tạo symlink');
    return;
  }
  const store = await openStore(dir);
  const res = await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 0);
  assert.equal(res.files, 0);
  store.close();
});

test('Dòng quá 32 MB chỉ bị bỏ một lần, phần sau vẫn đọc đúng', async () => {
  const dir = tempDir();
  const root = join(dir, 'projects');
  const file = join(root, 'a.jsonl');
  mkdirSync(root, { recursive: true });
  writeFileSync(file, `${JSON.stringify(claudeRow('m1'))}\n{"pad":"${'x'.repeat(33 * 1024 * 1024)}`);
  const store = await openStore(dir);
  await store.scan(roots({ claude: [root] }), NOW);
  appendFileSync(file, 'x'.repeat(1000));
  const more = await store.scan(roots({ claude: [root] }), NOW);
  assert.ok(more.bytes <= 1000, `đọc lại ${more.bytes} byte`);
  appendFileSync(file, `"}\n${JSON.stringify(claudeRow('m2'))}\n`);
  await store.scan(roots({ claude: [root] }), NOW);
  assert.equal(totals(store).turns, 2);
  store.close();
});

test('Bản ghi quá hiện tại 5 phút bị bỏ, phần trăm được kẹp trong 0 tới 100', async () => {
  const dir = tempDir();
  const root = join(dir, 'sessions');
  const limits = (pct) => ({ primary: { used_percent: pct, window_minutes: 300, resets_at: NOW / 1000 + 3600 }, secondary: { used_percent: -4, window_minutes: 10080 } });
  writeLines(join(root, 'a.jsonl'), [
    codexMeta('cx'),
    codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10), limits(250), NOW + 4 * 60_000),
    codexCount(codexTotal(200, 0, 20), codexTotal(100, 0, 10), limits(7), NOW + 6 * 60_000),
  ]);
  const store = await openStore(dir);
  await store.scan(roots({ codex: [root] }), NOW);
  assert.equal(totals(store).turns, 1);
  assert.deepEqual(store.codexLimits().map((l) => l.usedPct).sort((a, b) => a - b), [0, 100]);
  store.close();
});

test('Chuỗi quá dài bị cắt, nhóm model và bot có trần số dòng, tên agent lạ không phá nhãn', async () => {
  const dir = tempDir();
  const rows = Array.from({ length: 45 }, (_, i) =>
    claudeRow(`m${i}`, { model: `model-${i}`, sessionId: `ses-${i}`, cwd: `C:\\.orca\\bots\\bot-${i}` })
  );
  rows.push(claudeRow('dai', { model: 'm'.repeat(5000), sessionId: 's'.repeat(5000), cwd: `C:\\${'d'.repeat(5000)}`, usage: { output_tokens: 9e6 } }));
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'a.jsonl'), rows);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const snap = mon.snapshot('today', { ...noInput, orcaSessions: [{ agent: 'constructor', totalTokens: 5 }] });
  assert.equal(snap.totals.turns, 46);
  assert.equal(snap.groups.model[0].key.length, 200);
  assert.equal(snap.groups.session[0].key.length, 200);
  assert.equal(snap.groups.workspace[0].label.length, 1024);
  assert.deepEqual([snap.groups.model.length, snap.groups.bot.length], [40, 40]);
  assert.deepEqual([snap.hidden.model, snap.hidden.bot, snap.hidden.agent], [6, 6, 0]);
  assert.equal(snap.sources.find((s) => s.id === 'constructor').label, 'constructor');
  await mon.dispose();
});

test('OpenCode: mở chỉ đọc kèm query_only, và chỉ báo đổi khi có lượt mới', async (t) => {
  const dir = tempDir();
  const share = join(dir, 'home', '.local', 'share', 'opencode');
  mkdirSync(share, { recursive: true });
  const db = new DatabaseSync(join(share, 'opencode.db'));
  db.exec('create table message (id text primary key, session_id text, time_created integer, data text)');
  const add = (id) =>
    db.prepare('insert into message values (?,?,?,?)').run(id, 'oc-1', NOW - HOUR, JSON.stringify({ role: 'assistant', modelID: 'gpt-x', tokens: { input: 1, output: 2, cache: { read: 0, write: 0 } } }));
  add('o1');
  const seen = [];
  const isOpenCode = (d) => String(d.location()).endsWith('opencode.db');
  const { exec, prepare } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (isOpenCode(this)) seen.push(sql);
    return exec.call(this, sql);
  });
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    if (isOpenCode(this)) seen.push('prepare');
    return prepare.call(this, sql);
  });
  const mon = await makeMonitor(dir);
  await mon.refresh();
  assert.match(seen[0], /query_only\s*=\s*1/);
  assert.equal(await mon.refresh(), false);
  add('o2');
  assert.equal(await mon.refresh(), true);
  assert.equal(mon.snapshot('today', noInput).totals.turns, 2);
  db.close();
  await mon.dispose();
});

test('Không đọc thư mục background-run-usage của Orca', async () => {
  const dir = tempDir();
  writeLines(join(dir, 'orca', 'background-run-usage', 'claude', 'a.jsonl'), [claudeRow('m1')]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  assert.equal(mon.snapshot('today', noInput).totals.turns, 0);
  await mon.dispose();
});

test('Màn hình ghi số lượt chưa có giá ở từng dòng và hạn mức Codex là của tài khoản chạy gần nhất', async () => {
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'a.jsonl'), [claudeRow('m1'), claudeRow('m2', { model: 'model-la' })]);
  writeLines(join(dir, 'home', '.codex', 'sessions', 'a.jsonl'), [
    codexMeta('cx'),
    codexCount(codexTotal(100, 0, 10), codexTotal(100, 0, 10), { primary: { used_percent: 40, window_minutes: 300, resets_at: NOW / 1000 + 3600 } }),
  ]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const snap = mon.snapshot('today', noInput);
  assert.match(snap.tightest.label, /chạy gần nhất/);
  assert.match(snap.accounts.find((a) => a.agent === 'codex').note, /chạy gần nhất/);
  const html = await statsHtml('view2.mjs', mon.usage({ range: 'today', agent: 'claude' }, noInput));
  assert.match(html, /thiếu 1 lượt chưa có giá/);
  await mon.dispose();
});

const RANGES = ['today', '7d', '14d', '30d', 'all'];
const pick = (u) => ({ turns: u.turns, tokens: u.tokens, costUsd: u.costUsd === null ? null : +u.costUsd.toFixed(4) });
const sumOf = (rows) =>
  pick(
    rows.reduce(
      (a, r) => ({ turns: a.turns + r.turns, tokens: a.tokens + r.tokens, costUsd: r.costUsd === null ? a.costUsd : (a.costUsd ?? 0) + r.costUsd }),
      { turns: 0, tokens: 0, costUsd: null }
    )
  );
const proxyStep = (over = {}) => ({
  id: 'px-1', source: 'proxy', client: 'A', sessionId: 'px', providerId: 'pa', createdAtMs: NOW - 2 * HOUR, createdAt: iso(NOW - 2 * HOUR), modelId: 'claude-opus-5-6',
  inputTokens: 500, cacheReadTokens: 0, outputTokens: 77, totalTokens: 577, costUsd: 0.01, cacheSavingsUsd: 0, ...over,
});

function wholeMachine(dir) {
  const DAY = 24 * HOUR;
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl'), [
    claudeRow('m1'),
    claudeRow('m2', { timestamp: iso(NOW - 3 * DAY), sessionId: 'ses-2' }),
    claudeRow('m3', { timestamp: iso(NOW - 10 * DAY), sessionId: 'ses-3' }),
    claudeRow('m4', { timestamp: iso(NOW - 20 * DAY), sessionId: 'ses-4', model: 'model-la' }),
    claudeRow('m5', { timestamp: iso(NOW - 30.6 * DAY), sessionId: 'ses-5' }),
  ]);
  const home = join(dir, 'home', '.codex', 'sessions');
  writeLines(join(home, 'a.jsonl'), [
    codexMeta('cx-1'),
    codexTurn('gpt-6.3-astra'),
    codexCount(codexTotal(100, 40, 10), codexTotal(100, 40, 10), { primary: { used_percent: 40, window_minutes: 300, resets_at: NOW / 1000 + 3600 } }, NOW - 10 * 60_000),
  ]);
  writeLines(join(dir, 'home', '.gemini', 'antigravity', 'brain', 'conv-1', '.system_generated', 'logs', 'transcript.jsonl'), [
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: iso(NOW - 5 * DAY), model: 'gemini-4-neon-high', input_tokens: 100, cache_read_tokens: 20, output_tokens: 5 },
  ]);
}
const withProxy = { providers: [{ id: 'pa', name: 'Khoá A' }], proxySteps: [proxyStep()] };

test('Khớp nhau: cùng khoảng thời gian thì token, lượt và chi phí ở mọi tab bằng nhau', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const turns = {};
  for (const range of RANGES) {
    const board = mon.usage({ range, agent: '' }, withProxy);
    turns[range] = board.totals.turns;
    const want = pick(board.totals);
    assert.deepEqual(sumOf(board.series), want, `${range}: biểu đồ`);
    assert.deepEqual(sumOf(board.models), want, `${range}: model`);
    assert.deepEqual(sumOf(board.sessions), want, `${range}: phiên`);
    assert.deepEqual(sumOf(board.turns.map((t) => ({ ...t, turns: 1 }))), want, `${range}: từng lượt`);
    if (['today', '7d', '30d'].includes(range)) {
      const snap = mon.snapshot(range, withProxy);
      assert.deepEqual(pick(snap.totals), want, `${range}: toàn máy`);
      assert.deepEqual(sumOf(snap.groups.agent), want, `${range}: chia theo agent`);
    }
    const parts = board.agents.map((a) => mon.usage({ range, agent: a.id }, withProxy).totals);
    assert.deepEqual(sumOf(parts), want, `${range}: cộng các agent`);
    assert.deepEqual(pick(board.overview.today), pick(mon.usage({ range: 'today', agent: '' }, withProxy).totals));
    assert.deepEqual(pick(board.overview.week), pick(mon.usage({ range: '7d', agent: '' }, withProxy).totals));
  }
  assert.deepEqual(turns, { today: 3, '7d': 5, '14d': 6, '30d': 7, all: 8 });
  const all = mon.usage({ range: 'all', agent: '' }, withProxy);
  assert.deepEqual(sumOf(all.heat.cells), pick(all.totals));
  assert.equal(all.heat.days.length, 32);
  await mon.dispose();
});

test('Biểu đồ hôm nay chia theo giờ, các khoảng khác có đủ ngày kể cả ngày không dùng', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const today = mon.usage({ range: 'today', agent: '' }, withProxy);
  assert.equal(today.keys.length, 13);
  assert.deepEqual(today.series.map((s) => [s.key.slice(11), s.agent]).sort(), [['10:00', 'api'], ['11:00', 'claude'], ['11:00', 'codex']]);
  const month = mon.usage({ range: '30d', agent: '' }, withProxy);
  assert.equal(month.keys.length, 31);
  assert.ok(month.series.every((s) => month.keys.includes(s.key)));
  await mon.dispose();
});

test('Phiên mới nhất là của cả máy, ghi rõ agent, kèm lượt cuối; lọc agent không đổi tab Giám sát', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: '7d', agent: 'antigravity' }, withProxy);
  assert.equal(board.totals.turns, 1);
  assert.deepEqual(board.models.map((m) => m.key), ['gemini-4-neon-high']);
  assert.deepEqual([...new Set(board.turns.map((t) => t.agent))], ['antigravity']);
  assert.equal(sumOf(board.heat.cells).turns, 1);
  const { latest } = board.overview;
  assert.deepEqual([latest.agent, latest.label, latest.session, latest.turn.model], ['codex', 'Codex', 'cx-1', 'gpt-6.3-astra']);
  assert.deepEqual([latest.turn.input, latest.turn.cacheRead, latest.turn.output, latest.usage.turns], [60, 40, 10, 1]);
  assert.equal(board.overview.today.turns, 3);
  const early = mon.usage({ range: '7d', agent: '' }, { ...withProxy, proxySteps: [proxyStep({ createdAtMs: NOW - 60_000 })] });
  assert.deepEqual([early.overview.latest.agent, early.overview.latest.label], ['api', 'API gắn khoá']);
  await mon.dispose();
});

test('Danh sách lượt: mới nhất trước, có trần, gắn cờ theo số đo được, không lộ nội dung', async () => {
  const dir = tempDir();
  writeLines(
    join(dir, 'home', '.claude', 'projects', 'p', 'a.jsonl'),
    Array.from({ length: 200 }, (_, i) => claudeRow(`m${i}`, { timestamp: iso(NOW - HOUR - i * 1000), usage: i === 0 ? { input_tokens: 990_000, cache_read_input_tokens: 0 } : {} }))
  );
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: 'today', agent: '' }, noInput);
  assert.equal(board.turns.length, 150);
  assert.equal(board.totals.turns, 200);
  assert.ok(board.turns.every((t, i) => i === 0 || t.ts <= board.turns[i - 1].ts));
  assert.deepEqual(board.turns[0].flags, ['LOW_CACHE', 'HIGH_CONTEXT', 'HIGH_COST']);
  assert.equal(JSON.stringify(board).includes('BI-MAT'), false);
  await mon.dispose();
});

test('Hạn mức theo nhóm: Codex đo thật, Claude ghi lý do và không có phần trăm', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const by = Object.fromEntries(mon.usage({ range: '7d', agent: '' }, withProxy).overview.limits.map((g) => [g.agent, g]));
  assert.deepEqual([by.codex.limits[0].usedPct, by.codex.limits[0].status], [40, 'measured']);
  assert.deepEqual(by.claude.limits, []);
  assert.match(by.claude.reason, /không thấy tệp hạn mức/);
  assert.ok(by.antigravity && by.agy && by.gemini && by.opencode);
  await mon.dispose();
});

test('Dừng worker: đóng chỉ mục lỗi thì proxy vẫn phải dừng', async () => {
  const W = await load('src/orca/worker.ts', 'worker6.mjs');
  const dir = tempDir();
  const mock = mockOrca();
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'data'), geminiDir: join(dir, 'g'), nowFn: () => NOW, system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca') } });
  let stopped = 0;
  const stop = rt.proxy.stop.bind(rt.proxy);
  rt.proxy.stop = async () => (stopped++, stop());
  const close = rt.system.store.close.bind(rt.system.store);
  rt.system.store.close = () => {
    close();
    throw new Error('SQLITE_BUSY');
  };
  await rt.dispose();
  assert.equal(stopped, 1);
  assert.ok(mock.logs.some((l) => /SQLITE_BUSY/.test(l)));
});

test('Ngân sách API: có lượt proxy nhưng model chưa có giá thì không hiện 0%', async () => {
  const W = await load('src/orca/worker.ts', 'worker7.mjs');
  const dir = tempDir();
  const mon = await makeMonitor(dir);
  const key = (over) => ({ id: 'pa', name: 'Khoá A', enabled: true, monthlyBudgetUsd: 10, sync: {}, proxyStats: { requestsToday: 3, costTodayUsd: 0, costMonthUsd: 0, unpricedMonth: 3, ...over } });
  const read = (p) => mon.snapshot('today', { ...noInput, providers: [p], proxyRunning: true }).accounts.find((a) => a.agent === 'api').limits[0];
  assert.deepEqual([read(key()).usedPct, read(key()).status], [null, 'unavailable']);
  assert.match(read(key()).reason, /3 lượt.*chưa có giá/);
  assert.equal(read(key({ costMonthUsd: 4 })).usedPct, 40);
  assert.match(read(key({ costMonthUsd: 4 })).reason, /3 lượt.*chưa có giá/);
  await mon.dispose();
  const mock = mockOrca();
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'w'), geminiDir: join(dir, 'g'), nowFn: () => NOW });
  const { id } = rt.vault.upsertProvider({ name: 'Khoá A', kind: 'custom', baseUrl: 'https://example.com/v1', apiKey: 'khoa-thu', monthlyBudgetUsd: 10 });
  rt.vault.appendProxyStep(proxyStep({ providerId: id, modelId: 'model-la', costUsd: null }));
  assert.equal(rt.vault.toPublicConfigs(1, NOW)[0].proxyStats.unpricedMonth, 1);
  assert.equal(/0%/.test((await rt.updateStatusBar()).text), false);
  await rt.dispose();
});

test('Worker: bảng số và báo cáo xuất ra dùng số toàn máy; nhịp nền không tính bảng số', async (t) => {
  const W = await load('src/orca/worker.ts', 'worker8.mjs');
  const dir = tempDir();
  wholeMachine(dir);
  const mock = mockOrca();
  t.mock.timers.enable({ apis: ['setInterval'] });
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'data'), geminiDir: join(dir, 'g'), nowFn: () => NOW, system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca') } });
  let built = 0;
  const usage = rt.system.usage.bind(rt.system);
  rt.system.usage = (...a) => (built++, usage(...a));
  t.mock.timers.tick(60_000);
  await until(() => rt.system.snapshot('today', noInput).lastScan);
  await settle();
  t.mock.timers.tick(600_000);
  await settle();
  assert.equal(built, 0);
  const { usage: board } = await mock.handlers.get('ql_get_usage')({ range: '7d', agent: '' });
  assert.equal(board.totals.turns, 4);
  assert.equal((await mock.handlers.get('ql_get_usage')({ range: 'la', agent: 5 })).usage.range, '7d');
  const out = async (format) => (await mock.handlers.get('ql_export_report')({ format, range: '7d' })).text;
  assert.match(await out('markdown'), /Claude Code/);
  assert.match(await out('markdown'), /\| 4 \|/);
  assert.equal((await out('csv')).trim().split('\n').length, 5);
  const json = JSON.parse(await out('json'));
  assert.equal(json.usage.totals.turns, 4);
  assert.equal(json.kpis, undefined);
  await rt.dispose();
});

const viewFormat = { esc: (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), tokens: String, money: (n) => (n === null ? '—' : `$${n}`), en: false };

const statsHtml = async (name, board, over = {}) => {
  const V = await load('src/ui/stats-view.ts', name);
  return V.renderStats(board, { metric: 'cost', view: 'total', rank: 'models', sort: 'cost', more: false, source: null, orca: [], ...over }, await uiFormat());
};
const turnsHtml = async (name, board, over = {}) => {
  const V = await load('src/ui/turns-view.ts', name);
  return V.renderTurns(board, { whole: true, model: '', flag: 'ALL', expanded: null, now: NOW, steps: [], logged: [], ...over }, await uiFormat());
};

const monitorHtml = async (name, board, over = {}) => {
  const M = await load('src/ui/monitor-view.ts', name);
  return M.renderMonitor({ board, now: NOW, book: M.numbered(M.readBook(null), board.overview.limits), open: new Set(['silent']), shown: M.contextPick(board, NOW, null, ''), pinned: '', error: '', warnPct: 80, dangerPct: 95, en: false, ...over }, await uiFormat());
};

test('Giám sát: ô thứ tư luôn là số lượt hôm nay, ngữ cảnh là của phiên mới nhất, Claude thiếu số thì ghi lý do chứ không vẽ vạch 0%', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: '7d', agent: '' }, withProxy);
  const html = await monitorHtml('view3.mjs', board);
  assert.match(html, /Lượt hôm nay/);
  assert.equal(html.includes('tok/s'), false);
  assert.match(html, /gpt-6\.3-astra/);
  const quiet = html.slice(html.indexOf('nguồn chưa có số mới'));
  assert.match(quiet, /Claude<\/dt><dd>[^<]*không thấy tệp hạn mức/);
  assert.equal((html.match(/role="meter"/g) || []).length, 1);
  await mon.dispose();
});

test('Thống kê và Chi tiết: có bộ lọc agent, thiếu giá thì ghi rõ, chữ lạ bị vô hiệu', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'xau.jsonl'), [claudeRow('x1', { sessionId: 'xau', cwd: 'C:\\<img src=x>', model: '<b>la</b>' })]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: '30d', agent: '' }, withProxy);
  for (const over of [{}, { metric: 'tokens' }, { view: 'heat' }, { view: 'agents' }, { rank: 'sessions', sort: 'turns' }, { rank: 'folders', more: true }]) {
    const html = await statsHtml('view4.mjs', board, over);
    parse(html);
    assert.match(html, /id="ql-agent-filter"/);
    assert.match(html, /Mọi agent/);
    assert.match(html, /chưa có giá/);
    assert.match(html, /không bị trừ số tiền này/);
    assert.equal(/<img|<b>la/.test(html), false);
    assert.equal(/NaN|undefined/.test(html), false);
  }
  const list = await turnsHtml('view4b.mjs', board);
  parse(list);
  assert.equal((list.match(/<tr class="turn/g) || []).length, board.turns.length);
  assert.equal(/<img|<b>la|NaN|undefined/.test(list), false);
  await mon.dispose();
});

test('Trần ngữ cảnh: Claude 4.6 trở lên là 1M; số đo vượt trần trong bảng thì ghi chưa rõ trần, không vẽ quá 100%', async () => {
  const dir = tempDir();
  const usage = { input_tokens: 9_800, cache_read_input_tokens: 300_000 };
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'a.jsonl'), [
    claudeRow('moi', { model: 'claude-opus-5-6', timestamp: iso(NOW - 2 * HOUR), usage }),
    claudeRow('cu', { model: 'claude-haiku-4-5', timestamp: iso(NOW - HOUR), usage }),
  ]);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: 'today', agent: '' }, noInput);
  assert.deepEqual(board.turns.map((t) => [t.model, t.contextLimit, t.flags.includes('HIGH_CONTEXT')]), [
    ['claude-haiku-4-5', null, false],
    ['claude-opus-5-6', 1_000_000, false],
  ]);
  const html = await monitorHtml('view5.mjs', board);
  assert.match(html, /chưa rõ trần/);
  assert.equal(/\([\d,]+%\)/.test(html), false);
  await mon.dispose();
});

const UUID_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const sec = (ms) => Math.round(ms / 1000);
const reading = (windowMinutes, pct, resetMs, readMs = NOW - 5 * 60_000) => ({ windowMinutes, points: [[sec(readMs) - 900, 1, null], [sec(readMs), pct, resetMs === null ? null : sec(resetMs)]] });
const writeReadings = (dir, body) => {
  mkdirSync(join(dir, 'orca'), { recursive: true });
  writeFileSync(join(dir, 'orca', 'orca-usage-readings.json'), typeof body === 'string' ? body : JSON.stringify({ version: 1, series: body }));
};
const orcaSeries = () => ({
  [`local|claude|${UUID_A}|session`]: reading(300, 81, NOW + HOUR),
  [`local|claude|${UUID_A}|weekly`]: reading(10_080, 14, NOW + 100 * HOUR),
  [`local|claude|${UUID_A}|fableWeekly`]: reading(10_080, 5, NOW + 100 * HOUR),
  [`local|claude|${UUID_B}|weekly`]: reading(10_080, 100, NOW + 50 * HOUR, NOW - 3 * HOUR),
  [`local|antigravity|${UUID_A}|gemini-5h`]: reading(300, 74, NOW + HOUR),
  [`local|antigravity|${UUID_A}|3p-weekly`]: reading(10_080, 0, null),
});
const limitGroups = (mon, agent) => mon.usage({ range: '7d', agent: '' }, noInput).overview.limits.filter((g) => g.agent === agent);

test('Hạn mức Orca: mỗi hồ sơ một nhóm, đúng phần trăm, giờ đặt lại và loại cửa sổ', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  writeReadings(dir, orcaSeries());
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const [a, b] = limitGroups(mon, 'claude');
  assert.deepEqual([a.account, b.account], ['Hồ sơ 11111111', 'Hồ sơ 22222222']);
  assert.deepEqual(a.limits.map((l) => [l.pool, l.windowMinutes, l.usedPct, l.resetsAt, l.readAt, l.status]), [
    ['', 300, 81, NOW + HOUR, NOW - 5 * 60_000, 'measured'],
    ['', 10_080, 14, NOW + 100 * HOUR, NOW - 5 * 60_000, 'measured'],
    ['Fable', 10_080, 5, NOW + 100 * HOUR, NOW - 5 * 60_000, 'measured'],
  ]);
  assert.deepEqual(limitGroups(mon, 'antigravity')[0].limits.map((l) => [l.pool, l.usedPct]), [['Claude & GPT', 0], ['Gemini', 74]]);
  assert.match(limitGroups(mon, 'agy')[0].reason, /nhóm Antigravity/);
  const best = mon.snapshot('7d', noInput).tightest;
  assert.deepEqual([best.agent, best.usedPct, best.label], ['claude', 81, 'Hồ sơ 11111111']);
  assert.match(await monitorHtml('view6.mjs', mon.usage({ range: '7d', agent: '' }, noInput)), /81%/);
  await mon.dispose();
});

test('Hạn mức Orca: tệp thiếu, hỏng, đổi định dạng hay quá 1 MB thì ghi lý do, phần khác vẫn chạy', async () => {
  const cases = [
    [null, /không thấy/i],
    ['{"version":1,', /không đọc được/i],
    [JSON.stringify({ version: 9, series: {} }), /đổi định dạng/i],
    [JSON.stringify({ version: 1, series: [] }), /đổi định dạng/i],
    [' '.repeat(1_048_577), /lớn hơn 1 MB/i],
  ];
  for (const [body, why] of cases) {
    const dir = tempDir();
    wholeMachine(dir);
    if (body !== null) writeReadings(dir, body);
    const mon = await makeMonitor(dir);
    await mon.refresh();
    const [g] = limitGroups(mon, 'claude');
    assert.deepEqual(g.limits, []);
    assert.match(g.reason, /^Chưa lấy được/);
    assert.match(g.reason, why);
    const board = mon.usage({ range: '7d', agent: '' }, withProxy);
    assert.equal(board.totals.turns, 5);
    assert.match(await monitorHtml('view7.mjs', board), why);
    await mon.dispose();
  }
});

test('Hạn mức Orca: số cũ, qua giờ đặt lại, sai kiểu hay giờ đặt lại vô lý thì không hiện phần trăm; quá 100 thì kẹp', async () => {
  const dir = tempDir();
  writeReadings(dir, {
    [`local|claude|${UUID_A}|session`]: reading(300, 40, NOW - HOUR, NOW - 2 * HOUR),
    [`local|claude|${UUID_A}|weekly`]: reading(10_080, 140, NOW + 100 * HOUR),
    [`local|claude|${UUID_A}|fableWeekly`]: reading(10_080, 20, NOW + 400 * HOUR),
    [`local|claude|${UUID_B}|weekly`]: reading(10_080, 30, NOW + 50 * HOUR, NOW - 30 * HOUR),
    [`local|antigravity|${UUID_A}|gemini-5h`]: { windowMinutes: 300, points: [[sec(NOW), '74', null]] },
    [`local|antigravity|${UUID_A}|gemini-weekly`]: reading(10_080, -3, NOW + HOUR),
    [`may-khac|claude|${UUID_A}|weekly`]: reading(10_080, 99, NOW + HOUR),
    'khoa-la': 5,
  });
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const [a, b] = limitGroups(mon, 'claude');
  assert.deepEqual(a.limits.map((l) => [l.pool, l.usedPct]), [['', null], ['', 100], ['Fable', null]]);
  assert.match(a.limits[0].reason, /qua giờ đặt lại/);
  assert.match(a.limits[2].reason, /giờ đặt lại/);
  assert.deepEqual(b.limits, []);
  assert.match(b.reason, /quá 24 giờ/);
  assert.deepEqual(limitGroups(mon, 'antigravity')[0].limits.map((l) => l.usedPct), [null, 0]);
  await mon.dispose();
});

test('Hạn mức Orca: không lọt email hay trường lạ ra bảng, báo cáo và log', async () => {
  const dir = tempDir();
  const logs = [];
  const secret = 'ai-do@vi-du.test';
  writeReadings(dir, JSON.stringify({
    version: 1,
    email: secret,
    series: {
      [`local|claude|${secret}|session`]: { ...reading(300, 50, NOW + HOUR), organizationName: 'TO-CHUC-MAT' },
      [`local|claude|${UUID_A}|${secret}`]: reading(300, 60, NOW + HOUR),
      [`local|${secret}|${UUID_A}|session`]: reading(300, 70, NOW + HOUR),
    },
  }));
  const mon = await makeMonitor(dir, { log: (m) => logs.push(m) });
  await mon.refresh();
  assert.equal(limitGroups(mon, 'claude').length, 2);
  const all = JSON.stringify([mon.snapshot('7d', noInput), mon.usage({ range: '7d', agent: '' }, noInput), logs]);
  assert.equal(/ai-do|vi-du|TO-CHUC-MAT/.test(all), false);
  await mon.dispose();
});

test('CSV: tên model bắt đầu bằng dấu công thức thì thêm dấu nháy, số giữ nguyên', async () => {
  const R = await load('src/server/report-export.ts', 'csv.mjs');
  assert.deepEqual(['=1+1', '+a', '-a', '@a', '\ta', '=a,b', 'gpt-5', -5, null].map(R.csvCell), ["'=1+1", "'+a", "'-a", "'@a", "'\ta", '"\'=a,b"', 'gpt-5', '-5', '']);
});

test('Worker: đọc số toàn máy lỗi thì báo cáo xuất và tóm tắt quay về bản cũ', async () => {
  const W = await load('src/orca/worker.ts', 'worker9.mjs');
  const dir = tempDir();
  const mock = mockOrca();
  const run = new Map();
  mock.api.commands.register = (id, fn) => (run.set(id, fn), { dispose() {} });
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'data'), geminiDir: join(dir, 'g'), nowFn: () => NOW, system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca') } });
  rt.system.usage = () => {
    throw new Error('SQLITE_CORRUPT');
  };
  const json = JSON.parse((await mock.handlers.get('ql_export_report')({ format: 'json', range: '7d' })).text);
  assert.ok(json.kpis);
  assert.equal(typeof (await run.get('quotalens.summary')()), 'string');
  assert.ok(mock.logs.some((l) => /SQLITE_CORRUPT/.test(l)));
  await rt.dispose();
});

const uiFormat = async (over = {}) => {
  const F = await load('src/ui/format.ts', 'format.mjs');
  return { esc: viewFormat.esc, ...F.numberFormat({ en: false, currency: 'USD', rate: 1, ...over }) };
};
const H = (pool, windowMinutes, usedPct, resetsAt, readAt = NOW - 60_000) => ({
  agent: 'claude', account: 'a', pool, windowMinutes, usedPct, resetsAt, readAt, status: usedPct === null ? 'unavailable' : 'measured', source: 'orca-readings',
});
const G = (id, limits, over = {}) => ({ agent: 'claude', id, label: 'Claude Code', account: `Hồ sơ ${id}`, renewedAt: null, limits, reason: '', ...over });
const boardOf = (groups, over = {}) => ({
  generatedAt: NOW, range: '7d', agent: '', agents: [{ id: 'claude', label: 'Claude Code' }], totals: {}, scanOff: false,
  scanning: { active: false, doneBytes: 0, totalBytes: 0 }, lastScan: { at: NOW - 5_000, ms: 1, bytes: 1, files: 1 },
  ...over,
  overview: {
    today: { turns: 1846, input: 100, cacheRead: 800, cacheWrite: 100, output: 10, tokens: 390_800_000, costUsd: 11_550.48, savedUsd: 1, unpricedTurns: 0, lastTs: NOW },
    week: {}, weekKeys: [], weekSeries: [], weekCache: [], active: [], latest: null, limits: groups, ...over.overview,
  },
});

test('Định dạng số: một kiểu cho tiếng Việt, một kiểu cho tiếng Anh, tiền từ 100 không ghi lẻ', async () => {
  const vi = await uiFormat();
  assert.deepEqual([11_550.48, 130.3, 99.5, 13.05, 0.0469, 0.0012, 0, null].map(vi.money), ['11.550 $', '130 $', '99,50 $', '13,05 $', '0,047 $', '0,0012 $', '0 $', '—']);
  assert.deepEqual([390_770_000, 19_700_000_000, 1_000_000, 999_960, 337_000, 950, 0].map(vi.tokens), ['390,8M', '19,7B', '1M', '1M', '337K', '950', '0']);
  assert.equal(vi.count(1846), '1.846');
  assert.equal(vi.pct(33.72), '33,7%');
  const en = await uiFormat({ en: true });
  assert.deepEqual([en.money(11_550.48), en.money(13.05), en.tokens(390_770_000), en.count(1846), en.pct(33.72)], ['$11,550', '$13.05', '390.8M', '1,846', '33.7%']);
  assert.equal((await uiFormat({ currency: 'VND', rate: 25_000 })).money(2), '50.000 ₫');
});

test('Vạch thời gian: tính từ giờ đặt lại và độ dài cửa sổ, thiếu giờ đặt lại hay đã qua thì không có vạch', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview1.mjs');
  assert.equal(M.elapsedPct(H('', 300, 81, NOW + HOUR), NOW), 80);
  assert.equal(M.elapsedPct(H('', 300, 81, NOW + HOUR), NOW + 30 * 60_000), 90);
  assert.equal(M.elapsedPct(H('', 300, 81, null), NOW), null);
  assert.equal(M.elapsedPct(H('', 300, 81, NOW - 1), NOW), null);
  assert.equal(M.elapsedPct(H('', 300, 0, NOW + 6 * HOUR), NOW), 0);
});

test('Trạng thái tài khoản: sắp hết từ 80%, hết 7 ngày là hết, qua giờ đặt lại thì đổi ngay theo đồng hồ', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview2.mjs');
  const kind = (limits, now = NOW) => M.statusOf(limits, now, 80).kind;
  assert.equal(kind([H('', 300, 79.9, NOW + HOUR)]), 'ok');
  assert.equal(kind([H('', 300, 80, NOW + HOUR)]), 'low');
  const out = [H('', 300, 0, NOW + HOUR), H('', 10_080, 100, NOW + 47 * HOUR)];
  assert.deepEqual([M.statusOf(out, NOW, 80).kind, M.statusOf(out, NOW, 80).until], ['out', NOW + 47 * HOUR]);
  assert.equal(kind(out, NOW + 47 * HOUR), 'renewed');
  assert.equal(kind([H('', 300, 90, NOW + HOUR), H('', 10_080, 20, NOW + 50 * HOUR)], NOW + HOUR), 'ok');
  assert.equal(kind([H('', 300, null, null)]), 'none');
});

test('Thứ tự tài khoản: đang dùng đứng đầu, dùng được, sắp hết, rồi hết theo giờ hồi; Antigravity tách hai nhóm', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview3.mjs');
  const groups = [
    G('het-sau', [H('', 10_080, 100, NOW + 90 * HOUR)]),
    G('sap', [H('', 300, 85, NOW + HOUR)]),
    G('dung', [H('', 300, 95, NOW + HOUR, NOW - 1_000)]),
    G('het-truoc', [H('', 10_080, 100, NOW + 40 * HOUR)]),
    G('duoc', [H('', 300, 10, NOW + HOUR), H('Fable', 10_080, 100, NOW + HOUR)]),
    G('agy', [H('Gemini', 300, 96, NOW + HOUR), H('Claude & GPT', 300, 0, null)], { agent: 'antigravity', label: 'Antigravity' }),
    G('', [], { reason: 'không có gì' }),
  ];
  const board = boardOf(groups, { overview: { latest: { agent: 'claude', label: 'Claude Code', session: 's', usage: {}, turn: { ts: NOW, model: 'claude-opus-5-6', dir: '' } } } });
  const { units, silent } = M.accountUnits(board, NOW, 80);
  assert.deepEqual(units.map((u) => [u.group.id, u.pool]), [['dung', ''], ['agy', 'Claude & GPT'], ['duoc', ''], ['sap', ''], ['agy', 'Gemini'], ['het-truoc', ''], ['het-sau', '']]);
  assert.equal(units[0].active, true);
  assert.equal(units.find((u) => u.group.id === 'duoc').status.kind, 'ok');
  assert.deepEqual(silent.map((g) => g.reason), ['không có gì']);
});

test('Tên tài khoản: số thứ tự không đổi khi có tài khoản mới, tên đặt tối đa 24 ký tự, dữ liệu lưu hỏng thì bỏ qua', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview4.mjs');
  const first = M.numbered(M.readBook(null), [G('bbb', []), G('ccc', []), G('default', [])]);
  const book = M.numbered(first, [G('aaa', []), G('bbb', []), G('ccc', [])]);
  const name = (id) => M.accountName(G(id, []), book, false);
  assert.deepEqual([name('bbb'), name('ccc'), name('aaa'), name('default')], ['Claude 1', 'Claude 2', 'Claude 3', 'Claude mặc định']);
  assert.equal(M.numbered(book, [G('aaa', [])]), book);
  const named = M.renamed(book, 'claude|bbb', `  ${'x'.repeat(40)}  `);
  assert.equal(M.accountName(G('bbb', []), named, false), 'x'.repeat(24));
  assert.equal(M.accountName(G('bbb', []), M.renamed(named, 'claude|bbb', ' '), false), 'Claude 1');
  assert.deepEqual(M.readBook({ order: { claude: 5 }, names: { a: { b: 1 }, 'claude|bbb': 'y'.repeat(99) } }), { order: {}, names: { 'claude|bbb': 'y'.repeat(24) } });
});

test('Giám sát mới: chữ lạ bị vô hiệu ở mọi chỗ, một dòng mỗi cửa sổ, không còn nhãn Đo thật', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview5.mjs');
  const bad = '"><img src=x onerror=1>';
  const latest = { agent: 'claude', label: bad, session: bad, usage: {}, turn: { ts: NOW - 1_000, model: bad, dir: `C:\\${bad}`, input: 10, cacheRead: 300_000, cacheWrite: 5, output: 7, contextLimit: 1_000_000 } };
  const board = boardOf(
    [G(bad, [H('', 300, 81, NOW + 11 * 60_000), H(bad, 10_080, 5, NOW + 50 * HOUR), { ...H('', 10_080, null, null), reason: bad }]), G('b', [H('', 10_080, 100, NOW + 47 * HOUR, NOW - 3 * HOUR)]), G('c', [], { label: bad, reason: bad })],
    { overview: { latest, active: [{ agent: bad, label: bad, session: bad, dir: bad, model: bad, lastTs: NOW - 120_000, turns: [] }] } }
  );
  const book = { order: {}, names: { [`claude|${bad}`]: '<b>x</b>' } };
  const view = { board, now: NOW, book, open: new Set([`claude|${bad}|`, 'silent']), shown: M.contextPick(board, NOW, null, ''), pinned: '', error: '', warnPct: 80, dangerPct: 95, en: false };
  const html = M.renderMonitor(view, await uiFormat());
  assert.equal(/<img|<b>x/.test(html), false);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /hồi sau 11 phút, đã dùng/);
  assert.match(html, /Hết, hồi 11:00 01\/01/);
  assert.match(html, /390,8M/);
  assert.match(html, /11\.550 \$/);
  assert.match(html, /1 nguồn chưa có số mới/);
  assert.equal(/>[^<]*(Đo thật|số ghi lúc)/.test(html), false);
  assert.equal(/NaN|undefined/.test(html), false);
  assert.match(M.renderMonitor({ ...view, board: null }, await uiFormat()), /Đang đọc số liệu/);
  assert.match(M.renderMonitor({ ...view, board: { ...board, lastScan: null } }, await uiFormat()), /Đang đọc số liệu/);
});

test('Dòng đầu: vừa cập nhật, mấy phút trước, và báo rõ khi quá 2 phút không có số mới', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview6.mjs');
  const at = (ago, over = {}) => boardOf([], { lastScan: { at: NOW - ago, ms: 1, bytes: 1, files: 1 }, ...over });
  const text = (b, over = {}) => M.freshness({ board: b, error: '', now: NOW, shownSince: NOW - HOUR, en: false, ...over });
  assert.deepEqual(text(at(20_000)), { text: 'Vừa cập nhật', late: false });
  assert.deepEqual(text(at(90_000)), { text: 'Cập nhật 1 phút trước', late: false });
  assert.equal(text(at(180_000)).late, true);
  assert.match(text(at(180_000)).text, /Chưa có số mới từ 11:57/);
  assert.equal(text(at(180_000), { shownSince: NOW - 5_000 }).late, false);
  assert.match(text(at(180_000, { scanOff: true })).text, /Đã tắt quét/);
  assert.deepEqual(text(null), { text: 'Đang đọc số liệu', late: false });
});

test('Bảng số: có phiên chạy trong 10 phút, cache theo ngày, và tài khoản vừa qua giờ đặt lại', async () => {
  const dir = tempDir();
  writeLines(join(dir, 'home', '.claude', 'projects', 'p', 'a.jsonl'), [
    claudeRow('cu', { sessionId: 'ses-cu', timestamp: iso(NOW - 11 * 60_000) }),
    claudeRow('m1', { sessionId: 'ses-moi', timestamp: iso(NOW - 9 * 60_000) }),
    claudeRow('m2', { sessionId: 'ses-moi', timestamp: iso(NOW - 2 * 60_000), model: 'claude-haiku-5-5' }),
  ]);
  writeReadings(dir, {
    [`local|claude|${UUID_A}|weekly`]: reading(10_080, 100, NOW - HOUR, NOW - 40 * HOUR),
    [`local|claude|${UUID_B}|weekly`]: reading(10_080, 100, NOW - 30 * HOUR, NOW - 40 * HOUR),
  });
  const mon = await makeMonitor(dir);
  const before = mon.usage({ range: '7d', agent: '' }, noInput);
  assert.deepEqual(before.overview.limits.filter((g) => g.agent === 'claude').map((g) => [g.id, g.renewedAt]), [['11111111', NOW - HOUR], ['22222222', null]]);
  assert.equal(before.lastScan, null);
  await mon.refresh();
  const { overview } = mon.usage({ range: '30d', agent: 'codex' }, noInput);
  assert.deepEqual(overview.active.map(({ turns, ...s }) => s), [{ agent: 'claude', label: 'Claude Code', session: 'ses-moi', dir: 'C:\\Users\\nguoi-dung\\.orca\\bots\\lead', model: 'claude-haiku-5-5', lastTs: NOW - 2 * 60_000 }]);
  assert.deepEqual(overview.active[0].turns.map((t) => [t.model, t.ts]), [['claude-haiku-5-5', NOW - 2 * 60_000], ['claude-opus-5-6', NOW - 9 * 60_000]]);
  assert.equal(overview.weekCache.length, overview.weekKeys.length);
  assert.equal(overview.weekCache.at(-1).toFixed(2), '76.34');
  assert.equal(overview.weekCache[0], null);
  await mon.dispose();
});

test('Tự làm mới: có hạn mức ngay khi bật, bảng mở thì quét 15 giây một lần, không quét chồng, bảng đóng thì về nhịp thường', async (t) => {
  const dir = tempDir();
  writeReadings(dir, { [`local|claude|${UUID_A}|session`]: reading(300, 40, NOW + HOUR) });
  let scans = 0;
  let release = null;
  const seen = [];
  t.mock.timers.enable({ apis: ['setInterval'] });
  const mon = await makeMonitor(dir, { sources: [{ id: 'thu', collect: async () => { scans++; if (release === null) await new Promise((r) => (release = r)); return {}; } }] });
  const pct = () => limitGroups(mon, 'claude')[0].limits[0]?.usedPct;
  assert.equal(pct(), 40);
  mon.start((changed) => seen.push(changed));
  mon.watch();
  await until(() => scans === 1);
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(scans, 1);
  release();
  await until(() => seen.includes(true));
  mon.watch();
  t.mock.timers.tick(15_000);
  await until(() => scans === 2);
  await settle();
  seen.length = 0;
  writeReadings(dir, { [`local|claude|${UUID_A}|session`]: reading(300, 41.5, NOW + HOUR) });
  t.mock.timers.tick(5_000);
  await until(() => seen.includes(true));
  assert.equal(pct(), 41.5);
  assert.equal(scans, 2);
  writeReadings(dir, '{"version":1,');
  t.mock.timers.tick(5_000);
  await settle();
  assert.equal(pct(), 41.5);
  t.mock.timers.tick(5_000);
  await settle();
  assert.equal(pct(), undefined);
  await until(() => scans === 3);
  t.mock.timers.tick(45_000);
  await settle();
  const closed = scans;
  t.mock.timers.tick(200_000);
  await settle();
  assert.ok(scans - closed <= 1);
  await mon.dispose();
});

test('Ngữ cảnh phiên: giữ phiên đang hiện tới khi im 2 phút, giữ đúng model khi agent phụ chen vào, bấm chọn thì theo phiên đó', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview7.mjs');
  const turn = (session, model, ago) => ({ id: `${session}${model}${ago}`, agent: 'claude', session, model, dir: '', ts: NOW - ago, input: 1, cacheRead: 2, cacheWrite: 3, output: 4, contextLimit: null });
  const session = (id, turns) => ({ agent: 'claude', label: 'Claude Code', session: id, dir: '', model: turns[0].model, lastTs: turns[0].ts, turns });
  const at = (active) => boardOf([], { overview: { active, latest: { agent: 'claude', label: 'Claude Code', session: active[0].session, usage: {}, turn: active[0].turns[0] } } });
  const shown = (board, now, held, pinned = '') => {
    const p = M.contextPick(board, now, held, pinned);
    return [p.turn.session, p.turn.model];
  };
  const first = M.contextPick(at([session('a', [turn('a', 'opus', 5_000)])]), NOW, null, '');
  assert.deepEqual([first.key, first.turn.model], ['claude|a', 'opus']);
  const both = at([session('b', [turn('b', 'opus', 1_000)]), session('a', [turn('a', 'sonnet', 3_000), turn('a', 'opus', 60_000)])]);
  assert.deepEqual(shown(both, NOW, null), ['b', 'opus']);
  assert.deepEqual(shown(both, NOW, first), ['a', 'opus']);
  assert.deepEqual(shown(both, NOW + 59_000, first), ['a', 'opus']);
  assert.deepEqual(shown(both, NOW + 61_000, first), ['a', 'sonnet']);
  assert.deepEqual(shown(both, NOW + 118_000, first), ['b', 'opus']);
  assert.deepEqual(shown(both, NOW + 300_000, first, 'claude|a'), ['a', 'sonnet']);
  assert.deepEqual(shown(both, NOW, null, 'claude|khong-con'), ['b', 'opus']);
  assert.equal(M.contextPick(boardOf([]), NOW, first, ''), null);
  const html = M.renderMonitor({ board: both, now: NOW, book: M.readBook(null), open: new Set(), shown: M.contextPick(both, NOW, first, 'claude|a'), pinned: 'claude|a', error: '', warnPct: 80, dangerPct: 95, en: false }, await uiFormat());
  assert.match(html, /data-action="pin-session" data-id="claude\|a" aria-pressed="true"/);
  assert.match(html, /data-action="pin-session" data-id="claude\|b" aria-pressed="false"/);
});

test('Cửa sổ đã hết: số ghi quá 24 giờ vẫn giữ tới giờ hồi, cửa sổ khác vẫn theo luật 24 giờ', async () => {
  const dir = tempDir();
  writeReadings(dir, {
    [`local|claude|${UUID_A}|weekly`]: reading(10_080, 100, NOW + 30 * HOUR, NOW - 60 * HOUR),
    [`local|claude|${UUID_A}|session`]: reading(300, 40, NOW - 58 * HOUR, NOW - 60 * HOUR),
    [`local|claude|${UUID_A}|fableWeekly`]: reading(10_080, 55, NOW + 30 * HOUR, NOW - 60 * HOUR),
    [`local|claude|${UUID_B}|weekly`]: reading(10_080, 99.9, NOW + 30 * HOUR, NOW - 60 * HOUR),
    [`local|antigravity|${UUID_A}|gemini-weekly`]: reading(10_080, 100, null, NOW - 60 * HOUR),
  });
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: '7d', agent: '' }, noInput);
  const [a, b] = board.overview.limits.filter((g) => g.agent === 'claude');
  assert.deepEqual(a.limits.map((l) => [l.pool, l.windowMinutes, l.usedPct]), [['', 300, null], ['', 10_080, 100], ['Fable', 10_080, null]]);
  assert.deepEqual([b.limits, limitGroups(mon, 'antigravity')[0].limits], [[], []]);
  const html = await monitorHtml('view8.mjs', board, { open: new Set(['claude|11111111|']) });
  assert.match(html, /Hết, hồi 18:00 31\/12/);
  assert.equal(/số từ/.test(html), false);
  await mon.dispose();
});

test('Theo thư mục: cộng lại đúng bằng tổng, lượt không ghi thư mục có tên riêng', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: '30d', agent: '' }, withProxy);
  assert.equal(board.folders.reduce((n, r) => n + r.tokens, 0), board.totals.tokens);
  assert.equal(board.folders.reduce((n, r) => n + r.turns, 0), board.totals.turns);
  assert.ok(board.folders.some((r) => r.label === 'C:\\Users\\nguoi-dung\\.orca\\bots\\lead'));
  assert.ok(board.folders.some((r) => r.label === 'Nhật ký không ghi thư mục'));
  assert.equal(board.hidden.folders, 0);
  await mon.dispose();
});

test('Vẽ lại màn hình: ô khác tên không nhận nhầm chữ đã gõ, dòng đổi chỗ vẫn giữ con trỏ', async () => {
  const { patch } = await load('src/ui/morph.ts', 'morph1.mjs');
  const root = parse('<div><label>RPM</label><input name="rpm" value=""></div>');
  root.field('rpm').value = '60';
  patch(root, parse('<div><label>Ngân sách</label><input name="budget" value=""></div>'));
  assert.equal(root.field('budget').value, '');
  assert.equal(root.field('rpm'), null);
  const list = parse('<ul><li data-key="a"><b>A</b></li><li data-key="b"><input name="ten" value=""></li></ul>');
  const box = list.field('ten');
  box.value = 'Máy ở xưởng';
  box.focus();
  box.setSelectionRange(3, 5);
  patch(list, parse('<ul><li data-key="b"><input name="ten" value=""></li><li data-key="a"><b>A</b></li></ul>'));
  assert.equal(list.field('ten'), box);
  assert.deepEqual([document.activeElement === box, box.value, box.selectionStart, box.selectionEnd], [true, 'Máy ở xưởng', 3, 5]);
});

const dashboard = async (over = {}) => {
  const W = await load('src/orca/worker.ts', 'worker7.mjs');
  const dir = tempDir();
  const mock = mockOrca();
  const rt = await W.createOrcaWorkerRuntime(mock.api, { dataDir: join(dir, 'data'), geminiDir: join(dir, 'g'), nowFn: () => NOW, system: { home: join(dir, 'home'), orcaDir: join(dir, 'orca') } });
  const { dashboard: d } = await mock.handlers.get('ql_get_dashboard')({ range: '7d' });
  await rt.dispose();
  return { ...d, ...over };
};

test('Hộp gắn API: đổi loại nhà cung cấp thì ô khoá và mọi số đã gõ phải trống', async () => {
  const { patch } = await load('src/ui/morph.ts', 'morph2.mjs');
  const { renderModal } = await load('src/ui/modal-view.ts', 'modal.mjs');
  const d = await dashboard();
  const preset = { defaultBaseUrl: 'https://api.example.com', keyHint: '', notesVi: '', notesEn: '', supportsAdminUsageApi: true };
  const at = (kind) => renderModal({ type: 'provider', editing: null, selectedKind: kind }, d, { [kind]: preset });
  const root = parse(at('openai'));
  for (const name of ['apiKey', 'adminKey', 'rpmLimit', 'monthlyBudgetUsd']) root.field(name).value = 'da-go';
  patch(root, parse(at('openai')));
  assert.equal(root.field('apiKey').value, 'da-go');
  patch(root, parse(at('anthropic')));
  assert.equal(root.field('kind').value, 'anthropic');
  for (const name of ['apiKey', 'adminKey', 'rpmLimit', 'monthlyBudgetUsd']) assert.equal(root.field(name).value, '', name);
});

test('Cài đặt: gói đang chọn chưa lưu và ngân sách đang gõ không bị lượt làm mới thay mất', async () => {
  const { patch } = await load('src/ui/morph.ts', 'morph3.mjs');
  const { renderSettings } = await load('src/ui/settings-view.ts', 'settings.mjs');
  const d = await dashboard();
  const f = await uiFormat();
  const at = (planDraft, scanDurationMs = 5) =>
    renderSettings({ ...d, scanMeta: { ...d.scanMeta, scanDurationMs } }, { orca: true, planDraft, syncingAll: false, syncingId: null, openEnv: new Set() }, f);
  const root = parse(at(null));
  assert.notEqual(d.settings.planPreset, 'custom');
  assert.equal(root.field('gemini5hBudgetUsd'), null);
  patch(root, parse(at('custom')));
  root.field('gemini5hBudgetUsd').value = '37';
  patch(root, parse(at('custom', 9)));
  assert.equal(root.field('gemini5hBudgetUsd').value, '37');
  const chosen = root.field('planPreset').children.filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value'));
  assert.deepEqual(chosen, ['custom']);
  for (const name of ['locale', 'currency', 'vndRate', 'alertWarnPct', 'alertCriticalPct', 'autoSyncIntervalSec', 'systemScanIntervalSec']) assert.ok(root.field(name), name);
});

test('Cài đặt: tên và thông báo lạ của nhà cung cấp bị vô hiệu, khoá chỉ hiện dạng che', async () => {
  const { renderSettings } = await load('src/ui/settings-view.ts', 'settings2.mjs');
  const bad = '"><img src=x onerror=1>';
  const p = {
    id: bad, name: bad, kind: 'custom', enabled: true, keyMask: 'sk-…9f', hasKey: true, hasAdminKey: false, proxyUrl: bad, monthlyBudgetUsd: 20, rpmLimit: 60, tpmLimit: null, rpdLimit: null,
    sync: { status: 'error', message: bad, lastSyncedAt: iso(NOW), rateLimits: null },
    proxyStats: { requestsLastMin: 2, tokensLastMin: 0, requestsToday: 3, tokensToday: 10, costTodayUsd: 0.1, costMonthUsd: 19.5, unpricedMonth: 0 },
  };
  const d = await dashboard({ providers: [p] });
  const html = renderSettings(d, { orca: true, planDraft: null, syncingAll: false, syncingId: null, openEnv: new Set([bad]) }, await uiFormat());
  parse(html);
  assert.equal(/<img|NaN|undefined/.test(html), false);
  assert.match(html, /58\/60/);
  assert.match(html, /is-danger/);
  assert.match(html, /sk-…9f/);
});

test('Bộ chuyển số cho Antigravity: hai tab mới chạy được từ dashboard, không bịa thư mục hay agent', async () => {
  const { dashBoard } = await load('src/ui/dash-board.ts', 'dash.mjs');
  const count = { inputTokens: 100, cacheReadTokens: 300, outputTokens: 20, totalTokens: 420, costUsd: 2, cacheSavingsUsd: 1 };
  const step = (id, over = {}) => ({
    ...count, id, source: 'local', client: 'antigravity', sessionId: 'p1', sessionTitle: '<b>p</b>', stepIndex: 1, createdAtMs: NOW - HOUR, modelId: 'gemini-3-pro', modelShort: 'g', durationSec: 2, durationEstimated: true, ttftMs: null, tps: 104.4, contextLimit: 1_000_000, anomalies: [], ...over,
  });
  const day = (date) => ({ ...count, date, steps: 2 });
  const d = await dashboard({
    kpis: { ...count, totalSteps: 3 },
    models: [{ ...count, modelId: 'gemini-3-pro', steps: 2, unresolvedSteps: 0 }, { ...count, modelId: 'la', steps: 1, unresolvedSteps: 1 }],
    sessions: [{ ...count, sessionId: 'p1', title: '<b>p</b>', client: 'antigravity', stepCount: 3, unresolvedCostSteps: 1, lastAtMs: NOW }],
    dailySeries: ['2026-12-28', '2026-12-29', '2026-12-30'].map(day),
    heatmap90d: ['2026-12-01', '2026-12-30'].map(day),
    recentSteps: [step('a'), step('b', { source: 'proxy', anomalies: ['ERROR'], errorMessage: '<i>x</i>', costUsd: null })],
  });
  const b = dashBoard(d);
  assert.deepEqual([b.totals.tokens, b.totals.turns, b.totals.unpricedTurns, b.models[1].costUsd], [420, 3, 1, null]);
  assert.equal(b.heat.days.length, 30);
  const stats = await statsHtml('view9.mjs', b, { source: 'all' });
  parse(stats);
  assert.equal(/Theo agent|Thư mục|Ghi cache|ql-agent-filter|<b>p|NaN|undefined/.test(stats), false);
  assert.match(stats, /data-action="set-source"/);
  const view = { whole: false, steps: d.recentSteps, logged: b.turns };
  const turns = await turnsHtml('view10.mjs', b, { ...view, expanded: 'b' });
  parse(turns);
  assert.match(turns, /≈104/);
  assert.match(turns, /&lt;i&gt;x&lt;\/i&gt;/);
  assert.equal(/<b>p|<i>x|NaN|undefined/.test(turns), false);
  assert.equal(((await turnsHtml('view10.mjs', b, { ...view, flag: 'ERROR' })).match(/<tr class="turn/g) || []).length, 1);
});

test('Đường cong đi qua đúng mọi điểm và không vượt quá số thật ở từng đoạn', async () => {
  const { smoothPath } = await load('src/ui/charts.ts', 'charts.mjs');
  const ys = [0, 0, 100, 3, 3, 40, 41, 0, 90, 90, 5];
  const path = smoothPath(ys.map((y, i) => [i * 100, y]));
  const n = path.match(/-?[\d.]+/g).map(Number);
  assert.deepEqual([n[0], n[1]], [0, 0]);
  for (let i = 0; i < ys.length - 1; i++) {
    const [, y1, , y2, x3, y3] = n.slice(2 + i * 6, 8 + i * 6);
    assert.deepEqual([x3, y3], [(i + 1) * 100, ys[i + 1]]);
    const [low, high] = [Math.min(ys[i], ys[i + 1]), Math.max(ys[i], ys[i + 1])];
    for (let t = 0; t <= 1; t += 0.05) {
      const at = (1 - t) ** 3 * ys[i] + 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3 * ys[i + 1];
      assert.ok(at >= low - 0.02 && at <= high + 0.02, `đoạn ${i}: ${at}`);
    }
  }
});

test('Biểu đồ: mỗi giờ một điểm rê được, nhãn «Cao nhất» là số thật, chế độ theo agent có chú giải', async () => {
  const dir = tempDir();
  wholeMachine(dir);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const board = mon.usage({ range: 'today', agent: '' }, withProxy);
  const f = await uiFormat();
  const html = await statsHtml('view11.mjs', board, { metric: 'tokens' });
  assert.equal((html.match(/class="plot-hit"/g) || []).length, board.keys.length);
  const perHour = board.keys.map((k) => board.series.filter((c) => c.key === k).reduce((n, c) => n + c.tokens, 0));
  assert.match(html, new RegExp(`Cao nhất \\d\\dh, ${f.tokens(Math.max(...perHour))}<`));
  const split = await statsHtml('view11.mjs', board, { metric: 'tokens', view: 'agents' });
  assert.equal((split.match(/class="plot-line"/g) || []).length, board.agents.filter((a) => board.series.some((c) => c.agent === a.id)).length);
  assert.match(split, /class="legend"/);
  await mon.dispose();
});

test('Chi tiết: cột không có số thì bỏ, lọc theo model và nhãn, chữ lạ trong hàng mở bị vô hiệu', async () => {
  const bad = '"><img src=x onerror=1>';
  const turn = (id, over = {}) => ({ id, agent: 'claude', ts: NOW - 60_000, session: bad, dir: bad, model: 'claude-opus-5-6', input: 10, cacheRead: 90, cacheWrite: 0, output: 5, tokens: 105, costUsd: null, savedUsd: null, contextLimit: null, flags: [], ...over });
  const board = { range: '7d', agent: '', agents: [{ id: 'claude', label: 'Claude Code' }], totals: { turns: 9 }, turns: [turn('1'), turn('2', { model: bad, flags: ['LOW_CACHE'], cacheRead: 0 })] };
  const html = await turnsHtml('view12.mjs', board, { expanded: '1' });
  parse(html);
  assert.equal(/<img|NaN|undefined/.test(html), false);
  assert.equal(/<th[^>]*>(tok\/s|Tiền)</.test(html), false);
  assert.match(html, /<th[^>]*>Cache</);
  assert.match(html, /2 trong 2 lượt mới nhất; cả kỳ có 9 lượt/);
  const count = (h) => (h.match(/<tr class="turn/g) || []).length;
  assert.equal(count(await turnsHtml('view12.mjs', board, { flag: 'LOW_CACHE' })), 1);
  assert.equal(count(await turnsHtml('view12.mjs', board, { model: 'claude-opus-5-6' })), 1);
  assert.match(await turnsHtml('view12.mjs', { ...board, turns: [turn('1', { costUsd: 1.5 })] }), /<th[^>]*>Tiền</);
});

test('Tên agent trùng thuộc tính có sẵn của JavaScript không làm hỏng bảng', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview8.mjs');
  const groups = ['constructor', 'toString', 'valueOf'].map((agent) => G('aaa', [H('', 300, 10, NOW + HOUR)], { agent, label: agent }));
  const book = M.numbered(M.readBook(null), groups);
  assert.deepEqual(groups.map((g) => M.accountName(g, book, false)), ['constructor 1', 'toString 1', 'valueOf 1']);
  assert.match(await monitorHtml('mview8.mjs', boardOf(groups)), /constructor 1/);
});

test('Ngưỡng cảnh báo lấy theo Cài đặt, ước tính Antigravity chỉ ẩn khi chính Antigravity có số đo thật', async () => {
  const M = await load('src/ui/monitor-view.ts', 'mview9.mjs');
  const one = [H('', 300, 60, NOW + HOUR)];
  assert.deepEqual([M.statusOf(one, NOW, 80).kind, M.statusOf(one, NOW, 50).kind], ['ok', 'low']);
  const agy = (l) => boardOf([G('x', one), G('y', [l], { agent: 'antigravity' })]);
  assert.equal(M.measuresLimit(boardOf([G('x', one)]), 'antigravity', NOW), false);
  assert.equal(M.measuresLimit(agy(H('Gemini', 300, null, null)), 'antigravity', NOW), false);
  assert.equal(M.measuresLimit(agy(H('Gemini', 300, 12, NOW + HOUR)), 'antigravity', NOW), true);
  assert.equal(M.measuresLimit(null, 'antigravity', NOW), false);
});

test('Tuổi của số hạn mức tính theo lần ghi mới nhất của cả tài khoản', async () => {
  const both = [H('', 300, 81, NOW + HOUR, NOW - 60_000), H('', 10_080, 85, NOW + 50 * HOUR, NOW - 5 * HOUR)];
  assert.equal(/số từ|cũ 5/.test(await monitorHtml('mview10.mjs', boardOf([G('a', both)]))), false);
  assert.match(await monitorHtml('mview10.mjs', boardOf([G('a', [both[1]])])), /số từ 5 giờ trước/);
});

test('Đọc lại hạn mức mỗi 60 giây dù tệp không đổi, và lỗi ở nơi nhận tin chỉ ghi log', async (t) => {
  const dir = tempDir();
  writeReadings(dir, { [`local|claude|${UUID_A}|weekly`]: reading(10_080, 40, NOW + 100 * HOUR, NOW - 24 * HOUR + 90_000) });
  let now = NOW;
  const logs = [];
  t.mock.timers.enable({ apis: ['setInterval'] });
  const mon = await makeMonitor(dir, { now: () => now, scanIntervalSec: () => 0, log: (m) => logs.push(m) });
  const left = () => limitGroups(mon, 'claude')[0].limits.length;
  assert.equal(left(), 1);
  let thrown = 0;
  mon.start(() => {
    thrown++;
    throw new Error('nơi nhận hỏng');
  });
  now = NOW + 120_000;
  t.mock.timers.tick(5_000);
  await until(() => thrown > 0);
  await settle();
  assert.equal(left(), 0);
  assert.ok(logs.some((l) => /nơi nhận hỏng/.test(l)));
  await mon.dispose();
});

test('Đang chạy: xét đủ 10 phút, phiên thưa lượt không bị phiên dày lượt che mất', async () => {
  const dir = tempDir();
  const root = join(dir, 'home', '.claude', 'projects', 'p');
  writeLines(join(root, 'thua.jsonl'), [claudeRow('t1', { sessionId: 'ses-thua', timestamp: iso(NOW - 9 * 60_000) })]);
  writeLines(join(root, 'day.jsonl'), Array.from({ length: 200 }, (_, i) => claudeRow(`d${i}`, { sessionId: 'ses-day', timestamp: iso(NOW - i * 1_000) })));
  const mon = await makeMonitor(dir);
  await mon.refresh();
  assert.deepEqual(mon.usage({ range: '7d', agent: '' }, noInput).overview.active.map((s) => s.session), ['ses-day', 'ses-thua']);
  await mon.dispose();
});

test('Có lượt mới thì chỉ hỏi lại số của hôm nay, lượt cũ bị sửa thì tính lại hết, kết quả luôn khớp bảng dựng từ đầu', async () => {
  const dir = tempDir();
  const file = join(dir, 'home', '.claude', 'projects', 'p', 'ses-1.jsonl');
  const old = claudeRow('cu', { timestamp: iso(NOW - 72 * HOUR) });
  const base = [old, claudeRow('m1')];
  writeLines(file, base);
  const mon = await makeMonitor(dir);
  await mon.refresh();
  const ask = { range: '7d', agent: '' };
  mon.usage(ask, noInput);
  const asked = [];
  const query = mon.store.query.bind(mon.store);
  mon.store.query = (from, ...rest) => (asked.push(from), query(from, ...rest));
  const midnight = new Date(NOW);
  midnight.setHours(0, 0, 0, 0);
  const same = async (label) => {
    const fresh = await makeMonitor(dir, { dataDir: join(dir, `moi-${label}`) });
    await fresh.refresh();
    const pick = ({ totals, series, heat, models, sessions, folders, overview }) => ({ totals, series, heat, models, sessions, folders, today: overview.today });
    const sorted = (b) => JSON.stringify(pick(b), (k, v) => (Array.isArray(v) ? [...v].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))) : v));
    assert.equal(sorted(mon.usage(ask, noInput)), sorted(fresh.usage(ask, noInput)), label);
    await fresh.dispose();
  };
  writeLines(file, [...base, claudeRow('m2')]);
  await mon.refresh();
  assert.equal(mon.usage(ask, noInput).totals.turns, 3);
  assert.deepEqual(asked, [midnight.getTime()]);
  await same('them');
  asked.length = 0;
  writeLines(file, [...base, claudeRow('m2'), claudeRow('cu', { usage: { input_tokens: 9e6, output_tokens: 9e6 } })]);
  await mon.refresh();
  mon.usage(ask, noInput);
  assert.equal(asked.length, 1);
  assert.ok(asked[0] < midnight.getTime());
  await same('sua-cu');
  await mon.dispose();
});

test('OpenCode không ghi gì thì không mở lại cơ sở dữ liệu của nó, kể cả sau khi khởi động lại', async (t) => {
  const dir = tempDir();
  const share = join(dir, 'home', '.local', 'share', 'opencode');
  mkdirSync(share, { recursive: true });
  const db = new DatabaseSync(join(share, 'opencode.db'));
  db.exec('pragma journal_mode=wal');
  db.exec('create table message (id text primary key, session_id text, time_created integer, data text)');
  const add = (id) =>
    db.prepare('insert into message values (?,?,?,?)').run(id, 'oc-1', NOW - HOUR, JSON.stringify({ role: 'assistant', modelID: 'gpt-x', tokens: { input: 1, output: 2, cache: { read: 0, write: 0 } } }));
  add('o1');
  let opened = 0;
  const { exec } = DatabaseSync.prototype;
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (/query_only/.test(sql)) opened++;
    return exec.call(this, sql);
  });
  const first = await makeMonitor(dir);
  await first.refresh();
  await first.refresh();
  assert.equal(opened, 1);
  await first.dispose();
  const mon = await makeMonitor(dir);
  await mon.refresh();
  assert.equal(opened, 1);
  assert.equal(mon.usage({ range: 'today', agent: 'opencode' }, noInput).totals.turns, 1);
  add('o2');
  await mon.refresh();
  assert.equal(opened, 2);
  assert.equal(mon.usage({ range: 'today', agent: 'opencode' }, noInput).totals.turns, 2);
  await mon.dispose();
  db.close();
});
