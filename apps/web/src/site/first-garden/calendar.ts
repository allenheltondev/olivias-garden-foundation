import type crops from './crops.json';

export function shift(date: string, days: number) {
  const value = new Date(date + 'T00:00:00Z');
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function schedule(crop: (typeof crops)[number], frost: string, today: string) {
  const override = frost.length === 10;
  let year = Math.max(Number(today.slice(0, 4)), override ? Number(frost.slice(0, 4)) : 0);
  const windowFor = (y: number) => {
    const base = y + '-' + frost.slice(-5);
    return {
      start: shift(base, 7 * crop.startWeeksFromLastFrost),
      end: shift(base, 7 * crop.endWeeksFromLastFrost),
    };
  };
  let dates = windowFor(year);
  if (today > dates.end) dates = windowFor(++year);
  const harvest = crop.daysToHarvest && shift(dates.start, crop.daysToHarvest[0]);
  return { ...dates, harvest, year };
}
