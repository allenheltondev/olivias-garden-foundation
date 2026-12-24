import type { ReactNode } from 'react';
import { Button, Card } from '@olivias/ui';
import { chatGateState } from './chat-gate.mjs';

export interface ChatGateProps {
  tier?: string;
  entitlements?: string[];
  /** The chat entry point, rendered only when the grower's tier includes it. */
  children?: ReactNode;
  /** Called when the grower taps the upgrade button on the card. */
  onUpgrade?: () => void;
}

/**
 * Gates the guided garden chat behind Pro (#503). A grower whose
 * entitlements include `ai.assistant.chat` sees `children` (the chat entry
 * point); everyone else sees an upgrade card instead. Missing or malformed
 * input fails closed, mirroring the runtime gate in grn-agent.
 */
export function ChatGate({ tier, entitlements, children, onUpgrade }: ChatGateProps) {
  const { showChat, showUpgradeCard } = chatGateState({ tier, entitlements });

  if (showChat) {
    return <>{children}</>;
  }

  if (!showUpgradeCard) {
    return null;
  }

  return (
    <Card className="space-y-3" padding="6" data-testid="chat-upgrade-card">
      <h3 className="text-lg font-semibold text-neutral-900">Garden guide chat is a Pro feature</h3>
      <p className="text-sm text-neutral-600">
        The guided garden assistant chats through your plan step by step. Upgrade to Pro
        (upgrade.pro) to start or resume a conversation with it.
      </p>
      {onUpgrade ? (
        <Button onClick={onUpgrade} variant="primary">
          Upgrade to Pro
        </Button>
      ) : null}
    </Card>
  );
}

export default ChatGate;
