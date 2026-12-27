/**
 * Partner outreach tools (docs/mcp-server.md, "Partners"). The admin API
 * (services/admin-api/src/services/partners.mjs) validates, keeps the history
 * and audits; these shape the arguments and find a city for a map pin.
 */

import { z } from 'zod';
import { READ, WRITE, ToolError, defined, guarded, uuid } from '../shared.mjs';

const TYPES = ['satellite_grower', 'community_garden', 'school', 'food_pantry', 'animal_sanctuary', 'seed_donor',
  'nonprofit', 'for_profit_resource_sharer'];
const STATUSES = ['prospect', 'contacted', 'replied', 'pack_sent', 'listed', 'active_satellite', 'declined', 'paused', 'inactive'];
const SOURCES = ['inbound', 'outbound', 'referral'];

const day = (what) => z.iso.date().describe(`${what} (YYYY-MM-DD).`);
const optionalDay = (what) => day(what).nullable().optional();
const words = (max, what) => z.string().max(max).nullable().optional().describe(what);
const url = (what) => z.url({ protocol: /^https?$/ }).max(500).nullable().optional().describe(what);
const partner_id = uuid('partner');
const type = z.enum(TYPES);
const RETRY_WRITE = { ...WRITE, idempotentHint: true };

const address = z.strictObject({
  line1: words(200, 'Street line 1.'),
  line2: words(200, 'Street line 2.'),
  city: words(100, 'City.'),
  region: words(100, 'State (two letters in the US) or region.'),
  postal_code: words(20, 'ZIP or postal code.'),
  country: z.string().length(2).optional().describe('Two-letter country code. Default US.')
}).nullable().optional();
const toAddress = (value) => {
  if (!value) return value;
  const { postal_code: postalCode, ...rest } = value;
  return defined({ ...rest, postalCode });
};

const recordShape = {
  org_name: z.string().trim().min(1).max(200).describe('Organization name.'),
  primary_type: type.describe('Main type. for_profit_resource_sharer is not a partnership and is never shown publicly.'),
  source: z.enum(SOURCES).describe('How the relationship started.'),
  source_detail: words(500, 'Where it came from, e.g. website form or personal intro.'),
  tags: z.array(type).max(TYPES.length).optional().describe('Secondary types, e.g. a sanctuary that is also a satellite_grower. Replaces the list.'),
  contact_name: words(200, 'Contact person.'),
  contact_email: z.email().max(254).nullable().optional(),
  contact_phone: words(40, 'Phone.'),
  mailing_address: address.describe('Private. Replaces the whole address.'),
  garden_location: address.describe('Private. Where the garden is, if different. Replaces the whole address.'),
  website_url: url('Their website.'),
  social_urls: z.array(z.url()).max(10).optional().describe('Replaces the list.'),
  notes: words(10000, 'Private operator notes. Replaces the notes, so read them first to add to them.'),
  reply_summary: words(4000, 'What they said, in short.'),
  our_commitments: words(4000, 'What we said we would do.'),
  their_commitments: words(4000, 'What they said they would do.')
};

const toRecord = (args) => defined({
  orgName: args.org_name,
  primaryType: args.primary_type,
  source: args.source,
  sourceDetail: args.source_detail,
  tags: args.tags,
  contactName: args.contact_name,
  contactEmail: args.contact_email,
  contactPhone: args.contact_phone,
  mailingAddress: toAddress(args.mailing_address),
  gardenLocation: toAddress(args.garden_location),
  websiteUrl: args.website_url,
  socialUrls: args.social_urls,
  notes: args.notes,
  replySummary: args.reply_summary,
  ourCommitments: args.our_commitments,
  theirCommitments: args.their_commitments
});

const paging = {
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0).describe('Skip this many, to read the next page.')
};

export function registerPartnerTools(r, { backends, logger, locateSeedPin }) {
  const admin = { backends, services: ['admin'] };
  const request = (path = '', options = {}) => backends.request('admin', { path: `/admin/partners${path}`, ...options });
  const put = (path, body) => request(path, { method: 'PUT', body });
  const tool = (name, title, description, inputSchema, annotations, run) => r.register(
    name, { title, description, inputSchema: z.strictObject(inputSchema), annotations }, guarded(run, logger), admin
  );

  tool('list_partners', 'List partners',
    'Partner organizations and outreach prospects, as compact rows, soonest follow-up first. Private contact details: do not publish them.',
    {
      type: type.optional().describe('Primary type or tag.'),
      status: z.enum(STATUSES).optional(),
      source: z.enum(SOURCES).optional(),
      follow_up: z.enum(['overdue', 'due', 'this_week', 'week', 'scheduled', 'none']).optional()
        .describe('overdue: before today. due: today or earlier. this_week: today through 7 days from now, as the report counts it. week: within 7 days or earlier, so overdue too. scheduled: has a date. none: has no date.'),
      search: z.string().max(200).optional().describe('Name, contact, email, website or city.'),
      sort: z.enum(['follow_up', 'name', 'updated']).default('follow_up'),
      ...paging
    }, READ,
    ({ follow_up: followUp, ...query }) => request('', { query: { ...query, followUp } }));

  tool('search_partners', 'Search partners', 'Find a partner by name, contact, email, website domain or city.',
    { query: z.string().trim().min(1).max(200), ...paging }, READ,
    ({ query: search, limit, offset }) => request('', { query: { search, sort: 'name', limit, offset } }));

  tool('get_partner', 'Get a partner',
    'One partner in full: contact details, outreach log, status history, seed packs, sign, website listings, satellite commitments, public profile and recent changes. Private.',
    { partner_id }, READ, ({ partner_id: id }) => request(`/${id}`));

  tool('get_partner_report', 'Partner report',
    'Counts by status and type (a partner counts under its primary type and each tag), packs sent, signs posted, listings verified both ways, satellite growers and follow-ups overdue or due this week.',
    {}, READ, () => request('/report'));

  tool('create_partner', 'Add a partner',
    'Add an organization. If one with the same name, email or domain exists, nothing is saved and the match is returned: ' +
    'check it with get_partner, then either update that one or repeat with allow_duplicate. ' +
    'Donors who only give money belong in the donation records, not here.',
    {
      id: z.guid().describe('Fresh UUID per partner. Reuse it only to retry the same create, so it is saved once.'),
      ...recordShape,
      status: z.enum(STATUSES).default('prospect'),
      follow_up_on: optionalDay('Next follow-up'),
      follow_up_owner: words(200, 'Who follows up.'),
      allow_duplicate: z.boolean().default(false)
    }, RETRY_WRITE,
    ({ id, status, follow_up_on: followUpOn, follow_up_owner: followUpOwner, allow_duplicate: allowDuplicate, ...rest }) =>
      request('', { method: 'POST', body: defined({ id, ...toRecord(rest), status, followUpOn, followUpOwner, allowDuplicate }) }));

  tool('update_partner', 'Update a partner',
    'Change only the given fields; null clears one. Status, follow-up, packs, sign, listing, satellite and public details have their own tools. ' +
    'Returns possible duplicates as a warning.',
    { partner_id, ...z.object(recordShape).partial().shape }, RETRY_WRITE,
    ({ partner_id: id, ...rest }) => put(`/${id}`, toRecord(rest)));

  tool('set_partner_status', 'Set a partner\'s status',
    'Move a partner along the pipeline: prospect, contacted, replied, pack_sent, listed, active_satellite; or declined, paused, inactive. ' +
    'Earlier statuses stay in the history. Partners with public permission appear on the site from listed on, and disappear when declined, paused or inactive.',
    { partner_id, status: z.enum(STATUSES), note: words(2000, 'Why.') }, RETRY_WRITE,
    ({ partner_id: id, status, note }) => request(`/${id}/status`, { method: 'POST', body: defined({ status, note }) }));

  tool('log_partner_outreach', 'Log partner outreach',
    'Record an email, call or visit, optionally with the next follow-up date. Does not send anything or change the status.',
    {
      partner_id,
      id: z.guid().describe('Fresh UUID per entry. Reuse it only to retry this entry, or to correct it.'),
      occurred_on: day('When it happened'),
      channel: z.enum(['email', 'call', 'in_person']),
      direction: z.enum(['inbound', 'outbound']).describe('inbound: they contacted us.'),
      summary: z.string().trim().min(1).max(4000),
      next_step: words(1000, 'What happens next.'),
      follow_up_on: optionalDay('Next follow-up. Leave out to keep the current one, null to clear it'),
      follow_up_owner: words(200, 'Who follows up.')
    }, RETRY_WRITE,
    ({ partner_id: partner, id, occurred_on: occurredOn, channel, direction, summary, next_step: nextStep,
      follow_up_on: followUpOn, follow_up_owner: followUpOwner }) =>
      put(`/${partner}/outreach/${id}`,
        defined({ occurredOn, channel, direction, summary, nextStep, followUpOn, followUpOwner })));

  tool('set_partner_followup', 'Set a partner follow-up', 'Set the next follow-up date and who does it, or clear it with null.',
    { partner_id, follow_up_on: day('Next follow-up').nullable(), follow_up_owner: words(200, 'Who follows up.') }, RETRY_WRITE,
    ({ partner_id: id, follow_up_on: followUpOn, follow_up_owner: followUpOwner }) =>
      put(`/${id}/follow-up`, defined({ followUpOn, followUpOwner })));

  tool('record_partner_pack', 'Record a seed pack',
    'Record seeds sent to a partner. Does not change the status: use set_partner_status with pack_sent too.',
    {
      partner_id,
      id: z.guid().describe('Fresh UUID per pack. Reuse it only to retry, or to correct this pack (send every field again).'),
      sent_on: day('When it was sent'),
      contents: z.array(z.strictObject({
        crop: z.string().trim().min(1).max(100),
        variety: words(100, 'Variety.'),
        quantity: z.number().int().positive().max(1_000_000).describe('Packets.'),
        source: z.enum(['harvested', 'donated']).describe('harvested by us, or donated seed.')
      })).min(1).max(50),
      extra_packets: z.number().int().min(0).max(1_000_000).optional().describe('Extra packets for them to pass on.'),
      cards: z.array(z.string().trim().min(1).max(100)).max(20).optional().describe('Safety or planting cards included, by name. Leave out for none.'),
      carrier: words(100, 'Carrier.'),
      tracking: words(100, 'Tracking number.')
    }, RETRY_WRITE,
    ({ partner_id: partner, id, sent_on: sentOn, extra_packets: extraPackets, ...rest }) =>
      put(`/${partner}/packs/${id}`, defined({ ...rest, sentOn, extraPackets })));

  tool('record_partner_sign', 'Record a partner\'s sign', 'Set when a garden sign was offered, sent or confirmed posted. Changes only the given fields.',
    {
      partner_id,
      offered_on: optionalDay('Offered'),
      sent_on: optionalDay('Sent'),
      posted_on: optionalDay('Confirmed posted'),
      photo_url: url('Photo of the sign.'),
      photo_permission: z.boolean().optional().describe('They agreed we may use the photo.')
    }, RETRY_WRITE,
    ({ partner_id: id, offered_on: offeredOn, sent_on: sentOn, posted_on: postedOn, photo_url: photoUrl, photo_permission: photoPermission }) =>
      put(`/${id}/sign`, defined({ offeredOn, sentOn, postedOn, photoUrl, photoPermission })));

  tool('record_partner_listing', 'Record website listings',
    'Record where we list them and where they list us. Only set their_verified_on after checking their page. Changes only the given fields. ' +
    'This is a record: set_partner_public_permission is what puts them on our site.',
    {
      partner_id,
      our_url: url('The page on oliviasgarden.org that lists them.'),
      our_listed_on: optionalDay('When we listed them'),
      their_url: url('The page on their site that lists us.'),
      their_listed_on: optionalDay('When they listed us'),
      their_verified_on: optionalDay('When their listing was checked'),
      logo_permission: z.boolean().optional().describe('They agreed we may use their logo.'),
      logo_url: url('Their logo file.')
    }, RETRY_WRITE,
    ({ partner_id: id, our_url: ourUrl, our_listed_on: ourListedOn, their_url: theirUrl, their_listed_on: theirListedOn,
      their_verified_on: theirVerifiedOn, logo_permission: logoPermission, logo_url: logoUrl }) =>
      put(`/${id}/listing`, defined({ ourUrl, ourListedOn, theirUrl, theirListedOn, theirVerifiedOn, logoPermission, logoUrl })));

  tool('record_satellite_commitment', 'Record a satellite commitment',
    'Record growing okra for seed in one year: what was asked, agreed and returned. Changes only the given fields; other years are kept. ' +
    'Does not change the partner\'s status.',
    {
      partner_id,
      season: z.number().int().min(2000).max(2099).describe('Growing year, e.g. 2027.'),
      status: z.enum(['asked', 'agreed', 'declined', 'active', 'completed']).optional().describe('Required the first time for a year.'),
      plants_committed: z.number().int().min(0).max(1_000_000).nullable().optional().describe('Plants dedicated to seed.'),
      variety: words(100, 'Variety.'),
      expected_return: words(200, 'Expected seed, e.g. about 1 lb.'),
      return_method: words(200, 'How it comes back.'),
      returned_on: optionalDay('Returned'),
      quantity_received: words(200, 'What arrived.'),
      quality_notes: words(2000, 'Quality of the seed.'),
      isolation_notes: words(2000, 'Isolation or cross-pollination.')
    }, RETRY_WRITE,
    ({ partner_id: id, season, plants_committed: plantsCommitted, expected_return: expectedReturn, return_method: returnMethod,
      returned_on: returnedOn, quantity_received: quantityReceived, quality_notes: qualityNotes, isolation_notes: isolationNotes, ...rest }) =>
      put(`/${id}/satellite/${season}`, defined({
        ...rest, plantsCommitted, expectedReturn, returnMethod, returnedOn, quantityReceived, qualityNotes, isolationNotes
      })));

  tool('set_partner_public_permission', 'Set what is public about a partner',
    'Publishes to the public website. Sets the whole public profile at once: anything left out is cleared. Use it only when the partner ' +
    'approved exactly this text, and confirm with the operator first. Partners page and map are separate permissions; both false withdraws them. ' +
    'The map pin follows from this: there is no separate pin to add. Never put a street address, email, phone or contact name in these fields.',
    {
      partner_id,
      partners_page: z.boolean().describe('Show on the partners page.'),
      map: z.boolean().describe('Show a pin on the okra map.'),
      public_name: words(200, 'Required when either is on.'),
      public_city: words(100, 'Required for a pin.'),
      public_region: words(100, 'State (two letters in the US) or region.'),
      public_country: z.string().length(2).optional().describe('Default US.'),
      public_blurb: words(600, 'The exact approved text.'),
      public_website_url: url('Website to link to.'),
      granted_on: optionalDay('When permission was given'),
      granted_by: words(200, 'Who gave it. Private.'),
      exact_text_approved: z.boolean().default(false).describe('True only if they approved this exact text.'),
      show_before_listed: z.boolean().default(false).describe('Show even though the status is not yet listed.'),
      exact_location: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional()
        .describe('Pin this exact garden location. Only if they approved showing exactly where it is. Otherwise the pin is placed in the city.')
    }, { ...RETRY_WRITE, destructiveHint: true, openWorldHint: true },
    async (args) => {
      let location = {};
      if (args.map && args.exact_location) {
        location = { mapPrecision: 'exact', mapLocation: args.exact_location, exactLocationApproved: true };
      } else if (args.map) {
        const found = args.public_city ? await locateCity(locateSeedPin, args) : null;
        if (!found) throw new ToolError('Could not find that city, so nothing was saved. Check public_city, public_region and public_country.');
        location = { mapPrecision: 'city', mapLocation: { lat: found.lat, lng: found.lng } };
      }
      return put(`/${args.partner_id}/public`, defined({
        partnersPage: args.partners_page, map: args.map, name: args.public_name, city: args.public_city, region: args.public_region,
        country: args.public_country, blurb: args.public_blurb, websiteUrl: args.public_website_url, grantedOn: args.granted_on,
        grantedBy: args.granted_by, exactTextApproved: args.exact_text_approved, showBeforeListed: args.show_before_listed, ...location
      }));
    });
}

/** The seed pin locator (../seed-pins.mjs), given only a public city: never the partner's private address. */
function locateCity(locateSeedPin, { public_city: city, public_region: region, public_country: country = 'US' }) {
  return locateSeedPin({ fulfillmentMethod: 'mail', pinVisibility: 'anonymous', shippingAddress: { city, region, country } });
}
