import { useEffect, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, SectionHeading } from '@olivias/ui';
import {
  getPayItForwardReport,
  type AcquisitionChannel,
  type PayItForwardReport as Report,
} from '../api';

type Granularity = 'day' | 'week' | 'month';

export interface PayItForwardReportProps {
  accessToken: string;
  from: string;
  to: string;
  granularity: Granularity;
}

const CHANNEL_LABELS: Record<AcquisitionChannel, string> = {
  ai: 'AI assistants',
  search: 'Search',
  social: 'Social',
  email: 'Email',
  paid: 'Paid ads',
  referral: 'Other sites',
  direct: 'Direct',
  unknown: 'Unknown',
};

function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function periodLabel(periodStart: string, granularity: Granularity): string {
  const date = new Date(periodStart);
  if (Number.isNaN(date.valueOf())) return periodStart;
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (granularity === 'day') return day;
  if (granularity === 'week') return `Week of ${day}`;
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The gift asked for after a seed request (#454): conversion and money for
 * the requests made in the range, and money paid in it. Aggregates only.
 */
export function PayItForwardReport({ accessToken, from, to, granularity }: PayItForwardReportProps) {
  const [report, setReport] = useState<Report | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    setReport(null);
    void getPayItForwardReport(accessToken, { from, to, granularity })
      .then((response) => { if (active) setReport(response); })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load the pay-it-forward report.');
      })
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [accessToken, from, to, granularity, attempt]);

  const totals = report?.cohort.totals;
  const settlement = report?.settlement.totals;
  const estimatedFees = totals?.fees.giftsWithEstimatedFee ?? 0;

  return (
    <section className="admin-pif" aria-labelledby="admin-pif-title" aria-busy={isLoading}>
      <SectionHeading>
        <h2 id="admin-pif-title" className="og-section-heading-block__title">Gifts after seed requests</h2>
        <p className="og-section-heading-block__body">
          The optional gift offered once a seed request is in, for requests made in this range and all their gifts.
          Eligible means the request could be shown the gift; the server can't tell whether it was seen, so
          conversion here is of eligible requests, and opening checkout is the only proof it was seen. Money paid in
          the range is shown separately.
        </p>
      </SectionHeading>

      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}

      {isLoading ? (
        <Card className="admin-finance__chart-card"><p role="status">Loading gifts after seed requests…</p></Card>
      ) : error || !report || !totals || !settlement ? (
        <Card className="admin-finance__chart-card">
          <EmptyState compact icon="journal" title="This report is unavailable" actions={(
            <Button variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
          )}><p>We couldn't load gifts after seed requests for this range.</p></EmptyState>
        </Card>
      ) : totals.eligibleRequests === 0 && settlement.settledGifts === 0 ? (
        <Card className="admin-finance__chart-card">
          <EmptyState compact icon="journal" title="No requests eligible for the gift in this range">
            <p>{totals.requests === 1 ? '1 seed request' : `${totals.requests} seed requests`} in this range, none eligible for the gift.</p>
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="admin-finance__totals">
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Eligible for the gift</p>
              <p className="admin-finance__tile-value">{totals.eligibleRequests} of {totals.requests}</p>
              <p className="admin-pif__tile-note">{totals.requestsWithCheckout} opened checkout, {totals.uniqueRequesters} people asked</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Eligible requests that gave</p>
              <p className="admin-finance__tile-value">{percent(totals.eligibleConversionRate)}</p>
              <p className="admin-pif__tile-note">{totals.convertedRequests} of {totals.eligibleRequests}</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Checkouts completed</p>
              <p className="admin-finance__tile-value">{percent(totals.checkoutCompletionRate)}</p>
              <p className="admin-pif__tile-note">{totals.checkoutsCompleted} of {totals.checkoutsStarted} started</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Average gift</p>
              <p className="admin-finance__tile-value">{money(totals.averageGiftCents)}</p>
              <p className="admin-pif__tile-note">{totals.settledGifts} gifts from {totals.uniqueDonors} donors</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Net</p>
              <p className="admin-finance__tile-value">{money(totals.netCents)}</p>
              <p className="admin-pif__tile-note">{money(totals.netPerEligibleRequestCents)} per eligible request</p>
            </Card>
          </div>

          <Card className="admin-finance__chart-card">
            <dl className="admin-pif__money">
              <div><dt>Gross</dt><dd>{money(totals.grossCents)}</dd></div>
              <div><dt>Refunded</dt><dd>{money(totals.refundedCents)}</dd></div>
              <div><dt>Stripe fees</dt><dd>{money(totals.fees.actualCents)}</dd></div>
              <div>
                <dt>Estimated fees</dt>
                <dd>{money(totals.fees.estimatedCents)}</dd>
              </div>
              <div><dt>Net per request</dt><dd>{money(totals.netPerRequestCents)}</dd></div>
              <div><dt>Pending or failed</dt><dd>{totals.gifts.pending} pending, {totals.gifts.failed} failed</dd></div>
              <div><dt>Paid in this range</dt><dd>{money(settlement.netCents)} net from {settlement.settledGifts} gifts</dd></div>
            </dl>
            {estimatedFees > 0 ? (
              <p className="admin-pif__note">
                {estimatedFees === 1 ? '1 gift has' : `${estimatedFees} gifts have`} no recorded Stripe fee, so its fee is
                estimated at standard card pricing.
              </p>
            ) : null}
          </Card>

          <Card className="admin-finance__chart-card">
            <h3 className="admin-pif__table-title" id="admin-pif-channels">By where requests came from</h3>
            <p className="admin-pif__note">From the referrer and campaign tags the visitor&apos;s browser reported; unverified.</p>
            <div className="admin-table-scroll" role="region" aria-labelledby="admin-pif-channels" tabIndex={0}>
              <table className="admin-pif__table">
                <thead>
                  <tr>
                    <th scope="col">Channel</th>
                    <th scope="col">Requests</th>
                    <th scope="col">Eligible</th>
                    <th scope="col">Opened checkout</th>
                    <th scope="col">Gave</th>
                    <th scope="col">Rate</th>
                    <th scope="col">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {report.channels.filter((row) => row.requests > 0 || row.channel === 'unknown').map((row) => (
                    <tr key={row.channel}>
                      <th scope="row">{CHANNEL_LABELS[row.channel] ?? row.channel}</th>
                      <td>{row.requests}</td>
                      <td>{row.eligibleRequests}</td>
                      <td>{row.requestsWithCheckout}</td>
                      <td>{row.convertedRequests}</td>
                      <td>{percent(row.eligibleConversionRate)}</td>
                      <td>{money(row.netCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {report.cohort.buckets.length > 0 ? (
            <Card className="admin-finance__chart-card">
              <h3 className="admin-pif__table-title" id="admin-pif-periods">By when the request was made</h3>
              <div className="admin-table-scroll" role="region" aria-labelledby="admin-pif-periods" tabIndex={0}>
                <table className="admin-pif__table">
                  <thead>
                    <tr>
                      <th scope="col">Period</th>
                      <th scope="col">Requests</th>
                      <th scope="col">Eligible</th>
                      <th scope="col">Opened checkout</th>
                      <th scope="col">Gave</th>
                      <th scope="col">Rate</th>
                      <th scope="col">Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.cohort.buckets.map((bucket) => (
                      <tr key={bucket.periodStart}>
                        <th scope="row">{periodLabel(bucket.periodStart, granularity)}</th>
                        <td>{bucket.requests}</td>
                        <td>{bucket.eligibleRequests}</td>
                        <td>{bucket.requestsWithCheckout}</td>
                        <td>{bucket.convertedRequests}</td>
                        <td>{percent(bucket.eligibleConversionRate)}</td>
                        <td>{money(bucket.netCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}
        </>
      )}
    </section>
  );
}
