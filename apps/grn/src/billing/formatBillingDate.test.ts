import { describe, expect, it } from 'vitest';
import { formatBillingDate } from './formatBillingDate';

describe('formatBillingDate', () => {
  it('spells out the day', () => {
    // Midday UTC is the same calendar day in nearly every timezone.
    const formatted = formatBillingDate('2026-08-04T12:00:00+00:00');
    expect(formatted).toMatch(/\b4\b/);
    expect(formatted).toContain('2026');
  });

  it.each([null, undefined, '', 'soon'])('returns null without a usable date (%s)', (value) => {
    expect(formatBillingDate(value)).toBeNull();
  });
});
