import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { MAX_HISTORY, MAX_PAGE_CHARS, type AiChat, type AiChatSummary, type AiGrant, type AiMessage } from '../../../shared/ai';
import { nowIso, uuidv7 } from '../../../shared/ids';
import { aiChat, aiGrant, aiMessage, page } from '../../db/schema';
import type { DbAdapter } from '../../db/types';
import { livePage } from '../content';
import { ServiceError, type WsCtx } from '../context';
import { assertAiAvailable } from './providers';
import type { RunMessage } from './runner';

/*
 * Chats and the AI context builder (CLAUDE.md rule 3). A chat may read only
 * its own page and the pages granted to it (by @mention). Nothing else in
 * the workspace reaches a prompt; tests/services/ai-scope.test.ts holds the line.
 */

type ChatRow = typeof aiChat.$inferSelect;

async function chatRow(a: DbAdapter, ctx: WsCtx, id: string): Promise<ChatRow> {
  const [r] = await a.db.select().from(aiChat).where(and(eq(aiChat.id, id), eq(aiChat.workspaceId, ctx.workspaceId)));
  if (!r) throw new ServiceError('not_found', 'Chat not found');
  return r;
}

/** The pages a chat may read, in grant order, live ones only. */
export async function chatPages(a: DbAdapter, ctx: WsCtx, chat: ChatRow) {
  const grants = await a.db
    .select({ pageId: aiGrant.pageId })
    .from(aiGrant)
    .where(and(eq(aiGrant.chatId, chat.id), eq(aiGrant.workspaceId, ctx.workspaceId)));
  const ids = [...new Set([...(chat.pageId ? [chat.pageId] : []), ...grants.map((g) => g.pageId)])];
  if (!ids.length) return [];
  const rows = await a.db
    .select({ id: page.id, title: page.title, type: page.type, md: page.contentMd })
    .from(page)
    .where(and(eq(page.workspaceId, ctx.workspaceId), inArray(page.id, ids), isNull(page.deletedAt)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
}

export async function createChat(a: DbAdapter, ctx: WsCtx, pageId: string | null): Promise<AiChat> {
  await assertAiAvailable(a, ctx);
  if (pageId) await livePage(a, ctx, pageId);
  const row: ChatRow = { id: uuidv7(), workspaceId: ctx.workspaceId, pageId, title: '', createdAt: nowIso() };
  await a.db.insert(aiChat).values(row);
  return getChat(a, ctx, row.id);
}

export async function listChats(a: DbAdapter, ctx: WsCtx, pageId?: string): Promise<AiChatSummary[]> {
  await assertAiAvailable(a, ctx);
  const rows = await a.db
    .select()
    .from(aiChat)
    .where(and(eq(aiChat.workspaceId, ctx.workspaceId), pageId ? eq(aiChat.pageId, pageId) : undefined))
    .orderBy(desc(aiChat.createdAt))
    .limit(50);
  return rows.map((r) => ({ id: r.id, pageId: r.pageId, title: r.title, createdAt: r.createdAt }));
}

export async function getChat(a: DbAdapter, ctx: WsCtx, id: string): Promise<AiChat> {
  await assertAiAvailable(a, ctx);
  const chat = await chatRow(a, ctx, id);
  const pages = await chatPages(a, ctx, chat);
  const msgs = await a.db
    .select()
    .from(aiMessage)
    .where(and(eq(aiMessage.chatId, id), eq(aiMessage.workspaceId, ctx.workspaceId)))
    .orderBy(asc(aiMessage.createdAt), asc(aiMessage.id));
  return {
    id: chat.id,
    pageId: chat.pageId,
    title: chat.title,
    createdAt: chat.createdAt,
    grants: pages.map((p): AiGrant => ({ pageId: p.id, title: p.title, type: p.type })),
    messages: msgs.filter((m) => m.role !== 'system').map((m): AiMessage => ({ id: m.id, role: m.role as 'user' | 'assistant', content: m.content, createdAt: m.createdAt })),
  };
}

/** @mention: lets this chat read one more page of the same workspace. */
export async function grantPage(a: DbAdapter, ctx: WsCtx, chatId: string, pageId: string): Promise<AiChat> {
  await assertAiAvailable(a, ctx);
  const chat = await chatRow(a, ctx, chatId);
  await livePage(a, ctx, pageId);
  if (pageId !== chat.pageId) {
    await a.run('INSERT OR IGNORE INTO ai_grant (id, workspace_id, chat_id, page_id) VALUES (?, ?, ?, ?)', [uuidv7(), ctx.workspaceId, chatId, pageId]);
  }
  return getChat(a, ctx, chatId);
}

/** Removing the chat's own page takes it out of context too. */
export async function revokePage(a: DbAdapter, ctx: WsCtx, chatId: string, pageId: string): Promise<AiChat> {
  await assertAiAvailable(a, ctx);
  const chat = await chatRow(a, ctx, chatId);
  if (chat.pageId === pageId) await a.db.update(aiChat).set({ pageId: null }).where(and(eq(aiChat.id, chatId), eq(aiChat.workspaceId, ctx.workspaceId)));
  await a.db.delete(aiGrant).where(and(eq(aiGrant.chatId, chatId), eq(aiGrant.pageId, pageId), eq(aiGrant.workspaceId, ctx.workspaceId)));
  return getChat(a, ctx, chatId);
}

export async function addMessage(a: DbAdapter, ctx: WsCtx, chatId: string, role: 'user' | 'assistant', content: string): Promise<AiMessage> {
  const m = { id: uuidv7(), workspaceId: ctx.workspaceId, chatId, role, content, createdAt: nowIso() };
  await a.db.insert(aiMessage).values(m);
  if (role === 'user') {
    // The first question names the chat.
    await a.run(`UPDATE ai_chat SET title = ? WHERE id = ? AND workspace_id = ? AND title = ''`, [content.replace(/\s+/g, ' ').slice(0, 80), chatId, ctx.workspaceId]);
  }
  return { id: m.id, role, content, createdAt: m.createdAt };
}

const clip = (s: string) => (s.length > MAX_PAGE_CHARS ? `${s.slice(0, MAX_PAGE_CHARS)}\n\n[…cut: the page is longer than this]` : s);

/** The pages the assistant may use, as one fenced block per page. Nothing else. */
export function pagesBlock(pages: { id: string; title: string; type: string; md: string }[]): string {
  if (!pages.length) return 'No pages are shared with you in this chat.';
  return pages
    .map((p) => `<page id="${p.id}" title="${(p.title || 'Untitled').replace(/"/g, "'")}" type="${p.type}">\n${clip(p.md)}\n</page>`)
    .join('\n\n');
}

export const CHAT_SYSTEM = [
  'You are the writing assistant inside Notey, a notes and tasks app.',
  'You can read only the pages below: the page this chat belongs to and pages the user shared with @. You cannot see anything else in the workspace, and you cannot change pages yourself: the user inserts your text when they choose.',
  'Answer in Markdown. Be direct and specific. If the pages don’t contain the answer, say so instead of guessing.',
].join(' ');

/** Builds the prompt for a chat turn: system + allowed pages, then recent history. */
export async function chatPrompt(a: DbAdapter, ctx: WsCtx, chatId: string): Promise<{ system: string; messages: RunMessage[] }> {
  const chat = await chatRow(a, ctx, chatId);
  const pages = await chatPages(a, ctx, chat);
  const history = await a.db
    .select({ role: aiMessage.role, content: aiMessage.content })
    .from(aiMessage)
    .where(and(eq(aiMessage.chatId, chatId), eq(aiMessage.workspaceId, ctx.workspaceId)))
    .orderBy(desc(aiMessage.createdAt), desc(aiMessage.id))
    .limit(MAX_HISTORY);
  return {
    system: `${CHAT_SYSTEM}\n\n${pagesBlock(pages.map((p) => ({ ...p, md: p.md ?? '' })))}`,
    messages: history
      .reverse()
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
  };
}
