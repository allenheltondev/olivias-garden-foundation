import { describe, expect, it, vi } from 'vitest';
import { collectDigest, digestWindow, runDigest } from '../../src/handlers/seed-request-digest.mjs';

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

  it('skips inactive ticks and publishes one aggregate event per active invocation', async () => {
    const documentClient = { send: vi.fn().mockResolvedValue({ Items: [] }) };
    const eventsClient = { send: vi.fn().mockResolvedValue({ FailedEntryCount: 0 }) };
    const deps = { tableName: 'requests', documentClient, eventsClient };
    await runDigest({ time: '2026-12-07T14:02:00Z' }, deps);
    expect(documentClient.send).not.toHaveBeenCalled();
    await runDigest({ time: morning }, deps);
    const entry = eventsClient.send.mock.calls[0][0].input.Entries[0];
    expect(entry['DetailType']).toBe('seed-request.digest');
    expect(JSON.parse(entry.Detail)).toEqual({
      ...window, occurredAt: window.windowEnd, newRequests: 0, openBacklog: 0, unknownReferrer: 0, topReferrers: []
    });
    eventsClient.send.mockResolvedValueOnce({ FailedEntryCount: 1 });
    await expect(runDigest({ time: morning }, deps)).rejects.toThrow('EventBridge rejected');
  });
});
