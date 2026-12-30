export const AGENTS: Array<[id: string, short: string]> = [
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['antigravity', 'Antigravity'],
  ['agy', 'agy'],
  ['api', 'API'],
  ['opencode', 'OpenCode'],
  ['gemini', 'Gemini'],
  ['copilot', 'Copilot'],
];

const SHORT = new Map(AGENTS);

export const agentShort = (id: string, label = id): string => SHORT.get(id) || label;

export const agentTone = (id: string): string => `var(--agent-${id.replace(/[^a-z]/gi, '')}, var(--text-muted))`;

export const agentPill = (id: string, label: string, esc: (v: unknown) => string): string =>
  `<span class="pill run-agent" style="--tone:${agentTone(id)}" title="${esc(label)}">${esc(agentShort(id, label))}</span>`;
