import React, { useEffect, useRef, useState } from 'react';
import { LogOut, Menu, User, X } from 'lucide-react';
import { UserRole } from '../../types';

export interface DashboardNavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: number | string;
  section?: 'primary' | 'secondary';
}

interface DashboardLayoutProps {
  portalLabel: string;
  role: UserRole;
  userName?: string;
  organizationName?: string;
  verified?: boolean;
  navItems: DashboardNavItem[];
  activeNavId: string;
  onSelectNav: (id: string) => void;
  onLogoClick: () => void;
  onSignOut: () => void;
  onBeforeNavigate?: () => boolean;
  children: React.ReactNode;
}

/**
 * Shared operational dashboard workspace layout.
 * Designed for Donor now and reusable for NGO and Volunteer portals in later phases.
 * - Compact top header with logo and account info
 * - Left sidebar on desktop (md+)
 * - Accessible collapsible drawer on mobile (<md)
 * - No public marketing footer
 */
export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  portalLabel,
  userName,
  organizationName,
  verified,
  navItems,
  activeNavId,
  onSelectNav,
  onLogoClick,
  onSignOut,
  onBeforeNavigate,
  children,
}) => {
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const drawer = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const dialog = drawer.current!;
    const opener = trigger.current;
    const desktop = window.matchMedia('(min-width: 768px)');
    const dismiss = () => setMobileDrawerOpen(false);
    dialog.showModal();
    desktop.addEventListener('change', dismiss);
    return () => {
      desktop.removeEventListener('change', dismiss);
      dialog.close();
      opener?.focus({preventScroll: true});
    };
  }, [mobileDrawerOpen]);

  const primaryItems = navItems.filter((item) => item.section !== 'secondary');
  const secondaryItems = navItems.filter((item) => item.section === 'secondary');

  const canProceed = () => (onBeforeNavigate ? onBeforeNavigate() : true);

  const handleNavClick = (id: string) => {
    if (!canProceed()) {
      setMobileDrawerOpen(false);
      return;
    }
    onSelectNav(id);
    setMobileDrawerOpen(false);
  };

  const handleLogoAction = () => {
    if (!canProceed()) return;
    onLogoClick();
  };

  const handleSignOutAction = () => {
    if (!canProceed()) {
      setMobileDrawerOpen(false);
      return;
    }
    setMobileDrawerOpen(false);
    onSignOut();
  };

  const renderNavList = () => (
    <div className="flex flex-col py-4 px-3 space-y-5">
      <nav aria-label="Portal navigation" className="space-y-1">
          {primaryItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeNavId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none ${
                  isActive
                    ? 'bg-[#E8EDE2] text-[#183D2B] font-semibold'
                    : 'text-[#50544C] hover:bg-[#F7F6F0] hover:text-[#183D2B]'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#183D2B]' : 'text-[#647C50]'}`} aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && Number(item.badge) > 0 && (
                  <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-white text-[#183D2B] border border-[#E2DFD2]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {secondaryItems.length > 0 && (
          <div className="pt-4 border-t border-[#E2DFD2] space-y-1">
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-[#647C50]">
              Resources
            </p>
            <nav aria-label="Portal resources" className="space-y-1">
              {secondaryItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeNavId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm flex items-center gap-2.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none ${
                      isActive
                        ? 'bg-[#E8EDE2] text-[#183D2B] font-semibold'
                        : 'text-[#50544C] hover:bg-[#F7F6F0] hover:text-[#183D2B]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#183D2B]' : 'text-[#647C50]'}`} aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        )}
      <div className="pt-4 border-t border-[#E2DFD2]">
        <button
          type="button"
          onClick={handleSignOutAction}
          className="w-full min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium text-[#50544C] hover:bg-[#F7F6F0] hover:text-[#C77A54] flex items-center gap-2.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
        >
          <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Sign Out</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col bg-[#F7F6F0] min-h-0">
      {/* Compact Workspace Top Header */}
      <header className="sticky top-0 z-30 bg-[#F7F6F0]/95 backdrop-blur-md border-b border-[#E2DFD2]">
        <div className="px-4 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-1 sm:gap-2.5 shrink-0">
            <button
              type="button"
              ref={trigger}
              onClick={() => setMobileDrawerOpen(!mobileDrawerOpen)}
              className="md:hidden min-w-[44px] min-h-[44px] flex items-center justify-center -ml-2 text-[#183D2B] rounded-lg hover:bg-[#E8EDE2]/60 focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              aria-label={mobileDrawerOpen ? 'Close navigation drawer' : 'Open navigation drawer'}
              aria-expanded={mobileDrawerOpen}
            >
              {mobileDrawerOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={handleLogoAction}
              className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 min-h-[44px] rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
            >
              <svg
                className="w-7 h-7 text-[#183D2B] shrink-0"
                viewBox="0 0 32 32"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path d="M8 22C8 14 14 8 22 8C22 16 16 22 8 22Z" fill="currentColor" fillOpacity="0.9" />
                <path d="M13 26C13 20 18 15 24 15C24 21 19 26 13 26Z" fill="#C77A54" fillOpacity="0.85" />
              </svg>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-xl font-bold tracking-tight text-[#183D2B] leading-none">
                  FoodBridge
                </span>
                <span className="hidden sm:inline text-xs font-medium text-[#647C50]">
                  · {portalLabel}
                </span>
              </div>
            </button>
          </div>

          {/* Right: Compact Account Summary */}
          <div className="flex items-center gap-2.5 min-w-0">
            {verified === false && (
              <span className="hidden sm:inline-block text-[11px] font-medium bg-[#E8EDE2] text-[#252923] border border-[#D3DECD] px-2.5 py-1 rounded-lg whitespace-nowrap">
                Pending Verification
              </span>
            )}
            <div className="flex items-center gap-2 sm:bg-white sm:border border-[#E2DFD2] sm:px-3 py-1.5 rounded-lg min-w-0">
              <User className="hidden sm:block w-4 h-4 text-[#183D2B] shrink-0" aria-hidden="true" />
              <div className="text-right sm:text-left min-w-0 leading-tight">
                <p className="text-xs font-semibold text-[#183D2B] truncate max-w-[130px] sm:max-w-[200px]">
                  {userName || organizationName || 'Account'}
                </p>
                {organizationName && userName && organizationName !== userName && (
                  <p className="hidden sm:block text-[11px] text-[#50544C] truncate max-w-[200px]">
                    {organizationName}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* Body: Desktop Sidebar + Main Content */}
      <div className="flex-1 flex min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden md:block w-52 shrink-0 bg-white border-r border-[#E2DFD2]">
          <div className="sticky top-16 max-h-[calc(100vh-4rem)] overflow-y-auto">
            {renderNavList()}
          </div>
        </aside>

        {/* Mobile Collapsible Navigation Drawer */}
        {mobileDrawerOpen && (
          <dialog ref={drawer} aria-label="Mobile portal navigation"
            className="fixed inset-0 m-0 h-dvh w-full max-w-none max-h-none bg-transparent backdrop:bg-black/40"
            onCancel={() => setMobileDrawerOpen(false)}
            onClick={event => { if (event.target === event.currentTarget) setMobileDrawerOpen(false); }}>
            <aside
              className="relative z-10 w-72 max-w-[82vw] bg-white border-r border-[#E2DFD2] h-full flex flex-col overflow-y-auto"
            >
              <div className="h-16 px-4 flex items-center justify-between border-b border-[#E2DFD2]">
                <span className="font-editorial text-lg font-bold text-[#183D2B]">
                  {portalLabel}
                </span>
                <button
                  type="button"
                  onClick={() => setMobileDrawerOpen(false)}
                  aria-label="Close navigation drawer"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center text-[#50544C] hover:text-[#183D2B] rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto">
                {renderNavList()}
              </div>
            </aside>
          </dialog>
        )}

        {/* Workspace Main Content */}
        <main className="flex-1 min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
};
