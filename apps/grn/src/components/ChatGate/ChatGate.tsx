import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getEntitlements } from '../../services/api';
import { ChatUpgradeCard } from './ChatUpgradeCard';
import { chatGateState } from './chat-gate.mjs';

export interface ChatGateProps {
  /** The chat entry point. Rendered only for growers entitled to it. */
  children: ReactNode;
}

export function ChatGate({ children }: ChatGateProps) {
  const entitlementsQuery = useQuery({
    queryKey: ['meEntitlements'],
    queryFn: getEntitlements,
    staleTime: 60 * 1000,
    retry: 1,
  });

  if (entitlementsQuery.isLoading) {
    return (
      <p className="text-sm text-neutral-600" role="status">
        Checking your plan…
      </p>
    );
  }

  const { showUpgradeCard } = chatGateState(entitlementsQuery.data);
  if (showUpgradeCard) {
    return (
      <ChatUpgradeCard
        onRetry={entitlementsQuery.data ? undefined : () => void entitlementsQuery.refetch()}
      />
    );
  }

  return <>{children}</>;
}

export default ChatGate;
