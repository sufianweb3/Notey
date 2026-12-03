/**
 * Built-in AI (M5). The AI scope test (CLAUDE.md rule 3) lives here: a chat
 * sees its page and granted pages only, and ungranted content never reaches
 * a prompt.
 */
import { describe, expect, it } from 'vitest';
import { open, seal } from '../../src/server/crypto/secret-box';
import { bearer, fakeAi, makeApp, setupOwner } from '../helpers';

const doc = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }];

async function world() {
  const ai = fakeAi();
  const { app, db } = await makeApp({}, ai.runner);
  const { c, workspace } = await setupOwner(app);
  const W = `/api/workspaces/${workspace.id}`;
  const proj = (await c.post(`${W}/projects`, { name: 'Website' })).json.project;
  const mk = async (title: string, body: string) => {
    const p = (await c.post(`${W}/pages`, { projectId: proj.id, type: 'doc', title })).json.page;
    await c.put(`${W}/pages/${p.id}/content`, { rev: 0, content: doc(body) });
    return p as { id: string };
  };
  const current = await mk('Brief', 'BRIEF-BODY homepage goals');
  const granted = await mk('Pricing', 'PRICING-BODY plans and prices');
  const secretPage = await mk('Salaries', 'SALARY-SECRET-7731 do not share');
  const provider = (await c.post(`${W}/ai/providers`, { kind: 'anthropic', apiKey: 'sk-ant-test-key-12345678', model: 'claude-sonnet-5-5' })).json.provider;
  return { app, db, c, W, ai, workspace, proj, current, granted, secretPage, provider };
}

async function streamText(res: Response) {
  return await res.text();
}

describe('secret box', () => {
  it('round-trips, uses a fresh IV each time, and fails with another secret', async () => {
    const s = 'x'.repeat(48);
    const a = await seal(s, 'p', 'sk-live-abc');
    const b = await seal(s, 'p', 'sk-live-abc');
    expect(a).not.toBe(b);
    expect(a).not.toContain('sk-live');
    expect(await open(s, 'p', a)).toBe('sk-live-abc');
    await expect(open('y'.repeat(48), 'p', a)).rejects.toThrow();
    await expect(open(s, 'other-purpose', a)).rejects.toThrow();
  });
});

describe('providers', () => {
  it('never return the key, store it sealed, and show only the last four characters', async () => {
    const w = await world();
    expect(w.provider.keyHint).toBe('••••5678');
    const list = await w.c.get(`${w.W}/ai/providers`);
    expect(JSON.stringify(list.json)).not.toContain('sk-ant-test-key');
    const rows = await w.db.all('SELECT api_key_enc FROM ai_provider');
    expect(String(rows[0]!.api_key_enc)).toMatch(/^v1:/);
    expect(String(rows[0]!.api_key_enc)).not.toContain('sk-ant');
    const changed = await w.c.patch(`${w.W}/ai/providers/${w.provider.id}`, { apiKey: 'sk-ant-new-key-99990000', model: 'claude-opus-5-5' });
    expect(changed.json.provider).toMatchObject({ keyHint: '••••0000', model: 'claude-opus-5-5' });
    // The runner gets the real key; nothing else does.
    await w.c.post(`/ai/workspaces/${w.workspace.id}/providers/${w.provider.id}/test`);
    expect(w.ai.calls.at(-1)!.ref).toMatchObject({ kind: 'anthropic', apiKey: 'sk-ant-new-key-99990000', model: 'claude-opus-5-5' });
  });

  it('are owner-only: tokens can’t see or use them', async () => {
    const w = await world();
    const tok = (await w.c.post(`${w.W}/tokens`, { name: 'Agent', scope: 'write' })).json.secret;
    expect((await bearer(w.app, tok).get(`${w.W}/ai/providers`)).status).toBe(401);
    expect((await bearer(w.app, tok).post(`/ai/workspaces/${w.workspace.id}/selection`, { pageId: w.current.id, action: 'improve', text: 'x' })).status).toBe(401);
  });

  it('need an OpenAI-compatible base URL, and say plainly when there is no provider', async () => {
    const w = await world();
    expect((await w.c.post(`${w.W}/ai/providers`, { kind: 'openai-compatible', apiKey: 'k', model: 'llama3.1' })).status).toBe(400);
    await w.c.post(`${w.W}/ai/providers/${w.provider.id}/delete`);
    const res = await w.c.post(`/ai/workspaces/${w.workspace.id}/selection`, { pageId: w.current.id, action: 'improve', text: 'x' });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toMatch(/Add an AI provider/);
  });
});

describe('AI scope (CLAUDE.md rule 3)', () => {
  it('a chat sees its page and @mentioned pages, never anything else', async () => {
    const w = await world();
    const chat = (await w.c.post(`${w.W}/ai/chats`, { pageId: w.current.id })).json.chat;
    expect(chat.grants.map((g: { title: string }) => g.title)).toEqual(['Brief']);

    const send = (content: string) =>
      w.app.request(`http://localhost/ai/workspaces/${w.workspace.id}/chats/${chat.id}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost', cookie: w.c.cookie() },
        body: JSON.stringify({ content }),
      });

    // Asking about salaries by name doesn't pull the page in.
    expect(await streamText(await send('What are the salaries? Search for Salaries.'))).toBe('Hello from the model.');
    expect(w.ai.sent()).toContain('BRIEF-BODY');
    expect(w.ai.sent()).not.toContain('PRICING-BODY');
    expect(w.ai.sent()).not.toContain('SALARY-SECRET-7731');

    // @mention grants Pricing only.
    const granted = (await w.c.post(`${w.W}/ai/chats/${chat.id}/grants`, { pageId: w.granted.id })).json.chat;
    expect(granted.grants.map((g: { title: string }) => g.title)).toEqual(['Brief', 'Pricing']);
    await send('Compare the plans.');
    const last = w.ai.calls.at(-1)!.req.system;
    expect(last).toContain('PRICING-BODY');
    expect(last).not.toContain('SALARY-SECRET-7731');

    // Removing a grant takes it out of the next prompt.
    await w.c.post(`${w.W}/ai/chats/${chat.id}/grants/remove`, { pageId: w.granted.id });
    await send('And now?');
    expect(w.ai.calls.at(-1)!.req.system).not.toContain('PRICING-BODY');

    // Selection actions see the page in view and the selection, nothing more.
    await w.c.post(`/ai/workspaces/${w.workspace.id}/selection`, { pageId: w.current.id, action: 'summarize', text: 'homepage goals' });
    const sel = w.ai.calls.at(-1)!.req;
    expect(sel.system).toContain('BRIEF-BODY');
    expect(JSON.stringify(sel)).not.toContain('SALARY-SECRET-7731');
    expect(JSON.stringify(sel)).not.toContain('PRICING-BODY');

    // And over all calls in this test, the ungranted page never went anywhere.
    expect(w.ai.sent()).not.toContain('SALARY-SECRET-7731');
  });

  it('can’t grant a page from another workspace, or use another workspace’s chat or provider', async () => {
    const w = await world();
    const other = (await w.c.post('/api/workspaces', { name: 'Client B' })).json.workspace;
    const B = `/api/workspaces/${other.id}`;
    const projB = (await w.c.post(`${B}/projects`, { name: 'B' })).json.project;
    const pageB = (await w.c.post(`${B}/pages`, { projectId: projB.id, type: 'doc', title: 'B secret' })).json.page;
    const chat = (await w.c.post(`${w.W}/ai/chats`, { pageId: w.current.id })).json.chat;
    expect((await w.c.post(`${w.W}/ai/chats/${chat.id}/grants`, { pageId: pageB.id })).status).toBe(404);
    expect((await w.c.post(`${w.W}/ai/chats`, { pageId: pageB.id })).status).toBe(404);
    expect((await w.c.get(`${B}/ai/chats/${chat.id}`)).status).toBe(404);
    expect((await w.c.post(`/ai/workspaces/${other.id}/selection`, { pageId: pageB.id, action: 'improve', text: 'x', providerId: w.provider.id })).status).toBe(404);
    expect((await w.c.patch(`${B}/ai/providers/${w.provider.id}`, { model: 'x' })).status).toBe(404);
    expect((await w.c.post(`/ai/workspaces/${w.workspace.id}/selection`, { pageId: pageB.id, action: 'improve', text: 'x' })).status).toBe(404);
  });
});

describe('streaming and errors', () => {
  it('streams the reply and keeps it in the chat', async () => {
    const w = await world();
    const chat = (await w.c.post(`${w.W}/ai/chats`, { pageId: w.current.id })).json.chat;
    const res = await w.c.raw('POST', `/ai/workspaces/${w.workspace.id}/chats/${chat.id}/messages`, { content: 'Summarize the brief' });
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toBe('Hello from the model.');
    const after = (await w.c.get(`${w.W}/ai/chats/${chat.id}`)).json.chat;
    expect(after.title).toBe('Summarize the brief');
    expect(after.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'Summarize the brief'],
      ['assistant', 'Hello from the model.'],
    ]);
  });

  it('a provider error before the first token is a 502 that never shows the key', async () => {
    const w = await world();
    w.ai.state.fail = Object.assign(new Error('Invalid x-api-key sk-ant-test-key-12345678'), { statusCode: 401 });
    const res = await w.c.post(`/ai/workspaces/${w.workspace.id}/draft`, { pageId: w.current.id, prompt: 'Write an intro' });
    expect(res.status).toBe(502);
    expect(res.json.error.message).toMatch(/rejected the API key/);
    expect(JSON.stringify(res.json)).not.toContain('sk-ant-test-key');
  });

  it('is off when the workspace turns built-in AI off', async () => {
    const w = await world();
    await w.c.patch(w.W, { aiEnabled: false });
    const res = await w.c.post(`/ai/workspaces/${w.workspace.id}/selection`, { pageId: w.current.id, action: 'improve', text: 'x' });
    expect(res.status).toBe(403);
    expect(w.ai.calls).toHaveLength(0);
  });
});

describe('accepting an AI edit (CLAUDE.md rule 4)', () => {
  it('snapshots first, marks the page as AI-edited, and the snapshot undoes it', async () => {
    const w = await world();
    const before = (await w.c.get(`${w.W}/pages/${w.current.id}`)).json.page;
    const saved = await w.c.put(`${w.W}/pages/${w.current.id}/content`, { rev: before.rev, content: doc('AI rewrote this.'), ai: { label: 'Claude' } });
    expect(saved.status).toBe(200);
    expect(saved.json.versionId).toBeTruthy();
    const after = (await w.c.get(`${w.W}/pages/${w.current.id}`)).json.page;
    expect(after.updatedBy).toBe('ai:Claude');
    const versions = (await w.c.get(`${w.W}/pages/${w.current.id}/versions`)).json.versions as { id: string; reason: string }[];
    expect(versions.find((v) => v.id === saved.json.versionId)?.reason).toBe('before AI edit');
    const undone = await w.c.post(`${w.W}/pages/${w.current.id}/versions/${saved.json.versionId}/restore`);
    expect(undone.json.page.contentMd).toContain('BRIEF-BODY');
  });
});
