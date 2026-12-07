/**
 * The acquisition channel a seed request came from, for aggregate reports
 * (#454). Read from the submissionContext the browser reported
 * (submission-context.mjs): referrer and UTM tags. Both are self-reported and
 * unverified, so a channel is a reading of what was reported, not proof.
 *
 * - `unknown`: nothing was recorded about where the visit came from (requests
 *   from before source capture, or a browser that sent none). Never guessed.
 * - `direct`: a source was recorded and it carries no referrer or UTM tags.
 * - `paid`: tagged as a paid campaign, whatever the source.
 * - `ai`: the reported referrer is on a known AI assistant's domain, or
 *   utm_source names one by its domain or an unambiguous product name
 *   (chatgpt, perplexity). Generic words (chat, meta, you) don't count. An AI
 *   visit that reported no referrer is direct.
 */

export const CHANNELS = ['ai', 'search', 'social', 'email', 'paid', 'referral', 'direct', 'unknown'];

const AI_DOMAINS = [
  'chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'gemini.google.com', 'bard.google.com',
  'copilot.microsoft.com', 'meta.ai', 'poe.com', 'you.com', 'phind.com', 'chat.deepseek.com', 'chat.mistral.ai',
  'grok.com'
];
// utm_source names that can only mean an AI assistant.
const AI_ALIASES = ['chatgpt', 'openai', 'perplexity', 'claude', 'gemini', 'copilot', 'deepseek', 'mistral', 'grok', 'phind'];

const SEARCH_DOMAINS = [
  'google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'yahoo.com', 'ecosia.org', 'baidu.com',
  'yandex.com', 'yandex.ru', 'startpage.com', 'search.brave.com', 'qwant.com', 'naver.com'
];
const SEARCH_ALIASES = ['google', 'bing', 'duckduckgo', 'ddg', 'yahoo', 'ecosia', 'baidu', 'yandex', 'brave', 'startpage', 'qwant'];

const SOCIAL_DOMAINS = [
  'facebook.com', 'fb.com', 'instagram.com', 't.co', 'twitter.com', 'x.com', 'linkedin.com', 'lnkd.in',
  'pinterest.com', 'reddit.com', 'tiktok.com', 'youtube.com', 'youtu.be', 'threads.net', 'bsky.app',
  'nextdoor.com', 'mastodon.social'
];
const SOCIAL_ALIASES = [
  'facebook', 'fb', 'meta', 'instagram', 'ig', 'twitter', 'x', 'linkedin', 'pinterest', 'reddit', 'tiktok',
  'youtube', 'threads', 'bluesky', 'bsky', 'nextdoor', 'mastodon'
];

const PAID_MEDIUMS = new Set(['cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'paidsocial', 'paid_social', 'paid-social', 'display', 'cpm', 'ad', 'ads']);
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

/** utm_source as a domain (chatgpt.com) or one of the category's exact names. */
function sourceMatches(source, domains, aliases) {
  if (!source) return false;
  const value = source.trim().toLowerCase();
  if (aliases.includes(value)) return true;
  return value.includes('.') && matches(hostOf(value), domains);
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
  if (utmMedium && PAID_MEDIUMS.has(utmMedium)) return 'paid';
  if (matches(host, AI_DOMAINS) || sourceMatches(utmSource, AI_DOMAINS, AI_ALIASES)) return 'ai';
  if ((utmMedium && EMAIL_MEDIUMS.has(utmMedium)) || /newsletter|mailchimp|email/.test(utmSource ?? '')) return 'email';
  if (matches(host, SOCIAL_DOMAINS) || sourceMatches(utmSource, SOCIAL_DOMAINS, SOCIAL_ALIASES)
    || (utmMedium && SOCIAL_MEDIUMS.has(utmMedium))) {
    return 'social';
  }
  if (matches(host, SEARCH_DOMAINS) || sourceMatches(utmSource, SEARCH_DOMAINS, SEARCH_ALIASES) || utmMedium === 'organic') {
    return 'search';
  }
  if (host || utmSource || utmMedium) return 'referral';
  return 'direct';
}
