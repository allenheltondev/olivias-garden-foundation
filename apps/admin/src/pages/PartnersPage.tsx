import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, FormFeedback, PageHeading } from '@olivias/ui';
import { ApiError } from '../api';
import type { AdminSession } from '../auth/session';
import {
  FOLLOW_UPS,
  PARTNER_SOURCES,
  PARTNER_STATUSES,
  PARTNER_TYPES,
  createPartner,
  exportPartners,
  getPartnerReport,
  listPartners,
  type PartnerReport,
  type PartnerSummary,
} from '../partners-api';
import { PartnerForm, type Field } from './PartnerForm';
import { RECORD_FIELDS, recordBody } from './partner-fields';

const PAGE_SIZE = 50;
const SORTS = { follow_up: 'Follow-up date', name: 'Name', updated: 'Recently updated' };
const FILTERS: Array<[string, string, Record<string, string>]> = [
  ['type', 'Type', PARTNER_TYPES],
  ['status', 'Status', PARTNER_STATUSES],
  ['source', 'Inbound or outbound', PARTNER_SOURCES],
  ['followUp', 'Follow-up', FOLLOW_UPS],
];
const CREATE_FIELDS: Field[] = [
  ...RECORD_FIELDS,
  { name: 'status', label: 'Status', kind: 'select', options: PARTNER_STATUSES, required: true },
  { name: 'followUpOn', label: 'Next follow-up', kind: 'date' },
  { name: 'followUpOwner', label: 'Follow-up owner', maxLength: 200 },
];

function Report({ report }: { report: PartnerReport }) {
  const tiles: Array<[string, number]> = [
    ['Follow-ups overdue', report.followUpsOverdue],
    ['Follow-ups due this week', report.followUpsDueThisWeek],
    ['Packs sent', report.packsSent],
    ['Signs posted', report.signsPosted],
    ['Listings verified both ways', report.listingsVerifiedBothWays],
    ['Active satellite growers', report.activeSatelliteGrowers],
  ];
  const counts = (labels: Record<string, string>, values: Record<string, number>) => Object.entries(labels)
    .filter(([id]) => values[id]).map(([id, label]) => `${label} ${values[id]}`).join(' · ') || 'None yet';
  return <section aria-label="Partner report" className="admin-stack">
    <div className="admin-finance__totals">
      {tiles.map(([label, value]) => <Card key={label} className="admin-finance__tile">
        <p className="admin-finance__tile-label">{label}</p>
        <p className="admin-finance__tile-value">{value}</p>
      </Card>)}
    </div>
    <p className="admin-partners__counts"><strong>By status:</strong> {counts(PARTNER_STATUSES, report.byStatus)}</p>
    <p className="admin-partners__counts"><strong>By type:</strong> {counts(PARTNER_TYPES, report.byType)}</p>
  </section>;
}

function NewPartner({ token, onCancel }: { token: string; onCancel: () => void }) {
  const navigate = useNavigate();
  // Kept across retries, so a save that timed out is not repeated.
  const [id] = useState(() => crypto.randomUUID());
  const [duplicate, setDuplicate] = useState('');
  const allowDuplicate = useRef(false);

  return <Card title="Add a partner">
    <PartnerForm label="Add a partner" fields={CREATE_FIELDS} submit="Add partner" onCancel={onCancel}
      onSave={async (all, changed) => {
        const body = { id, ...recordBody(all, changed), ...(allowDuplicate.current ? { allowDuplicate: true } : {}) };
        allowDuplicate.current = false;
        setDuplicate('');
        try {
          const { partner } = await createPartner(token, body);
          navigate(`/partners/${partner.id}`);
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409 && err.message.startsWith('Possible duplicate'))) throw err;
          setDuplicate(err.message.split(' Nothing was saved')[0].replace(/, id [0-9a-f-]{36}/g, ''));
        }
      }}>
      {duplicate && <div role="alert" className="admin-partner-form__wide">
        <p>{duplicate} Nothing was saved yet.</p>
        <Button size="sm" variant="outline" onClick={(event) => {
          // Sends the form again, so anything edited since the warning counts.
          allowDuplicate.current = true;
          event.currentTarget.form?.requestSubmit();
          allowDuplicate.current = false;
        }}>Save it anyway</Button>
      </div>}
    </PartnerForm>
  </Card>;
}

function Row({ partner }: { partner: PartnerSummary }) {
  const place = [partner.city, partner.region].filter(Boolean).join(', ');
  const shown = [partner.onPartnersPage && 'partners page', partner.onMap && 'map'].filter(Boolean).join(' and ');
  return <li className={`admin-partners__row ${partner.followUpOverdue ? 'is-overdue' : ''}`.trim()}>
    <div>
      <Link to={`/partners/${partner.id}`}>{partner.orgName}</Link>
      <p>{[PARTNER_SOURCES[partner.source], PARTNER_TYPES[partner.primaryType], ...partner.tags.map((tag) => PARTNER_TYPES[tag]), place].filter(Boolean).join(' · ')}</p>
      {partner.contactName || partner.contactEmail
        ? <p>{[partner.contactName, partner.contactEmail].filter(Boolean).join(' · ')}</p> : null}
      {shown && <p>Public on the {shown}</p>}
    </div>
    <div className="admin-partners__state">
      <strong>{PARTNER_STATUSES[partner.status]}</strong>
      {partner.followUpOn && <p className="admin-partners__follow-up">
        {partner.followUpOverdue ? 'Overdue: ' : 'Follow up '}{partner.followUpOn}{partner.followUpOwner ? ` (${partner.followUpOwner})` : ''}
      </p>}
      <p>{partner.lastContactedOn ? `Last contact ${partner.lastContactedOn}` : 'No outreach logged'}</p>
    </div>
  </li>;
}

export function PartnersPage({ session }: { session: AdminSession }) {
  const token = session.accessToken;
  // In the address, so going back from a partner keeps the list as it was.
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState<{ partners: PartnerSummary[]; total: number }>();
  const [report, setReport] = useState<PartnerReport>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [adding, setAdding] = useState(false);
  const [exportError, setExportError] = useState('');
  const offset = Number(params.get('offset')) || 0;
  const query = params.toString();
  const filtered = [...params.keys()].some((key) => key !== 'offset' && key !== 'sort');

  useEffect(() => {
    let active = true;
    setResult(undefined);
    setFailed(false);
    const search = new URLSearchParams(query);
    search.set('limit', String(PAGE_SIZE));
    listPartners(token, search)
      .then((next) => { if (active) setResult(next); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [token, query, refresh]);

  useEffect(() => {
    let active = true;
    getPartnerReport(token).then((next) => { if (active) setReport(next); }).catch(() => {
      // The list says so when the service is down.
    });
    return () => { active = false; };
  }, [token, refresh]);

  function change(name: string, value: string) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(name, value);
      else next.delete(name);
      if (name !== 'offset') next.delete('offset');
      return next;
    });
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    change('search', String(new FormData(event.currentTarget).get('search') ?? '').trim());
  }

  async function download() {
    setExportError('');
    try {
      const search = new URLSearchParams(query);
      search.delete('offset');
      const { filename, csv } = await exportPartners(token, search);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      link.download = filename;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Could not export. Try again.');
    }
  }

  return <section className="admin-section">
    <div className="admin-section__header">
      <PageHeading title="Partners">
        <p>Outreach, seed packs, signs and satellite growers. Everything here is private unless a partner approves showing it.</p>
      </PageHeading>
      <div className="admin-partner-form__actions">
        <Button variant="outline" onClick={() => void download()}>Export CSV</Button>
        <Button onClick={() => setAdding(true)} disabled={adding}>Add partner</Button>
      </div>
    </div>
    {exportError && <FormFeedback tone="error">{exportError}</FormFeedback>}
    {adding && <NewPartner token={token} onCancel={() => setAdding(false)} />}
    {report && <Report report={report} />}
    <Card>
      <div className="admin-partner-form">
        <form role="search" className="admin-partners__search" onSubmit={search}>
          <label><span>Search</span>
            <input key={params.get('search')} type="search" name="search" maxLength={200} defaultValue={params.get('search') ?? ''}
              placeholder="Name, contact, email, website or city" />
          </label>
          <Button type="submit" size="sm" variant="secondary">Search</Button>
        </form>
        {FILTERS.map(([name, label, options]) => <label key={name}><span>{label}</span>
          <select value={params.get(name) ?? ''} onChange={(event) => change(name, event.target.value)}>
            <option value="">All</option>
            {Object.entries(options).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>
        </label>)}
        <label><span>Sort by</span>
          <select value={params.get('sort') ?? 'follow_up'} onChange={(event) => change('sort', event.target.value)}>
            {Object.entries(SORTS).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </select>
        </label>
      </div>
      {failed ? <p role="alert">Unable to load partners. <Button size="sm" onClick={() => setRefresh((n) => n + 1)}>Retry</Button></p>
        : !result ? <p role="status">Loading partners…</p>
        : !result.partners.length ? <p>{filtered ? 'No partners match these filters.' : 'No partners yet. Add the first one.'}</p>
        : <>
          <ul className="admin-partners__list" aria-label="Partners">{result.partners.map((partner) => <Row key={partner.id} partner={partner} />)}</ul>
          <div className="admin-pagination">
            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => change('offset', String(Math.max(0, offset - PAGE_SIZE) || ''))}>Previous</Button>
            <span className="admin-pagination__status">{offset + 1} to {offset + result.partners.length} of {result.total}</span>
            <Button size="sm" variant="outline" disabled={offset + result.partners.length >= result.total} onClick={() => change('offset', String(offset + PAGE_SIZE))}>Next</Button>
          </div>
        </>}
    </Card>
  </section>;
}
