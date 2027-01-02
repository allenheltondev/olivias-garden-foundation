import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, gotoAndWait } from './test-helpers';

test.describe('partners page', () => {
  test('invites partners and is linked from the footer and Get Involved', async ({ page }) => {
    await page.route(/\/partners$/, (route) =>
      route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ json: { items: [] } }));
    await gotoAndWait(page, '/partners');

    await expect(page.getByRole('heading', { level: 1, name: 'Partner with us' })).toBeVisible();
    for (const name of ["Satellite grower", "Seed sharing partner", "Community partner"]) {
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    }
    await expect(page.locator('footer').getByRole('link', { name: 'Partner with us' })).toBeVisible();

    await gotoAndWait(page, '/get-involved');
    await page.locator('main').getByRole('link', { name: 'Partner with us' }).click();
    await expect(page).toHaveURL(/\/partners$/);
  });

  test('sends a partnership inquiry through the contact endpoint', async ({ page }) => {
    let submitted: Record<string, unknown> | null = null;
    await page.route(/\/contact$/, async (route) => {
      submitted = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 202, json: { ok: true } });
    });

    await gotoAndWait(page, '/partners');
    const submit = page.getByRole('button', { name: 'Start the conversation' });
    await expect(submit).toBeDisabled();

    await page.getByRole('textbox', { name: /^Organization/ }).fill('Example County Master Gardeners');
    await page.getByLabel('Your name').fill('Pat Gardener');
    await page.getByRole('textbox', { name: /^Email/ }).fill('pat@example.org');
    await page.getByLabel('What do you have in mind?').fill('We could hand out okra seeds at our spring plant sale.');
    await submit.click();

    await expect(page.getByText("Thank you. We'll read this closely")).toBeVisible();
    expect(submitted).toMatchObject({
      kind: 'general_inquiry',
      contactName: 'Pat Gardener',
      email: 'pat@example.org',
      referral: 'Partners page',
    });
    expect(String(submitted?.message)).toContain('Organization: Example County Master Gardeners');
    expect(String(submitted?.message)).toContain('Type: Extension or Master Gardener program');
  });
});

test.describe('partners page limits', () => {
  test('keeps the longest possible inquiry within the API message limit', async ({ page }) => {
    let submitted: Record<string, unknown> | null = null;
    await page.route(/\/contact$/, async (route) => {
      submitted = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({ status: 202, json: { ok: true } });
    });

    await gotoAndWait(page, '/partners');
    await page.getByRole('textbox', { name: /^Organization/ }).fill('O'.repeat(500));
    await page.getByLabel('Type of organization').selectOption('nonprofit');
    await page.getByLabel('Your name').fill('N'.repeat(500));
    await page.getByRole('textbox', { name: /^Email/ }).fill('pat@example.org');
    await page.getByLabel('What do you have in mind?').fill('M'.repeat(5000));

    await expect(page.getByRole('textbox', { name: /^Organization/ })).toHaveValue('O'.repeat(200));
    await expect(page.getByLabel('Your name')).toHaveValue('N'.repeat(200));
    await expect(page.getByLabel('What do you have in mind?')).toHaveValue('M'.repeat(3500));
    await expect(page.getByText('3,500 / 3,500 characters')).toBeVisible();

    await page.getByRole('button', { name: 'Start the conversation' }).click();
    await expect(page.getByText("Thank you. We'll read this closely")).toBeVisible();
    expect(String(submitted?.message).length).toBeLessThanOrEqual(4000);
    expect(String(submitted?.contactName).length).toBeLessThanOrEqual(200);
  });
});

test.describe('partners page mobile', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('stays readable without horizontal overflow', async ({ page }) => {
    await gotoAndWait(page, '/partners');
    await expect(page.getByRole('heading', { level: 1, name: 'Partner with us' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test('growers can inquire directly on mobile and retry after a failure', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const messages: string[] = [];
  await page.route(/\/contact$/, async (route) => {
    messages.push(route.request().postDataJSON().message);
    await route.fulfill({ status: messages.length === 1 ? 503 : 202, json: {} });
  });
  await gotoAndWait(page, '/partners');
  await page.getByText('Explore the grower program', { exact: false }).click();
  await expect(page).toHaveURL(/\/partners\/satellite-growers$/);
  await expect(page.getByText('Download the one-page PDF')).toHaveAttribute('href', '/satellite-growers.pdf');
  await expectNoHorizontalOverflow(page);
  await page.getByText('Tell us about your garden', { exact: true }).first().click();
  await page.getByLabel('Organization').fill('School garden');
  await page.getByLabel('City and state').fill('Austin, TX');
  await page.getByLabel('Your name').fill('Pat');
  await page.getByRole('textbox', { name: /^Email/ }).fill('pat@example.org');
  const send = page.getByRole('button', { name: 'Send grower inquiry' });
  const count = page.getByLabel(/Extra plants/);
  await count.fill('21');
  await expect(send).toBeDisabled();
  await count.fill('8');
  await send.click();
  await expect(page.getByText(/couldn't send your note/)).toBeVisible();
  await send.click();
  await expect(page.getByText("Thank you. We'll read this closely")).toBeVisible();
  expect(messages[1]).toContain('Location: Austin, TX\nExtra plants: 8');
});

for (const path of ['/partners', '/partners/satellite-growers']) {
  test(`mobile introduction keeps the photo beside the copy on ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await gotoAndWait(page, path);
    const intro = page.locator('.grower-intro');
    await expect(intro.locator('img')).toBeVisible();
    const photo = await intro.locator('img').boundingBox();
    const text = await intro.locator('p').first().boundingBox();
    if (!photo || !text) throw new Error('Missing introduction');
    expect(photo.x).toBeGreaterThanOrEqual(text.x + text.width);
    expect(photo.y).toBeLessThan(text.y + text.height);
    expect(text.y).toBeLessThan(photo.y + photo.height);
    await expect(intro.locator('.grower-actions a').first()).toBeInViewport();
    await expectNoHorizontalOverflow(page);
  });
}
