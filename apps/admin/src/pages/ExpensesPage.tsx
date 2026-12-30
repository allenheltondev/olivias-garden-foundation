import type { AdminSession } from '../auth/session';
import { Ledger } from './Ledger';
import { useMoneyRange } from './money';
import { MoneyHeader } from './MoneyShell';

export function ExpensesPage({ session }: { session: AdminSession }) {
  const { first, last } = useMoneyRange();
  return (
    <section className="admin-section admin-money">
      <MoneyHeader title="Expenses" />
      <Ledger token={session.accessToken} from={first} to={last} />
    </section>
  );
}
