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

test('editing the frost date keeps the active Collin tomato season in the printed plan', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-04-01T12:00:00Z'));
  await page.goto(guide.path);
  await page.getByRole('combobox', { name: 'Texas county' }).selectOption('48085');
  await page.locator('.tier button').filter({ hasText: 'Tomatoes' }).click();
  const frost = page.getByLabel('Know your yard runs colder? Change it.');
  const plan = page.locator('#my-plan');
  await expect(frost).toHaveValue('2027-03-17');
  await expect(plan).toContainText('Plant now, through April 14, 2027');
  await frost.fill('2027-03-18');
  await page.emulateMedia({ media: 'print' });
  await expect(plan).toContainText('Last frost March 18, 2027');
  await expect(plan).toContainText('Plant now, through April 15, 2027');
});
