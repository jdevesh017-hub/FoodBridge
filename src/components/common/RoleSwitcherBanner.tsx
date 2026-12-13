import React from 'react';
import { UserRole } from '../../types';
import { RotateCcw } from 'lucide-react';
import { storageAdapter } from '../../services/storageAdapter';

interface RoleSwitcherBannerProps {
  currentRole: UserRole;
  isDemoMode?: boolean;
  onSelectRole: (role: UserRole) => void;
  onBeforeReset?: () => boolean;
  activeUserName?: string;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Temporary development-only role switcher for testing portals without backend auth.
 * Gated by import.meta.env.DEV / VITE_DEMO_MODE so it can be disabled cleanly once auth is live.
 */
export const RoleSwitcherBanner: React.FC<RoleSwitcherBannerProps> = ({
  currentRole,
  isDemoMode,
  onSelectRole,
  onBeforeReset,
  activeUserName,
  onShowToast,
}) => {
  if (!import.meta.env.DEV && import.meta.env.VITE_DEMO_MODE !== 'true') {
    return null;
  }

  const handleReset = () => {
    if (onBeforeReset && !onBeforeReset()) {
      return;
    }
    if (
      window.confirm(
        'Reset demo baseline data? Your custom donations and registered accounts will be kept.'
      )
    ) {
      storageAdapter.resetDemoData();
      onSelectRole('public');
      onShowToast('Demo data reset. Custom donations and registered accounts were kept.', 'info');
    }
  };

  const roles: { id: UserRole; label: string }[] = [
    { id: 'public', label: 'Public' },
    { id: 'donor', label: 'Donor' },
    { id: 'ngo', label: 'NGO' },
    { id: 'volunteer', label: 'Volunteer' },
  ];

  return (
    <div
      aria-label="Development Role Switcher"
      className="bg-[#252923] text-[#F7F6F0] border-b border-[#3A4037] px-3 sm:px-6 py-1.5 text-[11px]"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[#D3DECD]">
          <span className="font-mono uppercase tracking-wider text-[10px] text-[#A3B899] font-semibold">
            Dev Switcher
          </span>
          {activeUserName && (
            <>
              <span className="text-[#50544C]">·</span>
              <span className="text-[#F7F6F0] truncate max-w-[180px] sm:max-w-xs">
                {isDemoMode ? `Demo: ${activeUserName}` : activeUserName}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {roles.map((role) => {
            const isActive = currentRole === role.id;
            return (
              <button
                key={role.id}
                type="button"
                onClick={() => onSelectRole(role.id)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer focus-visible:ring-2 focus-visible:ring-[#F7F6F0] focus-visible:outline-none ${
                  isActive
                    ? 'bg-[#F7F6F0] text-[#252923] font-semibold'
                    : 'text-[#D3DECD] hover:bg-[#3A4037] hover:text-white'
                }`}
              >
                {role.label}
              </button>
            );
          })}

          <span className="text-[#50544C] mx-1" aria-hidden="true">
            |
          </span>

          <button
            type="button"
            onClick={handleReset}
            title="Reset sample demo data"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[#A3B899] hover:text-white hover:bg-[#3A4037] transition-colors whitespace-nowrap cursor-pointer focus-visible:ring-2 focus-visible:ring-[#F7F6F0] focus-visible:outline-none"
          >
            <RotateCcw className="w-3 h-3" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>
      </div>
    </div>
  );
};
