import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { PlantRecord } from './PlantRecord';
import {
  createJournalNote,
  getCropJournal,
  listHarvests,
  requestJournalPhotoUpload,
  updateMyCrop,
  uploadJournalPhoto,
  type HarvestItem,
  type JournalEntry,
} from '../../services/api';
import type { GrowerCropItem } from '../../types/listing';

vi.mock('../../services/api', () => ({
  listHarvests: vi.fn(),
  updateMyCrop: vi.fn(),
  getCropJournal: vi.fn(),
  createJournalNote: vi.fn(),
  requestJournalPhotoUpload: vi.fn(),
  uploadJournalPhoto: vi.fn(),
}));

const crop: GrowerCropItem = {
  id: 'okra', userId: 'grower', canonicalId: null, cropName: 'Okra', varietyId: null,
  status: 'growing', visibility: 'private', surplusEnabled: false, nickname: 'Backyard okra',
  defaultUnit: 'lb', notes: 'Pick the pods young.', bedId: 'bed-1', bedName: 'Sunny bed',
  plantingDate: '2026-04-01', expectedHarvestDate: '2026-06-01', plantCount: 3, spacingInches: 12,
  createdAt: '2026-03-01T12:00:00Z', updatedAt: '2026-03-01T12:00:00Z',
};
function journalEntry(overrides: Partial<JournalEntry>): JournalEntry {
  return {
    id: 'note:n1', kind: 'note', occurredAt: '2026-06-05', title: 'First flowers', detail: null,
    sourceType: 'note', sourceId: 'n1', sourcePath: null, isPrivate: true, manual: true,
    photoUrl: null, growerCropId: 'okra', ...overrides,
  };
}
const harvest: HarvestItem = { id: 'h1', growerCropId: 'okra', amount: '2.5', unit: 'lb', harvestedOn: '2026-06-10', notes: 'Tender pods.', createdAt: '2026-06-10T12:00:00Z' };

function setup(initial = crop, cached?: HarvestItem[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(['myCrops'], [initial]);
  if (cached) client.setQueryData(['harvests', initial.id], { harvests: cached, harvestCount: cached.length, totalHarvested: '0', growerCropId: initial.id });
  const share = vi.fn();
  const manage = vi.fn();
  function BoundRecord() {
    const { data } = useQuery<GrowerCropItem[]>({ queryKey: ['myCrops'], queryFn: async () => [initial], enabled: false });
    return <PlantRecord crop={data![0]} onOpenHarvests={manage} onShareHarvest={share} />;
  }
  render(<QueryClientProvider client={client}><BoundRecord /></QueryClientProvider>);
  return { share, manage };
}

beforeEach(() => {
  vi.resetAllMocks();
  onlineManager.setOnline(true);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  vi.mocked(listHarvests).mockResolvedValue({ growerCropId: 'okra', totalHarvested: '0', harvestCount: 0, harvests: [] });
  vi.mocked(getCropJournal).mockResolvedValue({ growerCropId: 'okra', entries: [] });
});
afterEach(() => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  onlineManager.setOnline(true);
});

describe('PlantRecord', () => {
  it('shows crop-specific history newest first without adding mixed units together', async () => {
    const newer = { ...harvest, id: 'h2', amount: '6', unit: 'pods', harvestedOn: '2026-06-12' };
    vi.mocked(listHarvests).mockResolvedValue({ growerCropId: 'okra', totalHarvested: '8.5', harvestCount: 3, harvests: [harvest, { ...harvest, id: 'foreign', growerCropId: 'tomato', amount: '99' }, newer] });
    const { share, manage } = setup();
    expect(await screen.findByRole('heading', { name: 'Harvested 6 pods' })).toBeInTheDocument();
    const entries = within(screen.getByRole('list', { name: 'Plant history' })).getAllByRole('listitem');
    expect(entries.map((entry) => within(entry).getByRole('heading').textContent)).toEqual(['Harvested 6 pods', 'Harvested 2.5 lb', 'Planted', 'Added to your garden']);
    expect(screen.queryByText(/99/)).not.toBeInTheDocument();
    expect(screen.queryByText(/8.5/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Tender pods.')).toHaveLength(2);
    await userEvent.click(within(entries[0]).getByRole('button', { name: 'Share from this harvest' }));
    expect(share).toHaveBeenCalledWith(newer);
    await userEvent.click(screen.getByRole('button', { name: 'Manage harvests' }));
    expect(manage).toHaveBeenCalledOnce();
  });

  it('does not invent a planting milestone or harvest when dates are absent', async () => {
    setup({ ...crop, plantingDate: null, notes: null });
    expect(await screen.findByText(/No harvests recorded yet/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Planted' })).not.toBeInTheDocument();
    expect(screen.getByText(/No growing notes yet/)).toBeInTheDocument();
  });

  it('saves and clears notes while preserving the existing crop fields', async () => {
    vi.mocked(updateMyCrop).mockImplementation(async (_id, payload) => ({ ...crop, notes: payload.notes ?? null }));
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    const input = screen.getByRole('textbox', { name: 'What would you like to remember?' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Mulched after rain.');
    await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    expect(await screen.findByText('Notes saved.')).toBeInTheDocument();
    expect(screen.getByText('Mulched after rain.')).toBeInTheDocument();
    expect(updateMyCrop).toHaveBeenCalledWith('okra', expect.objectContaining({ notes: 'Mulched after rain.', bedId: 'bed-1', plantingDate: '2026-04-01', plantCount: 3, visibility: 'private', surplusEnabled: false }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    await userEvent.clear(screen.getByRole('textbox'));
    await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(updateMyCrop).toHaveBeenLastCalledWith('okra', expect.objectContaining({ notes: '' })));
  });

  it('retains an unsaved draft on failure and cancels without another write', async () => {
    vi.mocked(updateMyCrop).mockRejectedValue(new Error('Unavailable'));
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    await userEvent.type(screen.getByRole('textbox'), ' More mulch.');
    await userEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your draft is still here');
    expect(screen.getByRole('textbox')).toHaveValue('Pick the pods young. More mulch.');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Pick the pods young.')).toBeInTheDocument();
    expect(updateMyCrop).toHaveBeenCalledTimes(1);
  });

  it('preserves cached history during failed refresh and retries', async () => {
    vi.mocked(listHarvests).mockRejectedValue(new Error('Unavailable'));
    setup(crop, [harvest]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Available records are still shown');
    expect(screen.getByRole('heading', { name: 'Harvested 2.5 lb' })).toBeInTheDocument();
    vi.mocked(listHarvests).mockResolvedValue({ growerCropId: 'okra', totalHarvested: '2.5', harvestCount: 1, harvests: [harvest] });
    await userEvent.click(screen.getByRole('button', { name: 'Retry harvest history' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('blocks note writes offline without discarding the draft', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }));
    fireEvent(window, new Event('offline'));
    expect(screen.getByRole('button', { name: 'Save notes' })).toBeDisabled();
    expect(screen.getByRole('textbox')).toHaveValue('Pick the pods young.');
    expect(updateMyCrop).not.toHaveBeenCalled();
    fireEvent(window, new Event('online'));
    expect(screen.getByRole('button', { name: 'Save notes' })).toBeEnabled();
  });

  it('shows dated photo observations and care completions linked to this crop only', async () => {
    vi.mocked(getCropJournal).mockResolvedValue({
      growerCropId: 'okra',
      entries: [
        journalEntry({ detail: 'Pale yellow blooms.', photoUrl: 'https://photos.example/okra.jpg' }),
        journalEntry({ id: 'reminder-completion:c1', kind: 'reminder', sourceType: 'reminder', sourceId: 'r1', occurredAt: '2026-06-07T14:00:00+00:00', title: 'Completed Water okra', manual: false }),
        journalEntry({ id: 'note:garden', title: 'Garden-wide rain', growerCropId: null }),
        journalEntry({ id: 'note:other', title: 'Tomato note', growerCropId: 'tomato' }),
        journalEntry({ id: 'crop:okra:planted:2026-04-01', kind: 'planted', title: 'Planted Backyard okra', manual: false }),
      ],
    });
    setup();
    expect(await screen.findByRole('heading', { name: 'Completed Water okra' })).toBeInTheDocument();
    const entries = within(screen.getByRole('list', { name: 'Plant history' })).getAllByRole('listitem');
    expect(entries.map((entry) => within(entry).getByRole('heading').textContent)).toEqual(['Completed Water okra', 'First flowers', 'Planted', 'Added to your garden']);
    expect(within(entries[1]).getByRole('img', { name: 'Observation: First flowers' })).toHaveAttribute('src', 'https://photos.example/okra.jpg');
    expect(within(entries[1]).getByText('Pale yellow blooms.')).toBeInTheDocument();
    expect(within(entries[1]).getByText('Jun 5, 2026', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Garden-wide rain')).not.toBeInTheDocument();
    expect(screen.queryByText('Tomato note')).not.toBeInTheDocument();
  });

  it('saves a crop-linked observation with a private photo and retries with the same key', async () => {
    vi.mocked(requestJournalPhotoUpload).mockResolvedValue({ uploadUrl: 'https://upload.example', method: 'PUT', headers: { 'Content-Type': 'image/png' }, photoKey: 'journal-photos/grower/p1', expiresInSeconds: 900 });
    vi.mocked(uploadJournalPhoto).mockResolvedValue();
    vi.mocked(createJournalNote)
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValueOnce(journalEntry({ title: 'New leaves' }));
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Add observation' }));
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '2026-06-20' } });
    await userEvent.type(screen.getByLabelText('What did you notice?'), 'New leaves');
    await userEvent.upload(screen.getByLabelText('Photo (optional, private)'), new File(['png'], 'leaf.png', { type: 'image/png' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your draft is still here');
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByText('Observation saved.')).toBeInTheDocument();
    expect(requestJournalPhotoUpload).toHaveBeenCalledTimes(1);
    expect(createJournalNote).toHaveBeenCalledTimes(2);
    const [first, second] = vi.mocked(createJournalNote).mock.calls;
    expect(first[0]).toEqual({ occurredOn: '2026-06-20', title: 'New leaves', body: undefined, photoKey: 'journal-photos/grower/p1', growerCropId: 'okra' });
    expect(second[1]).toBe(first[1]);
  });

  it('keeps the edited photo after deleting a note whose save response was lost', async () => {
    const objects = new Set<string>();
    const notes = new Map<string, string>();
    vi.mocked(requestJournalPhotoUpload).mockImplementation(async () => {
      const photoKey = 'journal-photos/grower/' + objects.size;
      return { uploadUrl: 'https://upload.example/' + photoKey, method: 'PUT' as const,
        headers: { 'Content-Type': 'image/png' }, photoKey, expiresInSeconds: 900 };
    });
    vi.mocked(uploadJournalPhoto).mockImplementation(async intent => { objects.add(intent.photoKey); });
    vi.mocked(createJournalNote).mockImplementation(async (input, key) => {
      notes.set(key!, input.photoKey!);
      if (notes.size === 1) throw new Error('Response lost after commit');
      return journalEntry({ title: input.title });
    });
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Add observation' }));
    await userEvent.type(screen.getByLabelText('What did you notice?'), 'Buds');
    const photo = new File(['png'], 'leaf.png', { type: 'image/png' });
    await userEvent.upload(screen.getByLabelText('Photo (optional, private)'), photo);
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    await screen.findByRole('alert');
    await userEvent.type(screen.getByLabelText('What did you notice?'), ' opening');
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    await screen.findByText('Observation saved.');
    expect(requestJournalPhotoUpload).toHaveBeenCalledTimes(2);
    expect(requestJournalPhotoUpload).toHaveBeenLastCalledWith(photo);
    const [original, edited] = [...notes.keys()];
    // Model delete_note removing the original note and its S3 object.
    objects.delete(notes.get(original)!);
    notes.delete(original);
    expect(objects.has(notes.get(edited)!)).toBe(true);
  });

  it('uses a new idempotency key when an observation draft is edited after a failure', async () => {
    vi.mocked(createJournalNote).mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce(journalEntry({}));
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Add observation' }));
    await userEvent.type(screen.getByLabelText('What did you notice?'), 'Buds');
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('What did you notice?'), ' opening');
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByText('Observation saved.')).toBeInTheDocument();
    const [first, second] = vi.mocked(createJournalNote).mock.calls;
    expect(second[0]).toMatchObject({ title: 'Buds opening', growerCropId: 'okra' });
    expect(second[1]).not.toBe(first[1]);
  });

  it('rejects an unsupported photo before uploading anything', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Add observation' }));
    await userEvent.type(screen.getByLabelText('What did you notice?'), 'Leaf spots');
    fireEvent.change(screen.getByLabelText('Photo (optional, private)'), { target: { files: [new File(['gif'], 'spots.gif', { type: 'image/gif' })] } });
    await userEvent.click(screen.getByRole('button', { name: 'Save observation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('JPEG, PNG, or WebP');
    expect(requestJournalPhotoUpload).not.toHaveBeenCalled();
    expect(createJournalNote).not.toHaveBeenCalled();
  });

  it('keeps showing harvests when care and observation history cannot load', async () => {
    vi.mocked(getCropJournal).mockRejectedValue(new Error('Unavailable'));
    vi.mocked(listHarvests).mockResolvedValue({ growerCropId: 'okra', totalHarvested: '2.5', harvestCount: 1, harvests: [harvest] });
    setup();
    expect(await screen.findByRole('alert')).toHaveTextContent('Care and observation history could not refresh');
    expect(screen.getByRole('heading', { name: 'Harvested 2.5 lb' })).toBeInTheDocument();
  });
});
