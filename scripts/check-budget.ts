/**
 * Performance budget (CLAUDE.md rule 9, PRD §10). Run after `pnpm build:web`.
 * - The main chunk stays under 250 KB gzip.
 * - Everything the first screen loads (index.html's script, its static
 *   imports and CSS) stays under 400 KB gzip.
 * - Heavy engines never reach the first load: they're loaded on demand.
 */
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

type Chunk = { file: string; isEntry: boolean; imports: string[]; dynamicImports: string[]; packages: string[] };

const MAIN_BUDGET = 250 * 1024;
const FIRST_LOAD_BUDGET = 400 * 1024;
const LAZY = ['@excalidraw/excalidraw', '@xyflow/react', 'recharts', 'katex', 'mermaid', '@blocknote/core', 'ai', 'fflate', 'chrono-node', 'dompurify', 'marked'];

const chunks: Chunk[] = JSON.parse(readFileSync('dist/web-chunks.json', 'utf8'));
const byFile = new Map(chunks.map((c) => [c.file, c]));
const entry = chunks.find((c) => c.isEntry && /assets\/index-/.test(c.file));
if (!entry) throw new Error('No entry chunk in dist/web-chunks.json. Run pnpm build:web first.');

const initial = new Set<string>();
const walk = (file: string) => {
  if (initial.has(file)) return;
  initial.add(file);
  for (const i of byFile.get(file)?.imports ?? []) walk(i);
};
walk(entry.file);

const gz = (file: string) => gzipSync(readFileSync(`dist/web/${file}`)).length;
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const html = readFileSync('dist/web/index.html', 'utf8');
const css = [...html.matchAll(/href="\/(assets\/[^"]+\.css)"/g)].map((m) => m[1]!);

const main = gz(entry.file);
const firstLoad = [...initial, ...css].reduce((sum, f) => sum + gz(f), 0);
const leaked = [...initial].flatMap((f) => byFile.get(f)!.packages.filter((p) => LAZY.includes(p)).map((p) => `${p} in ${f}`));

console.log(`main chunk   ${kb(main)} gzip (budget ${kb(MAIN_BUDGET)})`);
console.log(`first load   ${kb(firstLoad)} gzip across ${initial.size} JS + ${css.length} CSS files (budget ${kb(FIRST_LOAD_BUDGET)})`);
const failures = [
  main > MAIN_BUDGET && `Main chunk is ${kb(main)}, over ${kb(MAIN_BUDGET)}.`,
  firstLoad > FIRST_LOAD_BUDGET && `First load is ${kb(firstLoad)}, over ${kb(FIRST_LOAD_BUDGET)}.`,
  ...leaked.map((l) => `Lazy engine in the first load: ${l}.`),
].filter(Boolean);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('lazy engines stay out of the first load: ok');
