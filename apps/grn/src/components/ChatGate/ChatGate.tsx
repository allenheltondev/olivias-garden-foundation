import { useState } from 'react';
import { Button, Card } from '@olivias/ui';
import { createCheckoutSession } from '../../services/api';
import { createLogger } from '../../utils/logging';
import { chatGateState } from './chat-gate.mjs';

const logger = createLogger('chat-gate');

export interface ChatGateProps {
  /** The grower's tier, from GET /me/entitlements. */
  tier?: string;
  /** The grower's entitlement keys, from GET /me/entitlements. */
  entitlements?: string[];
  /** The chat entry point, rendered only for growers the gate allows. */
  children?: React.ReactNode;
}

/**
 * The app side of the Pro gate on the guided garden chat (#503). A grower
 * whose entitlements include `ai.assistant.chat` sees the chat entry point;
 * everyone else — free, supporter, or a lookup that did not answer — sees an
 * upgrade card instead. The runtime gate refuses the turn either way; this
 * only decides what the app shows, and it fails closed the same way.
 */
export function ChatGate({ tier, entitlements, children }: ChatGateProps) {
  const [isStartingUpgrade, setIsStartingUpgrade] = useState(false);
  const { showChat, showUpgradeCard } = chatGateState({ tier, entitlements });

  const handleStartUpgrade = async () => {
    try {
      setIsStartingUpgrade(true);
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
    } finally {
      setIsStartingUpgrade(false);
    }
  };

  if (showChat) {
    return <>{children}</>;
  }

  if (showUpgradeCard) {
    return (
      <Card className="space-y-3" padding="6" data-testid="chat-upgrade-card">
        <h3 className="text-lg font-semibold text-neutral-900">Garden guide chat is a Pro feature</h3>
        <p className="text-sm text-neutral-600">
          The guided garden assistant walks you through planning and planting, one question at a
          time. Upgrade to Pro to chat with it.
        </p>
        <Button
          onClick={() => void handleStartUpgrade()}
          variant="primary"
          disabled={isStartingUpgrade}
        >
          {isStartingUpgrade ? 'Opening checkout...' : 'Upgrade to Pro'}
        </Button>
      </Card>
    );
  }

  return null;
}

export default ChatGate;
