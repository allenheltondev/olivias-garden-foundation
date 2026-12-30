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
import { RECORD_FIELDS, recordBody, showDate } from './partner-fields';

const PAGE_SIZE = 50;
const SORTS = { follow_up: 'Follow-up date', name: 'Name', updated: 'Recently updated' };
const FILTERS: Array<[string, string, Record<string, string>]> = [
  ['type', 'Type', PARTNER_TYPES],
  ['status', 'Status', PARTNER_STATUSES],
  ['source', 'Inbound or outbound', PARTNER_SOURCES],
  ['followUp', 'Follow-up', FOLLOW_UPS],
];
const CREATE_FIELDS: Field[] = [
  ...RECORD_FIELDS.filter((field) => !field.group),
  { name: 'status', label: 'Status', kind: 'select', options: PARTNER_STATUSES, required: true },
  { name: 'followUpOn', label: 'Next follow-up', kind: 'date' },
  { name: 'followUpOwner', label: 'Follow-up owner', maxLength: 200 },
  ...RECORD_FIELDS.filter((field) => field.group),
];

function Attention({ report }: { report: PartnerReport }) {
  const items: Array<[string, number, string]> = [
    ['Overdue', report.followUpsOverdue, 'overdue'],
    ['Due this week', report.followUpsDueThisWeek, 'this_week'],
  ];
  return <nav aria-label="Follow-ups" className="admin-partners__attention">
    {items.map(([label, count, filter]) => <Link key={filter} to={`/community/partners?followUp=${filter}`}
      className={filter === 'overdue' && count ? 'is-overdue' : undefined}>
      <strong>{count}</strong> {label}
    </Link>)}
  </nav>;
}

function Report({ report }: { report: PartnerReport }) {
  const totals: Array<[string, number]> = [
    ['Partners', report.total],
    ['Packs sent', report.packsSent],
    ['Signs posted', report.signsPosted],
    ['Listings verified both ways', report.listingsVerifiedBothWays],
    ['Active satellite growers', report.activeSatelliteGrowers],
  ];
  const counts = (filter: string, labels: Record<string, string>, values: Record<string, number>) => {
    const present = Object.entries(labels).filter(([id]) => values[id]);
    return present.length ? <ul>{present.map(([id, label]) => <li key={id}>
      <Link to={`/community/partners?${filter}=${id}`}>{label} <strong>{values[id]}</strong></Link>
    </li>)}</ul> : <p>None yet</p>;
  };
  return <details className="admin-partners__panel">
    <summary>Report <span className="admin-partners__note">Packs, signs, listings and counts by status and type</span></summary>
    <div className="admin-stack" role="region" aria-label="Partner report">
      <dl className="admin-partners__totals">
        {totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      <div className="admin-partners__counts"><h2>By status</h2>{counts('status', PARTNER_STATUSES, report.byStatus)}</div>
      <div className="admin-partners__counts"><h2>By type <span className="admin-partners__note">(a partner counts under each of its types)</span></h2>{counts('type', PARTNER_TYPES, report.byType)}</div>
    </div>
  </details>;
}

function NewPartner({ token, onCancel }: { token: string; onCancel: () => void }) {
  const navigate = useNavigate();
  // Kept across retries, so a save that timed out is not repeated.
  const [id] = useState(() => crypto.randomUUID());
  const [duplicate, setDuplicate] = useState('');
  const allowDuplicate = useRef(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  return <Card>
    <PartnerForm focus label="Add a partner" fields={CREATE_FIELDS} values={{ status: 'prospect' }} submit="Add partner" onCancel={onCancel}
      onSave={async (all, changed) => {
        const body = { id, ...recordBody(all, changed), ...(allowDuplicate.current ? { allowDuplicate: true } : {}) };
        allowDuplicate.current = false;
        setDuplicate('');
        try {
          const { partner } = await createPartner(token, body);
          // Not if they have already gone somewhere else.
          if (open.current) navigate(`/community/partners/${partner.id}`);
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409 && err.message.startsWith('Possible duplicate'))) throw err;
          setDuplicate(err.message.split(' Nothing was saved')[0].replace(/, id [0-9a-f-]{36}/g, ''));
        }
      }}>
      {duplicate && <div role="alert" className="admin-partner-form__wide admin-partners__warning">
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
      <p className="admin-partners__title">
        <Link to={`/community/partners/${partner.id}`}>{partner.orgName}</Link>
        <span className="admin-partners__pill">{PARTNER_STATUSES[partner.status]}</span>
      </p>
      <p>{[PARTNER_SOURCES[partner.source], PARTNER_TYPES[partner.primaryType], ...partner.tags.map((tag) => PARTNER_TYPES[tag]), place].filter(Boolean).join(' · ')}</p>
      {partner.contactName || partner.contactEmail
        ? <p className="admin-partners__note">{[partner.contactName, partner.contactEmail].filter(Boolean).join(' · ')}</p> : null}
    </div>
    <div className="admin-partners__state">
      <p className="admin-partners__follow-up">{partner.followUpOn
        ? `${partner.followUpOverdue ? 'Overdue: ' : 'Follow up '}${showDate(partner.followUpOn)}${partner.followUpOwner ? ` (${partner.followUpOwner})` : ''}`
        : 'No follow-up set'}</p>
      <p className="admin-partners__note">{partner.lastContactedOn ? `Last contact ${showDate(partner.lastContactedOn)}` : 'No outreach yet'}</p>
      {shown && <p className="admin-partners__note">Public on the {shown}</p>}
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
  const [loading, setLoading] = useState(true);
  const [showFilters, setShowFilters] = useState(false);
  const listTop = useRef<HTMLDivElement>(null);
  const offset = Number(params.get('offset')) || 0;
  const query = params.toString();
  const filtered = [...params.keys()].some((key) => key !== 'offset' && key !== 'sort');
  const filterCount = FILTERS.filter(([name]) => params.get(name)).length;

  useEffect(() => {
    let active = true;
    // The last results stay up while the next ones load, so the page does not jump.
    setLoading(true);
    setFailed(false);
    const search = new URLSearchParams(query);
    search.set('limit', String(PAGE_SIZE));
    listPartners(token, search)
      .then((next) => { if (active) setResult(next); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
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

  function turnTo(next: number) {
    change('offset', next > 0 ? String(next) : '');
    listTop.current?.scrollIntoView?.({ block: 'start' });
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

  if (adding) {
    return <section className="admin-section">
      <PageHeading title="Add a partner"><p>Only the organization, type, inbound or outbound and status are needed. Add the rest as you learn it.</p></PageHeading>
      <NewPartner token={token} onCancel={() => setAdding(false)} />
    </section>;
  }

  return <section className="admin-section">
    <div className="admin-section__header">
      <PageHeading title="Partners">
        <p>Private unless a partner approves being shown.</p>
      </PageHeading>
      <div className="admin-partner-form__actions">
        <Button variant="outline" onClick={() => void download()}>Export CSV</Button>
        <Button onClick={() => setAdding(true)}>Add partner</Button>
      </div>
    </div>
    {exportError && <FormFeedback tone="error">{exportError}</FormFeedback>}
    {report && <Attention report={report} />}
    {report && <Report report={report} />}
    <Card>
      <div ref={listTop} className="admin-partners__filters">
        <form role="search" className="admin-partners__search" onSubmit={search}>
          <label><span>Search</span>
            <input key={params.get('search')} type="search" name="search" maxLength={200} defaultValue={params.get('search') ?? ''}
              placeholder="Name, email or city" />
          </label>
          <Button type="submit" size="sm" variant="secondary">Search</Button>
        </form>
        <div className="admin-partners__filter-toggle">
          <Button size="sm" variant="outline" aria-expanded={showFilters} aria-controls="partner-filters" onClick={() => setShowFilters((open) => !open)}>
            {filterCount ? `Filter and sort (${filterCount} on)` : 'Filter and sort'}
          </Button>
        </div>
        <div id="partner-filters" className={`admin-partner-form admin-partners__filter-fields ${showFilters ? 'is-open' : ''}`.trim()}>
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
        {!failed && result && <div className="admin-partners__result">
          <p role="status">{loading ? 'Loading…' : `${result.total} ${result.total === 1 ? 'partner' : 'partners'}${filtered ? (result.total === 1 ? ' matches' : ' match') : ''}`}</p>
          {filtered && <Button size="sm" variant="ghost" onClick={() => setParams({})}>Clear filters</Button>}
        </div>}
      </div>
      {failed ? <p role="alert">Unable to load partners. <Button size="sm" onClick={() => setRefresh((n) => n + 1)}>Retry</Button></p>
        : !result ? <p role="status">Loading partners…</p>
        : !result.partners.length ? <p>{filtered ? 'No partners match these filters.' : 'No partners yet. Add the first one.'}</p>
        : <>
          <ul className={`admin-partners__list ${loading ? 'is-loading' : ''}`.trim()} aria-label="Partners" aria-busy={loading}>{result.partners.map((partner) => <Row key={partner.id} partner={partner} />)}</ul>
          {result.total > PAGE_SIZE && <div className="admin-pagination">
            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => turnTo(offset - PAGE_SIZE)}>Previous</Button>
            <span className="admin-pagination__status">{offset + 1} to {offset + result.partners.length} of {result.total}</span>
            <Button size="sm" variant="outline" disabled={offset + result.partners.length >= result.total} onClick={() => turnTo(offset + PAGE_SIZE)}>Next</Button>
          </div>}
        </>}
    </Card>
  </section>;
}
