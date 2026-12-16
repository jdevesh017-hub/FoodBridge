import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import { CLAIMED_ACTIVE_STATUSES } from '../../backend/activeStatuses';
import { confirmedDeliveries, getConfirmedDeliveredKg, reportingDay } from '../../services/confirmedDelivery';
import React, { useEffect, useRef, useState } from 'react';
import { donationService } from '../../services/donationService';
import { volunteerService, calculateDistanceKm } from '../../services/volunteerService';
import { demandRepository, reservationRepository } from '../../repositories';
import { getBackendProviderAsync } from '../../backend';
import { resolveBackendMode } from '../../backend/config';
import { FoodCategory, FoodDonation, NgoDemandRequest, UserProfile } from '../../types';
import { StatusBadge } from '../common/StatusBadge';
import { AccessibleModal } from '../common/AccessibleModal';
import { DeliveryStepper } from '../delivery/DeliveryStepper';
import { EmptyState } from '../common/EmptyState';
import { formatKg } from '../../services/analyticsService';
import { canIssueDeliveryReceipt } from '../../utils/receiptFormat';
import { DeliveryReceiptModal } from '../common/DeliveryReceiptModal';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  FileText,
  Filter,
  HeartHandshake,
  MapPin,
  Plus,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Truck,
  X,
} from 'lucide-react';

const LeafletMap = React.lazy(() =>
  import('../map/LeafletMap').then((m) => ({ default: m.LeafletMap }))
);
const DeliveryRouteMap = React.lazy(() => import('../delivery/DeliveryRouteMap'));

const MapFallback = () => (
  <div className="h-full min-h-[220px] w-full bg-[#E8EDE2]/50 rounded-xl border border-[#E2DFD2] flex flex-col items-center justify-center gap-2 p-6">
    <div className="w-6 h-6 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
    <span className="text-xs text-[#647C50]">Loading map...</span>
  </div>
);

interface NgoDashboardProps {
  user: UserProfile | null;
  onViewSafetyAudit: (donation: FoodDonation) => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onNavigate: (view: string) => void;
  onActiveCountChange?: (count: number) => void;
  initialTab?: 'overview' | 'discover' | 'reservations' | 'deliveries' | 'history';
}

const INCOMING_DELIVERY_STATUSES = [
  'assigned',
  'arrived_at_donor',
  'picked_up',
  'in_transit',
  'awaiting_ngo_confirmation',
  'delivery_issue',
  'disputed',
];

const READY_TO_RECEIVE_STATUSES = ['awaiting_ngo_confirmation'];

const IN_TRANSIT_STAGE_STATUSES = ['assigned', 'arrived_at_donor', 'picked_up', 'in_transit'];

function getEffectiveKg(d: FoodDonation): number {
  return (
    d.quantity.deliveredKg ||
    d.quantity.pickupConfirmedKg ||
    d.quantity.measuredKg ||
    d.quantity.donorEstimatedKg
  );
}

function getSafetyWarningLabel(donation: FoodDonation): string | null {
  if (donation.safety.assessmentOutcome === 'REJECTED') {
    return 'Safety check flagged: review holding time or temperature';
  }
  if (donation.safety.warnings && donation.safety.warnings.length > 0) {
    return donation.safety.warnings[0];
  }
  if (donation.safety.assessmentOutcome === 'NEEDS_REVIEW') {
    return 'Needs manual safety review upon handover';
  }
  if (donation.safety.assessmentOutcome === 'INCOMPLETE_INFORMATION') {
    return 'Missing temperature or preparation time reading';
  }
  return null;
}

function getClaimAttentionPriority(status: FoodDonation['status']): number {
  if (READY_TO_RECEIVE_STATUSES.includes(status)) return 0;
  if (['picked_up', 'in_transit'].includes(status)) return 1;
  if (['assigned', 'arrived_at_donor'].includes(status)) return 2;
  return 3;
}

function hasAssignedVolunteer(d: FoodDonation): boolean {
  return Boolean(d.assignedVolunteerId && d.assignedVolunteerName && d.status !== 'reserved');
}

function mapInitialTab(
  tab: NgoDashboardProps['initialTab']
): 'overview' | 'discover' | 'claims' | 'history' {
  if (tab === 'discover') return 'discover';
  if (tab === 'reservations' || tab === 'deliveries') return 'claims';
  if (tab === 'history') return 'history';
  return 'overview';
}

export const NgoDashboard: React.FC<NgoDashboardProps> = ({
  user,
  onViewSafetyAudit,
  onShowToast,
  onNavigate,
  onActiveCountChange,
  initialTab = 'overview',
}) => {
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [activeTab, setActiveTab] = useState<'overview' | 'discover' | 'claims' | 'history'>(() =>
    mapInitialTab(initialTab)
  );
  const [claimsFilter, setClaimsFilter] = useState<'all' | 'awaiting_volunteer' | 'in_transit' | 'ready'>(
    initialTab === 'deliveries' ? 'in_transit' : 'all'
  );
  const [expandedRouteClaimId, setExpandedRouteClaimId] = useState<string | null>(null);

  // Supabase async NGO state (strictly scoped per ngoId, never mixed with local demo records)
  const [remoteDonations, setRemoteDonations] = useState<FoodDonation[]>([]);
  const [loadingDonations, setLoadingDonations] = useState<boolean>(
    () => resolveBackendMode() === 'supabase'
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const revision = useRefreshRevision(
    initialTab === 'overview' || initialTab === 'discover' ? 'workspace' : 'account'
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);
  const prevNgoIdRef = useRef<string | null>(null);
  const prevInitialTabRef = useRef(initialTab);
  const pendingHoldRef = useRef<{ donationId: string; ngoId: string; isSupabase: boolean } | null>(null);
  const demandClientRequestIdRef = useRef<string>('');

  const getLocalTodayYmd = () => reportingDay(Date.now());

  const nextDemandRequestId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `dem_req_${crypto.randomUUID()}`
      : `dem_req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Discover Food filters
  const [selectedDonationId, setSelectedDonationId] = useState<string | undefined>(undefined);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [dietaryFilter, setDietaryFilter] = useState<string>('all');
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(25);
  const [minQuantityKg, setMinQuantityKg] = useState<number>(0);
  const [pickupDeadlineHours, setPickupDeadlineHours] = useState<number>(24);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [mobileDiscoverView, setMobileDiscoverView] = useState<'list' | 'map'>('list');

  // Modals & operation locks
  const [inspectDonation, setInspectDonation] = useState<FoodDonation | null>(null);
  const [reservingDonation, setReservingDonation] = useState<FoodDonation | null>(null);
  const [lockExpiresAtMs, setLockExpiresAtMs] = useState<number | null>(null);
  const [lockSecondsRemaining, setLockSecondsRemaining] = useState<number>(90);
  const [lockingDonationId, setLockingDonationId] = useState<string | null>(null);
  const [confirmLocking, setConfirmLocking] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [releasingDonationId, setReleasingDonationId] = useState<string | null>(null);
  const [receiptDonation, setReceiptDonation] = useState<FoodDonation | null>(null);

  // NGO Confirm Receipt Modal
  const [confirmReceiptDonation, setConfirmReceiptDonation] = useState<FoodDonation | null>(null);
  const [receivedKgInput, setReceivedKgInput] = useState<string>('');
  const [receivingSupervisorInput, setReceivingSupervisorInput] = useState<string>('');
  const [receiptNotesInput, setReceiptNotesInput] = useState<string>('');
  const [isSubmittingReceipt, setIsSubmittingReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  // Discrepancy Reporting Modal
  const [discrepancyDonation, setDiscrepancyDonation] = useState<FoodDonation | null>(null);
  const [issueTypeInput, setIssueTypeInput] = useState<
    'damaged_food' | 'quantity_mismatch' | 'safety_temp_breach' | 'packaging_breach' | 'facility_closed'
  >('damaged_food');
  const [issueDetailsInput, setIssueDetailsInput] = useState<string>('');
  const [issueWeightInput, setIssueWeightInput] = useState<string>('');
  const [isSubmittingIssue, setIsSubmittingIssue] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);

  // Separate NGO Demand Submission Modal ("Request Food")
  const [showRequestFoodModal, setShowRequestFoodModal] = useState(false);
  const [requestCategory, setRequestCategory] = useState<FoodCategory>('prepared_meals');
  const [requestDailyKg, setRequestDailyKg] = useState<string>('');
  const [requestUrgency, setRequestUrgency] = useState<'normal' | 'medium' | 'high' | ''>('');
  const [requestRequiredDate, setRequestRequiredDate] = useState<string>('');
  const [requestNotes, setRequestNotes] = useState('');
  const [requestFormError, setRequestFormError] = useState<string | null>(null);
  const [isSubmittingDemand, setIsSubmittingDemand] = useState(false);

  const ngoId = user?.role === 'ngo' && user?.id ? user.id : '';
  const canOperateSupabase = !isSupabaseMode || Boolean(user?.verified);
  const ngoName = user?.organizationName || user?.fullName || '';
  const ngoAddress = user?.address || '';
  const ngoLat = typeof user?.lat === 'number' && !Number.isNaN(user.lat) ? user.lat : undefined;
  const ngoLng = typeof user?.lng === 'number' && !Number.isNaN(user.lng) ? user.lng : undefined;

  const triggerRemoteReload = (showSpinner = false) => {
    if (isSupabaseMode) {
      if (showSpinner) {
        setLoadingDonations(true);
      }
      setLoadError(null);
      setReloadNonce((n) => n + 1);
    }
  };

  // Clear cached NGO state immediately on user switch/signout and ignore stale async responses
  useEffect(() => {
    if (!isSupabaseMode) return;

    const isNgoSwitch = prevNgoIdRef.current !== ngoId;
    prevNgoIdRef.current = ngoId;

    if (isNgoSwitch) {
      setRemoteDonations([]);
      setLoadError(null);
      setInspectDonation(null);
      setReservingDonation(null);
      setLockExpiresAtMs(null);
      setConfirmError(null);
      setConfirmReceiptDonation(null);
      setReceiptError(null);
      setDiscrepancyDonation(null);
      setIssueError(null);
      setReceiptDonation(null);
      setShowRequestFoodModal(false);
      setRequestFormError(null);
      setExpandedRouteClaimId(null);
      pendingHoldRef.current = null;
      demandClientRequestIdRef.current = '';
    }

    if (!ngoId) {
      setLoadingDonations(false);
      onActiveCountChange?.(0);
      return;
    }

    const requestSeq = ++loadSeqRef.current;
    if (isNgoSwitch) {
      setLoadingDonations(true);
    }

    void getBackendProviderAsync()
      .then((provider) => provider.donations.findAll())
      .then((rows) => {
        if (loadSeqRef.current !== requestSeq) return;
        setRemoteDonations(rows);
        setLoadError(null);
        const activeLen = rows.filter(
          (d) => d.reservedByNgoId === ngoId && CLAIMED_ACTIVE_STATUSES.includes(d.status)
        ).length;
        onActiveCountChange?.(activeLen);
      })
      .catch((err) => {
        if (loadSeqRef.current !== requestSeq) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load NGO records from FoodBridge servers.'
        );
        setRemoteDonations([]);
        onActiveCountChange?.(0);
      })
      .finally(() => {
        if (loadSeqRef.current === requestSeq) {
          setLoadingDonations(false);
        }
      });
    return () => { ++loadSeqRef.current; };
  }, [isSupabaseMode, ngoId, initialTab, reloadNonce, revision, onActiveCountChange]);

  useEffect(() => {
    const tabChanged = prevInitialTabRef.current !== initialTab;
    prevInitialTabRef.current = initialTab;
    if (tabChanged && pendingHoldRef.current) {
      const abandonedHold = pendingHoldRef.current;
      pendingHoldRef.current = null;
      if (abandonedHold.isSupabase) {
        void getBackendProviderAsync()
          .then((p) => p.reservations.releaseLock(abandonedHold.donationId, abandonedHold.ngoId))
          .catch(() => {});
      } else {
        reservationRepository.releaseLock(abandonedHold.donationId, abandonedHold.ngoId);
      }
      setReservingDonation(null);
      setLockExpiresAtMs(null);
      setConfirmError(null);
    }
    if (initialTab) {
      setActiveTab(mapInitialTab(initialTab));
      if (initialTab === 'deliveries') {
        setClaimsFilter('in_transit');
      } else if (initialTab === 'reservations') {
        setClaimsFilter('all');
      }
    }
    setExpandedRouteClaimId(null);
  }, [initialTab, isSupabaseMode, ngoId]);

  // Live temporary hold countdown derived from server expiry timestamp in Supabase mode
  useEffect(() => {
    if (!reservingDonation) return;
    const targetId = reservingDonation.id;

    if (isSupabaseMode) {
      const targetExpires = lockExpiresAtMs ?? Date.now() + 90_000;
      const syncRemaining = () => {
        const secs = Math.max(0, Math.ceil((targetExpires - Date.now()) / 1000));
        setLockSecondsRemaining(secs);
        return secs;
      };
      syncRemaining();

      const interval = setInterval(() => {
        const secs = syncRemaining();
        if (secs <= 0) {
          clearInterval(interval);
          pendingHoldRef.current = null;
          if (ngoId) {
            void getBackendProviderAsync()
              .then((p) => p.reservations.releaseLock(targetId, ngoId))
              .catch(() => {});
          }
          setReservingDonation(null);
          setLockExpiresAtMs(null);
          setConfirmError(null);
          onShowToast('Your temporary hold expired. Select Reserve Food again to continue.', 'warning');
          triggerRemoteReload(false);
        }
      }, 1000);
      return () => clearInterval(interval);
    }

    setLockSecondsRemaining(90);
    const interval = setInterval(() => {
      setLockSecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          if (ngoId) {
            reservationRepository.releaseLock(targetId, ngoId);
          }
          setReservingDonation(null);
          onShowToast('Your temporary hold expired. Select Reserve Food again to continue.', 'warning');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [reservingDonation?.id, isSupabaseMode, lockExpiresAtMs, ngoId]);

  useEffect(() => {
    return () => {
      const activeHold = pendingHoldRef.current;
      if (!activeHold) return;
      pendingHoldRef.current = null;
      if (activeHold.isSupabase) {
        void getBackendProviderAsync()
          .then((p) => p.reservations.releaseLock(activeHold.donationId, activeHold.ngoId))
          .catch(() => {});
      } else {
        reservationRepository.releaseLock(activeHold.donationId, activeHold.ngoId);
      }
    };
  }, []);

  const handleTabSelect = (tab: 'overview' | 'discover' | 'claims' | 'history') => {
    const activeHold = pendingHoldRef.current;
    if (activeHold && tab !== 'discover' && !confirmLocking) {
      pendingHoldRef.current = null;
      if (activeHold.isSupabase) {
        void getBackendProviderAsync()
          .then((p) => p.reservations.releaseLock(activeHold.donationId, activeHold.ngoId))
          .catch(() => {});
      } else {
        reservationRepository.releaseLock(activeHold.donationId, activeHold.ngoId);
      }
      setReservingDonation(null);
      setLockExpiresAtMs(null);
      setConfirmError(null);
    }
    setActiveTab(tab);
    setExpandedRouteClaimId(null);
    if (tab === 'overview') onNavigate('ngo_overview');
    else if (tab === 'discover') onNavigate('ngo_discover');
    else if (tab === 'claims') onNavigate('ngo_reservations');
    else if (tab === 'history') onNavigate('ngo_history');
  };

  const handleClearFilters = () => {
    setCategoryFilter('all');
    setDietaryFilter('all');
    setMaxDistanceKm(25);
    setMinQuantityKg(0);
    setPickupDeadlineHours(24);
  };

  const hasActiveFilters =
    categoryFilter !== 'all' ||
    dietaryFilter !== 'all' ||
    maxDistanceKm !== 25 ||
    minQuantityKg > 0 ||
    pickupDeadlineHours < 24;

  const allDonations = isSupabaseMode ? remoteDonations : donationService.getAllDonations();

  const getApproxDistanceKm = (d: FoodDonation): number | null => {
    if (
      typeof ngoLat !== 'number' ||
      typeof ngoLng !== 'number' ||
      typeof d.donorLat !== 'number' ||
      typeof d.donorLng !== 'number'
    ) {
      return null;
    }
    return calculateDistanceKm(ngoLat, ngoLng, d.donorLat, d.donorLng);
  };

  // Filtered available pool (hide expired or safety-rejected listings in Discover Food)
  const nowMs = Date.now();
  const availableDonations = allDonations
    .filter((d) => {
      if (d.status !== 'available') return false;
      if (d.safety?.assessmentOutcome === 'REJECTED' || d.safety?.complianceStatus === 'rejected_unsafe') {
        return false;
      }
      const pickupEndMs = new Date(d.pickupWindowEnd).getTime();
      const safeUntilMs = new Date(d.safety.safeConsumeUntil).getTime();
      if ((!Number.isNaN(pickupEndMs) && pickupEndMs <= nowMs) || (!Number.isNaN(safeUntilMs) && safeUntilMs <= nowMs)) {
        return false;
      }
      if (categoryFilter !== 'all' && d.foodCategory !== categoryFilter) return false;
      if (dietaryFilter !== 'all' && !d.dietaryTags.includes(dietaryFilter as any)) return false;

      const effectiveKg = getEffectiveKg(d);
      if (minQuantityKg > 0 && effectiveKg < minQuantityKg) return false;

      const dist = getApproxDistanceKm(d);
      if (dist !== null && maxDistanceKm < 1000 && dist > maxDistanceKm) return false;

      if (pickupDeadlineHours < 24) {
        const deadlineDate = new Date(d.pickupWindowEnd);
        const hoursUntilDeadline = (deadlineDate.getTime() - Date.now()) / (1000 * 60 * 60);
        if (hoursUntilDeadline > pickupDeadlineHours || hoursUntilDeadline < 0) return false;
      }

      return true;
    })
    .sort((a, b) => {
      const distA = getApproxDistanceKm(a);
      const distB = getApproxDistanceKm(b);
      if (distA !== null && distB !== null) return distA - distB;
      return new Date(a.pickupWindowEnd).getTime() - new Date(b.pickupWindowEnd).getTime();
    });

  // Active claims belonging to this NGO (Reservations + Incoming Deliveries combined cleanly, zero double counting)
  const myActiveClaims = ngoId
    ? allDonations
        .filter((d) => d.reservedByNgoId === ngoId && CLAIMED_ACTIVE_STATUSES.includes(d.status))
        .sort((a, b) => getClaimAttentionPriority(a.status) - getClaimAttentionPriority(b.status))
    : [];

  const awaitingVolunteerClaims = myActiveClaims.filter((d) => d.status === 'reserved');
  const inTransitClaims = myActiveClaims.filter((d) => IN_TRANSIT_STAGE_STATUSES.includes(d.status));
  const readyToReceiveClaims = myActiveClaims.filter((d) => READY_TO_RECEIVE_STATUSES.includes(d.status));
  const incomingDeliveries = myActiveClaims.filter((d) => INCOMING_DELIVERY_STATUSES.includes(d.status));

  const filteredClaims = myActiveClaims.filter((d) => {
    if (claimsFilter === 'awaiting_volunteer') return d.status === 'reserved';
    if (claimsFilter === 'in_transit') return IN_TRANSIT_STAGE_STATUSES.includes(d.status);
    if (claimsFilter === 'ready') return READY_TO_RECEIVE_STATUSES.includes(d.status);
    return true;
  });

  // Completed received donations
  const completedHistory = ngoId
    ? confirmedDeliveries(allDonations.filter(d => d.reservedByNgoId === ngoId), isSupabaseMode)
    : [];

  // Metrics & demo distinction
  const totalFoodReceivedKg = completedHistory.reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const demoFoodReceivedKg = completedHistory
    .filter((d) => d.origin === 'curated_demo')
    .reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const actualFoodReceivedKg = completedHistory
    .filter((d) => d.origin === 'user_created')
    .reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const hasDemoRecords =
    Boolean(user?.isDemoUser) ||
    [...myActiveClaims, ...completedHistory].some((d) => d.origin === 'curated_demo');

  useEffect(() => {
    if (!isSupabaseMode) return;
    onActiveCountChange?.(myActiveClaims.length);
  }, [isSupabaseMode, myActiveClaims.length, onActiveCountChange]);

  const mergeRemoteDonation = (saved: FoodDonation) => {
    setRemoteDonations((prev) => {
      const exists = prev.some((d) => d.id === saved.id);
      return exists ? prev.map((d) => (d.id === saved.id ? saved : d)) : [saved, ...prev];
    });
  };

  // Step 1: Acquire temporary hold before confirming reservation
  const handleInitiateReservation = async (donation: FoodDonation) => {
    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        onShowToast(
          'Account verification pending: Administrator verification is required before reserving food.',
          'error'
        );
        return;
      }
      if (lockingDonationId) return;
      setLockingDonationId(donation.id);
      try {
        const provider = await getBackendProviderAsync();
        const lockResult = await provider.reservations.acquireLock(donation.id, ngoId, 90);
        if (!lockResult.success) {
          onShowToast(lockResult.error || 'Food listing is no longer available.', 'error');
          triggerRemoteReload(false);
          return;
        }
        const expiresMs = lockResult.lockExpiresAt
          ? new Date(lockResult.lockExpiresAt).getTime()
          : Date.now() + 90_000;
        setLockExpiresAtMs(expiresMs);
        setLockSecondsRemaining(Math.max(1, Math.ceil((expiresMs - Date.now()) / 1000)));
        setConfirmError(null);
        pendingHoldRef.current = { donationId: donation.id, ngoId, isSupabase: true };
        setInspectDonation(null);
        setReservingDonation(donation);
      } catch (err) {
        onShowToast(
          err instanceof Error
            ? err.message
            : 'Unable to reach FoodBridge servers to hold this listing.',
          'error'
        );
      } finally {
        setLockingDonationId(null);
      }
      return;
    }

    const lockResult = donationService.acquireReservationLock(donation.id, ngoId, user?.role || 'ngo', 90);
    if (!lockResult.success) {
      onShowToast(lockResult.error || 'Food listing is no longer available.', 'error');
      return;
    }

    pendingHoldRef.current = { donationId: donation.id, ngoId, isSupabase: false };
    setInspectDonation(null);
    setReservingDonation(donation);
  };

  // Release temporary reservation lock if user cancels confirmation dialog
  const handleCancelReservationDialog = () => {
    if (confirmLocking) return;
    pendingHoldRef.current = null;
    if (reservingDonation && ngoId) {
      const targetId = reservingDonation.id;
      if (isSupabaseMode) {
        void getBackendProviderAsync()
          .then((p) => p.reservations.releaseLock(targetId, ngoId))
          .catch(() => {});
      } else {
        reservationRepository.releaseLock(targetId, ngoId);
      }
    }
    setReservingDonation(null);
    setLockExpiresAtMs(null);
    setConfirmError(null);
  };

  // Step 2: Confirm reservation (with server-state reconciliation on ambiguous network failure)
  const handleConfirmReservationSubmit = async () => {
    if (!reservingDonation || confirmLocking) return;

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setConfirmError('Account verification pending: NGO verification is required.');
        return;
      }
      const target = reservingDonation;
      setConfirmLocking(true);
      setConfirmError(null);
      try {
        const provider = await getBackendProviderAsync();
        const result = await provider.reservations.confirmReservation(target.id, {
          id: ngoId,
          name: ngoName,
          address: ngoAddress,
          lat: typeof ngoLat === 'number' ? ngoLat : 0,
          lng: typeof ngoLng === 'number' ? ngoLng : 0,
        });

        if (result.success) {
          pendingHoldRef.current = null;
          const confirmedDonation =
            result.donation || (await provider.donations.findById(target.id)) || undefined;
          if (confirmedDonation) {
            mergeRemoteDonation(confirmedDonation);
          }
          setReservingDonation(null);
          setLockExpiresAtMs(null);
          setConfirmError(null);
          onShowToast(
            `Reservation confirmed for "${confirmedDonation?.foodName || target.foodName}". Volunteer pickup requested.`,
            'success'
          );
          setClaimsFilter('awaiting_volunteer');
          handleTabSelect('claims');
          triggerRemoteReload(false);
        } else {
          setConfirmError(result.error || 'Could not complete reservation.');
          triggerRemoteReload(false);
        }
      } catch (err) {
        // Ambiguous network error reconciliation: check if server already recorded our reservation
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(target.id);
          if (
            reconciled &&
            reconciled.reservedByNgoId === ngoId &&
            CLAIMED_ACTIVE_STATUSES.includes(reconciled.status)
          ) {
            pendingHoldRef.current = null;
            mergeRemoteDonation(reconciled);
            setReservingDonation(null);
            setLockExpiresAtMs(null);
            setConfirmError(null);
            onShowToast(
              `Reservation confirmed for "${reconciled.foodName}". Volunteer pickup requested.`,
              'success'
            );
            setClaimsFilter('awaiting_volunteer');
            handleTabSelect('claims');
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Preserve actionable error if server remains unreachable
        }
        setConfirmError(
          err instanceof Error
            ? err.message
            : 'Unable to confirm reservation with FoodBridge servers. Please retry or verify My Claims.'
        );
      } finally {
        setConfirmLocking(false);
      }
      return;
    }

    setConfirmLocking(true);
    const result = donationService.confirmReservation(reservingDonation.id, {
      id: ngoId,
      name: ngoName,
      address: ngoAddress,
      lat: typeof ngoLat === 'number' ? ngoLat : 0,
      lng: typeof ngoLng === 'number' ? ngoLng : 0,
      role: user?.role || 'ngo',
    });

    setConfirmLocking(false);
    setReservingDonation(null);

    if (result.success && result.donation) {
      onShowToast(
        `Reservation confirmed for "${result.donation.foodName}". Volunteer pickup requested.`,
        'success'
      );
      setClaimsFilter('awaiting_volunteer');
      handleTabSelect('claims');
    } else {
      onShowToast(result.error || 'Could not complete reservation.', 'error');
    }
  };

  // Step 3: Release active reservation (only when status === 'reserved')
  const handleReleaseReservation = async (donationId: string) => {
    if (isSupabaseMode) {
      if (!canOperateSupabase || releasingDonationId) return;
      setReleasingDonationId(donationId);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.reservations.releaseReservation(
          donationId,
          ngoId,
          ngoName,
          'Released by NGO'
        );
        if (res.success) {
          onShowToast('Reservation released. The food is available for other organizations.', 'info');
          triggerRemoteReload(false);
        } else {
          onShowToast(res.error || 'Unable to release reservation.', 'error');
          triggerRemoteReload(false);
        }
      } catch (err) {
        onShowToast(
          err instanceof Error
            ? err.message
            : 'Unable to reach FoodBridge servers to release reservation.',
          'error'
        );
      } finally {
        setReleasingDonationId(null);
      }
      return;
    }

    const res = donationService.releaseReservation(donationId, ngoId, ngoName, 'Released by NGO');
    if (res.success) {
      onShowToast('Reservation released. The food is available for other organizations.', 'info');
    } else {
      onShowToast(res.error || 'Unable to release reservation.', 'error');
    }
  };

  // Step 4: Confirm receipt
  const handleOpenConfirmReceipt = (donation: FoodDonation) => {
    if (isSupabaseMode && !canOperateSupabase) {
      onShowToast(
        'Account verification pending: Administrator verification is required before confirming receipt.',
        'error'
      );
      return;
    }
    setConfirmReceiptDonation(donation);
    const expectedKg =
      donation.quantity.pickupConfirmedKg ||
      donation.quantity.measuredKg ||
      donation.quantity.donorEstimatedKg;
    setReceivedKgInput(String(expectedKg));
    setReceivingSupervisorInput(user?.fullName || '');
    setReceiptNotesInput('');
    setReceiptError(null);
  };

  const handleSubmitConfirmReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmReceiptDonation || isSubmittingReceipt) return;
    setReceiptError(null);

    const receivedKg = Number(receivedKgInput);
    if (isNaN(receivedKg) || receivedKg <= 0 || receivedKg > 1000) {
      setReceiptError('Enter a valid received quantity between 0.01 and 1000 kg.');
      return;
    }
    const expectedKg =
      confirmReceiptDonation.quantity.pickupConfirmedKg ||
      confirmReceiptDonation.quantity.measuredKg ||
      confirmReceiptDonation.quantity.donorEstimatedKg;
    const minReasonable = Math.max(0.01, Math.round(expectedKg * 0.5 * 100) / 100);
    const maxReasonable = Math.min(1000, Math.round((expectedKg * 1.25 + 0.5) * 100) / 100);
    if (receivedKg < minReasonable || receivedKg > maxReasonable) {
      setReceiptError(
        `Received weight (${receivedKg} kg) differs significantly from expected weight (${expectedKg} kg). Verify the scale reading or use Report Issue to log a quantity discrepancy.`
      );
      return;
    }
    if (!receivingSupervisorInput.trim()) {
      setReceiptError('Receiving staff or supervisor name is required.');
      return;
    }

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setReceiptError('Account verification pending: NGO verification is required.');
        return;
      }
      const target = confirmReceiptDonation;
      setIsSubmittingReceipt(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.confirmReceipt(target.id, ngoId, ngoName, {
          receivedKg,
          receivingSupervisorName: receivingSupervisorInput.trim(),
          notes: receiptNotesInput.trim() || undefined,
        });

        if (res.success) {
          const updated = res.donation || (await provider.donations.findById(target.id)) || undefined;
          if (updated) {
            mergeRemoteDonation(updated);
          }
          setConfirmReceiptDonation(null);
          setReceiptError(null);
          onShowToast(
            `Receipt confirmed for "${updated?.foodName || target.foodName}". ${Math.round(receivedKg / 0.35)} estimated meals logged.`,
            'success'
          );
          if (updated?.impactReceipt) {
            setReceiptDonation(updated);
          }
          handleTabSelect('history');
          triggerRemoteReload(false);
        } else {
          setReceiptError(res.error || 'Failed to confirm receipt.');
          triggerRemoteReload(false);
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(target.id);
          if (reconciled && reconciled.status === 'delivered' && reconciled.reservedByNgoId === ngoId) {
            mergeRemoteDonation(reconciled);
            setConfirmReceiptDonation(null);
            setReceiptError(null);
            if (reconciled.impactReceipt) {
              setReceiptDonation(reconciled);
            }
            handleTabSelect('history');
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Keep actionable error message below
        }
        setReceiptError(
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers to confirm receipt.'
        );
      } finally {
        setIsSubmittingReceipt(false);
      }
      return;
    }

    const res = volunteerService.confirmNgoReceipt(confirmReceiptDonation.id, ngoId, ngoName, {
      receivedKg,
      receivingSupervisorName: receivingSupervisorInput,
      notes: receiptNotesInput,
    });

    if (res.success && res.donation) {
      setConfirmReceiptDonation(null);
      onShowToast(
        `Receipt confirmed for "${res.donation.foodName}". ${Math.round(receivedKg / 0.35)} estimated meals logged.`,
        'success'
      );
      if (res.donation.impactReceipt) {
        setReceiptDonation(res.donation);
      }
      handleTabSelect('history');
    } else {
      setReceiptError(res.error || 'Failed to confirm receipt.');
      onShowToast(res.error || 'Failed to confirm receipt.', 'error');
    }
  };

  // Discrepancy Reporting
  const handleSubmitDiscrepancy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!discrepancyDonation || isSubmittingIssue) return;
    setIssueError(null);

    if (!issueDetailsInput.trim()) {
      setIssueError('Please describe the issue before submitting.');
      return;
    }

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setIssueError('Account verification pending: NGO verification is required.');
        return;
      }
      const target = discrepancyDonation;
      setIsSubmittingIssue(true);
      try {
        const provider = await getBackendProviderAsync();
        const parsedWeight =
          issueWeightInput.trim() !== '' && !Number.isNaN(Number(issueWeightInput))
            ? Number(issueWeightInput)
            : undefined;
        const res = await provider.deliveries.reportDiscrepancy(target.id, ngoId, 'ngo', {
          reportedAt: new Date().toISOString(),
          reportedByRole: 'ngo',
          reporterName: receivingSupervisorInput || user?.fullName || ngoName,
          issueType: issueTypeInput,
          details: issueDetailsInput.trim(),
          actualWeightReceivedKg: parsedWeight,
        });
        if (res.success) {
          setDiscrepancyDonation(null);
          setIssueError(null);
          onShowToast('Issue report recorded in the audit log.', 'warning');
          triggerRemoteReload(false);
        } else {
          setIssueError(res.error || 'Failed to submit issue report.');
          triggerRemoteReload(false);
        }
      } catch (err) {
        setIssueError(
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers to report issue.'
        );
      } finally {
        setIsSubmittingIssue(false);
      }
      return;
    }

    const res = volunteerService.reportDiscrepancy(
      discrepancyDonation.id,
      ngoId,
      'ngo',
      receivingSupervisorInput || user?.fullName || ngoName,
      {
        issueType: issueTypeInput,
        details: issueDetailsInput,
        actualWeightReceivedKg: issueWeightInput ? Number(issueWeightInput) : undefined,
      }
    );

    if (res.success) {
      setDiscrepancyDonation(null);
      onShowToast('Issue report recorded in the audit log.', 'warning');
    } else {
      setIssueError(res.error || 'Failed to submit report.');
      onShowToast(res.error || 'Failed to submit report.', 'error');
    }
  };

  // Separate Food Demand Request Submission (using existing NgoDemandRequest model)
  const handleOpenRequestFoodModal = () => {
    if (isSupabaseMode && !canOperateSupabase) {
      onShowToast(
        'Account verification pending: Administrator verification is required before posting food requests.',
        'error'
      );
      return;
    }
    const todayStr = getLocalTodayYmd();
    demandClientRequestIdRef.current = nextDemandRequestId();
    setRequestCategory('prepared_meals');
    setRequestDailyKg('');
    setRequestUrgency('');
    setRequestRequiredDate(todayStr);
    setRequestNotes('');
    setRequestFormError(null);
    setShowRequestFoodModal(true);
  };

  const handleCreateDemandRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingDemand) return;

    const qtyNum = Number(requestDailyKg);
    if (!requestDailyKg.trim() || isNaN(qtyNum) || qtyNum <= 0 || qtyNum > 1000) {
      setRequestFormError('Enter a daily food quantity between 0.01 and 1000 kg.');
      return;
    }
    if (!requestUrgency) {
      setRequestFormError('Select an urgency level for this request.');
      return;
    }
    if (!requestRequiredDate || requestRequiredDate < getLocalTodayYmd()) {
      setRequestFormError('Required by date cannot be in the past.');
      return;
    }

    const requiredByIso = new Date(`${requestRequiredDate}T23:59:59+05:30`).toISOString();
    if (!demandClientRequestIdRef.current) {
      demandClientRequestIdRef.current = nextDemandRequestId();
    }

    const newDemand: NgoDemandRequest = {
      id: `dem_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      origin: 'user_created',
      ngoId,
      ngoName: ngoName || 'Community Shelter',
      category: requestCategory,
      requestedDailyKg: qtyNum,
      servingsTarget: Math.round(qtyNum / 0.35),
      requiredByDate: requiredByIso,
      urgency: requestUrgency,
      status: 'active',
      fulfilledKg: 0,
      notes: requestNotes.trim() || 'Daily meal service requirement',
      clientRequestId: demandClientRequestIdRef.current,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setRequestFormError('Account verification pending: NGO verification is required.');
        return;
      }
      setIsSubmittingDemand(true);
      setRequestFormError(null);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.demands.createAuthorized(newDemand, {
          id: ngoId,
          role: user?.role || 'public',
        });
        if (!res.success) {
          setRequestFormError(res.error || 'Unable to save food request.');
          return;
        }
        demandClientRequestIdRef.current = '';
        setShowRequestFoodModal(false);
        setRequestDailyKg('');
        setRequestUrgency('');
        setRequestNotes('');
        setRequestFormError(null);
        onShowToast('Food request posted to Supply & Demand.', 'success');
      } catch (err) {
        setRequestFormError(
          err instanceof Error ? err.message : 'Unable to save food request to FoodBridge servers.'
        );
      } finally {
        setIsSubmittingDemand(false);
      }
      return;
    }

    const res = demandRepository.createAuthorized(newDemand, {
      id: ngoId,
      role: user?.role || 'public',
    });
    if (!res.success) {
      setRequestFormError(res.error || 'Unable to save food request.');
      return;
    }

    setShowRequestFoodModal(false);
    setRequestDailyKg('');
    setRequestUrgency('');
    setRequestNotes('');
    setRequestFormError(null);
    onShowToast('Food request posted to Supply & Demand.', 'success');
  };

  if (!user || user.role !== 'ngo') {
    return (
      <div className="max-w-md mx-auto my-16 px-4">
        <div className="bg-white rounded-xl border border-[#E2DFD2] p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-[#E8EDE2] text-[#183D2B] flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6 text-[#183D2B]" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-2xl font-bold text-[#183D2B]">Sign In Required</h2>
          <p className="text-sm text-[#50544C] leading-relaxed">
            Please sign in with an NGO account to open the NGO Portal.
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
          <p className="text-sm text-[#50544C]">Loading your organization&apos;s food records...</p>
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
              <p className="text-sm font-semibold text-red-900">Unable to load NGO records</p>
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
          PAGE 1: NGO OVERVIEW
          ============================================================ */}
      {activeTab === 'overview' && (
        <div className="space-y-6 tab-pane-transition">
          {/* Header: Simple Welcome + Org Name + Single Primary Discover Food CTA */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
            <div className="space-y-1">
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                Welcome, {user.fullName || ngoName}
              </h1>
              <p className="text-sm text-[#50544C]">
                <span className="font-medium text-[#252923]">{ngoName}</span>
                {ngoAddress ? ` · ${ngoAddress}` : ''}
              </p>
            </div>

            <button
              type="button"
              onClick={() => handleTabSelect('discover')}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer"
            >
              <Compass className="w-4 h-4" aria-hidden="true" />
              <span>Discover Food</span>
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <>
              {/* 3 Compact Statistics (No Double Counting) */}
          <section aria-label="NGO summary statistics" className="space-y-2.5">
            <div className="bg-white border border-[#E2DFD2] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2DFD2]">
              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Active Claims</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {myActiveClaims.length}
                </p>
                <p className="text-xs text-[#50544C]">
                  {awaitingVolunteerClaims.length} awaiting volunteer pickup
                </p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Incoming Deliveries</p>
                <p className="font-editorial text-3xl font-bold text-[#C77A54] tabular-nums">
                  {incomingDeliveries.length}
                </p>
                <p className="text-xs text-[#50544C]">
                  {readyToReceiveClaims.length > 0
                    ? `${readyToReceiveClaims.length} ready for receipt confirmation`
                    : 'Assigned or on the way'}
                </p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Food Received</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(totalFoodReceivedKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  Across {completedHistory.length} completed {completedHistory.length === 1 ? 'delivery' : 'deliveries'}
                </p>
              </div>
            </div>

            {hasDemoRecords ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#50544C]">
                <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                  Demo Data
                </span>
                <span>
                  Includes {formatKg(demoFoodReceivedKg)} kg from sample pilot records and{' '}
                  {formatKg(actualFoodReceivedKg)} kg from live session records.
                </span>
              </div>
            ) : (
              <p className="text-xs text-[#50544C]">
                Showing your account&apos;s claims and deliveries.
              </p>
            )}
          </section>

          {/* Active Claims Requiring Attention (Prioritising Ready to Receive) */}
          <section className="bg-white border border-[#E2DFD2] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2DFD2] flex items-center justify-between gap-4">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Active Claims Requiring Attention
              </h2>
              <button
                type="button"
                onClick={() => handleTabSelect('claims')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>View all ({myActiveClaims.length})</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {myActiveClaims.length === 0 ? (
              <p className="p-5 text-center text-sm text-[#50544C]">
                No active claims right now.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD2]">
                {myActiveClaims.slice(0, 4).map((claim) => {
                  const effectiveKg = getEffectiveKg(claim);
                  const canConfirmReceipt = READY_TO_RECEIVE_STATUSES.includes(claim.status);
                  const warningLabel = getSafetyWarningLabel(claim);

                  return (
                    <div
                      key={claim.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-semibold text-[#183D2B]">{claim.foodName}</p>
                          {claim.origin === 'curated_demo' && (
                            <span className="text-[10px] font-medium bg-[#F7F6F0] text-[#50544C] border border-[#E2DFD2] px-1.5 py-0.5 rounded">
                              Demo
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#50544C]">
                          <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                          {` · From ${claim.donorName}`}
                          {hasAssignedVolunteer(claim)
                            ? ` · Volunteer: ${claim.assignedVolunteerName}`
                            : ' · Awaiting Volunteer'}
                        </p>
                        {warningLabel && (
                          <p className="text-xs text-[#C77A54] flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{warningLabel}</span>
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        <StatusBadge status={claim.status} />
                        {canConfirmReceipt && canOperateSupabase ? (
                          <button
                            type="button"
                            onClick={() => handleOpenConfirmReceipt(claim)}
                            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Confirm Food Received</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setInspectDonation(claim)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
                          >
                            View Details
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Nearby Available Donations (Max 3) */}
          <section className="bg-white border border-[#E2DFD2] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2DFD2] flex items-center justify-between gap-4">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Nearby Available Donations
              </h2>
              <button
                type="button"
                onClick={() => handleTabSelect('discover')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>View all ({availableDonations.length})</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {availableDonations.length === 0 ? (
              <p className="p-5 text-center text-sm text-[#50544C]">
                No available donations within {maxDistanceKm} km right now.
              </p>
            ) : (
              <div className="divide-y divide-[#E2DFD2]">
                {availableDonations.slice(0, 3).map((lot) => {
                  const effectiveKg = getEffectiveKg(lot);
                  const approxDist = getApproxDistanceKm(lot);
                  return (
                    <div
                      key={lot.id}
                      className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="text-sm font-semibold text-[#183D2B]">{lot.foodName}</p>
                        <p className="text-xs text-[#50544C]">
                          <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                          {` · ${lot.donorName}`}
                          {approxDist !== null ? ` · ~${approxDist.toFixed(1)} km est.` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setInspectDonation(lot)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                        >
                          View Details
                        </button>
                        <button
                          type="button"
                          onClick={() => handleInitiateReservation(lot)}
                          disabled={!canOperateSupabase || lockingDonationId === lot.id}
                          title={
                            !canOperateSupabase
                              ? 'Administrator verification is required before reserving food'
                              : undefined
                          }
                          className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {lockingDonationId === lot.id ? 'Holding...' : 'Reserve Food'}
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
          PAGE 2: DISCOVER FOOD (LIST + MAP)
          ============================================================ */}
      {activeTab === 'discover' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
            <div>
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                Discover Food
              </h1>
              <p className="text-sm text-[#50544C] mt-0.5">
                Browse available surplus from local donors and reserve batches for your kitchen.
              </p>
            </div>

            <button
              type="button"
              onClick={handleOpenRequestFoodModal}
              disabled={!canOperateSupabase}
              title={
                !canOperateSupabase
                  ? 'Administrator verification is required before posting food requests'
                  : undefined
              }
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Request Food</span>
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <>
              {/* Primary Filters + Accessible More Filters Toggle */}
          <div className="bg-white p-4 rounded-xl border border-[#E2DFD2] space-y-3 text-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-semibold text-[#183D2B] inline-flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                  <span>Filter:</span>
                </span>

                {/* 1. Food Category */}
                <select
                  aria-label="Food Category"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                >
                  <option value="all">All Food Categories</option>
                  <option value="prepared_meals">Prepared Cooked Meals</option>
                  <option value="bakery_grains">Bakery &amp; Grains</option>
                  <option value="fresh_produce">Fresh Produce</option>
                  <option value="dairy_chilled">Dairy &amp; Chilled</option>
                  <option value="packaged_dry">Packaged Dry Food</option>
                </select>

                {/* 2. Dietary Requirements */}
                <select
                  aria-label="Dietary Requirements"
                  value={dietaryFilter}
                  onChange={(e) => setDietaryFilter(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                >
                  <option value="all">All Dietary Requirements</option>
                  <option value="vegetarian">Vegetarian</option>
                  <option value="vegan">Vegan</option>
                  <option value="halal">Halal</option>
                  <option value="nut_free">Nut Free</option>
                  <option value="dairy_free">Dairy Free</option>
                  <option value="gluten_free">Gluten Free</option>
                </select>

                {/* 3. Distance */}
                <select
                  aria-label="Distance"
                  value={maxDistanceKm}
                  onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                >
                  <option value={5}>Within 5 km (est.)</option>
                  <option value={10}>Within 10 km (est.)</option>
                  <option value={25}>Within 25 km (est.)</option>
                  <option value={50}>Within 50 km (est.)</option>
                  <option value={1000}>Any distance</option>
                </select>

                {/* Accessible More Filters Toggle */}
                <button
                  type="button"
                  onClick={() => setShowMoreFilters((v) => !v)}
                  aria-expanded={showMoreFilters}
                  aria-controls="discover-more-filters"
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] hover:border-[#647C50] rounded-lg text-[#183D2B] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>More Filters</span>
                  {showMoreFilters ? (
                    <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>

              <div className="flex items-center justify-between lg:justify-end gap-3">
                <p className="text-[#50544C]">
                  <strong className="text-[#183D2B] font-mono tabular-nums">
                    {availableDonations.length}
                  </strong>{' '}
                  {availableDonations.length === 1 ? 'listing available' : 'listings available'}
                </p>

                <button
                  type="button"
                  onClick={handleClearFilters}
                  disabled={!hasActiveFilters}
                  className={`min-h-[38px] px-2.5 py-1 text-xs font-semibold inline-flex items-center gap-1 rounded-lg ${
                    hasActiveFilters
                      ? 'text-[#C77A54] hover:underline cursor-pointer'
                      : 'text-[#647C50]/60 cursor-default'
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reset Filters</span>
                </button>
              </div>
            </div>

            {showMoreFilters && (
              <div
                id="discover-more-filters"
                className="pt-3 border-t border-[#E2DFD2] flex flex-wrap items-center gap-3"
              >
                <div className="flex items-center gap-2">
                  <label htmlFor="ngo-min-qty-filter" className="text-[#50544C] font-medium">
                    Minimum Quantity:
                  </label>
                  <select
                    id="ngo-min-qty-filter"
                    value={minQuantityKg}
                    onChange={(e) => setMinQuantityKg(Number(e.target.value))}
                    className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                  >
                    <option value={0}>Any quantity</option>
                    <option value={15}>At least 15 kg (~40+ portions)</option>
                    <option value={25}>At least 25 kg (~70+ portions)</option>
                    <option value={50}>At least 50 kg (~140+ portions)</option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <label htmlFor="ngo-deadline-filter" className="text-[#50544C] font-medium">
                    Pickup Deadline:
                  </label>
                  <select
                    id="ngo-deadline-filter"
                    value={pickupDeadlineHours}
                    onChange={(e) => setPickupDeadlineHours(Number(e.target.value))}
                    className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                  >
                    <option value={24}>Any pickup deadline</option>
                    <option value={2}>Within 2 hours (urgent)</option>
                    <option value={4}>Within 4 hours</option>
                    <option value={8}>Within 8 hours</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Mobile View Switcher (List View vs Map View) */}
          <div className="flex lg:hidden items-center justify-center p-1 bg-[#E8EDE2] rounded-lg w-full">
            <button
              type="button"
              onClick={() => setMobileDiscoverView('list')}
              className={`flex-1 py-2 text-xs font-semibold rounded-md text-center transition-colors min-h-[44px] cursor-pointer ${
                mobileDiscoverView === 'list' ? 'bg-white text-[#183D2B]' : 'text-[#50544C]'
              }`}
            >
              List View ({availableDonations.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileDiscoverView('map')}
              className={`flex-1 py-2 text-xs font-semibold rounded-md text-center transition-colors min-h-[44px] flex items-center justify-center gap-1.5 cursor-pointer ${
                mobileDiscoverView === 'map' ? 'bg-white text-[#183D2B]' : 'text-[#50544C]'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Map View</span>
            </button>
          </div>

          {/* Split List (left) + Map (right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div
              className={`lg:col-span-7 space-y-4 ${
                mobileDiscoverView === 'map' ? 'hidden lg:block' : 'block'
              }`}
            >
              {availableDonations.length === 0 ? (
                <EmptyState
                  variant="ngo-discover"
                  compact
                  title="No matching donations nearby"
                  description="Adjust your filters or post a food request so local kitchens know what your shelter needs."
                  actionText="Reset Filters"
                  actionIcon={<RotateCcw className="w-3.5 h-3.5" />}
                  onAction={handleClearFilters}
                  secondaryActionText="Request Food"
                  onSecondaryAction={handleOpenRequestFoodModal}
                />
              ) : (
                availableDonations.map((donation) => {
                  const effectiveKg = getEffectiveKg(donation);
                  const isSelected = selectedDonationId === donation.id;
                  const approxDist = getApproxDistanceKm(donation);
                  const warningLabel = getSafetyWarningLabel(donation);
                  const deadlineStr = new Date(donation.pickupWindowEnd).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  });

                  return (
                    <div
                      key={donation.id}
                      onClick={() => setSelectedDonationId(donation.id)}
                      className={`bg-white rounded-xl border p-4 sm:p-5 transition-colors cursor-pointer space-y-3.5 ${
                        isSelected
                          ? 'border-[#183D2B] ring-1 ring-[#183D2B]'
                          : 'border-[#E2DFD2] hover:border-[#647C50]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-[#647C50]">
                            {donation.donorName}
                            {approxDist !== null ? ` · ~${approxDist.toFixed(1)} km straight-line` : ''}
                          </p>
                          <h3 className="font-editorial text-lg font-bold text-[#183D2B] mt-0.5">
                            {donation.foodName}
                          </h3>
                        </div>

                        <div className="text-right font-mono tabular-nums shrink-0">
                          <span className="font-bold text-base text-[#183D2B]">{effectiveKg} kg</span>
                          <p className="text-[11px] text-[#50544C] font-sans">
                            ~{donation.quantity.servingsEstimate} portions
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#50544C]">
                        <span className="inline-flex items-center gap-1 font-medium text-[#252923]">
                          <Clock className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                          Pickup by {deadlineStr}
                        </span>
                        <span className="capitalize">
                          Storage: {donation.safety.storageCondition.replace(/_/g, ' ')}
                          {donation.safety.temperatureCelsius !== undefined
                            ? ` (${donation.safety.temperatureCelsius}°C)`
                            : ''}
                        </span>
                        <span className="capitalize text-[#183D2B] font-medium">
                          Safety: {donation.safety.assessmentOutcome.replace(/_/g, ' ').toLowerCase()}
                        </span>
                      </div>

                      {donation.dietaryTags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {donation.dietaryTags.map((t) => (
                            <span
                              key={t}
                              className="text-[11px] font-medium bg-[#E8EDE2] text-[#183D2B] px-2 py-0.5 rounded capitalize"
                            >
                              {t.replace('_', ' ')}
                            </span>
                          ))}
                        </div>
                      )}

                      {warningLabel && (
                        <div className="p-2.5 rounded-lg bg-[#C77A54]/10 border border-[#C77A54]/30 text-xs text-[#252923] flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
                          <span>{warningLabel}</span>
                        </div>
                      )}

                      <div className="pt-3 border-t border-[#E2DFD2] flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectDonation(donation);
                            }}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                          >
                            View Details
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewSafetyAudit(donation);
                            }}
                            className="text-xs font-medium text-[#647C50] hover:text-[#183D2B] underline cursor-pointer"
                          >
                            Safety Audit
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={!canOperateSupabase || lockingDonationId === donation.id}
                          title={
                            !canOperateSupabase
                              ? 'Administrator verification is required before reserving food'
                              : undefined
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            handleInitiateReservation(donation);
                          }}
                          className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {lockingDonationId === donation.id ? 'Holding...' : 'Reserve Food'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Interactive Map */}
            <div
              className={`lg:col-span-5 lg:sticky lg:top-20 space-y-2.5 ${
                mobileDiscoverView === 'list' ? 'hidden lg:block' : 'block'
              }`}
            >
              <div className="h-[380px] sm:h-[440px] lg:h-[520px] w-full">
                <React.Suspense fallback={<MapFallback />}>
                  <LeafletMap
                    donations={availableDonations}
                    selectedDonationId={selectedDonationId}
                    onSelectDonation={(id) => setSelectedDonationId(id)}
                    centerLat={ngoLat}
                    centerLng={ngoLng}
                  />
                </React.Suspense>
              </div>
              <p className="text-[11px] text-[#50544C]">
                Select a pin or listing to inspect pickup location. Distances shown are straight-line estimates, not driving route distance.
              </p>
            </div>
          </div>
            </>
          )}
        </div>
      )}

      {/* ============================================================
          PAGE 3: MY CLAIMS (UNIFIED RESERVATIONS + DELIVERIES)
          ============================================================ */}
      {activeTab === 'claims' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              My Claims
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Reserved batches awaiting volunteer pickup, active deliveries on the way, and incoming handovers.
            </p>
          </div>

          {/* Status Filters */}
          <div className="flex items-center gap-1.5 bg-[#E8EDE2] p-1 rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
            <button
              type="button"
              onClick={() => setClaimsFilter('all')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                claimsFilter === 'all' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              All Active ({myActiveClaims.length})
            </button>
            <button
              type="button"
              onClick={() => setClaimsFilter('awaiting_volunteer')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                claimsFilter === 'awaiting_volunteer'
                  ? 'bg-white text-[#183D2B]'
                  : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Awaiting Volunteer ({awaitingVolunteerClaims.length})
            </button>
            <button
              type="button"
              onClick={() => setClaimsFilter('in_transit')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                claimsFilter === 'in_transit' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              In Transit ({inTransitClaims.length})
            </button>
            <button
              type="button"
              onClick={() => setClaimsFilter('ready')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                claimsFilter === 'ready' ? 'bg-white text-[#183D2B]' : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              Ready to Receive ({readyToReceiveClaims.length})
            </button>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : filteredClaims.length === 0 ? (
            <EmptyState
              variant="ngo-reservations"
              compact
              title={claimsFilter === 'all' ? 'No active food claims' : 'No matching claims'}
              description={
                claimsFilter === 'all'
                  ? 'When your organization reserves surplus food, delivery progress and handover actions appear here.'
                  : 'Switch filters to view other active claims or browse available donations.'
              }
              actionText={claimsFilter === 'all' ? 'Discover Food' : 'Show All Active'}
              actionIcon={<ArrowRight className="w-3.5 h-3.5" />}
              onAction={
                claimsFilter === 'all' ? () => handleTabSelect('discover') : () => setClaimsFilter('all')
              }
            />
          ) : (
            <div className="space-y-4">
              {filteredClaims.map((claim) => {
                const effectiveKg = getEffectiveKg(claim);
                const deadlineStr = new Date(claim.pickupWindowEnd).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                });
                const isExpanded = expandedRouteClaimId === claim.id;
                const canRelease = claim.status === 'reserved';
                const canConfirmReceipt = READY_TO_RECEIVE_STATUSES.includes(claim.status);
                const canReportIssue =
                  ['picked_up', 'in_transit', 'awaiting_ngo_confirmation', 'delivery_issue'].includes(
                    claim.status
                  ) && !claim.discrepancyReport;

                return (
                  <div
                    key={claim.id}
                    className={`bg-white rounded-xl border p-5 space-y-4 ${
                      canConfirmReceipt ? 'border-[#183D2B]' : 'border-[#E2DFD2]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs font-medium text-[#647C50]">
                          From {claim.donorName}
                          {claim.donorAddress ? ` · ${claim.donorAddress}` : ''}
                        </p>
                        <h3 className="font-editorial text-lg font-bold text-[#183D2B]">
                          {claim.foodName}
                        </h3>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#50544C]">
                          <span>
                            <strong className="font-mono text-[#252923]">{effectiveKg} kg</strong> (
                            {claim.quantity.pickupConfirmedKg ? 'picked up' : 'estimated'})
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                            Pickup by {deadlineStr}
                          </span>
                          <span>
                            {hasAssignedVolunteer(claim)
                              ? `Volunteer: ${claim.assignedVolunteerName}${
                                  claim.volunteerPhone ? ` (${claim.volunteerPhone})` : ''
                                }`
                              : 'Volunteer: Awaiting Volunteer'}
                          </span>
                        </div>
                      </div>

                      <div className="shrink-0">
                        <StatusBadge status={claim.status} />
                      </div>
                    </div>

                    {/* Expandable Delivery Stepper + Single Lazy Route Map */}
                    {isExpanded && (
                      <div className="pt-3 border-t border-[#E2DFD2] space-y-3">
                        <p className="text-xs font-semibold text-[#183D2B]">Delivery Progress</p>
                        <DeliveryStepper status={claim.status} />
                        {claim.donorLat && claim.donorLng && claim.ngoLat && claim.ngoLng && (
                          <div className="h-48 w-full rounded-lg overflow-hidden border border-[#E2DFD2]">
                            <React.Suspense fallback={<MapFallback />}>
                              <DeliveryRouteMap
                                donorLat={claim.donorLat}
                                donorLng={claim.donorLng}
                                donorName={claim.donorName}
                                ngoLat={claim.ngoLat}
                                ngoLng={claim.ngoLng}
                                ngoName={claim.reservedByNgoName || ngoName}
                                status={claim.status}
                              />
                            </React.Suspense>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Action Bar (Strictly Lifecycle Permitted) */}
                    <div className="pt-3 border-t border-[#E2DFD2] flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setExpandedRouteClaimId(isExpanded ? null : claim.id)}
                          aria-expanded={isExpanded}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Truck className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{isExpanded ? 'Hide Progress' : 'Delivery Progress'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onViewSafetyAudit(claim)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                          <span>Safety Audit</span>
                        </button>

                        {canRelease && canOperateSupabase && (
                          <button
                            type="button"
                            disabled={releasingDonationId === claim.id}
                            onClick={() => handleReleaseReservation(claim.id)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#C77A54] hover:underline cursor-pointer disabled:opacity-50"
                          >
                            {releasingDonationId === claim.id ? 'Releasing...' : 'Release Reservation'}
                          </button>
                        )}

                        {canReportIssue && canOperateSupabase && (
                          <button
                            type="button"
                            onClick={() => {
                              setDiscrepancyDonation(claim);
                              setIssueDetailsInput('');
                              setIssueWeightInput('');
                              setIssueError(null);
                            }}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#C77A54] hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Report Issue</span>
                          </button>
                        )}
                      </div>

                      {canConfirmReceipt && canOperateSupabase && (
                        <button
                          type="button"
                          onClick={() => handleOpenConfirmReceipt(claim)}
                          className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Confirm Food Received</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ============================================================
          PAGE 4: FOOD HISTORY (TABLE + MOBILE LIST)
          ============================================================ */}
      {activeTab === 'history' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Food History
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Completed deliveries received by {ngoName} with verified receipts.
            </p>
          </div>

          {supabaseBlock ? (
            supabaseBlock
          ) : (
            <div className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
            {completedHistory.length === 0 ? (
              <EmptyState
                variant="donor-history"
                compact
                title="No received donations yet"
                description="Confirmed deliveries and verified receipts will appear here."
                actionText="Discover Food"
                actionIcon={<ArrowRight className="w-4 h-4" />}
                onAction={() => handleTabSelect('discover')}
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
                        <th className="py-3 px-4">Date Received</th>
                        <th className="py-3 px-4">Quantity</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-5 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2DFD2] text-[#252923]">
                      {completedHistory.map((item) => {
                        const receivedKg = getEffectiveKg(item);
                        return (
                          <tr key={item.id} className="hover:bg-[#F7F6F0]/50 transition-colors">
                            <td className="py-4 px-5">
                              <p className="font-semibold text-[#183D2B]">{item.foodName}</p>
                              <p className="text-xs text-[#50544C]">From {item.donorName}</p>
                            </td>
                            <td className="py-4 px-4 text-xs text-[#50544C] whitespace-nowrap">
                              {new Date(item.updatedAt || item.createdAt).toLocaleDateString([], {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </td>
                            <td className="py-4 px-4 font-mono font-bold text-[#183D2B] whitespace-nowrap">
                              {receivedKg} kg
                            </td>
                            <td className="py-4 px-4 whitespace-nowrap">
                              <StatusBadge status={item.status} />
                            </td>
                            <td className="py-4 px-5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setInspectDonation(item)}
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
                  {completedHistory.map((item) => {
                    const receivedKg = getEffectiveKg(item);
                    return (
                      <div key={item.id} className="p-4 space-y-2 bg-white">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="font-semibold text-sm text-[#183D2B] leading-snug">
                              {item.foodName}
                            </h3>
                            <p className="text-xs text-[#50544C] mt-0.5">
                              <span className="font-mono font-semibold text-[#252923]">
                                {receivedKg} kg
                              </span>
                              {' · '}
                              {new Date(item.updatedAt || item.createdAt).toLocaleDateString([], {
                                year: 'numeric',
                                month: 'short',
                                day: 'numeric',
                              })}
                            </p>
                          </div>
                          <StatusBadge status={item.status} />
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setInspectDonation(item)}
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
          MODALS (CLEAN DETAIL VIEW WITHOUT RAW INTERNAL IDs)
          ============================================================ */}

      {/* INSPECT FOOD DETAILS MODAL (Used in Overview, Discover Food, My Claims, Food History) */}
      {inspectDonation && (
        <AccessibleModal
          isOpen={Boolean(inspectDonation)}
          onClose={() => setInspectDonation(null)}
          aria-labelledby="ngo-inspect-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-xs font-medium text-[#647C50]">{inspectDonation.donorName}</p>
                <h3
                  id="ngo-inspect-title"
                  className="font-editorial text-lg sm:text-xl font-bold text-[#183D2B]"
                >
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
                  <p className="text-[#647C50]">Quantity &amp; Portions</p>
                  <p className="font-bold text-sm text-[#183D2B] font-mono">
                    {getEffectiveKg(inspectDonation)} kg
                  </p>
                  <p className="text-[11px] text-[#50544C]">
                    ~
                    {inspectDonation.impactReceipt?.mealsProvided ||
                      inspectDonation.quantity.servingsEstimate}{' '}
                    estimated portions
                  </p>
                </div>
                <div>
                  <p className="text-[#647C50]">Pickup Window</p>
                  <p className="font-semibold text-sm text-[#183D2B]">
                    Until{' '}
                    {new Date(inspectDonation.pickupWindowEnd).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                  {getApproxDistanceKm(inspectDonation) !== null && (
                    <p className="text-[11px] text-[#50544C]">
                      ~{getApproxDistanceKm(inspectDonation)!.toFixed(1)} km est. straight-line
                    </p>
                  )}
                </div>
              </div>

              {/* Description, Ingredients & Dietary Info */}
              {inspectDonation.description && (
                <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                  <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                    Description &amp; Ingredients
                  </p>
                  <p className="text-[#252923] leading-relaxed">{inspectDonation.description}</p>
                </div>
              )}

              {/* Storage, Temperature, Packaging & Allergens */}
              <div className="pt-2.5 border-t border-[#E2DFD2] grid grid-cols-2 gap-3">
                <div>
                  <p className="text-[#647C50]">Storage &amp; Temperature</p>
                  <p className="font-medium text-[#252923] capitalize">
                    {inspectDonation.safety.storageCondition.replace(/_/g, ' ')}
                    {inspectDonation.safety.temperatureCelsius !== undefined
                      ? ` (${inspectDonation.safety.temperatureCelsius}°C)`
                      : ''}
                  </p>
                </div>
                <div>
                  <p className="text-[#647C50]">Packaging &amp; Allergens</p>
                  <p className="font-medium text-[#252923] capitalize">
                    {(inspectDonation.safety.packagingCondition || 'covered_clean').replace(/_/g, ' ')}
                  </p>
                  <p className="text-[11px] text-[#50544C]">
                    {inspectDonation.safety.isAllergenLabelled
                      ? 'Allergen labels marked'
                      : 'Allergen labels unconfirmed'}
                  </p>
                </div>
              </div>

              {getSafetyWarningLabel(inspectDonation) && (
                <div className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/30 rounded-lg text-xs text-[#252923] flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{getSafetyWarningLabel(inspectDonation)}</span>
                </div>
              )}

              {/* Donor & Volunteer Info */}
              <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                  Donor &amp; Delivery
                </p>
                <p className="font-semibold text-[#252923]">{inspectDonation.donorName}</p>
                {inspectDonation.donorAddress && (
                  <p className="text-[#50544C]">{inspectDonation.donorAddress}</p>
                )}
                {hasAssignedVolunteer(inspectDonation) && (
                  <p className="text-[#183D2B]">
                    Volunteer: <span className="font-medium">{inspectDonation.assignedVolunteerName}</span>
                  </p>
                )}
              </div>

              {/* Timeline */}
              <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1.5">
                <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                  Activity Log
                </p>
                <div className="space-y-1.5 max-h-36 overflow-y-auto">
                  {inspectDonation.timeline.map((item, idx) => (
                    <div
                      key={idx}
                      className="p-2 bg-[#F7F6F0] rounded border border-[#E2DFD2] text-[11px]"
                    >
                      <div className="flex justify-between items-center font-medium text-[#183D2B]">
                        <span>{item.actor}</span>
                        <span className="font-mono text-[10px] text-[#50544C]">
                          {new Date(item.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-[#50544C] mt-0.5">
                        {item.note || item.status.replace(/_/g, ' ')}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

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

              <div className="flex items-center gap-2">
                {inspectDonation.status === 'available' && (
                  <button
                    type="button"
                    disabled={!canOperateSupabase || lockingDonationId === inspectDonation.id}
                    onClick={() => handleInitiateReservation(inspectDonation)}
                    className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] rounded-lg hover:bg-[#254F38] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {lockingDonationId === inspectDonation.id ? 'Holding...' : 'Reserve Food'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInspectDonation(null)}
                  className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] rounded-lg hover:bg-[#F7F6F0] cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* RESERVATION CONFIRMATION DIALOG (90-Second Lock) */}
      {reservingDonation && (
        <AccessibleModal
          isOpen={Boolean(reservingDonation)}
          onClose={handleCancelReservationDialog}
          aria-labelledby="confirm-reservation-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2 text-[#183D2B]">
                <HeartHandshake className="w-5 h-5 text-[#C77A54] shrink-0" aria-hidden="true" />
                <h3 id="confirm-reservation-title" className="font-editorial text-lg sm:text-xl font-bold">
                  Confirm Food Reservation
                </h3>
              </div>
              <button
                type="button"
                onClick={handleCancelReservationDialog}
                aria-label="Close reservation dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-white p-4 rounded-lg border border-[#E2DFD2] space-y-2 text-xs">
              <p className="font-semibold text-sm text-[#183D2B]">{reservingDonation.foodName}</p>
              <p className="text-[#50544C]">
                From {reservingDonation.donorName} ({reservingDonation.donorAddress})
              </p>
              <div className="flex items-center gap-4 pt-2 font-mono tabular-nums">
                <span>
                  <strong>{getEffectiveKg(reservingDonation)} kg</strong> surplus
                </span>
                <span>·</span>
                <span>~{reservingDonation.quantity.servingsEstimate} estimated meals</span>
              </div>
            </div>

            <div className="p-3 bg-[#E8EDE2] border border-[#D3DECD] rounded-lg text-xs text-[#252923] space-y-1">
              <p className="font-semibold flex items-center justify-between gap-2 text-[#183D2B]">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Temporary hold active</span>
                </span>
                <span className="font-mono">{lockSecondsRemaining}s</span>
              </p>
              <p className="text-[11px] text-[#50544C] leading-relaxed">
                Confirming reserves this food for your organization and notifies volunteer couriers for pickup.
              </p>
            </div>

            {confirmError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                {confirmError}
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={confirmLocking}
                onClick={handleCancelReservationDialog}
                className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                Release Hold
              </button>
              <button
                type="button"
                disabled={confirmLocking}
                onClick={handleConfirmReservationSubmit}
                className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg disabled:opacity-50 cursor-pointer flex items-center justify-center"
              >
                {confirmLocking ? 'Confirming...' : 'Confirm Reservation'}
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* CONFIRM FOOD RECEIVED MODAL */}
      {confirmReceiptDonation && (
        <AccessibleModal
          isOpen={Boolean(confirmReceiptDonation)}
          onClose={() => setConfirmReceiptDonation(null)}
          aria-labelledby="confirm-receipt-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div className="flex items-center gap-2 text-[#183D2B]">
                <Check className="w-5 h-5 shrink-0" aria-hidden="true" />
                <h3 id="confirm-receipt-title" className="font-editorial text-lg sm:text-xl font-bold">
                  Confirm Food Received
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfirmReceiptDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-[#50544C]">
              Verify incoming food for{' '}
              <strong className="text-[#252923]">&ldquo;{confirmReceiptDonation.foodName}&rdquo;</strong> delivered by{' '}
              <strong className="text-[#252923]">
                {confirmReceiptDonation.assignedVolunteerName || 'Volunteer Courier'}
              </strong>
              .
            </p>

            <form onSubmit={handleSubmitConfirmReceipt} className="space-y-4 text-xs">
              {receiptError && (
                <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 space-y-2">
                  <p>{receiptError}</p>
                  {receiptError.includes('Report Issue') && confirmReceiptDonation && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = confirmReceiptDonation;
                        const weight = receivedKgInput;
                        setConfirmReceiptDonation(null);
                        setReceiptError(null);
                        setDiscrepancyDonation(target);
                        setIssueTypeInput('quantity_mismatch');
                        setIssueDetailsInput('');
                        setIssueWeightInput(weight);
                        setIssueError(null);
                      }}
                      className="inline-flex items-center gap-1 font-semibold underline text-[#8C3B2B] hover:text-[#183D2B] cursor-pointer"
                    >
                      Report Quantity Issue Instead
                    </button>
                  )}
                </div>
              )}
              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Received Weight (kg) *
                </label>
                <input
                  type="number"
                  required
                  min="0.01"
                  max="1000"
                  step="0.01"
                  value={receivedKgInput}
                  onChange={(e) => setReceivedKgInput(e.target.value)}
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg font-mono font-bold text-base sm:text-sm"
                />
                <p className="text-[11px] text-[#647C50] mt-1">
                  Expected weight:{' '}
                  {confirmReceiptDonation.quantity.pickupConfirmedKg ||
                    confirmReceiptDonation.quantity.donorEstimatedKg}{' '}
                  kg
                </p>
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Receiving Staff / Supervisor Name *
                </label>
                <input
                  type="text"
                  required
                  value={receivingSupervisorInput}
                  onChange={(e) => setReceivingSupervisorInput(e.target.value)}
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg text-base sm:text-xs"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Intake Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={receiptNotesInput}
                  onChange={(e) => setReceiptNotesInput(e.target.value)}
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg text-base sm:text-xs"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-[#E2DFD2]">
                <button
                  type="button"
                  disabled={isSubmittingReceipt}
                  onClick={() => setConfirmReceiptDonation(null)}
                  className="min-h-[44px] sm:min-h-[38px] px-4 py-2 font-semibold text-[#50544C] hover:text-[#252923] rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingReceipt}
                  className="min-h-[44px] sm:min-h-[38px] px-5 py-2 font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer flex items-center justify-center disabled:opacity-60"
                >
                  {isSubmittingReceipt ? 'Confirming...' : 'Confirm & Generate Receipt'}
                </button>
              </div>
            </form>
          </div>
        </AccessibleModal>
      )}

      {/* REPORT ISSUE / DISCREPANCY MODAL */}
      {discrepancyDonation && (
        <AccessibleModal
          isOpen={Boolean(discrepancyDonation)}
          onClose={() => setDiscrepancyDonation(null)}
          aria-labelledby="discrepancy-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4">
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div className="flex items-center gap-2 text-[#183D2B]">
                <AlertTriangle className="w-5 h-5 text-[#C77A54] shrink-0" aria-hidden="true" />
                <h3 id="discrepancy-title" className="font-editorial text-lg sm:text-xl font-bold">
                  Report Delivery Issue
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDiscrepancyDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitDiscrepancy} className="space-y-4 text-xs">
              {issueError && (
                <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {issueError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Issue Type *
                </label>
                <select
                  value={issueTypeInput}
                  onChange={(e) => setIssueTypeInput(e.target.value as any)}
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg text-base sm:text-xs"
                >
                  <option value="quantity_mismatch">Quantity differs from listing</option>
                  <option value="damaged_food">Damaged food or contamination</option>
                  <option value="safety_temp_breach">Unsafe food temperature on arrival</option>
                  <option value="packaging_breach">Broken or unsealed packaging</option>
                  <option value="facility_closed">Delivery timing discrepancy</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Measured Weight (kg, if applicable)
                </label>
                <input
                  type="number"
                  min="0.01"
                  max="1000"
                  step="0.01"
                  value={issueWeightInput}
                  onChange={(e) => setIssueWeightInput(e.target.value)}
                  placeholder="e.g. 18.5"
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg font-mono text-base sm:text-xs"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Details *
                </label>
                <textarea
                  required
                  rows={3}
                  value={issueDetailsInput}
                  onChange={(e) => setIssueDetailsInput(e.target.value)}
                  placeholder="Describe what happened so it can be recorded in the audit log."
                  className="w-full px-3 py-2.5 sm:py-2 bg-white border border-[#E2DFD2] rounded-lg text-base sm:text-xs"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-[#E2DFD2]">
                <button
                  type="button"
                  disabled={isSubmittingIssue}
                  onClick={() => setDiscrepancyDonation(null)}
                  className="min-h-[44px] sm:min-h-[38px] px-4 py-2 font-semibold text-[#50544C] hover:text-[#252923] rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingIssue}
                  className="min-h-[44px] sm:min-h-[38px] px-5 py-2 font-semibold text-white bg-[#C77A54] hover:bg-[#b56a45] rounded-lg cursor-pointer flex items-center justify-center disabled:opacity-60"
                >
                  {isSubmittingIssue ? 'Submitting...' : 'Submit Issue Report'}
                </button>
              </div>
            </form>
          </div>
        </AccessibleModal>
      )}

      {/* REQUEST FOOD DEMAND MODAL (Separate from Reservations) */}
      {showRequestFoodModal && (
        <AccessibleModal
          isOpen={showRequestFoodModal}
          onClose={() => setShowRequestFoodModal(false)}
          aria-labelledby="ngo-request-food-title"
        >
          <form
            onSubmit={handleCreateDemandRequest}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E2DFD2] pb-3">
              <div className="flex items-center gap-2 text-[#183D2B]">
                <HeartHandshake className="w-5 h-5 text-[#C77A54] shrink-0" aria-hidden="true" />
                <h3 id="ngo-request-food-title" className="font-editorial text-lg sm:text-xl font-bold">
                  Request Food
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowRequestFoodModal(false)}
                aria-label="Close request dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-[#50544C]">
              Share your kitchen&apos;s ongoing food needs for Supply &amp; Demand planning. This does not create a reservation.
            </p>

            {requestFormError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                {requestFormError}
              </div>
            )}

            <div className="space-y-3 bg-white p-4 rounded-lg border border-[#E2DFD2] text-xs">
              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Food Category Needed *
                </label>
                <select
                  value={requestCategory}
                  onChange={(e) => setRequestCategory(e.target.value as FoodCategory)}
                  className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
                >
                  <option value="prepared_meals">Prepared Cooked Meals</option>
                  <option value="bakery_grains">Bakery &amp; Grains</option>
                  <option value="fresh_produce">Fresh Fruits &amp; Vegetables</option>
                  <option value="dairy_chilled">Dairy &amp; Chilled</option>
                  <option value="packaged_dry">Packaged Dry Staples</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Daily Quantity Needed (kg) *
                </label>
                <input
                  type="number"
                  min="0.01"
                  max="1000"
                  step="0.01"
                  placeholder="Enter daily weight in kg"
                  value={requestDailyKg}
                  onChange={(e) => {
                    setRequestDailyKg(e.target.value);
                    if (requestFormError) setRequestFormError(null);
                  }}
                  className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg font-mono font-bold"
                />
                <p className="text-[11px] text-[#647C50] mt-1">
                  {requestDailyKg.trim() !== '' && Number(requestDailyKg) > 0
                    ? `Estimated portions: ~${Math.round(Number(requestDailyKg) / 0.35)} meals/day`
                    : 'Enter weight to calculate estimated meal portions.'}
                </p>
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Urgency *
                </label>
                <select
                  value={requestUrgency}
                  onChange={(e) => {
                    setRequestUrgency(e.target.value as 'normal' | 'medium' | 'high' | '');
                    if (requestFormError) setRequestFormError(null);
                  }}
                  className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
                >
                  <option value="">Select urgency</option>
                  <option value="high">High (Immediate shortage)</option>
                  <option value="medium">Medium (Planned meal service)</option>
                  <option value="normal">Normal (Regular buffer)</option>
                </select>
              </div>

              <div>
                <label htmlFor="ngo-request-required-date" className="block font-semibold text-[#252923] mb-1">
                  Required By Date *
                </label>
                <input
                  id="ngo-request-required-date"
                  type="date"
                  required
                  value={requestRequiredDate}
                  onChange={(e) => setRequestRequiredDate(e.target.value)}
                  className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#252923] mb-1">
                  Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  placeholder="e.g. Vegetarian meals needed for lunch service by 12:30 PM"
                  value={requestNotes}
                  onChange={(e) => setRequestNotes(e.target.value)}
                  className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
                />
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2 border-t border-[#E2DFD2]">
              <button
                type="button"
                disabled={isSubmittingDemand}
                onClick={() => setShowRequestFoodModal(false)}
                className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmittingDemand}
                className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] rounded-lg hover:bg-[#254F38] cursor-pointer flex items-center justify-center disabled:opacity-60"
              >
                {isSubmittingDemand ? 'Posting...' : 'Post Request'}
              </button>
            </div>
          </form>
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
