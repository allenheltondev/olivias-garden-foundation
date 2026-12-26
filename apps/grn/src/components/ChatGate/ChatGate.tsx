import type { ReactNode } from 'react';
import { chatGateState } from './chat-gate.mjs';

interface ChatGateProps {
  tier?: string;
  entitlements?: string[];
  /** The chat entry point, shown to Pro growers only. */
  children: ReactNode;
}

export function ChatGate({ tier, entitlements, children }: ChatGateProps) {
  const { showChat, showUpgradeCard } = chatGateState({ tier, entitlements });
  if (showChat) return <>{children}</>;
  if (!showUpgradeCard) return null;
  return (
    <section
      className="bg-white rounded-lg shadow-md p-6 space-y-2"
      aria-labelledby="chat-upgrade-heading"
      data-upgrade-hint="upgrade.pro"
    >
      <h3 id="chat-upgrade-heading" className="text-lg font-semibold text-gray-900">
        Chat with the garden guide on Pro
      </h3>
      <p className="text-sm text-gray-600">
        The guided garden assistant is part of Pro. Upgrade to Pro to start a conversation.
      </p>
    </section>
  );
}
