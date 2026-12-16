import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import { DONOR_ACTIVE_STATUSES as ACTIVE_STATUSES } from '../../backend/activeStatuses';
import { confirmedDeliveries, getConfirmedDeliveredKg } from '../../services/confirmedDelivery';
import React, { useState, useEffect, useRef } from 'react';
import { donationService } from '../../services/donationService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend/runtimeLoader';
import { FoodDonation, UserProfile } from '../../types';
import { StatusBadge } from '../common/StatusBadge';
import { AccessibleModal } from '../common/AccessibleModal';
import { DeliveryStepper } from '../delivery/DeliveryStepper';
const DeliveryRouteMap = React.lazy(() => import('../delivery/DeliveryRouteMap'));
import { EmptyState } from '../common/EmptyState';
import { DonorDonationForm } from './DonorDonationForm';
import { formatKg } from '../../services/analyticsService';
import { canIssueDeliveryReceipt } from '../../utils/receiptFormat';
import { DeliveryReceiptModal } from '../common/DeliveryReceiptModal';
import {
  Plus,
  Clock,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  X,
  Edit3,
  Ban,
  FileText,
  MoreVertical,
  ArrowRight,
} from 'lucide-react';

interface DonorDashboardProps {
  user: UserProfile | null;
  onViewSafetyAudit: (donation: FoodDonation) => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onNavigate: (view: string) => void;
  onFormDirtyChange?: (dirty: boolean) => void;
  onActiveCountChange?: (count: number) => void;
  initialTab?: 'overview' | 'donations' | 'create' | 'history';
}

interface OverflowMenuState {
  donationId: string;
  top: number;
  right: number;
}

const HISTORY_STATUSES = [
  'delivered',
  'cancelled_by_donor',
  'cancelled_by_ngo',
  'pickup_failed',
];

function getSafetyWarningLabel(donation: FoodDonation): string | null {
  if (donation.safety.assessmentOutcome === 'REJECTED') {
    return 'Safety check flagged: review holding time or temperature';
  }
  if (donation.safety.warnings && donation.safety.warnings.length > 0) {
    return donation.safety.warnings[0];
  }
  if (donation.safety.assessmentOutcome === 'NEEDS_REVIEW') {
    return 'Needs manual safety review before handover';
  }
  if (donation.safety.assessmentOutcome === 'INCOMPLETE_INFORMATION') {
    return 'Missing temperature or prep time details';
  }
  return null;
}

function getEffectiveKg(d: FoodDonation): number {
  return (
    d.quantity.deliveredKg ||
    d.quantity.pickupConfirmedKg ||
    d.quantity.measuredKg ||
    d.quantity.donorEstimatedKg
  );
}

export const DonorDashboard: React.FC<DonorDashboardProps> = ({
  user,
  onViewSafetyAudit,
  onShowToast,
  onNavigate,
  onFormDirtyChange,
  onActiveCountChange,
  initialTab = 'overview',
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'donations' | 'create' | 'history'>(initialTab);
  const [editingDonation, setEditingDonation] = useState<FoodDonation | null>(null);
  const [cancellingDonation, setCancellingDonation] = useState<FoodDonation | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState('Surplus lot no longer available');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [receiptDonation, setReceiptDonation] = useState<FoodDonation | null>(null);
  const [inspectDonation, setInspectDonation] = useState<FoodDonation | null>(null);
  const [openMenu, setOpenMenu] = useState<OverflowMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // Supabase async donor state (strictly isolated per donorId)
  const [remoteDonations, setRemoteDonations] = useState<FoodDonation[]>([]);
  const [loadingDonations, setLoadingDonations] = useState<boolean>(
    () => resolveBackendMode() === 'supabase'
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const revision = useRefreshRevision('workspace');
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);
  const prevDonorIdRef = useRef<string | null>(null);
  const prevInitialTabRef = useRef(initialTab);

  // Sub-filters for active and history lists
  const [activeSubFilter, setActiveSubFilter] = useState<'all' | 'available' | 'reserved' | 'in_transit'>('all');
  const [historySubFilter, setHistorySubFilter] = useState<'all' | 'delivered' | 'cancelled'>('all');

  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const donorId = user?.role === 'donor' && user?.id ? user.id : '';
  const canOperateSupabase = !isSupabaseMode || Boolean(user?.verified);
  const donorName = user?.organizationName || user?.fullName || '';
  const donorAddress = user?.address || '';

  // Clear cached donor state immediately on user switch/signout and ignore stale async responses
  useEffect(() => {
    if (!isSupabaseMode) return;

    const isDonorSwitch = prevDonorIdRef.current !== donorId;
    prevDonorIdRef.current = donorId;

    if (isDonorSwitch) {
      setRemoteDonations([]);
      setLoadError(null);
      setInspectDonation(null);
      setEditingDonation(null);
      setCancellingDonation(null);
      setReceiptDonation(null);
    }

    if (!donorId) {
      setLoadingDonations(false);
      onActiveCountChange?.(0);
      return;
    }

    const requestSeq = ++loadSeqRef.current;
    if (isDonorSwitch) {
      setLoadingDonations(true);
    }

    void getBackendProviderAsync()
      .then((provider) =>
        provider.donations.findByDonorId
          ? provider.donations.findByDonorId(donorId)
          : provider.donations.findAll().then((rows) => rows.filter((d) => d.donorId === donorId))
      )
      .then((rows) => {
        if (loadSeqRef.current !== requestSeq) return;
        const scopedRows = rows.filter((d) => d.donorId === donorId);
        setRemoteDonations(scopedRows);
        setLoadError(null);
        const activeLen = scopedRows.filter((d) => ACTIVE_STATUSES.includes(d.status)).length;
        onActiveCountChange?.(activeLen);
      })
      .catch((err) => {
        if (loadSeqRef.current === requestSeq) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to load your donations from FoodBridge servers.';
          setLoadError(msg);
          setRemoteDonations([]);
          onActiveCountChange?.(0);
        }
      })
      .finally(() => {
        if (loadSeqRef.current === requestSeq) {
          setLoadingDonations(false);
        }
      });
    return () => { ++loadSeqRef.current; };
  }, [isSupabaseMode, donorId, reloadNonce, revision, onActiveCountChange]);

  useEffect(() => {
    if (!isSupabaseMode) return;
    onActiveCountChange?.(
      donorId ? remoteDonations.filter((d) => ACTIVE_STATUSES.includes(d.status)).length : 0
    );
  }, [isSupabaseMode, donorId, remoteDonations, onActiveCountChange]);

  const myDonations = isSupabaseMode
    ? remoteDonations
    : donorId
    ? donationService.getDonationsByDonor(donorId)
    : [];

  const triggerRemoteReload = (showSpinner = false) => {
    if (isSupabaseMode) {
      if (showSpinner) {
        setLoadingDonations(true);
      }
      setLoadError(null);
      setReloadNonce((n) => n + 1);
    }
  };

  const openCreatePage = () => {
    if (isSupabaseMode && !canOperateSupabase) {
      onShowToast(
        'Account verification pending: Administrator verification is required before posting donations.',
        'error'
      );
      return;
    }
    setEditingDonation(null);
    setActiveTab('create');
    onNavigate('donor_create');
  };

  // Sync when initialTab prop changes from sidebar/router and refresh live donor records
  useEffect(() => {
    const tabChanged = prevInitialTabRef.current !== initialTab;
    prevInitialTabRef.current = initialTab;
    if (initialTab) {
      if (initialTab === 'create') {
        setActiveTab('create');
      } else {
        setEditingDonation(null);
        setActiveTab(initialTab);
        if (tabChanged && isSupabaseMode && donorId) {
          setReloadNonce((n) => n + 1);
        }
      }
    }
    setOpenMenu(null);
  }, [initialTab, isSupabaseMode, donorId]);

  // Close overflow menu on Escape, outside click, or scroll
  useEffect(() => {
    if (!openMenu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleScroll = () => setOpenMenu(null);

    window.addEventListener('keydown', handleKey);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [openMenu]);

  const handleTabSelect = (tab: 'overview' | 'donations' | 'history') => {
    setActiveTab(tab);
    setOpenMenu(null);
    if (tab === 'overview') onNavigate('donor_dashboard');
    else if (tab === 'donations') onNavigate('donor_donations');
    else if (tab === 'history') onNavigate('donor_history');
  };

  const toggleOverflowMenu = (e: React.MouseEvent<HTMLButtonElement>, donationId: string) => {
    e.stopPropagation();
    if (openMenu?.donationId === donationId) {
      setOpenMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const estimatedMenuHeight = 148;
    const top = spaceBelow < estimatedMenuHeight ? Math.max(8, rect.top - estimatedMenuHeight) : rect.bottom + 4;
    const right = Math.max(8, window.innerWidth - rect.right);
    setOpenMenu({ donationId, top, right });
  };

  // Sliced collections
  const activeDonations = myDonations.filter((d) => ACTIVE_STATUSES.includes(d.status));
  const historyDonations = myDonations.filter((d) => HISTORY_STATUSES.includes(d.status));
  const deliveredDonations = confirmedDeliveries(myDonations, isSupabaseMode);

  // Metrics (accurately derived from existing data, clearly separating demo vs actual)
  const activeCount = activeDonations.length;
  const pendingPickups = myDonations.filter((d) => ['reserved', 'assigned', 'arrived_at_donor'].includes(d.status)).length;
  const foodSavedKg = deliveredDonations.reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const demoFoodSavedKg = deliveredDonations
    .filter((d) => d.origin === 'curated_demo')
    .reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const actualFoodSavedKg = deliveredDonations
    .filter((d) => d.origin === 'user_created')
    .reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const hasDemoRecords = Boolean(user?.isDemoUser) || myDonations.some((d) => d.origin === 'curated_demo');

  const openEditPage = (donation: FoodDonation) => {
    if (isSupabaseMode && !canOperateSupabase) {
      onShowToast(
        'Account verification pending: Administrator verification is required before editing listings.',
        'error'
      );
      return;
    }
    if (donation.status !== 'available') {
      onShowToast(`Cannot edit listing: Already ${donation.status.replace(/_/g, ' ')}.`, 'error');
      return;
    }
    setEditingDonation(donation);
    setActiveTab('create');
    onNavigate('donor_create');
  };

  const handleConfirmCancelListing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingDonation || isCancelling) return;
    setCancelError(null);

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setCancelError('Account verification pending: Administrator verification is required.');
        return;
      }
      setIsCancelling(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.donations.cancelByDonor(
          cancellingDonation.id,
          cancelReasonInput
        );
        if (res.success) {
          onShowToast(`Donation "${cancellingDonation.foodName}" cancelled.`, 'info');
          setCancellingDonation(null);
          triggerRemoteReload();
        } else {
          setCancelError(res.error || 'Unable to cancel donation.');
        }
      } catch (err) {
        setCancelError(
          err instanceof Error
            ? err.message
            : 'Unable to reach FoodBridge servers to cancel listing.'
        );
      } finally {
        setIsCancelling(false);
      }
      return;
    }

    const res = donationService.cancelDonationByDonor(
      cancellingDonation.id,
      donorId,
      cancelReasonInput,
      user?.role || 'donor'
    );
    if (res.success) {
      onShowToast(`Donation "${cancellingDonation.foodName}" cancelled.`, 'info');
      setCancellingDonation(null);
    } else {
      onShowToast(res.error || 'Unable to cancel donation.', 'error');
    }
  };

  // Filtered list for "My Donations" tab
  const filteredActiveDonations = activeDonations.filter((d) => {
    if (activeSubFilter === 'available') return d.status === 'available';
    if (activeSubFilter === 'reserved') return ['reserved', 'assigned', 'arrived_at_donor'].includes(d.status);
    if (activeSubFilter === 'in_transit') return ['picked_up', 'in_transit', 'awaiting_ngo_confirmation'].includes(d.status);
    return true;
  });

  // Filtered list for "Donation History" tab
  const filteredHistoryDonations = historyDonations.filter((d) => {
    if (historySubFilter === 'delivered') return d.status === 'delivered';
    if (historySubFilter === 'cancelled') return ['cancelled_by_donor', 'cancelled_by_ngo', 'pickup_failed'].includes(d.status);
    return true;
  });

  if (!user || user.role !== 'donor') {
    return (
      <div className="max-w-md mx-auto my-16 px-4">
        <div className="bg-white rounded-xl border border-[#E2DFD2] p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-[#E8EDE2] text-[#183D2B] flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6 text-[#183D2B]" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-2xl font-bold text-[#183D2B]">Sign In Required</h2>
          <p className="text-sm text-[#50544C] leading-relaxed">
            Please sign in with a donor account to open the Donor Portal.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="w-full min-h-[44px] py-2.5 text-sm font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg cursor-pointer"
          >
            Return to Home
          </button>
        </div>
      </div>
    );
  }

  const activeMenuDonation = openMenu
    ? myDonations.find((d) => d.id === openMenu.donationId) || null
    : null;

  const effectiveTab = activeTab === 'create' && !canOperateSupabase ? 'overview' : activeTab;

  if (effectiveTab === 'create') {
    return (
      <DonorDonationForm
        user={user}
        editingDonation={editingDonation}
        onCancel={() => {
          setEditingDonation(null);
          setActiveTab('donations');
          onNavigate('donor_donations');
        }}
        onSuccess={(savedDonation) => {
          if (isSupabaseMode) {
            setRemoteDonations((prev) => {
              const exists = prev.some((d) => d.id === savedDonation.id);
              const next = exists
                ? prev.map((d) => (d.id === savedDonation.id ? savedDonation : d))
                : [savedDonation, ...prev];
              return next;
            });
          }
          setEditingDonation(null);
          setActiveTab('donations');
          onNavigate('donor_donations');
        }}
        onShowToast={onShowToast}
        onDirtyChange={onFormDirtyChange}
      />
    );
  }

  const renderSupabaseStatePanel = () => {
    if (!isSupabaseMode) return null;
    if (loadingDonations) {
      return (
        <div
          role="status"
          aria-live="polite"
          className="bg-white border border-[#E2DFD2] rounded-xl p-8 flex flex-col items-center justify-center gap-3"
        >
          <div className="w-7 h-7 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
          <p className="text-sm text-[#50544C]">Loading your account&apos;s donations...</p>
        </div>
      );
    }
    if (loadError) {
      return (
        <div
          role="alert"
          className="bg-white border border-red-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-red-900">Unable to load donations</p>
              <p className="text-xs text-red-800">{loadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => triggerRemoteReload(true)}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      );
    }
    return null;
  };

  const supabaseBlock = renderSupabaseStatePanel();

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* ============================================================
          PAGE 1: OVERVIEW
          ============================================================ */}
      {effectiveTab === 'overview' && (
        <div className="space-y-6 tab-pane-transition">
          {/* Header: Simple Welcome + Actual Org Name + Primary Donate Food CTA */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
            <div className="space-y-1">
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                Welcome, {user.fullName || donorName}
              </h1>
              <p className="text-sm text-[#50544C]">
                <span className="font-medium text-[#252923]">{donorName}</span>
                {donorAddress ? ` · ${donorAddress}` : ''}
              </p>
            </div>

            <button
              type="button"
              onClick={openCreatePage}
              disabled={!canOperateSupabase}
              title={
                !canOperateSupabase
                  ? 'Administrator verification is required before posting donations'
                  : undefined
              }
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Donate Food</span>
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <>
              {/* 3 Compact Statistics */}
          <section aria-label="Donor summary statistics" className="space-y-2.5">
            <div className="bg-white border border-[#E2DFD2] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2DFD2]">
              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Active Donations</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {activeCount}
                </p>
                <p className="text-xs text-[#50544C]">Open, reserved, or in transit</p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Pending Pickups</p>
                <p className="font-editorial text-3xl font-bold text-[#C77A54] tabular-nums">
                  {pendingPickups}
                </p>
                <p className="text-xs text-[#50544C]">Reserved or waiting for pickup</p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Food Saved</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(foodSavedKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  Across {deliveredDonations.length} completed {deliveredDonations.length === 1 ? 'delivery' : 'deliveries'}
                </p>
              </div>
            </div>

            {hasDemoRecords ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#50544C]">
                <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                  Demo Data
                </span>
                <span>
                  Includes {formatKg(demoFoodSavedKg)} kg from sample pilot records and {formatKg(actualFoodSavedKg)} kg from live session records.
                </span>
              </div>
            ) : (
              <p className="text-xs text-[#50544C]">
                Showing your account&apos;s donations.
              </p>
            )}
          </section>

          {/* Active Donations List */}
          <section className="bg-white border border-[#E2DFD2] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2DFD2] flex items-center justify-between gap-4">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Active Donations
              </h2>
              <button
                type="button"
                onClick={() => handleTabSelect('donations')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>View all ({activeCount})</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {activeDonations.length === 0 ? (
              <p className="p-5 text-center text-sm text-[#50544C]">
                No active donations right now.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD2]">
                {activeDonations.map((d) => {
                  const effectiveKg = getEffectiveKg(d);
                  const warningLabel = getSafetyWarningLabel(d);
                  return (
                    <div
                      key={d.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-[#183D2B]">{d.foodName}</p>
                          {d.origin === 'curated_demo' && (
                            <span className="text-[10px] font-medium bg-[#F7F6F0] text-[#50544C] border border-[#E2DFD2] px-1.5 py-0.5 rounded">
                              Demo
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#50544C]">
                          <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                          {d.reservedByNgoName ? ` · Reserved by ${d.reservedByNgoName}` : ' · Open for NGOs'}
                        </p>
                        {warningLabel && (
                          <p className="text-xs text-[#C77A54] flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{warningLabel}</span>
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <StatusBadge status={d.status} />
                        <button
                          type="button"
                          onClick={() => setInspectDonation(d)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                        >
                          View Details
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Recent Completed Donations (Max 3) */}
          <section className="bg-white border border-[#E2DFD2] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2DFD2] flex items-center justify-between gap-4">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Recent Completed Donations
              </h2>
              <button
                type="button"
                onClick={() => handleTabSelect('history')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>View history ({historyDonations.length})</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {deliveredDonations.length === 0 ? (
              <p className="p-6 text-center text-sm text-[#50544C]">
                Completed deliveries will appear here once handed over to an NGO.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD2]">
                {deliveredDonations.slice(0, 3).map((d) => {
                  const effectiveKg = getEffectiveKg(d);
                  return (
                    <div
                      key={d.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="text-sm font-semibold text-[#183D2B]">{d.foodName}</p>
                        <p className="text-xs text-[#50544C]">
                          <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                          {' · '}
                          {new Date(d.updatedAt || d.createdAt).toLocaleDateString([], {
                            year: 'numeric',
                            month: 'short',
                            day: 'numeric',
                          })}
                          {d.reservedByNgoName ? ` · Delivered to ${d.reservedByNgoName}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <StatusBadge status={d.status} />
                        <button
                          type="button"
                          onClick={() => setInspectDonation(d)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                        >
                          View Details
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
            </>
          )}
        </div>
      )}

      {/* ============================================================
          PAGE 2: MY DONATIONS (ACTIVE LISTINGS)
          ============================================================ */}
      {effectiveTab === 'donations' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
            <div>
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                My Donations
              </h1>
              <p className="text-sm text-[#50544C] mt-0.5">
                Active food batches open for NGOs, reserved for pickup, or on the way.
              </p>
            </div>

            <button
              type="button"
              onClick={openCreatePage}
              disabled={!canOperateSupabase}
              title={
                !canOperateSupabase
                  ? 'Administrator verification is required before posting donations'
                  : undefined
              }
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Donate Food</span>
            </button>
          </div>

          {/* Status Filters */}
          <div className="flex items-center gap-1.5 bg-[#E8EDE2] p-1 rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
            <button
              type="button"
              onClick={() => setActiveSubFilter('all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                activeSubFilter === 'all' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              All Active ({activeDonations.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubFilter('available')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                activeSubFilter === 'available' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Available ({activeDonations.filter((d) => d.status === 'available').length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubFilter('reserved')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                activeSubFilter === 'reserved' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Reserved ({activeDonations.filter((d) => ['reserved', 'assigned', 'arrived_at_donor'].includes(d.status)).length})
            </button>
            <button
              type="button"
              onClick={() => setActiveSubFilter('in_transit')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                activeSubFilter === 'in_transit' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              In Transit ({activeDonations.filter((d) => ['picked_up', 'in_transit', 'awaiting_ngo_confirmation'].includes(d.status)).length})
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <div className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
              {filteredActiveDonations.length === 0 ? (
              <EmptyState
                variant="donor-donations"
                compact
                title={activeSubFilter === 'all' ? 'No active donations' : 'No matching donations'}
                description={
                  activeSubFilter === 'all'
                    ? 'New listings you post will appear here for nearby NGOs to reserve.'
                    : 'Switch filters or view all active donations.'
                }
                actionText={activeSubFilter !== 'all' ? 'Show All Active' : undefined}
                onAction={activeSubFilter !== 'all' ? () => setActiveSubFilter('all') : undefined}
                className="border-0 shadow-none"
              />
            ) : (
              <>
                {/* Desktop Table View */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#F7F6F0] text-[#647C50] font-semibold border-b border-[#E2DFD2] text-xs uppercase tracking-wider">
                      <tr>
                        <th className="py-3 px-5">Food Item &amp; Pickup Info</th>
                        <th className="py-3 px-4">Quantity</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2DFD2] text-[#252923]">
                      {filteredActiveDonations.map((d) => {
                        const effectiveKg = getEffectiveKg(d);
                        const warningLabel = getSafetyWarningLabel(d);
                        const deadlineTime = new Date(d.pickupWindowEnd).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });

                        return (
                          <tr key={d.id} className="hover:bg-[#F7F6F0]/50 transition-colors">
                            <td className="py-4 px-5">
                              <p className="font-semibold text-[#183D2B]">{d.foodName}</p>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#50544C] mt-1">
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                                  Pickup by {deadlineTime}
                                </span>
                                {d.reservedByNgoName && (
                                  <span>· Reserved by {d.reservedByNgoName}</span>
                                )}
                              </div>
                              {warningLabel && (
                                <p className="mt-1.5 text-xs font-medium text-[#C77A54] flex items-center gap-1.5">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  <span>{warningLabel}</span>
                                </p>
                              )}
                            </td>

                            <td className="py-4 px-4 whitespace-nowrap">
                              <p className="font-mono font-bold text-[#183D2B]">{effectiveKg} kg</p>
                              <p className="text-xs text-[#50544C]">~{d.quantity.servingsEstimate} meals</p>
                            </td>

                            <td className="py-4 px-4 whitespace-nowrap">
                              <StatusBadge status={d.status} />
                            </td>

                            <td className="py-4 px-5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setInspectDonation(d)}
                                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                                >
                                  View Details
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => toggleOverflowMenu(e, d.id)}
                                  aria-label={`More actions for ${d.foodName}`}
                                  aria-haspopup="menu"
                                  aria-expanded={openMenu?.donationId === d.id}
                                  className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center text-[#50544C] hover:text-[#183D2B] hover:bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg cursor-pointer"
                                >
                                  <MoreVertical className="w-4 h-4" aria-hidden="true" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile List View */}
                <div className="block md:hidden divide-y divide-[#E2DFD2]">
                  {filteredActiveDonations.map((d) => {
                    const effectiveKg = getEffectiveKg(d);
                    const warningLabel = getSafetyWarningLabel(d);
                    const deadlineTime = new Date(d.pickupWindowEnd).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });

                    return (
                      <div key={d.id} className="p-4 space-y-2.5 bg-white">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="font-semibold text-sm text-[#183D2B] leading-snug">{d.foodName}</h3>
                            <p className="text-xs text-[#50544C] mt-0.5">
                              <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                              {' · '}Pickup by {deadlineTime}
                            </p>
                          </div>
                          <StatusBadge status={d.status} />
                        </div>

                        {warningLabel && (
                          <p className="text-xs font-medium text-[#C77A54] flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{warningLabel}</span>
                          </p>
                        )}

                        {['reserved', 'assigned', 'arrived_at_donor', 'picked_up', 'in_transit', 'awaiting_ngo_confirmation'].includes(d.status) && (
                          <div className="pt-1">
                            <DeliveryStepper status={d.status} compact />
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setInspectDonation(d)}
                            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                          >
                            View Details
                          </button>

                          <button
                            type="button"
                            onClick={(e) => toggleOverflowMenu(e, d.id)}
                            aria-label={`More actions for ${d.foodName}`}
                            aria-haspopup="menu"
                            aria-expanded={openMenu?.donationId === d.id}
                            className="min-h-[38px] min-w-[38px] px-2.5 inline-flex items-center justify-center gap-1 text-xs font-medium text-[#50544C] border border-[#E2DFD2] rounded-lg cursor-pointer"
                          >
                            <MoreVertical className="w-4 h-4" aria-hidden="true" />
                            <span>More</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          PAGE 3: DONATION HISTORY
          ============================================================ */}
      {effectiveTab === 'history' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Donation History
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Completed handovers, delivery receipts, and cancelled listings.
            </p>
          </div>

          {/* History Filters */}
          <div className="flex items-center gap-1.5 bg-[#E8EDE2] p-1 rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
            <button
              type="button"
              onClick={() => setHistorySubFilter('all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                historySubFilter === 'all' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              All History ({historyDonations.length})
            </button>
            <button
              type="button"
              onClick={() => setHistorySubFilter('delivered')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                historySubFilter === 'delivered' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Delivered ({historyDonations.filter((d) => d.status === 'delivered').length})
            </button>
            <button
              type="button"
              onClick={() => setHistorySubFilter('cancelled')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                historySubFilter === 'cancelled' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Cancelled ({historyDonations.filter((d) => ['cancelled_by_donor', 'cancelled_by_ngo', 'pickup_failed'].includes(d.status)).length})
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <div className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
              {filteredHistoryDonations.length === 0 ? (
                <EmptyState
                  variant="donor-history"
                  compact
                  title={historySubFilter === 'all' ? 'No donation history yet' : 'No matching history'}
                  description={
                    historySubFilter === 'all'
                      ? 'Completed deliveries and cancelled listings will appear here.'
                      : 'Switch filters or show all history records.'
                  }
                  actionText={
                    historySubFilter === 'all'
                      ? canOperateSupabase
                        ? 'Donate Food'
                        : undefined
                      : 'Show All History'
                  }
                  actionIcon={
                    historySubFilter === 'all' && canOperateSupabase ? (
                      <Plus className="w-4 h-4" />
                    ) : undefined
                  }
                  onAction={
                    historySubFilter === 'all'
                      ? canOperateSupabase
                        ? openCreatePage
                        : undefined
                      : () => setHistorySubFilter('all')
                  }
                  className="border-0 shadow-none"
                />
              ) : (
              <>
                {/* Desktop History Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-[#F7F6F0] text-[#647C50] font-semibold border-b border-[#E2DFD2] text-xs uppercase tracking-wider">
                      <tr>
                        <th className="py-3 px-5">Food Item</th>
                        <th className="py-3 px-4">Completion Date</th>
                        <th className="py-3 px-4">Quantity</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-5 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2DFD2] text-[#252923]">
                      {filteredHistoryDonations.map((d) => {
                        const deliveredKg = getEffectiveKg(d);
                        return (
                          <tr key={d.id} className="hover:bg-[#F7F6F0]/50 transition-colors">
                            <td className="py-4 px-5">
                              <p className="font-semibold text-[#183D2B]">{d.foodName}</p>
                            </td>
                            <td className="py-4 px-4 text-xs text-[#50544C] whitespace-nowrap">
                              {new Date(d.updatedAt || d.createdAt).toLocaleDateString([], {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </td>
                            <td className="py-4 px-4 font-mono font-bold text-[#183D2B] whitespace-nowrap">
                              {deliveredKg} kg
                            </td>
                            <td className="py-4 px-4 whitespace-nowrap">
                              <StatusBadge status={d.status} />
                            </td>
                            <td className="py-4 px-5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setInspectDonation(d)}
                                className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                              >
                                View Details
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile History List */}
                <div className="block md:hidden divide-y divide-[#E2DFD2]">
                  {filteredHistoryDonations.map((d) => {
                    const deliveredKg = getEffectiveKg(d);
                    return (
                      <div key={d.id} className="p-4 space-y-2 bg-white">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="font-semibold text-sm text-[#183D2B] leading-snug">{d.foodName}</h3>
                            <p className="text-xs text-[#50544C] mt-0.5">
                              <span className="font-mono font-semibold text-[#252923]">{deliveredKg} kg</span>
                              {' · '}
                              {new Date(d.updatedAt || d.createdAt).toLocaleDateString([], {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </p>
                          </div>
                          <StatusBadge status={d.status} />
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setInspectDonation(d)}
                            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                          >
                            View Details
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          ACCESSIBLE OVERFLOW ACTION MENU (PORTAL-FREE FIXED POSITIONING)
          ============================================================ */}
      {openMenu && activeMenuDonation && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={`Actions for ${activeMenuDonation.foodName}`}
          style={{ top: `${openMenu.top}px`, right: `${openMenu.right}px` }}
          className="fixed z-50 w-48 bg-white border border-[#E2DFD2] rounded-xl shadow-lg py-1.5 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = activeMenuDonation;
              setOpenMenu(null);
              onViewSafetyAudit(target);
            }}
            className="w-full px-3.5 py-2.5 text-left text-[#252923] hover:bg-[#F7F6F0] flex items-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
            <span>Safety Audit</span>
          </button>

          {canOperateSupabase && activeMenuDonation.status === 'available' && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = activeMenuDonation;
                setOpenMenu(null);
                openEditPage(target);
              }}
              className="w-full px-3.5 py-2.5 text-left text-[#252923] hover:bg-[#F7F6F0] flex items-center gap-2 cursor-pointer"
            >
              <Edit3 className="w-3.5 h-3.5 text-[#183D2B]" aria-hidden="true" />
              <span>Edit Donation</span>
            </button>
          )}

          {canOperateSupabase &&
            ['available', 'reserved', 'assigned', 'arrived_at_donor'].includes(
              activeMenuDonation.status
            ) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = activeMenuDonation;
                setOpenMenu(null);
                setCancelError(null);
                setCancellingDonation(target);
              }}
              className="w-full px-3.5 py-2.5 text-left text-red-700 hover:bg-red-50 flex items-center gap-2 cursor-pointer"
            >
              <Ban className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Cancel Donation</span>
            </button>
          )}
        </div>
      )}

      {/* ============================================================
          SHARED MODALS (PRESERVED LOGIC & FUNCTIONALITY)
          ============================================================ */}

      {/* CANCEL DONATION MODAL */}
      {cancellingDonation && (
        <AccessibleModal
          isOpen={Boolean(cancellingDonation)}
          onClose={() => {
            if (!isCancelling) {
              setCancellingDonation(null);
              setCancelError(null);
            }
          }}
          aria-labelledby="cancel-donation-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2DFD2] pb-3">
              <div className="flex items-center gap-2 text-red-800">
                <Ban className="w-5 h-5 shrink-0" />
                <h3 id="cancel-donation-title" className="font-editorial text-lg sm:text-xl font-bold">
                  Cancel Donation Listing
                </h3>
              </div>
              <button
                type="button"
                disabled={isCancelling}
                onClick={() => {
                  setCancellingDonation(null);
                  setCancelError(null);
                }}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {cancelError && (
              <div
                role="alert"
                className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800"
              >
                {cancelError}
              </div>
            )}

            <p className="text-xs text-[#50544C]">
              Are you sure you want to cancel the donation for{' '}
              <strong className="text-[#252923]">"{cancellingDonation.foodName}"</strong>?
              {cancellingDonation.reservedByNgoName && (
                <span className="block mt-1 text-amber-800 font-medium">
                  Note: Reserved by {cancellingDonation.reservedByNgoName}. They will be notified automatically.
                </span>
              )}
            </p>

            <form onSubmit={handleConfirmCancelListing} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#252923] mb-1">
                  Reason for Cancellation *
                </label>
                <select
                  value={cancelReasonInput}
                  onChange={(e) => setCancelReasonInput(e.target.value)}
                  disabled={isCancelling}
                  className="w-full px-3 py-2.5 sm:py-2 text-base sm:text-xs bg-white border border-[#E2DFD2] rounded disabled:opacity-60"
                >
                  <option value="Surplus lot no longer available">Surplus lot no longer available</option>
                  <option value="Internal kitchen use / served to banquet guests">Internal kitchen use / served to banquet guests</option>
                  <option value="Quality / temperature parameter compromised">Quality / temperature parameter compromised</option>
                  <option value="Emergency facility closure">Emergency facility closure</option>
                  <option value="Duplicate entry logged in error">Duplicate entry logged in error</option>
                </select>
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isCancelling}
                  onClick={() => {
                    setCancellingDonation(null);
                    setCancelError(null);
                  }}
                  className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] rounded flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  Keep Listing
                </button>
                <button
                  type="submit"
                  disabled={isCancelling}
                  className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-red-800 hover:bg-red-900 rounded flex items-center justify-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isCancelling ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              </div>
            </form>
          </div>
        </AccessibleModal>
      )}

      {/* INSPECT DETAILS MODAL (Includes Recipient, Meals Served, Safety Audit, & Receipt) */}
      {inspectDonation && (
        <AccessibleModal
          isOpen={Boolean(inspectDonation)}
          onClose={() => setInspectDonation(null)}
          aria-labelledby="inspect-donation-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[#E2DFD2] pb-3">
              <div>
                <h3 id="inspect-donation-title" className="font-editorial text-lg sm:text-xl font-bold text-[#183D2B]">
                  {inspectDonation.foodName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-white p-4 rounded-lg border border-[#E2DFD2] space-y-3.5 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-[#647C50] font-medium">Status</span>
                <StatusBadge status={inspectDonation.status} />
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-[#E2DFD2]">
                <div>
                  <p className="text-[#647C50]">Quantity &amp; Meals</p>
                  <p className="font-bold text-sm text-[#183D2B] font-mono">
                    {getEffectiveKg(inspectDonation)} kg
                  </p>
                  <p className="text-[11px] text-[#50544C]">
                    ~{inspectDonation.impactReceipt?.mealsProvided || inspectDonation.quantity.servingsEstimate} estimated meals
                  </p>
                </div>
                <div>
                  <p className="text-[#647C50]">Handover Status</p>
                  <p className="font-semibold text-sm text-[#183D2B]">
                    {inspectDonation.quantity.deliveredKg
                      ? `${inspectDonation.quantity.deliveredKg} kg delivered`
                      : inspectDonation.quantity.pickupConfirmedKg
                      ? `${inspectDonation.quantity.pickupConfirmedKg} kg picked up`
                      : 'Awaiting collection'}
                  </p>
                  <p className="text-[11px] text-[#50544C]">
                    Pickup by {new Date(inspectDonation.pickupWindowEnd).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>

              {/* Genuine Safety Warning / Assessment */}
              {getSafetyWarningLabel(inspectDonation) && (
                <div className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/30 rounded-lg text-xs text-[#252923] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{getSafetyWarningLabel(inspectDonation)}</span>
                </div>
              )}

              {/* Recipient & Courier */}
              <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">Recipient &amp; Courier</p>
                {inspectDonation.reservedByNgoName ? (
                  <div>
                    <p className="font-semibold text-[#252923]">{inspectDonation.reservedByNgoName}</p>
                    {inspectDonation.ngoAddress && (
                      <p className="text-[#50544C]">{inspectDonation.ngoAddress}</p>
                    )}
                    <p className="text-[#183D2B] mt-0.5">
                      Courier: <span className="font-medium">{inspectDonation.assignedVolunteerName || 'Awaiting assignment'}</span>
                    </p>
                  </div>
                ) : (
                  <p className="text-[#50544C] italic">Available for NGOs to reserve.</p>
                )}
              </div>

              {/* Delivery Stepper & Route Map */}
              {['reserved', 'assigned', 'arrived_at_donor', 'picked_up', 'in_transit', 'awaiting_ngo_confirmation', 'delivered'].includes(inspectDonation.status) && (
                <div className="pt-2.5 border-t border-[#E2DFD2] space-y-2">
                  <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">Delivery Progress</p>
                  <DeliveryStepper status={inspectDonation.status} />
                  {inspectDonation.donorLat && inspectDonation.donorLng && inspectDonation.ngoLat && inspectDonation.ngoLng ? (
                    <div className="h-44 w-full rounded-lg overflow-hidden border border-[#E2DFD2] mt-2">
                      <React.Suspense fallback={<div className="h-full w-full bg-[#E8EDE2]" />}>
                        <DeliveryRouteMap
                          donorLat={inspectDonation.donorLat}
                          donorLng={inspectDonation.donorLng}
                          donorName={inspectDonation.donorName}
                          ngoLat={inspectDonation.ngoLat}
                          ngoLng={inspectDonation.ngoLng}
                          ngoName={inspectDonation.reservedByNgoName}
                          status={inspectDonation.status}
                        />
                      </React.Suspense>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Timeline */}
              <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1.5">
                <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">Activity Log</p>
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {inspectDonation.timeline.map((item, idx) => (
                    <div key={idx} className="p-2 bg-[#F7F6F0] rounded border border-[#E2DFD2] text-[11px]">
                      <div className="flex justify-between items-center font-medium text-[#183D2B]">
                        <span>{item.actor}</span>
                        <span className="font-mono text-[10px] text-[#50544C]">
                          {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <p className="text-[#50544C] mt-0.5">{item.note || item.status.replace(/_/g, ' ')}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Detail Modal Actions: Safety Audit, Impact Receipt, Edit, Close */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = inspectDonation;
                    setInspectDonation(null);
                    onViewSafetyAudit(target);
                  }}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                  <span>Safety Audit</span>
                </button>

                {canIssueDeliveryReceipt(inspectDonation) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = inspectDonation;
                      setInspectDonation(null);
                      setReceiptDonation(target);
                    }}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>View Receipt</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setInspectDonation(null)}
                className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] rounded-lg hover:bg-[#254F38] cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* SHARED FOOD DELIVERY RECEIPT MODAL */}
      <DeliveryReceiptModal
        donation={receiptDonation}
        onClose={() => setReceiptDonation(null)}
      />
    </div>
  );
};
