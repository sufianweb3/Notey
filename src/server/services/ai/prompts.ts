import type { SelectionInput } from '../../../shared/ai';
import { MAX_PAGE_CHARS } from '../../../shared/ai';
import type { RunRequest } from './runner';

/* Prompts for selection actions and /ai drafts. The page in view is the only context. */

const OUTPUT_RULES =
  'Reply with the result only, in Markdown: no preamble, no explanation, no quotes around it. Keep the language of the original unless asked to translate. Keep links, names and numbers exactly.';

const ACTIONS: Record<SelectionInput['action'], (i: SelectionInput) => string> = {
  improve: () => 'Improve the writing of the selected text: clearer, tighter, same meaning and roughly the same length.',
  shorten: () => 'Make the selected text noticeably shorter, keeping what matters.',
  expand: () => 'Make the selected text longer and more complete, adding useful detail that fits the page. Don’t invent facts.',
  grammar: () => 'Fix spelling, grammar and punctuation in the selected text. Change nothing else.',
  tone: (i) => `Rewrite the selected text in a ${i.tone ?? 'professional'} tone. Same meaning.`,
  translate: (i) => `Translate the selected text into ${i.language || 'English'}.`,
  summarize: () => 'Summarize the selected text in a few short bullet points.',
  table: () => 'Turn the selected text into a Markdown table with a header row. Pick sensible columns.',
  tasks: () =>
    'List the concrete action items in the selected text, one per line, as "- [ ] task". Start each with a verb, keep each under 12 words, and include a date in the words when the text gives one. If there are none, reply with nothing.',
  custom: (i) => i.instruction || 'Improve the selected text.',
};

const page = (md: string) => (md.length > MAX_PAGE_CHARS ? `${md.slice(0, MAX_PAGE_CHARS)}\n[…]` : md);

export function selectionPrompt(i: SelectionInput, pageTitle: string, pageMd: string): RunRequest {
  return {
    system: `You edit text inside Notey. ${OUTPUT_RULES}\n\nFor context, the page the text comes from:\n<page title="${(pageTitle || 'Untitled').replace(/"/g, "'")}">\n${page(pageMd)}\n</page>`,
    messages: [{ role: 'user', content: `${ACTIONS[i.action](i)}\n\n<selected>\n${i.text}\n</selected>` }],
  };
}

export function draftPrompt(prompt: string, pageTitle: string, pageMd: string): RunRequest {
  return {
    system: `You draft content for a page in Notey. ${OUTPUT_RULES} Use headings, lists and tables where they help.\n\nThe page so far:\n<page title="${(pageTitle || 'Untitled').replace(/"/g, "'")}">\n${page(pageMd)}\n</page>`,
    messages: [{ role: 'user', content: prompt }],
  };
}
