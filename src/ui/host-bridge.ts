import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { RangeId, SourceFilter, TabId } from '../shared/types.js';

export interface HostToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown> | null;
}

export interface HostBridgeHandlers {
  onToolInput?: (args: { tab?: TabId; range?: RangeId; sourceFilter?: SourceFilter }) => void;
  onToolResult?: (result: HostToolResult) => void;
  onDashboardPush?: (payload: Record<string, unknown>) => void;
  onSystemChanged?: () => void;
}

interface OrcaFrameDisposable {
  dispose(): void;
}

interface OrcaFrameApi {
  api?: { major: number; minor: number };
  locale?: string;
  host: {
    has(method: string): boolean;
    call<T = unknown>(
      method: string,
      params?: Record<string, unknown>
    ): Promise<T>;
  };
  plugin?: {
    request<T = unknown>(
      name: string,
      input?: Record<string, unknown>,
      options?: { timeoutMs?: number }
    ): Promise<T>;
    on(event: string, handler: (payload: unknown) => void): OrcaFrameDisposable;
  };
  on?: (event: string, handler: (payload: unknown) => void) => OrcaFrameDisposable;
  storage?: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  files?: {
    saveAs(params: {
      suggestedName: string;
      mimeType: string;
      data: string | ArrayBuffer;
    }): Promise<{ status: 'saved' | 'cancelled' }>;
  };
}

export interface QuotaLensHostBridge {
  readonly host: 'orca' | 'antigravity';
  readonly canSendMessage: boolean;
  readonly canSaveFile: boolean;
  connect(handlers: HostBridgeHandlers): Promise<void>;
  callTool(name: string, args?: Record<string, unknown>): Promise<HostToolResult>;
  sendMessage(text: string): Promise<void>;
  saveFile(filename: string, mimeType: string, text: string): Promise<'saved' | 'cancelled' | 'unsupported'>;
  load(key: string): Promise<unknown>;
  save(key: string, value: unknown): Promise<void>;
}

function getOrcaFrame(): OrcaFrameApi | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as unknown as { orca?: OrcaFrameApi }).orca;
  return candidate && typeof candidate === 'object' ? candidate : null;
}

function syncOrcaDocumentTheme(scheme?: string): void {
  const html = document.documentElement;
  const resolved =
    scheme === 'dark' || scheme === 'light'
      ? scheme
      : html.classList.contains('dark')
        ? 'dark'
        : html.classList.contains('light')
          ? 'light'
          : window.matchMedia?.('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light';
  html.setAttribute('data-theme', resolved);
}

export function createHostBridge(): QuotaLensHostBridge {
  const orca = getOrcaFrame();

  if (orca) {
    let canSaveFile = false;
    try {
      canSaveFile = Boolean(orca.files && typeof orca.files.saveAs === 'function');
    } catch {
      canSaveFile = false;
    }

    return {
      host: 'orca',
      canSendMessage: false,
      canSaveFile,
      async connect(handlers: HostBridgeHandlers): Promise<void> {
        syncOrcaDocumentTheme();
        if (typeof orca.on === 'function') {
          orca.on('theme', (payload: unknown) => {
            const scheme = (payload as { colorScheme?: string } | null)?.colorScheme;
            syncOrcaDocumentTheme(scheme);
          });
        }
        if (orca.plugin && typeof orca.plugin.on === 'function') {
          orca.plugin.on('quotalens.updated', (payload: unknown) => {
            if (payload && typeof payload === 'object') {
              handlers.onDashboardPush?.(payload as Record<string, unknown>);
            }
          });
          orca.plugin.on('quotalens.system', () => handlers.onSystemChanged?.());
        }
      },
      async callTool(name: string, args: Record<string, unknown> = {}): Promise<HostToolResult> {
        try {
          let data: unknown;
          if (orca.plugin && typeof orca.plugin.request === 'function') {
            data = await orca.plugin.request(name, args, { timeoutMs: 15_000 });
          } else {
            const wrapped = await orca.host.call<{ output?: unknown }>('plugin.request', {
              name,
              input: args,
              timeoutMs: 15_000,
            });
            data = wrapped?.output;
          }
          return {
            isError: false,
            content: [{ type: 'text', text: 'ok' }],
            structuredContent:
              data && typeof data === 'object' ? (data as Record<string, unknown>) : null,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [{ type: 'text', text: message }],
            structuredContent: null,
          };
        }
      },
      async load(key: string): Promise<unknown> {
        return (await orca.storage?.get(key)) ?? null;
      },
      async save(key: string, value: unknown): Promise<void> {
        if (!orca.storage) throw new Error('storage unavailable');
        await orca.storage.set(key, value);
      },
      async sendMessage(): Promise<void> {
        throw new Error('sendMessage is not supported in Orca panels.');
      },
      async saveFile(
        filename: string,
        mimeType: string,
        text: string
      ): Promise<'saved' | 'cancelled' | 'unsupported'> {
        if (!orca.files || typeof orca.files.saveAs !== 'function') {
          return 'unsupported';
        }
        const res = await orca.files.saveAs({
          suggestedName: filename,
          mimeType,
          data: text,
        });
        return res.status;
      },
    };
  }

  // Default: Antigravity MCP Apps host (@modelcontextprotocol/ext-apps)
  const app = new App({ name: 'QuotaLens', version: '1.2.1' }, {});
  let canSendMessage = false;

  const applyMcpHostContext = (ctx: ReturnType<App['getHostContext']>): void => {
    if (!ctx) return;
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  };

  return {
    host: 'antigravity',
    get canSendMessage() {
      return canSendMessage;
    },
    canSaveFile: false,
    async connect(handlers: HostBridgeHandlers): Promise<void> {
      app.ontoolinput = ({ arguments: args }) => {
        if (args && typeof args === 'object') {
          handlers.onToolInput?.(args as { tab?: TabId; range?: RangeId; sourceFilter?: SourceFilter });
        }
      };
      app.ontoolresult = (result) => {
        handlers.onToolResult?.({
          isError: result?.isError,
          content: result?.content?.map((c) => ({
            type: c.type,
            text: 'text' in c && typeof c.text === 'string' ? c.text : undefined,
          })),
          structuredContent: (result?.structuredContent ?? null) as Record<string, unknown> | null,
        });
      };
      app.onhostcontextchanged = (ctx) => {
        applyMcpHostContext(ctx);
      };
      await app.connect();
      applyMcpHostContext(app.getHostContext());
      const caps = app.getHostCapabilities();
      canSendMessage = Boolean(caps?.message);
    },
    async callTool(name: string, args: Record<string, unknown> = {}): Promise<HostToolResult> {
      const res = await app.callServerTool({ name, arguments: args });
      return {
        isError: res.isError,
        content: res.content?.map((c) => ({
          type: c.type,
          text: 'text' in c && typeof c.text === 'string' ? c.text : undefined,
        })),
        structuredContent: (res.structuredContent ?? null) as Record<string, unknown> | null,
      };
    },
    load: async () => null,
    save: async () => {},
    async sendMessage(text: string): Promise<void> {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
    },
    async saveFile(): Promise<'unsupported'> {
      return 'unsupported';
    },
  };
}
