import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query } from './db.mjs';

export const MAX_MESSAGE_LENGTH = 280;
export const MAX_LINK_LABEL_LENGTH = 40;
export const MAX_LINK_URL_LENGTH = 500;

const EMPTY = {
  enabled: false,
  message: '',
  link_url: null,
  link_label: null,
  updated_by: null,
  updated_at: null
};

function mapRow(row) {
  if (!row) {
    return { ...EMPTY };
  }
  return {
    enabled: row.enabled === true,
    message: row.message ?? '',
    link_url: row.link_url ?? null,
    link_label: row.link_label ?? null,
    updated_by: row.updated_by ?? null,
    updated_at: row.updated_at ?? null
  };
}

/** The current announcement, or an empty, switched-off one if none was ever saved. */
export async function getSiteAnnouncement() {
  const result = await query(
    `select enabled, message, link_url, link_label, updated_by, updated_at
       from site_announcement
      where id = 1`
  );
  return mapRow(result.rows[0]);
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Stands in for the site while checking that a path stays on it.
const TRUSTED_ORIGIN = 'https://site.invalid';

// Control characters (tabs and newlines included) are refused outright:
// browsers drop them while parsing a URL, so "/\t/host" would reach the
// browser as "//host", another site.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;

/**
 * A link is either a path on the site ("/okra") or an https address. A path is
 * parsed against a trusted origin and must resolve to that origin; anything
 * else (javascript:, data:, http:, protocol-relative "//host" written out or
 * reached through dot segments, backslashes, control characters, credentials
 * in the address) is refused so the banner
 * can only send people somewhere safe.
 */
export function isAllowedLink(url) {
  if (typeof url !== 'string' || !url || CONTROL_CHARACTERS.test(url) || url.includes('\\') || url.startsWith('//')) {
    return false;
  }
  try {
    if (url.startsWith('/')) {
      const resolved = new URL(url, TRUSTED_ORIGIN);
      // Dot segments can normalize to a protocol-relative path ("/a/..//host"
      // becomes "//host"), which a browser would read as another site.
      return resolved.origin === TRUSTED_ORIGIN && !resolved.pathname.startsWith('//');
    }
    const external = new URL(url);
    return external.protocol === 'https:' && Boolean(external.hostname) && !external.username && !external.password;
  } catch {
    return false;
  }
}

export function validateSiteAnnouncementPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Request body is required');
  }
  if (typeof payload.enabled !== 'boolean') {
    throw new Error('announcement.enabled must be true or false');
  }

  const message = trimmed(payload.message);
  const linkUrl = trimmed(payload.link_url);
  const linkLabel = trimmed(payload.link_label);

  if (payload.enabled && !message) {
    throw new Error('announcement.message is required to show the announcement');
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`announcement.message must be at most ${MAX_MESSAGE_LENGTH} characters`);
  }
  if (linkUrl.length > MAX_LINK_URL_LENGTH) {
    throw new Error(`announcement.link_url must be at most ${MAX_LINK_URL_LENGTH} characters`);
  }
  if (linkUrl && !isAllowedLink(linkUrl)) {
    throw new Error('announcement.link_url must be a path on the site (starting with /) or an https:// address');
  }
  if (linkUrl && !linkLabel) {
    throw new Error('announcement.link_label is required when there is a link');
  }
  if (linkLabel && !linkUrl) {
    throw new Error('announcement.link_url is required when there is link text');
  }
  if (linkLabel.length > MAX_LINK_LABEL_LENGTH) {
    throw new Error(`announcement.link_label must be at most ${MAX_LINK_LABEL_LENGTH} characters`);
  }

  return {
    enabled: payload.enabled,
    message,
    linkUrl: linkUrl || null,
    linkLabel: linkLabel || null
  };
}

/**
 * Save the announcement. The admin edits the whole thing at once, so this is a
 * single upsert of the one row; saving the same values again is harmless.
 */
export async function saveSiteAnnouncement(event, payload) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);

  const announcement = validateSiteAnnouncementPayload(payload);

  const result = await query(
    `insert into site_announcement (id, enabled, message, link_url, link_label, updated_by, updated_at)
     values (1, $1, $2, $3, $4, $5, now())
     on conflict (id) do update
       set enabled = excluded.enabled,
           message = excluded.message,
           link_url = excluded.link_url,
           link_label = excluded.link_label,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at
     returning enabled, message, link_url, link_label, updated_by, updated_at`,
    [announcement.enabled, announcement.message, announcement.linkUrl, announcement.linkLabel, auth.userId]
  );
  return mapRow(result.rows[0]);
}
