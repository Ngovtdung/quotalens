import type { SystemAgent } from './readers.js';
import type { LaunchData } from './store.js';

export type SystemRange = 'today' | '7d' | '30d';
export type MeasureStatus = 'measured' | 'estimated' | 'unavailable';
export type GroupDim = 'agent' | 'account' | 'model' | 'bot' | 'session' | 'workspace';

export interface Limit {
  agent: string;
  account: string;
  pool: string;
  windowMinutes: number;
  usedPct: number | null;
  resetsAt: number | null;
  readAt: number;
  status: MeasureStatus;
  source: string;
  reason?: string;
}

export interface ExtraSource {
  id: string;
  collect(nowMs: number): Promise<{ limits?: Limit[]; launches?: LaunchData }>;
}

export interface UsageTotals {
  turns: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  tokens: number;
  costUsd: number | null;
  unpricedTurns: number;
  lastTs: number;
}

export interface GroupRow extends UsageTotals {
  key: string;
  label: string;
  sub: string;
}

export interface AccountCard {
  key: string;
  agent: string;
  label: string;
  note: string;
  limits: Limit[];
  limitReason: string;
  usage: UsageTotals | null;
}

export interface Measure {
  status: MeasureStatus;
  reason: string;
}

export interface SourceRow {
  id: string;
  label: string;
  usage: Measure;
  limits: Measure;
  files: number;
  lastTs: number;
}

export interface ScanSummary {
  at: number;
  ms: number;
  bytes: number;
  files: number;
}

export interface SystemSnapshot {
  generatedAt: number;
  range: SystemRange;
  scanning: { active: boolean; doneBytes: number; totalBytes: number };
  firstScan: ScanSummary | null;
  lastScan: ScanSummary | null;
  totals: UsageTotals;
  apiTotals: UsageTotals;
  groups: Record<GroupDim, GroupRow[]>;
  hidden: Record<GroupDim, number>;
  days: Array<{ day: string; agent: SystemAgent; tokens: number; costUsd: number }>;
  accounts: AccountCard[];
  tightest: (Limit & { label: string }) | null;
  sources: SourceRow[];
}
