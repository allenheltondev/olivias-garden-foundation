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
 * Public reads of partners who gave permission. Both go through the
 * `public_partners` view (services/admin-api/db/migrations/0043_partners.sql),
 * which decides who is public and holds no private column. Each item is then
 * built field by field, so a column added to the view later is not published
 * by accident.
 */
async function readPublic(sql) {
  try {
    const { rows } = await getPool().query(sql);
    return rows;
  } catch (error) {
    // 42P01 = undefined_table. Admin migrations have not run here yet.
    if (error?.code === '42P01') return [];
    throw error;
  }
}

const publicFields = (row) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  city: row.city ?? null,
  region: row.region ?? null,
  country: row.country ?? null,
  blurb: row.blurb ?? null,
  websiteUrl: row.website_url ?? null
});

export async function listPublicPartners() {
  const rows = await readPublic(`select id::text as id, type, name, city, region, country, blurb, website_url
    from public_partners where on_partners_page order by lower(name), id`);
  return { items: rows.map(publicFields) };
}

export async function listPublicPartnerPins() {
  const rows = await readPublic(`select id::text as id, type, name, city, region, country, blurb, website_url, lat, lng
    from public_partners where on_map order by lower(name), id`);
  return { items: rows.map((row) => ({ ...publicFields(row), lat: row.lat, lng: row.lng })) };
}
