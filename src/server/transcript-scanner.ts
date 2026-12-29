import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { computeStepCostUsd, resolveModelPricing } from '../shared/pricing-catalog.js';
import type { UsageStepRecord } from '../shared/types.js';
import {
  computeOutputTps,
  detectStepAnomalies,
  estimateUtf8Tokens,
  extractSessionTitle,
  MAX_ESTIMATED_STEP_DURATION_SECONDS,
  parseIsoMs,
  requestDurationSec,
  safeTokenCount,
} from './metrics.js';

export const TRANSCRIPT_COMPACT_MAX_BYTES = 24 * 1024 * 1024;
export const TRANSCRIPT_FULL_MAX_BYTES = 12 * 1024 * 1024;

interface RawTranscriptLine {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  createdAt?: string;
  finished_generating_at?: string;
  finishedGeneratingAt?: string;
  completed_at?: string;
  completedAt?: string;
  model?: string;
  generator_model?: string;
  response_model?: string;
  input_tokens?: number | string;
  cache_read_tokens?: number | string;
  output_tokens?: number | string;
  thinking_tokens?: number | string;
  content?: string;
  thinking?: string;
  error?: string | { message?: string };
}

interface CachedFileResult {
  mtimeMs: number;
  size: number;
  steps: UsageStepRecord[];
}

export interface TranscriptDirSpec {
  dir: string;
  client: string;
}

/**
 * Discover documented local Antigravity transcript roots (strictly read-only).
 * Does NOT touch config.json, internal SQLite DBs, CDP ports, or undocumented host RPCs.
 */
export function discoverDocumentedTranscriptDirs(extraDirs: string[] = []): TranscriptDirSpec[] {
  const geminiRoot = process.env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  const candidates: TranscriptDirSpec[] = [
    { dir: join(geminiRoot, 'antigravity', 'brain'), client: 'Antigravity App' },
    { dir: join(geminiRoot, 'antigravity-ide', 'brain'), client: 'Antigravity IDE' },
    { dir: join(geminiRoot, 'antigravity-cli', 'brain'), client: 'Antigravity CLI' },
  ];
  for (const extra of extraDirs) {
    const clean = String(extra || '').trim();
    if (clean) {
      candidates.push({ dir: clean, client: `Custom (${basename(clean)})` });
    }
  }
  const seen = new Set<string>();
  const existing: TranscriptDirSpec[] = [];
  for (const item of candidates) {
    const norm = item.dir.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    if (existsSync(item.dir)) {
      existing.push(item);
    }
  }
  return existing;
}

function resolveTranscriptFile(convDir: string): { path: string; maxBytes: number } | null {
  const logsDir = join(convDir, '.system_generated', 'logs');
  const compact = join(logsDir, 'transcript.jsonl');
  if (existsSync(compact)) {
    return { path: compact, maxBytes: TRANSCRIPT_COMPACT_MAX_BYTES };
  }
  const full = join(logsDir, 'transcript_full.jsonl');
  if (existsSync(full)) {
    return { path: full, maxBytes: TRANSCRIPT_FULL_MAX_BYTES };
  }
  // Support direct transcript.jsonl inside custom test/export directories
  const direct = join(convDir, 'transcript.jsonl');
  if (existsSync(direct)) {
    return { path: direct, maxBytes: TRANSCRIPT_COMPACT_MAX_BYTES };
  }
  return null;
}

export function parseTranscriptJsonlContent(
  rawText: string,
  sessionId: string,
  client: string
): UsageStepRecord[] {
  const parsedLines: RawTranscriptLine[] = [];
  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as RawTranscriptLine;
      if (obj && typeof obj === 'object') {
        parsedLines.push(obj);
      }
    } catch {
      // Skip incomplete trailing JSONL lines safely while a session is still writing
    }
  }

  let sessionTitle = `Session ${sessionId.slice(0, 8)}`;
  for (const line of parsedLines) {
    const t = String(line.type || '').toUpperCase();
    if (t === 'USER_INPUT' || t === 'CORTEX_STEP_TYPE_USER_INPUT') {
      sessionTitle = extractSessionTitle(line.content, sessionId);
      break;
    }
  }

  const steps: UsageStepRecord[] = [];
  let lastKnownModel = '';

  for (let i = 0; i < parsedLines.length; i++) {
    const line = parsedLines[i];
    const rawType = String(line.type || '').toUpperCase();
    const isCheckpoint = rawType === 'CHECKPOINT' || rawType === 'CORTEX_STEP_TYPE_CHECKPOINT';
    const hasTokens =
      line.input_tokens !== undefined ||
      line.cache_read_tokens !== undefined ||
      line.output_tokens !== undefined;

    if (!hasTokens && !isCheckpoint) {
      continue;
    }

    const inputTokens = safeTokenCount(line.input_tokens);
    const cacheReadTokens = safeTokenCount(line.cache_read_tokens);
    const outputTokens = safeTokenCount(line.output_tokens);
    const contextTokens = inputTokens + cacheReadTokens;
    const totalTokens = contextTokens + outputTokens;

    if (totalTokens === 0 && !isCheckpoint) {
      continue;
    }

    const createdAt = String(line.created_at || line.createdAt || '').trim();
    const createdAtMs = parseIsoMs(createdAt);
    if (!createdAtMs) continue;

    // Infer compaction model from nearest known step if omitted
    let rawModel = String(line.model || line.response_model || line.generator_model || '').trim();
    if (rawModel) {
      lastKnownModel = rawModel;
    } else if (isCheckpoint && lastKnownModel) {
      rawModel = lastKnownModel;
    } else {
      rawModel = 'unknown';
    }

    const resolved = resolveModelPricing(rawModel, createdAtMs);
    const { costUsd, cacheSavingsUsd } = computeStepCostUsd(
      inputTokens,
      cacheReadTokens,
      outputTokens,
      resolved.pricing
    );

    // Duration: prefer explicit finished timestamp; fallback conservatively to next step timestamp
    const explicitEnd =
      line.finished_generating_at ||
      line.finishedGeneratingAt ||
      line.completed_at ||
      line.completedAt ||
      '';
    let durationSec = explicitEnd ? requestDurationSec(createdAt, explicitEnd) : null;
    let durationEstimated = false;

    if (durationSec === null && i + 1 < parsedLines.length) {
      const nextCreated = parsedLines[i + 1].created_at || parsedLines[i + 1].createdAt || '';
      const est = requestDurationSec(createdAt, nextCreated);
      if (est !== null && est > 0 && est <= MAX_ESTIMATED_STEP_DURATION_SECONDS) {
        durationSec = est;
        durationEstimated = true;
      }
    }

    const tps = computeOutputTps(outputTokens, durationSec);

    const rawStatus = String(line.status || 'DONE').toUpperCase();
    const status: UsageStepRecord['status'] = /ERROR/.test(rawStatus)
      ? 'ERROR'
      : /CANCEL/.test(rawStatus)
        ? 'CANCELED'
        : /INTERRUPT/.test(rawStatus)
          ? 'INTERRUPTED'
          : 'DONE';

    const cacheHitRate = contextTokens > 0 ? +(cacheReadTokens / contextTokens).toFixed(4) : null;
    const contextLimit = resolved.pricing?.contextLimit ?? null;
    const contextPct =
      contextLimit && contextLimit > 0 ? +((contextTokens / contextLimit) * 100).toFixed(1) : null;

    let thinkingEstTokens = safeTokenCount(line.thinking_tokens);
    if (thinkingEstTokens === 0 && typeof line.thinking === 'string' && line.thinking.length > 0) {
      thinkingEstTokens = Math.min(outputTokens, estimateUtf8Tokens(line.thinking));
    }

    const stepIndex = Number.isFinite(Number(line.step_index)) ? Number(line.step_index) : i;
    const errorMessage =
      typeof line.error === 'string'
        ? line.error
        : line.error && typeof line.error === 'object' && typeof line.error.message === 'string'
          ? line.error.message
          : undefined;

    const anomalies = detectStepAnomalies({
      status,
      isCompaction: isCheckpoint,
      contextTokens,
      cacheHitRate,
      contextPct,
      costUsd,
    });

    steps.push({
      id: `local:${sessionId}:${stepIndex}:${i}`,
      source: 'local',
      client,
      sessionId,
      sessionTitle,
      stepIndex,
      type: rawType || 'PLANNER_RESPONSE',
      status,
      createdAt,
      createdAtMs,
      durationSec: durationSec !== null ? +durationSec.toFixed(3) : null,
      durationEstimated,
      ttftMs: null,
      tps,
      modelId: resolved.modelId,
      modelShort: resolved.short,
      family: resolved.family,
      inputTokens,
      cacheReadTokens,
      contextTokens,
      outputTokens,
      thinkingEstTokens,
      totalTokens,
      cacheHitRate,
      costUsd,
      cacheSavingsUsd,
      contextLimit,
      contextPct,
      isCompaction: isCheckpoint,
      anomalies,
      ...(errorMessage ? { errorMessage } : {}),
    });
  }

  return steps;
}

export class LocalTranscriptScanner {
  private cache = new Map<string, CachedFileResult>();

  scan(extraDirs: string[] = []): {
    steps: UsageStepRecord[];
    scannedDirs: string[];
    transcriptFiles: number;
    scanDurationMs: number;
  } {
    const startMs = Date.now();
    const dirSpecs = discoverDocumentedTranscriptDirs(extraDirs);
    const allSteps: UsageStepRecord[] = [];
    const seenPaths = new Set<string>();
    let transcriptFiles = 0;

    for (const spec of dirSpecs) {
      let entries: string[] = [];
      try {
        entries = readdirSync(spec.dir);
      } catch {
        continue;
      }
      for (const entryName of entries) {
        const convDir = join(spec.dir, entryName);
        let isDir = false;
        try {
          isDir = statSync(convDir).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) continue;

        const target = resolveTranscriptFile(convDir);
        if (!target) continue;

        let st;
        try {
          st = statSync(target.path);
        } catch {
          continue;
        }
        if (st.size <= 0 || st.size > target.maxBytes) continue;

        seenPaths.add(target.path);
        transcriptFiles++;

        const cached = this.cache.get(target.path);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          for (const s of cached.steps) allSteps.push(s);
          continue;
        }

        try {
          const rawText = readFileSync(target.path, 'utf8');
          const parsed = parseTranscriptJsonlContent(rawText, entryName, spec.client);
          this.cache.set(target.path, { mtimeMs: st.mtimeMs, size: st.size, steps: parsed });
          for (const s of parsed) allSteps.push(s);
        } catch {
          // Ignore transient read errors on files being rotated
        }
      }
    }

    // Prune cache entries for deleted sessions
    for (const cachedPath of this.cache.keys()) {
      if (!seenPaths.has(cachedPath)) {
        this.cache.delete(cachedPath);
      }
    }

    allSteps.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return {
      steps: allSteps,
      scannedDirs: dirSpecs.map((d) => d.dir),
      transcriptFiles,
      scanDurationMs: Date.now() - startMs,
    };
  }
}
