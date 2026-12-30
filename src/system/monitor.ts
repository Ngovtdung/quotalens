import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { detectStepAnomalies } from '../server/metrics.js';
import { resolveModelPricing } from '../shared/pricing-catalog.js';
import type { ProviderPublicConfig, RangeId, UsageStepRecord } from '../shared/types.js';
import { mergeLimits, tightestLimit } from './limits.js';
import { ORCA_READINGS, orcaReadings } from './orca-readings.js';
import type { SystemAgent } from './readers.js';
import { UsageStore, type ScanResult, type ScanRoots, type UsageRow } from './store.js';
import type {
  AccountCard,
  ActiveSession,
  AgentLimits,
  ExtraSource,
  GroupDim,
  GroupRow,
  Limit,
  Measure,
  SourceRow,
  SystemRange,
  SystemSnapshot,
  TurnRow,
  UsageBoard,
  UsageCell,
  UsageTotals,
} from './types.js';

export { mergeLimits, tightestLimit } from './limits.js';
export { UsageStore } from './store.js';

const DAY_MS = 86_400_000;
const TICK_SEC = 5;
const FIRST_SCAN_SEC = 60;
const LIVE_SCAN_SEC = 15;
const WATCH_SEC = 40;
const QUIET_TICKS = 12;
const ACTIVE_MS = 10 * 60_000;
const MAX_RECENT = 100_000;
const LIMITS_REREAD_MS = 60_000;
const MAX_ACTIVE = 8;
const DEFAULT_SCAN_SEC = 300;
const MAX_ROWS = 40;
const MAX_TURNS = 150;
const WINDOW_DAYS = 32;
const RANGES: RangeId[] = ['today', '7d', '14d', '30d', 'all'];
const RANGE_DAYS = { '7d': 7, '14d': 14, '30d': 30 };
const PENDING = 'Chưa lấy được, chờ duyệt nguồn';
const NO_LIMIT = 'Nhật ký trên máy không ghi hạn mức';
const READABLE: SystemAgent[] = ['claude', 'codex', 'antigravity', 'agy', 'gemini', 'opencode'];

const AGENT_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  agy: 'Antigravity CLI (agy)',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  api: 'API gắn khoá',
  copilot: 'GitHub Copilot',
  cline: 'Cline',
  continue: 'Continue',
};
const agentLabel = (agent: string) => (Object.hasOwn(AGENT_LABELS, agent) ? AGENT_LABELS[agent] : agent);
const LATEST_CODEX = 'Tài khoản Codex chạy gần nhất';

export interface MonitorOptions {
  dataDir: string;
  home?: string;
  orcaDir?: string;
  extraAntigravityDirs?: string[];
  sources?: ExtraSource[];
  scanIntervalSec?: () => number;
  now?: () => number;
  log?: (message: string) => void;
}

export interface SnapshotInput {
  providers: Array<Partial<ProviderPublicConfig> & { id: string; name: string }>;
  proxySteps: UsageStepRecord[];
  proxyRunning?: boolean;
  orcaSessions?: Array<{ agent: string; totalTokens?: number }>;
}

export function defaultOrcaDir(home: string): string {
  if (process.env.ORCA_USER_DATA_PATH) return process.env.ORCA_USER_DATA_PATH;
  if (process.platform === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'orca');
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'orca');
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'orca');
}

function dirNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const emptyTotals = (): UsageTotals => ({
  turns: 0,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  tokens: 0,
  costUsd: null,
  savedUsd: null,
  unpricedTurns: 0,
  lastTs: 0,
});

function addUsage(to: UsageTotals, u: UsageTotals): void {
  to.turns += u.turns;
  to.input += u.input;
  to.cacheRead += u.cacheRead;
  to.cacheWrite += u.cacheWrite;
  to.output += u.output;
  to.tokens += u.tokens;
  to.unpricedTurns += u.unpricedTurns;
  to.lastTs = Math.max(to.lastTs, u.lastTs);
  if (u.costUsd !== null) to.costUsd = +((to.costUsd ?? 0) + u.costUsd).toFixed(6);
  if (u.savedUsd !== null) to.savedUsd = +((to.savedUsd ?? 0) + u.savedUsd).toFixed(6);
}

function equivalentCostUsd(r: UsageRow): { cost: number; saved: number } | null {
  const { pricing, family } = resolveModelPricing(r.model, Date.parse(`${r.day}T12:00:00`));
  if (!pricing) return null;
  const premium = r.tier === 'fast' ? 2 : r.tier === 'long' && /haiku-5-5/.test(r.model) ? 5 : 1;
  const [write5m, write1h] = family === 'Claude' ? [1.25, 2] : family === 'GPT' ? [1.25, 1.25] : [1, 1];
  const input = pricing.input * (r.input + r.cacheWrite5m * write5m + r.cacheWrite1h * write1h);
  const surcharge = pricing.input * (r.cacheWrite5m * (write5m - 1) + r.cacheWrite1h * (write1h - 1));
  return {
    cost: (premium * (input + pricing.cache * r.cacheRead + pricing.output * r.output)) / 1_000_000,
    saved: (premium * ((pricing.input - pricing.cache) * r.cacheRead - surcharge)) / 1_000_000,
  };
}

function rowUsage(r: UsageRow): UsageTotals {
  const price = equivalentCostUsd(r);
  const cacheWrite = r.cacheWrite5m + r.cacheWrite1h;
  return {
    turns: r.turns,
    input: r.input,
    cacheRead: r.cacheRead,
    cacheWrite,
    output: r.output,
    tokens: r.input + r.cacheRead + cacheWrite + r.output,
    costUsd: price && price.cost,
    savedUsd: price && price.saved,
    unpricedTurns: price ? 0 : r.turns,
    lastTs: r.lastTs,
  };
}

function proxyUsage(s: UsageStepRecord): UsageTotals {
  return {
    turns: 1,
    input: s.inputTokens,
    cacheRead: s.cacheReadTokens,
    cacheWrite: 0,
    output: s.outputTokens,
    tokens: s.totalTokens,
    costUsd: s.costUsd,
    savedUsd: s.cacheSavingsUsd ?? null,
    unpricedTurns: s.costUsd === null ? 1 : 0,
    lastTs: s.createdAtMs,
  };
}

const cleanDir = (dir: string) =>
  dir.replace(/[\\/]+$/, '').replace(/^([a-z]):/, (_, d: string) => `${d.toUpperCase()}:`);
const botOf = (dir: string) => /[\\/]\.orca[\\/]bots[\\/]([^\\/]+)/i.exec(dir)?.[1] || '';

interface Placed {
  agent: SystemAgent;
  account: string;
  model: string;
  session: string;
  dir: string;
  day: string;
  hour: string;
  usage: UsageTotals;
}

function groupBy(entries: Placed[], keyOf: (p: Placed) => string, name: (p: Placed) => { label: string; sub: string }): GroupRow[] {
  const rows = new Map<string, GroupRow>();
  for (const p of entries) {
    const key = keyOf(p);
    const row = rows.get(key) || { key, ...name(p), ...emptyTotals() };
    addUsage(row, p.usage);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.tokens - a.tokens);
}

function cellsBy(entries: Placed[], keyOf: (p: Placed) => string): UsageCell[] {
  const cells = new Map<string, UsageTotals & { key: string; agent: string }>();
  for (const p of entries) {
    const key = keyOf(p);
    const cell = cells.get(`${key}|${p.agent}`) || { key, agent: p.agent, ...emptyTotals() };
    addUsage(cell, p.usage);
    cells.set(`${key}|${p.agent}`, cell);
  }
  return [...cells.values()].map(({ key, agent, turns, tokens, costUsd, unpricedTurns }) => ({ key, agent, turns, tokens, costUsd, unpricedTurns }));
}

function sumUsage(entries: Placed[]): UsageTotals {
  const total = emptyTotals();
  for (const p of entries) addUsage(total, p.usage);
  return total;
}

const folderRows = (entries: Placed[]): GroupRow[] =>
  groupBy(entries, (p) => p.dir.toLowerCase(), (p) => ({ label: p.dir || 'Nhật ký không ghi thư mục', sub: '' }));

function topRows(rows: GroupRow[]): GroupRow[] {
  const keep = new Set<GroupRow>();
  for (const by of ['tokens', 'costUsd', 'turns'] as const) {
    for (const r of [...rows].sort((a, b) => (b[by] ?? 0) - (a[by] ?? 0)).slice(0, MAX_ROWS)) keep.add(r);
  }
  return rows.filter((r) => keep.has(r));
}

function dayKeys(fromMs: number, toMs: number): string[] {
  const keys: string[] = [];
  const d = new Date(dayStart(fromMs));
  while (d.getTime() <= toMs) {
    keys.push(dayKey(d.getTime()));
    d.setDate(d.getDate() + 1);
  }
  return keys;
}

export class SystemMonitor {
  private scanState = { active: false, doneBytes: 0, totalBytes: 0 };
  private scan: ScanResult | null = null;
  private extraLimits = new Map<string, Limit[]>();
  private limitProblem = '';
  private running: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onTick: ((changed: boolean) => void) | null = null;
  private idleSec = 0;
  private watchSec = 0;
  private quietTicks = 0;
  private limitsReadAt = 0;
  private limitsMark = '';
  private limitsDoubt = false;
  private cached: { rev: number; at: number; rows: UsageRow[] } | null = null;
  private readonly home: string;
  private readonly orcaDir: string;
  private readonly now: () => number;

  static async create(options: MonitorOptions): Promise<SystemMonitor> {
    mkdirSync(options.dataDir, { recursive: true });
    const monitor = new SystemMonitor(options, await UsageStore.open(join(options.dataDir, 'system-index.db')));
    await monitor.readLimits(true);
    return monitor;
  }

  private constructor(private options: MonitorOptions, private store: UsageStore) {
    this.home = options.home || homedir();
    this.orcaDir = options.orcaDir || defaultOrcaDir(this.home);
    this.now = options.now || Date.now;
  }

  private scanEverySec(): number {
    return this.options.scanIntervalSec?.() ?? DEFAULT_SCAN_SEC;
  }

  start(onTick: (changed: boolean) => void): void {
    this.onTick = onTick;
    this.timer = setInterval(() => this.tick(), TICK_SEC * 1000);
    this.timer.unref?.();
  }

  watch(now = false): void {
    const reopened = this.watchSec <= 0;
    this.watchSec = WATCH_SEC;
    if (now || reopened) setTimeout(() => this.tick(true), 0).unref?.();
  }

  private tick(force = false): void {
    if (!this.store.isOpen || !this.onTick) return;
    if (!force) {
      this.idleSec += TICK_SEC;
      this.watchSec -= TICK_SEC;
    }
    const every = this.scanEverySec();
    const due = this.watchSec > 0 ? Math.min(every, LIVE_SCAN_SEC) : this.scan ? every : FIRST_SCAN_SEC;
    if (every > 0 && !this.running && (force || this.idleSec >= due)) {
      this.idleSec = 0;
      void this.refresh().then((changed) => {
        this.idleSec = 0;
        this.report(changed || force);
      });
      return;
    }
    void this.readLimits().then((changed) => {
      this.quietTicks = changed ? 0 : this.quietTicks + 1;
      if (!changed && this.quietTicks < QUIET_TICKS) return;
      this.quietTicks = 0;
      if (this.store.isOpen) this.report(changed);
    });
  }

  private report(changed: boolean): void {
    try {
      this.onTick?.(changed);
    } catch (err) {
      this.options.log?.(`system tick: ${err instanceof Error ? err.message : 'lỗi'}`);
    }
  }

  private async readLimits(force = false): Promise<boolean> {
    try {
      const st = lstatSync(join(this.orcaDir, 'orca-usage-readings.json'), { throwIfNoEntry: false });
      const mark = st ? `${st.mtimeMs}|${st.size}` : '';
      const now = this.now();
      if (!force && !this.limitsDoubt && mark === this.limitsMark && now - this.limitsReadAt < LIMITS_REREAD_MS) return false;
      this.limitsReadAt = now;
      const got = await orcaReadings(this.orcaDir).collect(now);
      const held = this.extraLimits.get(ORCA_READINGS) || [];
      this.limitsMark = mark;
      this.limitsDoubt = Boolean(got.problem) && held.length > 0 && !this.limitsDoubt;
      if (this.limitsDoubt) return false;
      const before = JSON.stringify([held, this.limitProblem]);
      this.extraLimits.set(ORCA_READINGS, got.limits || []);
      this.limitProblem = got.problem ?? '';
      return before !== JSON.stringify([got.limits, this.limitProblem]);
    } catch {
      this.options.log?.(`system source ${ORCA_READINGS}: lỗi`);
      return false;
    }
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    try {
      this.store.close();
    } finally {
      await this.running;
    }
  }

  private roots(): ScanRoots {
    const profiles = join(this.orcaDir, 'claude-profiles');
    const codexAccounts = join(this.orcaDir, 'codex-accounts');
    const agySessions = join(this.orcaDir, 'agy-sessions');
    const gemini = join(this.home, '.gemini');
    const codexHomes = [join(this.home, '.codex'), ...dirNames(codexAccounts).map((id) => join(codexAccounts, id, 'home'))];
    return {
      claude: [
        join(this.home, '.claude', 'projects'),
        ...dirNames(profiles).map((id) => join(profiles, id, 'home', 'projects')),
      ],
      codex: codexHomes.flatMap((h) => [join(h, 'sessions'), join(h, 'archived_sessions')]),
      antigravity: [
        { dir: join(gemini, 'antigravity', 'brain'), agent: 'antigravity' },
        { dir: join(gemini, 'antigravity-ide', 'brain'), agent: 'antigravity' },
        { dir: join(gemini, 'antigravity-cli', 'brain'), agent: 'agy' },
        ...dirNames(agySessions).map((id) => ({ dir: join(agySessions, id, 'brain'), agent: 'agy' as const })),
        ...(this.options.extraAntigravityDirs || []).map((dir) => ({ dir, agent: 'antigravity' as const })),
      ],
      gemini: [join(gemini, 'tmp')],
      opencodeDb: join(this.home, '.local', 'share', 'opencode', 'opencode.db'),
    };
  }

  refresh(): Promise<boolean> {
    this.running ??= this.doRefresh()
      .catch((err) => {
        if (this.store.isOpen) this.options.log?.(`system refresh: ${err instanceof Error ? err.message : 'lỗi'}`);
        return false;
      })
      .finally(() => {
        this.running = null;
        this.scanState = { active: false, doneBytes: 0, totalBytes: 0 };
      });
    return this.running;
  }

  private async doRefresh(): Promise<boolean> {
    const limitsBefore = JSON.stringify([...this.extraLimits]);
    await this.readLimits(true);
    for (const source of this.options.sources || []) {
      try {
        const got = await source.collect(this.now());
        if (!this.store.isOpen) return false;
        if (got.limits) this.extraLimits.set(source.id, got.limits);
        if (got.launches) this.store.saveLaunches(got.launches);
      } catch {
        this.options.log?.(`system source ${source.id}: lỗi`);
      }
    }
    this.scanState.active = true;
    const first = !this.scan;
    const scan = await this.store.scan(this.roots(), this.now(), (doneBytes, totalBytes) => {
      this.scanState = { active: true, doneBytes, totalBytes };
    });
    if (!this.store.isOpen) return false;
    this.scan = scan;
    if (scan.errors > 0) this.options.log?.(`system scan: ${scan.errors} tệp đọc lỗi, sẽ thử lại lượt sau`);
    const summary = { at: this.now(), ms: scan.ms, bytes: scan.bytes, files: scan.files };
    if (!this.store.getMeta('firstScan')) this.store.setMeta('firstScan', summary);
    this.store.setMeta('lastScan', summary);
    return first || scan.changed || limitsBefore !== JSON.stringify([...this.extraLimits]);
  }

  private rangeStart(range: RangeId): number {
    if (range === 'today') return dayStart(this.now());
    if (range !== 'all') return this.now() - RANGE_DAYS[range] * DAY_MS;
    const d = new Date(dayStart(this.now()));
    d.setDate(d.getDate() - WINDOW_DAYS + 1);
    return d.getTime();
  }

  private outsideProxy(input: SnapshotInput): UsageStepRecord[] {
    const from = this.rangeStart('all');
    return input.proxySteps.filter(
      (s) => s.createdAtMs >= from && !this.store.hasMatchingTurn(s.createdAtMs, s.outputTokens, s.totalTokens)
    );
  }

  private entries(range: RangeId, proxied: UsageStepRecord[], dirs: Map<string, string>): Placed[] {
    const from = this.rangeStart(range);
    return [
      ...this.rows(range).map((r) => ({ ...r, dir: cleanDir(dirs.get(r.session) || ''), usage: rowUsage(r) })),
      ...proxied
        .filter((s) => s.createdAtMs >= from)
        .map((s) => ({
          agent: 'api' as const,
          account: s.providerId || s.client,
          model: s.modelId,
          session: s.sessionId,
          dir: '',
          day: dayKey(s.createdAtMs),
          hour: String(new Date(s.createdAtMs).getHours()).padStart(2, '0'),
          usage: proxyUsage(s),
        })),
    ];
  }

  private rows(range: RangeId): UsageRow[] {
    const now = this.now();
    const rev = this.store.revision;
    const hit = this.cached;
    const today = dayStart(now);
    const stale = !hit || now - hit.at >= 10 * 60_000 || today !== dayStart(hit.at);
    if (stale || hit.rev !== rev) {
      const marks = RANGES.slice(0, -1).map((r) => this.rangeStart(r));
      const until = now + 60_000;
      const onlyToday = this.store.takeOldestTouched() >= today && !stale;
      this.cached = onlyToday
        ? { rev, at: hit.at, rows: [...hit.rows.filter((r) => r.slot > 0), ...this.store.query(today, until, marks)] }
        : { rev, at: now, rows: this.store.query(this.rangeStart('all'), until, marks) };
    }
    const last = RANGES.indexOf(range);
    return this.cached!.rows.filter((r) => r.slot <= last);
  }

  private accountLabel(agent: string, account: string, input: SnapshotInput): string {
    if (agent === 'api') return input.providers.find((p) => p.id === account)?.name || account;
    if (account === 'default') return 'Hồ sơ mặc định của máy';
    if (account) return `Hồ sơ ${account.slice(0, 8)}`;
    if (agent === 'claude') return `Gộp chung ${dirNames(join(this.orcaDir, 'claude-profiles')).length} hồ sơ Orca và mặc định máy`;
    if (agent === 'codex') return `Gộp chung ${dirNames(join(this.orcaDir, 'codex-accounts')).length} hồ sơ Orca và mặc định máy`;
    return 'Gộp chung mọi tài khoản';
  }

  private limits(input: SnapshotInput): Limit[] {
    const own = [...this.extraLimits.values()].flat();
    const newest = (list: Array<{ readAt: number }>) => Math.max(0, ...list.map((l) => l.readAt));
    const logged = this.store.codexLimits();
    const viaOrca = own.filter((l) => l.source === ORCA_READINGS && l.agent === 'codex');
    const result: Limit[] = newest(viaOrca) > newest(logged) ? [] : logged.map((l) => ({
      agent: 'codex',
      account: l.account,
      pool: '',
      windowMinutes: l.windowMinutes,
      usedPct: l.usedPct,
      resetsAt: l.resetsAt,
      readAt: l.readAt,
      status: 'measured',
      source: 'codex-log',
    }));
    result.push(...own.filter((l) => result.length === 0 || !viaOrca.includes(l)));
    const today = new Date(this.now());
    for (const p of input.providers) {
      if (!p.enabled || !p.monthlyBudgetUsd) continue;
      const billed = p.sync?.usageMonthlyUsd;
      const metered = p.proxyStats?.costMonthUsd ?? 0;
      const unpriced = typeof billed === 'number' ? 0 : (p.proxyStats?.unpricedMonth ?? 0);
      const known = typeof billed === 'number' || metered > 0 || (input.proxyRunning && unpriced === 0);
      const reason =
        unpriced > 0
          ? `Tháng này có ${unpriced.toLocaleString('vi-VN')} lượt qua proxy dùng model chưa có giá, chưa tính vào chi tiêu`
          : known
            ? ''
            : 'Nhà cung cấp không trả số chi tiêu và proxy đang tắt';
      const spend = billed ?? metered;
      result.push({
        agent: 'api',
        account: p.id,
        pool: 'Ngân sách tháng',
        windowMinutes: 43_200,
        usedPct: known ? +((spend / p.monthlyBudgetUsd) * 100).toFixed(1) : null,
        resetsAt: new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime(),
        readAt: this.now(),
        status: !known ? 'unavailable' : typeof billed === 'number' ? 'measured' : 'estimated',
        source: 'budget',
        ...(reason ? { reason } : {}),
      });
    }
    return mergeLimits(result, this.now());
  }

  tightest(input: SnapshotInput): SystemSnapshot['tightest'] {
    const limits = this.limits(input);
    const active = new Map<string, Limit>();
    for (const l of limits) {
      if (l.source === ORCA_READINGS && l.readAt >= (active.get(l.agent)?.readAt ?? 0)) active.set(l.agent, l);
    }
    const best = tightestLimit(limits.filter((l) => l.source !== ORCA_READINGS || l.account === active.get(l.agent)?.account));
    if (!best) return null;
    const label = best.agent === 'codex' && !best.account ? LATEST_CODEX : this.accountLabel(best.agent, best.account, input);
    return { ...best, label };
  }

  snapshot(range: SystemRange, input: SnapshotInput): SystemSnapshot {
    const entries = this.entries(range, this.outsideProxy(input), this.store.sessionDirs());
    const name = (p: Placed) => agentLabel(p.agent);
    const groups: Record<GroupDim, GroupRow[]> = {
      agent: groupBy(entries, (p) => p.agent, (p) => ({ label: name(p), sub: '' })),
      account: groupBy(entries, (p) => `${p.agent}|${p.account}`, (p) => ({ label: this.accountLabel(p.agent, p.account, input), sub: name(p) })),
      model: groupBy(entries, (p) => p.model, (p) => ({ label: p.model, sub: name(p) })),
      bot: groupBy(entries, (p) => botOf(p.dir), (p) => ({ label: botOf(p.dir) || 'Không phải bot', sub: '' })),
      session: this.sessionRows(entries),
      workspace: folderRows(entries),
    };
    const dims = Object.keys(groups) as GroupDim[];
    const perDim = <T>(read: (dim: GroupDim) => T) => Object.fromEntries(dims.map((dim) => [dim, read(dim)])) as Record<GroupDim, T>;
    const limits = this.limits(input);
    return {
      generatedAt: this.now(),
      range,
      scanning: { ...this.scanState },
      firstScan: this.store.getMeta('firstScan'),
      lastScan: this.store.getMeta('lastScan'),
      totals: sumUsage(entries),
      apiTotals: sumUsage(entries.filter((p) => p.agent === 'api')),
      groups: perDim((dim) => groups[dim].slice(0, MAX_ROWS)),
      hidden: perDim((dim) => Math.max(0, groups[dim].length - MAX_ROWS)),
      days: cellsBy(entries, (p) => p.day)
        .map((c) => ({ day: c.key, agent: c.agent as SystemAgent, tokens: c.tokens, costUsd: c.costUsd ?? 0 }))
        .sort((a, b) => a.day.localeCompare(b.day)),
      accounts: this.accountCards(limits, new Map(groups.account.map((r) => [r.key, r])), input),
      tightest: this.tightest(input),
      sources: this.sources(limits, input),
    };
  }

  private sessionRows(entries: Placed[]): GroupRow[] {
    return groupBy(entries, (p) => p.session, (p) => ({
      label: p.session.slice(0, 8),
      sub: [agentLabel(p.agent), botOf(p.dir) || p.dir].filter(Boolean).join(' · '),
    }));
  }

  usage(ask: { range: RangeId; agent: string }, input: SnapshotInput): UsageBoard {
    const now = this.now();
    const dirs = this.store.sessionDirs();
    const proxied = this.outsideProxy(input);
    const read = new Map<RangeId, Placed[]>();
    const entries = (range: RangeId): Placed[] => {
      const got = read.get(range) || this.entries(range, proxied, dirs);
      read.set(range, got);
      return got;
    };
    const own = (list: Placed[]) => (ask.agent ? list.filter((p) => p.agent === ask.agent) : list);
    const picked = own(entries(ask.range));
    const models = groupBy(picked, (p) => p.model, (p) => ({ label: p.model, sub: agentLabel(p.agent) }));
    const sessions = this.sessionRows(picked);
    const folders = folderRows(picked);
    const today = dayKey(now);
    const windowed = entries('all');
    const seen = new Set<string>(windowed.map((p) => p.agent));
    const [newest] = this.turns(this.rangeStart('all'), '', 1, proxied, dirs);
    return {
      generatedAt: now,
      range: ask.range,
      agent: ask.agent,
      agents: [...READABLE, 'api'].filter((id) => seen.has(id)).map((id) => ({ id, label: agentLabel(id) })),
      totals: sumUsage(picked),
      keys:
        ask.range === 'today'
          ? Array.from({ length: new Date(now).getHours() + 1 }, (_, h) => `${today} ${String(h).padStart(2, '0')}:00`)
          : dayKeys(this.rangeStart(ask.range), now),
      series: cellsBy(picked, (p) => (ask.range === 'today' ? `${p.day} ${p.hour}:00` : p.day)),
      heat: { days: dayKeys(this.rangeStart('all'), now), cells: cellsBy(own(windowed), (p) => p.day) },
      models: topRows(models),
      sessions: topRows(sessions),
      folders: topRows(folders),
      hidden: {
        models: Math.max(0, models.length - MAX_ROWS),
        sessions: Math.max(0, sessions.length - MAX_ROWS),
        folders: Math.max(0, folders.length - MAX_ROWS),
      },
      turns: this.turns(this.rangeStart(ask.range), ask.agent, MAX_TURNS, proxied, dirs),
      overview: {
        today: sumUsage(entries('today')),
        week: sumUsage(entries('7d')),
        weekKeys: dayKeys(this.rangeStart('7d'), now),
        weekSeries: cellsBy(entries('7d'), (p) => p.day),
        weekCache: dayKeys(this.rangeStart('7d'), now).map((day) => {
          const u = sumUsage(entries('7d').filter((p) => p.day === day));
          const prompt = u.input + u.cacheRead + u.cacheWrite;
          return prompt > 0 ? (u.cacheRead / prompt) * 100 : null;
        }),
        active: this.activeSessions(proxied, dirs),
        latest: newest
          ? {
              agent: newest.agent,
              label: agentLabel(newest.agent),
              session: newest.session,
              usage: sumUsage(windowed.filter((p) => p.session === newest.session && p.agent === newest.agent)),
              turn: newest,
            }
          : null,
        limits: this.agentLimits(input),
      },
      scanning: { ...this.scanState },
      scanOff: this.scanEverySec() <= 0,
      lastScan: this.store.getMeta('lastScan'),
    };
  }

  private activeSessions(proxied: UsageStepRecord[], dirs: Map<string, string>): ActiveSession[] {
    const since = this.now() - ACTIVE_MS;
    const seen = new Map<string, ActiveSession>();
    for (const r of this.turns(since, '', MAX_RECENT, proxied, dirs)) {
      const key = `${r.agent}|${r.session}`;
      const known = seen.get(key);
      if (!known) seen.set(key, { agent: r.agent, label: agentLabel(r.agent), session: r.session, dir: r.dir, model: r.model, lastTs: r.ts, turns: [r] });
      else if (!known.turns.some((t) => t.model === r.model)) known.turns.push(r);
    }
    return [...seen.values()].slice(0, MAX_ACTIVE);
  }

  private turns(from: number, agent: string, limit: number, proxied: UsageStepRecord[], dirs: Map<string, string>): TurnRow[] {
    const row = (id: string, at: Pick<Placed, 'agent' | 'session' | 'model'>, u: UsageTotals): TurnRow => {
      const contextTokens = u.input + u.cacheRead + u.cacheWrite;
      const listedLimit = resolveModelPricing(at.model, u.lastTs).pricing?.contextLimit || null;
      const contextLimit = listedLimit !== null && contextTokens <= listedLimit ? listedLimit : null;
      return {
        id,
        agent: at.agent,
        ts: u.lastTs,
        session: at.session,
        dir: cleanDir(dirs.get(at.session) || ''),
        model: at.model,
        input: u.input,
        cacheRead: u.cacheRead,
        cacheWrite: u.cacheWrite,
        output: u.output,
        tokens: u.tokens,
        costUsd: u.costUsd,
        savedUsd: u.savedUsd,
        contextLimit,
        flags: detectStepAnomalies({
          status: 'DONE',
          isCompaction: false,
          contextTokens,
          cacheHitRate: contextTokens > 0 ? u.cacheRead / contextTokens : null,
          contextPct: contextLimit ? (contextTokens / contextLimit) * 100 : null,
          costUsd: u.costUsd,
        }),
      };
    };
    const logged = agent === 'api' ? [] : this.store.recent(from, this.now() + 60_000, agent, limit).map((r) => row(r.key, r, rowUsage(r)));
    const viaProxy = agent && agent !== 'api' ? [] : proxied.filter((s) => s.createdAtMs >= from);
    return [
      ...logged,
      ...viaProxy.map((s) => row(s.id, { agent: 'api', session: s.sessionId, model: s.modelId }, proxyUsage(s))),
    ]
      .sort((a, b) => b.ts - a.ts)
      .slice(0, limit);
  }

  private limitGap(agent: string, limits: Limit[]): string {
    if (agent === 'agy' && limits.some((l) => l.agent === 'antigravity')) return 'Orca ghi hạn mức chung ở nhóm Antigravity';
    if (!['claude', 'codex', 'antigravity', 'agy'].includes(agent)) return NO_LIMIT;
    return this.limitProblem || 'Chưa lấy được: Orca chưa ghi số hạn mức nào';
  }

  private byAccount(limits: Limit[]): Array<{ id: string; limits: Limit[]; reason: string; renewedAt: number | null }> {
    const newest = (list: Limit[]) => Math.max(...list.map((l) => l.readAt));
    return [...new Set(limits.map((l) => l.account))]
      .map((account) => limits.filter((l) => l.account === account).sort((a, b) => a.pool.localeCompare(b.pool) || a.windowMinutes - b.windowMinutes))
      .sort((a, b) => newest(b) - newest(a))
      .map((own) => {
        const over = own.every((l) => l.source === ORCA_READINGS && l.usedPct === null);
        const last = own.reduce((a, b) => (b.readAt > a.readAt ? b : a));
        const resets = own.map((l) => l.resetsAt ?? Infinity);
        const latest = Math.max(...resets);
        return {
          id: own[0].account,
          limits: over ? [] : own,
          reason: over ? last.reason || '' : '',
          renewedAt: over && latest <= this.now() && this.now() - latest < DAY_MS ? latest : null,
        };
      });
  }

  measuresLimit(agent: string): boolean {
    return (this.extraLimits.get(ORCA_READINGS) || []).some((l) => l.agent === agent && l.usedPct !== null);
  }

  private agentLimits(input: SnapshotInput): AgentLimits[] {
    const limits = this.limits(input);
    return [...new Set([...READABLE, 'api', ...limits.map((l) => l.agent)])].flatMap((agent): AgentLimits[] => {
      const own = limits.filter((l) => l.agent === agent);
      const label = agentLabel(agent);
      if (own.length === 0) {
        return [{ agent, id: '', label, account: '', renewedAt: null, limits: [], reason: agent === 'api' ? 'Chưa đặt ngân sách tháng' : this.limitGap(agent, limits) }];
      }
      return this.byAccount(own).map((rest) => ({
        agent,
        label,
        account: agent === 'codex' && !rest.id ? LATEST_CODEX : this.accountLabel(agent, rest.id, input),
        ...rest,
      }));
    });
  }

  private accountCards(limits: Limit[], usage: Map<string, GroupRow>, input: SnapshotInput): AccountCard[] {
    const keys = new Set([...limits.map((l) => `${l.agent}|${l.account}`), ...usage.keys()]);
    const cards = [...keys].map((key): AccountCard => {
      const [agent, account] = key.split('|');
      const [mine] = this.byAccount(limits.filter((l) => l.agent === agent && l.account === account));
      const own = mine?.limits || [];
      const split = !mine && limits.some((l) => l.agent === agent && l.account);
      return {
        key,
        agent,
        label: this.accountLabel(agent, account, input),
        note: [
          account || agent === 'api' ? '' : `Tách theo tài khoản: ${PENDING.toLowerCase()}`,
          agent === 'codex' && !account && own.length > 0 ? `Hạn mức là của ${LATEST_CODEX.replace(/^T/, 't')}` : '',
        ].filter(Boolean).join(' · '),
        limits: own,
        limitReason: own.length > 0 || split ? '' : mine?.reason || (agent === 'api' ? 'Chưa đặt ngân sách tháng; số dư xem ở thẻ API' : this.limitGap(agent, limits)),
        usage: usage.get(key) || null,
      };
    });
    const worst = (c: AccountCard) => Math.max(-1, ...c.limits.map((l) => l.usedPct ?? -1));
    return cards.sort((a, b) => worst(b) - worst(a) || (b.usage?.tokens || 0) - (a.usage?.tokens || 0));
  }

  private sources(limits: Limit[], input: SnapshotInput): SourceRow[] {
    const month = new Map<string, { turns: number; lastTs: number }>();
    for (const r of this.rows('30d')) {
      const m = month.get(r.agent) || { turns: 0, lastTs: 0 };
      month.set(r.agent, { turns: m.turns + r.turns, lastTs: Math.max(m.lastTs, r.lastTs) });
    }
    const counted = new Map<string, { sessions: number; tokens: number }>();
    for (const s of input.orcaSessions || []) {
      const c = counted.get(s.agent) || { sessions: 0, tokens: 0 };
      counted.set(s.agent, { sessions: c.sessions + 1, tokens: c.tokens + (s.totalTokens || 0) });
    }
    const unread = [
      ['copilot', '.copilot'],
      ['cline', '.cline'],
      ['continue', '.continue'],
    ].filter(([, dir]) => existsSync(join(this.home, dir))).map(([id]) => id);

    const usageOf = (id: string): Measure => {
      if (id === 'api') {
        return input.proxySteps.length > 0
          ? { status: 'measured', reason: 'Đếm qua proxy cục bộ' }
          : { status: 'unavailable', reason: 'Chỉ đếm được khi bật proxy cục bộ; số dư xem ở thẻ API' };
      }
      if (month.get(id)?.turns) return { status: 'measured', reason: 'Đọc từ nhật ký phiên' };
      if (READABLE.includes(id as SystemAgent)) {
        const files = this.scan?.perAgent[id]?.files || 0;
        if (!this.scan) {
          return { status: 'unavailable', reason: this.scanEverySec() > 0 ? 'Chưa quét xong lần đầu' : 'Đã tắt quét nhật ký trong phần Cài đặt' };
        }
        return {
          status: 'unavailable',
          reason: files > 0 ? `Có ${files} tệp nhật ký, 30 ngày qua không lượt nào ghi token` : 'Không thấy nhật ký trên máy',
        };
      }
      const c = counted.get(id);
      if (c?.tokens) {
        return { status: 'measured', reason: `Orca đếm ${c.sessions} phiên, ${c.tokens.toLocaleString('vi-VN')} token; không tách vào, ra, cache` };
      }
      return { status: 'unavailable', reason: 'Có dữ liệu trên máy nhưng plugin chưa có bộ đọc' };
    };
    const limitsOf = (id: string): Measure => {
      const own = limits.filter((l) => l.agent === id);
      if (own.some((l) => l.status === 'measured')) return { status: 'measured', reason: own.some((l) => l.source === ORCA_READINGS) ? 'Orca ghi lại từ nhà cung cấp' : id === 'codex' ? 'Codex ghi trong nhật ký phiên' : '' };
      if (own.some((l) => l.status === 'estimated')) return { status: 'estimated', reason: 'Chi tiêu ước tính so với ngân sách tự đặt' };
      return { status: 'unavailable', reason: own[0]?.reason || (id === 'api' ? 'Chưa đặt ngân sách tháng' : this.limitGap(id, limits)) };
    };
    return [...new Set([...READABLE, 'api', ...unread, ...counted.keys()])].map((id) => ({
      id,
      label: agentLabel(id),
      usage: usageOf(id),
      limits: limitsOf(id),
      files: this.scan?.perAgent[id]?.files || 0,
      lastTs: month.get(id)?.lastTs || 0,
    }));
  }
}
