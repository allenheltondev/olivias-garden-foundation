import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow, gotoAndWait } from './test-helpers';

const PATH = '/okra/where-okra-is-growing';

test('where okra is growing serves prerendered numbers and structured data', async ({ request }) => {
  const response = await request.get(PATH);
  expect(response.ok()).toBeTruthy();
  const html = await response.text();

  expect(html).toContain(`<link rel="canonical" href="https://oliviasgarden.org${PATH}" />`);
  expect(html).toContain('data-seo-id="where-okra-breadcrumblist"');
  expect(html).toMatch(/Gardens on the map: \d+/);
  expect(html).toMatch(/as of <time datetime="\d{4}-\d{2}-\d{2}">/);
});

test('where okra is growing renders live numbers and opens the seed request', async ({ page }) => {
  await gotoAndWait(page, PATH);

  await expect(page.getByRole('heading', { level: 1, name: 'Where okra is growing' })).toBeVisible();
  await expect(page.getByText('Gardens on the map')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('main').getByRole('link', { name: 'Request free seeds' }).click();
  await expect(page).toHaveURL(/\/okra\?request=seeds$/);
  await expect(page.getByRole('dialog')).toBeVisible();
});
