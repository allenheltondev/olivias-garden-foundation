function truncate(text, limit) {
  if (typeof text !== 'string') return null;
  const normalized = text.trim();
  if (!normalized) return null;
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit - 3)}...`;
}

function escapeSlackMrkdwn(text) {
  if (typeof text !== 'string') return text;
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function formatCoordinate(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(5) : 'n/a';
}

function adminUrl(suffix) {
  const base = process.env.ADMIN_FRONTEND_URL?.trim();
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}${suffix}`;
}

function orgTypeLabel(type) {
  const map = {
    'community-garden': 'Community garden',
    'food-pantry': 'Food pantry or shelter',
    shelter: 'Shelter',
    school: 'School or youth program',
    'mutual-aid': 'Nonprofit or mutual aid',
    faith: 'Faith community',
    other: 'Other'
  };
  return map[type] ?? (type || 'Unspecified');
}

function formatMoney(amountCents, currency) {
  const amount = (Number(amountCents ?? 0) / 100).toFixed(2);
  return `${String(currency ?? 'usd').toUpperCase()} ${amount}`;
}

function renderOkraSubmissionCreated(detail) {
  const contributorName = escapeSlackMrkdwn(truncate(detail.contributorName, 120) ?? 'Anonymous contributor');
  const contributorEmail = escapeSlackMrkdwn(truncate(detail.contributorEmail, 160) ?? 'No email provided');
  const storyText = escapeSlackMrkdwn(truncate(detail.storyText, 1500) ?? 'No story provided.');
  const rawLocationText = escapeSlackMrkdwn(truncate(detail.rawLocationText, 300) ?? 'No location provided.');
  const reviewUrl = adminUrl(`/okra-queue?submission=${encodeURIComponent(detail.submissionId ?? '')}`);

  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: '*:pushpin: New okra submission awaiting review*' } },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Contributor*\n${contributorName}` },
        { type: 'mrkdwn', text: `*Email*\n${contributorEmail}` },
        { type: 'mrkdwn', text: `*Submitted*\n${detail.createdAt ?? 'Unknown'}` },
        { type: 'mrkdwn', text: `*Privacy*\n${detail.privacyMode ?? 'city'}` },
        { type: 'mrkdwn', text: `*Raw location*\n${rawLocationText}` },
        { type: 'mrkdwn', text: `*Coordinates*\n${formatCoordinate(detail.displayLat)}, ${formatCoordinate(detail.displayLng)}` }
      ]
    },
    { type: 'section', text: { type: 'mrkdwn', text: `*Story*\n${storyText}` } }
  ];

  if (Array.isArray(detail.photoUrls)) {
    for (const [index, url] of detail.photoUrls.entries()) {
      if (typeof url !== 'string' || !url.trim()) continue;
      blocks.push({ type: 'image', image_url: url, alt_text: `Okra submission photo ${index + 1}` });
    }
  }

  const photoCount = Array.isArray(detail.photoUrls) ? detail.photoUrls.length : 0;
  blocks.push({
    type: 'context',
    elements: [{ type: 'mrkdwn', text: `Submission ID: \`${detail.submissionId}\` - Photos included: ${photoCount}` }]
  });

  if (reviewUrl) {
    blocks.push({
      type: 'actions',
      elements: [{
        type: 'button',
        text: { type: 'plain_text', text: 'Open review queue', emoji: true },
        url: reviewUrl,
        style: 'primary'
      }]
    });
  }

  return {
    summary: `New okra submission from ${contributorName}`,
    slack: {
      text: `*:pushpin: New okra submission awaiting review*\nContributor: ${contributorName}`,
      blocks
    }
  };
}

function renderSeedRequestCreated(detail) {
  // Preserve the Activity event; operators work the request in the admin queue.
  return { summary: `New seed request from ${detail.name ?? 'unknown'}`, slack: null };
}

const seedDigestTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

function renderSeedRequestDigest(detail) {
  const { windowStart, windowEnd, newRequests, openBacklog, unknownReferrer } = detail;
  const start = Date.parse(windowStart);
  const end = Date.parse(windowEnd);
  const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !isCount(newRequests) || !isCount(openBacklog) || !isCount(unknownReferrer)) return null;

  const lines = [
    '*Okra seed request digest*',
    `${seedDigestTime.format(start)} to ${seedDigestTime.format(end)} Central`,
    `New requests: *${newRequests}* · Open backlog: *${openBacklog}*`
  ];
  const top = Array.isArray(detail.topReferrers) ? detail.topReferrers
    .filter((row) => isCount(row?.count) && typeof row?.host === 'string' &&
      row.host.length <= 253 && /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(row.host))
    .slice(0, 5) : [];
  if (top.length) lines.push('Top referrers: ' + top.map(({ host, count }) => `\`${host}\` (${count})`).join(', '));
  if (unknownReferrer) lines.push(`No referrer recorded: ${unknownReferrer}`);
  // Older in-flight digests can omit this field. Null means the database
  // was unavailable, while an empty array means there were no paid gifts.
  const donations = detail.paidDonations;
  if (donations !== undefined) {
    const count = Array.isArray(donations) ? donations.reduce((sum, row) => sum + (row?.count ?? 0), 0) : null;
    if (!Array.isArray(donations) || !isCount(count) || !donations.every((row) => isCount(row?.count) && row.count > 0 &&
      isCount(row.totalCents) && typeof row.currency === 'string' && /^[a-z]{3}$/.test(row.currency))) {
      lines.push('Paid donations: totals unavailable');
    } else if (count === 0) {
      lines.push('Paid donations: *0*');
    } else {
      const totals = donations.map(({ totalCents, currency }) => formatMoney(totalCents, currency)).join(' + ');
      lines.push(`Paid donations: *${count}* · *${totals}* gross`);
    }
  }
  const queueUrl = adminUrl('/seed-requests');
  if (queueUrl) lines.push(`<${queueUrl}|Open the seed request queue>`);
  return {
    summary: `Okra seed digest: ${newRequests} new, ${openBacklog} open`,
    slack: { text: lines.join('\n') }
  };
}

const BUDGET_BASIS_LABELS = {
  committed: 'committed expense (sent this month plus open requests)',
  projected: 'projected end-of-month expense'
};

function isCents(value) {
  return Number.isSafeInteger(value);
}

// Seed mailing budget threshold crossed (okra-api, #455). Amounts are
// estimates; the basis says which figure crossed the line.
function renderSeedBudgetThresholdCrossed(detail) {
  const percent = Number.isSafeInteger(detail.thresholdPercent) ? detail.thresholdPercent : '?';
  const month = typeof detail.budgetMonth === 'string' && /^\d{4}-\d{2}$/.test(detail.budgetMonth) ? detail.budgetMonth : 'this month';
  const basis = Array.isArray(detail.basis) ? detail.basis.filter((b) => b in BUDGET_BASIS_LABELS) : [];
  const money = (value) => (isCents(value) ? formatMoney(value, 'usd') : 'unknown');
  const lines = [
    `:warning: Seed mailing budget: ${percent}% threshold crossed for ${month}`,
    `Triggered by: ${basis.length ? basis.map((b) => BUDGET_BASIS_LABELS[b]).join(' and ') : 'unknown'}`,
    `Budget: ${money(detail.monthlyBudgetCents)} (threshold ${money(detail.thresholdCents)})`,
    `Committed: ${money(detail.committedCents)} · Projected end of month: ${money(detail.projectedEndOfMonthCents)} (projection)`,
    'Estimates, not accounting figures. Requests are not blocked and the waitlist is not changed automatically.'
  ];
  const reportUrl = adminUrl('/finance');
  if (reportUrl) lines.push(`<${reportUrl}|Open the fulfillment report>`);
  return {
    summary: `Seed mailing budget ${percent}% threshold crossed for ${month} (${basis.join(' + ') || 'unknown basis'})`,
    slack: { text: lines.join('\n') }
  };
}

function renderDonationCompleted(detail) {
  const payItForward = detail.kind === 'pay_it_forward';
  const sponsorship = detail.kind === 'sponsorship';
  const mode = detail.mode === 'recurring'
    ? 'Garden Club'
    : payItForward ? 'Pay it forward' : sponsorship ? 'Seed program sponsorship' : 'One-time';
  const amount = formatMoney(detail.amountCents, detail.currency);
  const lines = [':sunflower: New donation', `Mode: ${mode}`, `Amount: ${amount}`];
  if (payItForward) lines.push('Given right after a seed request.');
  if (sponsorship) {
    lines.push(`Sponsor type: ${detail.sponsorType === 'organization' ? 'Organization' : 'Individual'}`);
    if (detail.organizationName) lines.push(`Organization: ${detail.organizationName}`);
    // Staff-only: nothing is published from this flag; follow up before naming anyone.
    lines.push(detail.publicRecognitionConsent === true
      ? 'Public recognition: sponsor agreed. Confirm details with them before publishing.'
      : 'Public recognition: not requested. Do not publish.');
  }
  if (detail.anonymous) lines.push('Donor: Anonymous');
  if (detail.donorName) lines.push(`Donor: ${detail.donorName}`);
  if (detail.donorEmail) lines.push(`Email: ${detail.donorEmail}`);
  if (detail.dedicationName) lines.push(`Bee nameplate: ${detail.dedicationName}`);
  if (detail.tShirtPreference) lines.push(`T-shirt choice: ${detail.tShirtPreference}`);
  if (!sponsorship) lines.push('Gift includes a permanent acrylic bee placed in the garden.');

  const donor = detail.anonymous ? 'Anonymous donor' : (detail.donorName || detail.donorEmail || 'donor');
  return {
    summary: `${mode} donation: ${amount} (${donor})`,
    slack: { text: lines.join('\n') }
  };
}

function formatCancelDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function renderGardenClubCancellationScheduled(detail) {
  const donor = detail.donorEmail ?? 'unknown donor';
  const cancelDate = formatCancelDate(detail.cancelAt);
  const lines = [':calendar: Garden Club cancellation scheduled', `Donor: ${donor}`];
  if (cancelDate) lines.push(`Ends on: ${cancelDate}`);
  lines.push(`Subscription: ${detail.stripeSubscriptionId ?? 'unknown'}`);

  return {
    summary: `Garden Club cancellation scheduled for ${donor}${cancelDate ? ` (ends ${cancelDate})` : ''}`,
    slack: { text: lines.join('\n') }
  };
}

function renderGardenClubCancellationReverted(detail) {
  const donor = detail.donorEmail ?? 'unknown donor';
  const lines = [
    ':seedling: Garden Club cancellation reverted',
    `Donor: ${donor}`,
    `Subscription: ${detail.stripeSubscriptionId ?? 'unknown'}`
  ];

  return {
    summary: `Garden Club cancellation reverted for ${donor}`,
    slack: { text: lines.join('\n') }
  };
}

function renderGardenClubCanceled(detail) {
  const donor = detail.donorEmail ?? 'unknown donor';
  const lines = [
    ':wave: Garden Club ended',
    `Donor: ${donor}`,
    `Subscription: ${detail.stripeSubscriptionId ?? 'unknown'}`
  ];

  return {
    summary: `Garden Club ended for ${donor}`,
    slack: { text: lines.join('\n') }
  };
}

const SIGNUP_METHOD_LABELS = {
  email: ':email: Email & password',
  google: ':google: Google',
  facebook: ':facebook: Facebook',
  unknown: ':grey_question: Unknown'
};

function formatSignupMethod(method) {
  return SIGNUP_METHOD_LABELS[method] ?? SIGNUP_METHOD_LABELS.unknown;
}

function renderUserSignedUp(detail) {
  const env = process.env.FOUNDATION_ENVIRONMENT ?? 'unknown';
  const lines = [
    '*:boom: New foundation signup*',
    `Environment: ${env}`,
    `Signup method: ${formatSignupMethod(detail.signupMethod)}`,
    `Email: ${detail.email ?? 'missing'}`,
    `User ID: ${detail.userId}`,
    `Newsletter opt-in: ${detail.newsletterOptIn ? 'yes' : 'no'}`
  ];
  if (detail.fullName) lines.splice(2, 0, `Name: ${detail.fullName}`);

  const who = detail.fullName || detail.email || detail.userId;
  return {
    summary: `New signup: ${who}`,
    slack: { text: lines.join('\n') }
  };
}

function renderOrgInquiryReceived(detail) {
  const orgName = (detail.orgName ?? '').trim() || '(no organization name)';
  const lines = [
    ':seedling: New Good Roots org inquiry',
    `Organization: ${orgName} (${orgTypeLabel(detail.orgType)})`,
    `Contact: ${detail.contactName ?? 'unknown'} <${detail.email ?? 'unknown'}>`
  ];
  if (detail.phone) lines.push(`Phone: ${detail.phone}`);
  const location = [detail.city, detail.state].filter(Boolean).join(', ');
  if (location) lines.push(`Location: ${location}`);
  if (detail.message) lines.push('', detail.message);

  return {
    summary: `Good Roots inquiry from ${orgName}`,
    slack: { text: lines.join('\n') }
  };
}

function renderGeneralInquiryReceived(detail) {
  const contact = detail.contactName ?? 'unknown';
  const lines = [
    ':email: New website contact message',
    `Contact: ${contact} <${detail.email ?? 'unknown'}>`
  ];
  if (detail.referral) lines.push(`Referral: ${detail.referral}`);
  if (detail.message) lines.push('', detail.message);

  return {
    summary: `Website contact from ${contact}`,
    slack: { text: lines.join('\n') }
  };
}

function renderApiAccessRequested(detail) {
  const integration = truncate(detail.integrationName, 120) ?? '(unnamed integration)';
  const who = detail.userEmail ?? detail.userId ?? 'unknown grower';
  const lines = [
    ':key: New GRN API access request',
    `Integration: ${escapeSlackMrkdwn(integration)}`,
    `Requested by: ${escapeSlackMrkdwn(who)}${detail.tier ? ` (${detail.tier})` : ''}`
  ];

  const contact = truncate(detail.contactEmail, 320);
  if (contact) lines.push(`Contact: ${escapeSlackMrkdwn(contact)}`);

  const intendedUse = truncate(detail.intendedUse, 600);
  if (intendedUse) lines.push('', escapeSlackMrkdwn(intendedUse));

  const review = adminUrl('/api-access');
  if (review) lines.push('', `Review: ${review}`);

  return {
    summary: `GRN API access requested by ${who}`,
    slack: { text: lines.join('\n') }
  };
}

function renderApiAccessDecided(approved) {
  return (detail) => {
    const integration = truncate(detail.integrationName, 120) ?? '(unnamed integration)';
    const lines = [
      approved
        ? ':white_check_mark: GRN API access approved'
        : ':no_entry_sign: GRN API access denied',
      `Integration: ${escapeSlackMrkdwn(integration)}`
    ];

    const note = truncate(detail.decisionNote, 600);
    if (note) lines.push('', escapeSlackMrkdwn(note));

    if (approved) {
      // The key is claimed by the grower, so nobody should be waiting on a
      // secret to appear in this channel.
      lines.push('', 'The grower can now create their key from GRN settings.');
    }

    return {
      summary: `GRN API access ${approved ? 'approved' : 'denied'}: ${integration}`,
      slack: { text: lines.join('\n') }
    };
  };
}

const renderers = new Map([
  ['okra.submissions|submission.created', renderOkraSubmissionCreated],
  ['okra.seed-requests|seed-request.created', renderSeedRequestCreated],
  ['okra.seed-requests|seed-request.digest', renderSeedRequestDigest],
  ['okra.seed-requests|seed-budget.threshold-crossed', renderSeedBudgetThresholdCrossed],
  ['ogf.donations|donation.completed', renderDonationCompleted],
  ['ogf.donations|garden-club.cancellation_scheduled', renderGardenClubCancellationScheduled],
  ['ogf.donations|garden-club.cancellation_reverted', renderGardenClubCancellationReverted],
  ['ogf.donations|garden-club.canceled', renderGardenClubCanceled],
  ['ogf.signups|user.signed-up', renderUserSignedUp],
  ['ogf.contact|org-inquiry.received', renderOrgInquiryReceived],
  ['ogf.contact|general-inquiry.received', renderGeneralInquiryReceived],
  ['grn.api-access|api-access.requested', renderApiAccessRequested],
  ['grn.api-access|api-access.approved', renderApiAccessDecided(true)],
  ['grn.api-access|api-access.denied', renderApiAccessDecided(false)]
]);

export function renderEvent(source, detailType, detail, context = {}) {
  const renderer = renderers.get(`${source}|${detailType}`);
  if (!renderer) return null;
  return renderer(detail ?? {}, context);
}

export function isContactEvent(source) {
  return source === 'ogf.contact';
}
