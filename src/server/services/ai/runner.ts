import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { streamText } from 'ai';
import type { AiProviderKind } from '../../../shared/ai';

/*
 * The one place that talks to model providers. Everything else hands it a
 * system prompt and messages that the context builder already scoped.
 * Tests swap in a runner that records what would have been sent.
 */

export type ModelRef = { kind: AiProviderKind; apiKey: string; baseUrl: string | null; model: string };
export type RunMessage = { role: 'user' | 'assistant'; content: string };
export type RunRequest = { system: string; messages: RunMessage[]; signal?: AbortSignal; maxOutputTokens?: number };

export interface AiRunner {
  stream(ref: ModelRef, req: RunRequest): AsyncIterable<string>;
}

// Static imports on purpose: a dynamic import() makes esbuild initialise shared
// modules (zod's mini build, also used by the MCP SDK) lazily, which breaks MCP.
function modelFor(ref: ModelRef) {
  switch (ref.kind) {
    case 'anthropic': {
      return createAnthropic({ apiKey: ref.apiKey, ...(ref.baseUrl ? { baseURL: ref.baseUrl } : {}) })(ref.model);
    }
    case 'openai': {
      return createOpenAI({ apiKey: ref.apiKey, ...(ref.baseUrl ? { baseURL: ref.baseUrl } : {}) })(ref.model);
    }
    case 'google': {
      return createGoogleGenerativeAI({ apiKey: ref.apiKey })(ref.model);
    }
    case 'openrouter':
    case 'openai-compatible': {
      const baseURL = ref.kind === 'openrouter' ? 'https://openrouter.ai/api/v1' : ref.baseUrl!;
      return createOpenAICompatible({ name: ref.kind, baseURL, apiKey: ref.apiKey })(ref.model);
    }
  }
}

/** The real runner: the Vercel AI SDK over the provider's HTTP API (fetch only). */
export function sdkRunner(): AiRunner {
  return {
    async *stream(ref, req) {
      let failure: unknown;
      const result = streamText({
        model: modelFor(ref),
        system: req.system,
        messages: req.messages,
        abortSignal: req.signal,
        maxRetries: 1,
        maxOutputTokens: req.maxOutputTokens ?? 4_000,
        onError: ({ error }) => {
          failure = error;
        },
      });
      for await (const chunk of result.textStream) yield chunk;
      if (failure) throw failure;
    },
  };
}

/** Provider errors, said plainly. The key never appears in them. */
export function explainProviderError(e: unknown, apiKey?: string): string {
  const raw = e instanceof Error ? e.message : String(e);
  const status = (e as { statusCode?: number })?.statusCode;
  const scrub = (s: string) => (apiKey ? s.split(apiKey).join('••••') : s);
  if (status === 401 || status === 403 || /api key|unauthori[sz]ed|authentication/i.test(raw)) return 'The provider rejected the API key. Check it in Settings › AI.';
  if (status === 404 || /model.*(not found|does not exist)|unknown model/i.test(raw)) return 'The provider doesn’t know that model. Check the model name in Settings › AI.';
  if (status === 429 || /rate limit|quota|insufficient/i.test(raw)) return 'The provider says you’re over your rate limit or quota. Try again later.';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(raw)) return 'Couldn’t reach the provider. Check the base URL or your connection.';
  return `The provider returned an error: ${scrub(raw).slice(0, 200)}`;
}
