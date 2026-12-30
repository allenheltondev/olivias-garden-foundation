const zone = 'America/Chicago';
const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
});
const hour = new Intl.DateTimeFormat('en-US', {
  timeZone: zone, hour: '2-digit', hourCycle: 'h23',
});

// At 06:00 UTC Chicago is either at midnight or 01:00. The offset
// at this instant is still the midnight offset on both DST change days.
function midnight(date: string) {
  const anchor = new Date(date + 'T06:00:00Z');
  anchor.setUTCHours(6 - Number(hour.format(anchor)));
  return anchor.toISOString();
}

export function accountingRange(days: number, now = new Date()) {
  const last = calendar.format(now);
  const shift = (delta: number) => {
    const day = new Date(last);
    day.setUTCDate(day.getUTCDate() + delta);
    return day.toISOString().slice(0, 10);
  };
  const first = shift(1 - days);
  return { first, last, from: midnight(first), to: midnight(shift(1)) };
}

export const RANGE_OPTIONS = [
  { id: 'this-year', label: 'This year' },
  { id: 'last-year', label: 'Last year' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: '12m', label: 'Last 12 months' },
] as const;

export type RangeId = (typeof RANGE_OPTIONS)[number]['id'];

/**
 * `first` and `last` are inclusive Central dates; `from` and `to` are the
 * matching instants, with `to` exclusive. Short ranges are reported by week and
 * everything else by month.
 */
export function namedRange(id: RangeId, now = new Date()) {
  const today = calendar.format(now);
  const year = Number(today.slice(0, 4));
  const shift = (date: string, days: number, years = 0) => {
    const day = new Date(date);
    day.setUTCDate(day.getUTCDate() + days);
    day.setUTCFullYear(day.getUTCFullYear() + years);
    return day.toISOString().slice(0, 10);
  };
  const [first, last] = {
    'this-year': [`${year}-01-01`, today],
    'last-year': [`${year - 1}-01-01`, `${year - 1}-12-31`],
    '30d': [shift(today, -29), today],
    '90d': [shift(today, -89), today],
    // A year back from tomorrow, so a leap day cannot skip March 1.
    '12m': [shift(shift(today, 1), 0, -1), today],
  }[id];
  const granularity: 'week' | 'month' = id === '30d' ? 'week' : 'month';
  return { first, last, from: midnight(first), to: midnight(shift(last, 1)), granularity };
}

/** The Central calendar date of an instant, as YYYY-MM-DD. */
export function centralDate(instant: string | Date) {
  return calendar.format(new Date(instant));
}
