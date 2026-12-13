import React from 'react';
import { UserProfile, UserRole } from '../../types';
import { DonorWasteInsights } from './DonorWasteInsights';
import { NgoSupplyDemandView } from './NgoSupplyDemandView';
import { PublicWasteIntelligenceView } from './PublicWasteIntelligenceView';

interface WasteIntelligenceDashboardProps {
  currentUser?: UserProfile | null;
  currentRole?: UserRole;
  onNavigate?: (view: string) => void;
  onOpenAuth?: (tab: 'signin' | 'register') => void;
  onShowToast?: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Role-isolated analytics entry point:
 * - Donors see only their own Waste Insights workspace.
 * - NGOs see only their own Supply & Demand workspace.
 * - Public & Volunteer visitors see the informational overview without org-specific records.
 */
export const WasteIntelligenceDashboard: React.FC<WasteIntelligenceDashboardProps> = ({
  currentUser,
  currentRole = 'public',
  onNavigate,
  onOpenAuth,
  onShowToast,
}) => {
  const safeNavigate = onNavigate || (() => {});

  if (currentRole === 'donor' && currentUser && currentUser.role === 'donor') {
    return <DonorWasteInsights user={currentUser} onNavigate={safeNavigate} />;
  }

  if (currentRole === 'ngo' && currentUser && currentUser.role === 'ngo') {
    return (
      <NgoSupplyDemandView
        user={currentUser}
        onNavigate={safeNavigate}
        onShowToast={onShowToast}
      />
    );
  }

  return (
    <PublicWasteIntelligenceView
      currentRole={currentRole}
      onNavigate={safeNavigate}
      onOpenAuth={onOpenAuth}
    />
  );
};
