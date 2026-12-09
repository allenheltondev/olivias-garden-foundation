import { expect, test, type Page } from '@playwright/test';
import { gotoAndWait } from './test-helpers';

// The announcement API is stubbed, so these tests check what the site shows
// and how often it asks, whatever is set in the environment's admin app.
type Announcement = { message: string; linkUrl: string | null; linkLabel: string | null; updatedAt: string } | null;

async function stubAnnouncement(page: Page, initial: Announcement) {
  const state = { announcement: initial, requests: 0, status: 200 };
  await page.route('**/site-announcement', (route) => {
    state.requests += 1;
    return route.fulfill({
      status: state.status,
      contentType: 'application/json',
      body: JSON.stringify(state.status === 200 ? { announcement: state.announcement } : { error: 'unavailable' }),
    });
  });
  return state;
}

const busy: Announcement = {
  message: "We've been overwhelmed with seed requests. We'll get to every one, just slower than usual.",
  linkUrl: '/okra',
  linkLabel: 'About free okra seeds',
  updatedAt: '2026-12-09T15:00:00.000Z',
};

const banner = (page: Page) => page.getByRole('region', { name: 'Announcement' });

test.describe('site announcement', () => {
  test('shows on every page with its link', async ({ page }) => {
    await stubAnnouncement(page, busy);

    for (const path of ['/', '/donate', '/okra']) {
      await gotoAndWait(page, path);
      await expect(banner(page)).toContainText('overwhelmed with seed requests');
    }

    await gotoAndWait(page, '/about');
    await banner(page).getByRole('link', { name: 'About free okra seeds' }).click();
    await expect(page).toHaveURL(/\/okra$/);
  });

  test('asks the API once per session, not once per page', async ({ page }) => {
    const state = await stubAnnouncement(page, busy);

    await gotoAndWait(page, '/');
    await expect(banner(page)).toBeVisible();
    await gotoAndWait(page, '/about');
    await gotoAndWait(page, '/donate');
    await expect(banner(page)).toBeVisible();

    expect(state.requests).toBe(1);
  });

  test('looks again after the session copy is old, so a change shows up', async ({ page }) => {
    const state = await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');
    await expect(banner(page)).toBeVisible();

    state.announcement = null;
    // Age the session copy past its refresh time.
    await page.evaluate(() => {
      const raw = window.sessionStorage.getItem('ogf.siteAnnouncement.v1');
      const entry = JSON.parse(raw ?? '{}');
      entry.fetchedAt -= 11 * 60 * 1000;
      window.sessionStorage.setItem('ogf.siteAnnouncement.v1', JSON.stringify(entry));
    });
    await gotoAndWait(page, '/about');

    await expect(banner(page)).toHaveCount(0);
    expect(state.requests).toBe(2);
  });

  test('a page left open picks up a change without navigating', async ({ page }) => {
    await page.clock.install();
    const state = await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');
    await expect(banner(page)).toBeVisible();

    // Turned off in the admin app while the visitor stays on this page.
    state.announcement = null;
    await page.clock.runFor(11 * 60 * 1000);
    await expect(banner(page)).toHaveCount(0);
    expect(state.requests).toBe(2);

    // Turned back on: shown at the next refresh, still without navigating.
    state.announcement = { ...busy!, message: 'Workshops are moving indoors this weekend.' };
    await page.clock.runFor(11 * 60 * 1000);
    await expect(banner(page)).toContainText('moving indoors');
    expect(state.requests).toBe(3);
  });

  test('looks again when the visitor comes back to a stale tab', async ({ page }) => {
    await page.clock.install();
    const state = await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');
    await expect(banner(page)).toBeVisible();

    state.announcement = null;
    // Age the session copy without letting the refresh timer fire.
    await page.evaluate(() => {
      const entry = JSON.parse(window.sessionStorage.getItem('ogf.siteAnnouncement.v1') ?? '{}');
      entry.fetchedAt -= 11 * 60 * 1000;
      window.sessionStorage.setItem('ogf.siteAnnouncement.v1', JSON.stringify(entry));
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(banner(page)).toHaveCount(0);
    expect(state.requests).toBe(2);

    // Focus again while the copy is fresh: no new request.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.clock.runFor(1000);
    expect(state.requests).toBe(2);
  });

  test('a failed refresh hides an old banner, and a later one brings it back', async ({ page }) => {
    await page.clock.install();
    const state = await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');
    await expect(banner(page)).toBeVisible();

    // The refresh fails while the page stays open: the banner goes rather than
    // showing what may be out of date.
    state.status = 500;
    // Past the 10-minute refresh, before the 1-minute retry.
    await page.clock.runFor(10.5 * 60 * 1000);
    await expect(banner(page)).toHaveCount(0);
    const afterFailure = state.requests;
    expect(afterFailure).toBe(2);

    // The API recovers: the retry shows it again, still on the same page.
    state.status = 200;
    await page.clock.runFor(2 * 60 * 1000);
    await expect(banner(page)).toBeVisible();
    expect(state.requests).toBeGreaterThan(afterFailure);
  });

  test('does not link anywhere a stored link would leave the site', async ({ page }) => {
    await stubAnnouncement(page, { ...busy!, linkUrl: '/\t/evil.example', linkLabel: 'Sneaky' });
    await gotoAndWait(page, '/');
    await expect(banner(page)).toContainText('overwhelmed with seed requests');
    await expect(banner(page).getByRole('link')).toHaveCount(0);
  });

  test('stays closed once closed, and comes back when the message changes', async ({ page }) => {
    const state = await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');
    await banner(page).getByRole('button', { name: 'Close announcement' }).click();
    await expect(banner(page)).toHaveCount(0);

    await gotoAndWait(page, '/about');
    await expect(banner(page)).toHaveCount(0);

    state.announcement = { ...busy!, message: 'Seed requests are back to normal. Thank you for waiting!' };
    await page.evaluate(() => window.sessionStorage.removeItem('ogf.siteAnnouncement.v1'));
    await gotoAndWait(page, '/donate');
    await expect(banner(page)).toContainText('back to normal');
  });

  test('shows nothing when there is no announcement or the API fails', async ({ page }) => {
    const state = await stubAnnouncement(page, null);
    await gotoAndWait(page, '/');
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);

    state.status = 500;
    await page.evaluate(() => window.sessionStorage.removeItem('ogf.siteAnnouncement.v1'));
    await gotoAndWait(page, '/about');
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('fits a phone screen and keeps the close button easy to tap', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await stubAnnouncement(page, busy);
    await gotoAndWait(page, '/');

    const box = await banner(page).boundingBox();
    expect(box?.width ?? 0).toBeLessThanOrEqual(375);
    const close = await banner(page).getByRole('button', { name: 'Close announcement' }).boundingBox();
    expect(close?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(close?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
