import { stories } from './site/stories.mjs';
import { StoriesPage, StoryPage } from './site/pages/Stories';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import {
  confirmPasswordReset,
  confirmSignUp,
  getCognitoConfig,
  requestPasswordReset,
  resendSignUpCode,
  restoreAuthSession,
  signInWithPassword,
  signOut,
  startHostedLogin,
  signUpWithPassword,
} from './auth/cognito';
import type { AuthSession } from './auth/session';
import { SiteFooter, SiteHeader } from './site/chrome';
import { WaitlistContext, usePublicWaitlist } from './okra/waitlist';
import { SiteAnnouncement } from './site/components/SiteAnnouncement';
import { webApiBase } from './site/routes';
import { useRouteSeo } from './site/seo';
import { LoginPage } from './site/pages/LoginPage';
import { NotFoundPage } from './site/pages/NotFoundPage';
import { RefundPolicyPage } from './site/pages/RefundPolicyPage';
import { TransparencyPage } from './site/pages/TransparencyPage';
import { readRedirectTargetFromSearch } from './auth/redirect';
import { readReauth } from './auth/redirect-policy.mjs';
import {
  AboutPage,
  ContactPage,
  DataDeletionPage,
  GetInvolvedPage,
  GoodRootsPage,
  HomePage,
  ImpactPage,
  OkraPage,
  PrivacyPolicyPage,
  TermsOfServicePage,
} from './site/pages/content-pages';
import { AuthCallbackPage } from './site/pages/AuthCallbackPage';
import { getRouteByPath } from './site/routes';
import { usePathname } from './site/usePathname';

const GardenGuide = lazy(async () => ({ default: (await import('./site/pages/GardenGuide')).GardenGuide }));
const DonatePage = lazy(async () => {
  const module = await import('./site/pages/DonatePage');
  return { default: module.DonatePage };
});

const ProfilePage = lazy(async () => {
  const module = await import('./site/pages/ProfilePage');
  return { default: module.ProfilePage };
});

const OkraSubmissionsPage = lazy(async () => {
  const module = await import('./site/pages/OkraSubmissionsPage');
  return { default: module.OkraSubmissionsPage };
});

const PartnersPage = lazy(async () => {
  const module = await import('./site/pages/PartnersPage');
  return { default: module.PartnersPage };
});

const SponsorSeedsPage = lazy(async () => {
  const module = await import('./site/pages/SponsorSeedsPage');
  return { default: module.SponsorSeedsPage };
});

const FaqPage = lazy(async () => {
  const module = await import('./site/pages/FaqPage');
  return { default: module.FaqPage };
});

const WhereOkraIsGrowingPage = lazy(async () => {
  const module = await import('./site/pages/WhereOkraIsGrowingPage');
  return { default: module.WhereOkraIsGrowingPage };
});
const OkraGuidePage = lazy(async () => {
  const module = await import('./site/pages/OkraGuidePage');
  return { default: module.OkraGuidePage };
});

const WorkshopsPage = lazy(async () => {
  const module = await import('./site/pages/WorkshopsPage');
  return { default: module.WorkshopsPage };
});

const WorkshopDetailPage = lazy(async () => {
  const module = await import('./site/pages/WorkshopDetailPage');
  return { default: module.WorkshopDetailPage };
});

function App() {
  const { pathname, navigate } = usePathname();
  const authConfig = getCognitoConfig();
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loginModePreference, setLoginModePreference] = useState<'login' | 'signup'>('login');
  const [profileAvatarUrl, setProfileAvatarUrl] = useState<string | null>(null);
  const page = getRouteByPath(pathname);

  useRouteSeo(page, pathname);

  useEffect(() => {
    let active = true;

    // /login?reauth=1: an app needs a fresh sign-in (the admin app, before
    // minting an MCP key), so forget the stored session instead of handing it
    // straight back. The redirect param still applies after signing in.
    if (window.location.pathname === '/login' && readReauth(window.location.search)) {
      signOut(authConfig);
      const params = new URLSearchParams(window.location.search);
      params.delete('reauth');
      const query = params.toString();
      window.history.replaceState(null, '', `/login${query ? `?${query}` : ''}`);
      setAuthSession(null);
      setAuthReady(true);
      return () => {
        active = false;
      };
    }

    restoreAuthSession(authConfig)
      .then((session) => {
        if (!active) {
          return;
        }
        setAuthSession(session);
        setAuthReady(true);
      })
      .catch(() => {
        if (!active) {
          return;
        }
        setAuthSession(null);
        setAuthReady(true);
      });

    return () => {
      active = false;
    };
  }, [authConfig.clientId, authConfig.domain, authConfig.enabled, authConfig.userPoolId]);

  useEffect(() => {
    if (!authSession?.accessToken) {
      setProfileAvatarUrl(null);
      return;
    }

    let cancelled = false;
    fetch(`${webApiBase}/profile`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${authSession.accessToken}` },
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((profile) => {
        if (cancelled || !profile) return;
        setProfileAvatarUrl(profile.avatarThumbnailUrl ?? profile.avatarUrl ?? null);
      })
      .catch(() => {
        // Header avatar is a nice-to-have; silently fall back to initials.
      });

    return () => {
      cancelled = true;
    };
  }, [authSession?.accessToken]);

  const openLoginPage = () => {
    setAuthError(null);
    setLoginModePreference('login');
    navigate('/login');
  };

  const openSignupPage = () => {
    setAuthError(null);
    setLoginModePreference('signup');
    navigate('/login');
  };

  const submitLogin = async (email: string, password: string) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      const session = await signInWithPassword(authConfig, email, password);
      setAuthSession(session);
      return session;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to sign in.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const submitSignup = async (
    email: string,
    password: string,
    firstName: string,
    lastName: string,
    newsletterOptIn: boolean,
  ) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      return await signUpWithPassword(authConfig, email, password, firstName, lastName, newsletterOptIn);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create your account.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const submitPasswordResetRequest = async (email: string) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      await requestPasswordReset(authConfig, email);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to send reset instructions.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const submitPasswordResetConfirm = async (email: string, code: string, password: string) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      await confirmPasswordReset(authConfig, email, code, password);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to reset your password.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const submitSignUpConfirmation = async (email: string, code: string) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      await confirmSignUp(authConfig, email, code);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to verify your email.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const resendSignupVerification = async (email: string) => {
    if (!authConfig.enabled) {
      throw new Error('Login is not configured for this environment yet.');
    }

    setAuthError(null);
    setAuthBusy(true);
    try {
      await resendSignUpCode(authConfig, email);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to resend the verification code.';
      setAuthError(message);
      throw new Error(message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setAuthSession(null);
    signOut(authConfig);
  };

  const handleAccountDeleted = () => {
    setAuthSession(null);
    setProfileAvatarUrl(null);
    signOut(authConfig);
    navigate('/');
  };

  const handleAuthSuccess = (session: AuthSession) => {
    setAuthSession(session);
    setAuthError(null);
  };

  const handleGoogleLogin = (mode: 'login' | 'signup') => {
    if (!authConfig.hostedUiEnabled) {
      setAuthError('Google sign-in is not configured for this environment yet.');
      return;
    }

    setAuthError(null);
    startHostedLogin(authConfig, 'Google', {
      mode,
      redirectTo: readRedirectTargetFromSearch(),
    });
  };

  const handleFacebookLogin = (mode: 'login' | 'signup') => {
    if (!authConfig.hostedUiEnabled) {
      setAuthError('Facebook sign-in is not configured for this environment yet.');
      return;
    }

    setAuthError(null);
    startHostedLogin(authConfig, 'Facebook', {
      mode,
      redirectTo: readRedirectTargetFromSearch(),
    });
  };

  const waitlistEnabled = usePublicWaitlist(pathname);
  const routeFallback = <div className="page-section"><p className="page-text">Loading page...</p></div>;

  return (
    <WaitlistContext.Provider value={waitlistEnabled}>
      <div className="og-app-shell">
      <SiteHeader
        pathname={pathname}
        onNavigate={navigate}
        authEnabled={authConfig.enabled}
        authSession={authSession}
        authBusy={authBusy || !authReady}
        authError={authError}
        avatarUrl={profileAvatarUrl}
        onLogout={handleLogout}
      />
      <SiteAnnouncement pathname={pathname} onNavigate={navigate} />
      <main
        id="main-content"
        tabIndex={-1}
        className={`og-app-main ${pathname === '/login' ? 'og-app-main--flush' : ''}`.trim()}
      >
        <Routes>
          <Route path="/" element={<HomePage onNavigate={navigate} />} />
          <Route
            path="/auth/callback"
            element={
              <AuthCallbackPage
                authConfig={authConfig}
                authEnabled={authConfig.enabled}
                onAuthSuccess={handleAuthSuccess}
                onNavigate={navigate}
              />
            }
          />
          <Route
            path="/login"
            element={
              <LoginPage
                authEnabled={authConfig.enabled}
                hostedUiEnabled={authConfig.hostedUiEnabled}
                authSession={authSession}
                authBusy={authBusy || !authReady}
                authError={authError}
                defaultMode={loginModePreference}
                onStartGoogleLogin={handleGoogleLogin}
                onStartFacebookLogin={handleFacebookLogin}
                onSubmitLogin={submitLogin}
                onSubmitSignup={submitSignup}
                onConfirmSignup={submitSignUpConfirmation}
                onResendSignupCode={resendSignupVerification}
                onRequestPasswordReset={submitPasswordResetRequest}
                onConfirmPasswordReset={submitPasswordResetConfirm}
                onNavigate={navigate}
              />
            }
          />
          <Route path="/about" element={<AboutPage />} />
          <Route path="/get-involved" element={<GetInvolvedPage onNavigate={navigate} />} />
          <Route
            path="/okra"
            element={
              <OkraPage
                onNavigate={navigate}
                authEnabled={authConfig.enabled}
                authSession={authSession}
                onLogin={openLoginPage}
                onSignup={openSignupPage}
              />
            }
          />
          <Route path="/guides" element={<Suspense fallback={routeFallback}><GardenGuide index /></Suspense>} />
          <Route path="/guides/texas-kitchen-garden-checklist" element={<Suspense fallback={routeFallback}><GardenGuide /></Suspense>} />
          <Route path="/stories" element={<StoriesPage />} />
          {stories.map(story => (
            <Route key={story.slug} path={'/stories/' + story.slug} element={<StoryPage story={story} />} />
          ))}
          <Route path="/impact" element={<ImpactPage onNavigate={navigate} />} />
          <Route
            path="/donate"
            element={
              <Suspense fallback={routeFallback}>
                <DonatePage onNavigate={navigate} authSession={authSession} />
              </Suspense>
            }
          />
          <Route
            path="/profile"
            element={
              <Suspense fallback={routeFallback}>
                <ProfilePage
                  authSession={authSession}
                  authReady={authReady}
                  onNavigate={navigate}
                  onAvatarUrlChange={setProfileAvatarUrl}
                  onAccountDeleted={handleAccountDeleted}
                />
              </Suspense>
            }
          />
          <Route
            path="/okra/submissions"
            element={
              <Suspense fallback={routeFallback}>
                <OkraSubmissionsPage
                  authSession={authSession}
                  authReady={authReady}
                  onNavigate={navigate}
                />
              </Suspense>
            }
          />
          <Route
            path="/okra/where-okra-is-growing"
            element={
              <Suspense fallback={routeFallback}>
                <WhereOkraIsGrowingPage onNavigate={navigate} />
              </Suspense>
            }
          />
          <Route
            path="/okra/:slug"
            element={
              <Suspense fallback={routeFallback}>
                <OkraGuidePage
                  onNavigate={navigate}
                  authEnabled={authConfig.enabled}
                  authSession={authSession}
                  onLogin={openLoginPage}
                  onSignup={openSignupPage}
                />
              </Suspense>
            }
          />
          <Route
            path="/workshops"
            element={
              <Suspense fallback={routeFallback}>
                <WorkshopsPage onNavigate={navigate} authSession={authSession} />
              </Suspense>
            }
          />
          <Route
            path="/workshops/:slug"
            element={
              <Suspense fallback={routeFallback}>
                <WorkshopDetailPage
                  onNavigate={navigate}
                  authSession={authSession}
                  authReady={authReady}
                />
              </Suspense>
            }
          />
          <Route path="/contact" element={<ContactPage />} />
          <Route
            path="/partners/satellite-growers"
            element={
              <Suspense fallback={routeFallback}>
                <PartnersPage grower />
              </Suspense>
            }
          />
          <Route
            path="/partners"
            element={
              <Suspense fallback={routeFallback}>
                <PartnersPage />
              </Suspense>
            }
          />
          <Route
            path="/sponsor-seeds"
            element={
              <Suspense fallback={routeFallback}>
                <SponsorSeedsPage onNavigate={navigate} authSession={authSession} />
              </Suspense>
            }
          />
          <Route
            path="/faq"
            element={
              <Suspense fallback={routeFallback}>
                <FaqPage onNavigate={navigate} />
              </Suspense>
            }
          />
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsOfServicePage />} />
          <Route path="/refunds" element={<RefundPolicyPage />} />
          <Route path="/transparency" element={<TransparencyPage />} />
          <Route path="/data" element={<DataDeletionPage onNavigate={navigate} />} />
          <Route
            path="/good-roots"
            element={<GoodRootsPage authSession={authSession} onNavigate={navigate} />}
          />
          <Route path="/seeds" element={<Navigate to="/okra" replace />} />
          <Route path="/data-deletion" element={<Navigate to="/data" replace />} />
          <Route path="*" element={<NotFoundPage onNavigate={navigate} />} />
        </Routes>
      </main>
      <SiteFooter currentPage={page} onNavigate={navigate} />
      </div>
    </WaitlistContext.Provider>
  );
}

export default App;
