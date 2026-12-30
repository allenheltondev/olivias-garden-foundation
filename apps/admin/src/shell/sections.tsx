import type { ReactNode } from 'react';
import type { PendingId } from '../services/pending';
import type { SectionTab } from './SectionTabs';

export interface AdminSection {
  path: string;
  label: string;
  icon: ReactNode;
  tabs: SectionTab[];
  /** Queues handled in this section; their total is the nav badge. */
  pending: PendingId[];
}

function icon(path: string) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export const TODAY = {
  path: '/',
  label: 'Today',
  icon: icon('M4 5h2v2H4V5Zm4 0h12v2H8V5Zm-4 6h2v2H4v-2Zm4 0h12v2H8v-2Zm-4 6h2v2H4v-2Zm4 0h12v2H8v-2Z'),
};

export const SEEDS: AdminSection = {
  path: '/seeds',
  label: 'Seeds',
  icon: icon('M12 3c-3.5 3-5 6-5 9a5 5 0 0 0 4 4.9V21a1 1 0 1 0 2 0v-4.1a5 5 0 0 0 4-4.9c0-3-1.5-6-5-9Zm0 12a3 3 0 0 1-3-3c0-1.7.8-3.6 3-5.7 2.2 2.1 3 4 3 5.7a3 3 0 0 1-3 3Z'),
  tabs: [
    { to: '/seeds/requests', label: 'Requests' },
    { to: '/seeds/batches', label: 'Mailing batches' },
    { to: '/seeds/map-review', label: 'Map review' },
    { to: '/seeds/settings', label: 'Settings' },
  ],
  pending: ['seed-requests', 'mail-batches', 'okra-photos'],
};

export const MONEY: AdminSection = {
  path: '/money',
  label: 'Money',
  icon: icon('M5 21V10h3v11H5Zm5 0V4h3v17h-3Zm5 0v-7h3v7h-3Z'),
  tabs: [
    { to: '/money/overview', label: 'Overview' },
    { to: '/money/expenses', label: 'Expenses' },
    { to: '/money/in-kind', label: 'In-kind' },
    { to: '/money/seed-program', label: 'Seed program' },
  ],
  pending: ['in-kind', 'offline-donations'],
};

export const COMMUNITY: AdminSection = {
  path: '/community',
  label: 'Community',
  icon: icon('M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm8 0a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM8 13c-3.3 0-6.5 1.7-6.5 4.2V20h13v-2.8C14.5 14.7 11.3 13 8 13Zm8 0c-.5 0-1 0-1.5.1 1.3 1 2 2.4 2 4.1V20h6v-2.8c0-2.5-3.2-4.2-6.5-4.2Z'),
  tabs: [
    { to: '/community/partners', label: 'Partners' },
    { to: '/community/workshops', label: 'Workshops' },
    { to: '/community/newsletter', label: 'Newsletter' },
    { to: '/community/donor-bees', label: 'Donor bees' },
  ],
  pending: ['partner-follow-ups', 'donor-bees'],
};

export const STORE: AdminSection = {
  path: '/store',
  label: 'Store',
  icon: icon('M4 7h16l-1.2 11.1a2 2 0 0 1-2 1.9H7.2a2 2 0 0 1-2-1.9L4 7Zm4 0V5a4 4 0 0 1 8 0v2h-2V5a2 2 0 0 0-4 0v2H8Z'),
  tabs: [
    { to: '/store/orders', label: 'Orders' },
    { to: '/store/products', label: 'Products' },
  ],
  pending: ['store-orders'],
};

export const SITE: AdminSection = {
  path: '/site',
  label: 'Site & access',
  icon: icon('M12.65 10a6 6 0 1 0 0 4H17v3h3v-3h2v-4H12.65ZM7 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z'),
  tabs: [
    { to: '/site/content', label: 'Site content' },
    { to: '/site/keys', label: 'Assistant keys' },
    { to: '/site/api-requests', label: 'API requests' },
  ],
  pending: ['api-requests'],
};

export const SECTIONS = [SEEDS, MONEY, COMMUNITY, STORE, SITE];
