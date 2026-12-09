import { useEffect, useState, type MouseEvent } from 'react';
import { webApiBase } from '../routes';

export type SiteAnnouncementContent = {
  message: string;
  linkUrl: string | null;
  linkLabel: string | null;
  updatedAt: string;
};

// The announcement is kept for the browser session, so moving around the site
// costs one request, not one per page. It is looked up again after this long,
// so a long visit still picks up a change made in the admin app.
const CACHE_KEY = 'ogf.siteAnnouncement.v1';
const DISMISSED_KEY = 'ogf.siteAnnouncement.dismissed';
export const ANNOUNCEMENT_REFRESH_MS = 10 * 60 * 1000;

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
    inFlight = fetch(`${webApiBase}/site-announcement`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`status ${response.status}`))))
      .then((data: { announcement?: unknown }) => {
        const announcement = isAnnouncement(data?.announcement) ? data.announcement : null;
        writeSession(CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), announcement }));
        return announcement;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

/** What a visitor closed: the message itself, so a changed message shows again. */
function dismissalKey(announcement: SiteAnnouncementContent): string {
  return JSON.stringify([announcement.message, announcement.linkUrl, announcement.linkLabel]);
}

function isSitePath(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//');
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

  // Looked up on the first page and again on navigation; the session cache
  // means that is a network request only once every refresh interval.
  useEffect(() => {
    let active = true;
    loadAnnouncement()
      .then((next) => {
        if (active) setAnnouncement(next);
      })
      .catch(() => {
        // Best effort: no banner if it can't be loaded.
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  if (!announcement || dismissed === dismissalKey(announcement)) {
    return null;
  }

  const { message, linkUrl, linkLabel } = announcement;

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!linkUrl || !isSitePath(linkUrl)) return;
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(linkUrl);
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
          {linkUrl && linkLabel ? (
            <>
              {' '}
              <a className="og-site-announcement__link" href={linkUrl} onClick={handleLinkClick}>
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
