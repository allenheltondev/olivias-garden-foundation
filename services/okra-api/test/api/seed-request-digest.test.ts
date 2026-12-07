import { describe, expect, it, vi } from 'vitest';
import { collectDigest, collectPaidDonations, digestWindow, runDigest } from '../../src/handlers/seed-request-digest.mjs';

const morning = '2026-12-07T15:02:00Z';
const window = {
  windowStart: '2026-12-06T22:00:00.000Z',
  windowEnd: '2026-12-07T15:00:00.000Z'
};

describe('seed request digest', () => {
  it('runs at 9 a.m. and 4 p.m. Central under either UTC offset', () => {
    expect(digestWindow(morning)).toEqual(window);
    expect(digestWindow('2026-12-07T22:02:00Z')?.windowStart).toBe(window.windowEnd);
    expect(digestWindow('2026-07-07T14:02:00Z')).toEqual({
      windowStart: '2026-07-06T21:00:00.000Z', windowEnd: '2026-07-07T14:00:00.000Z'
    });
    expect(digestWindow('2026-07-07T21:02:00Z')?.windowEnd).toBe('2026-07-07T21:00:00.000Z');
    expect(digestWindow('2026-07-07T15:02:00Z')).toBeNull();
    expect(digestWindow('2026-12-07T21:02:00Z')).toBeNull();
  });

  it('still joins adjacent windows across the daylight savings change', () => {
    expect(digestWindow('2026-11-01T15:02:00Z')).toEqual({
      windowStart: '2026-10-31T21:00:00.000Z', windowEnd: '2026-11-01T15:00:00.000Z'
    });
    expect(digestWindow('2026-03-08T14:02:00Z')?.windowStart).toBe('2026-03-07T22:00:00.000Z');
  });

  it('paginates, keeps exact boundaries, counts backlog and sends only hostnames', async () => {
    const client = { send: vi.fn()
      .mockResolvedValueOnce({
        Items: [
          { createdAt: '2026-12-05T00:00:00.000Z' },
          { createdAt: window.windowStart, submissionContext: { referrer: 'https://www.google.com/search?q=private' } },
          { createdAt: window.windowEnd, requestStatus: 'open' }
        ],
        LastEvaluatedKey: { requestId: 'page1' }
      })
      .mockResolvedValueOnce({
        Items: [
          { createdAt: '2026-12-07T01:00:00.000Z', requestStatus: 'done', submissionContext: { referrer: 'https://google.com/' } },
          { createdAt: '2026-12-07T02:00:00.000Z', requestStatus: 'cancelled', submissionContext: { referrer: 'bad url' } }
        ]
      }) };
    const digest = await collectDigest('requests', window, client);
    expect(client.send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ requestId: 'page1' });
    expect(digest).toEqual({ ...window, newRequests: 3, openBacklog: 3, unknownReferrer: 1, topReferrers: [{ host: 'google.com', count: 2 }] });
    expect(JSON.stringify(digest)).not.toContain('private');
  });

  it('queries only paid donations in the same half-open window and keeps currencies separate', async () => {
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      end: vi.fn().mockResolvedValue(undefined),
      query: vi.fn().mockResolvedValue({
        rows: [
          { currency: 'cad', count: '1', total_cents: '500' },
          { currency: 'usd', count: '2', total_cents: '1800' }
        ]
      })
    };
    const makeClient = vi.fn().mockResolvedValue(client);
    expect(await collectPaidDonations(window, makeClient)).toEqual([
      { currency: 'cad', count: 1, totalCents: 500 },
      { currency: 'usd', count: 2, totalCents: 1800 }
    ]);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringMatching(/payment_status = 'paid'\s+and paid_at >= \$1 and paid_at < \$2\s+group by lower\(currency\)/),
      [window.windowStart, window.windowEnd]
    );
    expect(client.end).toHaveBeenCalledOnce();
    client.query.mockRejectedValueOnce(new Error('database offline'));
    await expect(collectPaidDonations(window, makeClient)).rejects.toThrow('database offline');
    expect(client.end).toHaveBeenCalledTimes(2);
  });

  it('skips inactive ticks and publishes one aggregate event per active invocation', async () => {
    const documentClient = { send: vi.fn().mockResolvedValue({ Items: [] }) };
    const eventsClient = { send: vi.fn().mockResolvedValue({ FailedEntryCount: 0 }) };
    const loadDonations = vi.fn().mockResolvedValue([{ currency: 'usd', count: 1, totalCents: 300 }]);
    const deps = { tableName: 'requests', documentClient, eventsClient, loadDonations };
    await runDigest({ time: '2026-12-07T14:02:00Z' }, deps);
    expect(documentClient.send).not.toHaveBeenCalled();
    expect(loadDonations).not.toHaveBeenCalled();
    await runDigest({ time: morning }, deps);
    const entry = eventsClient.send.mock.calls[0][0].input.Entries[0];
    expect(entry['DetailType']).toBe('seed-request.digest');
    expect(loadDonations).toHaveBeenCalledWith(window);
    expect(JSON.parse(entry.Detail)).toEqual({
      ...window, occurredAt: window.windowEnd, newRequests: 0, openBacklog: 0, unknownReferrer: 0, topReferrers: [],
      paidDonations: [{ currency: 'usd', count: 1, totalCents: 300 }]
    });
    eventsClient.send.mockResolvedValueOnce({ FailedEntryCount: 1 });
    await expect(runDigest({ time: morning }, deps)).rejects.toThrow('EventBridge rejected');
  });

  it('still emits the seed digest when donation totals are unavailable', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const documentClient = { send: vi.fn().mockResolvedValue({ Items: [] }) };
      const eventsClient = { send: vi.fn().mockResolvedValue({ FailedEntryCount: 0 }) };
      const loadDonations = vi.fn().mockRejectedValue(new Error('database offline'));
      await runDigest({ time: morning }, { tableName: 'requests', documentClient, eventsClient, loadDonations });
      const detail = JSON.parse(eventsClient.send.mock.calls[0][0].input.Entries[0].Detail);
      expect(detail).toMatchObject({ newRequests: 0, paidDonations: null });
      expect(warn).toHaveBeenCalledWith('Paid donation totals unavailable for Slack digest', { windowEnd: window.windowEnd });
    } finally {
      warn.mockRestore();
    }
  });
});
