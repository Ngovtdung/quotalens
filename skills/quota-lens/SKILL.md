---
name: quota-lens
description: Monitor Antigravity local token/cost usage, rolling 5h/7d quota burn rate, and attached external AI API quotas, credit balances, rate limits, and optional loopback metering proxy via the QuotaLens MCP App.
---

# QuotaLens — Safe Quota & API Monitor

Use the `quota_lens` MCP tools to open the interactive QuotaLens dashboard or fetch sanitized quota and usage summaries.

## Available Model Tools

- `open_quota_dashboard`: Opens the interactive QuotaLens panel (available inline, in the side pane `+` menu, and in the left sidebar). Accepts optional `tab` (`overview` | `apis` | `analytics` | `steps`) and `range` (`today` | `7d` | `14d` | `30d` | `all`).
- `get_quota_summary`: Returns a concise, secret-free summary of local Antigravity token usage, estimated equivalent cost, rolling 5h/7d window utilization, and attached external API balances / rate-limit health.

## Security Boundary

- API keys are managed strictly inside the QuotaLens UI via app-only tools (`visibility: ["app"]`) and encrypted locally at rest. Never ask the user to paste secret API keys into chat; direct them to open the **API & Proxy** tab in the QuotaLens panel instead.
- QuotaLens reads only documented local `transcript.jsonl` files (read-only) and calls official external provider APIs configured by the user. It does not use Electron CDP injection, undocumented internal RPCs, host binary patches, or hidden traffic interception.
