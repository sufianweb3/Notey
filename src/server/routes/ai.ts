import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { draftInput, selectionInput, sendMessageInput } from '../../shared/ai';
import type { AppEnv, Deps } from '../hono-env';
import { addMessage, chatPrompt, getChat } from '../services/ai/chats';
import { draftPrompt, selectionPrompt } from '../services/ai/prompts';
import { assertAiAvailable, resolveModel } from '../services/ai/providers';
import { explainProviderError, type ModelRef, type RunRequest } from '../services/ai/runner';
import { getPage } from '../services/content';
import { assertOwner, type WsCtx } from '../services/context';
import { validationHook } from './api/errors';

/*
 * /ai/*: streaming model calls for the owner (PRD 6.14). Text streams back as
 * plain UTF-8. An error before the first token is a JSON error with a status;
 * an error after it ends the stream with ERROR_MARK and a message, and the
 * client keeps what arrived (DESIGN.md AI states).
 */

export const ERROR_MARK = '\u0000ERROR:';

function plainStream(
  first: IteratorResult<string>,
  it: AsyncIterator<string>,
  apiKey: string,
  onEnd?: (text: string) => Promise<unknown>,
): Response {
  const enc = new TextEncoder();
  let text = '';
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (!first.done) {
          text += first.value;
          controller.enqueue(enc.encode(first.value));
          for (let r = await it.next(); !r.done; r = await it.next()) {
            text += r.value;
            controller.enqueue(enc.encode(r.value));
          }
        }
      } catch (e) {
        if (!(e instanceof Error && e.name === 'AbortError')) controller.enqueue(enc.encode(`${ERROR_MARK}${explainProviderError(e, apiKey)}`));
      } finally {
        try {
          await onEnd?.(text);
        } finally {
          controller.close();
        }
      }
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

export function aiRoutes(deps: Deps) {
  const a = deps.adapter;
  const r = new Hono<AppEnv>();
  const ctx = (c: Context<AppEnv>): WsCtx => ({ workspaceId: c.req.param('wsId')!, actor: c.get('actor') });

  /** Calls the model and waits for the first token, so setup errors get a proper status. */
  async function run(c: Context<AppEnv>, model: ModelRef, req: RunRequest, onEnd?: (text: string) => Promise<unknown>) {
    const it = deps.ai.stream(model, { ...req, signal: c.req.raw.signal })[Symbol.asyncIterator]();
    let first: IteratorResult<string>;
    try {
      first = await it.next();
    } catch (e) {
      if (onEnd) await onEnd('');
      return c.json({ error: { code: 'ai_provider', message: explainProviderError(e, model.apiKey) } }, 502);
    }
    return plainStream(first, it, model.apiKey, onEnd);
  }

  r.post('/workspaces/:wsId/selection', zValidator('json', selectionInput, validationHook), async (c) => {
    const input = c.req.valid('json');
    await assertAiAvailable(a, ctx(c));
    const p = await getPage(a, ctx(c), input.pageId);
    const model = await resolveModel(a, ctx(c), deps.env.NOTEY_SECRET, input.providerId);
    return run(c, model, selectionPrompt(input, p.title, p.contentMd));
  });

  r.post('/workspaces/:wsId/draft', zValidator('json', draftInput, validationHook), async (c) => {
    const input = c.req.valid('json');
    await assertAiAvailable(a, ctx(c));
    const p = await getPage(a, ctx(c), input.pageId);
    const model = await resolveModel(a, ctx(c), deps.env.NOTEY_SECRET, input.providerId);
    return run(c, model, draftPrompt(input.prompt, p.title, p.contentMd));
  });

  r.post('/workspaces/:wsId/chats/:chatId/messages', zValidator('json', sendMessageInput, validationHook), async (c) => {
    const input = c.req.valid('json');
    const chatId = c.req.param('chatId');
    await getChat(a, ctx(c), chatId); // access check: this workspace, AI on, owner
    const model = await resolveModel(a, ctx(c), deps.env.NOTEY_SECRET, input.providerId);
    await addMessage(a, ctx(c), chatId, 'user', input.content);
    const prompt = await chatPrompt(a, ctx(c), chatId);
    // Whatever arrived is kept, even when stopped part-way.
    return run(c, model, prompt, (text) => (text.trim() ? addMessage(a, ctx(c), chatId, 'assistant', text) : Promise.resolve()));
  });

  /** A tiny request to check key and model before you rely on them. */
  r.post('/workspaces/:wsId/providers/:id/test', async (c) => {
    assertOwner(ctx(c), 'test AI providers');
    const model = await resolveModel(a, ctx(c), deps.env.NOTEY_SECRET, c.req.param('id'));
    let out = '';
    try {
      for await (const t of deps.ai.stream(model, { system: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'Say OK.' }], maxOutputTokens: 20 })) {
        out += t;
        if (out.length > 40) break;
      }
      return c.json({ ok: true, reply: out.trim().slice(0, 40) });
    } catch (e) {
      return c.json({ ok: false, message: explainProviderError(e, model.apiKey) });
    }
  });

  return r;
}
