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
    <div role="group" aria-label="Demo controls" className="bg-[#183D2B] text-white px-3 sm:px-6">
      <div className="max-w-7xl mx-auto flex items-center gap-3 text-xs">
        <span className="font-semibold">Demo</span>
        <span className="hidden sm:block truncate text-[#E8EDE2]">
          {isDemoMode ? activeUserName : 'Local data'}
        </span>
        <select aria-label="Preview portal" value=""
          onChange={e => onSelectRole(e.target.value as UserRole)}
          className="ml-auto min-h-[44px] px-2 cursor-pointer font-semibold bg-[#183D2B]">
          <option value="" hidden>{roles.find(role => role.id === currentRole)?.label}</option>
          {roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}
        </select>
        <button type="button" onClick={handleReset} title="Reset sample demo data"
          className="inline-flex items-center gap-2 px-2 min-h-[44px] hover:underline">
          <RotateCcw size={14} aria-hidden="true"/>Reset
        </button>
      </div>
    </div>
  );
};
