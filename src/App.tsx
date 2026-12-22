/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import { RefreshContext, useRealtimeRefresh } from './hooks/useRealtimeRefresh';
import { FoodDonation, UserProfile, UserRole } from './types';
import { storageAdapter } from './services/storageAdapter';
import { authService } from './services/authService';
import {
  BackendConfigurationError,
  getSupabasePublicConfig,
  resolveBackendMode,
} from './backend/config';
import { getBackendProviderAsync } from './backend/runtimeLoader';
import { IBackendProvider, ResolvedAuthSession } from './backend/types';

// Common Components
import { RoleSwitcherBanner } from './components/common/RoleSwitcherBanner';
import { Navbar } from './components/common/Navbar';
import { Footer } from './components/common/Footer';
import { DashboardLayout, DashboardNavItem } from './components/common/DashboardLayout';
import { donationService } from './services/donationService';
import { volunteerService } from './services/volunteerService';
import {
  LayoutDashboard,
  Package,
  History,
  BarChart3,
  ShieldCheck,
  Leaf,
  Compass,
  Truck,
  UserCheck,
  Clock,
  RefreshCw,
} from 'lucide-react';

// Views
import { LandingPage } from './components/landing/LandingPage';
import { FoodSafetyPage } from './components/safety/FoodSafetyPage';

// Lazy-loaded Views (Code-split)
const DonorDashboard = lazy(() =>
  import('./components/donor/DonorDashboard').then((m) => ({ default: m.DonorDashboard }))
);
const NgoDashboard = lazy(() =>
  import('./components/ngo/NgoDashboard').then((m) => ({ default: m.NgoDashboard }))
);
const VolunteerDashboard = lazy(() =>
  import('./components/volunteer/VolunteerDashboard').then((m) => ({
    default: m.VolunteerDashboard,
  }))
);
const WasteIntelligenceDashboard = lazy(() =>
  import('./components/intelligence/WasteIntelligenceDashboard').then((m) => ({
    default: m.WasteIntelligenceDashboard,
  }))
);
const ImpactView = lazy(() =>
  import('./components/impact/ImpactView').then((m) => ({ default: m.ImpactView }))
);

const ViewFallback = () => (
  <div role="status" className="flex-1 flex items-center justify-center p-12 min-h-[50vh]">
    <div className="flex flex-col items-center gap-3">
      <div className="w-8 h-8 border-3 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
      <span className="text-sm text-[#183D2B]">Loading…</span>
    </div>
  </div>
);

// Modals & Dedicated Auth Views
import { FoodSafetyInspectorModal } from './components/safety/FoodSafetyInspectorModal';
import { LoginPage, LoginSubView } from './components/auth/LoginPage';
import { RegisterPage, RegistrableRole } from './components/auth/RegisterPage';
import { AccountStatusView } from './components/auth/AccountStatusView';

interface ToastItem {
  id: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

interface SessionState {
  role: UserRole;
  profile: UserProfile | null;
  isDemoMode: boolean;
}

const VALID_VIEWS = new Set([
  'landing',
  'how_it_works',
  'login',
  'register',
  'reset_password',
  'account_status',
  'donor_dashboard',
  'donor_donations',
  'donor_create',
  'donor_history',
  'ngo_overview',
  'ngo_discover',
  'ngo_reservations',
  'ngo_deliveries',
  'ngo_history',
  'volunteer_dashboard',
  'volunteer_available',
  'volunteer_active',
  'volunteer_history',
  'intelligence',
  'safety',
  'impact',
]);

function getViewFromHash(): string | null {
  if (typeof window === 'undefined') return null;
  const rawHash = window.location.hash.replace(/^#\/?/, '').trim();
  if (!rawHash) return 'landing';
  const cleanView = rawHash.split('?')[0];
  return VALID_VIEWS.has(cleanView) ? cleanView : null;
}

function syncHashForView(view: string, replace = false): void {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return;
  const targetHash = view === 'landing' ? '#/' : `#/${view}`;
  if (window.location.hash === targetHash && !window.location.search) return;
  try {
    const cleanUrl = `${window.location.pathname}${targetHash}`;
    if (replace) {
      window.history.replaceState({ view }, '', cleanUrl);
    } else {
      window.history.pushState({ view }, '', cleanUrl);
    }
  } catch {
    // Ignore history state restrictions in non-standard contexts
  }
}

function getDefaultPortalForRole(role: UserRole): string {
  if (role === 'donor') return 'donor_dashboard';
  if (role === 'ngo') return 'ngo_overview';
  if (role === 'volunteer') return 'volunteer_dashboard';
  return 'landing';
}

export default function App() {
  const backendSetup = useMemo(() => {
    try {
      const mode = resolveBackendMode();
      if (mode === 'supabase') {
        // Validate public config eagerly so misconfigurations never silently fall back
        getSupabasePublicConfig();
      }
      return { mode, error: null as string | null };
    } catch (err) {
      return {
        mode: 'supabase' as const,
        error:
          err instanceof BackendConfigurationError || err instanceof Error
            ? err.message
            : 'Invalid backend configuration.',
      };
    }
  }, []);
  const [supabaseProvider, setSupabaseProvider] = useState<IBackendProvider | null>(null);

  const isSupabaseMode = backendSetup.mode === 'supabase';

  const [session, setSession] = useState<SessionState>(() =>
    isSupabaseMode
      ? { role: 'public', profile: null, isDemoMode: false }
      : authService.getCurrentSession()
  );
  const [authInitializing, setAuthInitializing] = useState<boolean>(isSupabaseMode);
  const [onboardingUser, setOnboardingUser] = useState<{
    email: string;
    authUserId?: string;
  } | null>(null);
  const [authBanner, setAuthBanner] = useState<{
    type: 'info' | 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const [currentView, setCurrentView] = useState<string>(() => {
    const hashView = getViewFromHash();
    if (!hashView) return 'landing';
    if (isSupabaseMode) {
      return hashView;
    }
    const initialSession = authService.getCurrentSession();
    const needsDonor = ['donor_dashboard', 'donor_donations', 'donor_create', 'donor_history'].includes(hashView);
    const needsNgo = ['ngo_overview', 'ngo_discover', 'ngo_reservations', 'ngo_deliveries', 'ngo_history'].includes(hashView);
    const needsVol = ['volunteer_dashboard', 'volunteer_available', 'volunteer_active', 'volunteer_history'].includes(hashView);
    if (
      (needsDonor && initialSession.role !== 'donor') ||
      (needsNgo && initialSession.role !== 'ngo') ||
      (needsVol && initialSession.role !== 'volunteer') ||
      (hashView === 'account_status' && initialSession.role === 'public')
    ) {
      return 'login';
    }
    return hashView;
  });

  const [auditingDonation, setAuditingDonation] = useState<FoodDonation | null>(null);
  const [registerInitialRole, setRegisterInitialRole] = useState<RegistrableRole | null>(null);
  const [hasUnsavedDonationChanges, setHasUnsavedDonationChanges] = useState(false);
  const [supabaseDonorActiveCount, setSupabaseDonorActiveCount] = useState(0);
  const [supabaseNgoActiveCount, setSupabaseNgoActiveCount] = useState(0);
  const [supabaseVolunteerActiveCount, setSupabaseVolunteerActiveCount] = useState(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback(
    (message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
      const id = `${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
      setToasts((prev) => [...prev, { id, message, type }]);

      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const isDonorView = (view: string) =>
    ['donor_dashboard', 'donor_donations', 'donor_create', 'donor_history'].includes(view);
  const isNgoView = (view: string) =>
    ['ngo_overview', 'ngo_discover', 'ngo_reservations', 'ngo_deliveries', 'ngo_history'].includes(view);
  const isVolunteerView = (view: string) =>
    ['volunteer_dashboard', 'volunteer_available', 'volunteer_active', 'volunteer_history'].includes(view);
  const isProtectedRoleView = (view: string) =>
    isDonorView(view) || isNgoView(view) || isVolunteerView(view) || view === 'account_status';

  const navigateToView = useCallback((view: string, replace = false) => {
    setCurrentView(view);
    syncHashForView(view, replace);
  }, []);

  const applyResolvedSupabaseSession = useCallback(
    (resolved: ResolvedAuthSession, eventHint?: string) => {
      if (resolved.sessionExpired) {
        setSession({ role: 'public', profile: null, isDemoMode: false });
        setOnboardingUser(null);
        setHasUnsavedDonationChanges(false);
        setSupabaseDonorActiveCount(0);
        setSupabaseNgoActiveCount(0);
        setSupabaseVolunteerActiveCount(0);
        setAuthBanner({
          type: 'warning',
          message: 'Your session has expired. Please sign in again.',
        });
        navigateToView('login', true);
        return;
      }

      if (resolved.needsOnboarding && resolved.pendingEmail) {
        setSession({ role: 'public', profile: null, isDemoMode: false });
        setOnboardingUser({
          email: resolved.pendingEmail,
          authUserId: resolved.authUserId,
        });
        navigateToView('register', true);
        return;
      }

      if (resolved.profile) {
        setOnboardingUser(null);
        setSession({
          role: resolved.role,
          profile: resolved.profile,
          isDemoMode: false,
        });

        if (eventHint === 'PASSWORD_RECOVERY') {
          navigateToView('reset_password', true);
          return;
        }

        setCurrentView((prevView) => {
          if (prevView === 'login' || prevView === 'register' || prevView === 'reset_password') {
            const target = getDefaultPortalForRole(resolved.role);
            syncHashForView(target, true);
            return target;
          }
          return prevView;
        });
        return;
      }

      setOnboardingUser(null);
      setAuditingDonation(null);
      setSupabaseDonorActiveCount(0);
      setSupabaseNgoActiveCount(0);
      setSupabaseVolunteerActiveCount(0);
      setSession({ role: 'public', profile: null, isDemoMode: false });

      if (eventHint === 'PASSWORD_RECOVERY') {
        navigateToView('reset_password', true);
      }
    },
    [navigateToView]
  );

  // Subscribe to localStorage mutations strictly in local_demo mode
  useEffect(() => {
    if (isSupabaseMode) return;
    const unsubscribe = storageAdapter.subscribe(() => {
      setSession(authService.getCurrentSession());
    });
    return () => unsubscribe();
  }, [isSupabaseMode]);

  // Restore Supabase Auth session, exchange PKCE callbacks, and react to auth lifecycle changes
  useEffect(() => {
    if (!isSupabaseMode || backendSetup.error) return;

    let isMounted = true;
    let unsubscribeAuth = () => {};

    const searchParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const urlError = searchParams?.get('error_description') || searchParams?.get('error');
    const hasPkceCode = Boolean(searchParams?.get('code'));
    const isRecoveryHash = getViewFromHash() === 'reset_password';

    if (urlError) {
      setAuthBanner({
        type: 'error',
        message: urlError.includes('expired')
          ? 'This verification or recovery link has expired. Request a new email below.'
          : urlError,
      });
      navigateToView('login', true);
    }

    const bootstrapSession = async () => {
      try {
        const provider = await getBackendProviderAsync();
        if (!isMounted) return;
        setSupabaseProvider(provider);
        const auth = provider.auth;

        unsubscribeAuth = auth.onAuthStateChange
          ? auth.onAuthStateChange((event, resolved) => {
              if (!isMounted) return;
              if (event === 'SIGNED_OUT') {
                setSession({ role: 'public', profile: null, isDemoMode: false });
                setOnboardingUser(null);
                setAuditingDonation(null);
                setHasUnsavedDonationChanges(false);
                setSupabaseDonorActiveCount(0);
                setSupabaseNgoActiveCount(0);
                setSupabaseVolunteerActiveCount(0);
                setCurrentView((prev) => {
                  if (isProtectedRoleView(prev) || prev === 'reset_password') {
                    syncHashForView('landing', true);
                    return 'landing';
                  }
                  return prev;
                });
                return;
              }
              applyResolvedSupabaseSession(resolved, event);
            })
          : () => {};

        const resolved = await auth.getCurrentSession();
        if (!isMounted) return;
        applyResolvedSupabaseSession(
          resolved,
          isRecoveryHash ? 'PASSWORD_RECOVERY' : hasPkceCode ? 'SIGNED_IN' : undefined
        );
        if (hasPkceCode && typeof window !== 'undefined') {
          const target =
            isRecoveryHash
              ? 'reset_password'
              : resolved.profile
              ? getDefaultPortalForRole(resolved.role)
              : resolved.needsOnboarding
              ? 'register'
              : 'login';
          syncHashForView(target, true);
        }
      } catch (err) {
        if (!isMounted) return;
        setAuthBanner({
          type: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Could not reach FoodBridge authentication server.',
        });
      } finally {
        if (isMounted) setAuthInitializing(false);
      }
    };

    void bootstrapSession();

    return () => {
      isMounted = false;
      unsubscribeAuth();
    };
  }, [isSupabaseMode, backendSetup.error, applyResolvedSupabaseSession, navigateToView]);

  const handleRefreshSupabaseProfile = useCallback(async () => {
    if (!isSupabaseMode) return;
    try {
      const provider = supabaseProvider ?? (await getBackendProviderAsync());
      if (!provider.auth.refreshSessionProfile) return;
      const resolved = await provider.auth.refreshSessionProfile();
      applyResolvedSupabaseSession(resolved);
      if (resolved.profile?.verified) {
        showToast('Your account is verified.', 'success');
      } else {
        showToast(resolved.profile?.reviewHold ? 'Account status updated.' : 'Account status checked. Administrator verification is still pending.', 'info');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to refresh account verification status.',
        'error'
      );
    }
  }, [isSupabaseMode, supabaseProvider, applyResolvedSupabaseSession, showToast]);

  const handleOpenAuth = (
    tab: 'signin' | 'register' = 'signin',
    preselectedRole?: RegistrableRole
  ) => {
    setAuthBanner(null);
    if (tab === 'signin') {
      navigateToView('login');
    } else {
      setRegisterInitialRole(preselectedRole ?? null);
      navigateToView('register');
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleNavigate = (view: string) => {
    if (view === 'donor_create' && isSupabaseMode && !session.profile?.verified) {
      showToast(
        'Account verification pending: Administrator verification is required before posting donations.',
        'info'
      );
      return;
    }

    if (isDonorView(view) && session.role !== 'donor') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'donor');
      } else {
        showToast('Donor portal requires a Donor account.', 'info');
        if (!isSupabaseMode) handleOpenAuth('signin');
      }
      return;
    }
    if (isNgoView(view) && session.role !== 'ngo') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'ngo');
      } else {
        showToast('NGO portal requires an NGO account.', 'info');
        if (!isSupabaseMode) handleOpenAuth('signin');
      }
      return;
    }
    if (isVolunteerView(view) && session.role !== 'volunteer') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'volunteer');
      } else {
        showToast('Volunteer portal requires a Volunteer account.', 'info');
        if (!isSupabaseMode) handleOpenAuth('signin');
      }
      return;
    }
    if (view === 'account_status' && session.role === 'public') {
      handleOpenAuth('signin');
      return;
    }
    if (view === 'how_it_works' && (currentView === 'landing' || currentView === 'how_it_works')) {
      navigateToView('how_it_works');
      const el = document.getElementById('how_it_works');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth' });
      }
      return;
    }
    navigateToView(view);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  // Authoritative route guard on session changes (waits for auth initialization in Supabase mode)
  useEffect(() => {
    if (authInitializing) return;
    if (isDonorView(currentView) && session.role !== 'donor') {
      navigateToView(session.role === 'public' ? 'login' : getDefaultPortalForRole(session.role), true);
    } else if (isNgoView(currentView) && session.role !== 'ngo') {
      navigateToView(session.role === 'public' ? 'login' : getDefaultPortalForRole(session.role), true);
    } else if (isVolunteerView(currentView) && session.role !== 'volunteer') {
      navigateToView(session.role === 'public' ? 'login' : getDefaultPortalForRole(session.role), true);
    } else if (currentView === 'account_status' && session.role === 'public') {
      navigateToView('login', true);
    }
  }, [authInitializing, currentView, session.role, navigateToView]);

  // Browser Back / Forward navigation support
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const targetView = getViewFromHash() || 'landing';
      if (
        hasUnsavedDonationChanges &&
        currentView === 'donor_create' &&
        targetView !== 'donor_create' &&
        !window.confirm('You have unsaved changes in your donation form. Discard changes and leave?')
      ) {
        syncHashForView('donor_create', true);
        return;
      }
      if (targetView !== 'donor_create' && hasUnsavedDonationChanges) {
        setHasUnsavedDonationChanges(false);
      }

      if (!isSupabaseMode) {
        const activeSession = authService.getCurrentSession();
        if (
          (isDonorView(targetView) && activeSession.role !== 'donor') ||
          (isNgoView(targetView) && activeSession.role !== 'ngo') ||
          (isVolunteerView(targetView) && activeSession.role !== 'volunteer') ||
          (targetView === 'account_status' && activeSession.role === 'public')
        ) {
          navigateToView('login', true);
          return;
        }
      } else if (
        (isDonorView(targetView) && session.role !== 'donor') ||
        (isNgoView(targetView) && session.role !== 'ngo') ||
        (isVolunteerView(targetView) && session.role !== 'volunteer') ||
        (targetView === 'account_status' && session.role === 'public')
      ) {
        navigateToView(session.role === 'public' ? 'login' : getDefaultPortalForRole(session.role), true);
        return;
      }

      setCurrentView(targetView);
      if (targetView !== 'how_it_works') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [currentView, hasUnsavedDonationChanges, isSupabaseMode, session.role, navigateToView]);

  const confirmDiscardUnsavedChanges = () => {
    if (!hasUnsavedDonationChanges) return true;
    return window.confirm('You have unsaved changes in your donation form. Discard changes and leave?');
  };

  const handleRoleSelect = (role: UserRole) => {
    if (isSupabaseMode) return;
    if (!confirmDiscardUnsavedChanges()) {
      return;
    }
    setHasUnsavedDonationChanges(false);
    if (role === 'public') {
      authService.signOut();
      navigateToView('landing');
      showToast('Switched to Public view.', 'info');
    } else {
      authService.signInWithDemoPersona(role);
      if (role === 'donor') navigateToView('donor_dashboard');
      if (role === 'ngo') navigateToView('ngo_overview');
      if (role === 'volunteer') navigateToView('volunteer_dashboard');
    }
  };

  const handleResetDemoConfirm = () => {
    if (isSupabaseMode) return false;
    if (!confirmDiscardUnsavedChanges()) return false;
    setHasUnsavedDonationChanges(false);
    return true;
  };

  const handleSignOut = async () => {
    setAuditingDonation(null);
    setHasUnsavedDonationChanges(false);
    setOnboardingUser(null);
    setAuthBanner(null);

    if (isSupabaseMode) {
      try {
        const provider = supabaseProvider ?? (await getBackendProviderAsync());
        await provider.auth.signOut();
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Unable to complete sign-out.',
          'error'
        );
      }
      setSession({ role: 'public', profile: null, isDemoMode: false });
      navigateToView('landing');
      showToast('Signed out successfully.', 'info');
      return;
    }

    authService.signOut();
    navigateToView('landing');
    showToast('Signed out successfully.', 'info');
  };

  useEffect(() => {
    if (currentView === 'login' || currentView === 'register' || currentView === 'reset_password') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [currentView]);

  const handleAuthenticated = (
    role: UserRole,
    meta?: { user?: UserProfile | null; needsOnboarding?: boolean; email?: string }
  ) => {
    setAuthBanner(null);
    if (meta?.needsOnboarding) {
      setOnboardingUser({ email: meta.email || '' });
      navigateToView('register');
      return;
    }

    if (meta?.user) {
      setOnboardingUser(null);
      setSession({
        role: meta.user.role,
        profile: meta.user,
        isDemoMode: Boolean(meta.user.isDemoUser),
      });
    }

    navigateToView(getDefaultPortalForRole(role));
  };

  useEffect(() => {
    if (currentView === 'how_it_works') {
      const timer = setTimeout(() => {
        const el = document.getElementById('how_it_works');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
        }
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [currentView]);

  const accountId = session.profile?.id;
  const revisions = useRealtimeRefresh(
    authInitializing ? null : supabaseProvider,
    accountId,
    session.role,
    ['landing', 'how_it_works', 'impact'].includes(currentView)
  );

  useEffect(() => {
    setSupabaseDonorActiveCount(0);
    setSupabaseNgoActiveCount(0);
    setSupabaseVolunteerActiveCount(0);
    setAuditingDonation(null);
  }, [accountId]);

  const sharedView = ['intelligence', 'safety', 'impact', 'account_status'].includes(currentView);
  useEffect(() => {
    const role = session.role;
    if (!sharedView || !accountId || role === 'public' || !supabaseProvider?.getActiveCount) return;
    let active = true;
    const update = role === 'donor' ? setSupabaseDonorActiveCount
      : role === 'ngo' ? setSupabaseNgoActiveCount : setSupabaseVolunteerActiveCount;
    void supabaseProvider.getActiveCount(role, accountId)
      .then((count) => { if (active) update(count); })
      .catch(() => { /* Keep the previous count until the next refresh. */ });
    return () => { active = false; };
  }, [sharedView, accountId, session.role, supabaseProvider, revisions.account]);

  if (backendSetup.error) {
    return (
      <div className="min-h-screen bg-[#F7F6F0] text-[#252923] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-[#C77A54]/50 rounded-xl p-6 space-y-3">
          <h1 className="font-editorial text-2xl font-bold text-[#183D2B]">
            Backend Configuration Error
          </h1>
          <p className="text-sm text-[#50544C] leading-relaxed">{backendSetup.error}</p>
          <p className="text-xs text-[#50544C]">
            FoodBridge refuses to fall back silently to browser demo storage when Supabase mode is active.
          </p>
        </div>
      </div>
    );
  }

  // Strictly disable Dev Role Switcher in Supabase mode
  const showRoleSwitcher =
    !isSupabaseMode && Boolean(import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true');
  const isAuthView =
    currentView === 'login' || currentView === 'register' || currentView === 'reset_password';

  const isDonorWorkspace =
    session.role === 'donor' &&
    !isAuthView &&
    (isDonorView(currentView) ||
      ['intelligence', 'safety', 'impact', 'account_status'].includes(currentView));

  const isNgoWorkspace =
    session.role === 'ngo' &&
    !isAuthView &&
    (isNgoView(currentView) ||
      ['intelligence', 'safety', 'impact', 'account_status'].includes(currentView));

  const isVolunteerWorkspace =
    session.role === 'volunteer' &&
    !isAuthView &&
    (isVolunteerView(currentView) ||
      ['safety', 'impact', 'account_status'].includes(currentView));

  const donorActiveCount = isSupabaseMode
    ? isDonorWorkspace
      ? supabaseDonorActiveCount
      : 0
    : isDonorWorkspace && session.profile?.id
      ? donationService
          .getDonationsByDonor(session.profile.id)
          .filter((d) =>
            [
              'available',
              'reserved',
              'assigned',
              'arrived_at_donor',
              'picked_up',
              'in_transit',
              'awaiting_ngo_confirmation',
            ].includes(d.status)
          ).length
      : 0;

  const donorNavItems: DashboardNavItem[] = [
    { id: 'donor_dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'donor_donations', label: 'My Donations', icon: Package, badge: donorActiveCount },
    { id: 'donor_history', label: 'Donation History', icon: History },
    { id: 'intelligence', label: 'Waste Insights', icon: BarChart3, section: 'secondary' },
    { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
    { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
    ...(isSupabaseMode
      ? [{ id: 'account_status', label: 'Account Status', icon: UserCheck, section: 'secondary' as const }]
      : []),
  ];

  const ngoActiveClaimsCount = isSupabaseMode
    ? isNgoWorkspace
      ? supabaseNgoActiveCount
      : 0
    : isNgoWorkspace && session.profile?.id
      ? donationService
          .getAllDonations()
          .filter(
            (d) =>
              d.reservedByNgoId === session.profile?.id &&
              [
                'reserved',
                'assigned',
                'arrived_at_donor',
                'picked_up',
                'in_transit',
                'awaiting_ngo_confirmation',
                'delivery_issue',
                'disputed',
              ].includes(d.status)
          ).length
      : 0;

  const ngoNavItems: DashboardNavItem[] = [
    { id: 'ngo_overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'ngo_discover', label: 'Discover Food', icon: Compass },
    { id: 'ngo_reservations', label: 'My Claims', icon: Package, badge: ngoActiveClaimsCount },
    { id: 'ngo_history', label: 'Food History', icon: History },
    { id: 'intelligence', label: 'Supply & Demand', icon: BarChart3, section: 'secondary' },
    { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
    { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
    ...(isSupabaseMode
      ? [{ id: 'account_status', label: 'Account Status', icon: UserCheck, section: 'secondary' as const }]
      : []),
  ];

  const volunteerActiveCount = isSupabaseMode
    ? isVolunteerWorkspace
      ? supabaseVolunteerActiveCount
      : 0
    : isVolunteerWorkspace && session.profile?.id
      ? volunteerService.getMyAssignments(session.profile.id).length
      : 0;

  const volunteerNavItems: DashboardNavItem[] = [
    { id: 'volunteer_dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'volunteer_available', label: 'Find Deliveries', icon: Compass },
    { id: 'volunteer_active', label: 'My Deliveries', icon: Truck, badge: volunteerActiveCount },
    { id: 'volunteer_history', label: 'Delivery History', icon: History },
    { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
    { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
    ...(isSupabaseMode
      ? [{ id: 'account_status', label: 'Account Status', icon: UserCheck, section: 'secondary' as const }]
      : []),
  ];

  const renderSupabaseStatusBanner = () => {
    if (!isSupabaseMode || !session.profile || currentView === 'account_status') return null;
    const isVerified = session.profile.verified;
    if (isVerified) {
      return null;
    }

    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-5">
        <div
          className={`p-3.5 sm:p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
            isVerified
              ? 'bg-[#E8EDE2]/60 border-[#E2DFD2] text-[#252923]'
              : 'bg-[#C77A54]/10 border-[#C77A54]/40 text-[#252923]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {isVerified ? (
              <ShieldCheck className="w-4 h-4 text-[#183D2B] shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <Clock className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="space-y-0.5">
              <p className="font-semibold text-[#183D2B]">
                {session.profile.reviewHold === 'suspended' ? 'Account suspended'
                  : session.profile.reviewHold === 'rejected' ? 'Verification declined'
                  : 'Email Confirmed · Pending FoodBridge Administrator Verification'}
              </p>
              <p className="text-[#50544C]">
                {session.profile.reviewHold
                  ? 'Your account has read-only access. Contact the administrator for review.'
                  : 'You have read-only access while an administrator reviews your account. Operational writes remain disabled until approved.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefreshSupabaseProfile}
              className="min-h-[36px] px-3 py-1.5 font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#F7F6F0] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => handleNavigate('account_status')}
              className="min-h-[36px] px-3 py-1.5 font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer"
            >
              Account Status
            </button>
          </div>
        </div>
      </div>
    );
  };

  const loginSubView: LoginSubView =
    currentView === 'reset_password' ? 'reset_password' : 'signin';

  const renderWorkspaceContent = () => {
    if (authInitializing) {
      return <ViewFallback />;
    }

    return (
      <Suspense fallback={<ViewFallback />}>
        {(currentView === 'landing' || currentView === 'how_it_works') && (
          <LandingPage
            currentRole={session.role}
            onNavigate={handleNavigate}
            onOpenAuth={handleOpenAuth}
          />
        )}

        {(currentView === 'login' || currentView === 'reset_password') && (
          <LoginPage
            onBackHome={() => handleNavigate('landing')}
            onGoToRegister={() => handleOpenAuth('register')}
            onShowToast={showToast}
            onAuthenticated={handleAuthenticated}
            initialSubView={loginSubView}
            initialBanner={authBanner}
          />
        )}

        {currentView === 'register' && (
          <RegisterPage
            key={
              onboardingUser
                ? `onboarding-${onboardingUser.email}`
                : registerInitialRole || 'role-select'
            }
            initialRole={registerInitialRole}
            onboardingUser={onboardingUser}
            onBackHome={() => handleNavigate('landing')}
            onGoToLogin={() => handleOpenAuth('signin')}
            onShowToast={showToast}
            onAuthenticated={handleAuthenticated}
          />
        )}

        {currentView === 'account_status' && session.profile && (
          <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            <AccountStatusView
              key={session.profile.id}
              user={session.profile}
              isSupabaseMode={isSupabaseMode}
              onRefreshStatus={isSupabaseMode ? handleRefreshSupabaseProfile : undefined}
              onGoToPortal={() => handleNavigate(getDefaultPortalForRole(session.role))}
            />
          </div>
        )}

        {/* DONOR PORTAL VIEWS */}
        {session.role === 'donor' && isDonorView(currentView) && (
          <>
            {renderSupabaseStatusBanner()}
            <DonorDashboard
              key={session.profile?.id}
              user={session.profile}
              initialTab={
                currentView === 'donor_create'
                  ? 'create'
                  : currentView === 'donor_history'
                  ? 'history'
                  : currentView === 'donor_donations'
                  ? 'donations'
                  : 'overview'
              }
              onViewSafetyAudit={(donation) => setAuditingDonation(donation)}
              onShowToast={showToast}
              onNavigate={handleNavigate}
              onFormDirtyChange={setHasUnsavedDonationChanges}
              onActiveCountChange={isSupabaseMode ? setSupabaseDonorActiveCount : undefined}
            />
          </>
        )}

        {/* NGO PORTAL VIEWS */}
        {session.role === 'ngo' && isNgoView(currentView) && (
          <>
            {renderSupabaseStatusBanner()}
            <NgoDashboard
              key={session.profile?.id}
              user={session.profile}
              initialTab={
                currentView === 'ngo_discover'
                  ? 'discover'
                  : currentView === 'ngo_reservations'
                  ? 'reservations'
                  : currentView === 'ngo_deliveries'
                  ? 'deliveries'
                  : currentView === 'ngo_history'
                  ? 'history'
                  : 'overview'
              }
              onViewSafetyAudit={(donation) => setAuditingDonation(donation)}
              onShowToast={showToast}
              onNavigate={handleNavigate}
              onActiveCountChange={isSupabaseMode ? setSupabaseNgoActiveCount : undefined}
            />
          </>
        )}

        {/* VOLUNTEER / DELIVERY PARTNER PORTAL VIEWS */}
        {session.role === 'volunteer' && isVolunteerView(currentView) && (
          <>
            {renderSupabaseStatusBanner()}
            <VolunteerDashboard
              key={session.profile?.id}
              user={session.profile}
              initialTab={
                currentView === 'volunteer_available'
                  ? 'available'
                  : currentView === 'volunteer_active'
                  ? 'active'
                  : currentView === 'volunteer_history'
                  ? 'history'
                  : 'overview'
              }
              onViewSafetyAudit={(donation) => setAuditingDonation(donation)}
              onShowToast={showToast}
              onNavigate={handleNavigate}
              onActiveCountChange={isSupabaseMode ? setSupabaseVolunteerActiveCount : undefined}
            />
          </>
        )}

        {currentView === 'intelligence' && (
          <>
            {renderSupabaseStatusBanner()}
            <WasteIntelligenceDashboard
              key={accountId}
              currentUser={session.profile}
              currentRole={session.role}
              onNavigate={handleNavigate}
              onOpenAuth={handleOpenAuth}
              onShowToast={showToast}
            />
          </>
        )}

        {currentView === 'safety' && <FoodSafetyPage currentRole={session.role} />}

        {currentView === 'impact' && (
          <ImpactView
            key={accountId}
            currentUser={session.profile}
            currentRole={session.role}
            onNavigate={handleNavigate}
          />
        )}
      </Suspense>
    );
  };

  const workspace = (
    <RefreshContext.Provider value={revisions}>{renderWorkspaceContent()}</RefreshContext.Provider>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F6F0] text-[#252923]">
      {/* 1. Evaluation Sandbox Perspective Switcher (strictly disabled in production & Supabase mode) */}
      {showRoleSwitcher && (
        <RoleSwitcherBanner
          currentRole={session.role}
          isDemoMode={session.isDemoMode}
          onSelectRole={handleRoleSelect}
          onBeforeReset={handleResetDemoConfirm}
          activeUserName={session.profile?.organizationName || session.profile?.fullName}
          onShowToast={showToast}
        />
      )}

      {/* 2 & 3. Donor / NGO / Volunteer Workspace Shell OR Public Shell */}
      {isDonorWorkspace ? (
        <DashboardLayout
          portalLabel="Donor Portal"
          role={session.role}
          userName={session.profile?.fullName}
          organizationName={session.profile?.organizationName}
          verified={session.profile?.verified}
          navItems={donorNavItems}
          activeNavId={currentView === 'donor_create' ? 'donor_donations' : currentView}
          onSelectNav={handleNavigate}
          onLogoClick={() => handleNavigate('donor_dashboard')}
          onSignOut={handleSignOut}
          onBeforeNavigate={confirmDiscardUnsavedChanges}
        >
          {workspace}
        </DashboardLayout>
      ) : isNgoWorkspace ? (
        <DashboardLayout
          portalLabel="NGO Portal"
          role={session.role}
          userName={session.profile?.fullName}
          organizationName={session.profile?.organizationName}
          verified={session.profile?.verified}
          navItems={ngoNavItems}
          activeNavId={currentView === 'ngo_deliveries' ? 'ngo_reservations' : currentView}
          onSelectNav={handleNavigate}
          onLogoClick={() => handleNavigate('ngo_overview')}
          onSignOut={handleSignOut}
        >
          {workspace}
        </DashboardLayout>
      ) : isVolunteerWorkspace ? (
        <DashboardLayout
          portalLabel="Volunteer Portal"
          role={session.role}
          userName={session.profile?.fullName}
          organizationName={session.profile?.organizationName}
          verified={session.profile?.verified}
          navItems={volunteerNavItems}
          activeNavId={currentView}
          onSelectNav={handleNavigate}
          onLogoClick={() => handleNavigate('volunteer_dashboard')}
          onSignOut={handleSignOut}
        >
          {workspace}
        </DashboardLayout>
      ) : (
        <>
          {!isAuthView && (
            <Navbar
              currentView={currentView}
              onNavigate={handleNavigate}
              onOpenAuth={handleOpenAuth}
              currentRole={session.role}
              userName={session.profile?.fullName}
              onSignOut={handleSignOut}
            />
          )}

          <main className="flex-1">{workspace}</main>

          {!isAuthView && <Footer onNavigate={handleNavigate} />}
        </>
      )}

      {/* Food Safety Audit Modal */}
      <FoodSafetyInspectorModal
        donation={auditingDonation}
        onClose={() => setAuditingDonation(null)}
      />

      {/* Toast Notification Container */}
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-4 left-4 right-4 sm:left-auto sm:right-4 z-50 flex flex-col gap-2 max-w-sm pointer-events-none"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`pointer-events-auto pl-4 pr-1 py-1 rounded-xl shadow-sm border text-sm font-medium flex items-center justify-between gap-3 transition-all transform translate-y-0 ${
              toast.type === 'success'
                ? 'bg-[#183D2B] text-white border-[#2A523C]'
                : toast.type === 'error'
                ? 'bg-red-800 text-white border-red-900'
                : toast.type === 'warning'
                ? 'bg-[#F7F6F0] text-[#252923] border-[#C77A54]'
                : 'bg-[#252923] text-white border-[#3d4239]'
            }`}
          >
            <span>{toast.message}</span>
            <button
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              aria-label="Dismiss notification"
              className="shrink-0 min-h-[44px] min-w-[44px] rounded-lg"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
