import type { ReactNode } from 'react';
import { Button } from '@olivias/ui';
import { chatGateState } from './chat-gate.mjs';

export interface ChatGateProps {
  tier?: string;
  entitlements?: string[];
  /** The chat entry point, shown only to growers entitled to it. */
  children: ReactNode;
  onUpgrade?: () => void;
}

export function ChatGate({ tier, entitlements, children, onUpgrade }: ChatGateProps) {
  const { showChat } = chatGateState({ tier, entitlements });
  if (showChat) return <>{children}</>;

  return (
    <section aria-labelledby="chat-upgrade-heading" data-upgrade-hint="upgrade.pro">
      <h2 id="chat-upgrade-heading">Chat with the garden guide is a Pro feature</h2>
      <p>Upgrade to Pro to plan your garden step by step with the guide.</p>
      {onUpgrade && (
        <Button variant="primary" onClick={onUpgrade}>
          Upgrade to Pro
        </Button>
      )}
    </section>
  );
}
