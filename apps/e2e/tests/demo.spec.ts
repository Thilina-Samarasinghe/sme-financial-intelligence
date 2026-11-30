import { expect, test } from '@playwright/test';

/**
 * Phase 8 done criterion: "a stranger can try it in 30 seconds".
 * From the landing page, one click, no sign-up, to a dashboard full of real numbers.
 */
test('a stranger can try the product in 30 seconds', async ({ page }) => {
  await page.goto('/');
  const started = Date.now();
  await page.getByRole('button', { name: 'Try the live demo' }).click();
  await expect(page).toHaveURL(/\/app\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  const month = page.getByRole('region', { name: 'This month' });
  await expect(month).toContainText(/LKR [\d.]+[KM]/, { timeout: 30_000 });
  const seconds = (Date.now() - started) / 1000;
  test
    .info()
    .annotations.push({ type: 'time to dashboard', description: `${seconds.toFixed(1)} s` });
  expect(seconds).toBeLessThan(30);

  await expect(page.getByText('Demo sandbox.')).toBeVisible();
  await expect(page.getByText('Lanka Brew Cafe (your demo)').first()).toBeVisible();

  // There is something to explore on the other pages too.
  await page.getByRole('link', { name: 'Invoices' }).click();
  await expect(page.getByRole('row', { name: /INV-0000\d\d/ }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Receivables' }).click();
  await expect(page.getByText('Lotus Hotels Group').first()).toBeVisible();
});
