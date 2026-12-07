/**
 * The acquisition channel a seed request came from, for aggregate reports
 * (#454). Read from the submissionContext the browser reported
 * (submission-context.mjs): referrer and UTM tags. Self-reported, so a
 * channel is a best reading, not proof.
 *
 * - `unknown`: nothing was recorded about where the visit came from (requests
 *   from before source capture, or a browser that sent none). Never guessed.
 * - `direct`: a source was recorded and it carries no referrer or UTM tags.
 * - `ai`: a referrer or utm_source on a known AI assistant's domain. Only
 *   confirmed referrals count; an AI visit that sent no referrer is direct.
 */

export const CHANNELS = ['ai', 'search', 'social', 'email', 'paid', 'referral', 'direct', 'unknown'];

const AI_DOMAINS = [
  'chatgpt.com', 'chat.openai.com', 'openai.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com',
  'bard.google.com', 'copilot.microsoft.com', 'meta.ai', 'poe.com', 'you.com', 'phind.com',
  'chat.deepseek.com', 'deepseek.com', 'chat.mistral.ai', 'grok.com'
];
const SEARCH_DOMAINS = [
  'google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'yahoo.com', 'ecosia.org', 'baidu.com',
  'yandex.com', 'yandex.ru', 'startpage.com', 'search.brave.com', 'qwant.com', 'naver.com'
];
const SOCIAL_DOMAINS = [
  'facebook.com', 'fb.com', 'instagram.com', 't.co', 'twitter.com', 'x.com', 'linkedin.com', 'lnkd.in',
  'pinterest.com', 'reddit.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'threads.net', 'bsky.app',
  'nextdoor.com', 'mastodon.social'
];
const PAID_MEDIUMS = new Set(['cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'paidsocial', 'paid_social', 'display', 'cpm', 'ad', 'ads']);
const EMAIL_MEDIUMS = new Set(['email', 'e-mail', 'newsletter']);
const SOCIAL_MEDIUMS = new Set(['social', 'social-network', 'social_network', 'social-media', 'sm']);

function hostOf(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.trim().toLowerCase();
  try {
    return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

// Search engines also run on country domains: google.co.uk, bing.de.
const SEARCH_COUNTRY_DOMAIN = /(^|\.)(google|bing|yahoo|yandex|ecosia|duckduckgo)\.[a-z]{2,3}(\.[a-z]{2})?$/;

function matches(host, domains) {
  if (!host) return false;
  if (domains === SEARCH_DOMAINS && SEARCH_COUNTRY_DOMAIN.test(host)) return true;
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function tokenMatches(source, domains) {
  // utm_source is often a bare name: "chatgpt", "facebook", "google".
  if (!source) return false;
  const value = source.trim().toLowerCase();
  if (matches(hostOf(value), domains)) return true;
  return domains.some((domain) => value === domain.split('.')[0]);
}

/** @param {object|null|undefined} context a seed request's submissionContext */
export function classifyChannel(context) {
  const referrer = context?.referrer;
  const utmSource = context?.utmSource?.toLowerCase();
  const utmMedium = context?.utmMedium?.toLowerCase();
  const recordedSource = Boolean(referrer || utmSource || utmMedium || context?.landingPage || context?.firstSeenAt
    || context?.submittedFrom);
  if (!recordedSource) return 'unknown';

  const host = hostOf(referrer);
  if (matches(host, AI_DOMAINS) || tokenMatches(utmSource, AI_DOMAINS)) return 'ai';
  if (utmMedium && PAID_MEDIUMS.has(utmMedium)) return 'paid';
  if ((utmMedium && EMAIL_MEDIUMS.has(utmMedium)) || /newsletter|mailchimp|email/.test(utmSource ?? '')) return 'email';
  if (matches(host, SOCIAL_DOMAINS) || tokenMatches(utmSource, SOCIAL_DOMAINS) || (utmMedium && SOCIAL_MEDIUMS.has(utmMedium))) {
    return 'social';
  }
  if (matches(host, SEARCH_DOMAINS) || tokenMatches(utmSource, SEARCH_DOMAINS) || utmMedium === 'organic') return 'search';
  if (host || utmSource || utmMedium) return 'referral';
  return 'direct';
}
