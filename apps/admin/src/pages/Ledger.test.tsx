// @vitest-environment jsdom
import fixture from '../../../../test/fixtures/receipt.json';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { attachReceipt, listEntries, saveEntry, voidEntry, getReceipt } from '../api';
import { Ledger } from './Ledger';

vi.mock('../api', () => ({ attachReceipt: vi.fn(), listEntries: vi.fn(), saveEntry: vi.fn(), voidEntry: vi.fn(), getReceipt: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const props = { token: 'admin', from: '2026-01-01', to: '2026-12-01' };

it('summarizes expenses and other income and loads the receipt on demand', async () => {
  const row = { id: 'a', entryDate: props.to, description: 'Seeds', amountCents: 375 };
  vi.mocked(listEntries).mockResolvedValue({ entries: [
    { ...row, kind: 'expense', hasReceipt: true },
    { ...row, id: 'b', kind: 'income', amountCents: 200, description: 'Grant', hasReceipt: false },
  ] });
  vi.mocked(getReceipt).mockResolvedValue({ receipt: 'abc' });
  render(<Ledger {...props} />);
  expect((await screen.findByText(/Expenses in this range/)).textContent).toBe('Expenses in this range: $3.75 · Other income: $2.00');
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

it('keeps the original attempt across failed lookups and range changes', async () => {
  let lookups = 0;
  vi.mocked(listEntries).mockImplementation(async (_, from, to) => {
    if (from !== props.to || to !== props.to) return { entries: [] };
    if (++lookups === 1) throw new Error('Offline');
    return { entries: [{
      id: vi.mocked(saveEntry).mock.calls[0][1].id, entryDate: props.to, description: 'Seeds',
      amountCents: 500, kind: 'expense', hasReceipt: false,
    }] };
  });
  vi.mocked(saveEntry).mockRejectedValueOnce(new Error('Disconnected')).mockRejectedValueOnce(new Error('Conflict'));
  const view = render(<Ledger {...props} />);
  await screen.findByText('No manual entries in this range.');
  const change = (value: string) => fireEvent.change(screen.getByLabelText(/Amount/), { target: { value } });
  change('5');
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Seeds' } });
  fireEvent.click(screen.getByText('Save entry'));
  await screen.findByText('Disconnected');
  view.rerender(<Ledger {...props} to="2026-06-01" />);
  await screen.findByText('No manual entries in this range.');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(screen.getByText('Discard draft and start new'));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('duplicate'));
  confirm.mockRestore();
  expect((screen.getByLabelText(/Amount/) as HTMLInputElement).disabled).toBe(true);
  change('50');
  fireEvent.click(screen.getByText('Save entry'));
  await screen.findByText(/Already recorded as Seeds/);
  expect(vi.mocked(saveEntry).mock.calls[1][1]).toBe(vi.mocked(saveEntry).mock.calls[0][1]);
  expect(lookups).toBe(2);
  view.rerender(<Ledger {...props} to="2026-05-01" />);
  await screen.findByText('No manual entries in this range.');
  expect((screen.getByText('Save entry').closest('button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText('Discard draft and start new'));
  expect((screen.getByLabelText(/Amount/) as HTMLInputElement).value).toBe('');
  expect((screen.getByText('Save entry').closest('button') as HTMLButtonElement).disabled).toBe(false);
});

it('excludes voided expenses and income while retaining original receipts', async () => {
  const row = { id: 'a', entryDate: props.to, description: 'Soil', amountCents: 500, kind: 'expense' as const, hasReceipt: true };
  const voided = { ...row, voidedAt: '2026-12-01T12:00:00Z', voidedBy: 'admin' };
  vi.mocked(listEntries).mockResolvedValueOnce({ entries: [row] }).mockResolvedValue({
    entries: [voided, { ...voided, id: 'b', kind: 'income', amountCents: 123, hasReceipt: false }],
  });
  vi.mocked(voidEntry).mockResolvedValue({ id: 'a', voided: true });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    render(<Ledger {...props} />);
    fireEvent.click(await screen.findByText('Void entry'));
    expect(await screen.findAllByText(/Excluded from totals/)).toHaveLength(2);
    expect(voidEntry).toHaveBeenCalledWith('admin', 'a');
    expect(screen.getByText(/Expenses in this range/).textContent).toBe('Expenses in this range: $0.00');
    expect(screen.getByText('View receipt')).toBeTruthy();
  } finally {
    confirm.mockRestore();
  }
});

it('attaches a PDF to a saved expense and offers it for download', async () => {
  const row = { id: 'a', entryDate: props.to, description: 'Seeds', amountCents: 375, kind: 'expense' as const };
  vi.mocked(listEntries).mockResolvedValueOnce({ entries: [{ ...row, hasReceipt: false }] })
    .mockResolvedValue({ entries: [{ ...row, hasReceipt: true }] });
  vi.mocked(attachReceipt).mockResolvedValue({ id: row.id, hasReceipt: true });
  const pdf = atob(fixture.pdfBase64);
  vi.mocked(getReceipt).mockResolvedValue({ receipt: btoa(pdf), mimeType: 'application/pdf' });
  render(<Ledger {...props} />);
  const input = await screen.findByLabelText('Attach receipt to Seeds');
  fireEvent.change(input, { target: { files: [new File([pdf], 'receipt.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(await screen.findByText('View receipt'));
  expect(attachReceipt).toHaveBeenCalledWith('admin', row.id, btoa(pdf));
  expect((await screen.findByText('Download PDF receipt')).getAttribute('href')).toBe('data:application/pdf;base64,' + btoa(pdf));
  expect(saveEntry).not.toHaveBeenCalled();
});
