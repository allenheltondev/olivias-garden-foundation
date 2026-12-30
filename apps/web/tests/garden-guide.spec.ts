import { expect, test, type Page } from '@playwright/test';
import guide from '../src/site/texas-garden.json' with { type: 'json' };
import crops from '../src/site/first-garden/crops.json' with { type: 'json' };
import table from '../src/site/first-garden/print-planting-table.json' with { type: 'json' };

const county = (page: Page) => page.getByRole('combobox', { name: 'Or choose your county' });
const next = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
// Crops sit behind their pyramid layer, as in Good Roots.
async function crop(page: Page, name: string) {
  const layer = crops.find((c) => c.name === name)!.layer;
  await page.locator('.pyramid [data-layer="' + layer + '"]').click();
  await page.locator('.tier button').filter({ hasText: name }).click();
}
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('find the guide, walk every step and leave with a saved plan on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/guides');
  await expect(page.getByRole('link', { name: 'Start my Texas garden plan' })).toHaveAttribute('href', guide.path);
  await expect(page.getByRole('heading', { name: 'Okra growing guides' })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await page.getByRole('link', { name: guide.title }).click();
  const article = page.locator('article.garden-guide');
  await expect(article.getByRole('heading', { level: 1 })).toHaveText(guide.heading);
  await expect(article.getByRole('navigation', { name: 'Steps' }).getByRole('button')).toHaveCount(5);
  await expect(article.getByRole('heading', { name: guide.sections[0] })).toBeVisible();

  await article.getByText('See dates for all of Texas').click();
  for (const [i, row] of table.entries()) {
    const tr = article.locator('tbody tr').nth(i);
    for (const range of Object.values(row.windows)) await expect(tr).toContainText(range);
  }
  const dates = article.getByRole('table');
  expect(
    await dates.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 320),
  ).toBe(true);

  await article.getByLabel('Texas ZIP code').fill('79901');
  await expect(county(page)).toHaveValue('48141');
  await county(page).selectOption('48085');
  await expect(article.getByRole('table')).toBeHidden();
  await expect(article.locator('.frost')).toContainText('March 17');

  await next(page, 'Next: Sun');
  await expect(article.getByRole('heading', { name: guide.sections[1] })).toBeVisible();
  await expect(article.getByText('Not sure yet?')).toBeVisible();
  for (const time of ['Morning', 'Noon', 'Afternoon'])
    await article.getByRole('button', { name: time, exact: true }).click();
  await expect(article.getByText('Great spot.')).toBeVisible();

  await next(page, 'Next: Crops');
  await expect(article.getByRole('heading', { name: guide.sections[2] })).toBeVisible();
  await expect(article.getByRole('link', { name: /Good Roots/ })).toHaveAttribute('href', '/good-roots');
  for (const name of ['Tomatoes', 'Zucchini', 'Okra', 'Basil', 'Potatoes']) await crop(page, name);
  await expect(article).toContainText('4 of 4 picked');
  await expect(article).toContainText('4 is plenty');
  await expect(article.locator('.pyramid button').first()).toHaveAccessibleName('Layer 5, Joy: nothing picked yet');
  await expect(article.locator('.pyramid [data-layer="workhorse"]')).toHaveAccessibleName(
    'Layer 2, Workhorse: 3 picked',
  );
  await article.getByRole('button', { name: 'Remove Basil' }).click();
  await crop(page, 'Potatoes');
  await article.getByRole('button', { name: 'Remove Potatoes' }).click();
  await crop(page, 'Basil');
  await expect(article).toContainText('4 of 4 picked');

  await next(page, 'Next: Planting');
  await expect(article.getByRole('heading', { name: guide.sections[3] })).toBeVisible();
  await article.getByRole('button', { name: /^Bucket/ }).click();
  await expect(article).toContainText('Okra · 1 in deep');

  await next(page, 'See my plan');
  const plan = article.locator('#my-plan');
  await expect(plan).toContainText('Collin County');
  await expect(plan).toContainText('5 gal buckets × 3');
  await expect(plan).toContainText('Sow 1 in deep · 5 gal bucket');
  await expect(plan.locator('.write-in')).toBeHidden();
  for (const title of guide.sections.slice(4))
    await expect(article.getByRole('heading', { name: title })).toBeVisible();
  await article.getByRole('checkbox').first().check();
  await page.reload();
  await expect(article.getByRole('checkbox').first()).toBeChecked();
  expect(await fits(page)).toBe(true);
  expect(
    await article
      .locator('button:visible')
      .evaluateAll((items) => items.every((el) => el.getBoundingClientRect().height >= 44)),
  ).toBe(true);

  const download = page.waitForEvent('download');
  await plan.getByRole('link', { name: /Download/ }).click();
  expect((await download).suggestedFilename()).toBe(guide.path.split('/').pop() + '.pdf');

  await article.getByRole('button', { name: 'Start over' }).click();
  await expect(county(page)).toHaveValue('');
  await article.getByRole('button', { name: 'Undo' }).click();
  await expect(plan).toContainText('5 gal buckets × 3');
});

test('nothing is required: skipping every step still reaches a plan that says what is missing', async ({
  page,
}) => {
  await page.goto(guide.path);
  for (const name of ['Next: Sun', 'Next: Crops', 'Next: Planting', 'See my plan']) await next(page, name);
  const plan = page.locator('#my-plan');
  await expect(plan).toContainText('Choose a county for planting dates.');
  await expect(plan).toContainText('No crops yet.');
  await plan.getByRole('button', { name: 'Pick crops' }).click();
  await expect(page.getByRole('heading', { name: guide.sections[2] })).toBeVisible();
  await page.getByRole('button', { name: 'Add my county' }).click();
  await expect(page.getByLabel('Texas ZIP code')).toBeVisible();
});

test('a ZIP in two counties offers both, a bad ZIP explains itself and Back returns a step', async ({
  page,
}) => {
  await page.goto(guide.path);
  await page.getByLabel('Texas ZIP code').fill('75009');
  await page.getByRole('button', { name: 'Collin', exact: true }).click();
  await expect(county(page)).toHaveValue('48085');
  await page.getByLabel('Texas ZIP code').fill('00000');
  await expect(page.getByText('We couldn’t find that ZIP in Texas.')).toBeVisible();
  await next(page, 'Next: Sun');
  await page.goBack();
  await expect(page.getByLabel('Texas ZIP code')).toBeVisible();
  await page.goForward();
  await next(page, 'Back');
  await expect(page.getByLabel('Texas ZIP code')).toBeVisible();
});

test('editing the frost date keeps the active Collin tomato season in the printed plan', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-04-01T12:00:00Z'));
  await page.goto(guide.path);
  await county(page).selectOption('48085');
  await page.getByText('My yard runs colder or warmer').click();
  const frost = page.getByLabel('My last frost date');
  await expect(frost).toHaveValue('2027-03-17');
  await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Crops/ }).click();
  await crop(page, 'Tomatoes');
  await expect(page.locator('.tier')).toContainText(['Plant now, through April 14, 2027']);
  await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /Dates/ }).click();
  await page.getByText('My yard runs colder or warmer').click();
  await frost.fill('2027-03-18');
  await expect(page.getByRole('button', { name: 'Use the county average' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /My plan/ }).click();
  const plan = page.locator('#my-plan');
  await page.emulateMedia({ media: 'print' });
  await expect(plan).toContainText('Last frost March 18, 2027');
  await expect(plan).toContainText('Plant now, through April 15, 2027');
  await expect(plan.locator('.edit:visible')).toHaveCount(0);
});

test('January in Cameron County rolls potatoes forward while lettuce is ready', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00Z'));
  await page.goto(guide.path);
  await county(page).selectOption('48061');
  await next(page, 'Next: Sun');
  await next(page, 'Next: Crops');
  for (const name of ['Potatoes', 'Lettuce']) await crop(page, name);
  await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: /My plan/ }).click();
  const plan = page.locator('#my-plan');
  await expect(plan).toContainText('Potatoes · Plant starting December 7, 2027 to December 21, 2027');
  await expect(plan).toContainText('Lettuce · Plant now, through February 1, 2027');
});

test('planner prepares its print fonts before print media and clears the site background', async ({ page }) => {
  await page.goto(guide.path + '#my-plan');
  await expect(page.locator('#my-plan')).toBeVisible();
  await expect(page.locator('article a[href="/good-roots"]:visible')).toHaveCount(1);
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
  await page.goto(guide.path + '#my-plan');
  await page.getByRole('button', { name: 'Print my plan' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'true');
});
