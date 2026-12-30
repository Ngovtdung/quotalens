# QuotaLens — Safe Quota & Multi-Provider API Monitor (Antigravity + Orca)

Dual-host add-on built from a single TypeScript codebase supporting both:

- **Google Antigravity** (MCP App plugin — side pane, left sidebar, model-visible summary tool + hidden app-only secret vault)
- **Orca (`stablyai/orca`)** (Manifest v2 native plugin — live Status Bar item, isolated HTML sidebar panel, desktop alerts, native Save-As export, command palette actions, and Orca agent env snippets)

## Features

1. **Attached External AI APIs (API-First)** — monitor balances, credits, health, budgets, and live rate limits for **Google Gemini API (AI Studio)**, **OpenRouter**, **DeepSeek**, **OpenAI** (standard + optional Org Costs Admin key), **Anthropic** (standard + optional Admin Cost Report key), **Groq**, and **Custom OpenAI-Compatible APIs** (Mistral, xAI, Together, LiteLLM, Ollama/vLLM…).
2. **Opt-In Local Metering Proxy (`127.0.0.1` loopback only)** — OFF by default; routes your own SDKs, CLIs, or Orca agents through `http://127.0.0.1:<port>/p/<providerId>/...` to capture exact JSON & SSE streaming tokens, TTFT, `tok/s`, cost, and upstream `x-ratelimit-*` / `anthropic-ratelimit-*` headers without storing any prompt or response text. Includes 1-click **Copy Env (Orca / CLI)** snippets.
3. **Local Antigravity Usage & Quota Pace** — strictly read-only scanning of documented local `transcript.jsonl` files, computing input/cache-read/output tokens, cache savings, nanosecond-accurate duration & `tok/s`, compaction/anomaly diagnostics, usage calendar, and rolling **5h / 7d quota pools** with Pace Tick & calibration anchors.

4. **Bốn tab dùng chung cho cả máy (Orca)** — «Giám sát»: hạn mức thật theo tài khoản, ngữ cảnh phiên, phiên đang chạy. «Thống kê»: token, tiền quy đổi, biểu đồ, xếp hạng model, phiên, thư mục. «Chi tiết»: 150 lượt mới nhất. «Cài đặt»: API đã gắn, proxy, ngôn ngữ, tiền, cảnh báo. Thanh trạng thái hiện hạn mức sát nhất.

### Bảng đọc gì

Chỉ đọc nhật ký phiên của Claude Code, Codex, Antigravity, agy, Gemini CLI và OpenCode; chỉ giữ số đếm, model, giờ, mã phiên và thư mục chạy trong `system-index.db` ở thư mục dữ liệu của plugin. Không giữ câu hỏi, câu trả lời hay kết quả công cụ, không đọc tệp đăng nhập của agent, không gửi số đo ra mạng. Thêm nguồn mới bằng `ExtraSource` trong `src/system/types.ts`, không phải sửa bộ đọc.

## Installers & Packaged Bundles (`release/`)

Run `npm run pack` to build fresh portable bundles for both hosts inside `e:\QUOTA\release\`:

### Antigravity
- Folder: `release/quotalens-antigravity/` (double-click `install-antigravity.bat` or run `install-antigravity.ps1`)
- ZIP: `release/quotalens-antigravity.zip`
- Installs into `%USERPROFILE%\.gemini\config\plugins\quota-lens` without touching existing encrypted API vault data.

### Orca (`stablyai/orca`)
- Folder: `release/quotalens-orca/` (`orca-plugin.json`, `main.mjs`, `panel.html`, `assets/icon.png`, `README.md`)
- ZIP: `release/quotalens-orca.zip`
- In Orca: **Settings → Plugins → Add plugin → From a folder…** and pick `release/quotalens-orca` (or extract `release/quotalens-orca.zip`).

## Security Design

- **Zero Electron CDP Injection / Zero Binary Patching**
- **Zero Undocumented Internal RPCs / Zero OAuth Hijacking**
- **Zero-Leak Secret Vault**: API keys are encrypted at rest with **AES-256-GCM** (`providers.enc.json`) and masked in UI/summaries.
- **Strict Loopback & SSRF Protection**: External URLs require HTTPS and block cloud metadata IPs (`169.254.169.254`, `metadata.google.internal`) and private networks unless `allowLocalhost` is explicitly opted in. The optional proxy binds strictly to `127.0.0.1` with `Host`-header validation.

## Development Commands

```bash
# Typecheck, build Antigravity + Orca + dual-host UI bundles, and run all tests
npm run verify

# Build release folders and ZIP installers in release/
npm run pack

# Install built Antigravity plugin directly into ~/.gemini/config/plugins/quota-lens
npm run install-plugin
```
