import type { ReactNode } from 'react';
import { Button } from '@olivias/ui';
import { chatGateState } from './chat-gate.mjs';

export interface ChatGateProps {
  tier?: string;
  entitlements?: unknown;
  /** The chat entry point, shown only to growers with chat access. */
  children: ReactNode;
  onUpgrade?: () => void;
  isUpgrading?: boolean;
}

export function ChatGate({ tier, entitlements, children, onUpgrade, isUpgrading = false }: ChatGateProps) {
  const { showChat } = chatGateState({ tier, entitlements });
  if (showChat) return <>{children}</>;

  return (
    <section
      aria-label="Garden guide chat"
      data-upgrade-hint="upgrade.pro"
      className="rounded-base border border-neutral-200 bg-neutral-50 p-4 space-y-2"
    >
      <h2 className="text-base font-semibold text-neutral-900">Chat with the garden guide</h2>
      <p className="text-sm text-neutral-700">
        The garden guide chat is a Pro feature. Upgrade to Pro to plan your garden in conversation.
      </p>
      {onUpgrade && (
        <Button onClick={onUpgrade} variant="primary" disabled={isUpgrading}>
          {isUpgrading ? 'Opening checkout...' : 'Upgrade to Pro'}
        </Button>
      )}
    </section>
  );
}
