import { expect, test, type Page } from '@playwright/test';
import { expectNoHorizontalOverflow, gotoAndWait } from './test-helpers';

const partner = {
  id: '0a0b0c0d-0000-4000-8000-000000000001', type: 'food_pantry', name: 'Example Pantry', city: 'Sampleton', region: 'TX',
  country: 'US', blurb: 'We share fresh food with our neighbors.', websiteUrl: 'https://pantry.example/',
};
const donor = { ...partner, id: '0a0b0c0d-0000-4000-8000-000000000002', type: 'seed_donor', name: 'Example Seed Co', blurb: null, websiteUrl: null };
const sanctuary = { ...partner, id: '0a0b0c0d-0000-4000-8000-000000000003', type: 'animal_sanctuary', name: 'Example Sanctuary' };

const apiOnly = (page: Page, url: RegExp, json: unknown) => page.route(url, (route) =>
  route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ json }));

test.describe('partner listings', () => {
  test('groups partners by type and thanks seed donors separately', async ({ page }) => {
    await apiOnly(page, /\/partners$/, { items: [partner, donor] });
    await gotoAndWait(page, '/partners');

    const main = page.locator('main');
    await expect(page.getByRole('heading', { level: 2, name: 'Our partners' })).toBeVisible();
    const pantries = page.getByRole('region', { name: 'Food pantries' });
    await expect(pantries).toContainText('Example Pantry');
    await expect(pantries).toContainText('Sampleton, TX');
    await expect(pantries).toContainText(partner.blurb);
    await expect(pantries.getByRole('link', { name: /Example Pantry/ })).toHaveAttribute('href', partner.websiteUrl);
    await expect(pantries).not.toContainText('Example Seed Co');
    await expect(page.getByRole('heading', { level: 2, name: 'With thanks for donated seed' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Seed donors' })).toContainText('Example Seed Co');
    await expect(main).not.toContainText("We don't have any partners yet.");
  });

  test('says there are none only when that is known', async ({ page }) => {
    await page.route(/\/partners$/, (route) =>
      route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ status: 500, json: {} }));
    await gotoAndWait(page, '/partners');
    await expect(page.getByRole('heading', { level: 1, name: 'Partner with us' })).toBeVisible();
    await expect(page.locator('main')).not.toContainText("We don't have any partners yet.");
    await expect(page.getByRole('heading', { name: 'Our partners' })).toHaveCount(0);
  });
});

for (const [size, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }]] as const) {
  test.describe(`okra map partner pins (${size})`, () => {
    test.use({ viewport });

    test('shows an icon for each type, a key, and only the approved details', async ({ page }) => {
      await apiOnly(page, /\/okra(\?.*)?$/, { total_count: 0, data: [] });
      await apiOnly(page, /\/okra\/seed-shipments(\?.*)?$/, { total_count: 0, data: [] });
      await apiOnly(page, /\/partners\/map$/, { items: [{ ...partner, lat: 32.1, lng: -96.5 }, { ...sanctuary, lat: 38, lng: -80 }] });
      await gotoAndWait(page, '/okra');

      const key = page.getByRole('list', { name: 'Map key' });
      await expect(key.getByRole('listitem')).toHaveText(['Okra gardens', 'Food pantries', 'Animal sanctuaries']);
      const pantry = page.getByRole('button', { name: 'Example Pantry, food pantry' });
      const animals = page.getByRole('button', { name: 'Example Sanctuary, animal sanctuary' });
      await expect(pantry).toBeVisible();
      expect(await pantry.innerHTML()).not.toEqual(await animals.innerHTML());

      await pantry.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Example Pantry' });
      await expect(dialog).toContainText('Food pantry · Sampleton, TX');
      await expect(dialog).toContainText(partner.blurb);
      await expect(dialog.getByRole('link', { name: 'Visit their website' })).toHaveAttribute('href', partner.websiteUrl);
      await expectNoHorizontalOverflow(page);
    });

    test('has no partner pins or key entries without permission', async ({ page }) => {
      await apiOnly(page, /\/partners\/map$/, { items: [] });
      await gotoAndWait(page, '/okra');
      await expect(page.locator('.pin-icon--partner')).toHaveCount(0);
      await expect(page.locator('.map-view__legend-badge')).toHaveCount(0);
    });
  });
}
