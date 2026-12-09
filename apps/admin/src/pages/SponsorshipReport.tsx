import { useEffect, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, SectionHeading } from '@olivias/ui';
import { getSponsorshipReport, type SponsorshipReport as Report } from '../api';

type Granularity = 'day' | 'week' | 'month';

export interface SponsorshipReportProps {
  accessToken: string;
  from: string;
  to: string;
  granularity: Granularity;
}

function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * Seed program sponsorships (#456), apart from gifts after seed requests and
 * ordinary donations. Settled money only; aggregates only.
 */
export function SponsorshipReport({ accessToken, from, to, granularity }: SponsorshipReportProps) {
  const [report, setReport] = useState<Report | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    setReport(null);
    void getSponsorshipReport(accessToken, { from, to, granularity })
      .then((response) => { if (active) setReport(response); })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load the sponsorship report.');
      })
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [accessToken, from, to, granularity, attempt]);

  const sponsorships = report?.sponsorships;
  const estimatedFees = sponsorships?.fees.giftsWithEstimatedFee ?? 0;
  const hasActivity = sponsorships
    ? sponsorships.settledGifts > 0 || sponsorships.pending.gifts > 0 || sponsorships.funnel.checkoutsStarted > 0
    : false;

  return (
    <section className="admin-pif" aria-labelledby="admin-sponsorship-title" aria-busy={isLoading}>
      <SectionHeading>
        <h2 id="admin-sponsorship-title" className="og-section-heading-block__title">Seed program sponsorships</h2>
        <p className="og-section-heading-block__body">
          Sponsorships are counted on their own, apart from gifts after seed requests and ordinary donations, so
          no gift is counted twice. Only money that has arrived counts; refunds and fees come off. Sponsorship is a
          reporting category, not a restricted fund.
        </p>
      </SectionHeading>

      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}

      {isLoading ? (
        <Card className="admin-finance__chart-card"><p role="status">Loading sponsorships…</p></Card>
      ) : error || !report || !sponsorships ? (
        <Card className="admin-finance__chart-card">
          <EmptyState compact icon="journal" title="This report is unavailable" actions={(
            <Button variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
          )}><p>We couldn&apos;t load sponsorships for this range.</p></EmptyState>
        </Card>
      ) : !hasActivity ? (
        <Card className="admin-finance__chart-card">
          <EmptyState compact icon="journal" title="No sponsorships in this range">
            <p>Sponsorships will show here once one has been paid.</p>
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="admin-finance__totals">
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Sponsorships paid</p>
              <p className="admin-finance__tile-value">{sponsorships.settledGifts}</p>
              <p className="admin-pif__tile-note">
                {sponsorships.byType.individual.settledGifts} individual, {sponsorships.byType.organization.settledGifts} organization
              </p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Net sponsorship revenue</p>
              <p className="admin-finance__tile-value">{money(sponsorships.netCents)}</p>
              <p className="admin-pif__tile-note">{money(sponsorships.grossCents)} gross</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Estimated funded packets</p>
              <p className="admin-finance__tile-value">
                {sponsorships.estimatedFundedPackets === null ? '—' : sponsorships.estimatedFundedPackets.toLocaleString()}
              </p>
              <p className="admin-pif__tile-note">
                {sponsorships.impactBasis.costPerPacketCents === null
                  ? 'Set a packet cost to estimate this'
                  : `Estimate at ${money(sponsorships.impactBasis.costPerPacketCents)} a packet`}
              </p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Checkouts completed</p>
              <p className="admin-finance__tile-value">{percent(sponsorships.funnel.checkoutCompletionRate)}</p>
              <p className="admin-pif__tile-note">
                {sponsorships.funnel.checkoutsCompleted} of {sponsorships.funnel.checkoutsStarted} started in this range
                {sponsorships.funnel.checkoutsPending > 0 ? `, ${sponsorships.funnel.checkoutsPending} pending` : ''}
              </p>
            </Card>
          </div>

          <Card className="admin-finance__chart-card">
            <dl className="admin-pif__money">
              <div><dt>Gross</dt><dd>{money(sponsorships.grossCents)}</dd></div>
              <div><dt>Refunded</dt><dd>{money(sponsorships.refundedCents)}</dd></div>
              <div><dt>Stripe fees</dt><dd>{money(sponsorships.fees.actualCents)}</dd></div>
              <div><dt>Estimated fees</dt><dd>{money(sponsorships.fees.estimatedCents)}</dd></div>
              <div><dt>Pending or failed</dt><dd>{sponsorships.pending.gifts} pending ({money(sponsorships.pending.amountCents)}), {sponsorships.gifts.failed} failed</dd></div>
              <div><dt>Anonymous</dt><dd>{sponsorships.anonymousGifts}</dd></div>
              <div><dt>Agreed to public recognition</dt><dd>{sponsorships.recognitionConsentGifts}</dd></div>
            </dl>
            {estimatedFees > 0 ? (
              <p className="admin-pif__note">
                {estimatedFees === 1 ? '1 sponsorship has' : `${estimatedFees} sponsorships have`} no recorded Stripe fee, so its fee is
                estimated at standard card pricing.
              </p>
            ) : null}
            <p className="admin-pif__note">{sponsorships.impactBasis.note} Funded packets are an estimate of mailing capacity, not people or families helped.</p>
          </Card>

          <Card className="admin-finance__chart-card">
            <h3 className="admin-pif__table-title" id="admin-sponsorship-groups">Compared with other gifts</h3>
            <p className="admin-pif__note">Paid in this range. Each gift is in exactly one row.</p>
            <div className="admin-table-scroll" role="region" aria-labelledby="admin-sponsorship-groups" tabIndex={0}>
              <table className="admin-pif__table">
                <thead>
                  <tr>
                    <th scope="col">Kind</th>
                    <th scope="col">Gifts</th>
                    <th scope="col">Gross</th>
                    <th scope="col">Refunded</th>
                    <th scope="col">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {([
                    ['Seed program sponsorships', sponsorships],
                    ['Gifts after seed requests', report.requestAssociated],
                    ['Ordinary donations', report.ordinary],
                  ] as const).map(([label, group]) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td>{group.settledGifts}</td>
                      <td>{money(group.grossCents)}</td>
                      <td>{money(group.refundedCents)}</td>
                      <td>{money(group.netCents)}</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row">All gifts</th>
                    <td>{report.all.settledGifts}</td>
                    <td>{money(report.all.grossCents)}</td>
                    <td>{money(report.all.refundedCents)}</td>
                    <td>{money(report.all.netCents)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </section>
  );
}
