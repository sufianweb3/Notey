import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { CircleCheck, Plus, Sparkle, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { aiProviderKinds, MODEL_EXAMPLES, PROVIDER_LABEL, type AiProviderInfo, type AiProviderKind } from '@shared/ai';
import type { Workspace } from '@shared/schemas';
import { SkeletonRows } from '@web/components/shell/route-states';
import { SettingsNav } from '@web/components/shell/settings-nav';
import { Button } from '@web/components/ui/button';
import { Dialog } from '@web/components/ui/dialog';
import { Field } from '@web/components/ui/field';
import { aiKeys, providersQuery } from '@web/lib/ai';
import { api, errorMessage } from '@web/lib/api';
import { cn } from '@web/lib/cn';
import { keys, workspacesQuery } from '@web/lib/queries';
import { lastWorkspace } from '@web/lib/workspace-memory';

export const Route = createFileRoute('/_app/settings/ai')({
  component: AiSettings,
});

function AiSettings() {
  const workspaces = useQuery(workspacesQuery);
  const list = workspaces.data ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const ws = list.find((w) => w.id === (picked ?? lastWorkspace())) ?? list[0];

  return (
    <div className="mx-auto flex w-full max-w-doc flex-col gap-10 px-4 pt-8 pb-16 medium:px-6 expanded:pt-16">
      <header className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-meta text-on-surface-muted">Settings</p>
          <h1 className="text-h1 font-semibold">AI</h1>
          <p className="text-body text-on-surface-muted">
            Bring your own key. It’s encrypted on this server and never sent to your browser. The AI reads only the page you’re on and pages you share with
            it, and nothing changes until you accept.
          </p>
        </div>
        <SettingsNav />
      </header>
      {workspaces.isPending ? (
        <SkeletonRows rows={3} />
      ) : !ws ? (
        <p className="text-body text-on-surface-muted">Create a workspace first.</p>
      ) : (
        <WorkspaceAi key={ws.id} ws={ws} workspaces={list} onPick={setPicked} />
      )}
    </div>
  );
}

function WorkspaceAi({ ws, workspaces, onPick }: { ws: Workspace; workspaces: Workspace[]; onPick: (id: string) => void }) {
  const qc = useQueryClient();
  const providers = useQuery({ ...providersQuery(ws.id) });
  const [editing, setEditing] = useState<AiProviderInfo | 'new' | null>(null);
  const [removing, setRemoving] = useState<AiProviderInfo | null>(null);
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string } | 'running'>>({});

  const toggle = useMutation({
    mutationFn: (aiEnabled: boolean) => api(`/api/workspaces/${ws.id}`, { method: 'PATCH', body: { aiEnabled } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.workspaces }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (p: AiProviderInfo) => api(`/api/workspaces/${ws.id}/ai/providers/${p.id}/delete`, { body: {} }),
    onSuccess: (_d, p) => {
      setRemoving(null);
      toast(`Removed ${p.label}`);
      void qc.invalidateQueries({ queryKey: aiKeys.providers(ws.id) });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  async function test(p: AiProviderInfo) {
    setTests((t) => ({ ...t, [p.id]: 'running' }));
    try {
      const r = await api<{ ok: boolean; reply?: string; message?: string }>(`/ai/workspaces/${ws.id}/providers/${p.id}/test`, { body: {} });
      setTests((t) => ({ ...t, [p.id]: { ok: r.ok, text: r.ok ? `Works. ${p.model} replied “${r.reply || 'OK'}”.` : (r.message ?? 'It didn’t work.') } }));
    } catch (e) {
      setTests((t) => ({ ...t, [p.id]: { ok: false, text: errorMessage(e) } }));
    }
  }

  return (
    <>
      {workspaces.length > 1 && (
        <label className="-mt-6 flex items-center gap-2 text-body text-on-surface-muted">
          Workspace
          <select
            value={ws.id}
            onChange={(e) => onPick(e.target.value)}
            className="h-control-sm rounded-md bg-surface-raised px-2 text-body text-on-surface ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
      )}

      <section aria-labelledby="ai-switch" className="flex items-start justify-between gap-4 rounded-lg bg-surface-raised p-4 ring-1 ring-border">
        <div className="flex flex-col gap-1">
          <h2 id="ai-switch" className="text-body font-semibold">
            Built-in AI in {ws.name}
          </h2>
          <p className="text-body text-on-surface-muted">
            Ask AI on selected text, the /ai block and the chat (⌘J). Turning it off hides them in this workspace. Tokens in AI access aren’t affected.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={ws.aiEnabled}
          aria-labelledby="ai-switch"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate(!ws.aiEnabled)}
          className={cn(
            'relative mt-1 h-6 w-10 shrink-0 rounded-full ring-1 ring-border transition-colors duration-(--duration-micro) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
            ws.aiEnabled ? 'bg-primary' : 'bg-neutral',
          )}
        >
          <span className={cn('absolute top-1 left-1 size-4 rounded-full bg-surface-raised shadow-2 transition-transform duration-(--duration-micro)', ws.aiEnabled && 'translate-x-4')} />
        </button>
      </section>

      <section aria-labelledby="providers" className={cn('flex flex-col gap-4', !ws.aiEnabled && 'opacity-60')}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="providers" className="text-h3 font-semibold">
              Providers
            </h2>
            <p className="text-body text-on-surface-muted">The first one is used unless you pick another in the chat.</p>
          </div>
          <Button variant="primary" onClick={() => setEditing('new')}>
            <Plus className="size-4" strokeWidth={1.5} aria-hidden />
            Add provider
          </Button>
        </div>
        {providers.isPending ? (
          <SkeletonRows rows={2} />
        ) : providers.isError ? (
          <p role="alert" className="flex items-center gap-2 text-body text-error">
            <TriangleAlert className="size-4" aria-hidden /> {errorMessage(providers.error)}
          </p>
        ) : providers.data.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-lg px-4 py-6 ring-1 ring-border ring-dashed">
            <Sparkle className="size-5 text-on-surface-muted" strokeWidth={1.5} aria-hidden />
            <p className="text-body text-on-surface-muted">No provider yet. Add an Anthropic, OpenAI, Google or OpenRouter key, or any OpenAI-compatible server (Ollama, LM Studio).</p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-lg bg-surface-raised ring-1 ring-border">
            {providers.data.map((p) => {
              const t = tests[p.id];
              return (
                <li key={p.id} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-body font-medium">{p.label}</span>
                      <span className="text-meta text-on-surface-muted [overflow-wrap:anywhere]">
                        {PROVIDER_LABEL[p.kind]} · {p.model} · Key {p.keyHint}
                        {p.baseUrl ? ` · ${p.baseUrl}` : ''}
                      </span>
                    </div>
                    <Button size="sm" variant="ghost" loading={t === 'running'} onClick={() => void test(p)}>
                      Test
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" className="text-error" onClick={() => setRemoving(p)}>
                      Remove
                    </Button>
                  </div>
                  {t && t !== 'running' && (
                    <p role="status" className={cn('flex items-center gap-1.5 text-meta', t.ok ? 'text-success' : 'text-error')}>
                      {t.ok ? <CircleCheck className="size-3.5" aria-hidden /> : <TriangleAlert className="size-3.5" aria-hidden />}
                      {t.text}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ProviderDialog ws={ws.id} editing={editing} onClose={() => setEditing(null)} />
      <Dialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.label ?? ''}?`}
        description="Its key is deleted from this server. Chats stay; they’ll use another provider."
      >
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setRemoving(null)}>
            Cancel
          </Button>
          <Button variant="destructive" loading={remove.isPending} onClick={() => removing && remove.mutate(removing)}>
            Remove provider
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function ProviderDialog({ ws, editing, onClose }: { ws: string; editing: AiProviderInfo | 'new' | null; onClose: () => void }) {
  const open = editing !== null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={editing && typeof editing === 'object' ? `Edit ${editing.label}` : 'Add an AI provider'}>
      {open && <ProviderForm key={editing === 'new' ? 'new' : editing.id} ws={ws} editing={editing} onDone={onClose} />}
    </Dialog>
  );
}

function ProviderForm({ ws, editing, onDone }: { ws: string; editing: AiProviderInfo | 'new'; onDone: () => void }) {
  const qc = useQueryClient();
  const isNew = editing === 'new';
  const [kind, setKind] = useState<AiProviderKind>(isNew ? 'anthropic' : editing.kind);
  const [label, setLabel] = useState(isNew ? '' : editing.label);
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(isNew ? '' : (editing.baseUrl ?? ''));
  const [model, setModel] = useState(isNew ? MODEL_EXAMPLES.anthropic : editing.model);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api(`/api/workspaces/${ws}/ai/providers`, { body: { kind, label: label.trim() || undefined, apiKey: apiKey.trim(), baseUrl: baseUrl.trim() || null, model: model.trim() } })
        : api(`/api/workspaces/${ws}/ai/providers/${editing.id}`, {
            method: 'PATCH',
            body: { label: label.trim(), model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}), ...(kind === 'openai-compatible' ? { baseUrl: baseUrl.trim() || null } : {}) },
          }),
    onSuccess: () => {
      toast(isNew ? 'Provider added' : 'Provider saved');
      void qc.invalidateQueries({ queryKey: aiKeys.providers(ws) });
      onDone();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (isNew && !apiKey.trim()) return setError('Paste the API key.');
        if (!model.trim()) return setError('Name the model to use.');
        if (kind === 'openai-compatible' && !baseUrl.trim()) return setError('An OpenAI-compatible provider needs its base URL.');
        setError(null);
        save.mutate();
      }}
    >
      {error && (
        <p role="alert" className="text-body text-error">
          {error}
        </p>
      )}
      {isNew && (
        <label className="flex flex-col gap-1.5 text-label font-medium">
          Provider
          <select
            value={kind}
            onChange={(e) => {
              const k = e.target.value as AiProviderKind;
              setKind(k);
              setModel(MODEL_EXAMPLES[k]);
            }}
            className="h-input rounded-md bg-surface-raised px-3 text-body font-normal ring-1 ring-border-strong/45 outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {aiProviderKinds.map((k) => (
              <option key={k} value={k}>
                {PROVIDER_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <Field label="Name" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={PROVIDER_LABEL[kind]} maxLength={60} hint="Shown as “Edited with …” on pages the AI changed." />
      <Field
        label={isNew ? 'API key' : 'New API key'}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
        placeholder={isNew ? (kind === 'openai-compatible' ? 'Any text if your server needs none' : 'Paste your key') : `Leave empty to keep ${editing.keyHint}`}
        hint="Encrypted on this server. Notey never shows it again."
      />
      {kind === 'openai-compatible' && (
        <Field label="Base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:11434/v1" inputMode="url" />
      )}
      <Field label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder={MODEL_EXAMPLES[kind]} spellCheck={false} hint="The model id your key can use. Test it after saving." />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          {isNew ? 'Add provider' : 'Save'}
        </Button>
      </div>
    </form>
  );
}
