import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { signIn } from './auth';

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] });

test('compact: the tab bar gets you around and + captures a task', async ({ page }, info) => {
  test.skip(info.project.name !== 'mobile', 'Phone layout');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  const tabs = page.getByRole('navigation', { name: 'Tabs' });
  await expect(tabs).toBeVisible();

  await tabs.getByRole('link', { name: 'Important' }).click();
  await expect(page).toHaveURL(/\/important/);
  await tabs.getByRole('link', { name: 'Tasks' }).click();
  await expect(page).toHaveURL(/\/tasks/);
  await tabs.getByRole('link', { name: 'Home' }).click();
  await expect(page).toHaveURL(/\/w\/[^/]+$/);

  await tabs.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('dialog').getByRole('combobox')).toBeVisible();
  await page.keyboard.press('Escape');

  await tabs.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog', { name: 'New' }).getByRole('button', { name: /^Task/ }).click();
  const quick = page.getByRole('dialog', { name: 'New task' });
  await expect(quick).toBeVisible();
  await page.keyboard.type(`Call Rafi ${Date.now().toString(36)}`);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Task added')).toBeVisible();

  // A new doc from +: the tab bar steps aside while you type.
  await tabs.getByRole('button', { name: 'New' }).click();
  await page.getByRole('dialog', { name: 'New' }).getByRole('button', { name: /^Doc/ }).click();
  // On a fresh instance there's no project yet: the first page asks for one.
  const newProject = page.getByRole('dialog', { name: 'New project' });
  await expect(newProject.or(page.locator('.bn-editor'))).toBeVisible();
  if (await newProject.isVisible()) {
    await newProject.getByLabel('Name').fill('Website');
    await newProject.getByRole('button', { name: 'Create project' }).click();
  }
  await expect(page).toHaveURL(/\/p\//);
  await page.locator('.bn-editor').click();
  await expect(tabs).toBeHidden();
  expect(errors).toEqual([]);
});

test.describe('installable app', () => {
  test.use({ serviceWorkers: 'allow' });

  test('has a manifest and a service worker, and home-screen shortcuts work', async ({ page, request }, info) => {
    test.skip(info.project.name === 'mobile', 'Once is enough');
    const manifest = await (await request.get('/manifest.webmanifest')).json();
    expect(manifest).toMatchObject({ name: 'Notey', display: 'standalone', start_url: '/' });
    expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect((await request.get('/icons/icon-512.png')).headers()['content-type']).toContain('image/png');

    await signIn(page);
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    const active = await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active);
    expect(active).toBe(true);
    // The API is never served from the worker's cache.
    const health = await page.evaluate(async () => (await fetch('/api/health')).headers.get('content-type'));
    expect(health).toContain('application/json');

    await page.goto('/?launch=task');
    await expect(page.getByRole('dialog', { name: 'New task' })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('launch')).toBeNull();
  });
});

test('export a workspace, then import the zip back with links intact', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'Desktop flow');
  await signIn(page);
  const stamp = Date.now().toString(36);
  const api = (path: string) => `/api/workspaces${path}`;
  const ws = (await (await page.request.post(api(''), { data: { name: `Export ${stamp}` } })).json()).workspace.id as string;
  const projectId = (await (await page.request.post(api(`/${ws}/projects`), { data: { name: 'Website' } })).json()).project.id as string;
  const folderId = (await (await page.request.post(api(`/${ws}/folders`), { data: { projectId, name: 'Specs' } })).json()).folder.id as string;
  const pricing = (await (await page.request.post(api(`/${ws}/pages`), { data: { projectId, folderId, title: 'Pricing' } })).json()).page;
  await page.request.put(api(`/${ws}/pages/${pricing.id}/content`), { data: { rev: pricing.rev, content: [para('Three plans, billed monthly.')] } });
  const plan = (await (await page.request.post(api(`/${ws}/pages`), { data: { projectId, title: 'Launch plan' } })).json()).page;
  await page.request.put(api(`/${ws}/pages/${plan.id}/content`), {
    data: {
      rev: plan.rev,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See ', styles: {} }, { type: 'link', href: `notey://page/${pricing.id}`, content: [{ type: 'text', text: 'pricing', styles: {} }] }] }],
    },
  });
  await page.request.post(api(`/${ws}/tasks`), { data: { title: 'Ship the pricing page', projectId, dueDate: '2026-12-10' } });

  await page.goto('/settings/data');
  await page.getByRole('combobox', { name: 'Workspace' }).selectOption(ws);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export workspace' }).click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^Export ${stamp} \\d{4}-\\d{2}-\\d{2}\\.zip$`));
  const zipPath = info.outputPath('export.zip');
  await download.saveAs(zipPath);
  const entries = unzipSync(new Uint8Array(readFileSync(zipPath)));
  expect(JSON.parse(strFromU8(entries['notey.json']!))).toMatchObject({ notey: 1, workspace: `Export ${stamp}` });
  expect(strFromU8(entries['Website/Launch plan.md']!)).toContain('[pricing](Specs/Pricing.md)');
  expect(strFromU8(entries['Website/Specs/Pricing.md']!)).toContain('Three plans');
  expect(strFromU8(entries['Tasks.md']!)).toContain('- [ ] Ship the pricing page (due 2026-12-10)');

  // Import it back: the export's project comes back as a new one, with its folder, link and task.
  await page.locator('input[type=file][accept]').setInputFiles(zipPath);
  await expect(page.getByText('This is a Notey export')).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 pages' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Imported 2 pages and 1 task.' })).toBeVisible();

  const tree = await (await page.request.get(api(`/${ws}/tree`))).json();
  const copies = tree.projects.filter((p: { name: string }) => p.name === 'Website');
  expect(copies).toHaveLength(2);
  const newProject = copies.find((p: { id: string }) => p.id !== projectId);
  const newPages = tree.pages.filter((p: { projectId: string }) => p.projectId === newProject.id);
  const newPricing = newPages.find((p: { title: string }) => p.title === 'Pricing');
  const newPlan = newPages.find((p: { title: string }) => p.title === 'Launch plan');
  expect(tree.folders.some((f: { projectId: string; name: string; id: string }) => f.projectId === newProject.id && f.name === 'Specs' && f.id === newPricing.folderId)).toBe(true);
  const md = await (await page.request.get(api(`/${ws}/pages/${newPlan.id}/markdown`))).text();
  expect(md).toContain(`[pricing](notey://page/${newPricing.id})`);
});
