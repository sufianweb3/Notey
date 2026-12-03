import type { PageType, Task, Tree } from './schemas';

/*
 * Workspace export and Markdown import (PRD §6.12), the parts with no I/O:
 * file names, paths, link rewriting and the import plan. The browser does the
 * zipping and the API calls, so the server never builds an archive.
 *
 * Export layout:
 *   notey.json                     marks a Notey export (format version, workspace name)
 *   <Project>/<Folder>/<Page>.md   docs
 *            …/<Page>.mindmap.md   mindmaps, as outlines
 *            …/<Page>.canvas.json  canvases, as Excalidraw files (open in excalidraw.com too)
 *            …/<Page>.tasks.md     task list pages
 *   files/<id>-<name>              uploaded images and files the pages use
 *   Tasks.md, tasks.json           every task, readable and re-importable
 * Links between pages and to files become relative paths, and import turns
 * them back into page links and uploads.
 */

export const MANIFEST = 'notey.json';
export const FILES_DIR = 'files';
export type Manifest = { notey: 1; workspace: string; exportedAt: string };

export const PAGE_EXT: Record<PageType, string> = { doc: '.md', mindmap: '.mindmap.md', canvas: '.canvas.json', tasklist: '.tasks.md' };

/** Import limits: enough for a large notes folder, small enough for one browser session. */
export const IMPORT_MAX_PAGES = 1000;
export const IMPORT_MAX_TEXT_BYTES = 1_000_000;

// eslint-disable-next-line no-control-regex -- control characters are exactly what's being removed
const RESERVED = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A file or folder name that's safe on Windows, macOS and Linux. */
export function safeName(name: string, fallback = 'Untitled'): string {
  let s = name.normalize('NFC').replace(RESERVED, '-').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').replace(/[. ]+$/, '');
  s = Array.from(s).slice(0, 80).join('').trim();
  if (WINDOWS_DEVICE.test(s)) s = `${s}-`;
  return s || fallback;
}

/** Hands out names unique within one folder (case-insensitive), adding " 2", " 3"… */
function uniqueNamer() {
  const taken = new Set<string>();
  return (stem: string, ext = '') => {
    for (let n = 1; ; n++) {
      const name = n === 1 ? `${stem}${ext}` : `${stem} ${n}${ext}`;
      if (!taken.has(name.toLowerCase())) {
        taken.add(name.toLowerCase());
        return name;
      }
    }
  };
}

/** Archive path for every project, folder and page in the tree. */
export function exportPaths(tree: Tree) {
  const projects = new Map<string, string>();
  const folders = new Map<string, string>();
  const pages = new Map<string, string>();
  const namers = new Map<string, ReturnType<typeof uniqueNamer>>();
  const namer = (key: string) => {
    let n = namers.get(key);
    if (!n) namers.set(key, (n = uniqueNamer()));
    return n;
  };
  // The root holds the manifest, Tasks.md, tasks.json and files/.
  const root = namer('');
  for (const reserved of [MANIFEST, 'Tasks.md', 'tasks.json', FILES_DIR]) root(reserved);

  for (const p of [...tree.projects].sort((a, b) => a.sort - b.sort)) projects.set(p.id, root(safeName(p.name, 'Project')));
  const folderPath = (id: string, seen = new Set<string>()): string | undefined => {
    if (folders.has(id)) return folders.get(id);
    const f = tree.folders.find((x) => x.id === id);
    if (!f || seen.has(id)) return undefined;
    seen.add(id);
    const parent = f.parentId ? folderPath(f.parentId, seen) : projects.get(f.projectId);
    if (parent === undefined) return undefined;
    const path = `${parent}/${namer(parent)(safeName(f.name, 'Folder'))}`;
    folders.set(id, path);
    return path;
  };
  for (const f of [...tree.folders].sort((a, b) => a.sort - b.sort)) folderPath(f.id);
  for (const p of [...tree.pages].sort((a, b) => a.sort - b.sort)) {
    const dir = p.folderId ? folders.get(p.folderId) : projects.get(p.projectId);
    if (dir === undefined) continue;
    pages.set(p.id, `${dir}/${namer(dir)(safeName(p.title), PAGE_EXT[p.type])}`);
  }
  return { projects, folders, pages };
}

const segments = (path: string) => path.split('/').filter(Boolean);
const dirOf = (path: string) => segments(path).slice(0, -1);

/** Normalises `a/./b/../c` and refuses to climb out of the archive. */
export function normalizePath(path: string): string | null {
  const out: string[] = [];
  for (const s of path.replace(/\\/g, '/').split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(s);
  }
  return out.join('/');
}

/** The relative link from one archive file to another, each segment URL-encoded. */
export function relativePath(from: string, to: string): string {
  const a = dirOf(from);
  const b = segments(to);
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i).map(encodeURIComponent)].join('/');
}

// Markdown links and images: [text](dest "title") or ![alt](<dest with spaces>)
const LINK = /(!?\[(?:[^\]\\]|\\.)*\]\()(<[^>\n]+>|[^)\s]+)((?:\s+"[^"\n]*")?\))/g;

/** Rewrites each link destination `fn` returns a value for; the rest stay as they are. */
export function rewriteLinks(md: string, fn: (dest: string) => string | undefined): string {
  return md.replace(LINK, (whole, open: string, raw: string, close: string) => {
    const dest = raw.startsWith('<') ? raw.slice(1, -1) : raw;
    const next = fn(dest);
    if (next === undefined) return whole;
    return `${open}${/[\s()<>]/.test(next) ? `<${next}>` : next}${close}`;
  });
}

const PAGE_LINK = /^notey:\/\/page\/([\w-]+)$/;

/** Every uploaded file a workspace's Markdown or canvas points at. */
export function fileIdsIn(text: string, ws: string): string[] {
  const re = new RegExp(`/api/workspaces/${ws.replace(/[^\w-]/g, '')}/files/([\\w-]+)`, 'g');
  return [...new Set([...text.matchAll(re)].map((m) => m[1]!))];
}

/** Export: page links and file URLs in a page's Markdown become relative archive paths. */
export function exportMarkdown(md: string, from: string, ws: string, pagePaths: Map<string, string>, filePaths: Map<string, string>): string {
  const fileUrl = new RegExp(`^/api/workspaces/${ws.replace(/[^\w-]/g, '')}/files/([\\w-]+)$`);
  return rewriteLinks(md, (dest) => {
    const page = PAGE_LINK.exec(dest)?.[1];
    if (page) {
      const to = pagePaths.get(page);
      return to ? relativePath(from, to) : undefined;
    }
    const file = fileUrl.exec(dest)?.[1];
    if (file) {
      const to = filePaths.get(file);
      return to ? relativePath(from, to) : undefined;
    }
    return undefined;
  });
}

/** Archive name for an uploaded file: its id keeps it unique, its name keeps it readable. */
export function exportFileName(id: string, name: string): string {
  return `${FILES_DIR}/${id}-${safeName(name, 'file')}`;
}

const STATUS_BOX: Record<Task['status'], string> = { todo: ' ', doing: '/', done: 'x' };

/** Tasks.md: every task by project (Inbox first), readable anywhere. */
export function tasksMarkdown(tasks: Task[], projectNames: Map<string, string>): string {
  const groups = new Map<string, Task[]>();
  for (const t of tasks) {
    const key = t.projectId && projectNames.has(t.projectId) ? t.projectId : '';
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const order = ['', ...[...groups.keys()].filter((k) => k)];
  const out: string[] = ['# Tasks', ''];
  for (const key of order) {
    const list = groups.get(key);
    if (!list?.length) continue;
    out.push(`## ${key ? projectNames.get(key) : 'Inbox'}`, '');
    for (const t of list) {
      const meta = [t.dueDate && `due ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}`, t.rrule && `repeats ${t.rrule}`].filter(Boolean).join(', ');
      out.push(`- [${STATUS_BOX[t.status]}] ${t.title.replace(/\n/g, ' ')}${meta ? ` (${meta})` : ''}`);
      if (t.notesMd.trim()) out.push(...t.notesMd.trim().split('\n').map((l) => `  ${l}`));
    }
    out.push('');
  }
  return out.join('\n');
}

/** tasks.json: what import needs to recreate the tasks. */
export type ArchivedTask = Pick<Task, 'title' | 'notesMd' | 'status' | 'dueDate' | 'dueTime' | 'rrule'> & { project: string | null };

export function archivedTasks(tasks: Task[], projectPaths: Map<string, string>): ArchivedTask[] {
  return tasks.map((t) => ({
    title: t.title,
    notesMd: t.notesMd,
    status: t.status,
    dueDate: t.dueDate,
    dueTime: t.dueTime,
    rrule: t.rrule,
    project: (t.projectId && projectPaths.get(t.projectId)) || null,
  }));
}

// ── Import ──────────────────────────────────────────────────────────────────

export type ImportPage = {
  /** Path in the selection, after any shared top folder is removed. */
  path: string;
  /** Project folder name when importing a Notey export; null means the chosen project. */
  project: string | null;
  /** Folder names inside the project. */
  folders: string[];
  title: string;
  type: PageType;
};

export type ImportPlan = {
  /** Set when the selection is a Notey export: its top-level folders become projects. */
  manifest: boolean;
  /** A name for a new project: the shared top folder or zip name, if any. */
  suggestedName: string | null;
  /** The shared top folder dropped from every path ('' or 'Folder/'). */
  root: string;
  pages: ImportPage[];
  /** Images and other files, uploaded only when a page links to them. */
  assets: Set<string>;
  tasksJson: string | null;
  skipped: { path: string; reason: string }[];
};

const TEXT_EXT = /\.(md|markdown|mdown|txt)$/i;
const ASSET_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|pdf|mp4|webm|mov|mp3|wav|m4a|ogg|zip|csv|xlsx?|docx?|pptx?)$/i;

function classify(name: string): { type: PageType; title: string } | null {
  const strip = (ext: RegExp) => name.replace(ext, '');
  if (/\.mindmap\.md$/i.test(name)) return { type: 'mindmap', title: strip(/\.mindmap\.md$/i) };
  if (/\.tasks\.md$/i.test(name)) return { type: 'tasklist', title: strip(/\.tasks\.md$/i) };
  if (/\.canvas\.json$/i.test(name)) return { type: 'canvas', title: strip(/\.canvas\.json$/i) };
  if (/\.excalidraw$/i.test(name)) return { type: 'canvas', title: strip(/\.excalidraw$/i) };
  if (TEXT_EXT.test(name)) return { type: 'doc', title: strip(TEXT_EXT) };
  return null;
}

/** Works out what an import creates from the selected file paths (and sizes). */
export function planImport(files: { path: string; size: number }[], containerName?: string): ImportPlan {
  const skipped: ImportPlan['skipped'] = [];
  let entries = files
    .map((f) => ({ ...f, path: normalizePath(f.path) ?? '' }))
    .filter((f) => {
      const segs = segments(f.path);
      // Hidden files, macOS metadata and anything that tried to climb out.
      if (!segs.length || segs.some((s) => s.startsWith('.') || s === '__MACOSX')) return false;
      return true;
    });

  // A folder or zip with everything in one top folder: drop that folder, keep its name.
  let suggestedName = containerName ? containerName.replace(/\.zip$/i, '') : null;
  let root = '';
  const tops = new Set(entries.map((f) => segments(f.path)[0]));
  if (tops.size === 1 && entries.every((f) => segments(f.path).length > 1)) {
    suggestedName = [...tops][0]!;
    root = `${suggestedName}/`;
    entries = entries.map((f) => ({ ...f, path: segments(f.path).slice(1).join('/') }));
  }

  const manifest = entries.some((f) => f.path === MANIFEST);
  const tasksJson = manifest && entries.some((f) => f.path === 'tasks.json') ? 'tasks.json' : null;
  const pages: ImportPage[] = [];
  const assets = new Set<string>();
  for (const f of entries) {
    const segs = segments(f.path);
    const name = segs.at(-1)!;
    if (manifest && segs.length === 1 && [MANIFEST, 'tasks.json', 'Tasks.md'].includes(name)) continue;
    const kind = classify(name);
    if (!kind) {
      if (ASSET_EXT.test(name)) assets.add(f.path);
      else skipped.push({ path: f.path, reason: 'Not a Markdown, canvas or media file' });
      continue;
    }
    if (f.size > IMPORT_MAX_TEXT_BYTES) {
      skipped.push({ path: f.path, reason: 'Larger than 1 MB' });
      continue;
    }
    if (pages.length >= IMPORT_MAX_PAGES) {
      skipped.push({ path: f.path, reason: `More than ${IMPORT_MAX_PAGES} pages in one import` });
      continue;
    }
    // In a Notey export, pages sit inside a project folder; loose root pages go to the chosen project.
    const inProject = manifest && segs.length > 1;
    pages.push({
      path: f.path,
      project: inProject ? segs[0]! : null,
      folders: segs.slice(inProject ? 1 : 0, -1),
      title: kind.title.trim().slice(0, 200),
      type: kind.type,
    });
  }
  pages.sort((a, b) => a.path.localeCompare(b.path));
  return { manifest, suggestedName, root, pages, assets, tasksJson, skipped };
}

/** Import: resolves a link in an imported file to another file of the same import. */
export function resolveImportLink(fromPath: string, dest: string): string | null {
  if (/^[a-z][a-z\d+.-]*:/i.test(dest) || dest.startsWith('/') || dest.startsWith('#')) return null;
  let decoded = dest.split('#')[0]!.split('?')[0]!;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    /* keep it as written */
  }
  if (!decoded) return null;
  return normalizePath([...dirOf(fromPath), decoded].join('/'));
}

/** Import: the files of this import that a page links to (so only those get uploaded). */
export function importLinkTargets(md: string, fromPath: string): string[] {
  const out = new Set<string>();
  rewriteLinks(md, (dest) => {
    const path = resolveImportLink(fromPath, dest);
    if (path) out.add(path);
    return undefined;
  });
  return [...out];
}

/** Import: links to imported pages become page links, links to files become uploads. */
export function importMarkdown(md: string, fromPath: string, target: (path: string) => string | undefined): string {
  return rewriteLinks(md, (dest) => {
    const path = resolveImportLink(fromPath, dest);
    return path === null ? undefined : target(path);
  });
}
