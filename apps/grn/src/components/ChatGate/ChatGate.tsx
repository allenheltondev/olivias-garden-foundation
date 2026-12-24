import { useState, type ReactNode } from 'react';
import { Button, Card } from '@olivias/ui';
import { createCheckoutSession } from '../../services/api';
import { createLogger } from '../../utils/logging';
import { chatGateState } from './chat-gate.mjs';

const logger = createLogger('chat-gate');

export interface ChatGateProps {
  /** `tier` and `entitlements` from `GET /me/entitlements`. */
  tier?: string;
  entitlements?: string[];
  /** True while the entitlements are still being fetched. */
  isLoading?: boolean;
  /** The chat entry point. Rendered only for a grower who may chat. */
  children: ReactNode;
}

function UpgradeCard() {
  const [isStarting, setIsStarting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  const startUpgrade = async () => {
    setIsStarting(true);
    setHasFailed(false);
    try {
      const origin = window.location.origin;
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
      <h2 className="text-lg font-semibold text-neutral-900">The garden guide is a Pro feature</h2>
      <p className="text-sm text-neutral-700">
        Upgrade to Pro to plan your garden in a guided chat, one step at a time.
      </p>
      <Button variant="primary" size="md" onClick={() => void startUpgrade()} disabled={isStarting}>
        {isStarting ? 'Opening checkout...' : 'Upgrade to Pro'}
      </Button>
      {hasFailed ? (
        <p className="text-sm text-neutral-700" role="alert">
          Checkout could not be opened. Try again in a moment.
        </p>
      ) : null}
    </Card>
  );
}

/**
 * Shows the chat entry point to growers who may chat, and an upgrade card to
 * everyone else.
 */
export function ChatGate({ tier, entitlements, isLoading = false, children }: ChatGateProps) {
  if (isLoading) {
    return <p role="status">Checking your plan…</p>;
  }
  const { showUpgradeCard } = chatGateState({ tier, entitlements });
  return showUpgradeCard ? <UpgradeCard /> : <>{children}</>;
}

export default ChatGate;
