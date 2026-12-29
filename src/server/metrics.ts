import type { AnomalyCode, UsageStepRecord } from '../shared/types.js';

export const MIN_SPEED_DURATION_SECONDS = 0.5;
export const MIN_MEAN_OUTPUT_TOKENS = 50;
export const MAX_ESTIMATED_STEP_DURATION_SECONDS = 300;
export const LOW_CACHE_MIN_CONTEXT_TOKENS = 10_000;
export const LOW_CACHE_THRESHOLD = 0.5;
export const HIGH_CONTEXT_PCT = 80;
export const HIGH_COST_STEP_USD = 0.25;

/**
 * Parse an ISO-8601 timestamp into nanosecond BigInt precision so sub-millisecond
 * differences near the 0.5s speed validity threshold never suffer IEEE-754 rounding errors.
 */
export function parseTimestampNs(value: unknown): bigint | null {
  if (typeof value !== 'string' || !value) return null;
  const match = value
    .trim()
    .match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/i);
  if (!match) return null;
  const tz = match[3].toUpperCase() === 'Z' ? 'Z' : match[3].includes(':') ? match[3] : `${match[3].slice(0, 3)}:${match[3].slice(3)}`;
  const ms = Date.parse(match[1] + tz);
  if (!Number.isFinite(ms)) return null;
  const nanosPart = BigInt((match[2] || '').padEnd(9, '0'));
  return BigInt(ms) * 1_000_000n + nanosPart;
}

export function parseIsoMs(value: unknown): number {
  if (typeof value !== 'string' || !value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

export function requestDurationSec(startIso: unknown, endIso: unknown): number | null {
  const start = parseTimestampNs(startIso);
  const end = parseTimestampNs(endIso);
  if (start === null || end === null || start <= 0n || end < start) return null;
  return Number(end - start) / 1e9;
}

export function safeTokenCount(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const n = Number(value.trim());
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return 0;
}

/**
 * Estimate token count from UTF-8 text length (~3 UTF-8 bytes per token).
 * Used only for splitting approximate thinking share when explicit thinking_tokens is absent.
 */
export function estimateUtf8Tokens(text: unknown): number {
  if (typeof text !== 'string' || !text) return 0;
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

export function computeOutputTps(outputTokens: number, durationSec: number | null): number | null {
  if (durationSec === null || !Number.isFinite(durationSec) || durationSec < MIN_SPEED_DURATION_SECONDS) {
    return null;
  }
  if (outputTokens <= 0) return null;
  return +(outputTokens / durationSec).toFixed(1);
}

/**
 * Compute weighted mean output speed across valid, non-compaction steps
 * (duration >= 0.5s and outputTokens >= 50 to avoid short-reply TTFT skew).
 */
export function computeWeightedMeanTps(steps: UsageStepRecord[]): number | null {
  let totalOut = 0;
  let totalSec = 0;
  for (const s of steps) {
    if (s.isCompaction) continue;
    if (s.durationSec === null || s.durationSec < MIN_SPEED_DURATION_SECONDS) continue;
    if (s.outputTokens < MIN_MEAN_OUTPUT_TOKENS) continue;
    totalOut += s.outputTokens;
    totalSec += s.durationSec;
  }
  if (totalSec <= 0 || totalOut <= 0) return null;
  return +(totalOut / totalSec).toFixed(1);
}

export function detectStepAnomalies(step: {
  status: UsageStepRecord['status'];
  isCompaction: boolean;
  contextTokens: number;
  cacheHitRate: number | null;
  contextPct: number | null;
  costUsd: number | null;
}): AnomalyCode[] {
  const anomalies: AnomalyCode[] = [];
  if (step.status === 'ERROR') anomalies.push('ERROR');
  if (step.status === 'CANCELED' || step.status === 'INTERRUPTED') anomalies.push('CANCELED');
  if (step.isCompaction) anomalies.push('COMPACTION');
  if (
    step.contextTokens >= LOW_CACHE_MIN_CONTEXT_TOKENS &&
    step.cacheHitRate !== null &&
    step.cacheHitRate < LOW_CACHE_THRESHOLD
  ) {
    anomalies.push('LOW_CACHE');
  }
  if (step.contextPct !== null && step.contextPct >= HIGH_CONTEXT_PCT) {
    anomalies.push('HIGH_CONTEXT');
  }
  if (step.costUsd !== null && step.costUsd >= HIGH_COST_STEP_USD) {
    anomalies.push('HIGH_COST');
  }
  return anomalies;
}

export function extractSessionTitle(rawContent: unknown, fallbackId: string): string {
  if (typeof rawContent !== 'string' || !rawContent.trim()) {
    return `Session ${fallbackId.slice(0, 8)}`;
  }
  let text = rawContent;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '');
  }
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (!singleLine) return `Session ${fallbackId.slice(0, 8)}`;
  return singleLine.length > 72 ? `${singleLine.slice(0, 70)}…` : singleLine;
}

export function toLocalDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
