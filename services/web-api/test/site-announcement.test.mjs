import { afterEach, describe, expect, it, vi } from 'vitest';

const queryMock = vi.fn();

vi.mock('pg', () => ({
  default: {
    Pool: class {
      query = queryMock;
    }
  }
}));

const { getPublicSiteAnnouncement } = await import('../src/services/site-announcement.mjs');

describe('getPublicSiteAnnouncement', () => {
  afterEach(() => {
    queryMock.mockReset();
  });

  it('returns only what the banner shows, never who saved it', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/test';
    queryMock.mockResolvedValue({
      rows: [{
        message: 'We are getting more seed requests than usual.',
        link_url: '/okra',
        link_label: 'Learn more',
        updated_at: new Date('2026-12-09T12:00:00Z'),
        updated_by: 'admin-user'
      }]
    });

    const result = await getPublicSiteAnnouncement();

    expect(result).toEqual({
      announcement: {
        message: 'We are getting more seed requests than usual.',
        linkUrl: '/okra',
        linkLabel: 'Learn more',
        updatedAt: '2026-12-09T12:00:00.000Z'
      }
    });
    const [sql] = queryMock.mock.calls[0];
    expect(sql).toMatch(/where id = 1 and enabled/);
    expect(sql).not.toMatch(/updated_by/);
  });

  it('has no announcement when it is switched off or empty', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/test';
    queryMock.mockResolvedValue({ rows: [] });

    expect(await getPublicSiteAnnouncement()).toEqual({ announcement: null });
  });

  it('has no announcement before the table is migrated', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/test';
    queryMock.mockRejectedValue(Object.assign(new Error('relation does not exist'), { code: '42P01' }));

    expect(await getPublicSiteAnnouncement()).toEqual({ announcement: null });
  });

  it('rethrows unexpected database errors', async () => {
    process.env.DATABASE_URL = 'postgres://localhost/test';
    queryMock.mockRejectedValue(Object.assign(new Error('connection refused'), { code: '08006' }));

    await expect(getPublicSiteAnnouncement()).rejects.toThrow('connection refused');
  });
});
