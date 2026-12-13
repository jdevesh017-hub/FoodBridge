/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { FoodDonation, UserRole } from './types';
import { storageAdapter } from './services/storageAdapter';
import { authService } from './services/authService';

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
} from 'lucide-react';

// Views
import { LandingPage } from './components/landing/LandingPage';
import { FoodSafetyPage } from './components/safety/FoodSafetyPage';

// Lazy-loaded Views (Code-split)
const DonorDashboard = lazy(() => import('./components/donor/DonorDashboard').then((m) => ({ default: m.DonorDashboard })));
const NgoDashboard = lazy(() => import('./components/ngo/NgoDashboard').then((m) => ({ default: m.NgoDashboard })));
const VolunteerDashboard = lazy(() => import('./components/volunteer/VolunteerDashboard').then((m) => ({ default: m.VolunteerDashboard })));
const WasteIntelligenceDashboard = lazy(() => import('./components/intelligence/WasteIntelligenceDashboard').then((m) => ({ default: m.WasteIntelligenceDashboard })));
const ImpactView = lazy(() => import('./components/impact/ImpactView').then((m) => ({ default: m.ImpactView })));

const ViewFallback = () => (
  <div className="flex-1 flex items-center justify-center p-12 min-h-[50vh]">
    <div className="flex flex-col items-center gap-3">
      <div className="w-8 h-8 border-3 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
      <span className="text-sm font-editorial text-[#647C50]">Loading view...</span>
    </div>
  </div>
);

// Modals & Dedicated Auth Views
import { FoodSafetyInspectorModal } from './components/safety/FoodSafetyInspectorModal';
import { LoginPage } from './components/auth/LoginPage';
import { RegisterPage, RegistrableRole } from './components/auth/RegisterPage';

interface ToastItem {
  id: string;
  message: string;
  type: 'info' | 'success' | 'warning' | 'error';
}

const VALID_VIEWS = new Set([
  'landing',
  'how_it_works',
  'login',
  'register',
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
  return VALID_VIEWS.has(rawHash) ? rawHash : null;
}

function syncHashForView(view: string, replace = false): void {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') return;
  const targetHash = view === 'landing' ? '#/' : `#/${view}`;
  if (window.location.hash === targetHash) return;
  try {
    if (replace) {
      window.history.replaceState({ view }, '', targetHash);
    } else {
      window.history.pushState({ view }, '', targetHash);
    }
  } catch {
    // Ignore history state restrictions in non-standard contexts
  }
}

export default function App() {
  const [session, setSession] = useState(authService.getCurrentSession());
  const [currentView, setCurrentView] = useState<string>(() => {
    const hashView = getViewFromHash();
    if (!hashView) return 'landing';
    const initialSession = authService.getCurrentSession();
    const needsDonor = ['donor_dashboard', 'donor_donations', 'donor_create', 'donor_history'].includes(hashView);
    const needsNgo = ['ngo_overview', 'ngo_discover', 'ngo_reservations', 'ngo_deliveries', 'ngo_history'].includes(hashView);
    const needsVol = ['volunteer_dashboard', 'volunteer_available', 'volunteer_active', 'volunteer_history'].includes(hashView);
    if (
      (needsDonor && initialSession.role !== 'donor') ||
      (needsNgo && initialSession.role !== 'ngo') ||
      (needsVol && initialSession.role !== 'volunteer')
    ) {
      return 'login';
    }
    return hashView;
  });
  const [auditingDonation, setAuditingDonation] = useState<FoodDonation | null>(null);
  const [registerInitialRole, setRegisterInitialRole] = useState<RegistrableRole | null>(null);
  const [hasUnsavedDonationChanges, setHasUnsavedDonationChanges] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Subscribe to storage mutations so UI remains 100% reactive across all components
  useEffect(() => {
    const unsubscribe = storageAdapter.subscribe(() => {
      setSession(authService.getCurrentSession());
    });
    return () => unsubscribe();
  }, []);

  const showToast = (message: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;
    setToasts((prev) => [...prev, { id, message, type }]);

    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  };

  const isDonorView = (view: string) =>
    ['donor_dashboard', 'donor_donations', 'donor_create', 'donor_history'].includes(view);
  const isNgoView = (view: string) =>
    ['ngo_overview', 'ngo_discover', 'ngo_reservations', 'ngo_deliveries', 'ngo_history'].includes(view);
  const isVolunteerView = (view: string) =>
    ['volunteer_dashboard', 'volunteer_available', 'volunteer_active', 'volunteer_history'].includes(view);

  const navigateToView = useCallback((view: string, replace = false) => {
    setCurrentView(view);
    syncHashForView(view, replace);
  }, []);

  const handleNavigate = (view: string) => {
    if (isDonorView(view) && session.role !== 'donor') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'donor');
      } else {
        showToast('Switch to a Donor account to open the Donor Portal.', 'info');
        handleOpenAuth('signin');
      }
      return;
    }
    if (isNgoView(view) && session.role !== 'ngo') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'ngo');
      } else {
        showToast('Switch to an NGO account to open the NGO Portal.', 'info');
        handleOpenAuth('signin');
      }
      return;
    }
    if (isVolunteerView(view) && session.role !== 'volunteer') {
      if (session.role === 'public') {
        handleOpenAuth('register', 'volunteer');
      } else {
        showToast('Switch to a Volunteer account to open the Volunteer Portal.', 'info');
        handleOpenAuth('signin');
      }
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

  // Route guard & URL hash sync on session changes
  useEffect(() => {
    if (isDonorView(currentView) && session.role !== 'donor') {
      navigateToView('login', true);
    } else if (isNgoView(currentView) && session.role !== 'ngo') {
      navigateToView('login', true);
    } else if (isVolunteerView(currentView) && session.role !== 'volunteer') {
      navigateToView('login', true);
    }
  }, [currentView, session.role, navigateToView]);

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

      const activeSession = authService.getCurrentSession();
      if (
        (isDonorView(targetView) && activeSession.role !== 'donor') ||
        (isNgoView(targetView) && activeSession.role !== 'ngo') ||
        (isVolunteerView(targetView) && activeSession.role !== 'volunteer')
      ) {
        navigateToView('login', true);
        return;
      }

      setCurrentView(targetView);
      if (targetView !== 'how_it_works') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [currentView, hasUnsavedDonationChanges, navigateToView]);

  const confirmDiscardUnsavedChanges = () => {
    if (!hasUnsavedDonationChanges) return true;
    return window.confirm('You have unsaved changes in your donation form. Discard changes and leave?');
  };

  const handleRoleSelect = (role: UserRole) => {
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
      showToast(`Switched to ${role.toUpperCase()} Portal (Demo).`, 'info');
    }
  };

  const handleResetDemoConfirm = () => {
    if (!confirmDiscardUnsavedChanges()) return false;
    setHasUnsavedDonationChanges(false);
    return true;
  };

  const handleSignOut = () => {
    authService.signOut();
    navigateToView('landing');
    showToast('Signed out successfully.', 'info');
  };

  const handleOpenAuth = (
    tab: 'signin' | 'register' = 'signin',
    preselectedRole?: RegistrableRole
  ) => {
    if (tab === 'signin') {
      navigateToView('login');
    } else {
      setRegisterInitialRole(preselectedRole ?? null);
      navigateToView('register');
    }
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  useEffect(() => {
    if (currentView === 'login' || currentView === 'register') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [currentView]);

  const handleAuthenticated = (role: UserRole) => {
    if (role === 'donor') navigateToView('donor_dashboard');
    else if (role === 'ngo') navigateToView('ngo_overview');
    else if (role === 'volunteer') navigateToView('volunteer_dashboard');
    else navigateToView('landing');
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

  const showRoleSwitcher = Boolean(import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true');
  const isAuthView = currentView === 'login' || currentView === 'register';
  const isDonorWorkspace =
    session.role === 'donor' &&
    !isAuthView &&
    (isDonorView(currentView) || ['intelligence', 'safety', 'impact'].includes(currentView));

  const isNgoWorkspace =
    session.role === 'ngo' &&
    !isAuthView &&
    (isNgoView(currentView) || ['intelligence', 'safety', 'impact'].includes(currentView));

  const isVolunteerWorkspace =
    session.role === 'volunteer' &&
    !isAuthView &&
    (isVolunteerView(currentView) || ['safety', 'impact'].includes(currentView));

  const donorActiveCount =
    isDonorWorkspace && session.profile?.id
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
  ];

  const ngoActiveClaimsCount =
    isNgoWorkspace && session.profile?.id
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
  ];

  const volunteerActiveCount =
    isVolunteerWorkspace && session.profile?.id
      ? volunteerService.getMyAssignments(session.profile.id).length
      : 0;

  const volunteerNavItems: DashboardNavItem[] = [
    { id: 'volunteer_dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'volunteer_available', label: 'Find Deliveries', icon: Compass },
    { id: 'volunteer_active', label: 'My Deliveries', icon: Truck, badge: volunteerActiveCount },
    { id: 'volunteer_history', label: 'Delivery History', icon: History },
    { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
    { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
  ];

  const renderWorkspaceContent = () => (
    <Suspense fallback={<ViewFallback />}>
      {(currentView === 'landing' || currentView === 'how_it_works') && (
        <LandingPage
          currentRole={session.role}
          onNavigate={handleNavigate}
          onOpenAuth={handleOpenAuth}
        />
      )}

      {currentView === 'login' && (
        <LoginPage
          onBackHome={() => handleNavigate('landing')}
          onGoToRegister={() => handleOpenAuth('register')}
          onShowToast={showToast}
          onAuthenticated={handleAuthenticated}
        />
      )}

      {currentView === 'register' && (
        <RegisterPage
          key={registerInitialRole || 'role-select'}
          initialRole={registerInitialRole}
          onBackHome={() => handleNavigate('landing')}
          onGoToLogin={() => handleOpenAuth('signin')}
          onShowToast={showToast}
          onAuthenticated={handleAuthenticated}
        />
      )}

      {/* DONOR PORTAL VIEWS */}
      {session.role === 'donor' && isDonorView(currentView) && (
        <DonorDashboard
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
        />
      )}

      {/* NGO PORTAL VIEWS */}
      {session.role === 'ngo' && isNgoView(currentView) && (
        <NgoDashboard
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
        />
      )}

      {/* VOLUNTEER / DELIVERY PARTNER PORTAL VIEWS */}
      {session.role === 'volunteer' && isVolunteerView(currentView) && (
        <VolunteerDashboard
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
        />
      )}

      {currentView === 'intelligence' && (
        <WasteIntelligenceDashboard
          currentUser={session.profile}
          currentRole={session.role}
          onNavigate={handleNavigate}
          onOpenAuth={handleOpenAuth}
          onShowToast={showToast}
        />
      )}

      {currentView === 'safety' && <FoodSafetyPage currentRole={session.role} />}

      {currentView === 'impact' && (
        <ImpactView
          currentUser={session.profile}
          currentRole={session.role}
          onNavigate={handleNavigate}
        />
      )}
    </Suspense>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F6F0] text-[#252923]">
      {/* 1. Evaluation Sandbox Perspective Switcher (gated in production) */}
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
          {renderWorkspaceContent()}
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
          {renderWorkspaceContent()}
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
          {renderWorkspaceContent()}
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

          <main className="flex-1">
            {renderWorkspaceContent()}
          </main>

          {!isAuthView && (
            <Footer
              onNavigate={handleNavigate}
            />
          )}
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
            className={`pointer-events-auto px-4 py-3 rounded-lg shadow-lg border text-xs font-medium flex items-center justify-between gap-3 transition-all transform translate-y-0 ${
              toast.type === 'success'
                ? 'bg-[#183D2B] text-white border-[#2A523C]'
                : toast.type === 'error'
                ? 'bg-red-800 text-white border-red-900'
                : toast.type === 'warning'
                ? 'bg-[#C77A54] text-white border-[#a35d3b]'
                : 'bg-[#252923] text-white border-[#3d4239]'
            }`}
          >
            <span>{toast.message}</span>
            <button
              onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
              className="text-white/70 hover:text-white"
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
