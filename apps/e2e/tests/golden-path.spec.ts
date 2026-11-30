import { expect, test } from '@playwright/test';

/**
 * The golden path, as a new owner would do it:
 * sign up -> create a business -> add a customer and issue a VAT invoice ->
 * record the payment -> see it on the dashboard and in the cash forecast inputs.
 * Then: the session survives a reload, and signing out locks the business pages.
 */
test('sign up, invoice, get paid, see it on the dashboard', async ({ page }) => {
  const email = `owner-${Date.now()}@example.lk`;

  await test.step('create an account', async () => {
    await page.goto('/login?mode=register');
    await page.getByLabel('Full name').fill('Nimal Perera');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('correct-horse-battery');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app$/);
  });

  await test.step('create a business', async () => {
    await page.getByLabel('Business name').fill('Golden Path Traders');
    await page.getByRole('button', { name: 'Create business' }).click();
    await expect(page).toHaveURL(/\/app\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Golden Path Traders').first()).toBeVisible();
  });

  await test.step('issue a VAT invoice to a new customer', async () => {
    await page.getByRole('link', { name: 'Invoices' }).click();
    await page.getByRole('link', { name: 'New invoice' }).click();
    await page.getByPlaceholder('Customer name').fill('Hill Country Hotel');
    await page.getByRole('button', { name: 'Add customer' }).click();
    await expect(page.getByRole('combobox', { name: 'Customer', exact: true })).toHaveValue(
      /[0-9a-f-]{36}/,
    );

    await page.getByLabel('Line 1 description').fill('Catering, 50 guests');
    await page.getByLabel('Line 1 quantity').fill('2');
    await page.getByLabel('Line 1 unit price').fill('50000');
    await page.getByLabel('Line 1 tax').selectOption({ label: 'VAT 18%' });
    // Preview uses the same shared maths as the API: 2 x 50,000 + 18% VAT.
    await expect(page.getByTestId('invoice-total')).toContainText('118,000.00');

    await page.getByRole('button', { name: 'Issue invoice' }).click();
    await expect(page.getByRole('heading', { name: /INV-000001/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Issued/ })).toBeVisible();
    await expect(page.getByTestId('balance-due')).toContainText('118,000.00');
  });

  await test.step('record the payment in full', async () => {
    await expect(page.getByLabel('Amount')).toHaveValue('118000.00');
    await page.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByRole('status')).toContainText('Payment of');
    await expect(page.getByRole('heading', { name: /Paid/ })).toBeVisible();
    await expect(page.getByTestId('balance-due')).toContainText('0.00');
  });

  await test.step('see the sale on the dashboard and the receivable cleared', async () => {
    await page.getByRole('link', { name: 'Dashboard' }).click();
    const month = page.getByRole('region', { name: 'This month' });
    await expect(month).toContainText('Revenue');
    await expect(month).toContainText(/100(\.0)?K/); // net of VAT
    const position = page.getByRole('region', { name: 'Financial position' });
    await expect(position).toContainText(/118(\.0)?K/); // cash received, VAT included
  });

  await test.step('the invoice list agrees', async () => {
    await page.getByRole('link', { name: 'Invoices' }).click();
    const row = page.getByRole('row', { name: /INV-000001/ });
    await expect(row).toContainText('Hill Country Hotel');
    await expect(row).toContainText('Paid');
  });

  await test.step('a reload keeps the session (refresh cookie), signing out locks the app', async () => {
    const businessUrl = page.url().replace(/\/invoices$/, '');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.goto(businessUrl);
    await expect(page).toHaveURL(/\/login/);
  });
});

test('an outsider cannot open someone else’s business', async ({ page }) => {
  // A business ID that the new user is not a member of: the app must not show it.
  await page.goto('/login?mode=register');
  await page.getByLabel('Full name').fill('Curious Visitor');
  await page.getByLabel('Email').fill(`visitor-${Date.now()}@example.lk`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto('/app/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText(/Business not found/)).toBeVisible();
});
