// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { listEntries, saveEntry, getReceipt } from '../api';
import { Ledger } from './Ledger';

vi.mock('../api', () => ({ listEntries: vi.fn(), saveEntry: vi.fn(), getReceipt: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const props = { token: 'admin', from: '2026-01-01', to: '2026-12-01', revenue: 1000 };

it('combines income, subtracts spending and loads the receipt on demand', async () => {
  const row = { id: 'a', entryDate: props.to, description: 'Seeds', amountCents: 375 };
  vi.mocked(listEntries).mockResolvedValue({ entries: [
    { ...row, kind: 'expense', hasReceipt: true },
    { ...row, id: 'b', kind: 'income', amountCents: 200, description: 'Grant', hasReceipt: false },
  ] });
  vi.mocked(getReceipt).mockResolvedValue({ receipt: 'abc' });
  render(<Ledger {...props} />);
  expect(await screen.findByText('$8.25')).toBeTruthy();
  expect(screen.getByText('$12.00')).toBeTruthy();
  expect(getReceipt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('View receipt'));
  expect((await screen.findByAltText('Expense receipt')).getAttribute('src')).toBe('data:image/jpeg;base64,abc');
});

it('removes the receipt input for income and reuses the ID on retry', async () => {
  vi.mocked(listEntries).mockResolvedValue({ entries: [] });
  vi.mocked(saveEntry).mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValue({ id: 'ok' });
  render(<Ledger {...props} />);
  await screen.findByText('No manual entries in this range.');
  fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'income' } });
  expect(screen.queryByLabelText(/Receipt/)).toBeNull();
  fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '1.23' } });
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Grant' } });
  fireEvent.click(screen.getByText('Save entry'));
  await screen.findByText('Disconnected');
  fireEvent.click(screen.getByText('Save entry'));
  await waitFor(() => expect(saveEntry).toHaveBeenCalledTimes(2));
  const [first, second] = vi.mocked(saveEntry).mock.calls;
  expect(first[1]).toMatchObject({ kind: 'income', amountCents: 123, description: 'Grant' });
  expect(second).toEqual(first);
});

it('saves a resized receipt with the expense', async () => {
  vi.mocked(listEntries).mockResolvedValue({ entries: [] });
  vi.mocked(saveEntry).mockResolvedValue({ id: 'ok' });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 4400, height: 2200, close: vi.fn() }));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage, fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,encoded');
  try {
    render(<Ledger {...props} />);
    await screen.findByText('No manual entries in this range.');
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Soil' } });
    const input = screen.getByLabelText(/Receipt/) as HTMLInputElement;
    const file = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
    const fields = new FormData(input.form!);
    fields.set('receipt', file);
    vi.stubGlobal('FormData', class { get(key: string) { return fields.get(key); } });
    fireEvent.click(screen.getByText('Save entry'));
    await screen.findByText('Entry saved.');
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2200, 1100);
    expect(saveEntry).toHaveBeenCalledWith('admin', expect.objectContaining({
      kind: 'expense', amountCents: 500, receipt: 'encoded',
    }));
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
