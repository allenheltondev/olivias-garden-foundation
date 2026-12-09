import pg from 'pg';

let pool;

function getPool() {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }
    const sslDisabled = /(?:[?&]|^)sslmode=disable(?:&|$)/i.test(connectionString);
    pool = new pg.Pool({
      connectionString,
      max: 3,
      idleTimeoutMillis: 5_000,
      ...(sslDisabled ? {} : { ssl: { rejectUnauthorized: true } })
    });
  }
  return pool;
}

/**
 * Public read of the site-wide announcement set in the admin app (Impact
 * section). The table is owned and written by admin-api; the foundation site
 * reads it here from the shared database.
 *
 * Returns `{ announcement: null }` when it is switched off, has no message, or
 * the table has not been migrated yet, so the site shows no banner rather than
 * an error. Only what the banner shows is returned: never who saved it.
 */
export async function getPublicSiteAnnouncement() {
  try {
    const result = await getPool().query(
      `select message, link_url, link_label, updated_at
         from site_announcement
        where id = 1 and enabled and btrim(message) <> ''`
    );
    const row = result.rows[0];
    if (!row) {
      return { announcement: null };
    }
    return {
      announcement: {
        message: row.message,
        linkUrl: row.link_url ?? null,
        linkLabel: row.link_url ? (row.link_label ?? null) : null,
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
      }
    };
  } catch (error) {
    // 42P01 = undefined_table. Treat a not-yet-migrated table as "no announcement".
    if (error?.code === '42P01') {
      return { announcement: null };
    }
    throw error;
  }
}
