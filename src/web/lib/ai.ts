import { queryOptions, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import type { AiChat, AiChatSummary, AiProviderInfo } from '@shared/ai';
import { api, ApiError } from './api';
import { base } from './content';
import { workspacesQuery } from './queries';

/* Client side of the built-in AI (PRD 6.14). */

export const aiKeys = {
  providers: (ws: string) => ['ws', ws, 'ai', 'providers'] as const,
  chats: (ws: string, pageId?: string) => ['ws', ws, 'ai', 'chats', pageId ?? null] as const,
  chat: (ws: string, id: string) => ['ws', ws, 'ai', 'chat', id] as const,
};

export const providersQuery = (ws: string) =>
  queryOptions({
    queryKey: aiKeys.providers(ws),
    queryFn: async () => (await api<{ providers: AiProviderInfo[] }>(`${base(ws)}/ai/providers`)).providers,
    staleTime: 60_000,
  });

export const chatsQuery = (ws: string, pageId?: string) =>
  queryOptions({
    queryKey: aiKeys.chats(ws, pageId),
    queryFn: async () => (await api<{ chats: AiChatSummary[] }>(`${base(ws)}/ai/chats${pageId ? `?pageId=${pageId}` : ''}`)).chats,
  });

export const chatQuery = (ws: string, id: string) =>
  queryOptions({ queryKey: aiKeys.chat(ws, id), queryFn: async () => (await api<{ chat: AiChat }>(`${base(ws)}/ai/chats/${id}`)).chat });

/** off: the workspace turned AI off (hide it). setup: on, but no provider yet. ready: go. */
export function useAiStatus(ws: string): { status: 'loading' | 'off' | 'setup' | 'ready'; providers: AiProviderInfo[] } {
  const { data: workspaces } = useQuery(workspacesQuery);
  const on = workspaces?.find((w) => w.id === ws)?.aiEnabled;
  const providers = useQuery({ ...providersQuery(ws), enabled: !!ws && on === true });
  if (on === false) return { status: 'off', providers: [] };
  if (on === undefined || providers.isPending) return { status: 'loading', providers: [] };
  return { status: providers.data?.length ? 'ready' : 'setup', providers: providers.data ?? [] };
}

const ERROR_MARK = '\u0000ERROR:';

/** A failed stream keeps what arrived before the error (DESIGN.md: cancelled/error keep partial output). */
export class AiStreamError extends Error {
  constructor(
    message: string,
    readonly partial: string,
  ) {
    super(message);
  }
}

/**
 * POSTs to an /ai endpoint and streams the reply as text. Errors before the
 * first token arrive as JSON (ApiError); errors after it end the stream.
 */
export async function streamAi(path: string, body: unknown, opts: { signal: AbortSignal; onText: (all: string) => void }): Promise<string> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (e) {
    if (opts.signal.aborted) return '';
    throw new ApiError(0, 'network', e instanceof Error ? "Couldn't reach Notey. Check your connection and try again." : String(e));
  }
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
    throw new ApiError(res.status, data?.error?.code ?? 'ai', data?.error?.message ?? `The AI request failed (${res.status}).`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      const at = text.indexOf(ERROR_MARK);
      if (at >= 0) throw new AiStreamError(text.slice(at + ERROR_MARK.length) || 'The provider stopped with an error.', text.slice(0, at));
      opts.onText(text);
    }
  } catch (e) {
    if (e instanceof AiStreamError) throw e;
    if (opts.signal.aborted) return text;
    throw new AiStreamError("The answer was cut off. Check your connection and try again.", text);
  }
  return text;
}

/** Word-level diff for rewrite previews (DESIGN.md AI states: preview = diff). */
export function wordDiff(before: string, after: string): { kind: 'same' | 'add' | 'del'; text: string }[] {
  const a = before.split(/(\s+)/);
  const b = after.split(/(\s+)/);
  if (a.length * b.length > 4_000_000) return [{ kind: 'del', text: before }, { kind: 'add', text: after }];
  const dp = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: { kind: 'same' | 'add' | 'del'; text: string }[] = [];
  const push = (kind: 'same' | 'add' | 'del', text: string) => {
    const last = out.at(-1);
    if (last?.kind === kind) last.text += text;
    else out.push({ kind, text });
  };
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push('del', a[i++]!);
    else push('add', b[j++]!);
  }
  while (i < a.length) push('del', a[i++]!);
  while (j < b.length) push('add', b[j++]!);
  return out;
}

// ── Chat panel open state (⌘J), shared app-wide ─────────────────────────────

let panelOpen = false;
const listeners = new Set<() => void>();
export function setAiPanel(open: boolean | ((o: boolean) => boolean)) {
  panelOpen = typeof open === 'function' ? open(panelOpen) : open;
  listeners.forEach((l) => l());
}
export function useAiPanel(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => panelOpen,
  );
}

/** The open doc editor registers here so the chat can insert into it. */
export type AiInsertTarget = { pageId: string; insertMarkdown: (md: string, label: string) => Promise<void> };
let target: AiInsertTarget | null = null;
export const setAiInsertTarget = (t: AiInsertTarget | null) => {
  target = t;
};
export const aiInsertTarget = () => target;
