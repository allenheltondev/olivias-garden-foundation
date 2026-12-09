import { expect, test, type Page } from '@playwright/test';
import { gotoAndWait, trackBrowserErrors } from './test-helpers';

// The impact estimate and the checkout call are stubbed, so these tests check
// what the page sends and shows without creating a Stripe session. Real
// checkout is covered by the donate flow test.
const impactBody = {
  basis: 'estimate',
  available: true,
  costPerPacketCents: 89,
  presets: [
    { amountCents: 10000, estimatedPackets: 108 },
    { amountCents: 25000, estimatedPackets: 272 },
    { amountCents: 50000, estimatedPackets: 545 },
    { amountCents: 100000, estimatedPackets: 1090 },
    { amountCents: 250000, estimatedPackets: 2727 },
  ],
};

async function stubImpact(page: Page, body: unknown = impactBody) {
  await page.route('**/sponsorship/impact**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  }));
}

async function captureCheckout(page: Page) {
  const requests: Array<Record<string, unknown>> = [];
  await page.route('**/donations/checkout-session', async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'stubbed: checkout not created in this test' }),
    });
  });
  return requests;
}

test.describe('seed program sponsorships', () => {
  test('offers every preset and a custom amount with nothing preselected, and labels estimates', async ({ page }) => {
    const assertNoBrowserErrors = trackBrowserErrors(page);
    await stubImpact(page);
    await gotoAndWait(page, '/sponsor-seeds');

    await expect(page.getByRole('heading', { level: 1, name: "Help Olivia's garden reach more people" })).toBeVisible();
    for (const label of ['$100', '$250', '$500', '$1,000', '$2,500', 'Other amount']) {
      await expect(page.getByRole('radio', { name: new RegExp(label.replace('$', '\\$')) })).toBeVisible();
    }
    await expect(page.getByRole('radio', { checked: true, name: /\$|Other amount/ })).toHaveCount(0);
    await expect(page.getByText('Estimated: about 272 seed packets')).toBeVisible();
    await expect(page.getByText(/not a promise of packets sent, and not a count of people or families/)).toBeVisible();

    assertNoBrowserErrors();
  });

  test('shows no packet numbers when the packet cost is unset', async ({ page }) => {
    await stubImpact(page, { ...impactBody, available: false, costPerPacketCents: null, presets: impactBody.presets.map((p) => ({ ...p, estimatedPackets: null })) });
    await gotoAndWait(page, '/sponsor-seeds');

    await expect(page.getByText(/Packet estimates are not available right now/)).toBeVisible();
    await expect(page.getByText(/Estimated: about/)).toHaveCount(0);
  });

  test('asks for an amount, validates a custom one, and sends sponsor choices without implying recognition', async ({ page }) => {
    await stubImpact(page);
    const requests = await captureCheckout(page);
    await gotoAndWait(page, '/sponsor-seeds');

    await page.getByRole('button', { name: 'Continue to secure checkout' }).click();
    await expect(page.getByRole('alert')).toContainText('Please choose a sponsorship amount');
    expect(requests).toHaveLength(0);

    await page.getByRole('radio', { name: /Other amount/ }).check();
    await page.getByLabel('Amount in dollars').fill('3');
    await expect(page.getByText(/Enter at least \$5/)).toBeVisible();

    await page.getByLabel('Amount in dollars').fill('150');
    await page.getByRole('radio', { name: 'A business or organization' }).check();
    await page.getByLabel('Organization name (optional)').fill('Acme Feed & Seed');
    await page.getByLabel('Your name (optional)').fill('Sam Sponsor');
    await page.getByLabel('Email for your receipt (optional)').fill('sam@example.com');
    await expect(page.getByLabel(/publicly thank me/)).not.toBeChecked();
    await page.getByRole('button', { name: 'Continue to secure checkout' }).click();

    await expect(page.getByRole('alert')).toContainText('stubbed');
    expect(requests[0]).toMatchObject({
      mode: 'one_time',
      kind: 'sponsorship',
      amountCents: 15000,
      sponsorType: 'organization',
      organizationName: 'Acme Feed & Seed',
      publicRecognitionConsent: false,
      anonymousDonation: false,
    });
  });

  test('anonymous giving drops name, organization and recognition', async ({ page }) => {
    await stubImpact(page);
    const requests = await captureCheckout(page);
    await gotoAndWait(page, '/sponsor-seeds');

    await page.getByRole('radio', { name: /\$250/ }).check();
    await page.getByRole('radio', { name: 'A business or organization' }).check();
    await page.getByLabel('Organization name (optional)').fill('Acme');
    await page.getByLabel(/publicly thank me/).check();
    await page.getByLabel(/Give anonymously/).check();

    await expect(page.getByLabel('Organization name (optional)')).toHaveCount(0);
    await expect(page.getByLabel(/publicly thank me/)).toBeDisabled();
    await page.getByRole('button', { name: 'Continue to secure checkout' }).click();

    await expect(page.getByRole('alert')).toContainText('stubbed');
    expect(requests[0]).toMatchObject({ amountCents: 25000, anonymousDonation: true, publicRecognitionConsent: false });
    expect(requests[0]).not.toHaveProperty('organizationName');
    expect(requests[0]).not.toHaveProperty('donorName');
    expect(requests[0]).not.toHaveProperty('donorEmail');
  });

  test('is reachable from the donate and partners pages, which keep working', async ({ page }) => {
    await gotoAndWait(page, '/donate', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'One-time gift' })).toBeVisible();
    await page.getByRole('link', { name: 'Learn about sponsorships' }).click();
    await expect(page).toHaveURL(/\/sponsor-seeds$/);

    await gotoAndWait(page, '/partners');
    await expect(page.getByRole('heading', { level: 1, name: 'Partner with us' })).toBeVisible();
    await page.getByRole('link', { name: 'sponsor free seeds' }).click();
    await expect(page).toHaveURL(/\/sponsor-seeds$/);
  });
});

// The return page learns what kind of gift it was from the checkout status
// API, not from browser storage, which a different browser, a cleared
// session or a private window will not have.
test.describe('returning from a paid checkout', () => {
  async function stubStatus(page: Page, body: Record<string, unknown>) {
    await page.route('**/donations/checkout-session-status**', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'complete',
        paymentStatus: 'paid',
        customerEmail: 'sponsor@example.com',
        ...body,
      }),
    }));
  }

  test('a paid sponsorship with nothing stored in the browser does not promise a garden bee', async ({ page }) => {
    await stubStatus(page, { sessionId: 'cs_test_sponsor', donationKind: 'sponsorship', amountTotalCents: 25000 });
    await gotoAndWait(page, '/donate?session_id=cs_test_sponsor');

    const card = page.locator('.donate-status-card--success');
    await expect(card).toContainText('Thank you for sponsoring free seeds.');
    await expect(card).not.toContainText('permanent bee');
  });

  test('a paid ordinary donation still gets the garden bee copy', async ({ page }) => {
    await stubStatus(page, { sessionId: 'cs_test_standard', donationKind: 'standard', amountTotalCents: 2500 });
    await gotoAndWait(page, '/donate?session_id=cs_test_standard');

    const card = page.locator('.donate-status-card--success');
    await expect(card).toContainText('permanent bee');
    await expect(card).not.toContainText('sponsoring free seeds');
  });
});
