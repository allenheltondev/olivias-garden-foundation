import { extractAuthContext, requireAdmin } from './auth.mjs';

// Read-only bridge to the newsletter service's dashboard API. Sending and
// list management stay in the newsletter app; the admin console only shows
// who is on the list and how issues are performing.
//
// The dashboard API accepts the same tenant API key the public signup proxy
// uses (raw key in Authorization, no "Bearer " prefix); the key decides the
// tenant, so no tenant slug is needed here.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GROWTH_ISSUE_COUNT = 12;
const ENGAGEMENT_ISSUE_COUNT = 10;

function requiredEnvVar(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
}

function getConfig() {
  return {
    baseUrl: requiredEnvVar('NEWSLETTER_DASHBOARD_API_URL').replace(/\/+$/, ''),
    apiKey: requiredEnvVar('NEWSLETTER_API_KEY')
  };
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toInteger(value) {
  const number = toNumber(value);
  return number === null ? null : Math.trunc(number);
}

function toText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export class NewsletterUpstreamError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'NewsletterUpstreamError';
    this.status = status;
  }
}

// The admin Lambda times out at 10s. Each upstream call gets a deadline that
// covers reading and parsing the body, and the overview keeps its two phases
// inside a total budget so it can still answer with the sections it has.
export const REQUEST_TIMEOUT_MS = 3500;
export const OVERVIEW_BUDGET_MS = 8000;
const MIN_HEALTH_TIMEOUT_MS = 500;

function upstreamFailure(reason, status = 502) {
  // Messages stay generic on purpose: they are logged and must never carry
  // request details such as a subscriber's email address.
  return new NewsletterUpstreamError(`Newsletter service request failed (${reason})`, status);
}

async function withDeadline(work, timeoutMs, controller) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(upstreamFailure('timeout', 504));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// `notFoundError` is only passed by the subscriber detail lookup, where a 404
// means "no such subscriber". Anywhere else a 404 means the route or base URL
// is wrong, which is an upstream failure like any other status.
async function newsletterGet(
  path,
  { correlationId, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS, notFoundError = null } = {}
) {
  const { baseUrl, apiKey } = getConfig();
  const controller = new AbortController();

  const work = (async () => {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          authorization: apiKey,
          ...(correlationId ? { 'x-correlation-id': correlationId } : {})
        }
      });
    } catch {
      throw upstreamFailure('network error');
    }

    if (response.status === 404 && notFoundError) {
      throw notFoundError;
    }

    if (!response.ok) {
      throw upstreamFailure(String(response.status));
    }

    try {
      return await response.json();
    } catch {
      throw upstreamFailure('invalid response');
    }
  })();
  // Keep a late rejection from the abandoned request from going unhandled.
  work.catch(() => {});

  return withDeadline(work, timeoutMs, controller);
}

// A 200 with the wrong shape is a broken contract, not empty data. These
// checks run before normalizing so a changed upstream response surfaces as
// unavailable (or a 502) instead of a list that silently reads as zero.
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function expectShape(valid) {
  return (payload) => {
    if (!valid(payload)) {
      throw upstreamFailure('unexpected response');
    }
    return payload;
  };
}

// Rows are checked too: a nonempty array of malformed rows would otherwise be
// filtered down to nothing during normalization and read as empty.
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isWholeNumber = (value) => Number.isInteger(value) && value >= 0;
const isEmail = (value) => typeof value === 'string' && value.trim() !== '';
const isIssueId = (value) => typeof value === 'string' && /^\d+$/.test(value);
const isCohort = (value) => isObject(value) && isWholeNumber(value.count) && isNumber(value.percentage);
const everyRow = (rows, valid) => Array.isArray(rows) && rows.every(valid);

const isSubscriberRow = (row) => isObject(row) && isEmail(row.email);
const isGrowthPoint = (row) => isObject(row) && isWholeNumber(row.issueNumber) && isWholeNumber(row.subscribers);
const isIssueRow = (row) => isObject(row) && isIssueId(row.id) && isObject(row.metrics);

export const expectSubscriberList = expectShape((p) => isObject(p) && everyRow(p.subscribers, isSubscriberRow));
export const expectSubscriberDetail = expectShape((p) => isSubscriberRow(p));
export const expectSubscriberCount = expectShape((p) => isObject(p) && isWholeNumber(p.totalSubscribers));
export const expectGrowth = expectShape((p) => isObject(p) && everyRow(p.points, isGrowthPoint));
export const expectEngagement = expectShape((p) => isObject(p) && everyRow(p.issues, isIssueRow));
export const expectHealth = expectShape(
  (p) => isObject(p) && (p.bootstrap === true || (
    isObject(p.cohorts)
    && isCohort(p.cohorts.highlyEngaged)
    && isCohort(p.cohorts.occasional)
    && isCohort(p.cohorts.dormant)
    && isWholeNumber(p.cohorts.total)
  ))
);

export function normalizeSubscriberSummary(raw) {
  const email = toText(raw?.email);
  if (!email) return null;
  return {
    email,
    firstName: toText(raw.firstName),
    lastName: toText(raw.lastName),
    addedAt: toText(raw.addedAt),
    engagementCount: toInteger(raw.engagementCount) ?? 0,
    lastEngagedIssue: toInteger(raw.lastEngagedIssue),
    suspectedBot: raw.suspectedBot === true
  };
}

export function normalizeSubscriberDetail(raw) {
  const summary = normalizeSubscriberSummary(raw);
  if (!summary) {
    throw new NewsletterUpstreamError('Newsletter subscriber not found', 404);
  }

  const interests = Object.entries(raw?.interestScores ?? {})
    .map(([topic, value]) => ({
      topic,
      score: toNumber(value?.score) ?? 0,
      lastScoredAt: toText(value?.lastScoredAt)
    }))
    .filter((interest) => interest.score > 0)
    .sort((a, b) => b.score - a.score);

  const recentActivity = (Array.isArray(raw?.recentActivity) ? raw.recentActivity : [])
    .filter((item) => item?.type === 'open' || item?.type === 'click')
    .map((item) => ({
      type: item.type,
      issue: toInteger(item.issue),
      at: toText(item.ts),
      url: item.type === 'click' ? toText(item.url) : null
    }));

  return {
    ...summary,
    timeZone: toText(raw?.timeZone),
    interests,
    recentActivity
  };
}

function byAddedAtDesc(a, b) {
  return (b.addedAt ?? '').localeCompare(a.addedAt ?? '');
}

export async function listNewsletterSubscribers(event, options = {}) {
  requireAdmin(extractAuthContext(event));
  const payload = expectSubscriberList(await newsletterGet('/subscribers', options));
  const subscribers = (Array.isArray(payload?.subscribers) ? payload.subscribers : [])
    .map(normalizeSubscriberSummary)
    .filter(Boolean)
    .sort(byAddedAtDesc);
  return { subscribers, total: subscribers.length };
}

export async function getNewsletterSubscriber(event, email, options = {}) {
  requireAdmin(extractAuthContext(event));
  const normalized = typeof email === 'string' ? email.trim() : '';
  if (!EMAIL_PATTERN.test(normalized)) {
    throw new Error('email must be a valid email address');
  }
  const payload = await newsletterGet(`/subscribers/${encodeURIComponent(normalized)}`, {
    ...options,
    notFoundError: new NewsletterUpstreamError('Newsletter subscriber not found', 404)
  });
  return normalizeSubscriberDetail(expectSubscriberDetail(payload));
}

export function normalizeGrowth(raw) {
  const points = (Array.isArray(raw?.points) ? raw.points : [])
    .map((point) => ({
      issueNumber: toInteger(point?.issueNumber),
      subscribers: toInteger(point?.subscribers),
      publishedAt: toText(point?.publishedAt)
    }))
    .filter((point) => point.issueNumber !== null && point.subscribers !== null)
    .sort((a, b) => a.issueNumber - b.issueNumber);

  const first = points[0];
  const last = points.at(-1);
  const netChange = first && last ? last.subscribers - first.subscribers : 0;

  return { points, netChange };
}

export function normalizeEngagement(raw) {
  const issues = (Array.isArray(raw?.issues) ? raw.issues : [])
    .map((issue) => ({
      issueNumber: toInteger(issue?.id),
      openRate: toNumber(issue?.metrics?.openRate) ?? 0,
      clickRate: toNumber(issue?.metrics?.clickRate) ?? 0,
      delivered: toInteger(issue?.metrics?.delivered) ?? 0,
      opens: toInteger(issue?.metrics?.opens) ?? 0,
      clicks: toInteger(issue?.metrics?.clicks) ?? 0,
      newSubscribers: toInteger(issue?.metrics?.subscribes) ?? 0
    }))
    .filter((issue) => issue.issueNumber !== null)
    .sort((a, b) => a.issueNumber - b.issueNumber);

  const aggregates = raw?.aggregates ?? {};
  return {
    issueCount: toInteger(aggregates.issueCount) ?? issues.length,
    avgOpenRate: toNumber(aggregates.avgOpenRate),
    avgClickRate: toNumber(aggregates.avgClickRate),
    totalDelivered: toInteger(aggregates.totalDelivered) ?? 0,
    issues
  };
}

export function normalizeHealth(raw) {
  if (raw?.bootstrap === true) {
    return { bootstrap: true };
  }
  const cohorts = raw?.cohorts;
  if (!cohorts) return null;
  const cohort = (value) => ({
    count: toInteger(value?.count) ?? 0,
    percentage: toNumber(value?.percentage) ?? 0
  });
  return {
    bootstrap: false,
    highlyEngaged: cohort(cohorts.highlyEngaged),
    occasional: cohort(cohorts.occasional),
    dormant: cohort(cohorts.dormant),
    total: toInteger(cohorts.total) ?? 0
  };
}

function latestIssueNumberFrom(growth, engagement) {
  const numbers = [
    ...(growth?.points ?? []).map((point) => point.issueNumber),
    ...(engagement?.issues ?? []).map((issue) => issue.issueNumber)
  ].filter((value) => Number.isInteger(value));
  return numbers.length ? Math.max(...numbers) : null;
}

function settledValue(result, section, unavailable, logger) {
  if (result.status === 'fulfilled') return result.value;
  // A missing config is not a partial outage: surface it as-is so the
  // console can say the integration isn't set up.
  if (result.reason instanceof Error && result.reason.message.includes('is not configured')) {
    throw result.reason;
  }
  unavailable.push(section);
  logger?.warn?.('Newsletter overview section unavailable', {
    section,
    error: result.reason instanceof NewsletterUpstreamError ? result.reason.message : 'Unexpected error'
  });
  return null;
}

/**
 * One call for the overview page: list size, growth per issue, recent issue
 * engagement, and audience health. Sections fail independently so one slow
 * or broken upstream endpoint does not blank the whole page; failed sections
 * come back null and are named in `unavailable`.
 */
export async function getNewsletterOverview(
  event,
  { logger, now = () => Date.now(), budgetMs = OVERVIEW_BUDGET_MS, ...options } = {}
) {
  requireAdmin(extractAuthContext(event));
  getConfig();

  const startedAt = now();
  const requestTimeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const unavailable = [];
  const [countResult, growthResult, engagementResult] = await Promise.allSettled([
    newsletterGet('/subscribers/count', { ...options, timeoutMs: requestTimeoutMs }).then(expectSubscriberCount),
    newsletterGet(`/subscribers/trends?issueCount=${GROWTH_ISSUE_COUNT}`, { ...options, timeoutMs: requestTimeoutMs }).then(expectGrowth),
    newsletterGet(`/issues/trends?issueCount=${ENGAGEMENT_ISSUE_COUNT}`, { ...options, timeoutMs: requestTimeoutMs }).then(expectEngagement)
  ]);

  const countPayload = settledValue(countResult, 'totalSubscribers', unavailable, logger);
  const growthPayload = settledValue(growthResult, 'growth', unavailable, logger);
  const engagementPayload = settledValue(engagementResult, 'engagement', unavailable, logger);

  const growth = growthPayload ? normalizeGrowth(growthPayload) : null;
  const engagement = engagementPayload ? normalizeEngagement(engagementPayload) : null;
  const latestIssueNumber = latestIssueNumberFrom(growth, engagement);

  let health = null;
  if (latestIssueNumber === null) {
    // No issue number to ask about. That only means "nothing sent yet" when
    // both issue queries answered; otherwise health is unknown, not empty.
    if (!growth || !engagement) {
      unavailable.push('health');
    }
  } else {
    const remainingMs = budgetMs - (now() - startedAt);
    const healthTimeoutMs = Math.min(requestTimeoutMs, remainingMs);
    if (healthTimeoutMs < Math.min(MIN_HEALTH_TIMEOUT_MS, requestTimeoutMs)) {
      unavailable.push('health');
      logger?.warn?.('Newsletter overview section unavailable', { section: 'health', error: 'Overview time budget spent' });
    } else {
      const [healthResult] = await Promise.allSettled([
        newsletterGet(`/subscribers/health?latestIssueNumber=${latestIssueNumber}`, { ...options, timeoutMs: healthTimeoutMs })
          .then(expectHealth)
      ]);
      const healthPayload = settledValue(healthResult, 'health', unavailable, logger);
      health = healthPayload ? normalizeHealth(healthPayload) : null;
    }
  }

  if (!countPayload && !growth && !engagement) {
    throw upstreamFailure('all sections unavailable');
  }

  return {
    totalSubscribers: toInteger(countPayload?.totalSubscribers),
    latestIssueNumber,
    growth,
    engagement,
    health,
    unavailable
  };
}
