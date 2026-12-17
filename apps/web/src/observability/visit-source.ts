/**
 * Where a visit came from: the external page that sent the visitor here, the
 * page they landed on and any UTM tags on it. Captured once per browser tab
 * session on first load (first touch), so it survives in-app navigation to the
 * page where they finally submit a form.
 *
 * Only origins and paths are kept: a referrer's query string and fragment can
 * carry search terms or personal details, so they are dropped.
 */

export interface VisitSource {
  referrer?: string;
  landingPage?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  firstSeenAt: string;
}

export const VISIT_SOURCE_STORAGE_KEY = 'ogf.visitSource.v1';

const UTM_FIELDS = [
  ['utm_source', 'utmSource'],
  ['utm_medium', 'utmMedium'],
  ['utm_campaign', 'utmCampaign'],
  ['utm_term', 'utmTerm'],
  ['utm_content', 'utmContent'],
] as const;

const MAX_URL_LENGTH = 500;
const MAX_TAG_LENGTH = 200;

type SourceWindow = Pick<Window, 'location' | 'sessionStorage'> & { document: Pick<Document, 'referrer'> };

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** The referring page as origin + path, or undefined when it is this site or unknown. */
export function externalReferrer(referrer: string, currentHost: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const url = new URL(referrer);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.host === currentHost) return undefined;
    return clip(`${url.origin}${url.pathname === '/' ? '' : url.pathname}`, MAX_URL_LENGTH);
  } catch {
    return undefined;
  }
}

export function buildVisitSource(win: SourceWindow, now: Date = new Date()): VisitSource {
  const source: VisitSource = { firstSeenAt: now.toISOString() };
  const referrer = externalReferrer(win.document.referrer, win.location.host);
  if (referrer) source.referrer = referrer;
  source.landingPage = clip(win.location.pathname || '/', MAX_URL_LENGTH);

  const params = new URLSearchParams(win.location.search);
  for (const [param, field] of UTM_FIELDS) {
    const value = params.get(param)?.trim();
    if (value) source[field] = clip(value, MAX_TAG_LENGTH);
  }
  return source;
}

/** Record the first-touch source for this tab session. Later calls keep the first one. */
export function captureVisitSource(win: SourceWindow = window): void {
  try {
    if (win.sessionStorage.getItem(VISIT_SOURCE_STORAGE_KEY)) return;
    win.sessionStorage.setItem(VISIT_SOURCE_STORAGE_KEY, JSON.stringify(buildVisitSource(win)));
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); source is best-effort.
  }
}

export function getVisitSource(win: Pick<Window, 'sessionStorage'> = window): VisitSource | null {
  try {
    const raw = win.sessionStorage.getItem(VISIT_SOURCE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as VisitSource).firstSeenAt !== 'string') return null;
    return parsed as VisitSource;
  } catch {
    return null;
  }
}

/**
 * The UTM tags in a query string, as a query string ('' when there are none).
 * Page views report the canonical URL, which has no query string; appending
 * this lets analytics attribute a landing from a tagged link, such as the QR
 * code on the printed seed-mailing thank-you card (#490). Other parameters
 * (session ids, search terms) are left out.
 */
export function campaignQuery(search: string): string {
  const params = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const [param] of UTM_FIELDS) {
    const value = params.get(param)?.trim();
    if (value) kept.set(param, clip(value, MAX_TAG_LENGTH));
  }
  const query = kept.toString();
  return query ? `?${query}` : '';
}

/**
 * The first-touch campaign of this tab session as analytics event parameters,
 * so a donation started or completed later in the visit can still be credited
 * to the tagged link the visitor arrived from. Empty when nothing was tagged.
 */
export function campaignEventParams(source: VisitSource | null = getVisitSource()): Record<string, string> {
  const params: Record<string, string> = {};
  if (source?.utmSource) params.first_touch_source = source.utmSource;
  if (source?.utmMedium) params.first_touch_medium = source.utmMedium;
  if (source?.utmCampaign) params.first_touch_campaign = source.utmCampaign;
  return params;
}
