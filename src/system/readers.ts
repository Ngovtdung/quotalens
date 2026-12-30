export type SystemAgent = 'claude' | 'codex' | 'antigravity' | 'agy' | 'gemini' | 'opencode' | 'api';

export interface Turn {
  key: string;
  agent: SystemAgent;
  ts: number;
  session: string;
  model: string;
  tier: '' | 'long' | 'fast';
  input: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  cwd: string;
}

export interface CodexLimit {
  session: string;
  readAt: number;
  windowMinutes: number;
  usedPct: number;
  resetsAt: number | null;
}

export interface FileState {
  session?: string;
  model?: string;
  cwd?: string;
  total?: string;
  ancestors?: string[];
  row?: number;
}

export interface LineResult {
  turn?: Turn;
  skipIfKnown?: string[];
  limits?: CodexLimit[];
}

type Json = Record<string, unknown>;

const LONG_PROMPT_TOKENS = 100_000;

export function count(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function asObject(v: unknown): Json | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
}

export function parseJson(line: string): Json | null {
  try {
    return asObject(JSON.parse(line));
  } catch {
    return null;
  }
}

export function parseClaudeLine(line: string): LineResult | null {
  const row = parseJson(line);
  if (!row || row.type !== 'assistant') return null;
  const message = asObject(row.message);
  const usage = asObject(message?.usage);
  const ts = Date.parse(text(row.timestamp));
  const model = text(message?.model);
  if (!message || !usage || !Number.isFinite(ts) || !model || model === '<synthetic>') return null;
  const id = text(message.id) || text(row.requestId) || text(row.uuid);
  if (!id) return null;
  const split = asObject(usage.cache_creation);
  const written = count(usage.cache_creation_input_tokens);
  const cacheWrite1h = count(split?.ephemeral_1h_input_tokens);
  const cacheWrite5m = Math.max(count(split?.ephemeral_5m_input_tokens), written - cacheWrite1h);
  const input = count(usage.input_tokens);
  const cacheRead = count(usage.cache_read_input_tokens);
  const prompt = input + cacheRead + cacheWrite5m + cacheWrite1h;
  return {
    turn: {
      key: `claude:${id}`,
      agent: 'claude',
      ts,
      session: text(row.sessionId) || 'unknown',
      model,
      tier: usage.speed === 'fast' ? 'fast' : prompt > LONG_PROMPT_TOKENS ? 'long' : '',
      input,
      cacheRead,
      cacheWrite5m,
      cacheWrite1h,
      output: count(usage.output_tokens),
      cwd: text(row.cwd),
    },
  };
}

function codexLimits(raw: unknown, session: string, readAt: number): CodexLimit[] {
  const limits = asObject(raw);
  if (!limits) return [];
  const result: CodexLimit[] = [];
  for (const slot of ['primary', 'secondary']) {
    const w = asObject(limits[slot]);
    if (!w || typeof w.used_percent !== 'number' || !count(w.window_minutes)) continue;
    result.push({
      session,
      readAt,
      windowMinutes: count(w.window_minutes),
      usedPct: w.used_percent,
      resetsAt: count(w.resets_at) ? count(w.resets_at) * 1000 : null,
    });
  }
  return result;
}

export function parseCodexLine(line: string, state: FileState): LineResult | null {
  const row = parseJson(line);
  const payload = asObject(row?.payload);
  if (!row || !payload) return null;
  if (row.type === 'session_meta') {
    const id = text(payload.id);
    if (!state.session) {
      state.session = id;
      state.cwd = text(payload.cwd);
      const parent = text(payload.forked_from_id);
      state.ancestors = parent ? [parent] : [];
    } else if (id && id !== state.session && !state.ancestors?.includes(id)) {
      state.ancestors = [...(state.ancestors || []), id];
    }
    return null;
  }
  if (row.type === 'turn_context') {
    state.model = text(payload.model) || state.model;
    return null;
  }
  if (row.type !== 'event_msg' || payload.type !== 'token_count') return null;
  const ts = Date.parse(text(row.timestamp));
  if (!Number.isFinite(ts) || !state.session) return null;
  const limits = codexLimits(payload.rate_limits, state.session, ts);
  const info = asObject(payload.info);
  const total = asObject(info?.total_token_usage);
  const last = asObject(info?.last_token_usage);
  if (!total || !last) return { limits };
  const mark = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'total_tokens']
    .map((k) => count(total[k]))
    .join('.');
  if (mark === state.total) return { limits };
  const carriedOver = state.total === undefined && count(total.total_tokens) > count(last.total_tokens);
  state.total = mark;
  if (carriedOver) return { limits };
  const cacheRead = count(last.cached_input_tokens);
  const cacheWrite5m = count(last.cache_write_input_tokens);
  return {
    limits,
    skipIfKnown: (state.ancestors || []).map((a) => `codex:${a}:${mark}`),
    turn: {
      key: `codex:${state.session}:${mark}`,
      agent: 'codex',
      ts,
      session: state.session,
      model: state.model || 'unknown',
      tier: '',
      input: Math.max(0, count(last.input_tokens) - cacheRead - cacheWrite5m),
      cacheRead,
      cacheWrite5m,
      cacheWrite1h: 0,
      output: count(last.output_tokens),
      cwd: state.cwd || '',
    },
  };
}

export function parseAgyLine(line: string, state: FileState, agent: SystemAgent): LineResult | null {
  const row = parseJson(line);
  if (!row || !state.session) return null;
  const input = count(row.input_tokens);
  const cacheRead = count(row.cache_read_tokens);
  const output = count(row.output_tokens);
  const model = text(row.model) || text(row.response_model) || text(row.generator_model);
  if (model) state.model = model;
  const at = text(row.created_at) || text(row.createdAt);
  const ts = Date.parse(at);
  if (!Number.isFinite(ts) || input + cacheRead + output === 0) return null;
  return {
    turn: {
      key: `agy:${state.session}:${String(row.step_index ?? '')}:${ts}`,
      agent,
      ts,
      session: state.session,
      model: model || state.model || 'unknown',
      tier: '',
      input,
      cacheRead,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      output,
      cwd: '',
    },
  };
}

export function parseGeminiLine(line: string, state: FileState): LineResult | null {
  const row = parseJson(line);
  if (!row) return null;
  if (text(row.sessionId)) state.session = text(row.sessionId);
  const tokens = asObject(row.tokens);
  const ts = Date.parse(text(row.timestamp));
  if (row.type !== 'gemini' || !tokens || !Number.isFinite(ts) || !text(row.id)) return null;
  const cacheRead = count(tokens.cached);
  return {
    turn: {
      key: `gemini:${text(row.id)}`,
      agent: 'gemini',
      ts,
      session: state.session || 'unknown',
      model: text(row.model) || 'unknown',
      tier: '',
      input: Math.max(0, count(tokens.input) - cacheRead) + count(tokens.tool),
      cacheRead,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      output: count(tokens.output) + count(tokens.thoughts),
      cwd: '',
    },
  };
}
