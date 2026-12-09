import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderEvent, isContactEvent } from '../src/services/renderers.mjs';

describe('renderEvent', () => {
  const originalAdminUrl = process.env.ADMIN_FRONTEND_URL;
  const originalEnv = process.env.FOUNDATION_ENVIRONMENT;

  beforeEach(() => {
    process.env.ADMIN_FRONTEND_URL = 'https://admin.example.com';
    process.env.FOUNDATION_ENVIRONMENT = 'staging';
  });

  afterEach(() => {
    process.env.ADMIN_FRONTEND_URL = originalAdminUrl;
    process.env.FOUNDATION_ENVIRONMENT = originalEnv;
  });

  it('renders a seed budget alert with the basis that triggered it, labelled as estimates (#455)', () => {
    const result = renderEvent('okra.seed-requests', 'seed-budget.threshold-crossed', {
      alertId: '2026-12#090',
      budgetMonth: '2026-12',
      thresholdPercent: 90,
      thresholdCents: 9000,
      basis: ['projected'],
      monthlyBudgetCents: 10000,
      committedCents: 6200,
      projectedEndOfMonthCents: 9400
    });
    expect(result.summary).toBe('Seed mailing budget 90% threshold crossed for 2026-12 (projected)');
    expect(result.slack.text).toContain('Triggered by: projected end-of-month expense');
    expect(result.slack.text).toContain('Budget: USD 100.00 (threshold USD 90.00)');
    expect(result.slack.text).toContain('Projected end of month: USD 94.00 (projection)');
    expect(result.slack.text).toContain('not blocked');
    expect(result.slack.text).toContain('https://admin.example.com/finance');
  });

  it('names both bases when committed and projected expense cross together', () => {
    const result = renderEvent('okra.seed-requests', 'seed-budget.threshold-crossed', {
      thresholdPercent: 100, budgetMonth: '2026-12', basis: ['committed', 'projected', '<script>']
    });
    expect(result.slack.text).toContain('committed expense (sent this month plus open requests) and projected end-of-month expense');
    expect(result.slack.text).not.toContain('<script>');
  });

  it('returns null for unregistered (source, detailType) pairs', () => {
    expect(renderEvent('okra.submissions', 'submission.edit_submitted', {})).toBeNull();
    expect(renderEvent('something.else', 'whatever', {})).toBeNull();
  });

  it('renders an okra submission with photos and a deep-link review button', () => {
    const result = renderEvent('okra.submissions', 'submission.created', {
      submissionId: 'sub-1',
      contributorName: 'Olivia',
      contributorEmail: 'olivia@example.com',
      storyText: 'A short okra story.',
      rawLocationText: 'Austin, TX',
      privacyMode: 'city',
      displayLat: 30.27,
      displayLng: -97.74,
      photoUrls: ['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg']
    });

    expect(result.summary).toBe('New okra submission from Olivia');
    expect(result.slack.text).toContain('New okra submission');
    expect(result.slack.blocks.some((b) => b.type === 'image' && b.image_url === 'https://cdn.example.com/p1.jpg')).toBe(true);
    const button = result.slack.blocks.find((b) => b.type === 'actions');
    expect(button.elements[0].url).toBe('https://admin.example.com/okra-queue?submission=sub-1');
  });

  it('omits the review button when no admin frontend URL is configured', () => {
    delete process.env.ADMIN_FRONTEND_URL;
    const result = renderEvent('okra.submissions', 'submission.created', { submissionId: 'sub-2' });
    expect(result.slack.blocks.some((b) => b.type === 'actions')).toBe(false);
  });

  it('keeps individual requests in Activity without a Slack payload', () => {
    const result = renderEvent('okra.seed-requests', 'seed-request.created', {
      name: 'Olivia', email: 'olivia@example.com'
    });

    expect(result).toEqual({ summary: 'New seed request from Olivia', slack: null });
  });

  it('renders aggregate-only digest counts, safe referrers, and the admin link', () => {
    const result = renderEvent('okra.seed-requests', 'seed-request.digest', {
      windowStart: '2026-12-07T15:00:00.000Z',
      windowEnd: '2026-12-07T22:00:00.000Z',
      newRequests: 7,
      openBacklog: 19,
      unknownReferrer: 2,
      topReferrers: [{ host: 'google.com', count: 5 }, { host: '<!channel>', count: 2 }],
      email: 'private@example.com'
    });

    expect(result.slack.text).toContain('New requests: *7* · Open backlog: *19*');
    expect(result.slack.text).toContain('google.com');
    expect(result.slack.text).toContain('No referrer recorded: 2');
    expect(result.slack.text).toContain('<https://admin.example.com/seed-requests|Open the seed request queue>');
    expect(result.slack.text).not.toContain('<!channel>');
    expect(result.slack.text).not.toContain('private@example.com');
    expect(renderEvent('okra.seed-requests', 'seed-request.digest', {})).toBeNull();
  });

  it('adds only donation aggregates and distinguishes zero from unavailable', () => {
    const seedStats = {
      windowStart: '2026-12-07T15:00:00.000Z', windowEnd: '2026-12-07T22:00:00.000Z',
      newRequests: 0, openBacklog: 0, unknownReferrer: 0
    };
    const digest = (paidDonations) => renderEvent('okra.seed-requests', 'seed-request.digest', {
      ...seedStats, paidDonations
    }).slack.text;

    expect(digest(undefined)).not.toContain('Paid donations:');
    expect(digest([])).toContain('Paid donations: *0*');
    expect(digest(null)).toContain('Paid donations: totals unavailable');
    expect(digest([{ currency: '<!channel>', count: 1, totalCents: 100 }])).toContain('totals unavailable');
    const text = digest([
      { currency: 'cad', count: 1, totalCents: 500 },
      { currency: 'usd', count: 2, totalCents: 1800, donorEmail: 'private@example.com' }
    ]);
    expect(text).toContain('Paid donations: *3* · *CAD 5.00 + USD 18.00* gross');
    expect(text).not.toContain('private@example.com');
  });

  it('renders donations with mode-specific labels and money formatting', () => {
    const oneTime = renderEvent('ogf.donations', 'donation.completed', {
      mode: 'one_time',
      amountCents: 5000,
      currency: 'usd',
      donorName: 'Olivia Donor',
      donorEmail: 'donor@example.com'
    });
    expect(oneTime.summary).toBe('One-time donation: USD 50.00 (Olivia Donor)');
    expect(oneTime.slack.text).toContain('Mode: One-time');
    expect(oneTime.slack.text).toContain('Amount: USD 50.00');

    const recurring = renderEvent('ogf.donations', 'donation.completed', {
      mode: 'recurring',
      amountCents: 1500,
      currency: 'usd'
    });
    expect(recurring.summary).toBe('Garden Club donation: USD 15.00 (donor)');
    expect(recurring.slack.text).toContain('Mode: Garden Club');
  });

  it('marks anonymous donations and skips donor identifiers', () => {
    const result = renderEvent('ogf.donations', 'donation.completed', {
      mode: 'one_time',
      amountCents: 2500,
      currency: 'usd',
      anonymous: true,
      dedicationName: 'Anonymous donor'
    });
    expect(result.summary).toBe('One-time donation: USD 25.00 (Anonymous donor)');
    expect(result.slack.text).toContain('Donor: Anonymous');
    expect(result.slack.text).not.toContain('Email:');
    expect(result.slack.text).toContain('Bee nameplate: Anonymous donor');
  });

  it('labels seed program sponsorships and flags recognition consent without a bee', () => {
    const base = {
      mode: 'one_time', kind: 'sponsorship', sponsorType: 'organization', organizationName: 'Acme Feed',
      amountCents: 25000, currency: 'usd', donorName: 'Sam Sponsor'
    };
    const granted = renderEvent('ogf.donations', 'donation.completed', { ...base, publicRecognitionConsent: true });
    expect(granted.summary).toBe('Seed program sponsorship donation: USD 250.00 (Sam Sponsor)');
    expect(granted.slack.text).toContain('Organization: Acme Feed');
    expect(granted.slack.text).toContain('Public recognition: sponsor agreed');
    expect(granted.slack.text).not.toContain('acrylic bee');

    const silent = renderEvent('ogf.donations', 'donation.completed', { ...base, anonymous: true, donorName: null, organizationName: null, publicRecognitionConsent: false });
    expect(silent.slack.text).toContain('Donor: Anonymous');
    expect(silent.slack.text).toContain('Public recognition: not requested. Do not publish.');
  });

  it('labels pay-it-forward gifts made after a seed request', () => {
    const result = renderEvent('ogf.donations', 'donation.completed', {
      mode: 'one_time',
      kind: 'pay_it_forward',
      amountCents: 300,
      currency: 'usd',
      donorName: 'Pat Grower',
      dedicationName: 'Pat'
    });
    expect(result.summary).toBe('Pay it forward donation: USD 3.00 (Pat Grower)');
    expect(result.slack.text).toContain('Given right after a seed request.');
    expect(result.slack.text).toContain('Bee nameplate: Pat');
  });

  it('renders signups using the consumer FOUNDATION_ENVIRONMENT', () => {
    const result = renderEvent('ogf.signups', 'user.signed-up', {
      userId: 'user-1',
      email: 'new@example.com',
      fullName: 'New User',
      newsletterOptIn: true,
      signupMethod: 'email'
    });
    expect(result.summary).toBe('New signup: New User');
    expect(result.slack.text).toContain('Environment: staging');
    expect(result.slack.text).toContain('Name: New User');
    expect(result.slack.text).toContain('Newsletter opt-in: yes');
    expect(result.slack.text).toContain('Signup method: :email: Email & password');
  });

  it('labels Google signups in the slack notification', () => {
    const result = renderEvent('ogf.signups', 'user.signed-up', {
      userId: 'user-2',
      email: 'g@example.com',
      signupMethod: 'google'
    });
    expect(result.slack.text).toContain('Signup method: :google: Google');
  });

  it('labels Facebook signups in the slack notification', () => {
    const result = renderEvent('ogf.signups', 'user.signed-up', {
      userId: 'user-3',
      email: 'f@example.com',
      signupMethod: 'facebook'
    });
    expect(result.slack.text).toContain('Signup method: :facebook: Facebook');
  });

  it('falls back to an unknown signup method label when missing', () => {
    const result = renderEvent('ogf.signups', 'user.signed-up', {
      userId: 'user-4',
      email: 'u@example.com'
    });
    expect(result.slack.text).toContain('Signup method: :grey_question: Unknown');
  });

  it('renders Good Roots org inquiries with org-type label and optional fields', () => {
    const result = renderEvent('ogf.contact', 'org-inquiry.received', {
      orgName: 'Harvest House',
      orgType: 'community-garden',
      contactName: 'Jordan Rivers',
      email: 'jordan@harvesthouse.org',
      city: 'McKinney',
      state: 'TX',
      message: 'We feed 200 families a week.'
    });

    expect(result.summary).toBe('Good Roots inquiry from Harvest House');
    expect(result.slack.text).toContain('Organization: Harvest House (Community garden)');
    expect(result.slack.text).toContain('Location: McKinney, TX');
    expect(result.slack.text).toContain('We feed 200 families a week.');
  });

  it('falls back to a placeholder org name and omits empty location', () => {
    const result = renderEvent('ogf.contact', 'org-inquiry.received', {
      contactName: 'Jordan',
      email: 'jordan@example.com'
    });
    expect(result.summary).toContain('(no organization name)');
    expect(result.slack.text).not.toContain('Location:');
  });

  it('renders general contact inquiries with message details', () => {
    const result = renderEvent('ogf.contact', 'general-inquiry.received', {
      contactName: 'Casey Green',
      email: 'casey@example.com',
      message: 'I would like to volunteer.',
      referral: 'Instagram'
    });

    expect(result.summary).toBe('Website contact from Casey Green');
    expect(result.slack.text).toContain('Contact: Casey Green <casey@example.com>');
    expect(result.slack.text).toContain('Referral: Instagram');
    expect(result.slack.text).toContain('I would like to volunteer.');
  });

  it('renders Garden Club cancellation_scheduled with formatted end date', () => {
    const result = renderEvent('ogf.donations', 'garden-club.cancellation_scheduled', {
      donorEmail: 'donor@example.com',
      stripeSubscriptionId: 'sub_123',
      cancelAt: '2027-05-15T00:00:00.000Z'
    });
    expect(result.summary).toBe('Garden Club cancellation scheduled for donor@example.com (ends May 14, 2027)');
    expect(result.slack.text).toContain('Donor: donor@example.com');
    expect(result.slack.text).toContain('Ends on: May 14, 2027');
  });

  it('renders Garden Club cancellation_reverted', () => {
    const result = renderEvent('ogf.donations', 'garden-club.cancellation_reverted', {
      donorEmail: 'donor@example.com',
      stripeSubscriptionId: 'sub_123'
    });
    expect(result.summary).toBe('Garden Club cancellation reverted for donor@example.com');
    expect(result.slack.text).toContain('Subscription: sub_123');
  });

  it('renders Garden Club canceled', () => {
    const result = renderEvent('ogf.donations', 'garden-club.canceled', {
      donorEmail: 'donor@example.com',
      stripeSubscriptionId: 'sub_123'
    });
    expect(result.summary).toBe('Garden Club ended for donor@example.com');
    expect(result.slack.text).toContain('Garden Club ended');
  });

  it('renders a GRN API access request with a link into the admin queue', () => {
    const result = renderEvent('grn.api-access', 'api-access.requested', {
      requestId: 'req-1',
      userId: 'user-1',
      userEmail: 'ada@example.com',
      tier: 'free',
      integrationName: 'Harvest Sync',
      intendedUse: 'Mirror my harvest log into a spreadsheet',
      contactEmail: 'dev@example.com'
    });

    expect(result.summary).toBe('GRN API access requested by ada@example.com');
    expect(result.slack.text).toContain('New GRN API access request');
    expect(result.slack.text).toContain('Harvest Sync');
    expect(result.slack.text).toContain('ada@example.com (free)');
    expect(result.slack.text).toContain('Contact: dev@example.com');
    expect(result.slack.text).toContain('https://admin.example.com/api-access');
  });

  it('escapes grower-supplied text in an access request', () => {
    const result = renderEvent('grn.api-access', 'api-access.requested', {
      integrationName: '<script>alert(1)</script>',
      userEmail: 'ada@example.com'
    });

    expect(result.slack.text).toContain('&lt;script&gt;');
    expect(result.slack.text).not.toContain('<script>');
  });

  it('says the grower claims the key when access is approved', () => {
    const result = renderEvent('grn.api-access', 'api-access.approved', {
      integrationName: 'Harvest Sync',
      decisionNote: 'Looks legitimate'
    });

    expect(result.summary).toBe('GRN API access approved: Harvest Sync');
    expect(result.slack.text).toContain('approved');
    expect(result.slack.text).toContain('Looks legitimate');
    expect(result.slack.text).toContain('create their key from GRN settings');
  });

  it('renders a denial without inviting a key to be created', () => {
    const result = renderEvent('grn.api-access', 'api-access.denied', {
      integrationName: 'Scraper 9000',
      decisionNote: 'No stated use'
    });

    expect(result.summary).toBe('GRN API access denied: Scraper 9000');
    expect(result.slack.text).toContain('denied');
    expect(result.slack.text).not.toContain('create their key');
  });

});

describe('isContactEvent', () => {
  it('only returns true for ogf.contact', () => {
    expect(isContactEvent('ogf.contact')).toBe(true);
    expect(isContactEvent('ogf.signups')).toBe(false);
  });
});
