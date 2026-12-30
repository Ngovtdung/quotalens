import type { Limit } from './types.js';

export const clock = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}`;
};

export function mergeLimits(limits: Limit[], nowMs: number): Limit[] {
  const latest = new Map<string, Limit>();
  for (const l of limits) {
    const key = [l.agent, l.account, l.pool, l.windowMinutes].join('|');
    const prev = latest.get(key);
    if (!prev || l.readAt >= prev.readAt) latest.set(key, l);
  }
  return [...latest.values()].map((l) => {
    const endsAt = l.resetsAt ?? l.readAt + l.windowMinutes * 60_000;
    if (endsAt > nowMs || l.reason) return l;
    return {
      ...l,
      usedPct: null,
      status: 'unavailable',
      reason: `Số ghi lúc ${clock(l.readAt)} đã qua giờ đặt lại, chưa có số mới`,
    };
  });
}

export function tightestLimit(limits: Limit[]): Limit | null {
  let best: Limit | null = null;
  for (const l of limits) {
    if (l.usedPct !== null && (!best || l.usedPct > (best.usedPct as number))) best = l;
  }
  return best;
}
