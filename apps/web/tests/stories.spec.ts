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
  const familyStories = stories.filter(s => s.themes.includes('Family tradition'));
  const publishedDate = familyStories[0].publishedDate;
  const date = page.locator('.grower-body time');
  if (publishedDate) {
    await expect(date).toHaveAttribute('datetime', publishedDate);
    await expect(date).toHaveText(new Date(publishedDate).toLocaleDateString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
    }));
  } else {
    await expect(date).toHaveCount(0);
  }
  await page.goBack();
  await expect(select).toHaveValue('Family tradition');
  await first.click();
  await page.locator('.grower-next').click();
  await expect(page.locator('h1')).toHaveText(familyStories[1].headline);
  await page.getByText('← Family tradition stories').first().click();
  await expect(select).toHaveValue('Family tradition');
});

test('impact separates foundation totals from published story counts', async ({ page }) => {
  await page.route('**/impact-metrics', route => route.fulfill({
    json: { items: [{ id: 'mail', label: 'Packets mailed', value: '123', caption: null, sortOrder: 1 }] },
  }));
  await page.goto('/impact');
  const totals = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Foundation-wide totals' }) });
  const published = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Published grower stories' }) });
  await expect(totals).toContainText('December 26, 2026');
  await expect(totals.locator('dt')).toHaveText(['5,323', '700', '15', '50', '11', '2', '1', '6', '23', '23']);
  await expect(totals).toContainText('1 additional packet in person');
  await expect(totals).toContainText('US and UK');
  await expect(totals).toContainText('US and Canada');
  await expect(page.getByRole('heading', { name: 'Additional program updates' })).toBeVisible();
  await expect(totals).not.toContainText('123');
  await expect(totals).not.toContainText('States named in stories');
  await expect(published).toContainText('States named in stories');
  await expect(published).not.toContainText('Packets mailed');
});
