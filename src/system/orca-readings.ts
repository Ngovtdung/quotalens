import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clock } from './limits.js';
import type { ExtraSource, Limit } from './types.js';

export const ORCA_READINGS = 'orca-readings';
const MAX_BYTES = 1_048_576;
const SLACK_MS = 5 * 60_000;
const STALE_MS = 24 * 3_600_000;
const POOLS: Record<string, string> = {
  session: '',
  weekly: '',
  fableWeekly: 'Fable',
  'gemini-5h': 'Gemini',
  'gemini-weekly': 'Gemini',
  '3p-5h': 'Claude & GPT',
  '3p-weekly': 'Claude & GPT',
  Chat: 'Chat',
  Completions: 'Completions',
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const failed = (why: string) => ({ limits: [], problem: `Chưa lấy được: ${why}` });

export function orcaReadings(orcaDir: string): ExtraSource {
  const file = join(orcaDir, 'orca-usage-readings.json');
  return {
    id: ORCA_READINGS,
    async collect(nowMs) {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return failed('không thấy tệp hạn mức của Orca');
      if (stat.size > MAX_BYTES) return failed('tệp hạn mức của Orca lớn hơn 1 MB');
      let body: unknown;
      try {
        body = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return failed('không đọc được tệp hạn mức của Orca');
      }
      if (!isObject(body) || body.version !== 1 || !isObject(body.series)) return failed('tệp hạn mức của Orca đổi định dạng');
      return { limits: readSeries(body.series, nowMs) };
    },
  };
}

function readSeries(series: Record<string, unknown>, nowMs: number): Limit[] {
  const others = new Map<string, string>();
  const accountOf = (id: string) => {
    if (id === 'default') return id;
    if (UUID.test(id)) return id.slice(0, 8);
    if (!others.has(id)) others.set(id, `khác ${others.size + 1}`);
    return others.get(id)!;
  };
  const limits: Limit[] = [];
  for (const [key, value] of Object.entries(series)) {
    const [host, agent, id, window, ...rest] = key.split('|');
    if (host !== 'local' || !window || rest.length > 0 || !/^[a-z][a-z0-9-]{1,20}$/i.test(agent)) continue;
    if (!isObject(value) || !Number.isInteger(value.windowMinutes)) continue;
    const windowMinutes = value.windowMinutes as number;
    if (windowMinutes < 1 || windowMinutes > 44_640) continue;
    limits.push({
      agent,
      account: accountOf(id),
      pool: Object.hasOwn(POOLS, window) ? POOLS[window] : 'Cửa sổ khác',
      windowMinutes,
      source: ORCA_READINGS,
      ...lastPoint(value.points, windowMinutes, nowMs),
    });
  }
  const seenAt = new Map<string, number>();
  const who = (l: Limit) => `${l.agent}|${l.account}`;
  for (const l of limits) seenAt.set(who(l), Math.max(seenAt.get(who(l)) ?? 0, l.readAt));
  const usedUp = (l: Limit) => l.usedPct !== null && l.usedPct >= 100 && l.resetsAt !== null && l.resetsAt > nowMs;
  return limits.map((l) =>
    l.usedPct !== null && !usedUp(l) && nowMs - seenAt.get(who(l))! > STALE_MS
      ? { ...l, usedPct: null, status: 'unavailable', reason: `Số ghi lúc ${clock(l.readAt)}, quá 24 giờ chưa có số mới` }
      : l
  );
}

function lastPoint(points: unknown, windowMinutes: number, nowMs: number): Pick<Limit, 'usedPct' | 'resetsAt' | 'readAt' | 'status' | 'reason'> {
  const bad = (reason: string, readAt = 0) => ({ usedPct: null, resetsAt: null, readAt, status: 'unavailable' as const, reason });
  const last = Array.isArray(points) ? points[points.length - 1] : null;
  if (!Array.isArray(last)) return bad('Orca ghi số sai định dạng');
  const [at, pct, reset] = last as unknown[];
  const seconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!seconds(at) || at * 1000 > nowMs + SLACK_MS || typeof pct !== 'number' || !Number.isFinite(pct) || !(reset === null || seconds(reset))) {
    return bad('Orca ghi số sai định dạng');
  }
  const readAt = at * 1000;
  const resetsAt = reset === null ? null : reset * 1000;
  if (resetsAt !== null && (resetsAt < readAt - SLACK_MS || resetsAt > readAt + windowMinutes * 60_000 + SLACK_MS)) {
    return bad('Orca ghi giờ đặt lại không khớp độ dài cửa sổ', readAt);
  }
  return { usedPct: Math.min(100, Math.max(0, pct)), resetsAt, readAt, status: 'measured' };
}
