import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { webApiBase } from '../routes';

export type SiteAnnouncementContent = {
  message: string;
  linkUrl: string | null;
  linkLabel: string | null;
  updatedAt: string;
};

// The announcement is kept for the browser session, so moving around the site
// costs one request, not one per page. It is looked up again after this long,
// so a long visit still picks up a change made in the admin app, even on a page
// that is left open.
const CACHE_KEY = 'ogf.siteAnnouncement.v1';
const DISMISSED_KEY = 'ogf.siteAnnouncement.dismissed';
export const ANNOUNCEMENT_REFRESH_MS = 10 * 60 * 1000;
// After a failed lookup, try again sooner than the normal refresh.
const RETRY_AFTER_FAILURE_MS = 60 * 1000;
// How long one lookup may take before it counts as failed.
export const ANNOUNCEMENT_FETCH_TIMEOUT_MS = 8 * 1000;

type CacheEntry = { fetchedAt: number; announcement: SiteAnnouncementContent | null };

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

function readCache(now: number): CacheEntry | null {
  const raw = readSession(CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CacheEntry;
    if (typeof parsed?.fetchedAt !== 'number' || now - parsed.fetchedAt >= ANNOUNCEMENT_REFRESH_MS || now < parsed.fetchedAt) {
      return null;
    }
    return { fetchedAt: parsed.fetchedAt, announcement: isAnnouncement(parsed.announcement) ? parsed.announcement : null };
  } catch {
    return null;
  }
}

let inFlight: Promise<SiteAnnouncementContent | null> | null = null;

async function loadAnnouncement(): Promise<SiteAnnouncementContent | null> {
  const cached = readCache(Date.now());
  if (cached) return cached.announcement;

  if (!inFlight) {
    // A lookup that stalls is given up on, so it fails like any other error:
    // the old banner goes, the shared request is released and a retry follows.
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), ANNOUNCEMENT_FETCH_TIMEOUT_MS);
    inFlight = fetch(`${webApiBase}/site-announcement`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`status ${response.status}`))))
      .then((data: { announcement?: unknown }) => {
        const announcement = isAnnouncement(data?.announcement) ? data.announcement : null;
        writeSession(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), announcement }));
        return announcement;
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

/** When the session copy goes stale, or null if there is no usable copy. */
function staleAt(): number | null {
  const cached = readCache(Date.now());
  return cached ? cached.fetchedAt + ANNOUNCEMENT_REFRESH_MS : null;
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
 * the header on every page. Shows nothing while loading, when there is none,
 * when the API cannot be reached, or once the visitor has closed it.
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
  const refreshRef = useRef<() => void>(() => {});

  // One refresh routine for the life of the banner. Each run supersedes the one
  // before (a later answer always wins), shows nothing if the lookup fails, and
  // schedules the next look for when the session copy goes stale, so a page
  // left open still picks up a change. Requests are shared through
  // loadAnnouncement and the session copy, so this rarely touches the network.
  useEffect(() => {
    let disposed = false;
    let latest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = (delayMs: number) => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        // A hidden tab waits: the visibility handler looks again when it is shown.
        if (document.visibilityState === 'hidden') return;
        refresh();
      }, Math.max(1000, delayMs));
    };

    const refresh = () => {
      const run = ++latest;
      loadAnnouncement().then(
        (next) => {
          if (disposed || run !== latest) return;
          setAnnouncement(next);
          const at = staleAt();
          schedule(at === null ? ANNOUNCEMENT_REFRESH_MS : at - Date.now());
        },
        () => {
          if (disposed || run !== latest) return;
          // Best effort: no banner if it can't be loaded, rather than an old one.
          setAnnouncement(null);
          schedule(RETRY_AFTER_FAILURE_MS);
        },
      );
    };

    const refreshIfStale = () => {
      if (document.visibilityState === 'hidden') return;
      const at = staleAt();
      if (at === null || at <= Date.now()) refresh();
    };

    refreshRef.current = refreshIfStale;
    refresh();
    document.addEventListener('visibilitychange', refreshIfStale);
    window.addEventListener('focus', refreshIfStale);

    return () => {
      disposed = true;
      refreshRef.current = () => {};
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshIfStale);
      window.removeEventListener('focus', refreshIfStale);
    };
  }, []);

  // Moving to another page looks again only if the session copy is stale.
  const firstPath = useRef(true);
  useEffect(() => {
    if (firstPath.current) {
      firstPath.current = false;
      return;
    }
    refreshRef.current();
  }, [pathname]);

  if (!announcement || dismissed === dismissalKey(announcement)) {
    return null;
  }

  const { message, linkUrl, linkLabel } = announcement;
  const link = linkUrl && linkLabel ? resolveAnnouncementLink(linkUrl, window.location.origin) : null;

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!link?.internal) return;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(link.href);
  };

  const handleDismiss = () => {
    const key = dismissalKey(announcement);
    writeSession(DISMISSED_KEY, key);
    setDismissed(key);
  };

  return (
    <section className="og-site-announcement" aria-label="Announcement">
      <div className="og-site-announcement__inner">
        <p className="og-site-announcement__message">
          {message}
          {link ? (
            <>
              {' '}
              <a className="og-site-announcement__link" href={link.href} onClick={handleLinkClick}>
                {linkLabel}
              </a>
            </>
          ) : null}
        </p>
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
