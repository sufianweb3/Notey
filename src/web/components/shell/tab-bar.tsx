import { Link } from '@tanstack/react-router';
import { House, Plus, Search, SquareCheck, Star } from 'lucide-react';
import { Dialog as D } from 'radix-ui';
import { useEffect, useState, type ReactNode } from 'react';
import type { PageType } from '@shared/schemas';
import { cn } from '@web/lib/cn';
import { PAGE_ICONS } from '@web/lib/page-icons';

/*
 * Compact layout (under 600 px, DESIGN.md § Layout): a bottom tab bar with
 * Home, Important, Tasks, Search and + for quick capture. It steps aside while
 * the on-screen keyboard is up, so a doc gets the whole screen to type in.
 */

const tab = cn(
  'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-meta text-on-surface-muted',
  'transition-colors duration-(--duration-micro) active:bg-border/70',
  'aria-[current=page]:text-on-surface aria-[current=page]:font-medium',
  '[&_svg]:size-5.5 [&_svg]:stroke-[1.5] aria-[current=page]:[&_svg]:stroke-[2]',
);

/** True while text is being typed somewhere (an input, a textarea or the editor). */
function useTyping() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const editable = (el: Element | null) =>
      !!el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)) || (el as HTMLElement).isContentEditable);
    const update = () => setTyping(editable(document.activeElement));
    // On focusout the next element isn't focused yet; look once it is.
    const later = () => setTimeout(update, 0);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', later);
    };
  }, []);
  return typing;
}

export function TabBar({
  ws,
  badge,
  onSearch,
  onNewTask,
  onNewPage,
}: {
  ws: string | undefined;
  badge: ReactNode;
  onSearch: () => void;
  onNewTask: () => void;
  onNewPage: (type: PageType) => void;
}) {
  const typing = useTyping();
  const [capture, setCapture] = useState(false);
  return (
    <>
      <nav
        aria-label="Tabs"
        data-print="hide"
        hidden={typing}
        className="tab-bar shrink-0 border-t border-border pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex h-tabbar items-stretch gap-1 px-2 py-1">
          {ws ? (
            <>
              <Link to="/w/$workspaceId" params={{ workspaceId: ws }} activeOptions={{ exact: true }} className={tab}>
                <House aria-hidden />
                Home
              </Link>
              <Link to="/w/$workspaceId/important" params={{ workspaceId: ws }} className={tab}>
                <Star aria-hidden />
                Important
              </Link>
              <Link to="/w/$workspaceId/tasks" params={{ workspaceId: ws }} search={{ view: 'today', layout: 'list' }} className={tab}>
                <span className="relative">
                  <SquareCheck aria-hidden />
                  {badge}
                </span>
                Tasks
              </Link>
            </>
          ) : (
            <span className="flex-[3]" />
          )}
          <button type="button" className={tab} onClick={onSearch}>
            <Search aria-hidden />
            Search
          </button>
          <button
            type="button"
            aria-label="New"
            aria-haspopup="dialog"
            disabled={!ws}
            onClick={() => setCapture(true)}
            className="grid flex-1 place-items-center rounded-md transition-transform duration-(--duration-press) active:scale-97 disabled:opacity-40"
          >
            <span className="grid size-10 place-items-center rounded-full bg-primary text-on-primary [&_svg]:size-5 [&_svg]:stroke-[2]">
              <Plus aria-hidden />
            </span>
          </button>
        </div>
      </nav>

      <D.Root open={capture} onOpenChange={setCapture}>
        <D.Portal>
          <D.Overlay className="animate-scrim fixed inset-0 z-40 bg-scrim" />
          <D.Content className="sheet-bottom fixed inset-x-0 bottom-0 z-50 rounded-t-xl bg-surface-raised px-2 pt-2 pb-[calc(env(safe-area-inset-bottom)+var(--spacing-2))] shadow-3 ring-1 ring-border">
            <div aria-hidden className="mx-auto mb-2 h-1 w-9 rounded-full bg-border-strong/50" />
            <D.Title className="px-3 pb-1 text-label font-medium text-on-surface-muted">New</D.Title>
            <D.Description className="sr-only">Add a task or start a page in this workspace.</D.Description>
            <ul className="flex flex-col">
              {(
                [
                  ['task', 'Task', 'Goes to the Inbox, or the project you have open', SquareCheck],
                  ['doc', 'Doc', 'Notes, specs, meeting notes', PAGE_ICONS.doc],
                  ['canvas', 'Canvas', 'A whiteboard to sketch on', PAGE_ICONS.canvas],
                  ['mindmap', 'Mindmap', 'An idea tree you type into', PAGE_ICONS.mindmap],
                ] as const
              ).map(([kind, label, hint, Icon]) => (
                <li key={kind}>
                  <button
                    type="button"
                    className="flex min-h-14 w-full items-center gap-3 rounded-lg px-3 text-left active:bg-border/70"
                    onClick={() => {
                      setCapture(false);
                      if (kind === 'task') onNewTask();
                      else onNewPage(kind);
                    }}
                  >
                    <Icon aria-hidden className="size-5 shrink-0 stroke-[1.5] text-on-surface-muted" />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-body font-medium text-on-surface">{label}</span>
                      <span className="truncate text-meta text-on-surface-muted">{hint}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </D.Content>
        </D.Portal>
      </D.Root>
    </>
  );
}
