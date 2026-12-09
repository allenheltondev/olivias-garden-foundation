/**
 * Calendar boundaries in an explicit IANA time zone (#455). The seed mailing
 * budget runs on calendar months in the budget's time zone, not UTC, so a
 * request made at 8pm Chicago time on the 31st belongs to that month.
 */

const DAY_MS = 86_400_000;
const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }));
  }
  return formatters.get(timeZone);
}

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone.trim() || timeZone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of `instant` in `timeZone`. */
export function zonedParts(instant, timeZone) {
  const parts = Object.fromEntries(
    formatter(timeZone).formatToParts(new Date(instant)).map((part) => [part.type, part.value])
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

function offsetMs(instantMs, timeZone) {
  const p = zonedParts(instantMs, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** The instant local midnight starts on year-month-day in `timeZone`. Month and day may overflow, as with Date.UTC. */
export function zonedMidnight(year, month, day, timeZone) {
  const guess = Date.UTC(year, month - 1, day);
  const first = offsetMs(guess, timeZone);
  let instant = guess - first;
  const second = offsetMs(instant, timeZone);
  if (second !== first) instant = guess - second;
  return new Date(instant);
}

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

/** YYYY-MM-DD of `instant` in `timeZone`. */
export function localDate(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** Parses YYYY-MM-DD as local midnight in `timeZone`; anything else as an absolute time. Null if invalid. */
export function parseZonedDate(value, timeZone) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (match) {
    const [, y, m, d] = match.map(Number);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return zonedMidnight(y, m, d, timeZone);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? null : parsed;
}

/**
 * The calendar month containing `instant` in `timeZone`:
 * { key: 'YYYY-MM', start, end (exclusive), totalDays }.
 */
export function monthPeriod(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  const start = zonedMidnight(p.year, p.month, 1, timeZone);
  const end = zonedMidnight(p.year, p.month + 1, 1, timeZone);
  const totalDays = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  return { key: `${pad(p.year, 4)}-${pad(p.month)}`, start, end, totalDays };
}

/**
 * The local start (as an ISO instant) of the day, ISO week (Monday) or month
 * containing `instant` in `timeZone`.
 */
export function zonedPeriodStart(instant, granularity, timeZone) {
  const p = zonedParts(instant, timeZone);
  if (granularity === 'month') return zonedMidnight(p.year, p.month, 1, timeZone).toISOString();
  if (granularity === 'week') {
    const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    return zonedMidnight(p.year, p.month, p.day - ((weekday + 6) % 7), timeZone).toISOString();
  }
  return zonedMidnight(p.year, p.month, p.day, timeZone).toISOString();
}

export { DAY_MS };
