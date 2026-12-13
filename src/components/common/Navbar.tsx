import React, { useState } from 'react';
import { Menu, X, User } from 'lucide-react';
import { UserRole } from '../../types';

interface NavbarProps {
  currentView: string;
  onNavigate: (view: string) => void;
  onOpenAuth: (initialTab?: 'signin' | 'register', preselectedRole?: 'donor' | 'ngo' | 'volunteer') => void;
  currentRole: UserRole;
  userName?: string;
  onSignOut: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  currentView,
  onNavigate,
  onOpenAuth,
  currentRole,
  userName,
  onSignOut,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleNav = (view: string) => {
    onNavigate(view);
    setMobileMenuOpen(false);
  };

  const getLinkClass = (viewName: string, isMobile = false) => {
    const isActive = currentView === viewName;
    if (isMobile) {
      return `w-full text-left py-2.5 px-3 rounded-lg text-sm transition-colors min-h-[44px] flex items-center cursor-pointer ${
        isActive
          ? 'bg-[#E8EDE2] text-[#183D2B] font-semibold'
          : 'text-[#50544C] hover:bg-[#E8EDE2]/50 hover:text-[#183D2B]'
      }`;
    }

    return `whitespace-nowrap text-sm transition-colors py-1 border-b-2 focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer ${
      isActive
        ? 'border-[#183D2B] text-[#183D2B] font-semibold'
        : 'border-transparent text-[#50544C] hover:text-[#183D2B]'
    }`;
  };

  const renderNavLinks = (isMobile = false) => {
    if (currentRole === 'donor') {
      return (
        <>
          <button type="button" onClick={() => handleNav('donor_dashboard')} className={getLinkClass('donor_dashboard', isMobile)}>
            Overview
          </button>
          <button type="button" onClick={() => handleNav('donor_donations')} className={getLinkClass('donor_donations', isMobile)}>
            My Donations
          </button>
          <button type="button" onClick={() => handleNav('donor_history')} className={getLinkClass('donor_history', isMobile)}>
            History
          </button>
          <button type="button" onClick={() => handleNav('impact')} className={getLinkClass('impact', isMobile)}>
            Our Impact
          </button>
        </>
      );
    }

    if (currentRole === 'ngo') {
      return (
        <>
          <button type="button" onClick={() => handleNav('ngo_overview')} className={getLinkClass('ngo_overview', isMobile)}>
            Overview
          </button>
          <button type="button" onClick={() => handleNav('ngo_discover')} className={getLinkClass('ngo_discover', isMobile)}>
            Discover Food
          </button>
          <button type="button" onClick={() => handleNav('ngo_reservations')} className={getLinkClass('ngo_reservations', isMobile)}>
            Reservations
          </button>
          <button type="button" onClick={() => handleNav('ngo_deliveries')} className={getLinkClass('ngo_deliveries', isMobile)}>
            Deliveries
          </button>
          <button type="button" onClick={() => handleNav('impact')} className={getLinkClass('impact', isMobile)}>
            Our Impact
          </button>
        </>
      );
    }

    if (currentRole === 'volunteer') {
      return (
        <>
          <button type="button" onClick={() => handleNav('volunteer_dashboard')} className={getLinkClass('volunteer_dashboard', isMobile)}>
            Overview
          </button>
          <button type="button" onClick={() => handleNav('volunteer_available')} className={getLinkClass('volunteer_available', isMobile)}>
            Available Tasks
          </button>
          <button type="button" onClick={() => handleNav('volunteer_active')} className={getLinkClass('volunteer_active', isMobile)}>
            My Deliveries
          </button>
          <button type="button" onClick={() => handleNav('volunteer_history')} className={getLinkClass('volunteer_history', isMobile)}>
            History
          </button>
          <button type="button" onClick={() => handleNav('impact')} className={getLinkClass('impact', isMobile)}>
            Our Impact
          </button>
        </>
      );
    }

    return (
      <>
        <button type="button" onClick={() => handleNav('how_it_works')} className={getLinkClass('how_it_works', isMobile)}>
          How It Works
        </button>
        <button type="button" onClick={() => handleNav('impact')} className={getLinkClass('impact', isMobile)}>
          Our Impact
        </button>
        <button type="button" onClick={() => handleNav('safety')} className={getLinkClass('safety', isMobile)}>
          Food Safety
        </button>
      </>
    );
  };

  const homeTarget =
    currentRole === 'donor'
      ? 'donor_dashboard'
      : currentRole === 'ngo'
      ? 'ngo_overview'
      : currentRole === 'volunteer'
      ? 'volunteer_dashboard'
      : 'landing';

  return (
    <header className="sticky top-0 z-40 bg-[#F7F6F0]/95 backdrop-blur-md border-b border-[#E2DFD2]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 sm:h-20 flex items-center justify-between gap-4">
        {/* Left: FoodBridge Logo */}
        <button
          type="button"
          onClick={() => handleNav(homeTarget)}
          className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none rounded min-h-[44px] cursor-pointer"
        >
          <svg
            className="w-7 h-7 sm:w-8 sm:h-8 text-[#183D2B] shrink-0"
            viewBox="0 0 32 32"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path d="M8 22C8 14 14 8 22 8C22 16 16 22 8 22Z" fill="currentColor" fillOpacity="0.9" />
            <path d="M13 26C13 20 18 15 24 15C24 21 19 26 13 26Z" fill="#C77A54" fillOpacity="0.85" />
          </svg>
          <div className="flex flex-col">
            <span className="font-editorial text-xl sm:text-2xl font-bold tracking-tight text-[#183D2B] leading-none">
              FoodBridge
            </span>
            {currentRole !== 'public' && (
              <span className="text-[10px] uppercase tracking-wider text-[#647C50] font-semibold mt-0.5">
                {currentRole === 'donor' ? 'Donor Portal' : currentRole === 'ngo' ? 'NGO Portal' : 'Volunteer Portal'}
              </span>
            )}
          </div>
        </button>

        {/* Center: Primary Navigation */}
        <nav aria-label="Main navigation" className="hidden md:flex items-center gap-5 lg:gap-8 font-medium">
          {renderNavLinks()}
        </nav>

        {/* Right: Authentication / Account Controls */}
        <div className="hidden md:flex items-center gap-3 shrink-0">
          {currentRole !== 'public' && userName ? (
            <>
              <span className="text-xs font-medium text-[#183D2B] flex items-center gap-1.5 bg-[#E8EDE2] px-3 py-2 rounded-lg">
                <User className="w-3.5 h-3.5 text-[#183D2B]" aria-hidden="true" />
                <span className="font-semibold">{userName}</span>
              </span>
              {currentRole === 'donor' && (
                <button
                  type="button"
                  onClick={() => handleNav('donor_create')}
                  className="px-4 py-2 text-xs font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[40px] cursor-pointer"
                >
                  + Donate Food
                </button>
              )}
              <button
                type="button"
                onClick={onSignOut}
                className="px-3 py-2 text-xs font-medium text-[#50544C] hover:text-[#C77A54] transition-colors min-h-[40px] cursor-pointer"
              >
                Sign Out
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onOpenAuth('signin')}
                className="px-4 py-2 text-sm font-medium text-[#183D2B] hover:bg-[#E8EDE2] rounded-lg transition-colors whitespace-nowrap min-h-[44px] cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
              >
                Login
              </button>
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="px-5 py-2 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors whitespace-nowrap min-h-[44px] cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
              >
                Get Started
              </button>
            </>
          )}
        </div>

        {/* Mobile Menu Trigger */}
        <div className="md:hidden flex items-center">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center p-2 text-[#183D2B] rounded-lg hover:bg-[#E8EDE2]/60 focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden border-t border-[#E2DFD2] bg-[#F7F6F0] px-4 py-4 space-y-4">
          <nav aria-label="Mobile navigation" className="space-y-1">
            {renderNavLinks(true)}
          </nav>

          <div className="pt-3 border-t border-[#E2DFD2]">
            {currentRole === 'public' ? (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onOpenAuth('signin');
                    setMobileMenuOpen(false);
                  }}
                  className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold border border-[#183D2B] text-[#183D2B] bg-white hover:bg-[#E8EDE2]/40 rounded-lg transition-colors cursor-pointer"
                >
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenAuth('register');
                    setMobileMenuOpen(false);
                  }}
                  className="w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer"
                >
                  Get Started
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {userName && (
                  <div className="flex items-center gap-2 text-xs font-medium text-[#183D2B] bg-[#E8EDE2] px-3 py-2.5 rounded-lg">
                    <User className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span className="font-semibold truncate">{userName}</span>
                  </div>
                )}
                {currentRole === 'donor' && (
                  <button
                    type="button"
                    onClick={() => handleNav('donor_create')}
                    className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer"
                  >
                    + Donate Food
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onSignOut();
                    setMobileMenuOpen(false);
                  }}
                  className="w-full min-h-[44px] py-2.5 px-4 text-sm font-medium text-[#C77A54] bg-white border border-[#C77A54]/40 hover:bg-[#E8EDE2]/30 rounded-lg transition-colors cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
};
