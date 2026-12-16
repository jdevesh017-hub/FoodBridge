import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import { confirmedDeliveries, getConfirmedDeliveredKg, estimateMealsFromKg } from '../../services/confirmedDelivery';
import React, { useEffect, useRef, useState } from 'react';
import { volunteerService, calculateDistanceKm } from '../../services/volunteerService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend';
import {
  DOCUMENTED_SAFETY_THRESHOLDS,
  isControlledTemperatureStorage,
} from '../../services/fssaiSafetyRules';
import { userRepository } from '../../repositories';
import { DonationStatus, FoodCategory, FoodDonation, UserProfile } from '../../types';
import { StatusBadge } from '../common/StatusBadge';
import { AccessibleModal } from '../common/AccessibleModal';
import { DeliveryStepper } from '../delivery/DeliveryStepper';
import { EmptyState } from '../common/EmptyState';
import { formatKg } from '../../services/analyticsService';
import {
  canIssueDeliveryReceipt,
  formatIndianDate,
} from '../../utils/receiptFormat';
import { DeliveryReceiptModal } from '../common/DeliveryReceiptModal';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  Compass,
  ExternalLink,
  FileText,
  Filter,
  MapPin,
  Navigation,
  Phone,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
  XCircle,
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

interface VolunteerDashboardProps {
  user: UserProfile | null;
  onViewSafetyAudit: (donation: FoodDonation) => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onNavigate: (view: string) => void;
  initialTab?: 'overview' | 'available' | 'active' | 'history';
  onActiveCountChange?: (count: number) => void;
}

type DiscrepancyIssueType =
  | 'damaged_food'
  | 'quantity_mismatch'
  | 'safety_temp_breach'
  | 'packaging_breach'
  | 'facility_closed';

function hasValidCoords(lat?: number, lng?: number): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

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

const CATEGORY_LABELS: Record<FoodCategory, string> = {
  prepared_meals: 'Prepared Cooked Meals',
  bakery_grains: 'Bakery & Grains',
  fresh_produce: 'Fresh Produce',
  dairy_chilled: 'Dairy & Chilled',
  packaged_dry: 'Packaged Dry Food',
};

function buildDirectionsUrl(lat?: number, lng?: number, address?: string): string | null {
  if (hasValidCoords(lat, lng)) {
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  }
  const cleanAddress = address?.trim();
  if (cleanAddress) {
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(cleanAddress)}`;
  }
  return null;
}

function requiresPickupTemperatureCheck(donation: FoodDonation): boolean {
  return isControlledTemperatureStorage(donation.safety.storageCondition);
}

function getHandlingSummary(donation: FoodDonation): string {
  const storageLabel = donation.safety.storageCondition.replace(/_/g, ' ');
  const tempLabel =
    donation.safety.temperatureCelsius !== undefined
      ? `Donor reading: ${donation.safety.temperatureCelsius}°C`
      : 'Temperature reading not logged';
  const guidance = donation.safety.handlingGuidance?.[0];
  if (guidance) {
    return `${CATEGORY_LABELS[donation.foodCategory]} · ${storageLabel} (${tempLabel}) · ${guidance}`;
  }
  const transitNote = donation.safety.requiresColdChainTransit
    ? 'Cold-chain transit required'
    : donation.safety.requiresThermalTransit
    ? 'Insulated transit carrier required'
    : 'Clean, pest-free transport';
  return `${CATEGORY_LABELS[donation.foodCategory]} · ${storageLabel} (${tempLabel}) · ${transitNote}`;
}

function getMandatorySafetySummary(donation: FoodDonation): string {
  const packaging = donation.safety.packagingCondition
    ? donation.safety.packagingCondition.replace(/_/g, ' ')
    : donation.safety.isCleanPackaged
    ? 'sealed food-grade packaging'
    : 'unverified packaging';
  const allergen = donation.safety.isAllergenLabelled
    ? 'Allergen labels verified by donor'
    : 'Allergen labels missing — check at handover';
  return `${packaging} · ${allergen}`;
}

function getPlainStageInfo(status: DonationStatus): {
  title: string;
  description: string;
} {
  switch (status) {
    case 'assigned':
      return {
        title: 'Assigned — Head to Pickup',
        description: 'Confirm your arrival once you reach the donor pickup point.',
      };
    case 'arrived_at_donor':
      return {
        title: 'At Donor Location',
        description: 'Inspect packaging and verify loaded weight before leaving.',
      };
    case 'picked_up':
    case 'in_transit':
      return {
        title: 'Picked Up — En Route to NGO',
        description: 'Transport food directly to the NGO kitchen and confirm arrival.',
      };
    case 'awaiting_ngo_confirmation':
      return {
        title: 'Awaiting NGO Receipt Confirmation',
        description: 'Handover submitted. Waiting for the NGO team to confirm receipt.',
      };
    case 'delivered':
      return {
        title: 'Delivery Completed',
        description: 'Receipt verified by the recipient NGO.',
      };
    default:
      return {
        title: 'Delivery Update',
        description: 'Review the status and available actions below.',
      };
  }
}

export const VolunteerDashboard: React.FC<VolunteerDashboardProps> = ({
  user,
  onViewSafetyAudit,
  onShowToast,
  onNavigate,
  initialTab = 'overview',
  onActiveCountChange,
}) => {
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const volunteerId = user?.role === 'volunteer' && user?.id ? user.id : '';
  const canOperateSupabase = !isSupabaseMode || Boolean(user?.verified);
  const volunteerName = user?.fullName || 'Volunteer';
  const volunteerPhone = user?.phone || '';
  const volunteerAddress = user?.address || '';
  const volunteerLat = user?.lat;
  const volunteerLng = user?.lng;
  const hasVolunteerLocation = hasValidCoords(volunteerLat, volunteerLng);
  const defaultRadiusKm =
    typeof user?.serviceRadiusKm === 'number' && user.serviceRadiusKm > 0 ? user.serviceRadiusKm : 0;

  const [activeTab, setActiveTab] = useState<'overview' | 'available' | 'active' | 'history'>(initialTab);
  const [refreshTick, setRefreshTick] = useState(0);

  // Supabase async state (strictly isolated per volunteerId; never falls back to localStorage)
  const [remoteAvailableTasks, setRemoteAvailableTasks] = useState<
    (FoodDonation & { distanceKm: number })[]
  >([]);
  const [remoteActiveRuns, setRemoteActiveRuns] = useState<FoodDonation[]>([]);
  const [remoteHistory, setRemoteHistory] = useState<FoodDonation[]>([]);
  const [loadingVolunteerData, setLoadingVolunteerData] = useState<boolean>(
    () => resolveBackendMode() === 'supabase'
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const revision = useRefreshRevision(
    initialTab === 'overview' || initialTab === 'available' ? 'workspace' : 'account'
  );
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);
  const prevVolunteerIdRef = useRef<string | null>(null);
  const contactSeqRef = useRef(0);

  // Scoped contact phone lookup via get_donation_contact_info RPC in Supabase mode
  const [activeContactInfo, setActiveContactInfo] = useState<{
    donorContactPhone?: string;
    ngoContactPhone?: string;
  } | null>(null);

  // Action busy/error states
  const [acceptingDonationId, setAcceptingDonationId] = useState<string | null>(null);
  const [advancingDonationId, setAdvancingDonationId] = useState<string | null>(null);
  const [isSubmittingPickup, setIsSubmittingPickup] = useState(false);
  const [pickupError, setPickupError] = useState<string | null>(null);
  const [isSubmittingArrivalNgo, setIsSubmittingArrivalNgo] = useState(false);
  const [arrivalNgoError, setArrivalNgoError] = useState<string | null>(null);
  const [isSubmittingCancel, setIsSubmittingCancel] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isSubmittingFailed, setIsSubmittingFailed] = useState(false);
  const [failedError, setFailedError] = useState<string | null>(null);
  const [isSubmittingIssue, setIsSubmittingIssue] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);

  // Find Deliveries filters
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [storageFilter, setStorageFilter] = useState<string>('all');
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(defaultRadiusKm);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [mobileAvailableView, setMobileAvailableView] = useState<'list' | 'map'>('list');

  // My Deliveries state
  const [selectedActiveRunId, setSelectedActiveRunId] = useState<string | null>(null);
  const [showRouteMap, setShowRouteMap] = useState<boolean>(false);

  // Shared Inspection & Receipt Modals
  const [inspectDonation, setInspectDonation] = useState<FoodDonation | null>(null);
  const [receiptDonation, setReceiptDonation] = useState<FoodDonation | null>(null);

  // Pickup Verification Modal (blank defaults — never prefill assumed weight/temp/check)
  const [pickupModalDonation, setPickupModalDonation] = useState<FoodDonation | null>(null);
  const [verifiedWeightInput, setVerifiedWeightInput] = useState('');
  const [pickupTempInput, setPickupTempInput] = useState('');
  const [containerSealConfirmed, setContainerSealConfirmed] = useState(false);

  // Arrival at NGO Modal
  const [arrivalNgoModalDonation, setArrivalNgoModalDonation] = useState<FoodDonation | null>(null);
  const [arrivalNotesInput, setArrivalNotesInput] = useState('');

  // Cancel Delivery Modal
  const [cancelModalDonation, setCancelModalDonation] = useState<FoodDonation | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Failed Pickup Modal (only permitted at arrived_at_donor)
  const [failedModalDonation, setFailedModalDonation] = useState<FoodDonation | null>(null);
  const [failedReason, setFailedReason] = useState('');
  const [failedDetails, setFailedDetails] = useState('');

  // Report Delivery Issue Modal
  const [issueModalDonation, setIssueModalDonation] = useState<FoodDonation | null>(null);
  const [issueType, setIssueType] = useState<DiscrepancyIssueType | ''>('');
  const [issueDetails, setIssueDetails] = useState('');

  const triggerRemoteReload = (showSpinner = false) => {
    if (isSupabaseMode) {
      if (showSpinner) setLoadingVolunteerData(true);
      setLoadError(null);
      setReloadNonce((n) => n + 1);
    }
  };

  // Clear cached volunteer records on account change/signout and load account-scoped records from Supabase
  useEffect(() => {
    if (!isSupabaseMode) return;

    const isUserSwitch = prevVolunteerIdRef.current !== volunteerId;
    prevVolunteerIdRef.current = volunteerId;

    if (isUserSwitch) {
      setRemoteAvailableTasks([]);
      setRemoteActiveRuns([]);
      setRemoteHistory([]);
      setLoadError(null);
      setActiveContactInfo(null);
      setInspectDonation(null);
      setReceiptDonation(null);
      setPickupModalDonation(null);
      setPickupError(null);
      setArrivalNgoModalDonation(null);
      setArrivalNgoError(null);
      setCancelModalDonation(null);
      setCancelError(null);
      setFailedModalDonation(null);
      setFailedError(null);
      setIssueModalDonation(null);
      setIssueError(null);
      setSelectedTaskId(null);
      setSelectedActiveRunId(null);
      setShowRouteMap(false);
    }

    if (!volunteerId) {
      setLoadingVolunteerData(false);
      onActiveCountChange?.(0);
      return;
    }

    const seq = ++loadSeqRef.current;
    if (isUserSwitch) {
      setLoadingVolunteerData(true);
    }

    const volLocation =
      typeof volunteerLat === 'number' &&
      typeof volunteerLng === 'number' &&
      hasValidCoords(volunteerLat, volunteerLng)
        ? { lat: volunteerLat, lng: volunteerLng }
        : undefined;

    void getBackendProviderAsync()
      .then((provider) =>
        Promise.all([
          provider.deliveries.getAvailableTasks(volLocation),
          provider.deliveries.getMyActiveDeliveries(volunteerId),
          provider.deliveries.getMyDeliveryHistory(volunteerId),
        ])
      )
      .then(([availRows, activeRows, historyRows]) => {
        if (loadSeqRef.current !== seq) return;
        const availWithDist = availRows.map((d) => ({
          ...d,
          distanceKm:
            typeof (d as FoodDonation & { distanceKm?: number }).distanceKm === 'number'
              ? ((d as FoodDonation & { distanceKm?: number }).distanceKm as number)
              : 0,
        }));
        setRemoteAvailableTasks(availWithDist);
        setRemoteActiveRuns(activeRows);
        setRemoteHistory(historyRows);
        setLoadError(null);
      })
      .catch((err) => {
        if (loadSeqRef.current !== seq) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load volunteer delivery records from FoodBridge servers.'
        );
        setRemoteAvailableTasks([]);
        setRemoteActiveRuns([]);
        setRemoteHistory([]);
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoadingVolunteerData(false);
        }
      });
    return () => { ++loadSeqRef.current; };
  }, [isSupabaseMode, volunteerId, volunteerLat, volunteerLng, initialTab, reloadNonce, revision, onActiveCountChange]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, isSupabaseMode, volunteerId]);

  useEffect(() => {
    setMaxDistanceKm(defaultRadiusKm);
  }, [defaultRadiusKm, volunteerId]);

  const handleTabSelect = (tab: 'overview' | 'available' | 'active' | 'history') => {
    setActiveTab(tab);
    const viewMap: Record<'overview' | 'available' | 'active' | 'history', string> = {
      overview: 'volunteer_dashboard',
      available: 'volunteer_available',
      active: 'volunteer_active',
      history: 'volunteer_history',
    };
    onNavigate(viewMap[tab]);
  };

  void refreshTick;
  const rawAvailableTasks = isSupabaseMode
    ? remoteAvailableTasks
    : volunteerService.getAvailableTasks(
        hasVolunteerLocation ? volunteerLat : undefined,
        hasVolunteerLocation ? volunteerLng : undefined
      );
  // Exclude stale reserved entries that already carry an assignedVolunteerId unless volunteer_cancelled
  const claimableAvailableTasks = rawAvailableTasks.filter(
    (t) => !t.assignedVolunteerId || t.status === 'volunteer_cancelled'
  );

  const myAssignments = isSupabaseMode
    ? remoteActiveRuns
    : volunteerService.getMyAssignments(volunteerId);
  const deliveryHistory = isSupabaseMode
    ? remoteHistory
    : volunteerService.getMyDeliveryHistory(volunteerId);

  useEffect(() => {
    if (!isSupabaseMode) return;
    onActiveCountChange?.(myAssignments.length);
  }, [isSupabaseMode, myAssignments.length, onActiveCountChange]);

  // Only count verified completed ('delivered') records as completed deliveries / food delivered
  const verifiedCompletedDeliveries = confirmedDeliveries(deliveryHistory, isSupabaseMode);
  const totalFoodDeliveredKg = verifiedCompletedDeliveries.reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const totalMealsDelivered = estimateMealsFromKg(totalFoodDeliveredKg);

  const demoDeliveredKg = verifiedCompletedDeliveries
    .filter((d) => d.origin === 'curated_demo')
    .reduce((acc, d) => acc + getConfirmedDeliveredKg(d), 0);
  const actualDeliveredKg = totalFoodDeliveredKg - demoDeliveredKg;
  const hasDemoRecords =
    Boolean(user?.isDemoUser) ||
    [...myAssignments, ...deliveryHistory].some((d) => d.origin === 'curated_demo');

  // Distance + category + storage filters for Find Deliveries
  const filteredTasks = claimableAvailableTasks.filter((task) => {
    if (categoryFilter !== 'all' && task.foodCategory !== categoryFilter) {
      return false;
    }
    if (storageFilter !== 'all') {
      if (storageFilter === 'refrigerated' && task.safety.storageCondition !== 'refrigerated') {
        return false;
      }
      if (storageFilter === 'hot_held' && task.safety.storageCondition !== 'hot_held') {
        return false;
      }
      if (storageFilter === 'ambient' && task.safety.storageCondition !== 'ambient') {
        return false;
      }
    }
    if (
      maxDistanceKm > 0 &&
      hasVolunteerLocation &&
      hasValidCoords(task.donorLat, task.donorLng) &&
      task.distanceKm > maxDistanceKm
    ) {
      return false;
    }
    return true;
  });

  const nearbyOverviewTasks = claimableAvailableTasks.filter((task) => {
    if (
      defaultRadiusKm > 0 &&
      hasVolunteerLocation &&
      hasValidCoords(task.donorLat, task.donorLng)
    ) {
      return task.distanceKm <= defaultRadiusKm;
    }
    return true;
  });

  useEffect(() => {
    if (selectedTaskId && !filteredTasks.some((t) => t.id === selectedTaskId)) {
      setSelectedTaskId(filteredTasks[0]?.id || null);
    }
  }, [filteredTasks, selectedTaskId]);

  const activeRun =
    myAssignments.find((d) => d.id === selectedActiveRunId) || myAssignments[0] || null;

  useEffect(() => {
    if (!isSupabaseMode || !activeRun || !volunteerId) {
      setActiveContactInfo(null);
      return;
    }
    const seq = ++contactSeqRef.current;
    void getBackendProviderAsync()
      .then((provider) => provider.donations.getContactInfo(activeRun.id))
      .then((info) => {
        if (contactSeqRef.current === seq) {
          setActiveContactInfo({
            donorContactPhone: info.donorContactPhone,
            ngoContactPhone: info.ngoContactPhone,
          });
        }
      })
      .catch(() => {
        if (contactSeqRef.current === seq) {
          setActiveContactInfo(null);
        }
      });
  }, [isSupabaseMode, activeRun?.id, activeRun?.status, volunteerId]);

  const hasActiveFilterChanges =
    categoryFilter !== 'all' || storageFilter !== 'all' || maxDistanceKm !== defaultRadiusKm;

  const distanceOptions = Array.from(
    new Set([5, 10, 25, ...(defaultRadiusKm > 0 ? [defaultRadiusKm] : [])])
  ).sort((a, b) => a - b);

  const handleResetFilters = () => {
    setCategoryFilter('all');
    setStorageFilter('all');
    setMaxDistanceKm(defaultRadiusKm);
  };

  // ==================== HANDLERS ====================

  const handleAcceptDelivery = async (donationId: string) => {
    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        onShowToast(
          'Account verification pending: Administrator verification is required before accepting deliveries.',
          'error'
        );
        return;
      }
      if (acceptingDonationId) return;
      setAcceptingDonationId(donationId);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.acceptTask(donationId, {
          id: volunteerId,
          name: volunteerName,
          phone: volunteerPhone,
        });
        if (res.success) {
          const accepted = res.donation || (await provider.donations.findById(donationId)) || undefined;
          onShowToast(
            `Delivery accepted for "${accepted?.foodName || 'selected batch'}". Head to the donor pickup address.`,
            'success'
          );
          setInspectDonation(null);
          setSelectedActiveRunId(donationId);
          triggerRemoteReload(false);
          handleTabSelect('active');
        } else {
          onShowToast(res.error || 'Could not accept this delivery.', 'error');
          triggerRemoteReload(false);
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(donationId);
          if (
            reconciled &&
            reconciled.assignedVolunteerId === volunteerId &&
            reconciled.status === 'assigned'
          ) {
            onShowToast(
              `Delivery accepted for "${reconciled.foodName}". Head to the donor pickup address.`,
              'success'
            );
            setInspectDonation(null);
            setSelectedActiveRunId(reconciled.id);
            triggerRemoteReload(false);
            handleTabSelect('active');
            return;
          }
        } catch {
          // Fall through to error toast below
        }
        onShowToast(
          err instanceof Error
            ? err.message
            : 'Unable to reach FoodBridge servers to accept this delivery.',
          'error'
        );
        triggerRemoteReload(false);
      } finally {
        setAcceptingDonationId(null);
      }
      return;
    }

    const res = volunteerService.acceptTask(donationId, {
      id: volunteerId,
      name: volunteerName,
      phone: volunteerPhone,
      role: user?.role || 'volunteer',
    });

    if (res.success && res.donation) {
      onShowToast(
        `Delivery accepted for "${res.donation.foodName}". Head to the donor pickup address.`,
        'success'
      );
      setInspectDonation(null);
      setSelectedActiveRunId(res.donation.id);
      setRefreshTick((t) => t + 1);
      handleTabSelect('active');
    } else {
      onShowToast(res.error || 'Could not accept this delivery.', 'error');
    }
  };

  const handleConfirmArrivalAtDonor = async (donationId: string) => {
    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        onShowToast('Account verification pending: Verified volunteer status is required.', 'error');
        return;
      }
      if (advancingDonationId) return;
      setAdvancingDonationId(donationId);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.confirmArrivalAtDonor(
          donationId,
          volunteerId,
          volunteerName
        );
        if (res.success) {
          onShowToast('Arrival at donor confirmed. Verify packaging and weight before pickup.', 'info');
          triggerRemoteReload(false);
        } else {
          onShowToast(res.error || 'Could not record arrival at donor.', 'error');
          triggerRemoteReload(false);
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(donationId);
          if (
            reconciled &&
            reconciled.assignedVolunteerId === volunteerId &&
            reconciled.status === 'arrived_at_donor'
          ) {
            onShowToast('Arrival at donor confirmed. Verify packaging and weight before pickup.', 'info');
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Keep error toast
        }
        onShowToast(
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers.',
          'error'
        );
      } finally {
        setAdvancingDonationId(null);
      }
      return;
    }

    const res = volunteerService.confirmArrivalAtDonor(donationId, volunteerId, volunteerName);
    if (res.success) {
      onShowToast('Arrival at donor confirmed. Verify packaging and weight before pickup.', 'info');
      setRefreshTick((t) => t + 1);
    } else {
      onShowToast(res.error || 'Could not record arrival at donor.', 'error');
    }
  };

  const handleOpenPickupModal = (donation: FoodDonation) => {
    setPickupModalDonation(donation);
    setVerifiedWeightInput('');
    setPickupTempInput('');
    setContainerSealConfirmed(false);
    setPickupError(null);
  };

  const handleConfirmPickupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickupModalDonation || isSubmittingPickup) return;
    setPickupError(null);

    const kg = Number(verifiedWeightInput);
    if (
      !verifiedWeightInput.trim() ||
      Number.isNaN(kg) ||
      !Number.isFinite(kg) ||
      kg <= 0 ||
      kg > 1000
    ) {
      const msg = 'Enter a valid verified weight between 0.01 and 1000 kg.';
      setPickupError(msg);
      onShowToast(msg, 'error');
      return;
    }

    const expectedKg =
      pickupModalDonation.quantity.measuredKg || pickupModalDonation.quantity.donorEstimatedKg;
    const minReasonableKg = Math.max(0.01, Math.round(expectedKg * 0.5 * 100) / 100);
    const maxReasonableKg = Math.min(1000, Math.round((expectedKg * 1.25 + 0.5) * 100) / 100);
    if (kg < minReasonableKg || kg > maxReasonableKg) {
      const msg = `Verified weight (${kg} kg) differs significantly from listed weight (${expectedKg} kg). Verify the scale reading or report a failed pickup.`;
      setPickupError(msg);
      onShowToast(msg, 'error');
      return;
    }

    const tempRequired = requiresPickupTemperatureCheck(pickupModalDonation);
    const trimmedTemp = pickupTempInput.trim();
    if (tempRequired && !trimmedTemp) {
      const msg = `Enter a pickup temperature reading (°C) required for ${pickupModalDonation.safety.storageCondition.replace(
        /_/g,
        ' '
      )} food.`;
      setPickupError(msg);
      onShowToast(msg, 'error');
      return;
    }

    let parsedTemp: number | undefined;
    if (trimmedTemp) {
      parsedTemp = Number(trimmedTemp);
      if (Number.isNaN(parsedTemp) || !Number.isFinite(parsedTemp)) {
        const msg = 'Enter a valid numeric temperature reading in °C.';
        setPickupError(msg);
        onShowToast(msg, 'error');
        return;
      }
      if (parsedTemp < -40 || parsedTemp > 120) {
        const msg = 'Pickup blocked: temperature reading must be between -40°C and 120°C.';
        setPickupError(msg);
        onShowToast(msg, 'error');
        return;
      }
      if (
        pickupModalDonation.safety.storageCondition === 'hot_held' &&
        parsedTemp < DOCUMENTED_SAFETY_THRESHOLDS.minHotHoldingTempC.value
      ) {
        const msg = `Pickup blocked: hot-held temperature (${parsedTemp}°C) is below ${DOCUMENTED_SAFETY_THRESHOLDS.minHotHoldingTempC.value}°C. Report a failed pickup instead.`;
        setPickupError(msg);
        onShowToast(msg, 'error');
        return;
      }
      if (
        pickupModalDonation.safety.storageCondition === 'refrigerated' &&
        parsedTemp > DOCUMENTED_SAFETY_THRESHOLDS.maxColdHoldingTempC.value
      ) {
        const msg = `Pickup blocked: chilled temperature (${parsedTemp}°C) exceeds ${DOCUMENTED_SAFETY_THRESHOLDS.maxColdHoldingTempC.value}°C. Report a failed pickup instead.`;
        setPickupError(msg);
        onShowToast(msg, 'error');
        return;
      }
      if (
        pickupModalDonation.safety.storageCondition === 'frozen' &&
        parsedTemp > DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC.value
      ) {
        const msg = `Pickup blocked: frozen temperature (${parsedTemp}°C) exceeds ${DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC.value}°C. Report a failed pickup instead.`;
        setPickupError(msg);
        onShowToast(msg, 'error');
        return;
      }
    }

    if (!containerSealConfirmed) {
      const msg = 'Confirm packaging, handling condition, and loaded weight before proceeding.';
      setPickupError(msg);
      onShowToast(msg, 'warning');
      return;
    }

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setPickupError('Account verification pending: Verified volunteer status is required.');
        return;
      }
      const target = pickupModalDonation;
      setIsSubmittingPickup(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.confirmPickup(
          target.id,
          volunteerId,
          volunteerName,
          kg,
          { pickupTempCelsius: parsedTemp }
        );
        if (res.success) {
          const tempSuffix = parsedTemp !== undefined ? ` (Recorded pickup temp: ${parsedTemp}°C)` : '';
          onShowToast(
            `Pickup confirmed (${kg} kg)${tempSuffix}. Head to ${
              target.reservedByNgoName || 'the recipient NGO'
            }.`,
            'success'
          );
          setPickupModalDonation(null);
          setPickupError(null);
          triggerRemoteReload(false);
        } else {
          const msg = res.error || 'Unable to confirm pickup.';
          setPickupError(msg);
          onShowToast(msg, 'error');
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(target.id);
          if (
            reconciled &&
            reconciled.assignedVolunteerId === volunteerId &&
            reconciled.status === 'picked_up'
          ) {
            onShowToast(
              `Pickup confirmed (${reconciled.quantity.pickupConfirmedKg || kg} kg). Head to ${
                reconciled.reservedByNgoName || 'the recipient NGO'
              }.`,
              'success'
            );
            setPickupModalDonation(null);
            setPickupError(null);
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Keep error message
        }
        const msg =
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers for pickup.';
        setPickupError(msg);
        onShowToast(msg, 'error');
      } finally {
        setIsSubmittingPickup(false);
      }
      return;
    }

    const res = volunteerService.confirmFoodPickup(
      pickupModalDonation.id,
      volunteerId,
      volunteerName,
      kg,
      { pickupTempCelsius: parsedTemp }
    );

    if (res.success) {
      const tempSuffix = parsedTemp !== undefined ? ` (Recorded pickup temp: ${parsedTemp}°C)` : '';
      onShowToast(
        `Pickup confirmed (${kg} kg)${tempSuffix}. Head to ${
          pickupModalDonation.reservedByNgoName || 'the recipient NGO'
        }.`,
        'success'
      );
      setPickupModalDonation(null);
      setPickupError(null);
      setRefreshTick((t) => t + 1);
    } else {
      setPickupError(res.error || 'Unable to confirm pickup.');
      onShowToast(res.error || 'Unable to confirm pickup.', 'error');
    }
  };

  const handleOpenArrivalAtNgoModal = (donation: FoodDonation) => {
    setArrivalNgoModalDonation(donation);
    setArrivalNotesInput('');
    setArrivalNgoError(null);
  };

  const handleConfirmArrivalAtNgoSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!arrivalNgoModalDonation || isSubmittingArrivalNgo) return;
    setArrivalNgoError(null);

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setArrivalNgoError('Account verification pending: Verified volunteer status is required.');
        return;
      }
      const target = arrivalNgoModalDonation;
      setIsSubmittingArrivalNgo(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.confirmArrivalAtNgo(
          target.id,
          volunteerId,
          volunteerName,
          arrivalNotesInput.trim() || undefined
        );
        if (res.success) {
          onShowToast(
            `Arrival at ${
              target.reservedByNgoName || 'the NGO'
            } submitted. Waiting for NGO receipt confirmation.`,
            'success'
          );
          setArrivalNgoModalDonation(null);
          setArrivalNgoError(null);
          triggerRemoteReload(false);
        } else {
          const msg = res.error || 'Unable to confirm NGO arrival.';
          setArrivalNgoError(msg);
          onShowToast(msg, 'error');
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(target.id);
          if (
            reconciled &&
            reconciled.assignedVolunteerId === volunteerId &&
            reconciled.status === 'awaiting_ngo_confirmation'
          ) {
            onShowToast(
              `Arrival at ${
                reconciled.reservedByNgoName || 'the NGO'
              } submitted. Waiting for NGO receipt confirmation.`,
              'success'
            );
            setArrivalNgoModalDonation(null);
            setArrivalNgoError(null);
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Keep error message
        }
        const msg =
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers for handover.';
        setArrivalNgoError(msg);
        onShowToast(msg, 'error');
      } finally {
        setIsSubmittingArrivalNgo(false);
      }
      return;
    }

    const res = volunteerService.confirmArrivalAtNgo(
      arrivalNgoModalDonation.id,
      volunteerId,
      volunteerName,
      arrivalNotesInput.trim() || undefined
    );

    if (res.success) {
      onShowToast(
        `Arrival at ${
          arrivalNgoModalDonation.reservedByNgoName || 'the NGO'
        } submitted. Waiting for NGO receipt confirmation.`,
        'success'
      );
      setArrivalNgoModalDonation(null);
      setRefreshTick((t) => t + 1);
    } else {
      setArrivalNgoError(res.error || 'Unable to confirm NGO arrival.');
      onShowToast(res.error || 'Unable to confirm NGO arrival.', 'error');
    }
  };

  const handleOpenCancelModal = (donation: FoodDonation) => {
    setCancelModalDonation(donation);
    setCancelReason('');
    setCancelError(null);
  };

  const handleCancelDeliverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelModalDonation || isSubmittingCancel) return;
    setCancelError(null);

    if (!cancelReason.trim()) {
      const msg = 'Please select a reason for cancelling this delivery.';
      setCancelError(msg);
      onShowToast(msg, 'warning');
      return;
    }

    if (isSupabaseMode) {
      const target = cancelModalDonation;
      setIsSubmittingCancel(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.cancelAssignment(
          target.id,
          volunteerId,
          volunteerName,
          cancelReason
        );
        if (res.success) {
          onShowToast('Delivery cancelled and returned for reassignment.', 'info');
          setCancelModalDonation(null);
          setCancelError(null);
          setShowRouteMap(false);
          setActiveContactInfo(null);
          triggerRemoteReload(false);
        } else {
          const msg = res.error || 'Unable to cancel delivery.';
          setCancelError(msg);
          onShowToast(msg, 'error');
        }
      } catch (err) {
        try {
          const provider = await getBackendProviderAsync();
          const reconciled = await provider.donations.findById(target.id);
          if (!reconciled || reconciled.status === 'volunteer_cancelled') {
            onShowToast('Delivery cancelled and returned for reassignment.', 'info');
            setCancelModalDonation(null);
            setCancelError(null);
            setShowRouteMap(false);
            setActiveContactInfo(null);
            triggerRemoteReload(false);
            return;
          }
        } catch {
          // Keep error
        }
        const msg =
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers to cancel.';
        setCancelError(msg);
        onShowToast(msg, 'error');
      } finally {
        setIsSubmittingCancel(false);
      }
      return;
    }

    const res = volunteerService.cancelAssignment(
      cancelModalDonation.id,
      volunteerId,
      volunteerName,
      cancelReason
    );
    if (res.success) {
      onShowToast('Delivery cancelled and returned for reassignment.', 'info');
      setCancelModalDonation(null);
      setShowRouteMap(false);
      setRefreshTick((t) => t + 1);
    } else {
      setCancelError(res.error || 'Unable to cancel delivery.');
      onShowToast(res.error || 'Unable to cancel delivery.', 'error');
    }
  };

  const handleOpenFailedPickupModal = (donation: FoodDonation) => {
    setFailedModalDonation(donation);
    setFailedReason('');
    setFailedDetails('');
    setFailedError(null);
  };

  const handleFailedPickupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!failedModalDonation || isSubmittingFailed) return;
    setFailedError(null);

    if (!failedReason.trim()) {
      const msg = 'Please select a reason for the failed pickup.';
      setFailedError(msg);
      onShowToast(msg, 'warning');
      return;
    }

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setFailedError('Account verification pending: Verified volunteer status is required.');
        return;
      }
      const target = failedModalDonation;
      setIsSubmittingFailed(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.reportPickupFailure(
          target.id,
          volunteerId,
          volunteerName,
          failedReason,
          failedDetails.trim() || undefined
        );
        if (res.success) {
          onShowToast('Failed pickup recorded and logged for review.', 'warning');
          setFailedModalDonation(null);
          setFailedError(null);
          setShowRouteMap(false);
          triggerRemoteReload(false);
        } else {
          const msg = res.error || 'Unable to report failed pickup.';
          setFailedError(msg);
          onShowToast(msg, 'error');
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers.';
        setFailedError(msg);
        onShowToast(msg, 'error');
      } finally {
        setIsSubmittingFailed(false);
      }
      return;
    }

    const res = volunteerService.reportFailedPickup(
      failedModalDonation.id,
      volunteerId,
      volunteerName,
      failedReason,
      failedDetails.trim() || undefined
    );
    if (res.success) {
      onShowToast('Failed pickup recorded and logged for review.', 'warning');
      setFailedModalDonation(null);
      setShowRouteMap(false);
      setRefreshTick((t) => t + 1);
    } else {
      setFailedError(res.error || 'Unable to report failed pickup.');
      onShowToast(res.error || 'Unable to report failed pickup.', 'error');
    }
  };

  const handleOpenIssueModal = (donation: FoodDonation) => {
    setIssueModalDonation(donation);
    setIssueType('');
    setIssueDetails('');
    setIssueError(null);
  };

  const handleReportIssueSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!issueModalDonation || isSubmittingIssue) return;
    setIssueError(null);

    if (!issueType) {
      const msg = 'Please select the type of delivery issue.';
      setIssueError(msg);
      onShowToast(msg, 'warning');
      return;
    }
    if (!issueDetails.trim()) {
      const msg = 'Please describe what happened so coordinator teams can review.';
      setIssueError(msg);
      onShowToast(msg, 'warning');
      return;
    }

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setIssueError('Account verification pending: Verified volunteer status is required.');
        return;
      }
      const target = issueModalDonation;
      setIsSubmittingIssue(true);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.deliveries.reportDiscrepancy(target.id, volunteerId, 'volunteer', {
          reportedAt: new Date().toISOString(),
          reportedByRole: 'volunteer',
          reporterName: volunteerName,
          issueType,
          details: issueDetails.trim(),
        });
        if (res.success) {
          onShowToast('Delivery issue submitted for safety and handover review.', 'warning');
          setIssueModalDonation(null);
          setIssueError(null);
          setShowRouteMap(false);
          triggerRemoteReload(false);
        } else {
          const msg = res.error || 'Unable to submit delivery issue.';
          setIssueError(msg);
          onShowToast(msg, 'error');
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to reach FoodBridge servers.';
        setIssueError(msg);
        onShowToast(msg, 'error');
      } finally {
        setIsSubmittingIssue(false);
      }
      return;
    }

    const res = volunteerService.reportDiscrepancy(
      issueModalDonation.id,
      volunteerId,
      'volunteer',
      volunteerName,
      {
        issueType,
        details: issueDetails.trim(),
      }
    );

    if (res.success) {
      onShowToast('Delivery issue submitted for safety and handover review.', 'warning');
      setIssueModalDonation(null);
      setShowRouteMap(false);
      setRefreshTick((t) => t + 1);
    } else {
      setIssueError(res.error || 'Unable to submit delivery issue.');
      onShowToast(res.error || 'Unable to submit delivery issue.', 'error');
    }
  };

  const supabaseBlock =
    isSupabaseMode && loadingVolunteerData ? (
      <div
        role="status"
        aria-live="polite"
        className="bg-white border border-[#E2DFD2] rounded-xl p-8 flex flex-col items-center justify-center gap-3"
      >
        <div className="w-7 h-7 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
        <p className="text-sm text-[#50544C]">Loading your volunteer delivery records...</p>
      </div>
    ) : isSupabaseMode && loadError ? (
      <div
        role="alert"
        className="bg-white border border-red-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <p className="font-semibold text-sm text-red-900">Unable to load volunteer deliveries</p>
          <p className="text-xs text-red-800">{loadError}</p>
        </div>
        <button
          type="button"
          onClick={() => triggerRemoteReload(true)}
          className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg inline-flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Retry</span>
        </button>
      </div>
    ) : null;

  const renderPrimaryDeliveryAction = (run: FoodDonation, fullWidthMobile = false) => {
    const baseWidth = fullWidthMobile ? 'w-full sm:w-auto' : 'w-full sm:w-auto';
    if (run.status === 'assigned') {
      return (
        <button
          type="button"
          disabled={!canOperateSupabase || advancingDonationId === run.id}
          onClick={() => handleConfirmArrivalAtDonor(run.id)}
          className={`${baseWidth} min-h-[44px] px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          <MapPin className="w-4 h-4" aria-hidden="true" />
          <span>{advancingDonationId === run.id ? 'Updating...' : 'Confirm Arrival at Donor'}</span>
        </button>
      );
    }

    if (run.status === 'arrived_at_donor') {
      return (
        <button
          type="button"
          disabled={!canOperateSupabase}
          onClick={() => handleOpenPickupModal(run)}
          className={`${baseWidth} min-h-[44px] px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          <Check className="w-4 h-4" aria-hidden="true" />
          <span>Verify &amp; Confirm Pickup</span>
        </button>
      );
    }

    if (run.status === 'picked_up' || run.status === 'in_transit') {
      return (
        <button
          type="button"
          disabled={!canOperateSupabase}
          onClick={() => handleOpenArrivalAtNgoModal(run)}
          className={`${baseWidth} min-h-[44px] px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          <Navigation className="w-4 h-4" aria-hidden="true" />
          <span>Confirm Arrival at NGO</span>
        </button>
      );
    }

    return null;
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* ============================================================
          PAGE 1: VOLUNTEER OVERVIEW
          ============================================================ */}
      {activeTab === 'overview' && (
        <div className="space-y-6 tab-pane-transition">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
            <div className="space-y-1">
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                Welcome, {volunteerName}
              </h1>
              <p className="text-sm text-[#50544C]">
                {volunteerAddress || 'Registered Delivery Partner'}
                {defaultRadiusKm > 0 ? ` · Service radius: ${defaultRadiusKm} km` : ''}
              </p>
            </div>

            {activeRun ? (
              <button
                type="button"
                onClick={() => handleTabSelect('active')}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer"
              >
                <Truck className="w-4 h-4" aria-hidden="true" />
                <span>Continue Delivery</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleTabSelect('available')}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer"
              >
                <Compass className="w-4 h-4" aria-hidden="true" />
                <span>Find Deliveries</span>
              </button>
            )}
          </div>

          {supabaseBlock ?? (
            <>
              {/* 3 Compact Summary Statistics (Strict verified 'delivered' counting) */}
          <section aria-label="Volunteer summary statistics" className="space-y-2.5">
            <div className="bg-white border border-[#E2DFD2] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2DFD2]">
              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Active Deliveries</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {myAssignments.length}
                </p>
                <p className="text-xs text-[#50544C]">
                  {activeRun ? getPlainStageInfo(activeRun.status).title : 'Ready for assignment'}
                </p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Completed Deliveries</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {verifiedCompletedDeliveries.length}
                </p>
                <p className="text-xs text-[#50544C]">Verified by recipient NGO</p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Food Delivered</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(totalFoodDeliveredKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  ~{totalMealsDelivered.toLocaleString('en-IN')} estimated meal portions
                </p>
              </div>
            </div>

            {hasDemoRecords ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#50544C]">
                <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                  Demo Data
                </span>
                <span>
                  Includes {formatKg(demoDeliveredKg)} kg from sample pilot records and{' '}
                  {formatKg(actualDeliveredKg)} kg from live session records.
                </span>
              </div>
            ) : (
              <p className="text-xs text-[#50544C]">Showing your account&apos;s deliveries.</p>
            )}
          </section>

          {/* Prioritized Current Delivery Summary when an active delivery exists */}
          {activeRun && (
            <section
              aria-label="Current delivery summary"
              className="bg-white border border-[#183D2B] rounded-xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-[#E2DFD2] bg-[#F7F6F0]/60 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h2 className="font-editorial text-lg font-bold text-[#183D2B]">Current Delivery</h2>
                  <StatusBadge status={activeRun.status} />
                </div>
                <button
                  type="button"
                  onClick={() => handleTabSelect('active')}
                  className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>Open delivery workspace</span>
                  <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <h3 className="font-editorial text-xl font-bold text-[#183D2B]">
                      {activeRun.foodName}
                    </h3>
                    <p className="text-xs text-[#50544C]">
                      <span className="font-mono font-semibold text-[#252923]">
                        {getEffectiveKg(activeRun)} kg
                      </span>
                      {' · '}
                      {activeRun.donorName} → {activeRun.reservedByNgoName || 'Recipient NGO'}
                    </p>
                    <p className="text-xs text-[#647C50] font-medium">
                      {getPlainStageInfo(activeRun.status).title}:{' '}
                      <span className="font-normal text-[#50544C]">
                        {getPlainStageInfo(activeRun.status).description}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setInspectDonation(activeRun)}
                      className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                    >
                      View Details
                    </button>
                    {renderPrimaryDeliveryAction(activeRun)}
                  </div>
                </div>

                {activeRun.status === 'awaiting_ngo_confirmation' && (
                  <div className="p-3 rounded-lg bg-[#E8EDE2]/70 border border-[#647C50]/30 text-xs text-[#183D2B] flex items-center gap-2">
                    <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      Waiting for {activeRun.reservedByNgoName || 'the NGO'} to confirm food receipt.
                    </span>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Nearby Available Deliveries (Max 3) */}
          <section className="bg-white border border-[#E2DFD2] rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2DFD2] flex items-center justify-between gap-4">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Nearby Available Deliveries
              </h2>
              <button
                type="button"
                onClick={() => handleTabSelect('available')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>View all ({claimableAvailableTasks.length})</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            {nearbyOverviewTasks.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  variant="volunteer-tasks"
                  compact
                  title="No nearby deliveries right now"
                  description="Check Find Deliveries to browse all reserved batches across wider areas."
                  actionText="Find Deliveries"
                  onAction={() => handleTabSelect('available')}
                  className="border-0 shadow-none"
                />
              </div>
            ) : (
              <div className="divide-y divide-[#E2DFD2]">
                {nearbyOverviewTasks.slice(0, 3).map((task) => {
                  const effectiveKg = getEffectiveKg(task);
                  const deadlineStr = new Date(task.pickupWindowEnd).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  const hasDistance =
                    hasVolunteerLocation && hasValidCoords(task.donorLat, task.donorLng);

                  return (
                    <div
                      key={task.id}
                      className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <p className="text-sm font-semibold text-[#183D2B]">{task.foodName}</p>
                        <p className="text-xs text-[#50544C]">
                          <span className="font-mono font-semibold text-[#252923]">{effectiveKg} kg</span>
                          {` · ${task.donorName} → ${task.reservedByNgoName || 'Recipient NGO'}`}
                          {hasDistance ? ` · ~${task.distanceKm.toFixed(1)} km est.` : ''}
                          {` · Pickup by ${deadlineStr}`}
                        </p>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setInspectDonation(task)}
                          className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                        >
                          View Details
                        </button>
                        <button
                          type="button"
                          disabled={!canOperateSupabase || acceptingDonationId === task.id}
                          onClick={() => handleAcceptDelivery(task.id)}
                          className="min-h-[44px] sm:min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {acceptingDonationId === task.id ? 'Accepting...' : 'Accept Delivery'}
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
          PAGE 2: FIND DELIVERIES (LIST + MAP)
          ============================================================ */}
      {activeTab === 'available' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Find Deliveries
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Accept confirmed NGO reservations and coordinate safe food pickup and drop-off.
            </p>
          </div>

          {supabaseBlock ?? (
            <>
              {/* Filter Bar */}
          <div className="bg-white p-4 rounded-xl border border-[#E2DFD2] space-y-3 text-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-semibold text-[#183D2B] inline-flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                  <span>Filter:</span>
                </span>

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

                <select
                  aria-label="Handling Requirements"
                  value={storageFilter}
                  onChange={(e) => setStorageFilter(e.target.value)}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                >
                  <option value="all">All Storage Types</option>
                  <option value="refrigerated">Refrigerated / Cold Chain</option>
                  <option value="hot_held">Hot Held (Insulated)</option>
                  <option value="ambient">Ambient Room Temp</option>
                </select>

                <select
                  aria-label="Maximum Distance"
                  value={maxDistanceKm}
                  onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
                  className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
                >
                  {distanceOptions.map((km) => (
                    <option key={km} value={km}>
                      Within {km} km (est.)
                      {km === defaultRadiusKm && defaultRadiusKm > 0 ? ' — Your radius' : ''}
                    </option>
                  ))}
                  <option value={0}>Any distance</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[#50544C] font-medium">
                  Showing {filteredTasks.length} {filteredTasks.length === 1 ? 'delivery' : 'deliveries'}
                </span>

                {hasActiveFilterChanges && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#C77A54] hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Reset Filters</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Mobile List View / Map View Switcher */}
          <div className="flex lg:hidden items-center justify-center p-1 bg-[#E8EDE2] rounded-lg w-full">
            <button
              type="button"
              onClick={() => setMobileAvailableView('list')}
              className={`flex-1 py-2 text-xs font-semibold rounded-md text-center transition-colors min-h-[44px] cursor-pointer ${
                mobileAvailableView === 'list' ? 'bg-white text-[#183D2B]' : 'text-[#50544C]'
              }`}
            >
              List View ({filteredTasks.length})
            </button>
            <button
              type="button"
              onClick={() => setMobileAvailableView('map')}
              className={`flex-1 py-2 text-xs font-semibold rounded-md text-center transition-colors min-h-[44px] flex items-center justify-center gap-1.5 cursor-pointer ${
                mobileAvailableView === 'map' ? 'bg-white text-[#183D2B]' : 'text-[#50544C]'
              }`}
            >
              <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Map View</span>
            </button>
          </div>

          {/* Split List + Map */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div
              className={`lg:col-span-7 space-y-4 ${
                mobileAvailableView === 'map' ? 'hidden lg:block' : 'block'
              }`}
            >
              {filteredTasks.length === 0 ? (
                <EmptyState
                  variant="volunteer-tasks"
                  compact
                  title="No matching deliveries available"
                  description="Expand your distance filter or reset your filters to view other reserved batches."
                  actionText={hasActiveFilterChanges ? 'Reset Filters' : 'View Overview'}
                  actionIcon={hasActiveFilterChanges ? <RotateCcw className="w-3.5 h-3.5" /> : undefined}
                  onAction={hasActiveFilterChanges ? handleResetFilters : () => handleTabSelect('overview')}
                />
              ) : (
                filteredTasks.map((task) => {
                  const effectiveKg = getEffectiveKg(task);
                  const isSelected = selectedTaskId === task.id;
                  const warningLabel = getSafetyWarningLabel(task);
                  const hasDistance =
                    hasVolunteerLocation && hasValidCoords(task.donorLat, task.donorLng);
                  const deadlineStr = new Date(task.pickupWindowEnd).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  });

                  return (
                    <div
                      key={task.id}
                      onClick={() => setSelectedTaskId(task.id)}
                      className={`bg-white rounded-xl border p-4 sm:p-5 transition-colors cursor-pointer space-y-3.5 ${
                        isSelected
                          ? 'border-[#183D2B] ring-1 ring-[#183D2B]'
                          : 'border-[#E2DFD2] hover:border-[#647C50]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-[#647C50]">
                            {task.donorName}
                            {hasDistance
                              ? ` · ~${task.distanceKm.toFixed(1)} km straight-line`
                              : ' · Straight-line distance unavailable'}
                          </p>
                          <h3 className="font-editorial text-lg font-bold text-[#183D2B] mt-0.5">
                            {task.foodName}
                          </h3>
                        </div>

                        <div className="text-right font-mono tabular-nums shrink-0">
                          <span className="font-bold text-base text-[#183D2B]">{effectiveKg} kg</span>
                          <p className="text-[11px] text-[#50544C] font-sans">
                            ~{task.quantity.servingsEstimate} estimated portions
                          </p>
                        </div>
                      </div>

                      {/* Pickup & Drop-off Summary */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] text-xs">
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#647C50]">
                            Pickup Location
                          </p>
                          <p className="font-medium text-[#183D2B]">{task.donorName}</p>
                          <p className="text-[#50544C]">{task.donorAddress}</p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#647C50]">
                            Recipient NGO
                          </p>
                          <p className="font-medium text-[#183D2B]">
                            {task.reservedByNgoName || 'Confirmed Recipient NGO'}
                          </p>
                          <p className="text-[#50544C]">
                            {task.ngoAddress || 'Drop-off details included upon acceptance'}
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1 text-xs text-[#50544C]">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          <span className="inline-flex items-center gap-1 font-medium text-[#252923]">
                            <Clock className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                            Pickup by {deadlineStr}
                          </span>
                          <span>{getHandlingSummary(task)}</span>
                        </div>
                        <p className="text-[11px] text-[#647C50] capitalize">
                          Mandatory checks: {getMandatorySafetySummary(task)}
                        </p>
                      </div>

                      {warningLabel && (
                        <div className="p-2.5 rounded-lg bg-[#C77A54]/10 border border-[#C77A54]/30 text-xs text-[#252923] flex items-start gap-2">
                          <AlertTriangle
                            className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <span>{warningLabel}</span>
                        </div>
                      )}

                      <div className="pt-3 border-t border-[#E2DFD2] flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setInspectDonation(task);
                            }}
                            className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                          >
                            View Details
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onViewSafetyAudit(task);
                            }}
                            className="text-xs font-medium text-[#647C50] hover:text-[#183D2B] underline cursor-pointer"
                          >
                            Safety Audit
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={!canOperateSupabase || acceptingDonationId === task.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAcceptDelivery(task.id);
                          }}
                          className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {acceptingDonationId === task.id ? 'Accepting...' : 'Accept Delivery'}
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
                mobileAvailableView === 'list' ? 'hidden lg:block' : 'block'
              }`}
            >
              <div className="h-[380px] sm:h-[440px] lg:h-[520px] w-full">
                <React.Suspense fallback={<MapFallback />}>
                  <LeafletMap
                    donations={filteredTasks}
                    selectedDonationId={selectedTaskId || undefined}
                    onSelectDonation={(id) => setSelectedTaskId(id)}
                    centerLat={hasVolunteerLocation ? volunteerLat : undefined}
                    centerLng={hasVolunteerLocation ? volunteerLng : undefined}
                  />
                </React.Suspense>
              </div>
              <p className="text-[11px] text-[#50544C]">
                Select a pin or listing to inspect pickup location. Distances shown are straight-line
                estimates, not driving route distance.
              </p>
            </div>
          </div>
            </>
          )}
        </div>
      )}

      {/* ============================================================
          PAGE 3: MY DELIVERIES (ACTION-FIRST & MOBILE-FRIENDLY)
          ============================================================ */}
      {activeTab === 'active' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              My Deliveries
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Follow step-by-step pickup, safety verification, and handover instructions.
            </p>
          </div>

          {supabaseBlock ?? (myAssignments.length === 0 ? (
            <EmptyState
              variant="volunteer-active"
              compact
              title="No active deliveries"
              description="Browse reserved food batches nearby to accept a delivery."
              actionText="Find Deliveries"
              actionIcon={<Compass className="w-4 h-4" />}
              onAction={() => handleTabSelect('available')}
            />
          ) : (
            <div className="space-y-4">
              {/* Assignment Switcher if multiple active deliveries exist */}
              {myAssignments.length > 1 && (
                <div className="flex items-center gap-1.5 bg-[#E8EDE2] p-1 rounded-lg overflow-x-auto no-scrollbar max-w-full sm:w-fit">
                  {myAssignments.map((run) => {
                    const isCurrent = activeRun?.id === run.id;
                    return (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => {
                          setSelectedActiveRunId(run.id);
                          setShowRouteMap(false);
                        }}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap min-h-[38px] transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-white text-[#183D2B]'
                            : 'text-[#50544C] hover:text-[#252923]'
                        }`}
                      >
                        {run.foodName}
                      </button>
                    );
                  })}
                </div>
              )}

              {activeRun && (() => {
                const effectiveKg = getEffectiveKg(activeRun);
                const stageInfo = getPlainStageInfo(activeRun.status);
                const warningLabel = getSafetyWarningLabel(activeRun);
                const deadlineStr = new Date(activeRun.pickupWindowEnd).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                });
                const hasRouteCoords =
                  hasValidCoords(activeRun.donorLat, activeRun.donorLng) &&
                  hasValidCoords(activeRun.ngoLat, activeRun.ngoLng);
                const straightLineRouteKm = hasRouteCoords
                  ? calculateDistanceKm(
                      activeRun.donorLat,
                      activeRun.donorLng,
                      activeRun.ngoLat!,
                      activeRun.ngoLng!
                    )
                  : null;

                const canCancel = ['assigned', 'arrived_at_donor'].includes(activeRun.status);
                const canFailPickup = activeRun.status === 'arrived_at_donor';
                const canReportIssue =
                  ['picked_up', 'in_transit', 'awaiting_ngo_confirmation', 'delivery_issue'].includes(
                    activeRun.status
                  ) && !activeRun.discrepancyReport;

                const donorDirectionsUrl = buildDirectionsUrl(
                  activeRun.donorLat,
                  activeRun.donorLng,
                  activeRun.donorAddress
                );
                const ngoDirectionsUrl = buildDirectionsUrl(
                  activeRun.ngoLat,
                  activeRun.ngoLng,
                  activeRun.ngoAddress
                );
                const donorContactPhone = isSupabaseMode
                  ? activeContactInfo?.donorContactPhone || activeRun.donorContactPhone
                  : activeRun.donorContactPhone;
                const ngoContactPhone = isSupabaseMode
                  ? activeContactInfo?.ngoContactPhone
                  : activeRun.reservedByNgoId
                    ? userRepository.findById(activeRun.reservedByNgoId)?.phone
                    : undefined;

                return (
                  <div className="bg-white rounded-xl border border-[#E2DFD2] p-4 sm:p-6 space-y-5">
                    {/* Stage Header + Next Permitted Action FIRST */}
                    <div className="bg-[#F7F6F0] border border-[#E2DFD2] rounded-xl p-4 sm:p-5 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-[#647C50]">
                              Current Stage
                            </span>
                            <StatusBadge status={activeRun.status} />
                          </div>
                          <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#183D2B]">
                            {activeRun.foodName}
                          </h2>
                          <p className="text-sm font-medium text-[#183D2B]">{stageInfo.title}</p>
                          <p className="text-xs text-[#50544C]">{stageInfo.description}</p>
                        </div>

                        <div className="shrink-0 w-full sm:w-auto">
                          {renderPrimaryDeliveryAction(activeRun, true)}
                        </div>
                      </div>

                      {activeRun.status === 'awaiting_ngo_confirmation' && (
                        <div className="p-3.5 rounded-lg bg-white border border-[#647C50]/40 text-xs sm:text-sm text-[#183D2B] flex items-start gap-2.5">
                          <Clock className="w-4 h-4 text-[#647C50] shrink-0 mt-0.5" aria-hidden="true" />
                          <div>
                            <p className="font-semibold">Waiting for NGO Receipt Confirmation</p>
                            <p className="text-xs text-[#50544C] mt-0.5">
                              {activeRun.reservedByNgoName || 'The recipient NGO'} must verify the
                              received weight and confirm handover before this delivery is marked
                              completed.
                            </p>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Compact Delivery Stepper */}
                    <div className="pt-1">
                      <DeliveryStepper status={activeRun.status} compact />
                    </div>

                    {/* Safety / Handling Callout */}
                    {warningLabel && (
                      <div className="p-3 rounded-lg bg-[#C77A54]/10 border border-[#C77A54]/30 text-xs text-[#252923] flex items-start gap-2">
                        <AlertTriangle
                          className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <span>{warningLabel}</span>
                      </div>
                    )}

                    {/* 4-Column Parameters Strip (Preserves grid-cols-2 sm:grid-cols-4 compatibility) */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                        <p className="text-[#647C50] font-medium">
                          {activeRun.quantity.pickupConfirmedKg ? 'Confirmed Load' : 'Listed Quantity'}
                        </p>
                        <p className="font-mono font-bold text-sm text-[#183D2B] mt-0.5">
                          {effectiveKg} kg
                        </p>
                        <p className="text-[11px] text-[#50544C]">
                          ~{activeRun.quantity.servingsEstimate} estimated meal portions
                        </p>
                      </div>

                      <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                        <p className="text-[#647C50] font-medium">Pickup Deadline</p>
                        <p className="font-semibold text-sm text-[#183D2B] mt-0.5">
                          By {deadlineStr}
                        </p>
                        <p className="text-[11px] text-[#50544C]">
                          Calculated holding deadline:{' '}
                          {new Date(activeRun.safety.safeConsumeUntil).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>

                      <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                        <p className="text-[#647C50] font-medium">Food Handling</p>
                        <p className="font-semibold text-sm text-[#183D2B] capitalize mt-0.5">
                          {activeRun.safety.storageCondition.replace(/_/g, ' ')}
                        </p>
                        <p className="text-[11px] text-[#50544C]">
                          {CATEGORY_LABELS[activeRun.foodCategory]}
                          {activeRun.safety.temperatureCelsius !== undefined
                            ? ` · ${activeRun.safety.temperatureCelsius}°C recorded`
                            : ''}
                        </p>
                      </div>

                      <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                        <p className="text-[#647C50] font-medium">Estimated Distance</p>
                        <p className="font-mono font-bold text-sm text-[#183D2B] mt-0.5">
                          {straightLineRouteKm !== null
                            ? `~${straightLineRouteKm.toFixed(1)} km`
                            : 'Unavailable'}
                        </p>
                        <p className="text-[11px] text-[#50544C]">Straight-line estimate</p>
                      </div>
                    </div>

                    {/* Pickup & Drop-off Locations with Get Directions & Authorised Calling */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="p-4 rounded-xl bg-[#F7F6F0] border border-[#E2DFD2] space-y-2.5 flex flex-col justify-between">
                        <div className="space-y-1.5">
                          <p className="font-semibold uppercase tracking-wider text-[11px] text-[#647C50]">
                            1. Pickup From Donor
                          </p>
                          <p className="text-sm font-bold text-[#183D2B]">{activeRun.donorName}</p>
                          <p className="text-[#50544C]">{activeRun.donorAddress}</p>
                          {activeRun.specialHandlingNotes && (
                            <p className="p-2 rounded bg-white border border-[#E2DFD2] text-[#252923]">
                              <span className="font-semibold">Pickup note:</span>{' '}
                              {activeRun.specialHandlingNotes}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {donorDirectionsUrl && (
                            <a
                              href={donorDirectionsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5"
                            >
                              <Navigation className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                              <span>Get Directions</span>
                              <ExternalLink className="w-3 h-3 text-[#647C50]" aria-hidden="true" />
                            </a>
                          )}
                          {donorContactPhone && (
                            <a
                              href={`tel:${donorContactPhone}`}
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5"
                            >
                              <Phone className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                              <span>Call Donor</span>
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="p-4 rounded-xl bg-[#F7F6F0] border border-[#E2DFD2] space-y-2.5 flex flex-col justify-between">
                        <div className="space-y-1.5">
                          <p className="font-semibold uppercase tracking-wider text-[11px] text-[#647C50]">
                            2. Deliver To NGO
                          </p>
                          <p className="text-sm font-bold text-[#183D2B]">
                            {activeRun.reservedByNgoName || 'Confirmed Recipient NGO'}
                          </p>
                          <p className="text-[#50544C]">
                            {activeRun.ngoAddress || 'Confirmed NGO kitchen address'}
                          </p>
                          <p className="p-2 rounded bg-white border border-[#E2DFD2] text-[#252923]">
                            <span className="font-semibold">Handling &amp; safety:</span>{' '}
                            {getHandlingSummary(activeRun)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {ngoDirectionsUrl && (
                            <a
                              href={ngoDirectionsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5"
                            >
                              <Navigation className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                              <span>Get Directions</span>
                              <ExternalLink className="w-3 h-3 text-[#647C50]" aria-hidden="true" />
                            </a>
                          )}
                          {ngoContactPhone && (
                            <a
                              href={`tel:${ngoContactPhone}`}
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5"
                            >
                              <Phone className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                              <span>Call NGO</span>
                            </a>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Single Lazy Route Map (Only when requested) */}
                    {hasRouteCoords && (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setShowRouteMap((prev) => !prev)}
                            className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <MapPin className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{showRouteMap ? 'Hide Route Map' : 'Show Route Map'}</span>
                          </button>
                          <span className="text-[11px] text-[#50544C]">
                            Status-based route overview (simulated stage position, not live GPS tracking)
                          </span>
                        </div>

                        {showRouteMap && (
                          <div className="rounded-xl border border-[#E2DFD2] overflow-hidden">
                            <React.Suspense fallback={<MapFallback />}>
                              <DeliveryRouteMap
                                donorLat={activeRun.donorLat}
                                donorLng={activeRun.donorLng}
                                donorName={activeRun.donorName}
                                ngoLat={activeRun.ngoLat}
                                ngoLng={activeRun.ngoLng}
                                ngoName={activeRun.reservedByNgoName || 'Recipient NGO'}
                                status={activeRun.status}
                                className="h-[260px] sm:h-[300px]"
                              />
                            </React.Suspense>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Issue Notice if already reported */}
                    {activeRun.discrepancyReport && (
                      <div className="p-3.5 rounded-lg bg-[#C77A54]/10 border border-[#C77A54]/30 text-xs text-[#252923] flex items-start gap-2">
                        <ShieldAlert
                          className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="font-semibold text-[#183D2B]">
                            Issue Reported ({activeRun.discrepancyReport.issueType.replace(/_/g, ' ')})
                          </p>
                          <p className="mt-0.5 text-[#50544C]">{activeRun.discrepancyReport.details}</p>
                        </div>
                      </div>
                    )}

                    {/* Secondary Actions Row (Strictly gated by LifecycleManager) */}
                    <div className="pt-4 border-t border-[#E2DFD2] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => setInspectDonation(activeRun)}
                          className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg cursor-pointer"
                        >
                          View Details
                        </button>
                        <button
                          type="button"
                          onClick={() => onViewSafetyAudit(activeRun)}
                          className="text-xs font-medium text-[#647C50] hover:text-[#183D2B] underline cursor-pointer"
                        >
                          Safety Audit
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        {canFailPickup && (
                          <button
                            type="button"
                            onClick={() => handleOpenFailedPickupModal(activeRun)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#C77A54] bg-[#F7F6F0] border border-[#C77A54]/40 hover:bg-[#C77A54]/10 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Report Failed Pickup</span>
                          </button>
                        )}

                        {canReportIssue && (
                          <button
                            type="button"
                            onClick={() => handleOpenIssueModal(activeRun)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#C77A54] bg-[#F7F6F0] border border-[#C77A54]/40 hover:bg-[#C77A54]/10 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Report Issue</span>
                          </button>
                        )}

                        {canCancel && (
                          <button
                            type="button"
                            onClick={() => handleOpenCancelModal(activeRun)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Cancel Delivery</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}

      {/* ============================================================
          PAGE 4: DELIVERY HISTORY (DESKTOP TABLE + MOBILE LIST)
          ============================================================ */}
      {activeTab === 'history' && (
        <div className="space-y-5 tab-pane-transition">
          <div className="pb-5 border-b border-[#E2DFD2]">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Delivery History
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">
              Completed deliveries verified by NGOs and past handover outcomes.
            </p>
          </div>

          {supabaseBlock ?? (
          <div className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
            {deliveryHistory.length === 0 ? (
              <EmptyState
                variant="volunteer-history"
                compact
                title="No delivery history yet"
                description="Completed deliveries and verified handover receipts will appear here."
                actionText="Find Deliveries"
                actionIcon={<ArrowRight className="w-4 h-4" />}
                onAction={() => handleTabSelect('available')}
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
                        <th className="py-3 px-4">Delivered Quantity</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-5 text-right">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2DFD2] text-[#252923]">
                      {deliveryHistory.map((item) => {
                        const deliveredKg = getEffectiveKg(item);
                        return (
                          <tr key={item.id} className="hover:bg-[#F7F6F0]/50 transition-colors">
                            <td className="py-4 px-5">
                              <p className="font-semibold text-[#183D2B]">{item.foodName}</p>
                              <p className="text-xs text-[#50544C]">
                                {item.donorName} → {item.reservedByNgoName || 'Recipient NGO'}
                              </p>
                            </td>
                            <td className="py-4 px-4 text-xs text-[#50544C] whitespace-nowrap">
                              {formatIndianDate(item.updatedAt || item.createdAt)}
                            </td>
                            <td className="py-4 px-4 font-mono font-bold text-[#183D2B] whitespace-nowrap">
                              {deliveredKg} kg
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
                  {deliveryHistory.map((item) => {
                    const deliveredKg = getEffectiveKg(item);
                    return (
                      <div key={item.id} className="p-4 space-y-2 bg-white">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="font-semibold text-sm text-[#183D2B] leading-snug">
                              {item.foodName}
                            </h3>
                            <p className="text-xs text-[#50544C] mt-0.5">
                              <span className="font-mono font-semibold text-[#252923]">
                                {deliveredKg} kg
                              </span>
                              {' · '}
                              {formatIndianDate(item.updatedAt || item.createdAt)}
                            </p>
                          </div>
                          <StatusBadge status={item.status} />
                        </div>

                        <div>
                          <button
                            type="button"
                            onClick={() => setInspectDonation(item)}
                            className="min-h-[44px] sm:min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg cursor-pointer"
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
          MODALS (NO RAW INTERNAL DONATION IDs EXPOSED IN NORMAL VIEWS)
          ============================================================ */}

      {/* INSPECT DETAILS MODAL */}
      {inspectDonation && (
        <AccessibleModal
          isOpen={Boolean(inspectDonation)}
          onClose={() => setInspectDonation(null)}
          aria-labelledby="vol-inspect-title"
        >
          <div className="bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-xs font-medium text-[#647C50]">
                  {inspectDonation.donorName} →{' '}
                  {inspectDonation.reservedByNgoName || 'Recipient NGO'}
                </p>
                <h3
                  id="vol-inspect-title"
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
                    estimated meal portions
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
                  <p className="text-[11px] text-[#50544C]">
                    Calculated holding deadline:{' '}
                    {new Date(inspectDonation.safety.safeConsumeUntil).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
              </div>

              {inspectDonation.description && (
                <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                  <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                    Description &amp; Ingredients
                  </p>
                  <p className="text-[#252923] leading-relaxed">{inspectDonation.description}</p>
                </div>
              )}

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
                  <p className="text-[#647C50]">Packaging</p>
                  <p className="font-medium text-[#252923] capitalize">
                    {inspectDonation.safety.packagingCondition?.replace(/_/g, ' ') ||
                      'Standard food-safe container'}
                  </p>
                </div>
              </div>

              {inspectDonation.safety.handlingGuidance &&
                inspectDonation.safety.handlingGuidance.length > 0 && (
                  <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                    <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                      Handling Requirements
                    </p>
                    <p className="text-[#252923]">
                      {inspectDonation.safety.handlingGuidance.join(' · ')}
                    </p>
                  </div>
                )}

              <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1.5">
                <div>
                  <p className="text-[#647C50]">Pickup Address</p>
                  <p className="font-medium text-[#252923]">
                    {inspectDonation.donorName} · {inspectDonation.donorAddress}
                  </p>
                </div>
                <div>
                  <p className="text-[#647C50]">Drop-off Address</p>
                  <p className="font-medium text-[#252923]">
                    {inspectDonation.reservedByNgoName || 'Recipient NGO'}
                    {inspectDonation.ngoAddress ? ` · ${inspectDonation.ngoAddress}` : ''}
                  </p>
                </div>
              </div>

              {inspectDonation.impactReceipt && (
                <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                  <p className="text-[#647C50] font-semibold uppercase tracking-wider text-[11px]">
                    Delivery Record
                  </p>
                  <p className="text-[#252923]">
                    Delivered to {inspectDonation.impactReceipt.ngoName} (
                    {inspectDonation.impactReceipt.deliveredKg} kg verified)
                  </p>
                </div>
              )}

              {inspectDonation.discrepancyReport && (
                <div className="pt-2.5 border-t border-[#E2DFD2] space-y-1">
                  <p className="text-[#C77A54] font-semibold uppercase tracking-wider text-[11px]">
                    Reported Issue
                  </p>
                  <p className="text-[#252923] capitalize">
                    {inspectDonation.discrepancyReport.issueType.replace(/_/g, ' ')}:{' '}
                    {inspectDonation.discrepancyReport.details}
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const target = inspectDonation;
                    setInspectDonation(null);
                    onViewSafetyAudit(target);
                  }}
                  className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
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

              <div className="flex items-center gap-2 ml-auto">
                {(inspectDonation.status === 'reserved' ||
                  inspectDonation.status === 'volunteer_cancelled') &&
                  (!inspectDonation.assignedVolunteerId ||
                    inspectDonation.status === 'volunteer_cancelled') && (
                    <button
                      type="button"
                      disabled={!canOperateSupabase || acceptingDonationId === inspectDonation.id}
                      onClick={() => handleAcceptDelivery(inspectDonation.id)}
                      className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {acceptingDonationId === inspectDonation.id ? 'Accepting...' : 'Accept Delivery'}
                    </button>
                  )}

                <button
                  type="button"
                  onClick={() => setInspectDonation(null)}
                  className="min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* SHARED FOOD DELIVERY RECEIPT MODAL */}
      <DeliveryReceiptModal
        donation={receiptDonation}
        onClose={() => setReceiptDonation(null)}
      />

      {/* PICKUP VERIFICATION MODAL (NO PREFILLED ASSUMPTIONS) */}
      {pickupModalDonation && (
        <AccessibleModal
          isOpen={Boolean(pickupModalDonation)}
          onClose={() => setPickupModalDonation(null)}
          aria-labelledby="vol-pickup-title"
        >
          <form
            onSubmit={handleConfirmPickupSubmit}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#647C50]">
                  Pickup Safety &amp; Weight Check
                </p>
                <h3
                  id="vol-pickup-title"
                  className="font-editorial text-xl font-bold text-[#183D2B]"
                >
                  Verify &amp; Confirm Pickup
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPickupModalDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-white p-3.5 rounded-lg border border-[#E2DFD2] text-xs space-y-1">
              <p className="font-semibold text-[#183D2B]">{pickupModalDonation.foodName}</p>
              <p className="text-[#50544C]">
                Donor listed estimate:{' '}
                <span className="font-mono font-semibold text-[#252923]">
                  {pickupModalDonation.quantity.measuredKg ||
                    pickupModalDonation.quantity.donorEstimatedKg}{' '}
                  kg
                </span>
              </p>
              <p className="text-[#50544C] capitalize">
                Handling: {getHandlingSummary(pickupModalDonation)}
              </p>
            </div>

            <div className="space-y-3 text-xs">
              {pickupError && (
                <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {pickupError}
                </div>
              )}
              <div>
                <label
                  htmlFor="vol-pickup-kg"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  Verified Loaded Weight (kg) *
                </label>
                <input
                  id="vol-pickup-kg"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="1000"
                  required
                  placeholder="Enter measured or verified weight in kg"
                  value={verifiedWeightInput}
                  onChange={(e) => setVerifiedWeightInput(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-sm font-mono text-[#252923]"
                />
              </div>

              <div>
                <label
                  htmlFor="vol-pickup-temp"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  {requiresPickupTemperatureCheck(pickupModalDonation)
                    ? 'Pickup Temperature Check (°C) *'
                    : 'Optional Temperature Check (°C)'}
                </label>
                <input
                  id="vol-pickup-temp"
                  type="number"
                  step="0.1"
                  required={requiresPickupTemperatureCheck(pickupModalDonation)}
                  placeholder={
                    requiresPickupTemperatureCheck(pickupModalDonation)
                      ? 'Required thermometer reading (°C)'
                      : 'Record thermometer reading if checked'
                  }
                  value={pickupTempInput}
                  onChange={(e) => setPickupTempInput(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-sm font-mono text-[#252923]"
                />
                <p className="text-[11px] text-[#50544C] mt-1">
                  {requiresPickupTemperatureCheck(pickupModalDonation)
                    ? `Required for ${CATEGORY_LABELS[pickupModalDonation.foodCategory].toLowerCase()}. Report a failed pickup if food fails safety holding conditions.`
                    : `Optional for ${CATEGORY_LABELS[pickupModalDonation.foodCategory].toLowerCase()} stored under ${pickupModalDonation.safety.storageCondition.replace(/_/g, ' ')} conditions.`}
                </p>
              </div>

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-white border border-[#E2DFD2] cursor-pointer">
                <input
                  type="checkbox"
                  checked={containerSealConfirmed}
                  onChange={(e) => setContainerSealConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-[#E2DFD2] text-[#183D2B]"
                />
                <span className="text-xs text-[#252923] leading-relaxed">
                  I have visually verified sealed food-grade packaging, allergen labels, and
                  appropriate transit containment before loading. *
                </span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPickupModalDonation(null)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmittingPickup}
                className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {isSubmittingPickup ? 'Confirming...' : 'Confirm Food Picked Up'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* CONFIRM ARRIVAL AT NGO MODAL */}
      {arrivalNgoModalDonation && (
        <AccessibleModal
          isOpen={Boolean(arrivalNgoModalDonation)}
          onClose={() => setArrivalNgoModalDonation(null)}
          aria-labelledby="vol-ngo-arrival-title"
        >
          <form
            onSubmit={handleConfirmArrivalAtNgoSubmit}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#647C50]">
                  Handover Submission
                </p>
                <h3
                  id="vol-ngo-arrival-title"
                  className="font-editorial text-xl font-bold text-[#183D2B]"
                >
                  Confirm Arrival at NGO
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setArrivalNgoModalDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-white p-3.5 rounded-lg border border-[#E2DFD2] text-xs space-y-1">
              <p className="font-semibold text-[#183D2B]">{arrivalNgoModalDonation.foodName}</p>
              <p className="text-[#50544C]">
                Delivering to{' '}
                <span className="font-semibold text-[#252923]">
                  {arrivalNgoModalDonation.reservedByNgoName || 'Recipient NGO'}
                </span>
              </p>
              <p className="text-[#647C50] pt-1">
                Submitting arrival notifies the NGO receiving supervisor to verify weight and confirm
                receipt.
              </p>
            </div>

            {arrivalNgoError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                {arrivalNgoError}
              </div>
            )}

            <div>
              <label
                htmlFor="vol-ngo-notes"
                className="block text-xs font-semibold text-[#183D2B] mb-1"
              >
                Optional Handover Note
              </label>
              <textarea
                id="vol-ngo-notes"
                rows={2}
                placeholder="Example: Handed over to kitchen supervisor at Gate 2"
                value={arrivalNotesInput}
                onChange={(e) => setArrivalNotesInput(e.target.value)}
                className="w-full px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setArrivalNgoModalDonation(null)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmittingArrivalNgo}
                className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {isSubmittingArrivalNgo ? 'Submitting...' : 'Submit Arrival for Verification'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* CANCEL DELIVERY MODAL */}
      {cancelModalDonation && (
        <AccessibleModal
          isOpen={Boolean(cancelModalDonation)}
          onClose={() => setCancelModalDonation(null)}
          aria-labelledby="vol-cancel-title"
        >
          <form
            onSubmit={handleCancelDeliverySubmit}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-red-700">
                  Release Delivery Assignment
                </p>
                <h3
                  id="vol-cancel-title"
                  className="font-editorial text-xl font-bold text-[#183D2B]"
                >
                  Cancel Delivery
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCancelModalDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-[#50544C]">
              Cancelling returns <strong className="text-[#183D2B]">{cancelModalDonation.foodName}</strong>{' '}
              to available deliveries so another volunteer can complete the pickup.
            </p>

            {cancelError && (
              <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                {cancelError}
              </div>
            )}

            <div>
              <label
                htmlFor="vol-cancel-reason"
                className="block text-xs font-semibold text-[#183D2B] mb-1"
              >
                Reason for Cancellation *
              </label>
              <select
                id="vol-cancel-reason"
                required
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="w-full min-h-[42px] px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
              >
                <option value="">Select a reason...</option>
                <option value="Vehicle breakdown or transport delay">
                  Vehicle breakdown or transport delay
                </option>
                <option value="Heavy traffic blocking timely pickup">
                  Heavy traffic blocking timely pickup
                </option>
                <option value="Personal schedule emergency">Personal schedule emergency</option>
                <option value="Cargo volume exceeds transport capacity">
                  Cargo volume exceeds transport capacity
                </option>
              </select>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCancelModalDonation(null)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
              >
                Keep Delivery
              </button>
              <button
                type="submit"
                disabled={isSubmittingCancel}
                className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {isSubmittingCancel ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* FAILED PICKUP MODAL (ONLY PERMITTED AT ARRIVED_AT_DONOR) */}
      {failedModalDonation && (
        <AccessibleModal
          isOpen={Boolean(failedModalDonation)}
          onClose={() => setFailedModalDonation(null)}
          aria-labelledby="vol-failed-title"
        >
          <form
            onSubmit={handleFailedPickupSubmit}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#C77A54]">
                  Pickup Exception
                </p>
                <h3
                  id="vol-failed-title"
                  className="font-editorial text-xl font-bold text-[#183D2B]"
                >
                  Report Failed Pickup
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setFailedModalDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {failedError && (
                <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {failedError}
                </div>
              )}
              <div>
                <label
                  htmlFor="vol-failed-reason"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  What prevented pickup? *
                </label>
                <select
                  id="vol-failed-reason"
                  required
                  value={failedReason}
                  onChange={(e) => setFailedReason(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
                >
                  <option value="">Select reason...</option>
                  <option value="Donor kitchen closed or unreachable">
                    Donor kitchen closed or unreachable
                  </option>
                  <option value="Food spoiled or unsafe temperature at donor">
                    Food spoiled or unsafe temperature at donor
                  </option>
                  <option value="Packaging damaged or unsealed">
                    Packaging damaged or unsealed
                  </option>
                  <option value="Batch already collected or unavailable">
                    Batch already collected or unavailable
                  </option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="vol-failed-details"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  Additional Details
                </label>
                <textarea
                  id="vol-failed-details"
                  rows={2}
                  placeholder="Optional observation for safety log"
                  value={failedDetails}
                  onChange={(e) => setFailedDetails(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setFailedModalDonation(null)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
              >
                Back
              </button>
              <button
                type="submit"
                disabled={isSubmittingFailed}
                className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-[#C77A54] hover:bg-[#b56c47] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {isSubmittingFailed ? 'Submitting...' : 'Submit Failed Pickup'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* REPORT DELIVERY ISSUE MODAL */}
      {issueModalDonation && (
        <AccessibleModal
          isOpen={Boolean(issueModalDonation)}
          onClose={() => setIssueModalDonation(null)}
          aria-labelledby="vol-issue-title"
        >
          <form
            onSubmit={handleReportIssueSubmit}
            className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-start justify-between border-b border-[#E2DFD2] pb-3">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#C77A54]">
                  Delivery Discrepancy Report
                </p>
                <h3
                  id="vol-issue-title"
                  className="font-editorial text-xl font-bold text-[#183D2B]"
                >
                  Report Issue
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIssueModalDonation(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {issueError && (
                <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {issueError}
                </div>
              )}
              <div>
                <label
                  htmlFor="vol-issue-type"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  Issue Type *
                </label>
                <select
                  id="vol-issue-type"
                  required
                  value={issueType}
                  onChange={(e) => setIssueType(e.target.value as DiscrepancyIssueType | '')}
                  className="w-full min-h-[42px] px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
                >
                  <option value="">Select issue type...</option>
                  <option value="facility_closed">Recipient NGO facility closed / unreachable</option>
                  <option value="safety_temp_breach">Temperature holding breach in transit</option>
                  <option value="packaging_breach">Container damaged or seal broken</option>
                  <option value="damaged_food">Food damaged during transit</option>
                  <option value="quantity_mismatch">Quantity mismatch noticed</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="vol-issue-details"
                  className="block font-semibold text-[#183D2B] mb-1"
                >
                  Details *
                </label>
                <textarea
                  id="vol-issue-details"
                  rows={3}
                  required
                  placeholder="Describe the issue clearly for food safety and coordinator review"
                  value={issueDetails}
                  onChange={(e) => setIssueDetails(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#E2DFD2] rounded-lg text-xs text-[#252923]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setIssueModalDonation(null)}
                className="min-h-[40px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmittingIssue}
                className="min-h-[44px] sm:min-h-[40px] px-5 py-2 text-xs font-semibold text-white bg-[#C77A54] hover:bg-[#b56c47] rounded-lg cursor-pointer disabled:opacity-60"
              >
                {isSubmittingIssue ? 'Submitting...' : 'Submit Issue Report'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </div>
  );
};
