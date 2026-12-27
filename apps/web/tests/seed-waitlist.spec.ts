import { expect, test } from '@playwright/test';
import { expectNoHorizontalOverflow } from './test-helpers';

test.use({ viewport: { width: 390, height: 844 } });

for (const enabled of [true, false]) {
  test(`mobile mailed requests with waitlist ${enabled ? 'on' : 'off'}`, async ({ page }) => {
    await page.route('**/sponsorship/impact', route => route.fulfill({ json: { waitlistEnabled: enabled } }));
    await page.route('**/site-announcement', route => route.fulfill({
      json: { announcement: enabled ? null : { message: 'Garden hours have changed.', linkUrl: null, linkLabel: null } },
    }));
    await page.route('**/requests', route => route.fulfill({
      status: 201, json: { requestStatus: enabled ? 'waitlisted' : 'open' },
    }));
    for (const path of ['/', '/okra', '/okra/free-okra-seeds']) {
      await page.goto(path);
      await expect(page.locator('main h1').first()).toBeVisible();
      const banner = page.getByRole('region', { name: 'Announcement' });
      if (enabled) await expect(banner).toHaveCount(0);
      else {
        await expect(banner).toHaveText('Garden hours have changed.');
        await expect(banner.getByRole('link')).toHaveCount(0);
      }
      if (path === '/') {
        await page.getByRole('button', { name: /open navigation menu/i }).click();
        await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Free okra seeds' })).toBeVisible();
        await page.keyboard.press('Escape');
      } else {
        await expect(page.locator('main').getByText(/New mailed requests join the 2027 waitlist/))
          .toHaveCount(enabled ? (path === '/okra' ? 1 : 2) : 0);
      }
      await expectNoHorizontalOverflow(page);
    }

    await page.getByRole('button', { name: 'Request free seeds' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Request free okra seeds' });
    const submit = dialog.getByRole('button', { name: enabled ? 'Join the 2027 waitlist' : 'Send my request' });
    if (enabled) {
      await expect(dialog.getByRole('note')).toBeInViewport();
      await expect(dialog.getByRole('note')).toContainText('We’ve run out of seeds for new requests');
      await expect(dialog.getByRole('note')).toContainText('grow more okra and save seeds for next year');
      await expect(dialog.getByRole('note')).toContainText('We’ll email you when your seeds are on the way');
      await expect(dialog.getByRole('status')).toContainText('2027 waitlist');
    } else {
      await expect(dialog).not.toContainText('waitlist');
      await expect(dialog).not.toContainText('run out of seeds');
    }
    await expect(submit).toBeDisabled();
    await expect(dialog.locator(':required')).toHaveCount(7);
    await expect(dialog).not.toContainText(/January batch/i);
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await expect(dialog.getByPlaceholder('75069 or 75069-1234')).toBeVisible();
    const country = dialog.getByLabel('Country');
    await country.selectOption('CA');
    await expect(dialog.getByPlaceholder('ON', { exact: true })).toBeVisible();
    await expect(dialog.getByPlaceholder('K1A 0B1')).toBeVisible();
    await expect(dialog.locator(':required').nth(4)).toHaveValue('CA');
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(dialog.getByText(/Local pickup is unavailable/)).toBeVisible();
    await expect(dialog.locator('textarea')).toHaveCount(1);
    for (const [label, value] of Object.entries({
      Name: 'Test Grower', Email: 'grower@example.com', 'Street address': '1 Main St',
      City: 'Ottawa', Province: 'ON', 'Postal code': '12345',
    })) await dialog.getByLabel(label, { exact: true }).fill(value);
    await expect(submit).toBeDisabled();
    await dialog.getByLabel('Postal code').fill('K1A 0B1');
    const request = page.waitForRequest('**/requests');
    await submit.click();
    const payload = (await request).postDataJSON();
    expect(payload.fulfillmentMethod).toBe('mail');
    expect(payload).not.toHaveProperty('visitDetails');
    await expect(dialog.getByText(/grow more okra and save seeds for next year/)).toHaveCount(enabled ? 1 : 0);
    await expect(dialog.getByRole('status')).toContainText(enabled ? '2027 waitlist' : 'Your request is open');
    await expectNoHorizontalOverflow(page);
  });
}
