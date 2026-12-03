import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { createChatInput, createProviderInput, grantInput, updateProviderInput } from '../../../shared/ai';
import type { AppEnv, Deps } from '../../hono-env';
import * as chats from '../../services/ai/chats';
import * as providers from '../../services/ai/providers';
import type { WsCtx } from '../../services/context';
import { validationHook } from './errors';

/** Settings › AI and chat bookkeeping: /api/workspaces/:wsId/ai/* (owner session). */
export function aiSettingsRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  const a = deps.adapter;
  const secret = deps.env.NOTEY_SECRET;
  const ctx = (c: Context<AppEnv>): WsCtx => ({ workspaceId: c.req.param('wsId')!, actor: c.get('actor') });
  const json = <S extends Parameters<typeof zValidator>[1]>(schema: S) => zValidator('json', schema, validationHook);

  r.get('/ai/providers', async (c) => c.json({ providers: await providers.listProviders(a, ctx(c), secret) }));
  r.post('/ai/providers', json(createProviderInput), async (c) => c.json({ provider: await providers.createProvider(a, ctx(c), secret, c.req.valid('json')) }, 201));
  r.patch('/ai/providers/:id', json(updateProviderInput), async (c) =>
    c.json({ provider: await providers.updateProvider(a, ctx(c), secret, c.req.param('id'), c.req.valid('json')) }),
  );
  r.post('/ai/providers/:id/delete', async (c) => {
    await providers.deleteProvider(a, ctx(c), c.req.param('id'));
    return c.json({ ok: true });
  });

  r.get('/ai/chats', async (c) => c.json({ chats: await chats.listChats(a, ctx(c), c.req.query('pageId') || undefined) }));
  r.post('/ai/chats', json(createChatInput), async (c) => c.json({ chat: await chats.createChat(a, ctx(c), c.req.valid('json').pageId) }, 201));
  r.get('/ai/chats/:id', async (c) => c.json({ chat: await chats.getChat(a, ctx(c), c.req.param('id')) }));
  r.post('/ai/chats/:id/grants', json(grantInput), async (c) => c.json({ chat: await chats.grantPage(a, ctx(c), c.req.param('id'), c.req.valid('json').pageId) }));
  r.post('/ai/chats/:id/grants/remove', json(grantInput), async (c) =>
    c.json({ chat: await chats.revokePage(a, ctx(c), c.req.param('id'), c.req.valid('json').pageId) }),
  );
  return r;
}
