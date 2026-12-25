import { Link } from 'react-router-dom';
import { Button, Panel, SectionHeading } from '@olivias/ui';
import { PlantLoader } from '../components/branding/PlantLoader';
import {
  CHECKOUT_MAX_ATTEMPTS,
  CHECKOUT_SUPPORT_EMAIL,
  checkoutSuccessState,
  tierLabel,
  unlockedFeatures,
} from '../billing/checkoutSuccess';
import { useCheckoutEntitlements } from '../billing/useCheckoutEntitlements';

const SUPPORT_MAILTO = `mailto:${CHECKOUT_SUPPORT_EMAIL}?subject=${encodeURIComponent(
  'Pro upgrade not showing'
)}`;

function StatusPanel({ children }: { children: string }) {
  return (
    <Panel className="grn-page-status" role="status">
      <PlantLoader size="md" />
      <p>{children}</p>
    </Panel>
  );
}

/**
 * Landing page for Stripe checkout (`/billing/success`). Confirms the upgrade
 * and lists what the new tier unlocks. If the subscription webhook has not
 * updated the account yet, it keeps re-checking entitlements for a short time
 * and then points the grower to support.
 */
export function CheckoutSuccessPage() {
  const { attempt, entitlements, error, restart } = useCheckoutEntitlements();

  if (attempt === 0) {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Confirming your upgrade"
          body="One moment while we check your account."
        />
        <StatusPanel>Loading your account…</StatusPanel>
      </section>
    );
  }

  const { phase, tier } = checkoutSuccessState({
    attempt,
    maxAttempts: CHECKOUT_MAX_ATTEMPTS,
    entitlements,
    error,
  });

  if (phase === 'finishing') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Finishing up"
          body="Your upgrade is on its way. We're checking your account, and this usually takes a few seconds."
        />
        <StatusPanel>Checking your account…</StatusPanel>
      </section>
    );
  }

  if (phase === 'success' && tier) {
    const features = unlockedFeatures(entitlements?.entitlements ?? []);

    return (
      <section className="grn-section">
        <SectionHeading
          title={`You're on ${tierLabel(tier)}`}
          body="Thanks for supporting the garden. Your upgrade is confirmed."
        />
        <Panel className="space-y-4">
          {features.length > 0 ? (
            <>
              <h3>Now unlocked</h3>
              <ul>
                {features.map((feature) => (
                  <li key={feature.entitlementKey}>
                    <Link to={feature.href}>{feature.label}</Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>There are no new features to show yet.</p>
          )}
          <Link className="og-button og-button--secondary og-button--md" to="/">
            Back to today
          </Link>
        </Panel>
      </section>
    );
  }

  if (phase === 'support') {
    return (
      <section className="grn-section">
        <SectionHeading
          title="Your upgrade is taking longer than expected"
          body="We haven't been able to confirm Pro on your account yet. Give it a minute and check again. If it still isn't showing, email us and we'll sort it out."
        />
        <Panel className="space-y-4">
          <div className="flex flex-wrap gap-3">
            <Button variant="primary" onClick={restart}>
              Check again
            </Button>
            <Link className="og-button og-button--secondary og-button--md" to="/">
              Back to today
            </Link>
          </div>
          <p>
            Email <a href={SUPPORT_MAILTO}>{CHECKOUT_SUPPORT_EMAIL}</a> and include the email
            address on your account.
          </p>
        </Panel>
      </section>
    );
  }

  return (
    <section className="grn-section">
      <SectionHeading
        title="We couldn't confirm your upgrade"
        body="Something went wrong while we loaded your account. Try again, or email us if it keeps happening."
      />
      <Panel className="space-y-4">
        <p role="alert">We couldn't load your account details.</p>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={restart}>
            Try again
          </Button>
          <Link className="og-button og-button--secondary og-button--md" to="/">
            Back to today
          </Link>
        </div>
        <p>
          Email <a href={SUPPORT_MAILTO}>{CHECKOUT_SUPPORT_EMAIL}</a> if this keeps happening.
        </p>
      </Panel>
    </section>
  );
}

export default CheckoutSuccessPage;
