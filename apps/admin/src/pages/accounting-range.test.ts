import { expect, it } from 'vitest';
import { accountingRange } from './accounting-range';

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
