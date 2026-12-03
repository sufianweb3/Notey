import { RotateCcw, Sparkle, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@web/components/ui/button';
import { AiStreamError, streamAi, wordDiff } from '@web/lib/ai';
import { renderMarkdown } from '@web/lib/ai-render';
import { errorMessage } from '@web/lib/api';
import { cn } from '@web/lib/cn';
import './ai.css';

/*
 * DESIGN.md § AI states: thinking (pulse + Stop), streaming (text in the
 * preview + Stop), preview (diff or draft, Accept / Discard / Retry), error
 * (message, prompt kept, Retry), cancelled (partial output kept).
 */

export type AiRunState =
  | { phase: 'idle' }
  | { phase: 'thinking' }
  | { phase: 'streaming'; text: string }
  | { phase: 'done'; text: string }
  | { phase: 'cancelled'; text: string }
  | { phase: 'error'; message: string; text: string };

export function useAiRun() {
  const [state, setState] = useState<AiRunState>({ phase: 'idle' });
  const ctrl = useRef<AbortController | null>(null);
  const last = useRef<{ path: string; body: unknown } | null>(null);

  async function start(path: string, body: unknown) {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    last.current = { path, body };
    setState({ phase: 'thinking' });
    try {
      const text = await streamAi(path, body, { signal: c.signal, onText: (t) => !c.signal.aborted && setState({ phase: 'streaming', text: t }) });
      if (c.signal.aborted) return;
      setState(text.trim() ? { phase: 'done', text } : { phase: 'error', message: 'The model returned nothing. Try again or rephrase.', text: '' });
    } catch (e) {
      if (c.signal.aborted) return;
      setState({ phase: 'error', message: e instanceof AiStreamError ? e.message : errorMessage(e), text: e instanceof AiStreamError ? e.partial : '' });
    }
  }

  function stop() {
    const c = ctrl.current;
    if (!c) return;
    c.abort();
    setState((s) => ('text' in s && s.text ? { phase: 'cancelled', text: s.text } : { phase: 'idle' }));
  }

  useEffect(() => () => ctrl.current?.abort(), []);

  return {
    state,
    start,
    stop,
    retry: () => last.current && void start(last.current.path, last.current.body),
    reset: () => {
      ctrl.current?.abort();
      setState({ phase: 'idle' });
    },
  };
}

export function Thinking() {
  return (
    <span role="status" className="notey-ai-thinking flex items-center gap-2 text-meta text-on-surface-muted">
      <span className="notey-ai-dots" aria-hidden>
        <i />
        <i />
        <i />
      </span>
      Thinking…
    </span>
  );
}

export function Markdown({ md, className }: { md: string; className?: string }) {
  // Sanitized by DOMPurify in renderMarkdown; images and forms are stripped.
  return <div className={cn('notey-ai-md', className)} dangerouslySetInnerHTML={{ __html: renderMarkdown(md) }} />;
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <p className="notey-ai-diff text-body whitespace-pre-wrap">
      {wordDiff(before, after).map((p, i) =>
        p.kind === 'same' ? (
          <span key={i}>{p.text}</span>
        ) : p.kind === 'add' ? (
          <ins key={i}>{p.text}</ins>
        ) : (
          <del key={i}>{p.text}</del>
        ),
      )}
    </p>
  );
}

/** The result card: what arrived, and what you can do with it. */
export function AiPreview({
  run,
  original,
  acceptLabel = 'Accept',
  onAccept,
  onDiscard,
  accepting,
}: {
  run: ReturnType<typeof useAiRun>;
  /** Shown as a word diff against the result when given (rewrites). */
  original?: string;
  acceptLabel?: string;
  onAccept: (text: string) => void;
  onDiscard: () => void;
  accepting?: boolean;
}) {
  const s = run.state;
  if (s.phase === 'idle') return null;
  const text = 'text' in s ? s.text : '';
  const busy = s.phase === 'thinking' || s.phase === 'streaming';
  const showDiff = !!original && (s.phase === 'done' || s.phase === 'cancelled') && !/\n\s*\n|^\s*[-*#|>]/m.test(text);
  return (
    <div className="flex flex-col gap-3" aria-busy={busy}>
      {s.phase === 'thinking' && <Thinking />}
      {text && (showDiff ? <Diff before={original!} after={text.trim()} /> : <Markdown md={text} className={busy ? 'notey-ai-streaming' : undefined} />)}
      {s.phase === 'cancelled' && <p className="text-meta text-on-surface-muted">Stopped. What arrived is kept.</p>}
      {s.phase === 'error' && (
        <p role="alert" className="text-body text-error">
          {s.message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {busy ? (
          <Button size="sm" onClick={run.stop}>
            <Square className="size-3 fill-current" aria-hidden /> Stop
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
            <Button size="sm" variant="ghost" onClick={() => run.retry()}>
              <RotateCcw className="size-3.5" aria-hidden /> Retry
            </Button>
            {text.trim() && (
              <Button size="sm" variant="primary" loading={accepting} onClick={() => onAccept(text.trim())}>
                {acceptLabel}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function AiMark({ className }: { className?: string }) {
  return <Sparkle className={cn('size-4', className)} strokeWidth={1.5} aria-hidden />;
}
