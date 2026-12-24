import { useState } from 'react';
import { Button, Card } from '@olivias/ui';
import { createCheckoutSession } from '../../services/api';
import { createLogger } from '../../utils/logging';
import { chatGateState } from './chat-gate.mjs';

const logger = createLogger('chat-gate');

export interface ChatGateProps {
  /** The grower's tier and entitlements from GET /me/entitlements. */
  tier?: string;
  entitlements?: string[];
  /** The chat entry point, rendered only when the gate allows it. */
  children?: React.ReactNode;
}

/**
 * Gates the guided garden chat behind Pro (#503). A grower whose
 * entitlements include `ai.assistant.chat` sees the chat entry point
 * (`children`); anyone else — free, supporter, or a lookup that did not
 * resolve — sees an upgrade card instead. The UI fails closed, mirroring the
 * runtime gate in services/grn-agent.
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

  if (!showUpgradeCard) {
    return null;
  }

  return (
    <Card className="space-y-3" padding="6" data-testid="chat-upgrade-card">
      <div className="space-y-1">
        <h3 className="text-lg font-semibold text-neutral-900">Ask the garden guide</h3>
        <p className="text-sm text-neutral-600">
          The guided garden assistant is a Pro feature. Upgrade to plan your garden with a
          guided conversation that knows your beds, crops and reminders.
        </p>
      </div>
      <p className="rounded-base border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700" role="status">
        Chat with the garden guide is included with Pro (upgrade.pro).
      </p>
      <Button
        onClick={() => void handleStartUpgrade()}
        variant="primary"
        disabled={isStartingUpgrade}
        loading={isStartingUpgrade}
      >
        {isStartingUpgrade ? 'Opening checkout...' : 'Upgrade to Pro'}
      </Button>
    </Card>
  );
}

export default ChatGate;
