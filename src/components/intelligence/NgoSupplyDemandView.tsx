import React, { useEffect, useRef, useState } from 'react';
import {
  AnalyticsTimeRange,
  FoodCategory,
  NgoDemandRequest,
  UserProfile,
} from '../../types';
import {
  analyticsService,
  formatKg,
  isDemoDemandRecord,
  MEAL_PORTION_KG,
} from '../../services/analyticsService';
import { demandRepository } from '../../repositories';
import { getBackendProviderAsync } from '../../backend';
import { resolveBackendMode } from '../../backend/config';
import { storageAdapter } from '../../services/storageAdapter';
import { AccessibleModal } from '../common/AccessibleModal';
import { EmptyState } from '../common/EmptyState';
import { formatIndianDate } from '../../utils/receiptFormat';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Edit3,
  HeartHandshake,
  Lightbulb,
  Plus,
  X,
  XCircle,
} from 'lucide-react';

interface NgoSupplyDemandViewProps {
  user: UserProfile;
  onNavigate: (view: string) => void;
  onShowToast?: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

const CATEGORY_LABELS: Record<FoodCategory, string> = {
  prepared_meals: 'Prepared Cooked Meals',
  bakery_grains: 'Bakery & Grains',
  fresh_produce: 'Fresh Produce',
  dairy_chilled: 'Dairy & Chilled',
  packaged_dry: 'Packaged Dry Food',
};

const HISTORICAL_RANGES: { id: AnalyticsTimeRange; label: string }[] = [
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
  { id: 'all', label: 'All time' },
];

export const NgoSupplyDemandView: React.FC<NgoSupplyDemandViewProps> = ({
  user,
  onNavigate,
  onShowToast,
}) => {
  const [dataOrigin, setDataOrigin] = useState<'all' | 'user_created' | 'curated_demo'>('all');
  const [historyRange, setHistoryRange] = useState<AnalyticsTimeRange>('30d');
  const [, setTick] = useState(0);

  // Create / Edit Request Modal state (blank defaults on create)
  const [showRequestModal, setShowRequestModal] = useState(false);
  const [editingRequest, setEditingRequest] = useState<NgoDemandRequest | null>(null);
  const [requestCategory, setRequestCategory] = useState<FoodCategory>('prepared_meals');
  const [requestDailyKg, setRequestDailyKg] = useState('');
  const [requestUrgency, setRequestUrgency] = useState<'high' | 'medium' | 'normal' | ''>('');
  const [requestRequiredDate, setRequestRequiredDate] = useState('');
  const [requestNotes, setRequestNotes] = useState('');
  const [requestError, setRequestError] = useState<string | null>(null);
  const [isSavingRequest, setIsSavingRequest] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  // Supabase async demand requests state (strictly scoped to signed-in NGO)
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [remoteRequests, setRemoteRequests] = useState<NgoDemandRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState<boolean>(isSupabaseMode);
  const [loadRequestsError, setLoadRequestsError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);
  const prevNgoIdRef = useRef<string | null>(null);
  const createRequestIdRef = useRef<string>('');

  const getLocalTodayYmd = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const nextCreateRequestId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `dem_req_${crypto.randomUUID()}`
      : `dem_req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  useEffect(() => {
    if (isSupabaseMode) return;
    return storageAdapter.subscribe(() => setTick((t) => t + 1));
  }, [isSupabaseMode]);

  useEffect(() => {
    if (!isSupabaseMode) return;
    const isNgoSwitch = prevNgoIdRef.current !== user.id;
    prevNgoIdRef.current = user.id;

    if (isNgoSwitch) {
      setRemoteRequests([]);
      setLoadRequestsError(null);
      setShowRequestModal(false);
      setEditingRequest(null);
      setLoadingRequests(true);
    }

    if (!user.id || user.role !== 'ngo') {
      setLoadingRequests(false);
      return;
    }

    const seq = ++loadSeqRef.current;
    void getBackendProviderAsync()
      .then((provider) => provider.demands.findByNgoId(user.id))
      .then((rows) => {
        if (loadSeqRef.current !== seq) return;
        setRemoteRequests(
          rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        );
        setLoadRequestsError(null);
      })
      .catch((err) => {
        if (loadSeqRef.current !== seq) return;
        setLoadRequestsError(
          err instanceof Error ? err.message : 'Unable to load food demand requests.'
        );
        setRemoteRequests([]);
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoadingRequests(false);
        }
      });
  }, [isSupabaseMode, user.id, user.role, reloadNonce]);

  const authScope = analyticsService.resolveAuthorizedFilter('ngo', user, {
    origin: dataOrigin,
    timeRange: historyRange,
  });

  if (!authScope.authorized) {
    return null;
  }

  const ngoId = user.id;
  const ngoName = user.organizationName || user.fullName;
  const canOperateSupabase = !isSupabaseMode || Boolean(user.verified);

  const notify = (msg: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    if (onShowToast) onShowToast(msg, type);
  };

  const handleOpenCreateModal = () => {
    if (isSupabaseMode && !canOperateSupabase) {
      notify('Administrator verification is required before posting food requests.', 'error');
      return;
    }
    setEditingRequest(null);
    createRequestIdRef.current = nextCreateRequestId();
    setRequestCategory('prepared_meals');
    setRequestDailyKg('');
    setRequestUrgency('');
    setRequestRequiredDate(getLocalTodayYmd());
    setRequestNotes('');
    setRequestError(null);
    setShowRequestModal(true);
  };

  const handleOpenEditModal = (req: NgoDemandRequest) => {
    if (isSupabaseMode && !canOperateSupabase) {
      notify('Administrator verification is required before editing food requests.', 'error');
      return;
    }
    setEditingRequest(req);
    setRequestCategory(req.category);
    setRequestDailyKg(String(req.requestedDailyKg));
    setRequestUrgency(req.urgency);
    const d = req.requiredByDate ? new Date(req.requiredByDate) : new Date();
    setRequestRequiredDate(
      !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)
    );
    setRequestNotes(req.notes || '');
    setRequestError(null);
    setShowRequestModal(true);
  };

  const handleSaveRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingRequest) return;
    const qtyNum = Number(requestDailyKg);
    if (!requestDailyKg.trim() || Number.isNaN(qtyNum) || qtyNum <= 0 || qtyNum > 1000) {
      setRequestError('Enter a daily food quantity between 0.01 and 1000 kg.');
      return;
    }
    if (!requestUrgency) {
      setRequestError('Select an urgency level for this request.');
      return;
    }
    if (!requestRequiredDate || requestRequiredDate < getLocalTodayYmd()) {
      setRequestError('Required by date cannot be in the past.');
      return;
    }

    const requiredByIso = new Date(`${requestRequiredDate}T23:59:59`).toISOString();

    if (isSupabaseMode) {
      if (!canOperateSupabase) {
        setRequestError('Account verification pending: NGO verification is required.');
        return;
      }
      if (!editingRequest && !createRequestIdRef.current) {
        createRequestIdRef.current = nextCreateRequestId();
      }
      setIsSavingRequest(true);
      setRequestError(null);
      try {
        const provider = await getBackendProviderAsync();
        if (editingRequest) {
          const res = await provider.demands.updateAuthorized(
            editingRequest.id,
            {
              category: requestCategory,
              requestedDailyKg: qtyNum,
              servingsTarget: Math.round(qtyNum / MEAL_PORTION_KG),
              urgency: requestUrgency,
              requiredByDate: requiredByIso,
              notes: requestNotes.trim() || 'Daily meal service requirement',
            },
            { id: ngoId, role: user.role }
          );
          if (!res.success) {
            setRequestError(res.error || 'Could not update request.');
            return;
          }
          notify('Food request updated.', 'success');
        } else {
          const newDemand: NgoDemandRequest = {
            id: `dem_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            origin: 'user_created',
            ngoId,
            ngoName,
            category: requestCategory,
            requestedDailyKg: qtyNum,
            servingsTarget: Math.round(qtyNum / MEAL_PORTION_KG),
            requiredByDate: requiredByIso,
            urgency: requestUrgency,
            status: 'active',
            fulfilledKg: 0,
            notes: requestNotes.trim() || 'Daily meal service requirement',
            clientRequestId: createRequestIdRef.current,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const res = await provider.demands.createAuthorized(newDemand, {
            id: ngoId,
            role: user.role,
          });
          if (!res.success) {
            setRequestError(res.error || 'Could not save food request.');
            return;
          }
          createRequestIdRef.current = '';
          notify('Food request added to Supply & Demand.', 'success');
        }
        setShowRequestModal(false);
        setEditingRequest(null);
        setReloadNonce((n) => n + 1);
      } catch (err) {
        setRequestError(
          err instanceof Error ? err.message : 'Unable to save request to FoodBridge servers.'
        );
      } finally {
        setIsSavingRequest(false);
      }
      return;
    }

    if (editingRequest) {
      const res = demandRepository.updateAuthorized(
        editingRequest.id,
        {
          category: requestCategory,
          requestedDailyKg: qtyNum,
          servingsTarget: Math.round(qtyNum / MEAL_PORTION_KG),
          urgency: requestUrgency,
          requiredByDate: requiredByIso,
          notes: requestNotes.trim() || 'Daily meal service requirement',
        },
        { id: ngoId, role: user.role }
      );
      if (!res.success) {
        setRequestError(res.error || 'Could not update request.');
        return;
      }
      notify('Food request updated.', 'success');
    } else {
      const newDemand: NgoDemandRequest = {
        id: `dem_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        origin: 'user_created',
        ngoId,
        ngoName,
        category: requestCategory,
        requestedDailyKg: qtyNum,
        servingsTarget: Math.round(qtyNum / MEAL_PORTION_KG),
        requiredByDate: requiredByIso,
        urgency: requestUrgency,
        status: 'active',
        fulfilledKg: 0,
        notes: requestNotes.trim() || 'Daily meal service requirement',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const res = demandRepository.createAuthorized(newDemand, { id: ngoId, role: user.role });
      if (!res.success) {
        setRequestError(res.error || 'Could not save food request.');
        return;
      }
      notify('Food request added to Supply & Demand.', 'success');
    }

    setShowRequestModal(false);
    setEditingRequest(null);
  };

  const handleCancelRequest = async (req: NgoDemandRequest) => {
    if (isSupabaseMode) {
      if (!canOperateSupabase || cancellingId) return;
      setCancellingId(req.id);
      try {
        const provider = await getBackendProviderAsync();
        const res = await provider.demands.cancelAuthorized(req.id, { id: ngoId, role: user.role });
        if (res.success) {
          notify(`Cancelled request for ${CATEGORY_LABELS[req.category]}.`, 'info');
          setReloadNonce((n) => n + 1);
        } else {
          notify(res.error || 'Unable to cancel request.', 'error');
        }
      } catch (err) {
        notify(
          err instanceof Error ? err.message : 'Unable to reach servers to cancel request.',
          'error'
        );
      } finally {
        setCancellingId(null);
      }
      return;
    }

    const res = demandRepository.cancelAuthorized(req.id, { id: ngoId, role: user.role });
    if (res.success) {
      notify(`Cancelled request for ${CATEGORY_LABELS[req.category]}.`, 'info');
    } else {
      notify(res.error || 'Unable to cancel request.', 'error');
    }
  };

  const requestModalElement = showRequestModal ? (
    <AccessibleModal
      isOpen={showRequestModal}
      onClose={() => {
        if (!isSavingRequest) setShowRequestModal(false);
      }}
      aria-labelledby="sd-request-food-title"
    >
      <form
        onSubmit={handleSaveRequest}
        className="bg-[#F7F6F0] rounded-xl max-w-md w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4"
      >
        <div className="flex items-center justify-between border-b border-[#E2DFD2] pb-3">
          <div className="flex items-center gap-2 text-[#183D2B]">
            <HeartHandshake className="w-5 h-5 text-[#C77A54] shrink-0" aria-hidden="true" />
            <h3 id="sd-request-food-title" className="font-editorial text-lg sm:text-xl font-bold">
              {editingRequest ? 'Edit Food Request' : 'Request Food'}
            </h3>
          </div>
          <button
            type="button"
            disabled={isSavingRequest}
            onClick={() => setShowRequestModal(false)}
            aria-label="Close request dialog"
            className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded cursor-pointer disabled:opacity-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-xs text-[#50544C]">
          Set a daily food requirement for {ngoName}. Requests track kitchen needs separately from reservations.
        </p>

        {requestError && (
          <div role="alert" className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
            {requestError}
          </div>
        )}

        <div className="space-y-3 bg-white p-4 rounded-lg border border-[#E2DFD2] text-xs">
          <div>
            <label htmlFor="sd-req-category" className="block font-semibold text-[#252923] mb-1">
              Food Category Needed *
            </label>
            <select
              id="sd-req-category"
              value={requestCategory}
              onChange={(e) => setRequestCategory(e.target.value as FoodCategory)}
              className="w-full min-h-[40px] px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
            >
              <option value="prepared_meals">Prepared Cooked Meals</option>
              <option value="bakery_grains">Bakery &amp; Grains</option>
              <option value="fresh_produce">Fresh Produce</option>
              <option value="dairy_chilled">Dairy &amp; Chilled</option>
              <option value="packaged_dry">Packaged Dry Food</option>
            </select>
          </div>

          <div>
            <label htmlFor="sd-req-qty" className="block font-semibold text-[#252923] mb-1">
              Daily Target Quantity (kg) *
            </label>
            <input
              id="sd-req-qty"
              type="number"
              min="0.01"
              max="1000"
              step="0.01"
              placeholder="Enter daily quantity in kg"
              value={requestDailyKg}
              onChange={(e) => {
                setRequestDailyKg(e.target.value);
                if (requestError) setRequestError(null);
              }}
              className="w-full min-h-[40px] px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg font-mono font-bold"
            />
            {Number(requestDailyKg) > 0 && (
              <p className="text-[11px] text-[#647C50] mt-1">
                ~{Math.round(Number(requestDailyKg) / MEAL_PORTION_KG)} estimated meal portions/day
              </p>
            )}
          </div>

          <div>
            <label htmlFor="sd-req-urgency" className="block font-semibold text-[#252923] mb-1">
              Urgency Level *
            </label>
            <select
              id="sd-req-urgency"
              value={requestUrgency}
              onChange={(e) => {
                setRequestUrgency(e.target.value as 'high' | 'medium' | 'normal' | '');
                if (requestError) setRequestError(null);
              }}
              className="w-full min-h-[40px] px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
            >
              <option value="">Select urgency</option>
              <option value="high">High (Immediate shortage)</option>
              <option value="medium">Medium (Planned meal service)</option>
              <option value="normal">Normal (Regular buffer)</option>
            </select>
          </div>

          <div>
            <label htmlFor="sd-req-date" className="block font-semibold text-[#252923] mb-1">
              Required By Date *
            </label>
            <input
              id="sd-req-date"
              type="date"
              required
              value={requestRequiredDate}
              onChange={(e) => setRequestRequiredDate(e.target.value)}
              className="w-full min-h-[40px] px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
            />
          </div>

          <div>
            <label htmlFor="sd-req-notes" className="block font-semibold text-[#252923] mb-1">
              Notes (Optional)
            </label>
            <textarea
              id="sd-req-notes"
              rows={2}
              placeholder="e.g. Vegetarian meals needed for lunch service"
              value={requestNotes}
              onChange={(e) => setRequestNotes(e.target.value)}
              className="w-full px-3 py-2 text-base sm:text-xs bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg"
            />
          </div>
        </div>

        <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2 border-t border-[#E2DFD2]">
          <button
            type="button"
            disabled={isSavingRequest}
            onClick={() => setShowRequestModal(false)}
            className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] rounded-lg cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSavingRequest}
            className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer disabled:opacity-60"
          >
            {isSavingRequest
              ? editingRequest
                ? 'Saving...'
                : 'Posting...'
              : editingRequest
              ? 'Save Changes'
              : 'Post Request'}
          </button>
        </div>
      </form>
    </AccessibleModal>
  ) : null;

  if (isSupabaseMode) {
    const supabaseOpenRequests = remoteRequests.filter(
      (r) => r.status !== 'cancelled' && r.status !== 'expired'
    );
    const totalRequestedKg = supabaseOpenRequests.reduce(
      (acc, r) => acc + Number(r.requestedDailyKg || 0),
      0
    );

    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
          <div className="space-y-1">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Supply &amp; Demand
            </h1>
            <p className="text-sm text-[#50544C]">Manage your kitchen&apos;s food requirements.</p>
          </div>
          <button
            type="button"
            disabled={!canOperateSupabase}
            onClick={handleOpenCreateModal}
            title={
              !canOperateSupabase
                ? 'Administrator verification is required before posting food requests'
                : undefined
            }
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Request Food</span>
          </button>
        </div>

        {loadingRequests ? (
          <div
            role="status"
            aria-live="polite"
            className="bg-white border border-[#E2DFD2] rounded-xl p-8 flex flex-col items-center justify-center gap-3"
          >
            <div className="w-7 h-7 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
            <p className="text-sm text-[#50544C]">Loading your organization&apos;s food requests...</p>
          </div>
        ) : loadRequestsError ? (
          <div
            role="alert"
            className="bg-white border border-red-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-red-900">Unable to load food requests</p>
                <p className="text-xs text-red-800">{loadRequestsError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setLoadingRequests(true);
                setLoadRequestsError(null);
                setReloadNonce((n) => n + 1);
              }}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            {/* Live Request Target Summary + Deferred Analytics Disclosure */}
            <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="bg-white border border-[#E2DFD2] rounded-xl p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Active Food Requested</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(totalRequestedKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg/day</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  Across {supabaseOpenRequests.length} active{' '}
                  {supabaseOpenRequests.length === 1 ? 'request' : 'requests'} for {ngoName}
                </p>
              </div>

              <div className="lg:col-span-2 bg-[#F7F6F0] border border-[#E2DFD2] rounded-xl p-5 flex items-start gap-3">
                <BarChart3 className="w-5 h-5 text-[#647C50] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-[#183D2B]">
                    Cross-Delivery Coverage Analytics &amp; Forecasting Pending (Phase 10D)
                  </p>
                  <p className="text-[#50544C] leading-relaxed">
                    Managing your shelter&apos;s food demand requests is connected live to PostgreSQL below.
                    Automated 24-hour category shortfall comparisons and multi-period demand forecasting are deferred to Phase 10D rather than displaying placeholder estimates.
                  </p>
                </div>
              </div>
            </section>

            {/* Live Account-Specific Food Requests */}
            <section className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
              <div className="px-5 py-4 border-b border-[#E2DFD2] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                    Your Food Requests ({supabaseOpenRequests.length} active)
                  </h2>
                  <p className="text-xs text-[#50544C]">
                    Create, edit, or cancel daily category requests for {ngoName}.
                  </p>
                </div>
                {canOperateSupabase && (
                  <button
                    type="button"
                    onClick={handleOpenCreateModal}
                    className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Add request</span>
                  </button>
                )}
              </div>

              {remoteRequests.length === 0 ? (
                <div className="p-5">
                  <EmptyState
                    variant="ngo-reservations"
                    compact
                    title="No food requests posted yet"
                    description="Create a category request so your daily shelter meal requirements appear here."
                    actionText={canOperateSupabase ? 'Request Food' : undefined}
                    actionIcon={canOperateSupabase ? <Plus className="w-4 h-4" /> : undefined}
                    onAction={canOperateSupabase ? handleOpenCreateModal : undefined}
                    className="border-0 shadow-none"
                  />
                </div>
              ) : (
                <div className="divide-y divide-[#E2DFD2]">
                  {remoteRequests.map((req) => {
                    const isCancelled = req.status === 'cancelled' || req.status === 'fulfilled';
                    return (
                      <div
                        key={req.id}
                        className={`px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                          isCancelled ? 'bg-[#F7F6F0]/60 opacity-75' : 'bg-white'
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-[#183D2B]">
                              {CATEGORY_LABELS[req.category]}
                            </span>
                            <span className="font-mono text-xs font-bold text-[#183D2B]">
                              {formatKg(req.requestedDailyKg)} kg/day
                            </span>
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] capitalize">
                              {req.urgency} urgency
                            </span>
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#F7F6F0] border border-[#E2DFD2] text-[#50544C] capitalize">
                              {req.status.replace(/_/g, ' ')}
                            </span>
                          </div>
                          {req.notes && <p className="text-xs text-[#50544C]">{req.notes}</p>}
                          <p className="text-[11px] text-[#647C50]">
                            Needed by {formatIndianDate(req.requiredByDate)} · Posted{' '}
                            {formatIndianDate(req.createdAt)} · ~{req.servingsTarget.toLocaleString()}{' '}
                            estimated meal portions/day
                          </p>
                        </div>

                        {!isCancelled && canOperateSupabase && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleOpenEditModal(req)}
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              disabled={cancellingId === req.id}
                              onClick={() => handleCancelRequest(req)}
                              className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>{cancellingId === req.id ? 'Cancelling...' : 'Cancel Request'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {requestModalElement}
      </div>
    );
  }

  const supplyDemand = analyticsService.getNgoSupplyAndDemand(ngoId, { origin: dataOrigin });
  const historicalReceipts = analyticsService.getNgoHistoricalReceipts(ngoId, {
    timeRange: historyRange,
    origin: dataOrigin,
  });

  const myRequests = demandRepository
    .findByNgoId(ngoId)
    .filter((dem) => {
      if (dataOrigin === 'curated_demo') return isDemoDemandRecord(dem);
      if (dataOrigin === 'user_created') return !isDemoDemandRecord(dem);
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const openRequests = myRequests.filter((r) => r.status !== 'cancelled' && r.status !== 'expired');

  // Grounded NGO planning insights
  const planningInsights: { title: string; detail: string; actionLabel?: string; view?: string }[] = [];
  const shortageCategories = supplyDemand.metrics
    .filter((m) => m.unfulfilledDemandKg > 0)
    .sort((a, b) => b.unfulfilledDemandKg - a.unfulfilledDemandKg);

  if (shortageCategories.length > 0) {
    const topShort = shortageCategories[0];
    planningInsights.push({
      title: `Largest Shortfall: ${CATEGORY_LABELS[topShort.category]}`,
      detail: `${formatKg(topShort.unfulfilledDemandKg)} kg still needed today (${formatKg(topShort.receivedKg)} kg confirmed received vs. ${formatKg(topShort.demandRequestedKg)} kg requested).`,
      actionLabel: 'Browse available food',
      view: 'ngo_discover',
    });
  }

  if (supplyDemand.totalPendingIncomingKg > 0) {
    planningInsights.push({
      title: 'Incoming Claims Not Yet Confirmed',
      detail: `${formatKg(supplyDemand.totalPendingIncomingKg)} kg is reserved or in transit. These batches are excluded from Food Received until your kitchen confirms handover.`,
      actionLabel: 'Open My Claims',
      view: 'ngo_reservations',
    });
  }

  if (openRequests.length === 0) {
    planningInsights.push({
      title: 'Set Your Daily Food Targets',
      detail: 'Add at least one active category request so unmet kitchen needs can be tracked against incoming deliveries.',
    });
  }

  const showAggregateDifferenceNote =
    supplyDemand.netAggregateDeficitKg !== supplyDemand.totalUnfulfilledKg;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
        <div className="space-y-1">
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
            Supply &amp; Demand
          </h1>
          <p className="text-sm text-[#50544C]">Manage your kitchen&apos;s food requirements.</p>
        </div>

        <button
          type="button"
          onClick={handleOpenCreateModal}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Request Food</span>
        </button>
      </div>

      {/* Period Clarification + Data Origin Filter */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-[#E2DFD2] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5">
          <p className="font-semibold text-[#183D2B]">
            Reporting Period: Daily Targets vs. Last 24 Hours Confirmed Receipts
          </p>
          <p className="text-[#50544C]">
            Compares your organization&apos;s active daily requests against deliveries confirmed within the past 24 hours.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <label htmlFor="ngo-sd-origin" className="text-[#50544C] font-medium shrink-0">
            Records:
          </label>
          <select
            id="ngo-sd-origin"
            aria-label="Data source filter"
            value={dataOrigin}
            onChange={(e) => setDataOrigin(e.target.value as 'all' | 'user_created' | 'curated_demo')}
            className="min-h-[38px] max-w-full px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
          >
            <option value="all">All organization records</option>
            <option value="user_created">Live session records only</option>
            <option value="curated_demo">Demo pilot records only</option>
          </select>
        </div>
      </div>

      {/* 3 Compact Primary Metrics (Normalized 24h Period) */}
      <section aria-label="Daily supply and demand metrics" className="space-y-2.5">
        <div className="bg-white border border-[#E2DFD2] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2DFD2]">
          <div className="p-5 space-y-1">
            <p className="text-xs font-medium text-[#647C50]">Food Requested</p>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              {formatKg(supplyDemand.totalDemandKg)}{' '}
              <span className="text-base font-sans font-normal text-[#50544C]">kg/day</span>
            </p>
            <p className="text-xs text-[#50544C]">
              ~{Math.round(supplyDemand.totalDemandKg / MEAL_PORTION_KG).toLocaleString()} estimated
              meal portions/day
            </p>
          </div>

          <div className="p-5 space-y-1">
            <p className="text-xs font-medium text-[#647C50]">Food Received (24h)</p>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              {formatKg(supplyDemand.totalReceivedKg)}{' '}
              <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
            </p>
            <p className="text-xs text-[#50544C]">
              {supplyDemand.totalPendingIncomingKg > 0
                ? `${formatKg(supplyDemand.totalPendingIncomingKg)} kg pending incoming (not counted)`
                : 'Confirmed receipts only'}
            </p>
          </div>

          <div className="p-5 space-y-1">
            <p className="text-xs font-medium text-[#647C50]">Unmet Category Needs</p>
            <p className="font-editorial text-3xl font-bold text-[#C77A54] tabular-nums">
              {formatKg(supplyDemand.totalUnfulfilledKg)}{' '}
              <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
            </p>
            <p className="text-xs text-[#50544C]">
              Sum of per-category shortfalls
              {supplyDemand.overallCoveragePct !== null
                ? ` (${supplyDemand.overallCoveragePct}% met)`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#50544C]">
          {supplyDemand.includesDemoData ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                Demo Data
              </span>
              <span>
                Includes {formatKg(supplyDemand.demoDemandKg)} kg/day from pilot requests and{' '}
                {formatKg(supplyDemand.liveDemandKg)} kg/day from your live requests.
              </span>
            </div>
          ) : (
            <span>Showing food requirements and receipts for {ngoName}.</span>
          )}

          {showAggregateDifferenceNote && (
            <span>
              Net aggregate gap: {formatKg(supplyDemand.netAggregateDeficitKg)} kg (category excess does not
              offset shortages in other categories).
            </span>
          )}
        </div>
      </section>

      {/* Food Requirements Table (Category-wise Breakdown) */}
      <section className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2DFD2] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-editorial text-lg font-bold text-[#183D2B]">Food Requirements</h2>
            <p className="text-xs text-[#50544C]">
              Category-level comparison between daily requested targets and last-24h confirmed receipts.
            </p>
          </div>
          <span className="text-[11px] font-medium text-[#647C50]">Units in kg</span>
        </div>

        {/* Desktop Table */}
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F7F6F0] text-[#647C50] font-semibold border-b border-[#E2DFD2] text-xs uppercase tracking-wider">
              <tr>
                <th className="py-3 px-5">Category</th>
                <th className="py-3 px-4">Requested (kg/day)</th>
                <th className="py-3 px-4">Received (24h)</th>
                <th className="py-3 px-4">Pending Incoming</th>
                <th className="py-3 px-5">Remaining Unmet Demand</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2DFD2] text-[#252923]">
              {supplyDemand.metrics.map((row) => {
                const excessKg = row.excessReceivedKg || 0;
                return (
                  <tr key={row.category} className="hover:bg-[#F7F6F0]/50">
                    <td className="py-3.5 px-5 font-semibold text-[#183D2B]">
                      {CATEGORY_LABELS[row.category]}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums">
                      {formatKg(row.demandRequestedKg)} kg
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-[#183D2B]">
                      {formatKg(row.receivedKg)} kg
                      {excessKg > 0 && (
                        <span className="ml-2 text-[11px] font-sans font-semibold px-1.5 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B]">
                          +{formatKg(excessKg)} kg excess
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-[#50544C]">
                      {formatKg(row.reservedKg)} kg
                    </td>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center justify-between gap-3 mb-1 text-xs">
                        <span
                          className={`font-mono font-bold tabular-nums ${
                            row.unfulfilledDemandKg > 0 ? 'text-[#C77A54]' : 'text-[#183D2B]'
                          }`}
                        >
                          {formatKg(row.unfulfilledDemandKg)} kg
                        </span>
                        <span className="text-[11px] text-[#50544C]">
                          {row.coverageRatioPct !== null ? `${row.coverageRatioPct}% met` : 'No active target'}
                        </span>
                      </div>
                      {row.coverageRatioPct !== null && (
                        <div className="w-full h-1.5 bg-[#E8EDE2] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#183D2B] rounded-full"
                            style={{ width: `${Math.min(100, row.coverageRatioPct)}%` }}
                          />
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile & Tablet Cards */}
        <div className="block lg:hidden divide-y divide-[#E2DFD2]">
          {supplyDemand.metrics.map((row) => {
            const excessKg = row.excessReceivedKg || 0;
            return (
              <div key={row.category} className="p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-[#183D2B]">
                    {CATEGORY_LABELS[row.category]}
                  </span>
                  <span className="text-[#50544C]">
                    {row.coverageRatioPct !== null ? `${row.coverageRatioPct}% met` : 'No active target'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] text-[#50544C]">
                  <span>Requested: {formatKg(row.demandRequestedKg)} kg</span>
                  <span>Received: {formatKg(row.receivedKg)} kg</span>
                  <span>Pending: {formatKg(row.reservedKg)} kg</span>
                  <span className="font-bold text-[#C77A54]">
                    Unmet: {formatKg(row.unfulfilledDemandKg)} kg
                  </span>
                </div>
                {excessKg > 0 && (
                  <p className="text-[11px] font-medium text-[#183D2B]">
                    +{formatKg(excessKg)} kg excess received beyond daily target
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Active Food Requests Management */}
      <section className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2DFD2] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
              Your Food Requests ({openRequests.length} active)
            </h2>
            <p className="text-xs text-[#50544C]">
              Edit daily targets or cancel fulfilled or outdated requests for {ngoName}.
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Add request</span>
          </button>
        </div>

        {myRequests.length === 0 ? (
          <div className="p-5">
            <EmptyState
              variant="ngo-reservations"
              compact
              title="No food requests posted yet"
              description="Create a category request so your daily shelter meal requirements appear in Supply & Demand."
              actionText="Request Food"
              actionIcon={<Plus className="w-4 h-4" />}
              onAction={handleOpenCreateModal}
              className="border-0 shadow-none"
            />
          </div>
        ) : (
          <div className="divide-y divide-[#E2DFD2]">
            {myRequests.map((req) => {
              const isCancelled = req.status === 'cancelled';
              return (
                <div
                  key={req.id}
                  className={`px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isCancelled ? 'bg-[#F7F6F0]/60 opacity-75' : 'bg-white'
                  }`}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#183D2B]">
                        {CATEGORY_LABELS[req.category]}
                      </span>
                      <span className="font-mono text-xs font-bold text-[#183D2B]">
                        {formatKg(req.requestedDailyKg)} kg/day
                      </span>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] capitalize">
                        {req.urgency} urgency
                      </span>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[#F7F6F0] border border-[#E2DFD2] text-[#50544C] capitalize">
                        {req.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    {req.notes && <p className="text-xs text-[#50544C]">{req.notes}</p>}
                    <p className="text-[11px] text-[#647C50]">
                      Posted {formatIndianDate(req.createdAt)} · ~
                      {req.servingsTarget.toLocaleString()} estimated meal portions/day
                    </p>
                  </div>

                  {!isCancelled && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEditModal(req)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-[#183D2B] bg-[#F7F6F0] border border-[#E2DFD2] hover:bg-[#E8EDE2] rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCancelRequest(req)}
                        className="min-h-[38px] px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Cancel Request</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Separate Historical Confirmed Receipts + Planning Insights */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Historical Confirmed Receipts (Kept Separate from Daily Targets) */}
        <div className="lg:col-span-7 min-w-0 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E2DFD2]">
            <div className="min-w-0">
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Historical Confirmed Receipts
              </h2>
              <p className="text-xs text-[#50544C]">
                Shown separately from daily targets so multi-day deliveries are never compared to 1-day targets.
              </p>
            </div>
            <div
              role="group"
              aria-label="Historical receipts window"
              className="inline-flex flex-wrap items-center gap-1 bg-[#E8EDE2] p-1 rounded-lg self-start max-w-full"
            >
              {HISTORICAL_RANGES.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setHistoryRange(opt.id)}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                    historyRange === opt.id
                      ? 'bg-white text-[#183D2B]'
                      : 'text-[#50544C] hover:text-[#252923]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-baseline justify-between gap-2 p-3.5 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] text-xs">
            <span className="font-medium text-[#50544C]">
              Total Confirmed Delivered ({HISTORICAL_RANGES.find((h) => h.id === historyRange)?.label}):
            </span>
            <span className="font-mono font-bold text-base text-[#183D2B]">
              {formatKg(historicalReceipts.totalReceivedKg)} kg ({historicalReceipts.completedDeliveriesCount}{' '}
              {historicalReceipts.completedDeliveriesCount === 1 ? 'delivery' : 'deliveries'})
            </span>
          </div>

          <div className="divide-y divide-[#E2DFD2] text-xs">
            {historicalReceipts.byCategory.map((row) => (
              <div key={row.category} className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-medium text-[#252923]">{CATEGORY_LABELS[row.category]}</span>
                <span className="font-mono text-[#183D2B]">
                  <strong>{formatKg(row.receivedKg)} kg</strong> ({row.deliveriesCount}{' '}
                  {row.deliveriesCount === 1 ? 'receipt' : 'receipts'})
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Practical Planning Insights */}
        <div className="lg:col-span-5 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#E2DFD2]">
            <h2 className="font-editorial text-lg font-bold text-[#183D2B]">Planning Insights</h2>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B]">
              Rule-based insight
            </span>
          </div>

          <div className="space-y-3">
            {planningInsights.map((insight) => (
              <div
                key={insight.title}
                className="p-3.5 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] space-y-1.5 text-xs"
              >
                <p className="font-semibold text-[#183D2B] flex items-center gap-1.5">
                  <Lightbulb className="w-3.5 h-3.5 text-[#C77A54] shrink-0" aria-hidden="true" />
                  <span>{insight.title}</span>
                </p>
                <p className="text-[#50544C] leading-relaxed">{insight.detail}</p>
                {insight.actionLabel && insight.view && (
                  <button
                    type="button"
                    onClick={() => onNavigate(insight.view!)}
                    className="pt-1 text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>{insight.actionLabel}</span>
                    <ArrowRight className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* REQUEST FOOD CREATE / EDIT MODAL */}
      {requestModalElement}
    </div>
  );
};
