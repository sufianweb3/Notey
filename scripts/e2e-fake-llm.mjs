// Stand-in OpenAI-compatible model for e2e tests (and local checks): streams a
// canned reply chosen from the last user message. Usage: node scripts/e2e-fake-llm.mjs [port]
import { createServer } from 'node:http';

const replyFor = (prompt) => {
  if (/Extract tasks|action items/i.test(prompt)) return '- [ ] Email Rafi the hero copy\n- [ ] Book the launch call with Mei';
  if (/Summarize/i.test(prompt)) return '- The homepage launches in December\n- Hero copy is ready';
  if (/Make a table|Markdown table/i.test(prompt)) return '| Item | Owner |\n|---|---|\n| Hero copy | Rafi |\n| Launch call | Mei |';
  if (/Improve the writing|Fix spelling/i.test(prompt)) return 'We ship the new hero in December.';
  if (/checklist/i.test(prompt)) return '## Launch checklist\n\n- [ ] Final copy review\n- [ ] QA on mobile\n- [ ] Announce to the team';
  return 'This page plans the **December homepage launch**: the hero copy is ready, and the launch call still needs booking.';
};

createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    res.writeHead(404).end();
    return;
  }
  const json = JSON.parse(body || '{}');
  const last = [...(json.messages ?? [])].reverse().find((m) => m.role === 'user');
  const text = replyFor(typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? ''));
  const base = { id: 'chatcmpl-local', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: json.model };
  if (!json.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const words = text.split(/(\s+)/);
  for (const w of words) {
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: w }, finish_reason: null }] })}\n\n`);
    await new Promise((r) => setTimeout(r, 25));
  }
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
  res.end('data: [DONE]\n\n');
}).listen(Number(process.argv[2] ?? 4010), '127.0.0.1', () => console.log(`fake LLM on http://127.0.0.1:${process.argv[2] ?? 4010}/v1`));
