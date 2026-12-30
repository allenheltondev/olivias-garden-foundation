import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';

export interface SectionTab {
  to: string;
  label: string;
}

export interface SectionTabsProps {
  /** Names the navigation for screen readers, e.g. "Seeds". */
  label: string;
  tabs: SectionTab[];
}

/** Links between the pages of one section. They are routes, so this is navigation, not an ARIA tablist. */
export function SectionTabs({ label, tabs }: SectionTabsProps) {
  const nav = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // On a phone the row can scroll; keep the current tab in sight.
  useEffect(() => {
    nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);

  return (
    <nav ref={nav} className="admin-section-tabs" aria-label={`${label} pages`}>
      {tabs.map((tab) => <NavLink key={tab.to} to={tab.to}>{tab.label}</NavLink>)}
    </nav>
  );
}

/** Layout route: a section's tabs above whichever of its pages is open. */
export function SectionLayout(props: SectionTabsProps) {
  return (
    <>
      <SectionTabs {...props} />
      <Outlet />
    </>
  );
}
