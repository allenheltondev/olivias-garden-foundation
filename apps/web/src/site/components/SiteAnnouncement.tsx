import { useWaitlist, waitlistNotice } from '../../okra/waitlist';
import { useEffect, useState, type MouseEvent } from 'react';
import { webApiBase } from '../routes';

export type SiteAnnouncementContent = {
  message: string;
  linkUrl: string | null;
  linkLabel: string | null;
  updatedAt: string;
};

const DISMISSED_KEY = 'ogf.siteAnnouncement.dismissed';
export const ANNOUNCEMENT_REFRESH_MS = 60 * 1000;
// How long one lookup may take before it counts as failed.
export const ANNOUNCEMENT_FETCH_TIMEOUT_MS = 8 * 1000;

function readSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Private windows can refuse storage; the banner still works, uncached.
  }
}

function isAnnouncement(value: unknown): value is SiteAnnouncementContent {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.message === 'string' && candidate.message.trim() !== '';
}

let inFlight: Promise<SiteAnnouncementContent | null> | null = null;

async function loadAnnouncement(): Promise<SiteAnnouncementContent | null> {
  if (!inFlight) {
    // A lookup that stalls is given up on, so it fails like any other error:
    // the old banner goes, the shared request is released and a retry follows.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), ANNOUNCEMENT_FETCH_TIMEOUT_MS);
    inFlight = fetch(`${webApiBase}/site-announcement`, { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`status ${response.status}`))))
      .then((data: { announcement?: unknown }) => {
        return isAnnouncement(data?.announcement) ? data.announcement : null;
      })
      .finally(() => {
        clearTimeout(deadline);
        inFlight = null;
      });
  }
  return inFlight;
}

/** What a visitor closed: the message itself, so a changed message shows again. */
function dismissalKey(announcement: SiteAnnouncementContent): string {
  return JSON.stringify([announcement.message, announcement.linkUrl, announcement.linkLabel]);
}

// Control characters (tabs and newlines included) are refused outright: browsers
// drop them while parsing a URL, so "/\t/host" would become "//host".
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

/**
 * Where the link may go, as checked here too (the admin API checks on save):
 * a path that resolves to this site, opened in the app, or an https address.
 * Anything else is not shown.
 */
export function resolveAnnouncementLink(url: string, origin: string): { href: string; internal: boolean } | null {
  if (!url || CONTROL_CHARACTERS.test(url) || url.includes('\\') || url.startsWith('//')) return null;
  try {
    if (url.startsWith('/')) {
      const resolved = new URL(url, origin);
      // Dot segments can normalize to a protocol-relative path ("/a/..//host"
      // becomes "//host"), which a browser would read as another site.
      if (resolved.origin !== origin || resolved.pathname.startsWith('//')) return null;
      return { href: `${resolved.pathname}${resolved.search}${resolved.hash}`, internal: true };
    }
    const external = new URL(url);
    if (external.protocol !== 'https:' || !external.hostname || external.username || external.password) return null;
    return { href: external.href, internal: false };
  } catch {
    return null;
  }
}

/**
 * The site-wide announcement set in the admin app (Impact page), shown under
 * the header on every page. The fulfillment notice can stand alone even
 * when the announcement is off or unavailable.
 */
export function SiteAnnouncement({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate: (path: string) => void;
}) {
  const [announcement, setAnnouncement] = useState<SiteAnnouncementContent | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => readSession(DISMISSED_KEY));

  const enabled = useWaitlist();
  useEffect(() => {
    let disposed = false;
    let latest = 0;
    let refreshedAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        // A hidden tab waits: the visibility handler looks again when it is shown.
        if (document.visibilityState === 'hidden') return;
        refresh();
      }, ANNOUNCEMENT_REFRESH_MS);
    };

    const refresh = () => {
      const run = ++latest;
      loadAnnouncement().then(
        (next) => {
          if (disposed || run !== latest) return;
          setAnnouncement(next);
          refreshedAt = Date.now();
          schedule();
        },
        () => {
          if (disposed || run !== latest) return;
          // Best effort: no banner if it can't be loaded, rather than an old one.
          setAnnouncement(null);
          schedule();
        },
      );
    };

    const refreshIfStale = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - refreshedAt >= ANNOUNCEMENT_REFRESH_MS) refresh();
    };

    refresh();
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);

    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
    };
  }, [pathname]);

  // A manually posted seed waitlist notice can outlive the switch.
  const seedAlert = announcement && /seed requests|mailed requests/i.test(announcement.message)
    && /2027 waitlist/i.test(announcement.message);
  const current = seedAlert && enabled === false ? null : announcement;
  const key = JSON.stringify([enabled === true, current && dismissalKey(current)]);
  if ((!current && !enabled) || dismissed === key) return null;

  const linkUrl = current?.linkUrl || '/okra/free-okra-seeds';
  const linkLabel = current?.linkLabel || 'Free okra seeds';
  const link = resolveAnnouncementLink(linkUrl, window.location.origin);

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!link?.internal) return;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(link.href);
  };

  const handleDismiss = () => {
    writeSession(DISMISSED_KEY, key);
    setDismissed(key);
  };

  return (
    <section className="og-site-announcement" aria-label="Announcement">
      <div className="og-site-announcement__inner">
        <div className="og-site-announcement__message">
          {enabled && <>{waitlistNotice}{' '}</>}
          {(!enabled || !seedAlert) && current?.message}
          {link ? (
            <>
              {' '}
              <a className="og-site-announcement__link" href={link.href} onClick={handleLinkClick}>
                {linkLabel}
              </a>
            </>
          ) : null}
          {enabled && seedAlert && current ? (
            <details>
              <summary>Foundation update</summary>
              {current.message}
            </details>
          ) : null}
        </div>
        <button
          type="button"
          className="og-site-announcement__dismiss"
          aria-label="Close announcement"
          onClick={handleDismiss}
        >
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <path d="M5.3 5.3a1 1 0 0 1 1.4 0L10 8.6l3.3-3.3a1 1 0 1 1 1.4 1.4L11.4 10l3.3 3.3a1 1 0 0 1-1.4 1.4L10 11.4l-3.3 3.3a1 1 0 0 1-1.4-1.4L8.6 10 5.3 6.7a1 1 0 0 1 0-1.4Z" fill="currentColor" />
          </svg>
        </button>
      </div>
    </section>
  );
}
