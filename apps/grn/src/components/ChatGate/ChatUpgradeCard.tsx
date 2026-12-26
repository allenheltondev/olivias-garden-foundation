import { useState } from 'react';
import { createCheckoutSession } from '../../services/api';
import { createLogger } from '../../utils/logging';
import { Button, Card } from '../ui';

const logger = createLogger('chat-gate');

export interface ChatUpgradeCardProps {
  /** Set when the grower's plan could not be read, so they can ask again. */
  onRetry?: () => void;
}

/** Shown in place of the chat entry point to growers without Pro. */
export function ChatUpgradeCard({ onRetry }: ChatUpgradeCardProps) {
  const [isStartingUpgrade, setIsStartingUpgrade] = useState(false);
  const [upgradeFailed, setUpgradeFailed] = useState(false);

  const startUpgrade = async () => {
    setIsStartingUpgrade(true);
    setUpgradeFailed(false);
    try {
      const origin = window.location.origin;
      const session = await createCheckoutSession({
        successUrl: `${origin}/?upgrade=success`,
        cancelUrl: `${origin}/?upgrade=cancelled`,
      });
      window.location.assign(session.checkoutUrl);
    } catch (error) {
      logger.error('Failed to start pro upgrade checkout', error as Error);
      setUpgradeFailed(true);
    } finally {
      setIsStartingUpgrade(false);
    }
  };

  return (
    <Card className="space-y-3" padding="6" data-upgrade-hint="upgrade.pro">
      <h3 className="text-lg font-semibold text-neutral-900">Garden guide chat is part of Pro</h3>
      <p className="text-sm text-neutral-700">
        Upgrade to Pro to plan your garden step by step with the Good Roots AI guide.
      </p>
      {onRetry ? (
        <div className="space-y-2">
          <p className="text-sm text-neutral-700" role="alert">
            We couldn&apos;t check your plan. If you already have Pro, try again.
          </p>
          <Button variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
      {upgradeFailed ? (
        <p className="text-sm text-neutral-700" role="alert">
          Checkout didn&apos;t open. Please try again.
        </p>
      ) : null}
      <Button onClick={() => void startUpgrade()} loading={isStartingUpgrade}>
        {isStartingUpgrade ? 'Opening checkout...' : 'Upgrade to Pro'}
      </Button>
    </Card>
  );
}
