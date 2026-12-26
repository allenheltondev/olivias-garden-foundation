import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@olivias/ui';
import { getEntitlements } from '../../services/api';
import { chatGateState } from './chat-gate.mjs';
import { ChatUpgradeCard } from './ChatUpgradeCard';

/**
 * Wraps the garden guide chat's entry point: Pro growers get `children`,
 * everyone else gets the upgrade card.
 */
export function ChatGate({ children }: { children: ReactNode }) {
  const entitlementsQuery = useQuery({
    queryKey: ['meEntitlements'],
    queryFn: getEntitlements,
    staleTime: 60 * 1000,
    retry: 1,
  });

  // Don't flash an upsell at a Pro grower while their plan is still loading.
  if (entitlementsQuery.isLoading) {
    return (
      <p className="text-sm text-neutral-600" role="status">
        Checking your plan…
      </p>
    );
  }

  if (chatGateState(entitlementsQuery.data).showChat) return <>{children}</>;

  return (
    <div className="space-y-3">
      {!entitlementsQuery.data && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-neutral-700" role="alert">
            We couldn't check your plan, so the chat is unavailable for now.
          </p>
          <Button variant="secondary" onClick={() => void entitlementsQuery.refetch()}>
            Try again
          </Button>
        </div>
      )}
      <ChatUpgradeCard />
    </div>
  );
}
