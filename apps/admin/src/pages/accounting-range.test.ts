import { expect, it } from 'vitest';
import { accountingRange, centralDate, namedRange } from './accounting-range';

it('keeps the previous Central date until midnight even after UTC rollover', () => {
  expect(accountingRange(30, new Date('2026-07-01T04:59:59Z'))).toEqual({
    first: '2026-06-01', last: '2026-06-30',
    from: '2026-06-01T05:00:00.000Z', to: '2026-07-01T05:00:00.000Z',
  });
  expect(accountingRange(30, new Date('2026-07-01T05:00:00Z')).last).toBe('2026-07-01');
});

it('uses both midnight offsets on short and long Central days', () => {
  expect(accountingRange(1, new Date('2026-03-08T12:00Z'))).toMatchObject({
    from: '2026-03-08T06:00:00.000Z', to: '2026-03-09T05:00:00.000Z',
  });
  expect(accountingRange(1, new Date('2026-11-01T12:00Z'))).toMatchObject({
    from: '2026-11-01T05:00:00.000Z', to: '2026-11-02T06:00:00.000Z',
  });
});

it('gives calendar years and rolling ranges by the Central date', () => {
  // Still December 31, 2026 in Central time.
  const now = new Date('2027-01-01T05:59:59Z');
  expect(namedRange('this-year', now)).toEqual({
    first: '2026-01-01', last: '2026-12-31', granularity: 'month',
    from: '2026-01-01T06:00:00.000Z', to: '2027-01-01T06:00:00.000Z',
  });
  expect(namedRange('last-year', now)).toEqual({
    first: '2025-01-01', last: '2025-12-31', granularity: 'month',
    from: '2025-01-01T06:00:00.000Z', to: '2026-01-01T06:00:00.000Z',
  });
  expect(namedRange('30d', now)).toMatchObject({ first: '2026-12-02', last: '2026-12-31', granularity: 'week' });
  expect(namedRange('90d', now)).toMatchObject({ first: '2026-10-03', granularity: 'month' });
  expect(namedRange('12m', now)).toMatchObject({ first: '2026-01-01', granularity: 'month' });
  expect(namedRange('this-year', new Date('2027-01-01T06:00:00Z'))).toMatchObject({ first: '2027-01-01', last: '2027-01-01' });
});

it('does not lose a day of the last 12 months around a leap day', () => {
  expect(namedRange('12m', new Date('2028-02-29T18:00:00Z')).first).toBe('2027-03-01');
  expect(namedRange('12m', new Date('2028-03-01T18:00:00Z')).first).toBe('2027-03-02');
});

it('dates an instant in Central time', () => {
  expect(centralDate('2026-07-01T04:59:00Z')).toBe('2026-06-30');
});
