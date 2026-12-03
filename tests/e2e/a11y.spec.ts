import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth';

/*
 * Automated WCAG 2.2 AA checks (DESIGN.md § Accessibility) on the main
 * screens, in light and dark, at desktop and phone sizes. Canvas and mindmap
 * pages are left out: their drawing surfaces are third-party widgets.
 */

async function seed(page: Page, ws: string) {
  const api = (path: string) => `/api/workspaces/${ws}${path}`;
  const tree = await (await page.request.get(api('/tree'))).json();
  const projectId =
    (tree.projects[0]?.id as string | undefined) ?? ((await (await page.request.post(api('/projects'), { data: { name: 'Website' } })).json()).project.id as string);
  const doc = (await (await page.request.post(api('/pages'), { data: { projectId, title: 'Accessibility check' } })).json()).page;
  await page.request.put(api(`/pages/${doc.id}/content`), {
    data: {
      rev: doc.rev,
      content: [
        { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: 'Launch checklist', styles: {} }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Review the pricing copy with Mei before Friday.', styles: { bold: false } }] },
        { type: 'checkListItem', props: { checked: false }, content: [{ type: 'text', text: 'Send the brief to Tomás', styles: {} }] },
      ],
    },
  });
  const task = (await (await page.request.post(api('/tasks'), { data: { title: 'Call Rafi about the launch', dueDate: new Date().toISOString().slice(0, 10) } })).json()).task;
  await page.request.post(api('/pins'), { data: { itemType: 'page', itemId: doc.id } });
  await page.request.post(api('/pins'), { data: { itemType: 'task', itemId: task.id } });
  return doc.id as string;
}

for (const scheme of ['light', 'dark'] as const) {
  test(`no serious accessibility issues (${scheme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme });
    const ws = await signIn(page);
    const doc = await seed(page, ws);
    const screens: [string, string, () => Promise<void>][] = [
      ['Home', `/w/${ws}`, () => expect(page.getByRole('heading', { level: 1 })).toBeVisible()],
      ['Important', `/w/${ws}/important`, () => expect(page.getByRole('heading', { name: 'Important' })).toBeVisible()],
      ['Tasks', `/w/${ws}/tasks?view=today&layout=list`, () => expect(page.getByText('Call Rafi about the launch').first()).toBeVisible()],
      ['Tasks board', `/w/${ws}/tasks?view=today&layout=board`, () => expect(page.getByText('Call Rafi about the launch').first()).toBeVisible()],
      ['Doc', `/w/${ws}/p/${doc}`, () => expect(page.locator('.bn-editor')).toContainText('Launch checklist')],
      ['Trash', `/w/${ws}/trash`, () => expect(page.getByRole('heading', { name: 'Trash' })).toBeVisible()],
      ['Settings: workspaces', '/settings/workspaces', () => expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible()],
      ['Settings: AI', '/settings/ai', () => expect(page.getByRole('heading', { name: 'AI', level: 1 })).toBeVisible()],
      ['Settings: AI access', '/settings/ai-access', () => expect(page.getByRole('heading', { name: 'AI access', level: 1 })).toBeVisible()],
      ['Settings: import & export', '/settings/data', () => expect(page.getByRole('heading', { name: 'Import & export', level: 1 })).toBeVisible()],
    ];
    const problems: string[] = [];
    for (const [name, url, ready] of screens) {
      await page.goto(url);
      await ready();
      await page.waitForTimeout(400); // let entrance transitions settle
      // BlockNote draws its checklist boxes without a name, and ProseMirror re-renders
      // any attribute added to them (DESIGN.md § Known gaps), so they're left out.
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .exclude("[data-content-type='checkListItem'] input[type='checkbox']")
        .analyze();
      for (const v of violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')) {
        problems.push(`${name}: ${v.id} (${v.impact}) ${v.help}\n    ${v.nodes.slice(0, 4).map((n) => `${n.target.join(' ')} ${n.failureSummary?.split('\n')[1]?.trim() ?? ''}`).join('\n    ')}`);
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });
}
