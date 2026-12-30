import { useCallback, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Card, EmptyState } from '@olivias/ui';
import {
  getPayItForwardReport,
  getSeedFulfillmentReport,
  getSponsorshipReport,
  type AcquisitionChannel,
  type PayItForwardReport,
  type SeedBudgetStatus,
  type SeedFulfillmentReport,
} from '../api';
import type { AdminSession } from '../auth/session';
import { formatMoney, formatPercent, useMoneyRange, useReport } from './money';
import { MoneyHeader, Unavailable } from './MoneyShell';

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

function Facts({ rows }: { rows: Array<[string, ReactNode] | null> }) {
  return (
    <dl className="money-facts">
      {rows.map((row) => row && <div key={row[0]}><dt>{row[0]}</dt><dd>{row[1]}</dd></div>)}
    </dl>
  );
}

/** The answer to "is the seed program paying for itself?" in one sentence. */
function verdict({ totals, donationsAvailable }: SeedFulfillmentReport): string {
  const cost = totals.incurred.bestKnownCents;
  if (!donationsAvailable || totals.netDonationsCents === null) return "Gifts are unavailable right now, so we can't say whether they cover the cost.";
  if (cost === 0) return 'No mailing cost was recorded in this range, so there is nothing to cover.';
  const gap = totals.netFundingGapCents ?? cost - totals.netDonationsCents;
  return gap > 0
    ? `Not yet. Seed program gifts covered ${formatPercent(totals.revenueCoverageRate)} of the mailing cost, leaving ${formatMoney(gap)} to make up.`
    : `Yes. Seed program gifts covered the mailing cost, with ${formatMoney(-gap)} to spare.`;
}

function RequestsAndCost({ report }: { report: SeedFulfillmentReport }) {
  const { totals, current } = report;
  const gap = totals.netFundingGapCents;
  return (
    <>
      <p className="money-verdict">{verdict(report)}</p>
      <Facts rows={[
        ['Requests received', totals.received],
        ['Requests fulfilled', totals.fulfilled],
        ['Outstanding now', current.outstanding.requests],
        ['Waitlisted now', `${current.waitlisted.requests}${current.waitlistEnabled ? ' (waitlist on)' : ''}`],
        totals.handedOut ? ['Packets handed out in person', totals.handedOut.packets] : null,
        totals.packetsDistributed === undefined ? null : ['Total packets distributed', totals.packetsDistributed],
        ['Mailing cost', formatMoney(totals.incurred.bestKnownCents)],
        ['Coverage (gifts ÷ cost)', report.donationsAvailable ? formatPercent(totals.revenueCoverageRate) : 'Unavailable'],
        ['Funding gap', !report.donationsAvailable || gap === null ? 'Unavailable'
          : gap > 0 ? formatMoney(gap) : `None (${formatMoney(-gap)} over cost)`],
      ]} />
    </>
  );
}

function Budget({ budget }: { budget: SeedBudgetStatus }) {
  const month = new Date(`${budget.period.month}-01`)
    .toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  const projected = budget.projection.projectedEndOfMonthCents;
  const over = budget.monthlyBudgetCents === null ? 0 : projected - budget.monthlyBudgetCents;
  return (
    <Card className="money-card">
      <h2 className="money-card__title">Mailing budget for {month}</h2>
      {budget.budgetSet ? null : <p>No monthly budget is set. <Link to="/seeds/settings">Set one in seed settings</Link>.</p>}
      <Facts rows={[
        budget.budgetSet ? ['Budget', formatMoney(budget.monthlyBudgetCents)] : null,
        ['Spent so far', formatMoney(budget.incurred.bestKnownCents)],
        ['Spent plus open requests', formatMoney(budget.committedCents)],
        budget.remainingBudget ? ['Remaining after open requests', formatMoney(budget.remainingBudget.afterCommittedCents)] : null,
        ['Projected by month end', `${formatMoney(projected)}${over > 0 ? ` (${formatMoney(over)} over budget)` : ''}`],
      ]} />
    </Card>
  );
}

function Channels({ report }: { report: PayItForwardReport }) {
  const rows = report.channels.filter((row) => row.requests > 0 || row.channel === 'unknown');
  if (report.cohort.totals.requests === 0) {
    return (
      <EmptyState compact icon="journal" title="No seed requests in this range">
        <p>Choose another date range to look further back.</p>
      </EmptyState>
    );
  }
  return (
    <div className="admin-table-scroll money-table-wrap" role="region" aria-labelledby="money-channels" tabIndex={0}>
      <table className="money-table">
        <thead>
          <tr>
            {['Channel', 'Requests', 'Eligible', 'Opened checkout', 'Gave', 'Rate', 'Net'].map((name) => (
              <th key={name} scope="col">{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.channel}>
              <th scope="row">{CHANNEL_LABELS[row.channel] ?? row.channel}</th>
              <td>{row.requests}</td>
              <td>{row.eligibleRequests}</td>
              <td>{row.requestsWithCheckout}</td>
              <td>{row.convertedRequests}</td>
              <td>{formatPercent(row.eligibleConversionRate)}</td>
              <td>{formatMoney(row.netCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Whether the seed program pays for itself. Three reports, each loading and failing on its own. */
export function SeedProgramPage({ session }: { session: AdminSession }) {
  const { from, to, granularity } = useMoneyRange();
  const token = session.accessToken;
  const fulfillment = useReport(useCallback(() => getSeedFulfillmentReport(token, { from, to, granularity }), [token, from, to, granularity]));
  const sponsorship = useReport(useCallback(() => getSponsorshipReport(token, { from, to, granularity }), [token, from, to, granularity]));
  const payItForward = useReport(useCallback(() => getPayItForwardReport(token, { from, to, granularity }), [token, from, to, granularity]));

  return (
    <section className="admin-section admin-money">
      <MoneyHeader title="Seed program" />

      <Card className="money-card">
        <h2 className="money-card__title">Is it paying for itself?</h2>
        {fulfillment.isLoading ? <p role="status">Loading requests and mailing costs…</p>
          : fulfillment.data ? <RequestsAndCost report={fulfillment.data} />
          : <Unavailable what="Requests and mailing costs are" error={fulfillment.error} onRetry={fulfillment.retry} />}

        <h3 className="money-card__subtitle">Net seed program gifts</h3>
        {sponsorship.isLoading ? <p role="status">Loading gifts…</p>
          : sponsorship.data ? (
            <Facts rows={[
              ['Gifts after seed requests', formatMoney(sponsorship.data.requestAssociated.netCents)],
              ['Sponsorships', formatMoney(sponsorship.data.sponsorships.netCents)],
            ]} />
          ) : <Unavailable what="Gifts are" error={sponsorship.error} onRetry={sponsorship.retry} />}
      </Card>

      {fulfillment.data ? <Budget budget={fulfillment.data.budget} /> : null}

      <Card className="money-card">
        <h2 className="money-card__title" id="money-channels">By where requests came from</h2>
        <p>
          Requests made in this range and all their gifts so far. The channel comes from what the visitor&apos;s
          browser reported, so it is unverified.
        </p>
        {payItForward.isLoading ? <p role="status">Loading channels…</p>
          : payItForward.data ? <Channels report={payItForward.data} />
          : <Unavailable what="Channels are" error={payItForward.error} onRetry={payItForward.retry} />}
      </Card>

      {fulfillment.data ? (
        <details className="money-definitions">
          <summary>How these numbers are worked out</summary>
          <p>
            A packet is estimated at {formatMoney(fulfillment.data.costBasis.costPerPacketCents)} today
            ({formatMoney(fulfillment.data.costBasis.postageCents)} postage + {formatMoney(fulfillment.data.costBasis.packagingCents)} packaging);
            a recorded actual cost replaces the estimate. Gifts after seed requests and sponsorships are counted
            separately from ordinary donations, so no gift is counted twice. Eligible means a request could be
            shown the optional gift.
          </p>
          <dl>
            {Object.entries(fulfillment.data.definitions).map(([term, text]) => (
              <div key={term}><dt>{term}</dt><dd>{text}</dd></div>
            ))}
          </dl>
        </details>
      ) : null}
    </section>
  );
}
