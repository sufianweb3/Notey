import { createReactBlockSpec, useBlockNoteEditor, useComponentsContext, usePortalElement, useSelectedBlocks } from '@blocknote/react';
import { Sparkle, X } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ACTION_LABEL, tones, type SelectionAction } from '@shared/ai';
import type { Block } from '@shared/blocks';
import { markdownToBlocks } from '../../../server/md/md-to-blocks';
import { Button } from '@web/components/ui/button';
import { cn } from '@web/lib/cn';
import { AiPreview, useAiRun } from './ai-preview';

/*
 * AI inside the doc editor (PRD 6.14): Ask AI on a selection and the /ai
 * drafting block. Nothing changes the page until you accept; accepting
 * saves as an AI edit (snapshot first) with Undo one click away.
 */

export type AiEditorApi = {
  ws: string;
  pageId: string;
  /** off: hidden. setup: on but no provider yet. ready: go. */
  status: 'loading' | 'off' | 'setup' | 'ready';
  providerLabel: string;
  /** Applies an accepted edit as one AI-marked save, then offers Undo. */
  applyAi: (mutate: () => string[] | void) => Promise<void>;
  openSelection: (action: SelectionAction) => void;
};

export const AiEditorContext = createContext<AiEditorApi | null>(null);
export const useAiEditor = () => useContext(AiEditorContext);

/** AI output never brings images in: an image URL is a way to send page text elsewhere. */
export function aiBlocks(md: string): Block[] {
  const strip = (bs: Block[]): Block[] =>
    bs.filter((b) => b.type !== 'image').map((b) => (b.children?.length ? { ...b, children: strip(b.children) } : b));
  return strip(markdownToBlocks(md));
}

// ── Selection toolbar: Ask AI ───────────────────────────────────────────────

const MENU: SelectionAction[] = ['improve', 'grammar', 'shorten', 'expand', 'tone', 'translate', 'summarize', 'table', 'tasks', 'custom'];

export function AskAiButton() {
  const ai = useAiEditor();
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext()!;
  const portalElement = usePortalElement();
  const selected = useSelectedBlocks(editor);
  if (!ai || ai.status === 'off' || ai.status === 'loading') return null;
  // Only text can be rewritten: not when the selection is a task, image or embed.
  if (!selected.some((b) => Array.isArray(b.content))) return null;
  return (
    <Components.Generic.Menu.Root portalElement={portalElement}>
      <Components.Generic.Menu.Trigger>
        <Components.FormattingToolbar.Button className="bn-button notey-ask-ai" label="Ask AI" mainTooltip="Ask AI about the selection" icon={<Sparkle size={16} strokeWidth={1.5} />}>
          Ask AI
        </Components.FormattingToolbar.Button>
      </Components.Generic.Menu.Trigger>
      <Components.Generic.Menu.Dropdown className="bn-menu-dropdown notey-ai-menu">
        {MENU.map((a) => (
          <Components.Generic.Menu.Item key={a} onClick={() => ai.openSelection(a)}>
            {a === 'custom' ? 'Ask anything…' : a === 'tone' ? 'Change tone…' : a === 'translate' ? 'Translate…' : ACTION_LABEL[a]}
          </Components.Generic.Menu.Item>
        ))}
      </Components.Generic.Menu.Dropdown>
    </Components.Generic.Menu.Root>
  );
}

export function SetupHint({ onClose }: { onClose?: () => void }) {
  return (
    <p className="text-body text-on-surface-muted">
      Add an AI provider for this workspace in{' '}
      <a href="/settings/ai" className="font-medium text-on-surface underline decoration-border-strong underline-offset-4" onClick={onClose}>
        Settings › AI
      </a>
      . Your key stays on this server.
    </p>
  );
}

export type SelectionSnapshot = { action: SelectionAction; text: string; blockIds: string[] };

/** The floating result card for a selection action. */
export function SelectionPanel({
  snap,
  ws,
  pageId,
  status,
  onAccept,
  onClose,
}: {
  snap: SelectionSnapshot;
  ws: string;
  pageId: string;
  status: AiEditorApi['status'];
  onAccept: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const run = useAiRun();
  const [tone, setTone] = useState<(typeof tones)[number]>('professional');
  const [language, setLanguage] = useState('');
  const [instruction, setInstruction] = useState('');
  const [accepting, setAccepting] = useState(false);
  const needsInput = snap.action === 'tone' || snap.action === 'translate' || snap.action === 'custom';
  const [ran, setRan] = useState(false);
  const go = () => {
    setRan(true);
    void run.start(`/ai/workspaces/${ws}/selection`, { pageId, action: snap.action, text: snap.text, tone, language: language || undefined, instruction: instruction || undefined });
  };
  // Actions with nothing to ask start the request as the panel opens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts a network request once, on open
    if (!needsInput && status === 'ready') go();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rewrite = !['summarize', 'table', 'tasks'].includes(snap.action);
  const acceptLabel = snap.action === 'tasks' ? 'Create tasks' : rewrite ? 'Replace selection' : 'Insert below';

  return (
    <section
      aria-label={ACTION_LABEL[snap.action]}
      className="notey-ai-panel fixed inset-x-3 bottom-3 z-30 mx-auto flex max-h-[min(70dvh,36rem)] max-w-doc flex-col gap-3 overflow-y-auto rounded-xl bg-surface-overlay p-4 shadow-3 ring-1 ring-border sm:bottom-6"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          run.reset();
          onClose();
        }
      }}
    >
      <header className="flex items-center gap-2">
        <Sparkle className="size-4 text-on-surface-muted" strokeWidth={1.5} aria-hidden />
        <h2 className="flex-1 text-label font-semibold">{ACTION_LABEL[snap.action]}</h2>
        <button type="button" aria-label="Close" onClick={() => (run.reset(), onClose())} className="grid size-7 place-items-center rounded-md text-on-surface-subtle hover:bg-neutral">
          <X className="size-4" aria-hidden />
        </button>
      </header>
      {status === 'setup' ? (
        <SetupHint onClose={onClose} />
      ) : (
        <>
          {needsInput && (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                go();
              }}
            >
              {snap.action === 'tone' && (
                <div role="radiogroup" aria-label="Tone" className="flex flex-wrap gap-1">
                  {tones.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="radio"
                      aria-checked={tone === t}
                      onClick={() => setTone(t)}
                      className={cn('h-control-sm rounded-md px-3 text-label capitalize ring-1 ring-border', tone === t ? 'bg-primary text-on-primary ring-primary' : 'hover:bg-neutral')}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              )}
              {snap.action === 'translate' && (
                <input autoFocus aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="Into which language? e.g. Bangla" className="notey-ai-input" maxLength={40} />
              )}
              {snap.action === 'custom' && (
                <input autoFocus aria-label="What should AI do?" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="e.g. Turn this into a short email to Rafi" className="notey-ai-input" maxLength={2000} />
              )}
              <Button type="submit" size="sm" variant="primary" disabled={(snap.action === 'translate' && !language.trim()) || (snap.action === 'custom' && !instruction.trim())}>
                {ran ? 'Run again' : 'Run'}
              </Button>
            </form>
          )}
          <AiPreview
            run={run}
            original={rewrite ? snap.text : undefined}
            acceptLabel={acceptLabel}
            accepting={accepting}
            onDiscard={() => (run.reset(), onClose())}
            onAccept={async (text) => {
              setAccepting(true);
              try {
                await onAccept(text);
                onClose();
              } finally {
                setAccepting(false);
              }
            }}
          />
        </>
      )}
    </section>
  );
}

// ── /ai block: draft with AI ────────────────────────────────────────────────

function DraftBox({ onAccept, onRemove }: { onAccept: (md: string) => Promise<void>; onRemove: () => void }) {
  const ai = useAiEditor();
  const run = useAiRun();
  const [prompt, setPrompt] = useState('');
  const [accepting, setAccepting] = useState(false);
  if (!ai || ai.status === 'off') {
    return <p className="text-meta text-on-surface-subtle">Built-in AI is off for this workspace.</p>;
  }
  return (
    <div className="flex w-full flex-col gap-3 rounded-lg bg-surface-raised p-3 ring-1 ring-border" onKeyDown={(e) => e.stopPropagation()}>
      <form
        className="flex items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (prompt.trim() && ai.status === 'ready') void run.start(`/ai/workspaces/${ai.ws}/draft`, { pageId: ai.pageId, prompt: prompt.trim() });
        }}
      >
        <Sparkle className="mt-2 size-4 shrink-0 text-on-surface-muted" strokeWidth={1.5} aria-hidden />
        <textarea
          autoFocus
          aria-label="What should AI write?"
          value={prompt}
          rows={1}
          maxLength={4000}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
            if (e.key === 'Escape') onRemove();
          }}
          placeholder="Ask AI to write… e.g. a launch checklist for the new homepage"
          className="min-h-8 flex-1 resize-none bg-transparent py-1.5 text-body-doc text-on-surface outline-none placeholder:text-on-surface-subtle [field-sizing:content]"
        />
        <Button type="submit" size="sm" variant="primary" disabled={!prompt.trim() || ai.status !== 'ready' || run.state.phase === 'thinking' || run.state.phase === 'streaming'}>
          Write
        </Button>
      </form>
      {ai.status === 'setup' && <SetupHint />}
      <AiPreview
        run={run}
        acceptLabel="Insert"
        accepting={accepting}
        onDiscard={() => run.reset()}
        onAccept={async (md) => {
          setAccepting(true);
          try {
            await onAccept(md);
          } finally {
            setAccepting(false);
          }
        }}
      />
    </div>
  );
}

export const AiDraftBlock = createReactBlockSpec(
  { type: 'aiDraft', propSchema: {}, content: 'none' },
  {
    render: function Render({ block, editor }) {
      const ai = useAiEditor();
      const remove = () => editor.removeBlocks([block]);
      return (
        <div contentEditable={false} className="w-full py-1">
          <DraftBox
            onRemove={remove}
            onAccept={async (md) => {
              const blocks = aiBlocks(md);
              await ai?.applyAi(() => {
                const inserted = editor.replaceBlocks([block], blocks as never).insertedBlocks;
                return inserted.map((b) => b.id);
              });
            }}
          />
        </div>
      );
    },
  },
);

export function AiProvider({ value, children }: { value: AiEditorApi; children: ReactNode }) {
  return <AiEditorContext.Provider value={value}>{children}</AiEditorContext.Provider>;
}
