import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  archivedTasks,
  exportFileName,
  exportMarkdown,
  exportPaths,
  fileIdsIn,
  importLinkTargets,
  importMarkdown,
  MANIFEST,
  normalizePath,
  planImport,
  safeName,
  tasksMarkdown,
  type ArchivedTask,
  type ImportPlan,
  type Manifest,
} from '@shared/archive';
import type { CanvasContent, CanvasElement } from '@shared/canvas';
import type { FolderNode, PageDetail, PageType, ProjectNode, Task, Tree } from '@shared/schemas';
import { markdownToBlocks } from '../../server/md/md-to-blocks';
import { outlineToMindmap } from '../../server/md/outline';
import { api, ApiError } from './api';
import { base } from './content';

/*
 * Export and import run in the browser (PRD §6.12): the server hands out pages
 * in batches and takes ordinary page saves, so no host builds or unpacks a
 * zip. This module (and fflate) loads only on Settings › Import & export.
 */

export type Progress = { done: number; total: number; label: string };
type OnProgress = (p: Progress) => void;

const textLevel = { level: 6 } as const;
const storeLevel = { level: 0 } as const;

function fileNameFrom(res: Response, fallback: string) {
  const cd = res.headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star);
    } catch {
      /* fall through */
    }
  }
  return /filename="?([^";]+)"?/i.exec(cd)?.[1] ?? fallback;
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(new Blob([bytes as BlobPart], { type: mime }));
  });
}

/** Builds `<workspace> <date>.zip` and hands it to the browser as a download. */
export async function exportWorkspace(ws: string, workspaceName: string, onProgress: OnProgress) {
  onProgress({ done: 0, total: 1, label: 'Reading pages' });
  const tree = await api<Tree>(`${base(ws)}/tree`);
  const bodies = new Map<string, { md: string; canvas: CanvasContent | null }>();
  let after: string | null = null;
  do {
    const batch: { pages: { id: string; md: string; canvas: CanvasContent | null }[]; next: string | null } = await api(
      `${base(ws)}/export/pages${after ? `?after=${encodeURIComponent(after)}` : ''}`,
    );
    for (const p of batch.pages) bodies.set(p.id, p);
    after = batch.next;
    onProgress({ done: bodies.size, total: Math.max(bodies.size, tree.pages.length), label: 'Reading pages' });
  } while (after);
  const { tasks } = await api<{ tasks: Task[] }>(`${base(ws)}/export/tasks`);

  const paths = exportPaths(tree);
  const exported = tree.pages.filter((p) => paths.pages.has(p.id) && bodies.has(p.id));

  // Uploaded files the pages use, fetched once each.
  const fileIds = new Set<string>();
  for (const p of exported) {
    const body = bodies.get(p.id)!;
    for (const id of fileIdsIn(body.md, ws)) fileIds.add(id);
    for (const f of Object.values(body.canvas?.files ?? {})) for (const id of fileIdsIn(f.url, ws)) fileIds.add(id);
  }
  const files: Zippable = {};
  const filePaths = new Map<string, string>();
  const fileBytes = new Map<string, { bytes: Uint8Array; mime: string }>();
  let fetched = 0;
  for (const id of fileIds) {
    onProgress({ done: fetched++, total: fileIds.size, label: 'Collecting files' });
    try {
      const res = await fetch(`${base(ws)}/files/${id}`, { credentials: 'same-origin' });
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      const path = exportFileName(id, fileNameFrom(res, 'file'));
      files[path] = [bytes, storeLevel];
      filePaths.set(id, path);
      fileBytes.set(id, { bytes, mime: res.headers.get('content-type') ?? 'application/octet-stream' });
    } catch {
      /* a missing file leaves its link as it was */
    }
  }

  const zip: Zippable = { ...files };
  const manifest: Manifest = { notey: 1, workspace: workspaceName, exportedAt: new Date().toISOString() };
  zip[MANIFEST] = [strToU8(JSON.stringify(manifest, null, 2)), textLevel];
  const projectNames = new Map(tree.projects.map((p) => [p.id, p.name]));
  zip['Tasks.md'] = [strToU8(tasksMarkdown(tasks, projectNames)), textLevel];
  zip['tasks.json'] = [strToU8(JSON.stringify(archivedTasks(tasks, paths.projects), null, 2)), textLevel];
  // Empty projects and folders still show up as folders.
  for (const dir of [...paths.projects.values(), ...paths.folders.values()]) zip[`${dir}/`] = [new Uint8Array(0), storeLevel];

  let n = 0;
  for (const p of exported) {
    onProgress({ done: n++, total: exported.length, label: 'Writing pages' });
    const path = paths.pages.get(p.id)!;
    const body = bodies.get(p.id)!;
    if (p.type === 'canvas') {
      zip[path] = [strToU8(JSON.stringify(await excalidrawFile(ws, body.canvas, fileBytes), null, 2)), textLevel];
    } else {
      zip[path] = [strToU8(exportMarkdown(body.md, path, ws, paths.pages, filePaths)), textLevel];
    }
  }

  onProgress({ done: 1, total: 1, label: 'Compressing' });
  const bytes = zipSync(zip);
  const date = new Date().toISOString().slice(0, 10);
  download(new Blob([bytes as BlobPart], { type: 'application/zip' }), `${safeName(workspaceName, 'Notey')} ${date}.zip`);
  return { pages: exported.length, files: filePaths.size, tasks: tasks.length };
}

/** A canvas as an Excalidraw file, images inlined, so it also opens in excalidraw.com. */
async function excalidrawFile(ws: string, canvas: CanvasContent | null, fileBytes: Map<string, { bytes: Uint8Array; mime: string }>) {
  const files: Record<string, { id: string; mimeType: string; dataURL: string; created: number }> = {};
  for (const [key, f] of Object.entries(canvas?.files ?? {})) {
    const id = fileIdsIn(f.url, ws)[0];
    const got = id && fileBytes.get(id);
    if (got) files[key] = { id: key, mimeType: f.mimeType || got.mime, dataURL: await bytesToDataUrl(got.bytes, f.mimeType || got.mime), created: Date.now() };
  }
  return {
    type: 'excalidraw',
    version: 2,
    source: 'notey',
    elements: (canvas?.elements ?? []).filter((e) => !e.isDeleted),
    appState: {},
    files,
  };
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ── Import ──────────────────────────────────────────────────────────────────

export type Picked = { path: string; file: Blob };

/** Files from an <input type=file> (with folder paths when a folder was picked), zips unpacked. */
export async function readSelection(list: FileList | File[]): Promise<{ files: Picked[]; containerName?: string }> {
  const all = [...list];
  if (all.length === 1 && /\.zip$/i.test(all[0]!.name)) {
    const entries = unzipSync(new Uint8Array(await all[0]!.arrayBuffer()));
    return {
      containerName: all[0]!.name,
      files: Object.entries(entries)
        .filter(([path]) => !path.endsWith('/'))
        .map(([path, bytes]) => ({ path, file: new Blob([bytes as BlobPart]) })),
    };
  }
  return { files: all.map((f) => ({ path: f.webkitRelativePath || f.name, file: f })) };
}

export function plan(picked: { files: Picked[]; containerName?: string }): ImportPlan {
  return planImport(
    picked.files.map((f) => ({ path: f.path, size: f.file.size })),
    picked.containerName,
  );
}

export type ImportResult = { pages: number; tasks: number; failed: { path: string; message: string }[]; projectId: string | null };

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
};

async function readText(blob: Blob) {
  const text = strFromU8(new Uint8Array(await blob.arrayBuffer()));
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // drop a byte-order mark
}

/**
 * Creates what the plan describes: projects (a Notey export's top folders, or
 * one new project), folders, pages, linked files and tasks. Every page is an
 * ordinary create + save, so Markdown, search and history work as usual.
 */
export async function runImport(
  ws: string,
  picked: { files: Picked[] },
  p: ImportPlan,
  target: { projectId: string } | { newProject: string },
  onProgress: OnProgress,
): Promise<ImportResult> {
  const byPath = new Map(picked.files.map((f) => [normalizePath(f.path) ?? '', f.file]));
  const blob = (path: string) => byPath.get(p.root + path);
  const failed: ImportResult['failed'] = [];
  const total = p.pages.length * 2 + 1;
  let done = 0;
  const step = (label: string) => onProgress({ done: ++done, total, label });

  // Projects
  const create = <T>(path: string, body: unknown) => api<T>(`${base(ws)}${path}`, { body });
  const name60 = (s: string) => Array.from(s).slice(0, 60).join('').trim() || 'Untitled';
  const mainProject =
    'projectId' in target ? target.projectId : (await create<{ project: ProjectNode }>('/projects', { name: name60(target.newProject) })).project.id;
  const projects = new Map<string | null, string>([[null, mainProject]]);
  const projectFor = async (name: string | null) => {
    if (!projects.has(name)) projects.set(name, (await create<{ project: ProjectNode }>('/projects', { name: name60(name ?? '') })).project.id);
    return projects.get(name)!;
  };

  // Folders, made once per path
  const folders = new Map<string, string>();
  async function folderFor(projectId: string, names: string[]): Promise<string | null> {
    let parent: string | null = null;
    for (let i = 0; i < names.length; i++) {
      const key = `${projectId}/${names.slice(0, i + 1).join('/')}`;
      if (!folders.has(key)) {
        const { folder }: { folder: FolderNode } = await create('/folders', { projectId, parentId: parent, name: name60(names[i]!) });
        folders.set(key, folder.id);
      }
      parent = folders.get(key)!;
    }
    return parent;
  }

  // Pass 1: create every page, so links between them can point at real ids.
  const created = new Map<string, PageDetail>();
  for (const pg of p.pages) {
    step(`Creating ${pg.title || 'pages'}`);
    try {
      const projectId = await projectFor(pg.project);
      const folderId = await folderFor(projectId, pg.folders);
      const { page } = await create<{ page: PageDetail }>('/pages', { projectId, folderId, type: pg.type, title: pg.title });
      created.set(pg.path, page);
    } catch (e) {
      failed.push({ path: pg.path, message: e instanceof ApiError ? e.message : 'Couldn’t create the page' });
    }
  }

  // Files are uploaded the first time a page links to them.
  const uploads = new Map<string, Promise<string | undefined>>();
  const uploadPath = (path: string) => {
    if (!uploads.has(path)) {
      uploads.set(
        path,
        (async () => {
          const b = blob(path);
          if (!b) return undefined;
          const name = path.split('/').at(-1)!;
          const ext = name.split('.').at(-1)!.toLowerCase();
          const form = new FormData();
          form.append('file', new File([b], name, { type: b.type || MIME[ext] || 'application/octet-stream' }));
          const res = await fetch(`${base(ws)}/files`, { method: 'POST', body: form, credentials: 'same-origin' });
          const json = (await res.json().catch(() => null)) as { file?: { url: string } } | null;
          return res.ok ? json?.file?.url : undefined;
        })().catch(() => undefined),
      );
    }
    return uploads.get(path)!;
  };

  // Pass 2: content.
  let written = 0;
  for (const pg of p.pages) {
    step(`Writing ${pg.title || 'pages'}`);
    const page = created.get(pg.path);
    const b = blob(pg.path);
    if (!page) continue;
    if (!b || pg.type === 'tasklist') {
      written++;
      continue;
    }
    try {
      let content: unknown;
      if (pg.type === 'canvas') {
        content = await importCanvas(await readText(b), async (dataUrl, mime, id) => {
          const bytes = await (await fetch(dataUrl)).blob();
          const ext = Object.entries(MIME).find(([, m]) => m === mime)?.[0] ?? 'png';
          const form = new FormData();
          form.append('file', new File([bytes], `${id}.${ext}`, { type: mime }));
          const res = await fetch(`${base(ws)}/files`, { method: 'POST', body: form, credentials: 'same-origin' });
          const json = (await res.json().catch(() => null)) as { file?: { url: string } } | null;
          return res.ok ? json?.file?.url : undefined;
        });
      } else {
        const raw = await readText(b);
        const targets = new Map<string, string>();
        for (const path of importLinkTargets(raw, pg.path)) {
          const linked = created.get(path);
          if (linked) targets.set(path, `notey://page/${linked.id}`);
          else if (p.assets.has(path)) {
            const url = await uploadPath(path);
            if (url) targets.set(path, url);
          }
        }
        const md = importMarkdown(raw, pg.path, (path) => targets.get(path));
        content = pg.type === 'mindmap' ? outlineToMindmap(md, pg.title) : markdownToBlocks(md);
      }
      await api(`${base(ws)}/pages/${page.id}/content`, { method: 'PUT', body: { rev: page.rev, content } });
      written++;
    } catch (e) {
      failed.push({ path: pg.path, message: e instanceof ApiError ? e.message : 'Couldn’t read this file' });
    }
  }

  // Tasks from a Notey export.
  let tasks = 0;
  const tasksBlob = p.tasksJson ? blob(p.tasksJson) : undefined;
  if (tasksBlob) {
    try {
      const list = JSON.parse(await readText(tasksBlob)) as ArchivedTask[];
      for (const t of Array.isArray(list) ? list.slice(0, 5000) : []) {
        if (!t?.title?.trim()) continue;
        try {
          await create('/tasks', {
            title: String(t.title).slice(0, 300),
            notesMd: t.notesMd ?? '',
            status: t.status,
            dueDate: t.dueDate ?? null,
            dueTime: t.dueDate ? (t.dueTime ?? null) : null,
            rrule: t.dueDate ? (t.rrule ?? null) : null,
            projectId: t.project ? await projectFor(t.project) : null,
          });
          tasks++;
        } catch (e) {
          failed.push({ path: `tasks.json: ${t.title}`, message: e instanceof ApiError ? e.message : 'Couldn’t add the task' });
        }
      }
    } catch {
      failed.push({ path: 'tasks.json', message: 'Couldn’t read the tasks file' });
    }
  }
  step('Done');
  return { pages: written, tasks, failed, projectId: mainProject };
}

type ExcalidrawFile = { mimeType?: string; dataURL?: string };

/** An Excalidraw file (or a Notey canvas) as canvas content, images uploaded to this workspace. */
export async function importCanvas(
  text: string,
  uploadDataUrl: (dataUrl: string, mime: string, id: string) => Promise<string | undefined>,
): Promise<CanvasContent> {
  const parsed = JSON.parse(text) as { elements?: CanvasElement[]; files?: Record<string, ExcalidrawFile> };
  const elements = (Array.isArray(parsed.elements) ? parsed.elements : [])
    .filter((e) => e && typeof e.id === 'string' && typeof e.type === 'string' && !e.isDeleted)
    .slice(0, 20_000);
  const files: CanvasContent['files'] = {};
  for (const [id, f] of Object.entries(parsed.files ?? {})) {
    if (!f?.dataURL?.startsWith('data:') || !elements.some((e) => e.fileId === id)) continue;
    const mime = f.mimeType || /^data:([^;,]+)/.exec(f.dataURL)?.[1] || 'image/png';
    const url = await uploadDataUrl(f.dataURL, mime, id);
    if (url) files[id] = { mimeType: mime, url };
  }
  return { kind: 'canvas', elements, files };
}

export type { ImportPlan, PageType };
