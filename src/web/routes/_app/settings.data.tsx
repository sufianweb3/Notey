import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { CircleCheck, Download, FileUp, FolderUp, TriangleAlert } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { Workspace } from '@shared/schemas';
import { SkeletonRows } from '@web/components/shell/route-states';
import { SettingsNav } from '@web/components/shell/settings-nav';
import { Button } from '@web/components/ui/button';
import { inputClass } from '@web/components/ui/field';
import { ApiError } from '@web/lib/api';
import { exportWorkspace, plan as planOf, readSelection, runImport, type ImportPlan, type ImportResult, type Picked, type Progress } from '@web/lib/archive-io';
import { cn } from '@web/lib/cn';
import { treeQuery } from '@web/lib/content';
import { workspacesQuery } from '@web/lib/queries';
import { lastWorkspace } from '@web/lib/workspace-memory';

export const Route = createFileRoute('/_app/settings/data')({
  component: DataSettings,
});

const selectClass =
  'h-input rounded-md bg-surface-raised px-3 text-body text-on-surface ring-1 ring-inset ring-border-strong/45 outline-none focus-visible:ring-2 focus-visible:ring-primary';

function DataSettings() {
  const workspaces = useQuery(workspacesQuery);
  const list = workspaces.data ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const ws = list.find((w) => w.id === (picked ?? lastWorkspace())) ?? list[0];

  return (
    <div className="mx-auto flex w-full max-w-doc flex-col gap-10 px-4 pt-8 pb-16 medium:px-6 expanded:pt-16">
      <header className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-meta text-on-surface-muted">Settings</p>
          <h1 className="text-h1 font-semibold">Import & export</h1>
          <p className="text-body text-on-surface-muted">Your pages are plain Markdown underneath. Take them anywhere, or bring a folder of notes in.</p>
        </div>
        <SettingsNav />
      </header>
      {workspaces.isPending ? (
        <SkeletonRows rows={3} />
      ) : !ws ? (
        <p className="text-body text-on-surface-muted">Create a workspace first.</p>
      ) : (
        <>
          {list.length > 1 && (
            <label className="flex flex-wrap items-center gap-3 text-label font-medium text-on-surface">
              Workspace
              <select value={ws.id} onChange={(e) => setPicked(e.target.value)} className={selectClass}>
                {list.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ExportSection key={`e-${ws.id}`} ws={ws} />
          <ImportSection key={`i-${ws.id}`} ws={ws} />
        </>
      )}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-h3 font-semibold">{title}</h2>
        <p className="text-body text-on-surface-muted">{description}</p>
      </div>
      {children}
    </section>
  );
}

function ProgressBar({ progress }: { progress: Progress }) {
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="progressbar"
        aria-label={progress.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 overflow-hidden rounded-full bg-border"
      >
        <div className="h-full rounded-full bg-primary transition-[width] duration-(--duration-micro)" style={{ width: `${pct}%` }} />
      </div>
      <p aria-live="polite" className="truncate text-meta text-on-surface-muted">
        {progress.label}
        {progress.total > 1 && ` · ${progress.done} of ${progress.total}`}
      </p>
    </div>
  );
}

function ExportSection({ ws }: { ws: Workspace }) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setError(null);
    setProgress({ done: 0, total: 1, label: 'Starting' });
    try {
      const r = await exportWorkspace(ws.id, ws.name, setProgress);
      toast(`Exported ${r.pages} ${r.pages === 1 ? 'page' : 'pages'}, ${r.tasks} ${r.tasks === 1 ? 'task' : 'tasks'} and ${r.files} ${r.files === 1 ? 'file' : 'files'}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t build the export. Check your connection and try again.');
    } finally {
      setProgress(null);
    }
  }
  return (
    <Section
      title="Export"
      description={
        <>
          A .zip of {ws.name}: docs as Markdown, mindmaps as outlines, canvases as Excalidraw files, your tasks, and the images and files your pages use.
          Links between pages keep working. For one page, use ⋯ › Download Markdown or Print.
        </>
      }
    >
      {progress ? (
        <ProgressBar progress={progress} />
      ) : (
        <div>
          <Button onClick={() => void run()}>
            <Download aria-hidden className="size-4" />
            Export workspace
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="flex items-center gap-2 text-body text-error">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          {error}
        </p>
      )}
    </Section>
  );
}

type Stage =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'ready'; picked: { files: Picked[]; containerName?: string }; plan: ImportPlan }
  | { kind: 'running'; progress: Progress }
  | { kind: 'done'; result: ImportResult }
  | { kind: 'error'; message: string };

const TYPE_LABEL = { doc: 'doc', canvas: 'canvas', mindmap: 'mindmap', tasklist: 'task list' } as const;

function count(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function ImportSection({ ws }: { ws: Workspace }) {
  const qc = useQueryClient();
  const tree = useQuery(treeQuery(ws.id));
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [target, setTarget] = useState<string>('new');
  const [newName, setNewName] = useState('');
  const [dragging, setDragging] = useState(false);
  const projects = tree.data?.projects ?? [];

  async function choose(list: FileList | File[] | null) {
    if (!list?.length) return;
    setStage({ kind: 'reading' });
    try {
      const picked = await readSelection(list);
      const plan = planOf(picked);
      setNewName(plan.suggestedName ?? 'Imported');
      setTarget('new');
      setStage({ kind: 'ready', picked, plan });
    } catch {
      setStage({ kind: 'error', message: 'Couldn’t read those files. If it’s a .zip, check that it opens on your computer.' });
    }
  }

  async function start(s: Extract<Stage, { kind: 'ready' }>) {
    setStage({ kind: 'running', progress: { done: 0, total: 1, label: 'Starting' } });
    try {
      const result = await runImport(
        ws.id,
        s.picked,
        s.plan,
        target === 'new' ? { newProject: newName.trim() || 'Imported' } : { projectId: target },
        (progress) => setStage({ kind: 'running', progress }),
      );
      setStage({ kind: 'done', result });
    } catch (e) {
      setStage({ kind: 'error', message: e instanceof ApiError ? e.message : 'The import stopped. Pages made so far are in the project; try the rest again.' });
    } finally {
      void qc.invalidateQueries({ queryKey: ['ws', ws.id] });
    }
  }

  const reset = () => {
    setStage({ kind: 'idle' });
    if (files.current) files.current.value = '';
    if (folder.current) folder.current.value = '';
  };

  return (
    <Section
      title="Import"
      description="Markdown files, a folder of them, a .zip, or a Notey export. Folders become folders, links between the files keep working, and images they use are uploaded."
    >
      <input
        ref={files}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        accept=".md,.markdown,.txt,.zip,.excalidraw,.json,image/*"
        onChange={(e) => void choose(e.target.files)}
      />
      <input
        ref={(el) => {
          folder.current = el;
          el?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => void choose(e.target.files)}
      />

      {(stage.kind === 'idle' || stage.kind === 'reading' || stage.kind === 'error') && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void choose([...e.dataTransfer.files]);
          }}
          className={cn(
            'flex flex-col items-start gap-3 rounded-lg border border-dashed border-border-strong/60 p-5 transition-colors duration-(--duration-micro)',
            dragging && 'border-primary bg-neutral',
          )}
        >
          <p className="text-body text-on-surface-muted">Drop files or a .zip here, or</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => files.current?.click()} loading={stage.kind === 'reading'}>
              <FileUp aria-hidden className="size-4" />
              Choose files
            </Button>
            <Button onClick={() => folder.current?.click()} disabled={stage.kind === 'reading'}>
              <FolderUp aria-hidden className="size-4" />
              Choose folder
            </Button>
          </div>
          {stage.kind === 'error' && (
            <p role="alert" className="flex items-center gap-2 text-body text-error">
              <TriangleAlert aria-hidden className="size-4 shrink-0" />
              {stage.message}
            </p>
          )}
        </div>
      )}

      {stage.kind === 'ready' && <ImportReview stage={stage} projects={projects} target={target} setTarget={setTarget} newName={newName} setNewName={setNewName} onStart={() => void start(stage)} onCancel={reset} />}

      {stage.kind === 'running' && <ProgressBar progress={stage.progress} />}

      {stage.kind === 'done' && (
        <div className="flex flex-col items-start gap-3 rounded-lg bg-surface-raised p-5 ring-1 ring-border">
          <p role="status" className="flex items-center gap-2 text-body font-medium text-on-surface">
            <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
            Imported {count(stage.result.pages, 'page')}
            {stage.result.tasks ? ` and ${count(stage.result.tasks, 'task')}` : ''}.
          </p>
          {stage.result.failed.length > 0 && (
            <details className="text-body text-on-surface-muted">
              <summary className="cursor-pointer text-error">{count(stage.result.failed.length, 'file')} didn’t import</summary>
              <ul className="mt-2 flex flex-col gap-1">
                {stage.result.failed.slice(0, 50).map((f) => (
                  <li key={f.path} className="break-all">
                    <span className="text-on-surface">{f.path}</span>: {f.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap gap-2">
            {stage.result.projectId && (
              <Link to="/w/$workspaceId" params={{ workspaceId: ws.id }} className="inline-flex h-control items-center rounded-md bg-primary px-btn-x text-body font-medium text-on-primary hover:bg-primary-hover">
                Go to {ws.name}
              </Link>
            )}
            <Button onClick={reset}>Import more</Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function ImportReview({
  stage,
  projects,
  target,
  setTarget,
  newName,
  setNewName,
  onStart,
  onCancel,
}: {
  stage: Extract<Stage, { kind: 'ready' }>;
  projects: { id: string; name: string }[];
  target: string;
  setTarget: (v: string) => void;
  newName: string;
  setNewName: (v: string) => void;
  onStart: () => void;
  onCancel: () => void;
}) {
  const { plan } = stage;
  const byType = Object.entries(
    plan.pages.reduce<Record<string, number>>((acc, p) => ({ ...acc, [p.type]: (acc[p.type] ?? 0) + 1 }), {}),
  ).map(([type, n]) => count(n, TYPE_LABEL[type as keyof typeof TYPE_LABEL]));
  const projectsInExport = new Set(plan.pages.map((p) => p.project).filter(Boolean));
  const loose = plan.pages.some((p) => p.project === null);
  const nothing = plan.pages.length === 0;

  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-raised p-5 ring-1 ring-border">
      <div className="flex flex-col gap-1">
        <p className="text-body font-medium text-on-surface">
          {nothing ? 'Nothing to import here' : `${count(plan.pages.length, 'page')} to import`}
          {byType.length > 1 && <span className="font-normal text-on-surface-muted"> ({byType.join(', ')})</span>}
        </p>
        {plan.manifest && (
          <p className="text-body text-on-surface-muted">
            This is a Notey export. Its {count(projectsInExport.size, 'project')} come back as new projects{plan.tasksJson ? ', and its tasks too' : ''}.
          </p>
        )}
        {nothing && <p className="text-body text-on-surface-muted">Notey imports .md, .markdown and .txt files, mindmap outlines (.mindmap.md) and Excalidraw files.</p>}
        {plan.skipped.length > 0 && (
          <details className="text-body text-on-surface-muted">
            <summary className="cursor-pointer">{count(plan.skipped.length, 'file')} will be skipped</summary>
            <ul className="mt-2 flex flex-col gap-1">
              {plan.skipped.slice(0, 50).map((s) => (
                <li key={s.path} className="break-all">
                  <span className="text-on-surface">{s.path}</span>: {s.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {!nothing && (!plan.manifest || loose) && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-label font-medium text-on-surface">{plan.manifest ? 'Pages outside a project go to' : 'Put them in'}</legend>
          <label className="flex flex-wrap items-center gap-3 text-body">
            <input type="radio" name="import-target" checked={target === 'new'} onChange={() => setTarget('new')} className="size-4 accent-primary" />
            A new project
            <input
              aria-label="New project name"
              value={newName}
              maxLength={60}
              onChange={(e) => {
                setNewName(e.target.value);
                setTarget('new');
              }}
              className={cn(inputClass, 'h-control-sm w-56 max-w-full')}
            />
          </label>
          {projects.length > 0 && (
            <label className="flex flex-wrap items-center gap-3 text-body">
              <input type="radio" name="import-target" checked={target !== 'new'} onChange={() => setTarget(projects[0]!.id)} className="size-4 accent-primary" />
              An existing project
              <select
                aria-label="Project"
                value={target === 'new' ? '' : target}
                onChange={(e) => setTarget(e.target.value)}
                className={cn(selectClass, 'h-control-sm')}
              >
                {target === 'new' && <option value="">Choose…</option>}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
      )}

      <div className="flex flex-wrap gap-2">
        {!nothing && (
          <Button variant="primary" onClick={onStart} disabled={target === 'new' && !newName.trim()}>
            Import {count(plan.pages.length, 'page')}
          </Button>
        )}
        <Button onClick={onCancel}>{nothing ? 'Choose other files' : 'Cancel'}</Button>
      </div>
    </div>
  );
}
