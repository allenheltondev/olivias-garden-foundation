import { createHash, randomUUID } from 'node:crypto';
import { extractAuthContext, requireAdmin } from './auth.mjs';
import { query, withTransaction } from './db.mjs';
import { getCorrelationId } from './http.mjs';
import {
  PARTNER_TYPES,
  PartnerError,
  STATUSES,
  addDays,
  chicagoToday,
  csvCell,
  domainsOf,
  orgNameKey,
  partnerId,
  readCommitment,
  readCreate,
  readFollowUp,
  readListQuery,
  readListing,
  readOutreach,
  readPack,
  readPublicProfile,
  readSeason,
  readSign,
  readStatus,
  readUpdate
} from './partner-input.mjs';

const isoDay = (column) => `to_char(${column},'YYYY-MM-DD')`;

const COLUMNS = {
  orgName: 'org_name',
  contactName: 'contact_name',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
  mailingAddress: 'mailing_address',
  gardenLocation: 'garden_location',
  websiteUrl: 'website_url',
  socialUrls: 'social_urls',
  primaryType: 'primary_type',
  tags: 'tags',
  source: 'source',
  sourceDetail: 'source_detail',
  notes: 'notes',
  replySummary: 'reply_summary',
  ourCommitments: 'our_commitments',
  theirCommitments: 'their_commitments'
};
const JSON_FIELDS = new Set(['mailingAddress', 'gardenLocation']);
const toParam = (key, value) => (JSON_FIELDS.has(key) && value ? JSON.stringify(value) : value);

// The last contact is always read from the outreach log, so the two cannot disagree.
const SUMMARY = `p.id, p.org_name as "orgName", p.contact_name as "contactName", p.contact_email as "contactEmail",
  p.primary_type as "primaryType", p.tags, p.status, p.source, p.website_url as "websiteUrl",
  coalesce(p.garden_location->>'city', p.mailing_address->>'city', p.public_city) as city,
  coalesce(p.garden_location->>'region', p.mailing_address->>'region', p.public_region) as region,
  ${isoDay('p.follow_up_on')} as "followUpOn", p.follow_up_owner as "followUpOwner",
  ${isoDay('(select max(o.occurred_on) from partner_outreach o where o.partner_id=p.id)')} as "lastContactedOn",
  coalesce(v.on_partners_page, false) as "onPartnersPage", coalesce(v.on_map, false) as "onMap",
  p.created_at as "createdAt", p.updated_at as "updatedAt"`;
const FROM = 'from partners p left join public_partners v on v.id=p.id';

function authorize(event) {
  const auth = extractAuthContext(event);
  requireAdmin(auth);
  return {
    userId: auth.userId,
    // Set by API Gateway for browser requests, and only by the operator MCP
    // server's direct invoke otherwise (services/mcp-api/src/mcp/backends.mjs).
    channel: event.requestContext?.apiId === 'mcp-direct-invoke' ? 'mcp' : 'admin',
    correlationId: getCorrelationId(event)
  };
}

const rowsOf = async (run, sql, params) => (await run(sql, params)).rows;

async function readPartner(run, id) {
  const [partner] = await rowsOf(run, `select ${SUMMARY},
      p.contact_phone as "contactPhone", p.mailing_address as "mailingAddress", p.garden_location as "gardenLocation",
      p.social_urls as "socialUrls", p.source_detail as "sourceDetail", p.notes, p.reply_summary as "replySummary",
      p.our_commitments as "ourCommitments", p.their_commitments as "theirCommitments", p.sign, p.listing,
      json_build_object('partnersPage', p.public_display, 'map', p.public_map, 'showBeforeListed', p.public_before_listed,
        'name', p.public_name, 'city', p.public_city, 'region', p.public_region, 'country', p.public_country,
        'blurb', p.public_blurb, 'websiteUrl', p.public_website_url, 'mapPrecision', p.public_map_precision,
        'lat', p.public_lat, 'lng', p.public_lng, 'grantedOn', ${isoDay('p.public_granted_on')},
        'grantedBy', p.public_granted_by) as "publicProfile"
    ${FROM} where p.id=$1`, [id]);
  if (!partner) throw new PartnerError('Partner not found.', 404);
  // One at a time: inside a transaction these share a single connection.
  partner.outreach = await rowsOf(run, `select id, ${isoDay('occurred_on')} as "occurredOn", channel, direction, summary,
      next_step as "nextStep", created_by as "createdBy", created_at as "createdAt"
    from partner_outreach where partner_id=$1 order by occurred_on desc, created_at desc`, [id]);
  partner.statusHistory = await rowsOf(run, `select from_status as "from", to_status as "to", note, actor, channel,
      changed_at as "changedAt" from partner_status_history where partner_id=$1 order by id desc`, [id]);
  partner.packs = await rowsOf(run, `select id, ${isoDay('sent_on')} as "sentOn", carrier, tracking, contents,
      extra_packets as "extraPackets", cards from partner_packs where partner_id=$1 order by sent_on desc, created_at desc`, [id]);
  partner.commitments = await rowsOf(run, `select season, ${COMMITMENT} from partner_satellite_commitments
    where partner_id=$1 order by season desc`, [id]);
  partner.audit = await rowsOf(run, `select action, changes, actor, channel, created_at as "createdAt"
    from partner_audit_log where partner_id=$1 order by id desc limit 50`, [id]);
  return partner;
}

const COMMITMENT = `status, plants_committed as "plantsCommitted", variety, expected_return as "expectedReturn",
  return_method as "returnMethod", ${isoDay('returned_on')} as "returnedOn", quantity_received as "quantityReceived",
  quality_notes as "qualityNotes", isolation_notes as "isolationNotes"`;

function audit(run, id, actor, action, changes) {
  return run(`insert into partner_audit_log (partner_id, action, changes, actor, channel, correlation_id)
    values ($1,$2,$3,$4,$5,$6)`, [id, action, JSON.stringify(changes), actor.userId, actor.channel, actor.correlationId]);
}

/**
 * Every change to an existing partner: lock its row, apply, audit, and return
 * the fresh record, all in one transaction. `apply` returns what to put in the
 * audit log, or null when the partner is already in that state (a retry).
 */
async function change(event, rawId, action, apply, transact) {
  const actor = authorize(event);
  const id = partnerId(rawId);
  return transact(async ({ query: run }) => {
    const [row] = await rowsOf(run, 'select * from partners where id=$1 for update', [id]);
    if (!row) throw new PartnerError('Partner not found.', 404);
    const changes = await apply(run, row, actor);
    if (changes) {
      await run('update partners set updated_at=now() where id=$1', [id]);
      await audit(run, id, actor, action, changes);
    }
    return { partner: await readPartner(run, id), changed: Boolean(changes) };
  });
}

async function findDuplicates(run, id, { orgName, contactEmail, websiteUrl }) {
  const nameKey = orgNameKey(orgName);
  const domains = domainsOf({ websiteUrl, contactEmail });
  const rows = await rowsOf(run, `select id, org_name as "orgName", status,
      org_name_key=$2 and $2<>'' as "sameName", coalesce(lower(contact_email)=lower($3), false) as "sameEmail"
    from partners where id<>$1 and ((org_name_key=$2 and $2<>'') or lower(contact_email)=lower($3) or domains && $4::text[])
    order by created_at limit 10`, [id, nameKey, contactEmail, domains]);
  return rows.map(({ sameName, sameEmail, ...row }) => ({
    ...row,
    matchedOn: sameName ? 'name' : sameEmail ? 'email' : 'domain'
  }));
}

function insertStatus(run, id, from, to, note, actor) {
  return run(`insert into partner_status_history (partner_id, from_status, to_status, note, actor, channel)
    values ($1,$2,$3,$4,$5,$6)`, [id, from, to, note, actor.userId, actor.channel]);
}

export async function createPartner(event, body, transact = withTransaction) {
  const actor = authorize(event);
  const input = readCreate(body);
  const id = input.id ?? randomUUID();
  const { fields, status, followUpOn, followUpOwner } = input;
  const hash = createHash('sha256').update(JSON.stringify({ fields, status, followUpOn, followUpOwner })).digest('hex');
  return transact(async ({ query: run }) => {
    const replay = async () => {
      const [existing] = await rowsOf(run, 'select create_hash from partners where id=$1', [id]);
      if (!existing) return null;
      if (existing.create_hash !== hash) throw new PartnerError('This id was already used for a different partner. Use a new id.', 409);
      return { partner: await readPartner(run, id), duplicates: [], created: false };
    };
    const replayed = await replay();
    if (replayed) return replayed;

    const duplicates = await findDuplicates(run, id, fields);
    if (duplicates.length && !input.allowDuplicate) {
      const found = duplicates.map((row) => `${row.orgName} (same ${row.matchedOn}, id ${row.id})`).join('; ');
      throw new PartnerError(`Possible duplicate of ${found}. Nothing was saved. Send allowDuplicate: true to save it anyway.`, 409);
    }

    const keys = Object.keys(COLUMNS);
    const values = [id, orgNameKey(fields.orgName), domainsOf(fields), status, followUpOn, followUpOwner, hash, actor.userId,
      ...keys.map((key) => toParam(key, fields[key]))];
    const inserted = await run(`insert into partners (id, org_name_key, domains, status, follow_up_on, follow_up_owner,
        create_hash, created_by, ${keys.map((key) => COLUMNS[key]).join(', ')})
      values (${values.map((_, index) => `$${index + 1}`).join(',')}) on conflict (id) do nothing returning id`, values);
    // The same create raced this one and won.
    if (!inserted.rows.length) return replay();
    await insertStatus(run, id, null, status, null, actor);
    await audit(run, id, actor, 'create', { fields: Object.keys(fields).filter((key) => fields[key]?.length !== 0 && fields[key] !== null) });
    return { partner: await readPartner(run, id), duplicates, created: true };
  });
}

export async function updatePartner(event, id, body, transact = withTransaction) {
  const fields = readUpdate(body);
  let duplicates = [];
  const result = await change(event, id, 'update', async (run, row) => {
    const next = Object.fromEntries(['orgName', 'contactEmail', 'websiteUrl']
      .map((key) => [key, key in fields ? fields[key] : row[COLUMNS[key]]]));
    const sets = { org_name_key: orgNameKey(next.orgName), domains: domainsOf(next) };
    for (const [key, value] of Object.entries(fields)) sets[COLUMNS[key]] = toParam(key, value);
    const names = Object.keys(sets);
    await run(`update partners set ${names.map((name, index) => `${name}=$${index + 2}`).join(', ')} where id=$1`,
      [row.id, ...Object.values(sets)]);
    if (['orgName', 'contactEmail', 'websiteUrl'].some((key) => key in fields)) {
      duplicates = await findDuplicates(run, row.id, next);
    }
    // Names only: the log should not keep contact details that were removed.
    return { fields: Object.keys(fields) };
  }, transact);
  return { ...result, duplicates };
}

export function setPartnerStatus(event, id, body, transact = withTransaction) {
  const { status, note } = readStatus(body);
  return change(event, id, 'status', async (run, row, actor) => {
    if (row.status === status) return null;
    await run('update partners set status=$2 where id=$1', [row.id, status]);
    await insertStatus(run, row.id, row.status, status, note, actor);
    return { from: row.status, to: status };
  }, transact);
}

function saveFollowUp(run, id, { followUpOn, followUpOwner }) {
  return run('update partners set follow_up_on=$2, follow_up_owner=$3 where id=$1', [id, followUpOn, followUpOwner]);
}

export function setPartnerFollowUp(event, id, body, transact = withTransaction) {
  const followUp = readFollowUp(body);
  return change(event, id, 'follow_up', async (run, row) => {
    await saveFollowUp(run, row.id, followUp);
    return followUp;
  }, transact);
}

/** Save under a caller-chosen id: a retry changes nothing, and sending it again with new details corrects it. */
async function upsertChild(run, table, id, partner, columns, actor) {
  const names = Object.keys(columns);
  const at = (index) => `$${index + 4}`;
  const { rows } = await run(`insert into ${table} as t (id, partner_id, created_by, ${names.join(', ')})
    values ($1,$2,$3,${names.map((_, index) => at(index)).join(',')})
    on conflict (id) do update set ${names.map((name) => `${name}=excluded.${name}`).join(', ')}
    where t.partner_id=excluded.partner_id
      and (${names.map((name) => `t.${name}`).join(', ')}) is distinct from (${names.map((name) => `excluded.${name}`).join(', ')})
    returning id`, [id, partner, actor.userId, ...Object.values(columns)]);
  if (rows.length) return true;
  const [existing] = await rowsOf(run, `select partner_id from ${table} where id=$1`, [id]);
  if (existing.partner_id !== partner) throw new PartnerError('This id was already used for another partner. Use a new id.', 409);
  return false;
}

export function savePartnerOutreach(event, id, entryId, body, transact = withTransaction, now = new Date()) {
  const outreachId = partnerId(entryId, 'Outreach id');
  const { entry, followUp } = readOutreach(body, chicagoToday(now));
  return change(event, id, 'outreach', async (run, row, actor) => {
    const saved = await upsertChild(run, 'partner_outreach', outreachId, row.id, {
      occurred_on: entry.occurredOn, channel: entry.channel, direction: entry.direction, summary: entry.summary, next_step: entry.nextStep
    }, actor);
    // A late retry must not undo a follow-up date set since.
    if (!saved) return null;
    if (followUp) await saveFollowUp(run, row.id, followUp);
    return { id: outreachId, occurredOn: entry.occurredOn, channel: entry.channel, direction: entry.direction, ...(followUp ?? {}) };
  }, transact);
}

export function savePartnerPack(event, id, packId, body, transact = withTransaction, now = new Date()) {
  const savedId = partnerId(packId, 'Pack id');
  const pack = readPack(body, chicagoToday(now));
  return change(event, id, 'pack', async (run, row, actor) => {
    const saved = await upsertChild(run, 'partner_packs', savedId, row.id, {
      sent_on: pack.sentOn, carrier: pack.carrier, tracking: pack.tracking, contents: JSON.stringify(pack.contents),
      extra_packets: pack.extraPackets, cards: pack.cards
    }, actor);
    return saved ? { id: savedId, ...pack } : null;
  }, transact);
}

const saveJson = (column, action, read) => (event, id, body, transact = withTransaction, now = new Date()) =>
  change(event, id, action, async (run, row) => {
    await run(`update partners set ${column}=$2 where id=$1`, [row.id, JSON.stringify(read(row[column], body, chicagoToday(now)))]);
    return body;
  }, transact);

export const savePartnerSign = saveJson('sign', 'sign', readSign);
export const savePartnerListing = saveJson('listing', 'listing', readListing);

export function saveSatelliteCommitment(event, id, rawSeason, body, transact = withTransaction, now = new Date()) {
  const season = readSeason(rawSeason);
  return change(event, id, 'satellite', async (run, row) => {
    const [saved] = await rowsOf(run, `select ${COMMITMENT} from partner_satellite_commitments
      where partner_id=$1 and season=$2`, [row.id, season]);
    const next = readCommitment(saved ?? {}, body, chicagoToday(now));
    await run(`insert into partner_satellite_commitments (partner_id, season, status, plants_committed, variety, expected_return,
        return_method, returned_on, quantity_received, quality_notes, isolation_notes)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      on conflict (partner_id, season) do update set status=excluded.status, plants_committed=excluded.plants_committed,
        variety=excluded.variety, expected_return=excluded.expected_return, return_method=excluded.return_method,
        returned_on=excluded.returned_on, quantity_received=excluded.quantity_received, quality_notes=excluded.quality_notes,
        isolation_notes=excluded.isolation_notes, updated_at=now()`,
    [row.id, season, next.status, next.plantsCommitted, next.variety, next.expectedReturn, next.returnMethod, next.returnedOn,
      next.quantityReceived, next.qualityNotes, next.isolationNotes]);
    return { season, ...body };
  }, transact);
}

export function savePartnerPublicProfile(event, id, body, transact = withTransaction, now = new Date()) {
  return change(event, id, 'public_profile', async (run, row) => {
    const profile = readPublicProfile(body, [row.primary_type, ...row.tags], chicagoToday(now));
    await run(`update partners set public_display=$2, public_map=$3, public_before_listed=$4, public_name=$5, public_city=$6,
        public_region=$7, public_country=$8, public_blurb=$9, public_website_url=$10, public_map_precision=$11, public_lat=$12,
        public_lng=$13, public_granted_on=$14, public_granted_by=$15 where id=$1`,
    [row.id, profile.partnersPage, profile.map, profile.showBeforeListed, profile.name, profile.city, profile.region,
      profile.country, profile.blurb, profile.websiteUrl, profile.mapPrecision, profile.lat, profile.lng,
      profile.grantedOn, profile.grantedBy]);
    // The whole approved text, so what was approved and when can always be shown.
    return profile;
  }, transact);
}

export function getPartner(event, id, run = query) {
  authorize(event);
  return readPartner(run, partnerId(id)).then((partner) => ({ partner }));
}

function whereFor(filters, today) {
  const params = [];
  const bind = (value) => `$${params.push(value)}`;
  const clauses = [];
  if (filters.search) {
    const like = bind(`%${filters.search.replace(/[\\%_]/g, '\\$&')}%`);
    const columns = ['p.org_name', 'p.contact_name', 'p.contact_email', 'p.website_url', 'p.public_name', 'p.public_city',
      "p.mailing_address->>'city'", "p.garden_location->>'city'"];
    clauses.push(`(${columns.map((column) => `${column} ilike ${like}`).join(' or ')})`);
  }
  if (filters.type) {
    const type = bind(filters.type);
    clauses.push(`(p.primary_type=${type} or ${type}=any(p.tags))`);
  }
  if (filters.status) clauses.push(`p.status=${bind(filters.status)}`);
  if (filters.source) clauses.push(`p.source=${bind(filters.source)}`);
  if (filters.followUp === 'overdue') clauses.push(`p.follow_up_on < ${bind(today)}`);
  if (filters.followUp === 'due') clauses.push(`p.follow_up_on <= ${bind(today)}`);
  // The same bounds as the report's followUpsDueThisWeek, which links here.
  if (filters.followUp === 'this_week') clauses.push(`p.follow_up_on between ${bind(today)} and ${bind(addDays(today, 7))}`);
  if (filters.followUp === 'week') clauses.push(`p.follow_up_on <= ${bind(addDays(today, 7))}`);
  if (filters.followUp === 'scheduled') clauses.push('p.follow_up_on is not null');
  if (filters.followUp === 'none') clauses.push('p.follow_up_on is null');
  return { sql: clauses.length ? `where ${clauses.join(' and ')}` : '', params };
}

const ORDER = {
  follow_up: 'p.follow_up_on asc nulls last, lower(p.org_name), p.id',
  name: 'lower(p.org_name), p.id',
  updated: 'p.updated_at desc, p.id'
};

export async function listPartners(event, run = query, now = new Date()) {
  authorize(event);
  const filters = readListQuery(event.queryStringParameters ?? {});
  const today = chicagoToday(now);
  const where = whereFor(filters, today);
  const [{ total }] = await rowsOf(run, `select count(*)::int as total from partners p ${where.sql}`, where.params);
  const rows = await rowsOf(run, `select ${SUMMARY} ${FROM} ${where.sql} order by ${ORDER[filters.sort]}
    limit ${filters.limit} offset ${filters.offset}`, where.params);
  const partners = rows.map((row) => ({ ...row, followUpOverdue: Boolean(row.followUpOn && row.followUpOn < today) }));
  return { partners, total, limit: filters.limit, offset: filters.offset };
}

export async function getPartnerReport(event, run = query, now = new Date()) {
  authorize(event);
  const today = chicagoToday(now);
  const weekEnd = addDays(today, 7);
  const [counts] = await rowsOf(run, `select count(*)::int as total,
      count(*) filter (where sign->>'postedOn' is not null)::int as "signsPosted",
      count(*) filter (where sign->>'sentOn' is not null)::int as "signsSent",
      count(*) filter (where listing->>'ourListedOn' is not null and listing->>'theirVerifiedOn' is not null)::int as "listingsVerifiedBothWays",
      count(*) filter (where follow_up_on < $1)::int as "followUpsOverdue",
      count(*) filter (where follow_up_on between $1 and $2)::int as "followUpsDueThisWeek"
    from partners`, [today, weekEnd]);
  const [packs] = await rowsOf(run, `select count(*)::int as "packsSent", count(distinct partner_id)::int as "partnersSentPacks"
    from partner_packs`);
  const [satellite] = await rowsOf(run, `select
      count(distinct partner_id) filter (where status='active')::int as "activeSatelliteGrowers",
      coalesce(sum(plants_committed) filter (where status in ('agreed','active')), 0)::int as "plantsCommitted"
    from partner_satellite_commitments`);
  const tally = async (sql, keys) => {
    const found = new Map((await rowsOf(run, sql)).map((row) => [row.key, row.count]));
    return Object.fromEntries(keys.map((key) => [key, found.get(key) ?? 0]));
  };
  return {
    asOf: today,
    weekEnd,
    ...counts,
    ...packs,
    ...satellite,
    byStatus: await tally('select status as key, count(*)::int as count from partners group by 1', STATUSES),
    // Primary type or tag, as the list's type filter matches, so these can add up to more than the total.
    byType: await tally(`select key, count(distinct id)::int as count
      from partners, unnest(array_append(tags, primary_type)) as key group by 1`, PARTNER_TYPES),
    commitmentsByStatus: await tally('select status as key, count(*)::int as count from partner_satellite_commitments group by 1',
      ['asked', 'agreed', 'declined', 'active', 'completed'])
  };
}

const EXPORT_LIMIT = 5000;
const EXPORT_COLUMNS = [
  ['Organization', (row) => row.orgName],
  ['Contact', (row) => row.contactName],
  ['Email', (row) => row.contactEmail],
  ['Phone', (row) => row.contactPhone],
  ['Address 1', (row) => row.mailingAddress?.line1],
  ['Address 2', (row) => row.mailingAddress?.line2],
  ['City', (row) => row.mailingAddress?.city],
  ['State', (row) => row.mailingAddress?.region],
  ['ZIP', (row) => row.mailingAddress?.postalCode],
  ['Country', (row) => row.mailingAddress?.country],
  ['Type', (row) => row.primaryType],
  ['Status', (row) => row.status],
  ['Follow up', (row) => row.followUpOn],
  ['Last pack sent', (row) => row.lastPack?.sentOn],
  ['Last pack contents', (row) => row.lastPack?.contents
    .map((item) => `${item.quantity} x ${[item.crop, item.variety].filter(Boolean).join(' ')}`).join('; ')]
];

/** Mailing labels and pack lists, with the list's filters. */
export async function exportPartners(event, run = query, now = new Date()) {
  authorize(event);
  const filters = readListQuery(event.queryStringParameters ?? {});
  const where = whereFor(filters, chicagoToday(now));
  const rows = await rowsOf(run, `select p.org_name as "orgName", p.contact_name as "contactName", p.contact_email as "contactEmail",
      p.contact_phone as "contactPhone", p.mailing_address as "mailingAddress", p.primary_type as "primaryType", p.status,
      ${isoDay('p.follow_up_on')} as "followUpOn",
      (select json_build_object('sentOn', ${isoDay('k.sent_on')}, 'contents', k.contents) from partner_packs k
        where k.partner_id=p.id order by k.sent_on desc, k.created_at desc limit 1) as "lastPack"
    from partners p ${where.sql} order by ${ORDER[filters.sort]} limit ${EXPORT_LIMIT + 1}`, where.params);
  if (rows.length > EXPORT_LIMIT) throw new PartnerError(`More than ${EXPORT_LIMIT} partners match. Narrow the filters.`);
  const lines = [EXPORT_COLUMNS.map(([title]) => title), ...rows.map((row) => EXPORT_COLUMNS.map(([, read]) => read(row)))];
  return {
    filename: `partners-${chicagoToday(now)}.csv`,
    count: rows.length,
    csv: `${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`
  };
}
