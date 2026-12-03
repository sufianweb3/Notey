import { z } from 'zod';

/* Built-in AI (PRD 6.14): BYOK providers, selection actions, chats with grants. */

export const aiProviderKinds = ['anthropic', 'openai', 'google', 'openrouter', 'openai-compatible'] as const;
export type AiProviderKind = (typeof aiProviderKinds)[number];

export const PROVIDER_LABEL: Record<AiProviderKind, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-compatible',
};

/** Examples shown in the model field. The owner types the model their key can use. */
export const MODEL_EXAMPLES: Record<AiProviderKind, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-5-mini',
  google: 'gemini-2.5-flash',
  openrouter: 'anthropic/claude-sonnet-5-5',
  'openai-compatible': 'llama3.1',
};

/** Never includes the key: only its last four characters. */
export type AiProviderInfo = {
  id: string;
  kind: AiProviderKind;
  label: string;
  baseUrl: string | null;
  model: string;
  keyHint: string;
};

const baseUrl = z
  .url({ protocol: /^https?$/, message: 'Use an http(s) URL, e.g. http://localhost:11434/v1' })
  .max(300)
  .nullable()
  .optional();

export const createProviderInput = z
  .object({
    kind: z.enum(aiProviderKinds),
    label: z.string().trim().max(60).optional(),
    apiKey: z.string().trim().min(1, 'Paste the API key').max(500),
    baseUrl,
    model: z.string().trim().min(1, 'Name the model to use').max(120),
  })
  .refine((v) => v.kind !== 'openai-compatible' || !!v.baseUrl, { message: 'An OpenAI-compatible provider needs its base URL', path: ['baseUrl'] });

export const updateProviderInput = z
  .object({
    label: z.string().trim().max(60).optional(),
    apiKey: z.string().trim().min(1).max(500).optional(),
    baseUrl,
    model: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

// ── Selection actions ───────────────────────────────────────────────────────

export const selectionActions = ['improve', 'shorten', 'expand', 'grammar', 'tone', 'translate', 'summarize', 'table', 'tasks', 'custom'] as const;
export type SelectionAction = (typeof selectionActions)[number];

export const ACTION_LABEL: Record<SelectionAction, string> = {
  improve: 'Improve writing',
  shorten: 'Make shorter',
  expand: 'Make longer',
  grammar: 'Fix spelling and grammar',
  tone: 'Change tone',
  translate: 'Translate',
  summarize: 'Summarize',
  table: 'Make a table',
  tasks: 'Extract tasks',
  custom: 'Ask AI',
};

export const tones = ['professional', 'friendly', 'direct', 'confident', 'casual'] as const;

export const selectionInput = z.object({
  pageId: z.string().min(1),
  action: z.enum(selectionActions),
  text: z.string().min(1, 'Select some text first').max(30_000),
  tone: z.enum(tones).optional(),
  language: z.string().trim().max(40).optional(),
  instruction: z.string().trim().max(2_000).optional(),
  providerId: z.string().min(1).optional(),
});
export type SelectionInput = z.infer<typeof selectionInput>;

export const draftInput = z.object({
  pageId: z.string().min(1),
  prompt: z.string().trim().min(1, 'Say what to write').max(4_000),
  providerId: z.string().min(1).optional(),
});

// ── Chats ───────────────────────────────────────────────────────────────────

export type AiGrant = { pageId: string; title: string; type: string };
export type AiMessage = { id: string; role: 'user' | 'assistant'; content: string; createdAt: string };
export type AiChat = {
  id: string;
  pageId: string | null;
  title: string;
  createdAt: string;
  /** The pages this chat may read: its page plus what you @mention. */
  grants: AiGrant[];
  messages: AiMessage[];
};
export type AiChatSummary = { id: string; pageId: string | null; title: string; createdAt: string };

export const createChatInput = z.object({ pageId: z.string().min(1).nullable() });
export const grantInput = z.object({ pageId: z.string().min(1) });
export const sendMessageInput = z.object({ content: z.string().trim().min(1).max(8_000), providerId: z.string().min(1).optional() });

/** What the AI sees of one page. Long pages are cut so one chat can't blow the context window. */
export const MAX_PAGE_CHARS = 60_000;
export const MAX_HISTORY = 30;
