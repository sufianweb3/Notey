import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import type { CanvasContent } from '../../shared/canvas';
import type { PageType, Task } from '../../shared/schemas';
import { page, task } from '../db/schema';
import type { DbAdapter } from '../db/types';
import { assertLiveWorkspace } from './content';
import type { WsCtx } from './context';
import { taskDto } from './tasks';

/*
 * Workspace export (PRD §6.12). The server hands out page bodies in batches
 * and the browser builds the zip, so no host has to hold a whole archive in
 * memory or spend its CPU budget compressing one.
 */

export const EXPORT_BATCH = 50;

export type ExportedPage = { id: string; type: PageType; md: string; canvas: CanvasContent | null };

/** Live pages after `after` (by id), with their Markdown and, for canvases, the scene. */
export async function exportPages(a: DbAdapter, ctx: WsCtx, after: string | null): Promise<{ pages: ExportedPage[]; next: string | null }> {
  await assertLiveWorkspace(a, ctx);
  const rows = await a.db
    .select({ id: page.id, type: page.type, md: page.contentMd, json: page.contentJson })
    .from(page)
    .where(and(eq(page.workspaceId, ctx.workspaceId), isNull(page.deletedAt), after ? gt(page.id, after) : undefined))
    .orderBy(asc(page.id))
    .limit(EXPORT_BATCH);
  const pages = rows.map((r) => {
    let canvas: CanvasContent | null = null;
    if (r.type === 'canvas' && r.json) {
      try {
        canvas = JSON.parse(r.json) as CanvasContent;
      } catch {
        canvas = null;
      }
    }
    return { id: r.id, type: r.type, md: r.md, canvas };
  });
  return { pages, next: rows.length === EXPORT_BATCH ? rows.at(-1)!.id : null };
}

/** Every live task in the workspace, done ones included. */
export async function exportTasks(a: DbAdapter, ctx: WsCtx): Promise<Task[]> {
  await assertLiveWorkspace(a, ctx);
  const rows = await a.db
    .select()
    .from(task)
    .where(and(eq(task.workspaceId, ctx.workspaceId), isNull(task.deletedAt)))
    .orderBy(asc(task.sort), asc(task.createdAt))
    .limit(10_000);
  return rows.map(taskDto);
}
