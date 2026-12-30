import type { ReactNode } from 'react';
import { EmptyState, PageHeading } from '@olivias/ui';

export interface SectionPlaceholderProps {
  title: string;
  /** Where to do this work until the page exists. */
  children: ReactNode;
}

/** Stands in for a page that has a tab but is not built yet. */
export function SectionPlaceholder({ title, children }: SectionPlaceholderProps) {
  return (
    <section className="admin-section">
      <PageHeading title={title} />
      <EmptyState compact icon="tools" title="This page is on its way"><p>{children}</p></EmptyState>
    </section>
  );
}
