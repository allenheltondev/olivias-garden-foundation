import { useEffect, useState } from 'react';
import { Navigate, Route, Routes, generatePath, useLocation, useParams } from 'react-router-dom';
import { Button, Card } from '@olivias/ui';
import { loadAdminSession, type AdminSession } from './auth/session';
import { AppShell } from './shell/AppShell';
import { SectionLayout } from './shell/SectionTabs';
import { SectionPlaceholder } from './shell/SectionPlaceholder';
import { COMMUNITY, MONEY, SEEDS, SITE, STORE } from './shell/sections';
import { PendingContext, usePendingLoader } from './services/pending';
import { TodayPage } from './pages/TodayPage';
import { SeedSettingsPage } from './pages/SeedSettingsPage';
import { FinancePage } from './pages/FinancePage';
import { NewsletterPage } from './pages/NewsletterPage';
import { ApiAccessPage } from './pages/ApiAccessPage';
import { SeedRequestsPage } from './pages/SeedRequestsPage';
import { OkraQueuePage } from './pages/OkraQueuePage';
import { StorePage } from './pages/StorePage';
import { StoreOrdersPage } from './pages/StoreOrdersPage';
import { PartnersPage } from './pages/PartnersPage';
import { PartnerDetailPage } from './pages/PartnerDetailPage';
import { WorkshopsPage } from './pages/WorkshopsPage';
import { ImpactPage } from './pages/ImpactPage';
import { McpKeysPage } from './pages/McpKeysPage';

const foundationHomeUrl = import.meta.env.VITE_FOUNDATION_URL
  ? import.meta.env.VITE_FOUNDATION_URL.replace(/\/+$/, '')
  : 'https://oliviasgarden.org';
const foundationLoginUrl = `${foundationHomeUrl}/login`;

function redirectToLogin() {
  const returnUrl = window.location.href;
  window.location.assign(`${foundationLoginUrl}?redirect=${encodeURIComponent(returnUrl)}`);
}

function FullPageMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="admin-fullpage">
      <p>{children}</p>
    </div>
  );
}

/** An address from before the sections existed. Keeps its `:id`, query and hash (Slack messages link with them). */
function MovedTo({ path }: { path: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: generatePath(path, useParams()), search, hash }} replace />;
}

function AdminConsole({ session }: { session: AdminSession }) {
  const pending = usePendingLoader(session.accessToken);

  return (
    <PendingContext value={pending}>
      <AppShell session={session}>
        <Routes>
          <Route path="/" element={<TodayPage session={session} />} />

          <Route path={SEEDS.path} element={<SectionLayout label={SEEDS.label} tabs={SEEDS.tabs} />}>
            <Route index element={<Navigate to="/seeds/requests" replace />} />
            <Route path="requests" element={<SeedRequestsPage session={session} />} />
            <Route path="batches" element={(
              <SectionPlaceholder title="Mailing batches">Until then, run mailing batches through your AI assistant.</SectionPlaceholder>
            )} />
            <Route path="map-review" element={<OkraQueuePage session={session} />} />
            <Route path="settings" element={<SeedSettingsPage session={session} />} />
          </Route>

          <Route path={MONEY.path} element={<SectionLayout label={MONEY.label} tabs={MONEY.tabs} />}>
            <Route index element={<Navigate to="/money/overview" replace />} />
            <Route path="overview" element={<FinancePage session={session} />} />
            <Route path="expenses" element={(
              <SectionPlaceholder title="Expenses">Until then, expenses are on the Overview tab.</SectionPlaceholder>
            )} />
            <Route path="in-kind" element={(
              <SectionPlaceholder title="In-kind contributions">Until then, in-kind contributions are on the Overview tab.</SectionPlaceholder>
            )} />
            <Route path="seed-program" element={(
              <SectionPlaceholder title="Seed program">Until then, the seed program reports are on the Overview tab.</SectionPlaceholder>
            )} />
          </Route>

          <Route path={COMMUNITY.path} element={<SectionLayout label={COMMUNITY.label} tabs={COMMUNITY.tabs} />}>
            <Route index element={<Navigate to="/community/partners" replace />} />
            <Route path="partners" element={<PartnersPage session={session} />} />
            <Route path="partners/:id" element={<PartnerDetailPage session={session} />} />
            <Route path="workshops" element={<WorkshopsPage session={session} />} />
            <Route path="newsletter" element={<NewsletterPage session={session} />} />
          </Route>

          <Route path={STORE.path} element={<SectionLayout label={STORE.label} tabs={STORE.tabs} />}>
            <Route index element={<Navigate to="/store/orders" replace />} />
            <Route path="orders" element={<StoreOrdersPage session={session} />} />
            <Route path="products" element={<StorePage session={session} />} />
          </Route>

          <Route path={SITE.path} element={<SectionLayout label={SITE.label} tabs={SITE.tabs} />}>
            <Route index element={<Navigate to="/site/content" replace />} />
            <Route path="content" element={<ImpactPage session={session} />} />
            <Route path="keys" element={<McpKeysPage session={session} />} />
            <Route path="api-requests" element={<ApiAccessPage session={session} />} />
          </Route>

          <Route path="/finance" element={<MovedTo path="/money/overview" />} />
          <Route path="/newsletter" element={<MovedTo path="/community/newsletter" />} />
          <Route path="/seed-requests" element={<MovedTo path="/seeds/requests" />} />
          <Route path="/api-access" element={<MovedTo path="/site/api-requests" />} />
          <Route path="/okra-queue" element={<MovedTo path="/seeds/map-review" />} />
          <Route path="/workshops" element={<MovedTo path="/community/workshops" />} />
          <Route path="/partners" element={<MovedTo path="/community/partners" />} />
          <Route path="/partners/:id" element={<MovedTo path="/community/partners/:id" />} />
          <Route path="/impact" element={<MovedTo path="/site/content" />} />
          <Route path="/ai-assistant" element={<MovedTo path="/site/keys" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AppShell>
    </PendingContext>
  );
}

export default function App() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(true);

  useEffect(() => {
    let mounted = true;
    void loadAdminSession().then((nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      setIsLoadingSession(false);
    });
    return () => {
      mounted = false;
    };
  }, []);

  if (isLoadingSession) {
    return <FullPageMessage>Loading admin session…</FullPageMessage>;
  }

  if (!session) {
    redirectToLogin();
    return <FullPageMessage>Redirecting to login…</FullPageMessage>;
  }

  if (!session.isAdmin) {
    return (
      <div className="admin-fullpage">
        <Card className="admin-restricted">
          <p className="og-section-label">Restricted</p>
          <h1>Administrator access is required.</h1>
          <p>Only signed-in administrators can reach the admin console.</p>
          <div className="admin-restricted__actions">
            <Button onClick={() => window.location.assign(foundationHomeUrl)}>
              Back to Olivia&apos;s Garden
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return <AdminConsole session={session} />;
}
