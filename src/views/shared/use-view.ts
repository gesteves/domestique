import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiDisplayMode,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/client';

/** The `_meta` key a tool's view data rides under (VIEW_DATA_META_KEY on the server). */
export const VIEW_DATA_KEY = 'domestique/view';

export interface ViewState<TInput, TOutput> {
  app: App | null;
  context: McpUiHostContext;
  /** The arguments the model called the tool with. */
  input: TInput | null;
  /** The tool's structuredContent, once it has run. */
  output: TOutput | null;
  /** The data the tool sent for this view, outside structuredContent. */
  viewData: Record<string, unknown> | null;
  /** Why the tool failed, in its own words, when it did. */
  failure: string | null;
  displayMode: McpUiDisplayMode;
  canFullscreen: boolean;
  toggleFullscreen: () => void;
}

/**
 * Connect a view to its host: the tool's input and result, the host's theme,
 * fonts and safe areas, and its display mode. Handlers are set before
 * connect(), as the SDK requires.
 */
export function useView<TInput = Record<string, unknown>, TOutput = Record<string, unknown>>(
  name: string,
  displayModes: McpUiDisplayMode[]
): ViewState<TInput, TOutput> {
  const [app, setApp] = useState<App | null>(null);
  const [context, setContext] = useState<McpUiHostContext>({});
  const [input, setInput] = useState<TInput | null>(null);
  const [result, setResult] = useState<CallToolResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const view = new App({ name: `Domestique ${name}`, version: '1.0.0' }, { availableDisplayModes: displayModes });
    const update = (changes: McpUiHostContext) => {
      applyHostContext(changes);
      setContext((previous) => ({ ...previous, ...changes }));
    };
    view.ontoolinput = (params) => setInput((params.arguments ?? {}) as TInput);
    view.ontoolresult = (params) => setResult(params as CallToolResult);
    // Without this, a call the person stopped leaves the skeleton up for good.
    view.ontoolcancelled = () => setCancelled(true);
    view.onhostcontextchanged = update;
    view.onteardown = async () => ({});
    view
      .connect()
      .then(() => {
        update(view.getHostContext() ?? {});
        setApp(view);
      })
      .catch(() => setResult({ content: [], isError: true }));
  }, [name, displayModes]);

  const displayMode = context.displayMode ?? 'inline';
  const canFullscreen = (context.availableDisplayModes ?? []).includes('fullscreen') && displayModes.includes('fullscreen');

  // Called straight from a click: hosts only honor a request that follows a user gesture.
  // A host that refuses keeps the view as it is.
  const toggleFullscreen = useCallback(() => {
    if (!app) return;
    app
      .requestDisplayMode({ mode: displayMode === 'fullscreen' ? 'inline' : 'fullscreen' })
      .then((r) => setContext((previous) => ({ ...previous, displayMode: r.mode })))
      .catch(() => {});
  }, [app, displayMode]);

  return {
    app,
    context,
    input,
    output: result && !result.isError ? (structuredOutput(result) as TOutput | null) : null,
    viewData: (result?._meta?.[VIEW_DATA_KEY] as Record<string, unknown> | undefined) ?? null,
    failure: result?.isError
      ? failureMessage(result)
      : cancelled && !result
        ? 'This was stopped before it finished. Ask again to see it.'
        : null,
    displayMode,
    canFullscreen,
    toggleFullscreen,
  };
}

function applyHostContext(context: McpUiHostContext): void {
  if (context.theme) {
    applyDocumentTheme(context.theme);
    // light-dark() follows color-scheme, so pin it to the host's theme, not the OS's.
    document.documentElement.style.colorScheme = context.theme;
  }
  if (context.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
  if (context.safeAreaInsets) {
    const root = document.documentElement.style;
    const { top, right, bottom, left } = context.safeAreaInsets;
    root.setProperty('--pad-top', `${top}px`);
    root.setProperty('--pad-right', `${right}px`);
    root.setProperty('--pad-bottom', `${bottom}px`);
    root.setProperty('--pad-left', `${left}px`);
  }
}

/**
 * A result's structured content. Domestique sends the same JSON as text, so a
 * host that drops structuredContent still gives the view its data.
 */
export function structuredOutput(result: CallToolResult): Record<string, unknown> | null {
  if (result.structuredContent) return result.structuredContent as Record<string, unknown>;
  for (const block of result.content ?? []) {
    if (block.type !== 'text') continue;
    try {
      const parsed: unknown = JSON.parse(block.text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Not JSON: a plain-text result.
    }
  }
  return null;
}

/** The error a Domestique tool returned: its own explanation, from its structured content. */
export function failureMessage(result: CallToolResult): string {
  const error = (structuredOutput(result) as { error?: { message?: string } } | null)?.error;
  if (error?.message) return error.message;
  return 'Domestique couldn’t load this.';
}

/** Call one of the server's tools from the view, returning its structuredContent and view data. */
export async function callTool<T>(
  app: App,
  name: string,
  args: Record<string, unknown>
): Promise<{ output: T; viewData: Record<string, unknown> | null }> {
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) throw new Error(failureMessage(result));
  return {
    output: structuredOutput(result) as T,
    viewData: (result._meta?.[VIEW_DATA_KEY] as Record<string, unknown> | undefined) ?? null,
  };
}

/**
 * What to call the assistant on a button, from the host's own name: the same
 * view runs in Claude, ChatGPT and other MCP Apps hosts. Null when the host
 * can't take a message from the view, so the button isn't shown at all.
 */
export function assistantName(app: App | null): string | null {
  if (!app?.getHostCapabilities()?.message) return null;
  const host = (app.getHostVersion()?.name ?? '').toLowerCase();
  if (host.includes('claude')) return 'Claude';
  if (host.includes('chatgpt') || host.includes('openai')) return 'ChatGPT';
  return '';
}
