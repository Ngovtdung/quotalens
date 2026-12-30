import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  parseAgyLine,
  parseClaudeLine,
  parseCodexLine,
  parseGeminiLine,
  type CodexLimit,
  type FileState,
  type LineResult,
  type SystemAgent,
  type Turn,
} from './readers.js';

export const RETENTION_DAYS = 32;
const DAY_MS = 86_400_000;
const CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_LINE_BYTES = 32 * 1024 * 1024;
const REST_EVERY_BYTES = 32 * 1024 * 1024;
const HEAD_BYTES = 256;
const FUTURE_SLACK_MS = 5 * 60_000;

type FileKind = 'claude' | 'codex' | 'antigravity' | 'gemini';

export interface ScanRoots {
  claude: string[];
  codex: string[];
  antigravity: Array<{ dir: string; agent: SystemAgent }>;
  gemini: string[];
  opencodeDb: string | null;
}

export interface ScanResult {
  files: number;
  bytes: number;
  ms: number;
  changed: boolean;
  errors: number;
  perAgent: Record<string, { files: number; roots: string[] }>;
}

export interface UsageRow {
  agent: SystemAgent;
  account: string;
  model: string;
  tier: string;
  session: string;
  day: string;
  hour: string;
  slot: number;
  turns: number;
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  lastTs: number;
}

export interface Launch {
  session: string;
  fromTs: number;
  account: string;
}

export interface LaunchData {
  launches: Launch[];
  dirs: Array<{ session: string; dir: string }>;
}

interface Candidate {
  path: string;
  kind: FileKind;
  agent: SystemAgent;
  size: number;
  mtimeMs: number;
  bornMs: number;
}

interface TimeWindow {
  from: number;
  to: number;
}

interface FileRow {
  size: number;
  mtime: number;
  offset: number;
  head: string;
  state: string;
}

const NEEDLES: Record<FileKind, Buffer[]> = {
  claude: [Buffer.from('"type":"assistant"')],
  codex: [Buffer.from('"session_meta"'), Buffer.from('"turn_context"'), Buffer.from('"token_count"')],
  antigravity: [Buffer.from('_tokens"'), Buffer.from('"model"')],
  gemini: [Buffer.from('"tokens"'), Buffer.from('"sessionId"')],
};

const SCHEMA = `
  create table if not exists files (path text primary key, size integer, mtime real, offset integer, head text, state text);
  create table if not exists turns (
    key text primary key, agent text, ts integer, session text, born real, model text, tier text,
    input integer, cache_read integer, cache_write_5m integer, cache_write_1h integer, output integer
  ) without rowid;
  create index if not exists turns_ts on turns(ts);
  create table if not exists sessions (session text primary key, cwd text, ts integer, launch_dir text) without rowid;
  create table if not exists launches (session text, from_ts integer, account text, primary key (session, from_ts)) without rowid;
  create table if not exists codex_limits (window integer, session text, read_at integer, pct real, resets_at integer, primary key (window, session)) without rowid;
  create table if not exists meta (key text primary key, value text) without rowid;
`;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function listDir(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function realRoots(dirs: string[]): string[] {
  const seen = new Map<string, string>();
  for (const dir of dirs) {
    try {
      const real = realpathSync.native(dir);
      seen.set(real.toLowerCase(), real);
    } catch {
      continue;
    }
  }
  return [...seen.values()];
}

function readHead(fd: number, size: number): string {
  const head = Buffer.alloc(Math.min(HEAD_BYTES, size));
  readSync(fd, head, 0, head.length, 0);
  let hash = 5381;
  for (const byte of head) hash = ((hash * 33) ^ byte) >>> 0;
  return `${head.length}:${hash}`;
}

function parseState(raw: string): FileState | null {
  try {
    const state: unknown = JSON.parse(raw);
    return state && typeof state === 'object' ? (state as FileState) : null;
  } catch {
    return null;
  }
}

function forMatchingLines(buf: Buffer, end: number, needles: Buffer[], onLine: (line: string) => void): void {
  const view = buf.subarray(0, end);
  const next = needles.map((n) => view.indexOf(n));
  while (true) {
    let at = -1;
    for (const n of next) if (n >= 0 && (at < 0 || n < at)) at = n;
    if (at < 0) return;
    const start = at === 0 ? 0 : view.lastIndexOf(10, at) + 1;
    const stop = view.indexOf(10, at);
    onLine(view.toString('utf8', start, stop));
    for (let i = 0; i < next.length; i++) {
      if (next[i] >= 0 && next[i] < stop) next[i] = view.indexOf(needles[i], stop);
    }
  }
}

function fileStamp(path: string): string {
  try {
    const { size, mtimeMs } = statSync(path);
    return `${size}@${mtimeMs};`;
  } catch {
    return '-;';
  }
}

export class UsageStore {
  private upsertTurn: StatementSync;
  private upsertSession: StatementSync;
  private hasTurn: StatementSync;
  private saveFile: StatementSync;
  private getFile: StatementSync;
  private saveLimit: StatementSync;
  private stopped = false;
  private changes = 0;
  private touched = 0;

  static async open(file: string): Promise<UsageStore> {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('pragma busy_timeout=5000; pragma journal_mode=wal; pragma synchronous=normal;');
    db.exec(SCHEMA);
    return new UsageStore(db);
  }

  private constructor(private db: DatabaseSync) {
    this.upsertTurn = db.prepare(`
      insert into turns values (?,?,?,?,?,?,?,?,?,?,?,?)
      on conflict(key) do update set
        session = case when excluded.born < born then excluded.session else session end,
        born = min(born, excluded.born),
        ts = min(ts, excluded.ts),
        tier = case when excluded.input + excluded.cache_read > input + cache_read then excluded.tier else tier end,
        input = max(input, excluded.input),
        cache_read = max(cache_read, excluded.cache_read),
        cache_write_5m = max(cache_write_5m, excluded.cache_write_5m),
        cache_write_1h = max(cache_write_1h, excluded.cache_write_1h),
        output = max(output, excluded.output)
      returning ts`);
    this.upsertSession = db.prepare(`
      insert into sessions (session, cwd, ts) values (?,?,?)
      on conflict(session) do update set cwd = excluded.cwd, ts = excluded.ts
      where excluded.ts < coalesce(ts, 9e15)`);
    this.hasTurn = db.prepare('select 1 from turns where key = ?');
    this.getFile = db.prepare('select size, mtime, offset, head, state from files where path = ?');
    this.saveFile = db.prepare(`insert into files values (?,?,?,?,?,?)
      on conflict(path) do update set size=excluded.size, mtime=excluded.mtime, offset=excluded.offset, head=excluded.head, state=excluded.state`);
    this.saveLimit = db.prepare(`insert into codex_limits values (?,?,?,?,?)
      on conflict(window, session) do update set read_at=excluded.read_at, pct=excluded.pct, resets_at=excluded.resets_at
      where excluded.read_at >= read_at`);
  }

  get isOpen(): boolean {
    return !this.stopped;
  }

  get revision(): number {
    return this.changes;
  }

  takeOldestTouched(): number {
    const oldest = this.touched;
    this.touched = Infinity;
    return oldest;
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.db.close();
  }

  private transaction(run: () => void): void {
    this.db.exec('begin immediate');
    try {
      run();
      this.db.exec('commit');
    } catch (err) {
      this.db.exec('rollback');
      throw err;
    }
  }

  private listFiles(roots: ScanRoots, cutoff: number): { found: Candidate[]; perAgent: ScanResult['perAgent'] } {
    const found: Candidate[] = [];
    const perAgent: ScanResult['perAgent'] = {};
    const track = (agent: SystemAgent, root: string) => {
      const entry = (perAgent[agent] ??= { files: 0, roots: [] });
      if (!entry.roots.includes(root)) entry.roots.push(root);
      return entry;
    };
    const add = (path: string, kind: FileKind, agent: SystemAgent, root: string) => {
      let st;
      try {
        st = lstatSync(path);
      } catch {
        return;
      }
      if (!st.isFile() || st.size === 0) return;
      track(agent, root).files++;
      if (st.mtimeMs < cutoff) return;
      found.push({ path, kind, agent, size: st.size, mtimeMs: st.mtimeMs, bornMs: st.birthtimeMs || st.mtimeMs });
    };
    const walk = (dir: string, kind: FileKind, agent: SystemAgent, root: string) => {
      for (const e of listDir(dir)) {
        const path = join(dir, e.name);
        if (e.isDirectory()) walk(path, kind, agent, root);
        else if (e.name.endsWith('.jsonl')) add(path, kind, agent, root);
      }
    };
    for (const root of realRoots(roots.claude)) {
      track('claude', root);
      walk(root, 'claude', 'claude', root);
    }
    for (const root of realRoots(roots.codex)) {
      track('codex', root);
      walk(root, 'codex', 'codex', root);
    }
    for (const root of realRoots(roots.gemini)) {
      track('gemini', root);
      for (const project of listDir(root)) {
        if (project.isDirectory()) walk(join(root, project.name, 'chats'), 'gemini', 'gemini', root);
      }
    }
    const seenAgy = new Set<string>();
    for (const { dir, agent } of roots.antigravity) {
      for (const root of realRoots([dir])) {
        if (seenAgy.has(root.toLowerCase())) continue;
        seenAgy.add(root.toLowerCase());
        track(agent, root);
        for (const conv of listDir(root)) {
          if (!conv.isDirectory()) continue;
          const logs = join(root, conv.name, '.system_generated', 'logs');
          const compact = join(logs, 'transcript.jsonl');
          add(existsSync(compact) ? compact : join(logs, 'transcript_full.jsonl'), 'antigravity', agent, root);
        }
      }
    }
    const codexFirst = (c: Candidate) => (c.kind === 'codex' ? 0 : 1);
    found.sort((a, b) =>
      a.kind === 'codex' && b.kind === 'codex'
        ? a.bornMs - b.bornMs || a.path.localeCompare(b.path)
        : codexFirst(a) - codexFirst(b) || b.mtimeMs - a.mtimeMs
    );
    return { found, perAgent };
  }

  async scan(
    roots: ScanRoots,
    nowMs: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<ScanResult> {
    const started = performance.now();
    const window: TimeWindow = { from: nowMs - RETENTION_DAYS * DAY_MS, to: nowMs + FUTURE_SLACK_MS };
    const before = this.changes;
    const { found, perAgent } = this.listFiles(roots, window.from);
    const work: Array<{ file: Candidate; prev: FileRow | undefined }> = [];
    for (const file of found) {
      const prev = this.getFile.get(file.path) as unknown as FileRow | undefined;
      if (prev && prev.size === file.size && prev.mtime === file.mtimeMs) continue;
      work.push({ file, prev });
    }
    const total = work.reduce((a, w) => a + Math.max(0, w.file.size - (w.prev?.offset ?? 0)), 0);
    let bytes = 0;
    let rested = 0;
    let errors = 0;
    for (const { file, prev } of work) {
      if (this.stopped) break;
      try {
        for (const read of this.readFile(file, prev, window)) {
          bytes += read;
          rested += read;
          onProgress?.(bytes, total);
          if (rested >= REST_EVERY_BYTES) {
            rested = 0;
            await pause(10);
          } else {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (this.stopped) break;
        }
      } catch {
        if (this.stopped) break;
        errors++;
        this.setMeta('lastReadError', nowMs);
      }
    }
    if (!this.stopped) {
      if (roots.opencodeDb && existsSync(roots.opencodeDb)) {
        await this.scanOpenCode(roots.opencodeDb, window, perAgent);
      }
    }
    if (!this.stopped) {
      this.db.prepare('delete from turns where ts < ?').run(window.from);
    }
    return { files: found.length, bytes, ms: Math.round(performance.now() - started), changed: this.changes > before, errors, perAgent };
  }

  private *readFile(file: Candidate, prev: FileRow | undefined, window: TimeWindow): Generator<number> {
    const fd = openSync(file.path, 'r');
    try {
      const head = readHead(fd, Math.min(file.size, prev ? Number(prev.head.split(':')[0]) : HEAD_BYTES));
      const saved = prev ? parseState(prev.state) : null;
      const resume = prev && saved && file.size >= prev.offset && head === prev.head;
      let offset = resume ? prev.offset : 0;
      const state: FileState = resume ? saved : {};
      if (file.kind === 'antigravity') state.session = basename(dirname(dirname(dirname(file.path))));
      const savedHead = resume ? prev.head : readHead(fd, file.size);
      let buf = Buffer.allocUnsafe(CHUNK_BYTES);
      let held = 0;
      while (!this.stopped) {
        if (held === buf.length) {
          if (buf.length >= MAX_LINE_BYTES) {
            offset += held;
            held = 0;
            state.skipLine = true;
          } else {
            const bigger = Buffer.allocUnsafe(buf.length * 2);
            buf.copy(bigger, 0, 0, held);
            buf = bigger;
          }
        }
        const got = readSync(fd, buf, held, Math.min(CHUNK_BYTES, buf.length - held), offset + held);
        const end = held + got;
        let from = 0;
        if (state.skipLine && got > 0) {
          const stop = buf.subarray(0, end).indexOf(10);
          from = stop < 0 ? end : stop + 1;
          if (stop >= 0) delete state.skipLine;
        }
        const lineEnd = got > 0 ? Math.max(from, buf.subarray(0, end).lastIndexOf(10) + 1) : 0;
        const done = got === 0;
        this.transaction(() => {
          if (lineEnd > from) {
            forMatchingLines(buf.subarray(from), lineEnd - from, NEEDLES[file.kind], (line) => this.take(line, file, state, window));
          }
          this.saveFile.run(
            file.path,
            done ? offset + held : -1,
            done ? file.mtimeMs : 0,
            offset + lineEnd,
            savedHead,
            JSON.stringify(state)
          );
        });
        if (done) return;
        buf.copyWithin(0, lineEnd, end);
        held = end - lineEnd;
        offset += lineEnd;
        yield got;
      }
    } finally {
      closeSync(fd);
    }
  }

  private take(line: string, file: Candidate, state: FileState, window: TimeWindow): void {
    let result: LineResult | null;
    if (file.kind === 'claude') result = parseClaudeLine(line);
    else if (file.kind === 'codex') result = parseCodexLine(line, state);
    else if (file.kind === 'gemini') result = parseGeminiLine(line, state);
    else result = parseAgyLine(line, state, file.agent);
    if (!result) return;
    for (const l of result.limits || []) {
      if (l.readAt < window.from || l.readAt > window.to) continue;
      this.saveLimit.run(l.windowMinutes, l.session, l.readAt, l.usedPct, l.resetsAt);
      this.changes++;
    }
    const turn = result.turn;
    if (!turn || turn.ts < window.from || turn.ts > window.to) return;
    if (result.skipIfKnown?.some((key) => this.hasTurn.get(key))) return;
    this.saveTurn(turn, file.bornMs);
  }

  private saveTurn(t: Turn, bornMs: number): void {
    this.changes++;
    const { ts } = this.upsertTurn.get(
      t.key, t.agent, t.ts, t.session, bornMs, t.model, t.tier,
      t.input, t.cacheRead, t.cacheWrite5m, t.cacheWrite1h, t.output
    ) as { ts: number };
    this.touched = Math.min(this.touched, ts);
    if (t.cwd) this.upsertSession.run(t.session, t.cwd, t.ts);
  }

  private async scanOpenCode(file: string, window: TimeWindow, perAgent: ScanResult['perAgent']): Promise<void> {
    const { DatabaseSync } = await import('node:sqlite');
    const entry = (perAgent.opencode = { files: 1, roots: [file] });
    const stamp = fileStamp(file) + fileStamp(`${file}-wal`);
    if (stamp === this.getMeta('opencodeFiles')) return;
    let source: DatabaseSync | null = null;
    try {
      source = new DatabaseSync(file, { readOnly: true });
      source.exec('pragma query_only=1');
      const rows = source
        .prepare(`select id, session_id as session, time_created as ts,
            json_extract(data,'$.modelID') as model,
            json_extract(data,'$.path.cwd') as cwd,
            coalesce(json_extract(data,'$.tokens.input'),0) as input,
            coalesce(json_extract(data,'$.tokens.cache.read'),0) as cacheRead,
            coalesce(json_extract(data,'$.tokens.cache.write'),0) as cacheWrite,
            coalesce(json_extract(data,'$.tokens.output'),0) + coalesce(json_extract(data,'$.tokens.reasoning'),0) as output
          from message
          where time_created between ? and ? and json_extract(data,'$.role') = 'assistant' and json_extract(data,'$.tokens.input') is not null`)
        .all(window.from, window.to) as unknown as Array<Record<string, number | string | null>>;
      const mark = createHash('sha1').update(JSON.stringify(rows)).digest('hex');
      if (mark === this.getMeta('opencode')) {
        this.setMeta('opencodeFiles', stamp);
        return;
      }
      this.transaction(() => {
        for (const r of rows) {
          this.saveTurn(
            {
              key: `opencode:${r.id}`,
              agent: 'opencode',
              ts: Number(r.ts),
              session: String(r.session).slice(0, 200),
              model: String(r.model || 'unknown').slice(0, 200),
              tier: '',
              input: Number(r.input),
              cacheRead: Number(r.cacheRead),
              cacheWrite5m: Number(r.cacheWrite),
              cacheWrite1h: 0,
              output: Number(r.output),
              cwd: String(r.cwd || '').slice(0, 1024),
            },
            0
          );
        }
        this.setMeta('opencode', mark);
        this.setMeta('opencodeFiles', stamp);
      });
    } catch {
      entry.files = 0;
    } finally {
      source?.close();
    }
  }

  saveLaunches(data: LaunchData): void {
    this.changes++;
    this.touched = 0;
    const launch = this.db.prepare('insert or replace into launches values (?,?,?)');
    const dir = this.db.prepare(`insert into sessions (session, launch_dir) values (?,?)
      on conflict(session) do update set launch_dir = excluded.launch_dir`);
    this.transaction(() => {
      for (const l of data.launches) launch.run(l.session, l.fromTs, l.account);
      for (const d of data.dirs) dir.run(d.session, d.dir);
    });
  }

  query(fromMs: number, toMs: number, marks: number[] = []): UsageRow[] {
    const slot = marks.length > 0 ? `case ${marks.map((m, i) => `when ts >= ${Math.round(m)} then ${i}`).join(' ')} else ${marks.length} end` : '0';
    const hour = marks.length > 0 ? `case when ts >= ${Math.round(marks[0])} then strftime('%H', ts / 1000, 'unixepoch', 'localtime') else '' end` : "''";
    return this.db
      .prepare(`select agent, model, tier, session,
          coalesce((select account from launches l where l.session = t.session and l.from_ts <= t.ts order by l.from_ts desc limit 1), '') as account,
          date(ts / 1000, 'unixepoch', 'localtime') as day,
          ${hour} as hour, ${slot} as slot,
          count(*) as turns, sum(input) as input, sum(cache_read) as cacheRead,
          sum(cache_write_5m) as cacheWrite5m, sum(cache_write_1h) as cacheWrite1h,
          sum(output) as output, max(ts) as lastTs
        from turns t where ts >= ? and ts <= ?
        group by agent, model, tier, session, account, day, hour, slot`)
      .all(fromMs, toMs) as unknown as UsageRow[];
  }

  recent(fromMs: number, toMs: number, agent: string, limit: number): Array<UsageRow & { key: string }> {
    return this.db
      .prepare(`select key, agent, model, tier, session, '' as account,
          date(ts / 1000, 'unixepoch', 'localtime') as day, '' as hour, 0 as slot, 1 as turns,
          input, cache_read as cacheRead, cache_write_5m as cacheWrite5m, cache_write_1h as cacheWrite1h, output, ts as lastTs
        from turns where ts >= ? and ts <= ? and (? = '' or agent = ?)
        order by ts desc limit ?`)
      .all(fromMs, toMs, agent, agent, limit) as unknown as Array<UsageRow & { key: string }>;
  }

  sessionDirs(): Map<string, string> {
    const rows = this.db.prepare('select session, coalesce(launch_dir, cwd, \'\') as dir from sessions').all();
    return new Map(rows.map((r) => [String(r.session), String(r.dir)]));
  }

  hasMatchingTurn(atMs: number, output: number, total: number): boolean {
    const slack = Math.max(2000, Math.round(total * 0.05));
    return Boolean(
      this.db
        .prepare(`select 1 from turns where ts between ? and ? and output = ?
          and abs(input + cache_read + cache_write_5m + cache_write_1h + output - ?) <= ? limit 1`)
        .get(atMs - 120_000, atMs + 120_000, output, total, slack)
    );
  }

  codexLimits(): Array<CodexLimit & { account: string }> {
    return this.db
      .prepare(`select window as windowMinutes, session, read_at as readAt, pct as usedPct, resets_at as resetsAt,
          coalesce((select account from launches l where l.session = c.session and l.from_ts <= c.read_at order by l.from_ts desc limit 1), '') as account
        from codex_limits c`)
      .all() as unknown as Array<CodexLimit & { account: string }>;
  }

  getMeta<T>(key: string): T | null {
    const row = this.db.prepare('select value from meta where key = ?').get(key);
    return row ? (JSON.parse(String(row.value)) as T) : null;
  }

  setMeta(key: string, value: unknown): void {
    this.db.prepare('insert or replace into meta values (?,?)').run(key, JSON.stringify(value));
  }
}
