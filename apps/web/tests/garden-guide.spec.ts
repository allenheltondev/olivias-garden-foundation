import { expect, test } from '@playwright/test';
import guide from '../src/site/texas-garden.json' with { type: 'json' };

test('find, use and download the Texas checklist on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/guides');
  await page.getByRole('link', { name: guide.title }).click();
  const article = page.locator('article.garden-guide');
  await expect(article.getByRole('heading', { level: 1 })).toHaveText(guide.title);
  const plannerLinks = article.getByRole('link', { name: /Good Roots Network/ });
  await expect(plannerLinks).toHaveCount(2);
  for (const link of await plannerLinks.all()) await expect(link).toHaveAttribute('href', '/good-roots');
  for (const step of guide.sections.flatMap(section => section.steps)) {
    await expect(article.getByLabel(step)).toBeVisible();
  }
  for (const { region, city, beans, radishes, source, tip } of guide.map.regions) {
    const row = article.getByRole('row').filter({ hasText: region });
    await expect(row.getByRole('link', { name: city })).toHaveAttribute('href', source);
    await expect(article).toContainText(tip);
    await expect(row).toContainText(beans);
    await expect(row).toContainText(radishes);
  }
  const photos = article.getByRole('img');
  await expect(photos).toHaveCount(guide.sections.length + 3);
  for (const photo of await photos.all()) {
    await photo.scrollIntoViewIfNeeded();
    await expect.poll(() => photo.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
  const first = article.getByRole('checkbox').first();
  await first.check();
  await expect(first).toBeChecked();
  expect(await article.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const download = page.waitForEvent('download');
  await article.getByRole('link', { name: /Download/ }).click();
  expect((await download).suggestedFilename()).toBe(guide.path.split('/').pop() + '.pdf');
});
