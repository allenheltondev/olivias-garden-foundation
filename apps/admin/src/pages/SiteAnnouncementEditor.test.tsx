// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSiteAnnouncement, saveSiteAnnouncement, type SiteAnnouncement } from '../api';
import type { AdminSession } from '../auth/session';
import { SiteAnnouncementEditor } from './SiteAnnouncementEditor';

vi.mock('../api', () => ({
  getSiteAnnouncement: vi.fn(),
  saveSiteAnnouncement: vi.fn(),
}));

afterEach(cleanup);

const session = { accessToken: 'token' } as AdminSession;

const off: SiteAnnouncement = {
  enabled: false,
  message: '',
  link_url: null,
  link_label: null,
  updated_by: null,
  updated_at: null,
};

describe('SiteAnnouncementEditor', () => {
  beforeEach(() => {
    vi.mocked(getSiteAnnouncement).mockReset().mockResolvedValue(off);
    vi.mocked(saveSiteAnnouncement).mockReset();
  });

  it('turns an announcement on with a message and a link', async () => {
    vi.mocked(saveSiteAnnouncement).mockImplementation(async (_token, input) => ({
      ...input,
      updated_by: 'admin',
      updated_at: '2026-12-09T15:00:00.000Z',
    }));
    render(<SiteAnnouncementEditor session={session} />);

    fireEvent.click(await screen.findByLabelText(/Show this announcement on the public site/));
    fireEvent.change(screen.getByLabelText('Message'), {
      target: { value: '  We are behind on seed requests.  ' },
    });
    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: '/okra' } });
    fireEvent.change(screen.getByLabelText('Link text (optional)'), { target: { value: 'Learn more' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));

    await waitFor(() => expect(saveSiteAnnouncement).toHaveBeenCalledTimes(1));
    expect(saveSiteAnnouncement).toHaveBeenCalledWith('token', {
      enabled: true,
      message: 'We are behind on seed requests.',
      link_url: '/okra',
      link_label: 'Learn more',
    });
    expect(await screen.findByText(/showing across the public site/)).toBeTruthy();
  });

  it('will not show an announcement with no message', async () => {
    render(<SiteAnnouncementEditor session={session} />);

    fireEvent.click(await screen.findByLabelText(/Show this announcement on the public site/));
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));

    expect(await screen.findByText('Write a message before showing the announcement.')).toBeTruthy();
    expect(saveSiteAnnouncement).not.toHaveBeenCalled();
  });

  it('needs both parts of a link', async () => {
    render(<SiteAnnouncementEditor session={session} />);

    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Hello' } });
    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: '/okra' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));

    expect(await screen.findByText('A link needs both an address and the text to show for it.')).toBeTruthy();
    expect(saveSiteAnnouncement).not.toHaveBeenCalled();
  });

  it('turning it off keeps the message for next time', async () => {
    vi.mocked(getSiteAnnouncement).mockResolvedValue({
      ...off,
      enabled: true,
      message: 'Closed for the holidays.',
      updated_at: '2026-12-01T00:00:00.000Z',
    });
    vi.mocked(saveSiteAnnouncement).mockImplementation(async (_token, input) => ({
      ...input,
      updated_by: 'admin',
      updated_at: '2026-12-09T15:00:00.000Z',
    }));
    render(<SiteAnnouncementEditor session={session} />);

    const toggle = await screen.findByLabelText(/Show this announcement on the public site/);
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));

    await waitFor(() => expect(saveSiteAnnouncement).toHaveBeenCalledWith('token', {
      enabled: false,
      message: 'Closed for the holidays.',
      link_url: null,
      link_label: null,
    }));
    expect(await screen.findByText(/The announcement is off/)).toBeTruthy();
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Closed for the holidays.');
  });

  it('shows the server’s reason when a save is refused', async () => {
    vi.mocked(saveSiteAnnouncement).mockRejectedValue(
      new Error('announcement.link_url must be a path on the site (starting with /) or an https:// address'),
    );
    render(<SiteAnnouncementEditor session={session} />);

    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Hello' } });
    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: 'http://example.org' } });
    fireEvent.change(screen.getByLabelText('Link text (optional)'), { target: { value: 'Go' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save announcement' }));

    expect(await screen.findByText(/must be a path on the site/)).toBeTruthy();
  });
});
