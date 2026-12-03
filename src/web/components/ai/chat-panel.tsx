import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Check, Copy, FilePlus2, Plus, Sparkle, Square, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { AiChat, AiMessage } from '@shared/ai';
import { Button } from '@web/components/ui/button';
import { aiInsertTarget, aiKeys, AiStreamError, chatQuery, chatsQuery, setAiPanel, streamAi, useAiStatus } from '@web/lib/ai';
import { api, errorMessage } from '@web/lib/api';
import { cn } from '@web/lib/cn';
import { base, pageTitle, treeQuery } from '@web/lib/content';
import { PAGE_ICONS } from '@web/lib/page-icons';
import { Markdown, Thinking } from './ai-preview';
import { SetupHint } from './editor-ai';
import './ai.css';

/*
 * The AI chat (⌘J, PRD 6.14). It reads the page you're on plus pages you add
 * with @, listed at the top and removable. It never edits pages itself: you
 * insert an answer, which saves as an AI edit with Undo.
 */

type Live = { phase: 'thinking' | 'streaming'; text: string } | { phase: 'error'; text: string; message: string; prompt: string } | null;

const STARTERS = ['Summarize this page', 'What’s missing or unclear here?', 'Draft next steps as a checklist'];

export default function ChatPanel({ ws, pageId }: { ws: string; pageId: string | null }) {
  const qc = useQueryClient();
  const status = useAiStatus(ws);
  const chats = useQuery({ ...chatsQuery(ws, pageId ?? undefined), enabled: status.status === 'ready' || status.status === 'setup' });
  const [chatId, setChatId] = useState<string | null>(null);
  const activeId = chatId ?? chats.data?.[0]?.id ?? null;
  const chat = useQuery({ ...chatQuery(ws, activeId ?? ''), enabled: !!activeId });
  const [draft, setDraft] = useState('');
  const [live, setLive] = useState<Live>(null);
  const [pending, setPending] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState(false);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [chat.data?.messages.length, live, pending]);

  useEffect(() => () => ctrl.current?.abort(), []);

  async function ensureChat(): Promise<AiChat> {
    if (activeId && chat.data) return chat.data;
    const { chat: made } = await api<{ chat: AiChat }>(`${base(ws)}/ai/chats`, { body: { pageId } });
    qc.setQueryData(aiKeys.chat(ws, made.id), made);
    setChatId(made.id);
    void qc.invalidateQueries({ queryKey: aiKeys.chats(ws, pageId ?? undefined) });
    return made;
  }

  async function send(content: string) {
    const text = content.trim();
    if (!text || live?.phase === 'thinking' || live?.phase === 'streaming') return;
    setDraft('');
    setPending(text);
    setLive({ phase: 'thinking', text: '' });
    const c = new AbortController();
    ctrl.current = c;
    try {
      const target = await ensureChat();
      await streamAi(`/ai/workspaces/${ws}/chats/${target.id}/messages`, { content: text }, { signal: c.signal, onText: (t) => setLive({ phase: 'streaming', text: t }) });
      setLive(null);
      setPending(null);
      await qc.invalidateQueries({ queryKey: aiKeys.chat(ws, target.id) });
      void qc.invalidateQueries({ queryKey: aiKeys.chats(ws, pageId ?? undefined) });
    } catch (e) {
      // A failed request keeps your prompt (PRD 6.14).
      setDraft(text);
      setPending(null);
      setLive({ phase: 'error', text: e instanceof AiStreamError ? e.partial : '', message: e instanceof AiStreamError ? e.message : errorMessage(e), prompt: text });
      if (activeId) void qc.invalidateQueries({ queryKey: aiKeys.chat(ws, activeId) });
    }
  }

  function stop() {
    ctrl.current?.abort();
    setLive(null);
    setPending(null);
    if (activeId) setTimeout(() => void qc.invalidateQueries({ queryKey: aiKeys.chat(ws, activeId) }), 300);
  }

  async function grant(id: string, add: boolean) {
    try {
      const target = await ensureChat();
      const { chat: next } = await api<{ chat: AiChat }>(`${base(ws)}/ai/chats/${target.id}/grants${add ? '' : '/remove'}`, { body: { pageId: id } });
      qc.setQueryData(aiKeys.chat(ws, next.id), next);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const messages = chat.data?.messages ?? [];
  const busy = live?.phase === 'thinking' || live?.phase === 'streaming';
  const grants = chat.data?.grants ?? [];

  return (
    <aside
      aria-label="AI chat"
      className={cn(
        'notey-ai-chat fixed z-40 flex flex-col bg-surface-overlay text-on-surface shadow-3 ring-1 ring-border',
        'inset-x-0 bottom-0 h-[85dvh] rounded-t-xl',
        'medium:inset-x-auto medium:top-2 medium:right-2 medium:bottom-2 medium:h-auto medium:w-[min(26rem,42vw)] medium:rounded-xl',
      )}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !picker) {
          e.stopPropagation();
          setAiPanel(false);
        }
      }}
    >
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Sparkle className="size-4 text-on-surface-muted" strokeWidth={1.5} aria-hidden />
        <h2 className="text-label font-semibold">Ask AI</h2>
        {(chats.data?.length ?? 0) > 1 && (
          <select
            aria-label="Earlier chats"
            value={activeId ?? ''}
            onChange={(e) => setChatId(e.target.value)}
            className="h-control-sm max-w-40 min-w-0 truncate rounded-md bg-transparent px-1 text-meta text-on-surface-muted hover:bg-neutral"
          >
            {chats.data!.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title || 'New chat'}
              </option>
            ))}
          </select>
        )}
        <span className="flex-1" />
        <Button
          size="icon"
          variant="ghost"
          aria-label="New chat"
          title="New chat"
          onClick={() => {
            ctrl.current?.abort();
            setLive(null);
            setPending(null);
            void api<{ chat: AiChat }>(`${base(ws)}/ai/chats`, { body: { pageId } }).then(({ chat: made }) => {
              qc.setQueryData(aiKeys.chat(ws, made.id), made);
              setChatId(made.id);
              void qc.invalidateQueries({ queryKey: aiKeys.chats(ws, pageId ?? undefined) });
            }, (e) => toast.error(errorMessage(e)));
          }}
        >
          <Plus className="size-4" aria-hidden />
        </Button>
        <Button size="icon" variant="ghost" aria-label="Close AI chat" title="Close (⌘J)" onClick={() => setAiPanel(false)}>
          <X className="size-4" aria-hidden />
        </Button>
      </header>

      {status.status === 'off' ? (
        <p className="p-4 text-body text-on-surface-muted">Built-in AI is off for this workspace. Turn it on in Settings › AI.</p>
      ) : status.status === 'setup' ? (
        <div className="p-4">
          <SetupHint onClose={() => setAiPanel(false)} />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2" aria-label="Pages this chat can read">
            <span className="text-meta text-on-surface-subtle">Can read</span>
            {grants.length === 0 && !activeId && pageId && <GrantChip title="This page" type="doc" />}
            {grants.map((g) => (
              <GrantChip key={g.pageId} title={g.title || 'Untitled'} type={g.type} onRemove={() => void grant(g.pageId, false)} />
            ))}
            {grants.length === 0 && (activeId || !pageId) && <span className="text-meta text-on-surface-subtle">no pages</span>}
            <PagePicker
              ws={ws}
              open={picker}
              onOpenChange={setPicker}
              exclude={new Set([...grants.map((g) => g.pageId), ...(activeId ? [] : pageId ? [pageId] : [])])}
              onPick={(id, title) => {
                void grant(id, true);
                // Typed "@": put the mention in the text too.
                if (draft.endsWith('@')) setDraft(`${draft}${title} `);
                input.current?.focus();
              }}
            />
          </div>

          <div ref={scroller} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4" aria-live="polite">
            {messages.length === 0 && !pending && (
              <div className="flex flex-col gap-3 py-6">
                <p className="text-body text-on-surface-muted">
                  {pageId ? 'Ask about this page.' : 'Ask anything.'} It can read only the pages listed above. Add more with @.
                </p>
                {pageId && (
                  <div className="flex flex-wrap gap-2">
                    {STARTERS.map((s) => (
                      <Button key={s} size="sm" onClick={() => void send(s)}>
                        {s}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {messages.map((m) => (
              <Message key={m.id} m={m} pageId={pageId} />
            ))}
            {pending && <Message m={{ id: 'pending', role: 'user', content: pending, createdAt: '' }} pageId={pageId} />}
            {live?.phase === 'thinking' && <Thinking />}
            {live?.phase === 'streaming' && <Markdown md={live.text} />}
            {live?.phase === 'error' && (
              <div role="alert" className="flex flex-col gap-2">
                {live.text && <Markdown md={live.text} />}
                <p className="text-body text-error">{live.message}</p>
                <div>
                  <Button size="sm" onClick={() => void send(live.prompt)}>
                    Try again
                  </Button>
                </div>
              </div>
            )}
          </div>

          <form
            className="flex items-end gap-2 border-t border-border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void send(draft);
            }}
          >
            <textarea
              ref={input}
              aria-label="Message"
              value={draft}
              rows={1}
              maxLength={8000}
              placeholder={pageId ? 'Ask about this page… (@ to add a page)' : 'Ask anything… (@ to add a page)'}
              onChange={(e) => {
                const v = e.target.value;
                setDraft(v);
                if (/(^|\s)@$/.test(v)) setPicker(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(draft);
                }
              }}
              className="max-h-40 min-h-control flex-1 resize-none rounded-md bg-surface-raised px-3 py-2 text-body text-on-surface ring-1 ring-border outline-none [field-sizing:content] placeholder:text-on-surface-subtle focus-visible:ring-2 focus-visible:ring-primary"
            />
            {busy ? (
              <Button size="icon" aria-label="Stop" title="Stop" onClick={stop}>
                <Square className="size-3 fill-current" aria-hidden />
              </Button>
            ) : (
              <Button type="submit" size="icon" variant="primary" aria-label="Send" title="Send (Enter)" disabled={!draft.trim()}>
                <ArrowUp className="size-4" aria-hidden />
              </Button>
            )}
          </form>
        </>
      )}
    </aside>
  );
}

function GrantChip({ title, type, onRemove }: { title: string; type: string; onRemove?: () => void }) {
  const Icon = PAGE_ICONS[(type as keyof typeof PAGE_ICONS) in PAGE_ICONS ? (type as keyof typeof PAGE_ICONS) : 'doc'];
  return (
    <span className="flex h-6 max-w-48 items-center gap-1 rounded-full bg-neutral pr-1 pl-2 text-meta">
      <Icon className="size-3 shrink-0 text-on-surface-muted" strokeWidth={1.75} aria-hidden />
      <span className="truncate">{title}</span>
      {onRemove && (
        <button type="button" aria-label={`Stop sharing ${title}`} onClick={onRemove} className="grid size-4 place-items-center rounded-full text-on-surface-subtle hover:bg-border hover:text-on-surface">
          <X className="size-3" aria-hidden />
        </button>
      )}
    </span>
  );
}

function PagePicker({
  ws,
  open,
  onOpenChange,
  exclude,
  onPick,
}: {
  ws: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  exclude: Set<string>;
  onPick: (id: string, title: string) => void;
}) {
  const tree = useQuery(treeQuery(ws));
  const [q, setQ] = useState('');
  const pages = useMemo(
    () =>
      (tree.data?.pages ?? [])
        .filter((p) => !exclude.has(p.id) && p.type !== 'tasklist')
        .filter((p) => pageTitle(p).toLowerCase().includes(q.trim().toLowerCase()))
        .slice(0, 8),
    [tree.data, exclude, q],
  );
  return (
    <Popover.Root
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setQ('');
      }}
    >
      <Popover.Trigger asChild>
        <button type="button" className="flex h-6 items-center gap-1 rounded-full px-2 text-meta text-on-surface-muted ring-1 ring-border hover:bg-neutral hover:text-on-surface">
          <FilePlus2 className="size-3" aria-hidden /> Add page
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={8} className="animate-popover z-50 flex w-72 flex-col gap-1 rounded-lg bg-surface-overlay p-2 shadow-2 ring-1 ring-border">
          <input
            autoFocus
            aria-label="Find a page"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && pages[0]) {
                e.preventDefault();
                onPick(pages[0].id, pageTitle(pages[0]));
                onOpenChange(false);
              }
            }}
            placeholder="Share a page with this chat"
            className="notey-ai-input mb-1 flex-none"
          />
          {pages.length === 0 && <p className="px-2 py-1.5 text-meta text-on-surface-subtle">No pages match.</p>}
          {pages.map((p) => {
            const Icon = PAGE_ICONS[p.type];
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onPick(p.id, pageTitle(p));
                  onOpenChange(false);
                }}
                className="flex h-nav items-center gap-2 rounded-md px-2 text-left text-body hover:bg-border/70"
              >
                <Icon className="size-4 shrink-0 text-on-surface-muted" strokeWidth={1.5} aria-hidden />
                <span className="truncate">{pageTitle(p)}</span>
              </button>
            );
          })}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Message({ m, pageId }: { m: AiMessage; pageId: string | null }) {
  const [copied, setCopied] = useState(false);
  const [inserting, setInserting] = useState(false);
  if (m.role === 'user') {
    return <p className="ml-8 self-end rounded-lg bg-neutral px-3 py-2 text-body whitespace-pre-wrap [overflow-wrap:anywhere]">{m.content}</p>;
  }
  const target = aiInsertTarget();
  const canInsert = !!target && target.pageId === pageId;
  return (
    <div className="group/msg flex flex-col gap-2">
      <Markdown md={m.content} />
      <div className="flex gap-1 pointer-hover:opacity-0 pointer-hover:group-hover/msg:opacity-100 pointer-hover:focus-within:opacity-100">
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void navigator.clipboard.writeText(m.content).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        {canInsert && (
          <Button
            size="sm"
            variant="ghost"
            loading={inserting}
            onClick={async () => {
              setInserting(true);
              try {
                await aiInsertTarget()?.insertMarkdown(m.content, 'AI');
              } finally {
                setInserting(false);
              }
            }}
          >
            Insert into page
          </Button>
        )}
      </div>
    </div>
  );
}
