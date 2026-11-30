import { expect, test } from '@playwright/test';

/**
 * Visual QA / README screenshots (run with SHOTS=1). Skipped in normal runs.
 * Builds a small business through the UI, then captures the invoice pages and
 * settings in light and dark mode and at phone width.
 */
test.skip(!process.env.SHOTS, 'screenshots only when SHOTS=1');

test('capture invoice and settings pages', async ({ page }) => {
  const out = process.env.SHOTS_DIR ?? 'test-results/shots';
  await page.goto('/login?mode=register');
  await page.getByLabel('Full name').fill('Shot Taker');
  await page.getByLabel('Email').fill(`shots-${Date.now()}@example.lk`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Business name').fill('Kandy Catering Co');
  await page.getByRole('button', { name: 'Create business' }).click();
  await expect(page).toHaveURL(/\/app\/[0-9a-f-]{36}$/);
  const biz = page.url();

  for (const [customer, price, pay] of [
    ['Hill Country Hotel', '45000', true],
    ['Lotus Events', '82000', false],
    ['Ceylon Tech Park', '120000', false],
  ] as const) {
    await page.goto(`${biz}/invoices/new`);
    await page.getByPlaceholder('Customer name').fill(customer);
    await page.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByRole('combobox', { name: 'Customer', exact: true })).toHaveValue(
      /[0-9a-f-]{36}/,
    );
    await page.getByLabel('Line 1 description').fill('Event catering');
    await page.getByLabel('Line 1 unit price').fill(price);
    await page.getByLabel('Line 1 tax').selectOption({ label: 'VAT 18%' });
    await page.getByRole('button', { name: '+ Add item' }).click();
    await page.getByLabel('Line 2 description').fill('Delivery');
    await page.getByLabel('Line 2 unit price').fill('3500');
    if (customer === 'Ceylon Tech Park') {
      await page.getByRole('button', { name: 'Save draft' }).click();
    } else {
      await page.getByRole('button', { name: 'Issue invoice' }).click();
    }
    await expect(page.getByTestId('balance-due')).toBeVisible();
    if (pay) {
      await page.getByRole('button', { name: 'Record payment' }).click();
      await expect(page.getByRole('status')).toBeVisible();
    }
  }

  const shoot = async (name: string, width = 1366) => {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow, `${name} overflows horizontally`).toBe(false);
  };

  await page.goto(`${biz}/invoices`);
  await expect(page.getByRole('row', { name: /INV-000002/ })).toBeVisible();
  await shoot('40-invoices');
  await page.getByRole('link', { name: 'INV-000002' }).click();
  await expect(page.getByTestId('balance-due')).toBeVisible();
  await shoot('41-invoice-detail');
  await page.goto(`${biz}/invoices/new`);
  await page.getByLabel('Line 1 description').fill('Wedding buffet, 120 guests');
  await page.getByLabel('Line 1 quantity').fill('120');
  await page.getByLabel('Line 1 unit price').fill('2450');
  await page.getByLabel('Line 1 tax').selectOption({ label: 'VAT 18%' });
  await shoot('42-invoice-new');
  await page.goto(`${biz}/settings`);
  await expect(page.getByText('Email me the monthly report')).toBeVisible();
  await shoot('43-settings');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(`${biz}/invoices`);
  await expect(page.getByRole('row', { name: /INV-000002/ })).toBeVisible();
  await shoot('44-invoices-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${biz}/invoices/new`);
  await shoot('45-invoice-new-phone', 390);
});
