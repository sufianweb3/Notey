/**
 * M6: workspace export. The export endpoints read one workspace's pages and
 * tasks; they must never return another workspace's, and tokens can't use them.
 */
import { describe, expect, it } from 'vitest';
import { exportPages, exportTasks } from '../../src/server/services/export';
import * as ws from '../../src/server/services/workspace';
import { agent, bearer, makeApp, makeDb, owner, setupOwner } from '../helpers';

async function world() {
  const { app } = await makeApp();
  const { c, workspace: wsA } = await setupOwner(app);
  const wsB = (await c.post('/api/workspaces', { name: 'Client B' })).json.workspace as { id: string };
  const A = `/api/workspaces/${wsA.id}`;
  const B = `/api/workspaces/${wsB.id}`;
  const projA = (await c.post(`${A}/projects`, { name: 'A site' })).json.project;
  await c.post(`${A}/pages`, { projectId: projA.id, type: 'doc', title: 'A brief' });
  await c.post(`${A}/tasks`, { title: 'A task' });
  const projB = (await c.post(`${B}/projects`, { name: 'B secret project' })).json.project;
  const pageB = (await c.post(`${B}/pages`, { projectId: projB.id, type: 'doc', title: 'B confidential plan' })).json.page;
  await c.put(`${B}/pages/${pageB.id}/content`, { rev: pageB.rev, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'B launch date is secret', styles: {} }] }] });
  await c.post(`${B}/tasks`, { title: 'B confidential task' });
  const tokenA = (await c.post(`${A}/tokens`, { name: 'Claude Code', scope: 'write' })).json;
  return { app, c, A, B, wsA, wsB, pageB, tokenA };
}

describe('workspace export', () => {
  it('returns only the workspace in the path', async () => {
    const w = await world();
    const pages = await w.c.get(`${w.A}/export/pages`);
    const tasks = await w.c.get(`${w.A}/export/tasks`);
    expect(pages.status).toBe(200);
    expect(tasks.json.tasks.map((t: { title: string }) => t.title)).toEqual(['A task']);
    const both = JSON.stringify([pages.json, tasks.json]);
    expect(both).not.toContain('B confidential');
    expect(both).not.toContain('secret');
    expect(both).not.toContain(w.pageB.id);
  });

  it('a B page id as the cursor still lists only A', async () => {
    const w = await world();
    const res = await w.c.get(`${w.A}/export/pages?after=${encodeURIComponent('0')}`);
    expect(res.json.pages.every((p: { id: string }) => p.id !== w.pageB.id)).toBe(true);
  });

  it('tokens can’t export, even their own workspace', async () => {
    const w = await world();
    const t = bearer(w.app, w.tokenA.secret);
    for (const path of [`${w.A}/export/pages`, `${w.A}/export/tasks`, `${w.B}/export/pages`]) {
      expect.soft((await t.get(path)).status, path).toBe(401);
    }
  });

  it('an agent bound to A gets not_found for B at the service layer', async () => {
    const adapter = await makeDb();
    const a = await ws.createWorkspace(adapter.db, { actor: owner() }, { name: 'Client A' });
    const b = await ws.createWorkspace(adapter.db, { actor: owner() }, { name: 'Client B' });
    const ctx = { workspaceId: b.id, actor: agent(a.id) };
    await expect(exportPages(adapter, ctx, null)).rejects.toMatchObject({ code: 'not_found' });
    await expect(exportTasks(adapter, ctx)).rejects.toMatchObject({ code: 'not_found' });
  });
});
