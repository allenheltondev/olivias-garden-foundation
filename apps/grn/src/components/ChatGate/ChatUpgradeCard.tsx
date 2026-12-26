import { useState } from 'react';
import { Button, Card } from '@olivias/ui';
import { createCheckoutSession } from '../../services/api';
import { createLogger } from '../../utils/logging';

const logger = createLogger('chat-upgrade');

export function ChatUpgradeCard() {
  const [isStarting, setIsStarting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  const startUpgrade = async () => {
    setIsStarting(true);
    setHasFailed(false);
    try {
      const { origin } = window.location;
      const session = await createCheckoutSession({
        successUrl: `${origin}/?upgrade=success`,
        cancelUrl: `${origin}/?upgrade=cancelled`,
      });
      window.location.assign(session.checkoutUrl);
    } catch (error) {
      logger.error(
        `Failed to start pro upgrade checkout: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      setHasFailed(true);
    } finally {
      setIsStarting(false);
    }
  };

  return (
    <Card className="space-y-3" padding="6" data-upgrade-hint="upgrade.pro">
      <h3 className="text-lg font-semibold text-neutral-900">Chat with your garden guide</h3>
      <p className="text-sm text-neutral-700">
        The garden guide is a Pro feature. Upgrade to Pro to plan your garden in a guided,
        AI-assisted chat.
      </p>
      <Button onClick={() => void startUpgrade()} variant="primary" disabled={isStarting}>
        {isStarting ? 'Opening checkout...' : 'Upgrade to Pro'}
      </Button>
      {hasFailed && (
        <p className="text-sm text-neutral-700" role="alert">
          We couldn't open checkout. Please try again.
        </p>
      )}
    </Card>
  );
}
