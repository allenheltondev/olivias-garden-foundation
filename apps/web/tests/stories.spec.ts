import { test, expect } from '@playwright/test';
import { stories } from '../src/site/stories.mjs';

test('filter by theme and read the approved paragraphs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/stories');
  const cards = page.locator('.grower-card');
  await expect(cards).toHaveCount(stories.length);
  await page.getByRole('button', { name: 'Family tradition' }).click();
  const matches = stories.filter(s => s.themes.includes('Family tradition'));
  await expect(cards).toHaveCount(matches.length);
  await cards.first().click({ position: { x: 20, y: 20 } });
  await expect(page.locator('h1')).toHaveText(matches[0].headline);
  await expect(page.locator('.grower-body p')).toHaveText(matches[0].body);
  await expect(page.getByText('Upload summer photos')).toHaveAttribute('href', 'https://oliviasgarden.org/okra');
});

for (const path of ['/', '/okra', '/donate', '/impact']) {
  test('showcase on ' + path, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('.grower-card')).toHaveCount(path === '/impact' ? 3 : 1);
  });
}

test('published pages preserve the wording and fit a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  for (const story of stories) {
    const path = '/stories/' + story.slug;
    await page.goto(path);
    await expect(page.locator('.grower-body p')).toHaveCount(story.body.length);
    expect(await page.locator('.grower-body p').allTextContents()).toEqual(story.body);
    expect(await page.locator('h1').allTextContents()).toEqual([story.headline]);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(path + '$'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  }
});

test('mobile readers can continue within a theme and return to it', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/stories');
  await expect(page.locator('.grower-quote a')).toBeInViewport();
  const select = page.getByRole('combobox', { name: 'Theme' });
  await select.selectOption('Family tradition');
  const first = page.locator('.grower-card a').first();
  await first.click();
  await expect(page.locator('.grower-body time')).toHaveText('December 25, 2026');
  await page.goBack();
  await expect(select).toHaveValue('Family tradition');
  await first.click();
  await page.locator('.grower-next').click();
  await expect(page.locator('h1')).toHaveText(stories.filter(s => s.themes.includes('Family tradition'))[1].headline);
  await page.getByText('← Family tradition stories').click();
  await expect(select).toHaveValue('Family tradition');
});
