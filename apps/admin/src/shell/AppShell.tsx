import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { AvatarMenu, SiteHeader } from '@olivias/ui';
import { signOut } from 'aws-amplify/auth';
import type { AdminSession } from '../auth/session';
import { countWaiting, usePending } from '../services/pending';
import { SECTIONS, TODAY } from './sections';

const foundationLogo = '/images/icons/logo.svg';

const foundationHomeUrl = import.meta.env.VITE_FOUNDATION_URL
  ? import.meta.env.VITE_FOUNDATION_URL.replace(/\/+$/, '')
  : 'https://oliviasgarden.org';

const grnUrl = (import.meta.env.VITE_GRN_URL as string | undefined)?.replace(/\/+$/, '')
  ?? 'https://grn.oliviasgarden.org';

const NAV_EXPANDED_STORAGE_KEY = 'og-admin-nav-expanded';

function NavItem({ path, label, icon, waiting = 0, showTitle, onNavigate }: {
  path: string;
  label: string;
  icon: ReactNode;
  waiting?: number;
  showTitle: boolean;
  onNavigate: () => void;
}) {
  return (
    <li>
      <NavLink
        to={path}
        end={path === '/'}
        className={({ isActive }) => `admin-vertical-nav__link ${isActive ? 'is-active' : ''}`.trim()}
        aria-label={waiting > 0 ? `${label}, ${waiting} waiting` : label}
        title={showTitle ? label : undefined}
        onClick={onNavigate}
      >
        <span className="admin-vertical-nav__icon" aria-hidden="true">{icon}</span>
        <span className="admin-vertical-nav__label">{label}</span>
        {waiting > 0 ? (
          <span className="admin-vertical-nav__badge" aria-hidden="true">{waiting > 999 ? '999+' : waiting}</span>
        ) : null}
      </NavLink>
    </li>
  );
}

function getInitials(session: AdminSession): string {
  const source = session.displayName?.trim() || session.email?.trim() || '';
  if (!source) return 'A';
  const parts = source
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);

  return parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') || source.slice(0, 2).toUpperCase();
}

function readStoredExpanded(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const stored = window.localStorage.getItem(NAV_EXPANDED_STORAGE_KEY);
    if (stored === null) return true;
    return stored === 'true';
  } catch {
    return true;
  }
}

export interface AppShellProps {
  session: AdminSession;
  children: ReactNode;
}

export function AppShell({ session, children }: AppShellProps) {
  const [expanded, setExpanded] = useState<boolean>(() => readStoredExpanded());
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { entries } = usePending();

  useEffect(() => {
    try {
      window.localStorage.setItem(NAV_EXPANDED_STORAGE_KEY, String(expanded));
    } catch {
      // ignore storage errors
    }
  }, [expanded]);

  // Close the mobile drawer whenever the route changes.
  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  // Escape key dismissal + lock background scroll while the drawer is open.
  useEffect(() => {
    if (!mobileNavOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileNavOpen]);

  const handleLogout = async () => {
    try {
      await signOut();
    } catch {
      // Ignore sign-out errors; local session is cleared on reload anyway.
    }
    window.location.assign(`${foundationHomeUrl}/login`);
  };

  const closeMobileNav = () => setMobileNavOpen(false);

  return (
    <div className="og-app-shell admin-app-shell">
      <SiteHeader
        brandLogoSrc={foundationLogo}
        brandLogoAlt=""
        brandEyebrow="Olivia's Garden Foundation"
        brandTitle="Administration console"
        brandHref="/"
        brandAriaLabel="Olivia's Garden Foundation administration console, go to Today"
        onBrandClick={() => void navigate('/')}
        utility={(
          <div className="og-auth-utility">
            <AvatarMenu
              initials={getInitials(session)}
              label={session.displayName || session.email || 'Administrator'}
              appLinks={[
                { id: 'foundation', label: 'Foundation home', href: foundationHomeUrl },
                { id: 'grn', label: 'Garden Planner', href: grnUrl },
              ]}
              onLogout={handleLogout}
            />
          </div>
        )}
      />
      <div
        className={`admin-shell-body ${expanded ? 'is-expanded' : 'is-collapsed'} ${mobileNavOpen ? 'is-mobile-nav-open' : ''}`.trim()}
      >
        <button
          type="button"
          className="admin-mobile-nav-trigger"
          aria-expanded={mobileNavOpen}
          aria-controls="admin-vertical-nav"
          aria-label="Open admin sections"
          onClick={() => setMobileNavOpen(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M4 7h16v2H4V7Zm0 4h16v2H4v-2Zm0 4h16v2H4v-2Z" fill="currentColor" />
          </svg>
          <span>Sections</span>
        </button>

        <button
          type="button"
          className="admin-mobile-nav-backdrop"
          aria-label="Close admin sections"
          tabIndex={mobileNavOpen ? 0 : -1}
          onClick={() => setMobileNavOpen(false)}
        />

        <aside
          id="admin-vertical-nav"
          className={`admin-vertical-nav ${expanded ? 'is-expanded' : 'is-collapsed'} ${mobileNavOpen ? 'is-mobile-open' : ''}`.trim()}
          aria-label="Admin sections"
        >
          <div className="admin-vertical-nav__mobile-header">
            <span className="admin-vertical-nav__mobile-title">Admin sections</span>
            <button
              type="button"
              className="admin-vertical-nav__mobile-close"
              aria-label="Close admin sections"
              onClick={() => setMobileNavOpen(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path
                  d="M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4L13.4 12 19 6.4 17.6 5 12 10.6 6.4 5Z"
                  fill="currentColor"
                />
              </svg>
            </button>
          </div>

          <ul className="admin-vertical-nav__list" role="list">
            <NavItem {...TODAY} showTitle={!expanded} onNavigate={closeMobileNav} />
            {SECTIONS.map(({ path, label, icon, pending }) => (
              <NavItem
                key={path}
                path={path}
                label={label}
                icon={icon}
                waiting={countWaiting(entries, pending)}
                showTitle={!expanded}
                onNavigate={closeMobileNav}
              />
            ))}
          </ul>

          <button
            type="button"
            className="admin-vertical-nav__toggle"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse navigation' : 'Expand navigation'}
            title={expanded ? 'Collapse navigation' : 'Expand navigation'}
            onClick={() => setExpanded((current) => !current)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                d={expanded
                  ? 'M15.4 6.4 14 5l-7 7 7 7 1.4-1.4L9.8 12Z'
                  : 'M8.6 6.4 10 5l7 7-7 7-1.4-1.4L14.2 12Z'}
                fill="currentColor"
              />
            </svg>
          </button>
        </aside>

        <main className="admin-shell-main">
          <div className="admin-shell-main__inner">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
