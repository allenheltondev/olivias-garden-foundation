import { expect, test } from '@playwright/test';
import guide from '../src/site/texas-garden.json' with { type: 'json' };
import table from '../src/site/first-garden/print-planting-table.json' with { type: 'json' };

test('find, personalize and download the Texas checklist on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/guides');
  await page.getByRole('link', { name: guide.title }).click();
  const article = page.locator('article.garden-guide');
  await expect(article.getByRole('heading', { level: 1 })).toHaveText('My first Texas garden');
  await expect(article.getByRole('link', { name: /Good Roots/ })).toHaveAttribute('href', '/good-roots');
  for (const title of guide.sections) await expect(article.getByRole('heading', { name: title })).toBeVisible();
  for (const [i, row] of table.entries()) {
    const tr = article.locator('tbody tr').nth(i);
    for (const range of Object.values(row.windows)) await expect(tr).toContainText(range);
  }
  await article.getByLabel('Texas ZIP code').fill('79901');
  await expect(article.getByRole('combobox', { name: 'Texas county' })).toHaveValue('48141');
  await article.getByRole('combobox', { name: 'Texas county' }).selectOption('48085');
  await expect(article.locator('.frost')).toContainText('March 17');
  for (const name of ['Tomatoes', 'Zucchini', 'Okra', 'Basil', 'Potatoes']) {
    await article.locator('.tier button').filter({ hasText: name }).click();
  }
  await expect(article).toContainText('4 is plenty');
  await expect(article.locator('#my-plan')).toContainText('5 gal buckets × 3');
  await article.getByRole('checkbox').first().check();
  await page.reload();
  await expect(article.getByRole('checkbox').first()).toBeChecked();
  expect(await article.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 320)).toBe(true);
  const download = page.waitForEvent('download');
  await article.getByRole('link', { name: /Download/ }).first().click();
  expect((await download).suggestedFilename()).toBe(guide.path.split('/').pop() + '.pdf');
  await article.getByRole('button', {name:'Start over'}).click();
  await expect(article.getByRole('combobox', { name: 'Texas county' })).toHaveValue('');
});
