// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkMailBatch } from '../api';
import { SeedBatchesPage } from './SeedBatchesPage';

const session = { accessToken: 'token', email: null, displayName: null, isAdmin: true };

function batch(overrides: Partial<BulkMailBatch>): BulkMailBatch {
  return {
    id: 'b1', label: 'January', status: 'ready', packetsPrepared: 250, envelopesPrepared: 240, requestCount: 3,
    releaseRemaining: null, notes: null, includedTiers: ['ready', 'corrected'], targetCount: 3, shortfall: 0, sentCount: null,
    openedAt: '2026-12-20T12:00:00.000Z', readyAt: '2026-12-27T12:00:00.000Z', sentAt: null, cancelledAt: null, cancelReason: null,
    ...overrides,
  };
}
const counts = { open: 2, handled: 1, cancelled: 0, waitlisted: 0, leftBatch: 0 };
const person = (id: string, name: string) => ({ id, name, requestStatus: 'open', shippingAddress: { city: 'Waco', region: 'TX' } });

/** Replies by path and query, in order; the last one repeats. */
let replies: Record<string, { status?: number; body: object }[]>;
let requested: { path: string; auth: string }[];

beforeEach(() => {
  requested = [];
  vi.stubEnv('VITE_OKRA_ADMIN_API_URL', 'https://api.test/okra');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = url.replace('https://api.test/okra/requests/bulk-mail', '') || '/';
    requested.push({ path, auth: (init.headers as Record<string, string>).Authorization });
    const queue = replies[path];
    const { status = 200, body } = queue.length > 1 ? queue.shift()! : queue[0];
    return Response.json(body, { status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const list = (...data: BulkMailBatch[]) => ({ '/': [{ body: { data } }] });
const open = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));
const download = () => screen.queryByRole('button', { name: 'Download mailing list (CSV)' });

describe('mailing batches', () => {
  it('lists every batch with a readable status and its counts', async () => {
    replies = list(batch({}), batch({ id: 'b2', label: null, status: 'preparing', requestCount: 0 }));
    render(<SeedBatchesPage session={session} />);

    const table = within(await screen.findByRole('table', { name: 'Mailing batches' }));
    const rows = table.getAllByRole('row').slice(1).map((row) => row.textContent);
    expect(rows[0]).toMatch(/January.*Closed, ready to mail.*250.*240.*3/);
    expect(rows[1]).toMatch(/Batch from .*Being prepared/);
    // Nothing about a single batch loads until it is opened.
    expect(requested.map((r) => r.path)).toEqual(['/']);
  });

  it('opens a batch in place and loads the rest of its requests on demand', async () => {
    replies = {
      ...list(batch({ notes: 'Second bag of seed' })),
      '/b1?compact=true&offset=0': [{ body: { batch: batch({ notes: 'Second bag of seed' }), counts, requests: [person('r1', 'Ana Lee')], nextOffset: 100 } }],
      '/b1?compact=true&offset=100': [{ body: { batch: batch({}), counts, requests: [person('r2', 'Ben Fox')], nextOffset: null } }],
    };
    render(<SeedBatchesPage session={session} />);
    await open('January');

    expect(await screen.findByText('2 waiting to be marked sent · 1 done')).toBeTruthy();
    expect(screen.getByText('Second bag of seed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show more', hidden: true }));
    expect(await screen.findByText('Ben Fox · Waco, TX')).toBeTruthy();
    expect(screen.getByText('Ana Lee · Waco, TX')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show more', hidden: true })).toBeNull();
  });

  it.each([
    ['preparing', false], ['closing', false], ['ready', true], ['sending', true], ['sent', true], ['cancelled', false],
  ] as const)('a %s batch offers the mailing list: %s', async (status, offered) => {
    const only = batch({ status });
    replies = { ...list(only), '/b1?compact=true&offset=0': [{ body: { batch: only, counts, requests: [], nextOffset: null } }] };
    render(<SeedBatchesPage session={session} />);
    await open('January');
    await screen.findByText(/waiting to be marked sent/);
    expect(Boolean(download())).toBe(offered);
  });

  describe('downloading the mailing list', () => {
    const exportPage = (rows: string[], extra: object) => ({
      body: { filename: 'january.csv', csv: `Seq,Full Name\r\n${rows.join('\r\n')}\r\n`, rows, issues: [], excluded: [], notes: [], revision: 'rev', ...extra },
    });
    let saved: { name: string; blob: Blob } | null;

    beforeEach(() => {
      saved = null;
      let blob: Blob;
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (value: Blob) => { blob = value; return 'blob:x'; }, revokeObjectURL: () => {} }));
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        saved = { name: this.download, blob };
      });
      replies = {
        ...list(batch({})),
        '/b1?compact=true&offset=0': [{ body: { batch: batch({}), counts, requests: [], nextOffset: null } }],
        '/b1/addresses': [exportPage(['1,Ana'], { nextOffset: 100, notes: ['Under the minimum.'] })],
      };
    });

    it('joins every page into one file with one header, using the admin token', async () => {
      replies['/b1/addresses?offset=100&revision=rev'] = [exportPage(['101,Ben'], {
        nextOffset: null,
        issues: [{ recordId: 'r2', name: 'Ben', sequence: 101, issues: ['address check: uncertain'] }],
        excluded: [{ id: 'r3', name: 'Cy', reason: 'request is cancelled' }],
      })];
      render(<SeedBatchesPage session={session} />);
      await open('January');
      await screen.findByText(/waiting to be marked sent/);
      fireEvent.click(download()!);

      expect(await screen.findByText('Downloaded 2 addresses.')).toBeTruthy();
      expect(saved?.name).toBe('january.csv');
      const text = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsText(saved!.blob);
      });
      expect(text).toBe('Seq,Full Name\r\n1,Ana\r\n101,Ben\r\n');
      expect(requested.every((r) => r.auth === 'Bearer token')).toBe(true);
      expect(screen.getByText('Under the minimum.')).toBeTruthy();
      expect(screen.getByText('Row 101, Ben: address check: uncertain')).toBeTruthy();
      expect(screen.getByText('Cy: request is cancelled')).toBeTruthy();
    });

    it('saves nothing when the batch changes part way through', async () => {
      replies['/b1/addresses?offset=100&revision=rev'] = [{ status: 409, body: { message: 'Export changed.' } }];
      render(<SeedBatchesPage session={session} />);
      await open('January');
      await screen.findByText(/waiting to be marked sent/);
      fireEvent.click(download()!);

      expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing was downloaded. Try again/);
      expect(saved).toBeNull();
    });
  });

  it('retries after the list fails to load', async () => {
    replies = { '/': [{ status: 503, body: { message: 'Service down' } }, { body: { data: [batch({})] } }] };
    render(<SeedBatchesPage session={session} />);
    expect((await screen.findByRole('alert')).textContent).toBe('Service down');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'January' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('retries a batch that fails to open', async () => {
    replies = {
      ...list(batch({})),
      '/b1?compact=true&offset=0': [
        { status: 409, body: { message: 'Indexing this older mailing. Retry to continue.' } },
        { body: { batch: batch({}), counts, requests: [], nextOffset: null } },
      ],
    };
    render(<SeedBatchesPage session={session} />);
    await open('January');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Indexing this older mailing/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(download()).toBeTruthy());
  });

  it('says when there are none', async () => {
    replies = list();
    render(<SeedBatchesPage session={session} />);
    expect(await screen.findByRole('region', { name: 'No mailing batches yet' })).toBeTruthy();
  });
});
