import { Button } from '@olivias/ui';
import type { AdminSession } from '../auth/session';
import { usePending } from '../services/pending';
import { InKindContributions } from './InKindContributions';
import { useMoneyRange } from './money';
import { MoneyHeader } from './MoneyShell';

export function InKindPage({ session }: { session: AdminSession }) {
  const { first, last, rangeId, setRangeId } = useMoneyRange();
  // The badge counts donors owed a letter since January 1 of last year, which
  // can reach further back than the range on screen.
  const owed = usePending().entries['in-kind'];
  const owedCount = owed?.status === 'ready' ? owed.count : 0;
  return (
    <section className="admin-section admin-money">
      <MoneyHeader title="In-kind contributions" />
      {owedCount > 0 && rangeId !== 'last-year' ? (
        <p>
          {owedCount} {owedCount === 1 ? 'donor is' : 'donors are'} owed a written acknowledgment across this year and last.{' '}
          <Button size="sm" variant="ghost" onClick={() => setRangeId('last-year')}>Show last year</Button>
        </p>
      ) : null}
      <InKindContributions token={session.accessToken} from={first} to={last} />
    </section>
  );
}
