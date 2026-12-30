import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Button, Card, FormFeedback, PageHeading } from '@olivias/ui';
import { ApiError } from '../api';
import type { AdminSession } from '../auth/session';
import {
  PARTNER_SOURCES,
  PARTNER_STATUSES,
  PARTNER_TYPES,
  getPartner,
  savePartnerPart,
  setPartnerStatus,
  updatePartner,
  type PackItem,
  type Partner,
  type PartnerAddress,
  type PartnerOutreach,
  type PartnerPack,
  type PartnerResult,
  type SatelliteCommitment,
} from '../partners-api';
import { findCityLocation } from '../services/seed-pin-geocoder';
import { accountingRange } from './accounting-range';
import { PartnerForm, type Field, type FieldValues } from './PartnerForm';
import { RECORD_FIELDS, recordBody, recordValues, showDate } from './partner-fields';

const CHANNELS = { email: 'Email', call: 'Call', in_person: 'In person' };
const DIRECTIONS = { outbound: 'Outbound', inbound: 'Inbound' };
const COMMITMENTS = { asked: 'Asked', agreed: 'Agreed', active: 'Growing', completed: 'Completed', declined: 'Declined' };
const SEED_SOURCES = { harvested: 'Harvested by us', donated: 'Donated seed' };

const STATUS_FIELDS: Field[] = [
  { name: 'status', label: 'Status', kind: 'select', options: PARTNER_STATUSES, required: true },
  { name: 'note', label: 'Note', maxLength: 2000 },
];
const FOLLOW_UP_FIELDS: Field[] = [
  { name: 'followUpOn', label: 'Next follow-up', kind: 'date' },
  { name: 'followUpOwner', label: 'Owner', maxLength: 200 },
];
const pastDate = (name: string, label: string, today: string, required = false): Field => ({ name, label, kind: 'date', max: today, required });

const exactPin = { map: true, mapPrecision: 'exact' };

/** Saves one part, shows the result, and keeps every other form as it is. */
type Save = (part: string, work: () => Promise<PartnerResult>) => Promise<void>;
interface PanelProps { partner: Partner; token: string; today: string; save: Save }

const keyOf = (value: unknown) => JSON.stringify(value);

/** Folded until needed. The summary says what is inside, so most visits never open it. */
function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return <details className="admin-partners__panel">
    <summary><h2>{title}</h2> <span className="admin-partners__note">{note}</span></summary>
    <div className="admin-stack">{children}</div>
  </details>;
}

const address = (value: PartnerAddress | null) => value
  && [value.line1, value.line2, value.city, [value.region, value.postalCode].filter(Boolean).join(' '), value.country !== 'US' && value.country].filter(Boolean).join(', ');

/** What happens next. The two forms open one at a time, so the outreach stays in reach on a phone. */
function NextStep({ partner, token, today, save }: PanelProps) {
  const [editing, setEditing] = useState<'follow-up' | 'status'>();
  const close = () => setEditing(undefined);
  const overdue = partner.followUpOn !== null && partner.followUpOn < today;
  return <Card title="Next step">
    <div className="admin-stack">
      <p className={`admin-partners__follow-up ${overdue ? 'is-overdue' : ''}`.trim()}>{partner.followUpOn
        ? `${overdue ? 'Follow-up is overdue: ' : 'Follow up '}${showDate(partner.followUpOn)}${partner.followUpOwner ? ` (${partner.followUpOwner})` : ''}`
        : 'No follow-up set'}</p>
      {!editing && <div className="admin-partner-form__actions">
        <Button size="sm" variant="outline" onClick={() => setEditing('follow-up')}>{partner.followUpOn ? 'Change follow-up' : 'Set follow-up'}</Button>
        <Button size="sm" variant="outline" onClick={() => setEditing('status')}>Change status</Button>
      </div>}
      {editing === 'follow-up' && <PartnerForm focus label="Follow-up" fields={FOLLOW_UP_FIELDS} submit="Save follow-up" onCancel={close}
        values={{ followUpOn: partner.followUpOn, followUpOwner: partner.followUpOwner }}
        onSave={async (all) => {
          await save('follow-up', () => savePartnerPart(token, partner.id, 'follow-up', all));
          close();
        }} />}
      {editing === 'status' && <PartnerForm focus label="Change status" fields={STATUS_FIELDS} values={{ status: partner.status }} submit="Save status" onCancel={close}
        onSave={async (all) => {
          await save('status', () => setPartnerStatus(token, partner.id, all));
          close();
        }} />}
    </div>
  </Card>;
}

/** The private details, to read. Editing is in the Details section. */
function About({ partner }: { partner: Partner }) {
  const web = partner.websiteUrl && /^https?:/i.test(partner.websiteUrl) ? partner.websiteUrl : null;
  const rows: Array<[string, ReactNode]> = [
    ['Contact', partner.contactName],
    ['Email', partner.contactEmail && <a href={`mailto:${partner.contactEmail}`}>{partner.contactEmail}</a>],
    ['Phone', partner.contactPhone && <a href={`tel:${partner.contactPhone.replace(/[^\d+]/g, '')}`}>{partner.contactPhone}</a>],
    ['Website', web && <a href={web} target="_blank" rel="noopener noreferrer">{web.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}</a>],
    ['Mailing address', address(partner.mailingAddress)],
    ['Garden', address(partner.gardenLocation)],
    ['They said', partner.replySummary],
    ['We will', partner.ourCommitments],
    ['They will', partner.theirCommitments],
    ['Notes', partner.notes],
  ];
  const known = rows.filter(([, value]) => value);
  return <Card title="About">
    {known.length ? <dl className="admin-partners__about">{known.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      : <p>No contact details yet. Add them under Details.</p>}
  </Card>;
}

function Outreach({ partner, token, today, save }: PanelProps) {
  const [editing, setEditing] = useState<PartnerOutreach>();
  // A new id per entry, kept when a save has to be retried.
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [adding, setAdding] = useState(false);
  const id = editing?.id ?? draftId;
  const close = () => { setEditing(undefined); setAdding(false); };
  const fields: Field[] = [
    pastDate('occurredOn', 'Date', today, true),
    { name: 'channel', label: 'How', kind: 'select', options: CHANNELS, required: true },
    { name: 'direction', label: 'Direction', kind: 'select', options: DIRECTIONS, required: true },
    { name: 'summary', label: 'Summary', kind: 'area', required: true, maxLength: 4000 },
    { name: 'nextStep', label: 'Next step', maxLength: 1000 },
    ...(editing ? [] : [
      { name: 'followUpOn', label: 'Set follow-up', kind: 'date', hint: 'Blank keeps the current date' } as Field,
    ]),
  ];
  const timeline = [
    ...partner.outreach.map((entry) => ({ at: entry.occurredOn, key: entry.id, entry, change: null })),
    ...partner.statusHistory.map((change, index) => ({ at: change.changedAt, key: `status-${index}`, entry: null, change })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return <>
    {!editing && !adding && <div><Button size="sm" onClick={() => setAdding(true)}>Log outreach</Button></div>}
    {(editing || adding) && <PartnerForm focus key={id} label={editing ? 'Edit outreach' : 'Log outreach'} submit={editing ? 'Save changes' : 'Save outreach'}
      fields={fields} values={editing ? { ...editing } : { occurredOn: today, channel: 'email' }} onCancel={close}
      onSave={async ({ followUpOn, ...entry }) => {
        const body = followUpOn ? { ...entry, followUpOn, followUpOwner: partner.followUpOwner } : entry;
        await save('outreach', () => savePartnerPart(token, partner.id, `outreach/${id}`, body));
        close();
        setDraftId(crypto.randomUUID());
      }} />}
    <ol className="admin-partners__timeline" aria-label="Timeline">{timeline.map(({ key, entry, change }) => <li key={key} className={change ? 'is-change' : undefined}>
      {entry && <>
        <strong>{showDate(entry.occurredOn)} · {CHANNELS[entry.channel]} · {DIRECTIONS[entry.direction]}</strong>
        <p>{entry.summary}</p>
        {entry.nextStep && <p>Next: {entry.nextStep}</p>}
        <Button size="sm" variant="ghost" aria-label={`Edit outreach from ${showDate(entry.occurredOn)}`} onClick={() => setEditing(entry)}>Edit</Button>
      </>}
      {change && <>
        <p className="admin-partners__note">{new Date(change.changedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · {change.from ? `Status: ${PARTNER_STATUSES[change.from]} to ${PARTNER_STATUSES[change.to]}` : `Added as ${PARTNER_STATUSES[change.to]}`}
          {change.channel === 'mcp' ? ' (AI assistant)' : ''}</p>
        {change.note && <p>{change.note}</p>}
      </>}
    </li>)}</ol>
  </>;
}

const emptyItem = { crop: 'Okra', variety: 'Clemson Spineless', quantity: 1, source: 'harvested' } as PackItem;
const describeItem = (item: PackItem) =>
  `${item.quantity} × ${[item.crop, item.variety].filter(Boolean).join(' ')} (${SEED_SOURCES[item.source].toLowerCase()})`;

function Packs({ partner, token, today, save }: PanelProps) {
  const [editing, setEditing] = useState<PartnerPack>();
  const [draftId, setDraftId] = useState(() => crypto.randomUUID());
  const [items, setItems] = useState<PackItem[]>([emptyItem]);
  const id = editing?.id ?? draftId;
  const [adding, setAdding] = useState(false);
  const edit = (pack?: PartnerPack) => { setEditing(pack); setAdding(false); setItems(pack?.contents ?? [emptyItem]); };
  const change = (index: number, patch: Partial<PackItem>) =>
    setItems((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)));

  return <>
    <ul className="admin-partners__timeline" aria-label="Packs sent">{partner.packs.map((pack) => <li key={pack.id}>
      <strong>Sent {showDate(pack.sentOn)}</strong>
      <p>{pack.contents.map(describeItem).join(', ')}{pack.extraPackets ? `, plus ${pack.extraPackets} extra packets to share` : ''}</p>
      <p>{pack.cards.length ? `Cards: ${pack.cards.join(', ')}` : 'No cards included'}</p>
      {(pack.carrier || pack.tracking) && <p>{[pack.carrier, pack.tracking].filter(Boolean).join(' ')}</p>}
      <Button size="sm" variant="ghost" aria-label={`Edit pack sent ${showDate(pack.sentOn)}`} onClick={() => edit(pack)}>Edit</Button>
    </li>)}</ul>
    {!editing && !adding && <div><Button size="sm" onClick={() => setAdding(true)}>Record a seed pack</Button></div>}
    {(editing || adding) && <PartnerForm focus key={id} label={editing ? 'Edit seed pack' : 'Record a seed pack'} submit={editing ? 'Save changes' : 'Save pack'}
      fields={[
        pastDate('sentOn', 'Date sent', today, true),
        { name: 'extraPackets', label: 'Extra packets to share', kind: 'number', min: 0 },
        { name: 'carrier', label: 'Carrier', maxLength: 100 },
        { name: 'tracking', label: 'Tracking', maxLength: 100 },
        { name: 'cards', label: 'Safety and planting cards included, one per line', kind: 'lines' },
      ]}
      values={editing ? { sentOn: editing.sentOn, extraPackets: editing.extraPackets, carrier: editing.carrier, tracking: editing.tracking, cards: editing.cards } : { sentOn: today }}
      onCancel={() => edit()}
      onSave={async (all) => {
        await save('packs', () => savePartnerPart(token, partner.id, `packs/${id}`, { ...all, contents: items }));
        edit();
        setDraftId(crypto.randomUUID());
      }}>
      <fieldset className="admin-partner-form__wide">
        <legend>Seeds in the pack</legend>
        {items.map((item, index) => <div key={index} className="admin-partners__item" role="group" aria-label={`Seed ${index + 1}`}>
          <label><span>Crop *</span><input required maxLength={100} value={item.crop} onChange={(e) => change(index, { crop: e.target.value })} /></label>
          <label><span>Variety</span><input maxLength={100} value={item.variety ?? ''} onChange={(e) => change(index, { variety: e.target.value || null })} /></label>
          <label><span>Packets *</span><input required type="number" min={1} value={item.quantity || ''} onChange={(e) => change(index, { quantity: Number(e.target.value) })} /></label>
          <label><span>Seed from</span><select value={item.source} onChange={(e) => change(index, { source: e.target.value as PackItem['source'] })}>
            {Object.entries(SEED_SOURCES).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select></label>
          <Button size="sm" variant="ghost" disabled={items.length === 1} aria-label={`Remove seed ${index + 1}`}
            onClick={() => setItems((current) => current.filter((_, i) => i !== index))}>Remove</Button>
        </div>)}
        <Button size="sm" variant="outline" onClick={() => setItems((current) => [...current, { crop: '', variety: null, quantity: 1, source: 'harvested' }])}>Add another seed</Button>
      </fieldset>
    </PartnerForm>}
  </>;
}

function Satellite({ partner, token, today, save }: PanelProps) {
  const [editing, setEditing] = useState<SatelliteCommitment>();
  const [adding, setAdding] = useState(false);
  const close = () => { setEditing(undefined); setAdding(false); };
  const fields: Field[] = [
    ...(editing ? [] : [{ name: 'season', label: 'Growing year', kind: 'number', required: true, min: 2000, max: 2099 } as Field]),
    { name: 'status', label: 'Status', kind: 'select', options: COMMITMENTS, required: true },
    { name: 'plantsCommitted', label: 'Plants for seed', kind: 'number', min: 0 },
    { name: 'variety', label: 'Variety', maxLength: 100 },
    { name: 'expectedReturn', label: 'Expected return', maxLength: 200 },
    { name: 'returnMethod', label: 'Return method', maxLength: 200 },
    pastDate('returnedOn', 'Returned on', today),
    { name: 'quantityReceived', label: 'Quantity received', maxLength: 200 },
    { name: 'qualityNotes', label: 'Quality notes', kind: 'area', maxLength: 2000 },
    { name: 'isolationNotes', label: 'Isolation or cross-pollination notes', kind: 'area', maxLength: 2000 },
  ];
  return <>
    <ul className="admin-partners__timeline" aria-label="Satellite commitments">{partner.commitments.map((item) => <li key={item.season}>
      <strong>{item.season} · {COMMITMENTS[item.status]}</strong>
      <p>{[
        item.plantsCommitted !== null && `${item.plantsCommitted} plants`, item.variety, item.expectedReturn && `expecting ${item.expectedReturn}`,
        item.quantityReceived && `received ${item.quantityReceived}`, item.returnedOn && `on ${showDate(item.returnedOn)}`,
      ].filter(Boolean).join(' · ')}</p>
      <Button size="sm" variant="ghost" aria-label={`Edit ${item.season} commitment`} onClick={() => setEditing(item)}>Edit</Button>
    </li>)}</ul>
    {!editing && !adding && <div><Button size="sm" onClick={() => setAdding(true)}>Record a commitment</Button></div>}
    {(editing || adding) && <PartnerForm focus key={editing ? keyOf(editing) : `new-${keyOf(partner.commitments)}`} label={editing ? `Edit ${editing.season} commitment` : 'Record a commitment'}
      submit={editing ? 'Save changes' : 'Save commitment'} fields={fields}
      values={editing ? { ...editing } : { season: Number(today.slice(0, 4)), status: 'asked' }} onCancel={close}
      onSave={async ({ season, ...all }, changed) => {
        // Only what changed, so naming a year already recorded adds to it.
        const body = Object.fromEntries(Object.keys(all).filter((name) => name === 'status' || name in changed).map((name) => [name, all[name]]));
        await save('satellite', () => savePartnerPart(token, partner.id, `satellite/${editing?.season ?? season}`, body));
        close();
      }} />}
  </>;
}

function PublicProfileForm({ partner, token, today, save }: PanelProps) {
  const profile = partner.publicProfile;
  if ([partner.primaryType, ...partner.tags].includes('for_profit_resource_sharer')) {
    return <p>For-profit resource sharers are never shown as partners. They are welcome to link to our public guides.</p>;
  }
  const live = [partner.onPartnersPage && 'partners page', partner.onMap && 'okra map'].filter(Boolean).join(' and ');
  const waiting = !live && (profile.partnersPage || profile.map);
  const exact = profile.mapPrecision === 'exact';
  const values: FieldValues = {
    ...profile, country: profile.country, mapPrecision: profile.mapPrecision ?? 'city', lat: exact ? profile.lat : null, lng: exact ? profile.lng : null,
  };
  return <>
    <p>{live ? `Shown now on the ${live}.` : waiting
      ? 'Permission is recorded. They appear once the status is Listed or Active satellite.' : 'Not shown anywhere public.'}</p>
    <PartnerForm key={keyOf(profile)} label="Public profile" values={values} submit="Save public profile"
      fields={[
        { name: 'partnersPage', label: 'They agreed to be on the partners page', kind: 'checkbox' },
        { name: 'map', label: 'They agreed to be on the okra map', kind: 'checkbox' },
        { name: 'name', label: 'Public name', maxLength: 200 },
        { name: 'city', label: 'Public city', maxLength: 100 },
        { name: 'region', label: 'Public state', maxLength: 100 },
        { name: 'country', label: 'Public country code', maxLength: 2, hint: 'Blank means US' },
        { name: 'websiteUrl', label: 'Public website', kind: 'url', maxLength: 500 },
        { name: 'blurb', label: 'Public description, exactly as approved', kind: 'area', maxLength: 600 },
        { name: 'mapPrecision', label: 'Pin location', kind: 'select', options: { city: 'City only', exact: 'Exact garden location' }, required: true, when: { map: true } },
        { name: 'lat', label: 'Latitude', kind: 'number', min: -90, max: 90, step: 'any', required: true, when: exactPin },
        { name: 'lng', label: 'Longitude', kind: 'number', min: -180, max: 180, step: 'any', required: true, when: exactPin },
        { name: 'exactLocationApproved', label: 'They approved showing the exact garden location', kind: 'checkbox', when: exactPin },
        pastDate('grantedOn', 'Permission given on', today),
        { name: 'grantedBy', label: 'Permission given by', maxLength: 200, hint: 'Private' },
        { name: 'showBeforeListed', label: 'Show now, even before the status is Listed', kind: 'checkbox' },
        { name: 'exactTextApproved', label: 'They approved exactly the public text above', kind: 'checkbox' },
      ]}
      onSave={async ({ lat, lng, mapPrecision, ...all }) => {
        let location = {};
        if (all.map && mapPrecision === 'exact') {
          location = { mapPrecision, mapLocation: { lat, lng } };
        } else if (all.map) {
          const found = all.city ? await findCityLocation({ city: String(all.city), region: all.region as string, country: all.country as string }) : null;
          if (!found) throw new Error('Could not find that city, so nothing was saved. Check the public city and state.');
          location = { mapPrecision, mapLocation: found };
        }
        await save('public', () => savePartnerPart(token, partner.id, 'public', { ...all, ...location }));
      }} />
  </>;
}

/** Keyed by partner, so a save still running for one can never show up on another. */
export function PartnerDetailPage({ session }: { session: AdminSession }) {
  const { id = '' } = useParams();
  return <PartnerDetail key={id} id={id} token={session.accessToken} />;
}

function PartnerDetail({ id, token }: { id: string; token: string }) {
  const [partner, setPartner] = useState<Partner>();
  const [loadError, setLoadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [saved, setSaved] = useState('');
  const [duplicates, setDuplicates] = useState<PartnerResult['duplicates']>([]);
  const today = accountingRange(1).last;
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    setPartner(undefined);
    setLoadError('');
    getPartner(token, id).then((result) => { if (active) setPartner(result.partner); }).catch((err) => {
      if (active) setLoadError(err instanceof ApiError && err.status === 404 ? 'This partner was not found.' : 'Unable to load this partner.');
    });
    return () => { active = false; };
  }, [token, id, refresh]);

  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(''), 4000);
    return () => clearTimeout(timer);
  }, [saved]);

  const save: Save = async (part, work) => {
    setSaved('');
    // Every save returns the whole partner, so run them one at a time: an
    // older answer can then never replace a newer one.
    const running = lastSave.current.then(work);
    lastSave.current = running.catch(() => {});
    const result = await running;
    setPartner(result.partner);
    if (result.duplicates) setDuplicates(result.duplicates);
    setSaved(part);
  };

  const back = <Link to="/community/partners">&larr; All partners</Link>;
  if (loadError) {
    return <section className="admin-section">{back}<p role="alert">{loadError} <Button size="sm" onClick={() => setRefresh((n) => n + 1)}>Retry</Button></p></section>;
  }
  if (!partner) return <section className="admin-section">{back}<p role="status">Loading partner…</p></section>;

  const panel = { partner, token, today, save };
  const record = recordValues(partner);
  const { sign, listing, packs, commitments } = partner;
  const on = (label: string, date: string | boolean | null | undefined) => (typeof date === 'string' ? `${label} ${showDate(date)}` : '');
  const signNote = on('Posted', sign.postedOn) || on('Sent', sign.sentOn) || on('Offered', sign.offeredOn) || 'Not offered yet';
  const listingNote = [listing.ourListedOn && 'We list them', listing.theirListedOn && (listing.theirVerifiedOn ? 'They list us, checked' : 'They list us, not checked')]
    .filter(Boolean).join(' · ') || 'Not listed either way';
  const season = commitments.reduce<SatelliteCommitment | undefined>((latest, item) => (!latest || item.season > latest.season ? item : latest), undefined);
  const publicNote = [partner.onPartnersPage && 'partners page', partner.onMap && 'okra map'].filter(Boolean).join(' and ');
  return <section className="admin-section">
    {back}
    <PageHeading title={partner.orgName}>
      <p className="admin-partners__title">
        <span className="admin-partners__pill">{PARTNER_STATUSES[partner.status]}</span>
        <span>{[PARTNER_SOURCES[partner.source], PARTNER_TYPES[partner.primaryType], ...partner.tags.map((tag) => PARTNER_TYPES[tag])].join(' · ')}</span>
      </p>
    </PageHeading>
    {duplicates?.length ? <FormFeedback tone="info">
      Saved, but this may be a duplicate of {duplicates.map((row) => `${row.orgName} (same ${row.matchedOn})`).join(', ')}.
    </FormFeedback> : null}
    <div className="admin-partners__columns">
      <div className="admin-stack">
        <NextStep {...panel} />
        <About partner={partner} />
      </div>
      <div className="admin-stack">
        <Card title="Outreach">
          <div className="admin-stack"><Outreach {...panel} /></div>
        </Card>
        <Section title="Details" note="Edit contact, addresses, notes and type">
          <PartnerForm key={keyOf(record)} label="Details" fields={RECORD_FIELDS} values={record} submit="Save details"
            onSave={(all, changed) => save('details', () => updatePartner(token, partner.id, recordBody(all, changed)))} />
        </Section>
        <Section title="Seed packs" note={packs.length ? `${packs.length} sent, last ${showDate(packs.map((pack) => pack.sentOn).sort().at(-1)!)}` : 'None sent'}><Packs {...panel} /></Section>
        <Section title="Garden sign" note={signNote}>
          <PartnerForm key={keyOf(sign)} label="Garden sign" values={sign} submit="Save sign"
            fields={[
              pastDate('offeredOn', 'Offered', today), pastDate('sentOn', 'Sent', today), pastDate('postedOn', 'Confirmed posted', today),
              { name: 'photoUrl', label: 'Photo address', kind: 'url', maxLength: 500 },
              { name: 'photoPermission', label: 'They agreed we may use the photo', kind: 'checkbox' },
            ]}
            onSave={(_all, changed) => save('sign', () => savePartnerPart(token, partner.id, 'sign', changed))} />
        </Section>
        <Section title="Website listings" note={listingNote}>
          <PartnerForm key={keyOf(listing)} label="Website listings" values={listing} submit="Save listings"
            fields={[
              { name: 'ourUrl', label: 'Our page listing them', kind: 'url', maxLength: 500 }, pastDate('ourListedOn', 'We listed them', today),
              { name: 'theirUrl', label: 'Their page listing us', kind: 'url', maxLength: 500 }, pastDate('theirListedOn', 'They listed us', today),
              pastDate('theirVerifiedOn', 'We checked their page', today),
              { name: 'logoUrl', label: 'Logo address', kind: 'url', maxLength: 500 },
              { name: 'logoPermission', label: 'They agreed we may use their logo', kind: 'checkbox' },
            ]}
            onSave={(_all, changed) => save('listing', () => savePartnerPart(token, partner.id, 'listing', changed))} />
        </Section>
        <Section title="Satellite growing" note={season ? `${season.season}: ${COMMITMENTS[season.status]}` : 'No commitment yet'}><Satellite {...panel} /></Section>
        <Section title="What the public sees" note={publicNote ? `Shown on the ${publicNote}` : 'Not shown'}><PublicProfileForm {...panel} /></Section>
      </div>
    </div>
    <div role="status" className={`admin-partners__toast ${saved ? 'is-shown' : ''}`.trim()}>{saved ? 'Saved' : ''}</div>
  </section>;
}
