import { expect, test, type Page } from '@playwright/test';

/**
 * README screenshots and the walkthrough video (run with SHOTS=1, see README).
 * Starts a demo sandbox exactly as a visitor would, waits for the background
 * forecast and anomaly scan, then captures the main pages.
 */
test.skip(!process.env.SHOTS, 'media only when SHOTS=1');
test.setTimeout(300_000);

const OUT = process.env.MEDIA_DIR ?? '../../docs/screenshots';

async function waitFor(page: Page, path: string, ready: RegExp) {
  for (let i = 0; i < 40; i++) {
    await page.goto(path);
    if (
      await page
        .getByText(ready)
        .first()
        .isVisible({ timeout: 5_000 })
        .catch(() => false)
    )
      return;
    await page.waitForTimeout(3_000);
  }
  throw new Error(`${path} never showed ${ready}`);
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(800); // let charts finish their layout
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

test.use({
  viewport: { width: 1440, height: 900 },
  video: process.env.VIDEO ? { mode: 'on', size: { width: 1280, height: 800 } } : 'off',
});

test('capture the product', async ({ page }) => {
  await page.goto('/');
  await shot(page, '00-landing');
  await page.getByRole('button', { name: 'Try the live demo' }).click();
  await expect(page).toHaveURL(/\/app\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const biz = page.url();
  await expect(page.getByRole('region', { name: 'This month' })).toContainText(/LKR/);
  await shot(page, '01-dashboard');

  await waitFor(page, `${biz}/forecast`, /How this forecast was made/);
  await shot(page, '02-forecast');

  await waitFor(page, `${biz}/alerts`, /Possible duplicate payment|Unusually large payment/);
  await shot(page, '03-alerts');

  await page.goto(`${biz}/scenarios`);
  await page.getByRole('button', { name: '+ New employee' }).click();
  await page.getByRole('button', { name: 'Run scenario' }).click();
  await expect(page.getByText('Where the difference comes from')).toBeVisible({ timeout: 60_000 });
  await page.getByText('Cash balance: baseline vs scenario').scrollIntoViewIfNeeded();
  await shot(page, '04-scenarios');

  await waitFor(page, `${biz}/health`, /What makes up the score/);
  await shot(page, '05-health');

  await page.goto(`${biz}/invoices`);
  await expect(page.getByRole('row', { name: /INV-0000\d\d/ }).first()).toBeVisible();
  await shot(page, '06-invoices');

  await page.goto(`${biz}/reports/receivables`);
  await expect(page.getByText('Lotus Hotels Group').first()).toBeVisible();
  await shot(page, '07-receivables');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(biz);
  await expect(page.getByRole('region', { name: 'This month' })).toContainText(/LKR/);
  await shot(page, '08-dashboard-dark');
});
