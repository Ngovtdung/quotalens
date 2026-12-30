import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveModelPricing } from '../shared/pricing-catalog.js';
import type { ProviderPublicConfig, UsageStepRecord } from '../shared/types.js';
import { mergeLimits, tightestLimit } from './limits.js';
import type { SystemAgent } from './readers.js';
import { UsageStore, type ScanResult, type ScanRoots, type UsageRow } from './store.js';
import type {
  AccountCard,
  ExtraSource,
  GroupDim,
  GroupRow,
  Limit,
  Measure,
  SourceRow,
  SystemRange,
  SystemSnapshot,
  UsageTotals,
} from './types.js';

export { mergeLimits, tightestLimit } from './limits.js';
export { UsageStore } from './store.js';

const DAY_MS = 86_400_000;
const POLL_MS = 60_000;
const MAX_ROWS = 40;
const PENDING = 'Chưa lấy được, chờ duyệt nguồn';
const NO_LIMIT = 'Nhật ký trên máy không ghi hạn mức';
const limitGap = (agent: string) => (['claude', 'codex', 'antigravity', 'agy'].includes(agent) ? PENDING : NO_LIMIT);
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
const agentLabel = (agent: string) => AGENT_LABELS[agent] || agent;

export interface MonitorOptions {
  dataDir: string;
  home?: string;
  orcaDir?: string;
  extraAntigravityDirs?: string[];
  sources?: ExtraSource[];
  now?: () => number;
  log?: (message: string) => void;
}

export interface SnapshotInput {
  providers: Array<Partial<ProviderPublicConfig> & { id: string; name: string }>;
  proxySteps: UsageStepRecord[];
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
}

function equivalentCostUsd(r: UsageRow): number | null {
  const { pricing, family } = resolveModelPricing(r.model, Date.parse(`${r.day}T12:00:00`));
  if (!pricing) return null;
  const premium = r.tier === 'fast' ? 2 : r.tier === 'long' && /haiku-5-5/.test(r.model) ? 5 : 1;
  const [write5m, write1h] = family === 'Claude' ? [1.25, 2] : family === 'GPT' ? [1.25, 1.25] : [1, 1];
  const input = pricing.input * (r.input + r.cacheWrite5m * write5m + r.cacheWrite1h * write1h);
  return (premium * (input + pricing.cache * r.cacheRead + pricing.output * r.output)) / 1_000_000;
}

function rowUsage(r: UsageRow): UsageTotals {
  const costUsd = equivalentCostUsd(r);
  const cacheWrite = r.cacheWrite5m + r.cacheWrite1h;
  return {
    turns: r.turns,
    input: r.input,
    cacheRead: r.cacheRead,
    cacheWrite,
    output: r.output,
    tokens: r.input + r.cacheRead + cacheWrite + r.output,
    costUsd,
    unpricedTurns: costUsd === null ? r.turns : 0,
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
  usage: UsageTotals;
}

export class SystemMonitor {
  private scanState = { active: false, doneBytes: 0, totalBytes: 0 };
  private scan: ScanResult | null = null;
  private extraLimits = new Map<string, Limit[]>();
  private running: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private revision = 0;
  private cached = new Map<SystemRange, { rev: number; from: number; rows: UsageRow[] }>();
  private readonly home: string;
  private readonly orcaDir: string;
  private readonly now: () => number;

  static async create(options: MonitorOptions): Promise<SystemMonitor> {
    mkdirSync(options.dataDir, { recursive: true });
    return new SystemMonitor(options, await UsageStore.open(join(options.dataDir, 'system-index.db')));
  }

  private constructor(private options: MonitorOptions, private store: UsageStore) {
    this.home = options.home || homedir();
    this.orcaDir = options.orcaDir || defaultOrcaDir(this.home);
    this.now = options.now || Date.now;
  }

  start(onChange: () => void): void {
    const tick = () => void this.refresh().then((changed) => changed && onChange());
    tick();
    this.timer = setInterval(tick, POLL_MS);
    this.timer.unref?.();
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.store.close();
    await this.running;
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
        join(this.orcaDir, 'background-run-usage', 'claude'),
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
    this.revision++;
    const summary = { at: this.now(), ms: scan.ms, bytes: scan.bytes, files: scan.files };
    if (!this.store.getMeta('firstScan')) this.store.setMeta('firstScan', summary);
    this.store.setMeta('lastScan', summary);
    return first || scan.changed || limitsBefore !== JSON.stringify([...this.extraLimits]);
  }

  private rangeStart(range: SystemRange): number {
    return range === 'today' ? dayStart(this.now()) : this.now() - (range === '7d' ? 7 : 30) * DAY_MS;
  }

  private rows(range: SystemRange): UsageRow[] {
    const hit = this.cached.get(range);
    const from = this.rangeStart(range);
    if (hit && hit.rev === this.revision && !this.scanState.active && from - hit.from < 10 * 60_000) return hit.rows;
    const rows = this.store.query(from, this.now() + 60_000);
    this.cached.set(range, { rev: this.revision, from, rows });
    return rows;
  }

  private accountLabel(agent: string, account: string, input: SnapshotInput): string {
    if (agent === 'api') return input.providers.find((p) => p.id === account)?.name || account;
    if (account) return `Hồ sơ ${account.slice(0, 8)}`;
    if (agent === 'claude') return `Gộp chung ${dirNames(join(this.orcaDir, 'claude-profiles')).length} hồ sơ Orca và mặc định máy`;
    if (agent === 'codex') return `Gộp chung ${dirNames(join(this.orcaDir, 'codex-accounts')).length} hồ sơ Orca và mặc định máy`;
    return 'Gộp chung mọi tài khoản';
  }

  private limits(input: SnapshotInput): Limit[] {
    const result: Limit[] = this.store.codexLimits().map((l) => ({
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
    for (const own of this.extraLimits.values()) result.push(...own);
    const today = new Date(this.now());
    for (const p of input.providers) {
      if (!p.enabled || !p.monthlyBudgetUsd) continue;
      const billed = p.sync?.usageMonthlyUsd;
      const spend = billed ?? p.proxyStats?.costMonthUsd ?? 0;
      result.push({
        agent: 'api',
        account: p.id,
        pool: 'Ngân sách tháng',
        windowMinutes: 43_200,
        usedPct: +((spend / p.monthlyBudgetUsd) * 100).toFixed(1),
        resetsAt: new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime(),
        readAt: this.now(),
        status: typeof billed === 'number' ? 'measured' : 'estimated',
        source: 'budget',
      });
    }
    return mergeLimits(result, this.now());
  }

  tightest(input: SnapshotInput): SystemSnapshot['tightest'] {
    const best = tightestLimit(this.limits(input));
    return best && { ...best, label: this.accountLabel(best.agent, best.account, input) };
  }

  snapshot(range: SystemRange, input: SnapshotInput): SystemSnapshot {
    const totals = emptyTotals();
    const apiTotals = emptyTotals();
    const groups: Record<GroupDim, Map<string, GroupRow>> = {
      agent: new Map(),
      account: new Map(),
      model: new Map(),
      bot: new Map(),
      session: new Map(),
      workspace: new Map(),
    };
    const days = new Map<string, SystemSnapshot['days'][number]>();
    const place = (p: Placed) => {
      const add = (dim: GroupDim, key: string, label: string, sub: string) => {
        const row = groups[dim].get(key) || { key, label, sub, ...emptyTotals() };
        addUsage(row, p.usage);
        groups[dim].set(key, row);
      };
      const name = agentLabel(p.agent);
      const bot = botOf(p.dir);
      add('agent', p.agent, name, '');
      add('account', `${p.agent}|${p.account}`, this.accountLabel(p.agent, p.account, input), name);
      add('model', p.model, p.model, name);
      add('bot', bot, bot || 'Không phải bot', '');
      add('session', p.session, p.session.slice(0, 8), [name, bot || p.dir].filter(Boolean).join(' · '));
      add('workspace', p.dir.toLowerCase(), p.dir || 'Nhật ký không ghi thư mục', '');
      const bucket = days.get(`${p.day}|${p.agent}`) || { day: p.day, agent: p.agent, tokens: 0, costUsd: 0 };
      bucket.tokens += p.usage.tokens;
      bucket.costUsd += p.usage.costUsd ?? 0;
      days.set(`${p.day}|${p.agent}`, bucket);
    };

    const dirs = this.store.sessionDirs();
    for (const r of this.rows(range)) {
      const usage = rowUsage(r);
      addUsage(totals, usage);
      place({ ...r, dir: cleanDir(dirs.get(r.session) || ''), usage });
    }
    const from = this.rangeStart(range);
    for (const s of input.proxySteps) {
      if (s.createdAtMs < from || this.store.hasMatchingTurn(s.createdAtMs, s.outputTokens, s.totalTokens)) continue;
      const usage = proxyUsage(s);
      addUsage(apiTotals, usage);
      place({ agent: 'api', account: s.providerId || s.client, model: s.modelId, session: s.sessionId, dir: '', day: dayKey(s.createdAtMs), usage });
    }

    const sorted = (dim: GroupDim) => [...groups[dim].values()].sort((a, b) => b.tokens - a.tokens);
    const limits = this.limits(input);
    return {
      generatedAt: this.now(),
      range,
      scanning: { ...this.scanState },
      firstScan: this.store.getMeta('firstScan'),
      lastScan: this.store.getMeta('lastScan'),
      totals,
      apiTotals,
      groups: {
        agent: sorted('agent'),
        account: sorted('account'),
        model: sorted('model'),
        bot: sorted('bot'),
        session: sorted('session').slice(0, MAX_ROWS),
        workspace: sorted('workspace').slice(0, MAX_ROWS),
      },
      hiddenSessions: Math.max(0, groups.session.size - MAX_ROWS),
      days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)),
      accounts: this.accountCards(limits, groups.account, input),
      tightest: this.tightest(input),
      sources: this.sources(limits, input),
    };
  }

  private accountCards(limits: Limit[], usage: Map<string, GroupRow>, input: SnapshotInput): AccountCard[] {
    const keys = new Set([...limits.map((l) => `${l.agent}|${l.account}`), ...usage.keys()]);
    const cards = [...keys].map((key): AccountCard => {
      const [agent, account] = key.split('|');
      const own = limits
        .filter((l) => l.agent === agent && l.account === account)
        .sort((a, b) => a.pool.localeCompare(b.pool) || a.windowMinutes - b.windowMinutes);
      return {
        key,
        agent,
        label: this.accountLabel(agent, account, input),
        note: account || agent === 'api' ? '' : `Tách theo tài khoản: ${PENDING.toLowerCase()}`,
        limits: own,
        limitReason: own.length > 0 ? '' : agent === 'api' ? 'Chưa đặt ngân sách tháng; số dư xem ở thẻ API' : limitGap(agent),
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
        if (!this.scan) return { status: 'unavailable', reason: 'Đang quét lần đầu' };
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
      if (own.some((l) => l.status === 'measured')) return { status: 'measured', reason: id === 'codex' ? 'Codex ghi trong nhật ký phiên' : '' };
      if (own.some((l) => l.status === 'estimated')) return { status: 'estimated', reason: 'Chi tiêu ước tính so với ngân sách tự đặt' };
      return { status: 'unavailable', reason: own[0]?.reason || (id === 'api' ? 'Chưa đặt ngân sách tháng' : limitGap(id)) };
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
