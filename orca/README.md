# QuotaLens for Orca (`stablyai/orca`)

API-first quota, balance, rate-limit, and spend monitor built natively for **Orca** (Manifest v2, isolated HTML panel, live status bar item, desktop alerts, native Save-As export, and an opt-in `127.0.0.1` loopback metering proxy).

## Features

- **Live Status Bar Item (`api-quota`)**: Shows your tightest live API balance or budget utilization and today's metered request count directly in Orca's status bar. Click it to sync all attached APIs immediately.
- **Attached APIs (Settings tab)**: Manage **Google Gemini API (AI Studio)**, **OpenRouter**, **DeepSeek**, **OpenAI** (with optional Admin Key for Org Costs), **Anthropic** (with optional Admin Key for Cost Reports), **Groq**, and **Custom OpenAI-Compatible APIs** (Mistral, xAI, Together, LiteLLM, Ollama/vLLM…).
- **Shared Vault & Proxy with Antigravity**: When QuotaLens is also installed in Google Antigravity, Orca automatically shares the same encrypted vault, usage ledger, and `127.0.0.1:4319` proxy (no need to re-enter API keys or use a second port). Falls back to Orca's own data directory if Antigravity is not installed.
- **Encrypted Key Vault**: All API keys are encrypted locally with **AES-256-GCM** (`providers.enc.json`) and masked in the UI.
- **Opt-In Local Metering Proxy (`127.0.0.1:4319`)**: Disabled by default. When enabled, never logs prompt or response bodies — only measures exact tokens (JSON & SSE streaming), TTFT, `tok/s`, estimated cost, and live upstream `x-ratelimit-*` / `anthropic-ratelimit-*` headers.
- **One-Click Env Copy for Orca Agents**: Copy ready-to-paste `OPENAI_BASE_URL` / `ANTHROPIC_BASE_URL` / `GOOGLE_GEMINI_BASE_URL` snippets into Orca's **Settings → Secrets & Environment** or `orca.yaml`.
- **Native File Export & Theme Sync**: Exports Markdown, CSV, and JSON via Orca's native `Save As` dialog and automatically follows Orca's active light/dark `--orca-*` theme tokens.
- **Session History Aware**: Safely reads `agent.listSessions` (guarded by `orca.host.has`) when granted, while never double-counting Antigravity conversations.

## Installation in Orca

1. Open **Orca** → **Settings → Plugins**.
2. Turn on plugins if disabled.
3. Click **Add plugin → From a folder…** and select this `quotalens-orca` folder (containing `orca-plugin.json`).
   - *Tip for developers*: You can also load it via **⋯ → Development folders…** or `orca plugin dev load .`.
4. Review the requested permissions (`storage:own`, `secrets:own`, `settings:own`, `notifications:show`, `history:read`) and approve.
5. Open **QuotaLens** in the right sidebar activity bar, switch to **Cài đặt** (Settings), and attach your API keys.

## Routing Orca Agents Through the Metering Proxy (Optional)

1. In QuotaLens's **Cài đặt** (Settings) tab, turn on **Proxy đo token** (default `127.0.0.1:4319`).
2. Click **Copy Env** on any attached provider card.
3. Paste those environment variables into Orca's **Settings → Secrets & Environment** (or your repo's `orca.yaml`). For example:

```yaml
env:
  OPENAI_BASE_URL: http://127.0.0.1:4319/p/<providerId>/v1
  OPENAI_API_KEY: quotalens-managed
```

For Anthropic-compatible clients:

```yaml
env:
  ANTHROPIC_BASE_URL: http://127.0.0.1:4319/p/<providerId>
  ANTHROPIC_API_KEY: quotalens-managed
```

For Google Gemini CLI / SDK:

```yaml
env:
  GOOGLE_GEMINI_BASE_URL: http://127.0.0.1:4319/p/<providerId>
  GEMINI_API_KEY: quotalens-managed
```

## Security Guarantees

- Binds the optional metering proxy strictly to `127.0.0.1` with `Host`-header DNS-rebinding checks.
- Blocks SSRF to cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) and private LANs unless `allowLocalhost` is explicitly checked for local Ollama/vLLM.
- Never stores prompt or completion text in `proxy-usage.jsonl`.
