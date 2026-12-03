import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from './ip';

const OWNER = { name: 'Nadia Rahman', email: 'nadia@example.com', password: 'correct horse battery' };
/** scripts/e2e-fake-llm.mjs, started by playwright.config.ts. */
const FAKE_LLM = 'http://127.0.0.1:4011/v1';

async function signIn(page: Page) {
  await ownAddress(page);
  await page.goto('/');
  await page.waitForURL(/\/(setup|login|w\/)/);
  if (page.url().includes('/setup')) {
    await page.getByLabel('Your name').fill(OWNER.name);
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else if (page.url().includes('/login')) {
    await page.getByLabel('Email').fill(OWNER.email);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page).toHaveURL(/\/w\//);
  await expect(page.getByRole('button', { name: /Search/ }).first()).toBeVisible();
}

async function command(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Search pages or type a command').fill(name.toLowerCase());
  await page.getByRole('option', { name }).click();
}

test('built-in AI: add a provider, rewrite a selection, undo-able, and chat about the page', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'Desktop flow');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page);
  const ws = page.url().match(/\/w\/([^/?]+)/)![1]!;

  // Settings › AI: an OpenAI-compatible provider pointing at the stand-in model.
  await page.goto('/settings/ai');
  await page.getByRole('button', { name: 'Add provider' }).click();
  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('openai-compatible');
  await page.getByLabel('Name', { exact: true }).fill('Local stub');
  await page.getByLabel('API key').fill('e2e-placeholder');
  await page.getByLabel('Base URL').fill(FAKE_LLM);
  await page.getByLabel('Model', { exact: true }).fill('stub-model');
  await page.getByRole('button', { name: 'Add provider' }).last().click();
  await expect(page.getByText('Local stub')).toBeVisible();
  await expect(page.getByText('e2e-placeholder')).toHaveCount(0);

  // A doc with one line, then Ask AI › Improve writing on it.
  if (!(await page.request.get(`/api/workspaces/${ws}/tree`).then((r) => r.json())).projects.length) {
    await page.request.post(`/api/workspaces/${ws}/projects`, { data: { name: 'Launch' } });
  }
  await page.goto(`/w/${ws}`);
  // Shortcuts work once the shell is up.
  await expect(page.getByRole('button', { name: /Search/ }).first()).toBeVisible();
  await command(page, 'New doc');
  await page.getByLabel('Page title').fill('Hero plan');
  await page.getByLabel('Page title').press('Enter');
  await expect(page.locator('.bn-editor')).toBeVisible();
  await page.keyboard.type('Hero copy is ready');
  await page.keyboard.press('Shift+Home');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await page.getByRole('menuitem', { name: 'Improve writing' }).click();
  const panel = page.getByRole('region', { name: 'Improve writing' });
  await panel.getByRole('button', { name: 'Replace selection' }).click();
  await expect(page.locator('.bn-editor')).toContainText('We ship the new hero in December.');
  await expect(page.getByText(/Edited with Local stub/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo AI edit' })).toBeVisible();

  // The chat (⌘J) answers about this page, and the page is listed as what it can read.
  await page.keyboard.press('ControlOrMeta+j');
  const chat = page.getByRole('complementary', { name: 'AI chat' });
  await expect(chat.getByLabel('Pages this chat can read')).toContainText('This page');
  await chat.getByLabel('Message').fill('Summarize this page');
  await chat.getByLabel('Message').press('Enter');
  await expect(chat).toContainText('The homepage launches in December');
  await expect(chat.getByLabel('Pages this chat can read')).toContainText('Hero plan');
  expect(errors).toEqual([]);
});
