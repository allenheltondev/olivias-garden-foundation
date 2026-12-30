import { PageHeading } from '@olivias/ui';
import type { AdminSession } from '../auth/session';
import { SeedFulfillmentSettingsPanel } from './SeedFulfillmentSettingsPanel';

export function SeedSettingsPage({ session }: { session: AdminSession }) {
  return (
    <section className="admin-section">
      <PageHeading title="Seed settings">
        <p>What mailing a packet costs, the monthly budget, and whether new requests join the waitlist.</p>
      </PageHeading>
      <SeedFulfillmentSettingsPanel accessToken={session.accessToken} />
    </section>
  );
}
