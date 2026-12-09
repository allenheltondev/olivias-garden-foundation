import { useEffect, useState } from 'react';
import { Button, Card, EmptyState, FormFeedback, SectionHeading } from '@olivias/ui';
import {
  getSeedFulfillmentReport,
  type SeedBudgetStatus,
  type SeedFulfillmentReport as Report,
  type SeedProgramRevenueByKind,
} from '../api';
import { SeedFulfillmentSettingsPanel } from './SeedFulfillmentSettingsPanel';

type Granularity = 'day' | 'week' | 'month';

export interface SeedFulfillmentReportProps {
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

function periodLabel(periodStart: string, granularity: Granularity, timeZone: string): string {
  const date = new Date(periodStart);
  if (Number.isNaN(date.valueOf())) return periodStart;
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone });
  if (granularity === 'day') return day;
  if (granularity === 'week') return `Week of ${day}`;
  return date.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone });
}

/** Pay it forward and sponsorship shares of seed program revenue. */
function byKindText(split: SeedProgramRevenueByKind): string {
  return `${money(split.payItForwardCents)} pay it forward, ${money(split.sponsorshipCents)} sponsorships`;
}

const BASIS_LABELS: Record<string, string> = { committed: 'committed', projected: 'projected' };

function thresholdStatus(threshold: SeedBudgetStatus['thresholds'][number]): string {
  const crossed = [
    threshold.committedCrossed ? 'committed' : null,
    threshold.projectedCrossed ? 'projected' : null,
  ].filter(Boolean);
  const now = crossed.length ? `crossed by ${crossed.join(' and ')} expense` : 'not crossed';
  if (!threshold.alert) return now;
  const basis = threshold.alert.basis.map((b) => BASIS_LABELS[b] ?? b).join(' and ');
  // Published means handed to notifications; Slack delivery is tracked there.
  const when = threshold.alert.publishedAt ? new Date(threshold.alert.publishedAt).toLocaleString() : '';
  return `${now}; alert ${threshold.alert.state === 'published' ? `issued ${when}`.trim() : 'pending'} (${basis})`;
}

function BudgetCard({ budget }: { budget: SeedBudgetStatus }) {
  const { period, projection } = budget;
  return (
    <Card className="admin-finance__chart-card">
      <h3 className="admin-pif__table-title" id="admin-seed-budget">
        Mailing budget for {period.month} ({period.timeZone})
      </h3>
      <p className="admin-pif__note">
        Day {Math.floor(period.elapsedDays)} of {period.daysInMonth}. {budget.budgetSet
          ? `Gross expense budget: ${money(budget.monthlyBudgetCents)}.`
          : 'No monthly budget is set, so there are no budget alerts.'}
      </p>
      <dl className="admin-pif__money">
        <div><dt>Sent this month</dt><dd>{money(budget.incurred.bestKnownCents)} ({budget.incurred.packets} packets)</dd></div>
        <div><dt>Open, not yet sent</dt><dd>{money(budget.outstandingCommitted.estimatedCents)} ({budget.outstandingCommitted.mailRequests})</dd></div>
        <div><dt>Committed</dt><dd>{money(budget.committedCents)}{budget.percentOfBudget ? ` · ${percent(budget.percentOfBudget.committed)}` : ''}</dd></div>
        <div>
          <dt>Projected by month end (projection)</dt>
          <dd>{money(projection.projectedEndOfMonthCents)}{budget.percentOfBudget ? ` · ${percent(budget.percentOfBudget.projected)}` : ''}</dd>
        </div>
        <div><dt>Waitlisted, not committed</dt><dd>{money(budget.waitlistedUncommitted.estimatedCents)} ({budget.waitlistedUncommitted.mailRequests})</dd></div>
        {budget.remainingBudget ? (
          <>
            <div><dt>Left after committed</dt><dd>{money(budget.remainingBudget.afterCommittedCents)}</dd></div>
            <div><dt>Left after projection</dt><dd>{money(budget.remainingBudget.afterProjectedCents)}</dd></div>
          </>
        ) : null}
        <div>
          <dt>Net seed program gifts this month</dt>
          <dd>
            {money(budget.netDonationsCents)}
            {budget.netDonationsByKind ? ` (${byKindText(budget.netDonationsByKind)})` : ''}
          </dd>
        </div>
        <div>
          <dt>Net funding gap (projected)</dt>
          <dd>{budget.netFundingGap ? money(budget.netFundingGap.projectedCents) : '—'}</dd>
        </div>
      </dl>
      <p className="admin-pif__note">
        Projection: {projection.mailRequestsThisMonth} mailed requests so far this month, about {projection.dailyDemand} a day,
        {projection.waitlistEnabled
          ? ` would add about ${projection.projectedWaitlistAdditions} to the waitlist (not committed).`
          : ` adds about ${projection.projectedNewRequests} more (${money(projection.projectedNewCents)}).`}
        {' '}The budget is compared with expense, not expense minus donations.
      </p>
      {budget.thresholds.length > 0 ? (
        <ul className="admin-seed-budget__thresholds">
          {budget.thresholds.map((threshold) => (
            <li key={threshold.percent}>
              {threshold.percent}% ({money(threshold.thresholdCents)}): {thresholdStatus(threshold)}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

/**
 * Seed fulfillment costs, budget and the waitlist (#455). Estimated packet
 * costs, kept apart from recorded actuals; committed (open) apart from
 * waitlisted; and the gross budget apart from the net funding gap.
 */
export function SeedFulfillmentReport({ accessToken, from, to, granularity }: SeedFulfillmentReportProps) {
  const [report, setReport] = useState<Report | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    void getSeedFulfillmentReport(accessToken, { from, to, granularity })
      .then((response) => { if (active) setReport(response); })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'Unable to load the seed fulfillment report.');
      })
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [accessToken, from, to, granularity, attempt]);

  const totals = report?.totals;

  return (
    <section className="admin-pif" aria-labelledby="admin-seed-fulfillment-title" aria-busy={isLoading}>
      <SectionHeading>
        <h2 id="admin-seed-fulfillment-title" className="og-section-heading-block__title">Seed mailing costs</h2>
        <p className="og-section-heading-block__body">
          What sending seeds costs, from an estimated cost per packet, against the optional monthly budget and the gifts
          given after seed requests. Packets keep the estimate they were sent under; a recorded actual cost replaces it.
        </p>
      </SectionHeading>

      {error ? <FormFeedback tone="error">{error}</FormFeedback> : null}

      {isLoading && !report ? (
        <Card className="admin-finance__chart-card"><p role="status">Loading seed mailing costs…</p></Card>
      ) : !report || !totals ? (
        <Card className="admin-finance__chart-card">
          <EmptyState compact icon="journal" title="This report is unavailable" actions={(
            <Button variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
          )}><p>We couldn't load seed mailing costs.</p></EmptyState>
        </Card>
      ) : (
        <>
          <BudgetCard budget={report.budget} />

          <div className="admin-finance__totals">
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Requests received</p>
              <p className="admin-finance__tile-value">{totals.received}</p>
              <p className="admin-pif__tile-note">{totals.receivedMail} by mail, {totals.enteredWaitlist} waitlisted</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Fulfilled</p>
              <p className="admin-finance__tile-value">{totals.fulfilled}</p>
              <p className="admin-pif__tile-note">{totals.fulfilledMail} mailed, {totals.cancelled} cancelled</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Outstanding now</p>
              <p className="admin-finance__tile-value">{report.current.outstanding.requests}</p>
              <p className="admin-pif__tile-note">{money(report.current.outstanding.committedEstimatedCents)} committed (est.)</p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Waitlisted now</p>
              <p className="admin-finance__tile-value">{report.current.waitlisted.requests}</p>
              <p className="admin-pif__tile-note">
                {money(report.current.waitlisted.uncommittedEstimatedCents)} not committed · waitlist {report.current.waitlistEnabled ? 'on' : 'off'}
              </p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Mailing cost</p>
              <p className="admin-finance__tile-value">{money(totals.incurred.bestKnownCents)}</p>
              <p className="admin-pif__tile-note">
                {money(totals.incurred.estimatedCents)} estimated; {totals.incurred.actual.packets} packets with actual cost
                ({money(totals.incurred.actual.cents)})
              </p>
            </Card>
            <Card className="admin-finance__tile">
              <p className="admin-finance__tile-label">Covered by seed program gifts</p>
              <p className="admin-finance__tile-value">{percent(totals.revenueCoverageRate)}</p>
              <p className="admin-pif__tile-note">
                {report.donationsAvailable
                  ? `${money(totals.netDonationsCents)} net${totals.netDonationsByKind ? ` (${byKindText(totals.netDonationsByKind)})` : ''}; gap ${money(totals.netFundingGapCents)}`
                  : 'Donations unavailable right now'}
              </p>
            </Card>
          </div>

          <Card className="admin-finance__chart-card">
            <h3 className="admin-pif__table-title" id="admin-seed-fulfillment-periods">By period</h3>
            <p className="admin-pif__note">
              Estimated at {money(report.costBasis.costPerPacketCents)} a packet today ({money(report.costBasis.postageCents)} postage
              + {money(report.costBasis.packagingCents)} packaging). Periods start at midnight {report.range.timeZone}.
            </p>
            <div className="admin-table-scroll" role="region" aria-labelledby="admin-seed-fulfillment-periods" tabIndex={0}>
              <table className="admin-pif__table">
                <thead>
                  <tr>
                    <th scope="col">Period</th>
                    <th scope="col">Received</th>
                    <th scope="col">Fulfilled</th>
                    <th scope="col">Waitlisted</th>
                    <th scope="col">Mailing cost</th>
                    <th scope="col">Net donations</th>
                  </tr>
                </thead>
                <tbody>
                  {report.buckets.map((bucket) => (
                    <tr key={bucket.periodStart}>
                      <th scope="row">{periodLabel(bucket.periodStart, granularity, report.range.timeZone)}</th>
                      <td>{bucket.received}</td>
                      <td>{bucket.fulfilled}</td>
                      <td>{bucket.enteredWaitlist}</td>
                      <td>{money(bucket.incurred.bestKnownCents)}</td>
                      <td>{money(bucket.netDonationsCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details>
              <summary>How these numbers are worked out</summary>
              <dl className="admin-seed-fulfillment__definitions">
                {Object.entries(report.definitions).map(([term, text]) => (
                  <div key={term}><dt>{term}</dt><dd>{text}</dd></div>
                ))}
              </dl>
            </details>
          </Card>
        </>
      )}

      <SeedFulfillmentSettingsPanel accessToken={accessToken} onSaved={() => setAttempt((value) => value + 1)} />
    </section>
  );
}
