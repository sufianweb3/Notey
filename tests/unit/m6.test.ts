import { describe, expect, it } from 'vitest';
import {
  exportFileName,
  exportMarkdown,
  exportPaths,
  importLinkTargets,
  importMarkdown,
  normalizePath,
  planImport,
  relativePath,
  safeName,
  tasksMarkdown,
} from '../../src/shared/archive';
import type { PageNode, Task, Tree } from '../../src/shared/schemas';

const page = (p: Partial<PageNode> & Pick<PageNode, 'id' | 'projectId' | 'title'>): PageNode => ({
  folderId: null,
  type: 'doc',
  icon: null,
  sort: 0,
  updatedAt: '2026-12-01T00:00:00Z',
  updatedBy: 'user:1',
  ...p,
});

const tree: Tree = {
  projects: [
    { id: 'p1', name: 'Website', icon: null, sort: 0 },
    { id: 'p2', name: 'files', icon: null, sort: 1 },
    { id: 'p3', name: 'Website', icon: null, sort: 2 },
  ],
  folders: [
    { id: 'f1', projectId: 'p1', parentId: null, name: 'Specs: v2', sort: 0 },
    { id: 'f2', projectId: 'p1', parentId: 'f1', name: 'Drafts', sort: 0 },
  ],
  pages: [
    page({ id: 'a', projectId: 'p1', title: 'Pricing notes', sort: 0 }),
    page({ id: 'b', projectId: 'p1', title: 'pricing notes', sort: 1 }),
    page({ id: 'c', projectId: 'p1', folderId: 'f2', title: '', sort: 0 }),
    page({ id: 'd', projectId: 'p1', folderId: 'f1', title: 'Launch map', type: 'mindmap' }),
    page({ id: 'e', projectId: 'p2', title: 'Board', type: 'canvas' }),
  ],
};

describe('names and paths', () => {
  it('makes names safe on every OS', () => {
    expect(safeName('Q3: plan / review?')).toBe('Q3- plan - review-');
    expect(safeName('  ...hidden. ')).toBe('hidden');
    expect(safeName('CON')).toBe('CON-');
    expect(safeName('')).toBe('Untitled');
    expect(Array.from(safeName('😀'.repeat(200))).length).toBe(80);
  });

  it('gives every item a unique path and keeps the root names free', () => {
    const { projects, folders, pages } = exportPaths(tree);
    expect(projects.get('p1')).toBe('Website');
    expect(projects.get('p2')).toBe('files 2');
    expect(projects.get('p3')).toBe('Website 2');
    expect(folders.get('f2')).toBe('Website/Specs- v2/Drafts');
    expect(pages.get('a')).toBe('Website/Pricing notes.md');
    expect(pages.get('b')).toBe('Website/pricing notes 2.md');
    expect(pages.get('c')).toBe('Website/Specs- v2/Drafts/Untitled.md');
    expect(pages.get('d')).toBe('Website/Specs- v2/Launch map.mindmap.md');
    expect(pages.get('e')).toBe('files 2/Board.canvas.json');
  });

  it('normalises and refuses to climb out', () => {
    expect(normalizePath('a/./b/../c')).toBe('a/c');
    expect(normalizePath('a\\b')).toBe('a/b');
    expect(normalizePath('../etc/passwd')).toBeNull();
  });

  it('links between files relatively, encoded', () => {
    expect(relativePath('Website/Specs/Plan.md', 'Website/Pricing notes.md')).toBe('../Pricing%20notes.md');
    expect(relativePath('Website/Plan.md', 'files/id-a b.png')).toBe('../files/id-a%20b.png');
    expect(relativePath('Website/Plan.md', 'Website/Other.md')).toBe('Other.md');
  });
});

describe('export Markdown', () => {
  it('turns page links and file URLs into relative paths, and leaves the rest', () => {
    const md = [
      'See [Pricing](notey://page/a) and ![Board](notey://page/e).',
      '![Chart](/api/workspaces/ws1/files/f9)',
      '[Other workspace](/api/workspaces/ws2/files/f9) [web](https://example.com) [gone](notey://page/zzz)',
    ].join('\n');
    const out = exportMarkdown(md, 'Website/Specs- v2/Drafts/Untitled.md', 'ws1', exportPaths(tree).pages, new Map([['f9', exportFileName('f9', 'chart.png')]]));
    expect(out).toContain('[Pricing](../../Pricing%20notes.md)');
    expect(out).toContain('![Board](../../../files%202/Board.canvas.json)');
    expect(out).toContain('![Chart](../../../files/f9-chart.png)');
    expect(out).toContain('[Other workspace](/api/workspaces/ws2/files/f9)');
    expect(out).toContain('[web](https://example.com)');
    expect(out).toContain('[gone](notey://page/zzz)');
  });

  it('writes tasks by project with state, dates and repeats', () => {
    const t = (over: Partial<Task>): Task => ({
      id: 'x',
      projectId: null,
      pageId: null,
      title: 'Call Rafi',
      notesMd: '',
      status: 'todo',
      kind: 'once',
      dueDate: null,
      dueTime: null,
      rrule: null,
      sort: 0,
      completedAt: null,
      createdBy: 'u',
      updatedBy: 'u',
      createdAt: '',
      updatedAt: '',
      ...over,
    });
    const md = tasksMarkdown(
      [t({ projectId: 'p1', title: 'Ship pricing', status: 'done' }), t({ dueDate: '2026-12-04', dueTime: '15:00', notesMd: 'Ask about Q1' }), t({ title: 'Review logs', rrule: 'FREQ=DAILY', status: 'doing' })],
      new Map([['p1', 'Website']]),
    );
    expect(md).toBe(
      [
        '# Tasks',
        '',
        '## Inbox',
        '',
        '- [ ] Call Rafi (due 2026-12-04 15:00)',
        '  Ask about Q1',
        '- [/] Review logs (repeats FREQ=DAILY)',
        '',
        '## Website',
        '',
        '- [x] Ship pricing',
        '',
      ].join('\n'),
    );
  });
});

describe('import plan', () => {
  it('drops a shared top folder and names the project after it', () => {
    const plan = planImport([
      { path: 'Meeting notes/2026/Kickoff.md', size: 10 },
      { path: 'Meeting notes/Ideas.mindmap.md', size: 10 },
      { path: 'Meeting notes/Sketch.excalidraw', size: 10 },
      { path: 'Meeting notes/img/photo.png', size: 10 },
      { path: 'Meeting notes/.obsidian/app.json', size: 10 },
      { path: 'Meeting notes/__MACOSX/x.md', size: 10 },
      { path: 'Meeting notes/data.bin', size: 10 },
      { path: 'Meeting notes/Huge.md', size: 2_000_000 },
    ]);
    expect(plan.suggestedName).toBe('Meeting notes');
    expect(plan.root).toBe('Meeting notes/');
    expect(plan.manifest).toBe(false);
    expect(plan.pages.map((p) => [p.path, p.type, p.title, p.folders.join('/'), p.project])).toEqual([
      ['2026/Kickoff.md', 'doc', 'Kickoff', '2026', null],
      ['Ideas.mindmap.md', 'mindmap', 'Ideas', '', null],
      ['Sketch.excalidraw', 'canvas', 'Sketch', '', null],
    ]);
    expect([...plan.assets]).toEqual(['img/photo.png']);
    expect(plan.skipped.map((s) => s.path)).toEqual(['data.bin', 'Huge.md']);
  });

  it('reads a Notey export: top folders are projects, tasks.json comes along', () => {
    const plan = planImport(
      [
        { path: 'notey.json', size: 10 },
        { path: 'Tasks.md', size: 10 },
        { path: 'tasks.json', size: 10 },
        { path: 'Website/Specs/Plan.md', size: 10 },
        { path: 'Loose.md', size: 10 },
        { path: 'files/f9-chart.png', size: 10 },
      ],
      'Client A.zip',
    );
    expect(plan.manifest).toBe(true);
    expect(plan.suggestedName).toBe('Client A');
    expect(plan.tasksJson).toBe('tasks.json');
    expect(plan.pages.map((p) => [p.project, p.folders.join('/'), p.title])).toEqual([
      [null, '', 'Loose'],
      ['Website', 'Specs', 'Plan'],
    ]);
    expect([...plan.assets]).toEqual(['files/f9-chart.png']);
  });

  it('turns links back into page links and uploads, the round trip of export', () => {
    const md = '[Pricing](../Pricing%20notes.md) ![Chart](../../files/f9-chart.png) [web](https://x.dev) [anchor](#top) [up](../../../../etc.md)';
    const from = 'Website/Specs/Plan.md';
    expect(importLinkTargets(md, from)).toEqual(['Website/Pricing notes.md', 'files/f9-chart.png']);
    const out = importMarkdown(md, from, (path) =>
      path === 'Website/Pricing notes.md' ? 'notey://page/new1' : path === 'files/f9-chart.png' ? '/api/workspaces/w/files/new2' : undefined,
    );
    expect(out).toBe('[Pricing](notey://page/new1) ![Chart](/api/workspaces/w/files/new2) [web](https://x.dev) [anchor](#top) [up](../../../../etc.md)');
  });
});
