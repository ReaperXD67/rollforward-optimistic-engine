import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** Lets the server handle the next matching request, but keeps its answer from the page until `release` is called. */
async function holdAnswer(page: Page, url: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let markHeld = () => {};
  const held = new Promise<void>((resolve) => (markHeld = resolve));

  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      markHeld();
      await released;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  return { held, release };
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Three services in motion' })).toBeVisible();
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByText('Scenario reset')).toBeVisible();
});

test('projects immediately, contains a transient failure, and converges', async ({ page }) => {
  await page.getByRole('button', { name: 'Long tail' }).click();
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });

  await page.getByRole('button', { name: 'Advance to deploying' }).click();

  await expect(atlas.getByText('projected', { exact: true })).toBeVisible();
  await expect(atlas.getByText('deploying', { exact: true })).toBeVisible();
  await expect(page.getByText('Transient failure contained')).toBeVisible({ timeout: 6_000 });
  await expect(page.getByText('Retry released')).toBeVisible({ timeout: 8_000 });
  await expect(atlas.getByText('server v5', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('Server truth advanced')).toBeVisible();
});

test('turns the hero promise into a one-click deterministic failure transcript', async ({ page }) => {
  await page.getByRole('button', { name: 'Run the failure path' }).click();

  await expect(page.getByText('Transient failure contained')).toBeVisible({ timeout: 6_000 });
  await expect(page.getByText('Retry released')).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText('Server truth advanced')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Run the failure path' })).toBeEnabled();
});

test('restores offline intent from IndexedDB after a reload', async ({ page }) => {
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  await page.getByRole('button', { name: 'Offline', exact: true }).click();
  await page.getByRole('button', { name: /Increase Atlas search relevance/ }).click();

  await expect(atlas.getByText('projected', { exact: true })).toBeVisible();
  await expect(atlas.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '68');
  await page.reload();

  await expect(page.getByText('Durable outbox restored')).toBeVisible();
  await expect(page.getByText('Server truth advanced')).toBeVisible({ timeout: 5_000 });
});

test('makes concurrent optimistic writes converge through explicit conflicts', async ({ page }) => {
  await page.getByRole('button', { name: 'Contention' }).click();
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  const ledger = page.locator('.release-card').filter({ hasText: 'Ledger idempotency keys' });
  const prism = page.locator('.release-card').filter({ hasText: 'Prism telemetry envelope' });
  await atlas.getByRole('button', { name: 'Advance to deploying' }).click();
  await ledger.getByRole('button', { name: 'Advance to monitoring' }).click();
  await prism.getByRole('button', { name: 'Advance to verifying' }).click();

  await expect(page.getByText('Stale intent rolled back')).toHaveCount(2, { timeout: 6_000 });
  await expect(page.getByLabel('0 active mutations')).toBeVisible();
  await expect(
    atlas.getByText('server v5'),
  ).toBeVisible();
  await expect(
    ledger.getByText('server v8'),
  ).toBeVisible();
  await expect(
    prism.getByText('server v3'),
  ).toBeVisible();
});

test('numbers quick commands from the profile pick, not from the server answer', async ({ page }) => {
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  const ledger = page.locator('.release-card').filter({ hasText: 'Ledger idempotency keys' });
  const prism = page.locator('.release-card').filter({ hasText: 'Prism telemetry envelope' });
  const contention = page.getByRole('button', { name: 'Contention' });
  const profileChange = await holdAnswer(page, '**/api/chaos');

  await contention.click();
  await atlas.getByRole('button', { name: 'Advance to deploying' }).click();
  await ledger.getByRole('button', { name: 'Advance to monitoring' }).click();
  await expect(page.getByLabel('2 active mutations')).toBeVisible();
  await expect(page.getByText('Mutation dispatched')).toHaveCount(0);

  profileChange.release();
  await expect(contention).toHaveAttribute('aria-pressed', 'true');
  await prism.getByRole('button', { name: 'Advance to verifying' }).click();

  await expect(page.getByText('Stale intent rolled back')).toHaveCount(2, { timeout: 6_000 });
  await expect(page.getByLabel('0 active mutations')).toBeVisible();
});

test('gives new commands their own identity after a refresh or a return to a profile', async ({ page }) => {
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  await atlas.getByRole('button', { name: 'Advance to deploying' }).click();
  await expect(atlas.getByText('server v5', { exact: true })).toBeVisible();

  await page.reload();
  await atlas.getByRole('button', { name: 'Advance to monitoring' }).click();
  await expect(atlas.getByText('server v6', { exact: true })).toBeVisible();

  for (const name of ['Long tail', 'Calm edge']) {
    await page.getByRole('button', { name }).click();
    await expect(page.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
  }
  await atlas.getByRole('button', { name: 'Advance to complete' }).click();
  await expect(atlas.getByText('server v7', { exact: true })).toBeVisible();
});

test('keeps a reset that overtakes a slow first load and a slow profile change', async ({ page }) => {
  const atlas = page.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  const ledger = page.locator('.release-card').filter({ hasText: 'Ledger idempotency keys' });
  const prism = page.locator('.release-card').filter({ hasText: 'Prism telemetry envelope' });
  await atlas.getByRole('button', { name: 'Advance to deploying' }).click();
  await expect(atlas.getByText('server v5', { exact: true })).toBeVisible();

  const firstLoad = await holdAnswer(page, '**/api/snapshot');
  const profileChange = await holdAnswer(page, '**/api/chaos');
  await page.reload();
  await page.getByRole('button', { name: 'Contention' }).click();
  await Promise.all([firstLoad.held, profileChange.held]);
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(atlas.getByText('server v4', { exact: true })).toBeVisible();

  // Commands work again although both older answers are still missing.
  await ledger.getByRole('button', { name: 'Advance to monitoring' }).click();
  await expect(ledger.getByText('server v8', { exact: true })).toBeVisible();

  // Once they arrive, neither may bring the old scenario back.
  firstLoad.release();
  profileChange.release();
  await prism.getByRole('button', { name: 'Advance to verifying' }).click();
  await expect(prism.getByText('server v3', { exact: true })).toBeVisible();
  await expect(atlas.getByText('server v4', { exact: true })).toBeVisible();
  await expect(page.getByText('Scenario reset')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Calm edge' })).toHaveAttribute('aria-pressed', 'true');
});

test('propagates newer canonical truth to another tab', async ({ page, context }) => {
  const peer = await context.newPage();
  await peer.goto('/');
  await expect(peer.getByRole('heading', { name: 'Three services in motion' })).toBeVisible();

  await page.getByRole('button', { name: 'Advance to deploying' }).click();

  const peerAtlas = peer.locator('.release-card').filter({ hasText: 'Atlas search relevance' });
  await expect(peerAtlas.getByText('server v5')).toBeVisible({ timeout: 3_000 });
  await expect(peer.getByText('Cross-tab truth merged')).toBeVisible();
});

test('has no automatically detectable accessibility violations', async ({ page }) => {
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('stays usable and overflow-free at a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();

  await expect(page.getByRole('heading', { name: 'Act now. Reconcile truth later.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Enter command deck' })).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  await page.getByRole('link', { name: 'Enter command deck' }).click();
  await expect(page.getByRole('heading', { name: 'Break the network. Keep the intent.' })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
