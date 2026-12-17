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
