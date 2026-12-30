// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ listOkraReviewQueue: vi.fn(), reviewOkraSubmission: vi.fn() }));
const pending = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../api', () => api);
vi.mock('../services/pending', () => ({ usePending: () => pending }));

import { OkraQueuePage } from './OkraQueuePage';

const session = { accessToken: 'token', email: null, displayName: null, isAdmin: true };

beforeEach(() => {
  vi.clearAllMocks();
  api.listOkraReviewQueue.mockResolvedValue({ data: [{ id: 's1', contributor_name: 'Ana', photos: [], created_at: '2026-12-01T00:00:00Z' }], total: 1 });
});
afterEach(cleanup);

it.each(['Approve', 'Deny'])('updates the waiting count after %s', async (action) => {
  api.reviewOkraSubmission.mockResolvedValue({});
  render(<OkraQueuePage session={session} />);
  await screen.findByRole('heading', { name: 'Map review (1)' });
  fireEvent.click(await screen.findByRole('button', { name: action }));
  await waitFor(() => expect(pending.refresh).toHaveBeenCalledWith(['okra-photos']));
  await screen.findByRole('heading', { name: 'Map review (0)' });
});

it('leaves the count alone when the review fails', async () => {
  api.reviewOkraSubmission.mockRejectedValue(new Error('Nope'));
  render(<OkraQueuePage session={session} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
  await screen.findByText('Nope');
  expect(pending.refresh).not.toHaveBeenCalled();
});
