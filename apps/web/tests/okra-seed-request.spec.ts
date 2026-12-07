import { expect, test } from '@playwright/test';
import { gotoAndWait, trackBrowserErrors } from './test-helpers';

test.describe('okra seed request flow (staging)', () => {
  test('opens the modal, submits a real seed request, and shows success', async ({ page, baseURL }) => {
    expect(baseURL).toBeTruthy();

    const assertNoBrowserErrors = trackBrowserErrors(page);
    const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

    await gotoAndWait(page, '/okra');

    await page.getByRole('button', { name: 'Request free seeds' }).first().click();

    const dialog = page.getByRole('dialog', { name: 'Request free okra seeds' });
    await expect(dialog).toBeVisible();

    const submitButton = dialog.getByRole('button', { name: 'Send my request' });
    await expect(submitButton).toBeDisabled();

    await dialog.getByLabel('Name', { exact: true }).fill(`Playwright Seed Request ${runId}`);
    await dialog.getByLabel('Email', { exact: true }).fill(`playwright-seeds-${runId}@example.com`);
    await dialog.getByLabel('Street address', { exact: true }).fill('123 Garden Row');
    await dialog.getByLabel('City', { exact: true }).fill('McKinney');
    await dialog.getByLabel('State / province', { exact: true }).fill('TX');
    await dialog.getByLabel('Postal code', { exact: true }).fill('75069');
    await dialog.getByLabel('Country').selectOption('US');

    // Showing a name on the public map is opt-in: it must start unchecked and
    // say what the pin shows either way.
    const mapConsent = dialog.getByRole('checkbox', { name: /show my first name on the map/i });
    await expect(mapConsent).not.toBeChecked();
    await expect(dialog).toContainText('never your street address or last name');
    await dialog
      .getByLabel('Message')
      .fill(`Please send seeds for the staging Playwright run ${runId}.`);

    await expect(submitButton).toBeEnabled();
    await submitButton.click();

    await expect(dialog.getByRole('status')).toContainText(
      "Request received. We'll be in touch by email soon.",
      { timeout: 30000 },
    );

    // The confirmation stays open and offers an optional pay-it-forward gift
    // (#454) with nothing preselected. The ref staging's okra-api issued for
    // this request must be accepted by web-api, opening a $3 checkout.
    await expect(dialog.getByRole('heading', { name: 'Help mail the next packet' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: '$3', exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Pay it forward' })).toBeDisabled();
    await dialog.getByRole('radio', { name: '$3', exact: true }).check();
    await dialog.getByRole('button', { name: 'Pay it forward' }).click();
    await expect(dialog.getByRole('heading', { name: 'Secure checkout for your $3 gift' })).toBeVisible({ timeout: 30000 });
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    await assertNoBrowserErrors();
  });
});
