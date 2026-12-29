import { expect, test } from '@playwright/test';
import guide from '../src/site/texas-garden.json' with { type: 'json' };
import table from '../src/site/first-garden/print-planting-table.json' with { type: 'json' };

test('find, personalize and download the Texas checklist on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/guides');
  await page.getByRole('link', { name: guide.title }).click();
  const article = page.locator('article.garden-guide');
  await expect(article.getByRole('heading', { level: 1 })).toHaveText('My first Texas garden');
  const links = article.getByRole('link', { name: /Good Roots/ });
  await expect(links).toHaveCount(2);
  await expect(links.first()).toHaveText('Ready for more layers? Plan them in Good Roots.');
  for (const link of await links.all()) await expect(link).toHaveAttribute('href', '/good-roots');
  const prompt = article.getByText('Choose a county above for planting dates.');
  await expect(prompt).toBeVisible();
  for (const title of guide.sections)
    await expect(article.getByRole('heading', { name: title })).toBeVisible();
  for (const [i, row] of table.entries()) {
    const tr = article.locator('tbody tr').nth(i);
    for (const range of Object.values(row.windows)) await expect(tr).toContainText(range);
  }
  await article.getByLabel('Texas ZIP code').fill('79901');
  await expect(article.getByRole('combobox', { name: 'Texas county' })).toHaveValue('48141');
  await article.getByRole('combobox', { name: 'Texas county' }).selectOption('48085');
  await expect(article.getByRole('table')).toBeHidden();
  await expect(prompt).toBeHidden();
  await expect(article.locator('.frost')).toContainText('March 17');
  for (const name of ['Tomatoes', 'Zucchini', 'Okra', 'Basil', 'Potatoes']) {
    await article.locator('.tier button').filter({ hasText: name }).click();
  }
  await expect(article).toContainText('4 is plenty');
  await expect(article.locator('#my-plan')).toContainText('5 gal buckets × 3');
  await article.getByRole('checkbox').first().check();
  await page.reload();
  await expect(article.getByRole('checkbox').first()).toBeChecked();
  expect(
    await article.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 320,
    ),
  ).toBe(true);
  const download = page.waitForEvent('download');
  await article
    .getByRole('link', { name: /Download/ })
    .first()
    .click();
  expect((await download).suggestedFilename()).toBe(guide.path.split('/').pop() + '.pdf');
  await article.getByRole('button', { name: 'Start over' }).click();
  await expect(article.getByRole('combobox', { name: 'Texas county' })).toHaveValue('');
  await expect(article.getByRole('table')).toBeVisible();
});

test('editing the frost date keeps the active Collin tomato season in the printed plan', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-04-01T12:00:00Z'));
  await page.goto(guide.path);
  await page.getByRole('combobox', { name: 'Texas county' }).selectOption('48085');
  await expect(page.getByRole('table')).toBeHidden();
  await page.locator('.tier button').filter({ hasText: 'Tomatoes' }).click();
  const frost = page.getByLabel('Know your yard runs colder? Change it.');
  const plan = page.locator('#my-plan');
  await expect(frost).toHaveValue('2027-03-17');
  await expect(plan).toContainText('Plant now, through April 14, 2027');
  await expect(page.getByText(/Plant now, through April 14, 2027/)).toHaveCount(2);
  await frost.fill('2027-03-18');
  await page.emulateMedia({ media: 'print' });
  await expect(plan).toContainText('Last frost March 18, 2027');
  await expect(plan).toContainText('Plant now, through April 15, 2027');
});

test('January in Cameron County rolls potatoes forward while lettuce is ready', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00Z'));
  await page.goto(guide.path);
  await page.getByRole('combobox', { name: 'Texas county' }).selectOption('48061');
  for (const name of ['Potatoes', 'Lettuce']) {
    await page.locator('.tier button').filter({ hasText: name }).click();
  }
  const plan = page.locator('#my-plan');
  await expect(plan).toContainText('Potatoes · Plant starting December 7, 2027 to December 21, 2027');
  await expect(plan).toContainText('Lettuce · Plant now, through February 1, 2027');
});

test('small phones fit every regional date and keep weekly soil checks usable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(guide.path);
  const dates = page.locator('.planner table');
  await expect(dates).toBeVisible();
  expect(
    await dates.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 320),
  ).toBe(true);
  const drops = page.locator('.week:visible button');
  await expect(drops).toHaveCount(7);
  await page.locator('.week-nav').getByText('Next').click();
  await page.getByLabel('Week 2, day 1', { exact: true }).click();
  await page.locator('.week-nav').getByText('Previous').click();
  await expect(page.getByLabel('Week 1, day 1', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 740 });
  await expect(drops).toHaveCount(56);
  await expect(page.getByLabel('Week 2, day 1', { exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(
    await drops.evaluateAll((items) => items.every((el) => el.clientWidth >= 44 && el.clientHeight >= 44)),
  ).toBe(true);
});

test('planner prepares its print fonts before print media and clears the site background', async ({ page }) => {
  await page.goto(guide.path);
  await expect(page.locator('#my-plan')).toBeAttached();
  await expect.poll(() => page.evaluate(() =>
    ['700 15pt Gelasio', '400 12pt "Fira Sans"', '600 12pt "Fira Sans"'].every(font => document.fonts.check(font))
  )).toBe(true);
  await page.emulateMedia({ media: 'print' });
  for (const selector of ['html', 'body']) {
    await expect(page.locator(selector)).toHaveCSS('background-image', 'none');
    await expect(page.locator(selector)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  }
  await expect(page.locator('article a[href="/good-roots"]:visible')).toHaveCount(0);
});

test('print button still prints when font loading fails', async ({ page }) => {
  await page.addInitScript(() => {
    document.fonts.load = () => Promise.reject(new Error('Font unavailable'));
    window.print = () => { document.body.dataset.printed = 'true'; };
  });
  await page.goto(guide.path);
  await page.getByRole('button', { name: 'Print my plan' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'true');
});
