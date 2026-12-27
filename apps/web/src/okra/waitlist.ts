import { createContext, useContext, useEffect, useState } from 'react';
import { okraMapUrl } from './api';

export const seedSupplyUpdate = 'We’ve run out of seeds for new requests, so we’ll grow more okra and save seeds for next year.';
export const waitlistNotice = `${seedSupplyUpdate} New mailed requests join the 2027 waitlist. We’re fulfilling existing requests in the January batch. We’ll email you when your seeds are on the way.`;
export const WaitlistContext = createContext<boolean | null>(null);
export const useWaitlist = () => useContext(WaitlistContext);

// Keep the last known setting through transient failures. Submission always
// uses the server's current decision, including while this lookup is pending.
export function usePublicWaitlist(pathname: string) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let controller: AbortController | undefined;
    async function refresh() {
      if (document.hidden) return;
      controller?.abort();
      const current = new AbortController();
      controller = current;
      const deadline = setTimeout(() => current.abort(), 8000);
      try {
        const response = await fetch(okraMapUrl('/sponsorship/impact'), { cache: 'no-store', signal: current.signal });
        if (!response.ok) return;
        const data = await response.json();
        if (!current.signal.aborted && typeof data.waitlistEnabled === 'boolean') setEnabled(data.waitlistEnabled);
      } catch {
        // Retry on the next refresh.
      } finally {
        clearTimeout(deadline);
      }
    }
    void refresh();
    const timer = setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [pathname]);
  return enabled;
}
