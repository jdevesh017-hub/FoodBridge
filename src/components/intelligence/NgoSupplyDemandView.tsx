import React, { useEffect, useState } from 'react';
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
import { resolveBackendMode } from '../../backend/config';
import { storageAdapter } from '../../services/storageAdapter';
import { AccessibleModal } from '../common/AccessibleModal';
import { EmptyState } from '../common/EmptyState';
import { formatIndianDate } from '../../utils/receiptFormat';
import {
  ArrowRight,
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
  const [requestNotes, setRequestNotes] = useState('');
  const [requestError, setRequestError] = useState<string | null>(null);

  const isSupabaseMode = resolveBackendMode() === 'supabase';
  useEffect(() => {
    if (isSupabaseMode) return;
    return storageAdapter.subscribe(() => setTick((t) => t + 1));
  }, [isSupabaseMode]);

  const authScope = analyticsService.resolveAuthorizedFilter('ngo', user, {
    origin: dataOrigin,
    timeRange: historyRange,
  });

  if (!authScope.authorized) {
    return null;
  }

  if (isSupabaseMode) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
          <div>
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Supply &amp; Demand
            </h1>
            <p className="text-sm text-[#50544C] mt-0.5">Manage your kitchen's food requirements.</p>
          </div>
          <button
            type="button"
            disabled
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] rounded-lg min-h-[44px] shrink-0 opacity-50 cursor-not-allowed"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Request Food</span>
          </button>
        </div>

        <EmptyState
          variant="ngo-reservations"
          compact
          title="Demand management pending live operational sync"
          description="Submitting or editing live shelter demand requests will be enabled once Phase 9D connects operational NGO tables. Local demo records are excluded in Supabase mode."
        />
      </div>
    );
  }

  const ngoId = user.id;
  const ngoName = user.organizationName || user.fullName;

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

  const notify = (msg: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') => {
    if (onShowToast) onShowToast(msg, type);
  };

  const handleOpenCreateModal = () => {
    setEditingRequest(null);
    setRequestCategory('prepared_meals');
    setRequestDailyKg('');
    setRequestUrgency('');
    setRequestNotes('');
    setRequestError(null);
    setShowRequestModal(true);
  };

  const handleOpenEditModal = (req: NgoDemandRequest) => {
    setEditingRequest(req);
    setRequestCategory(req.category);
    setRequestDailyKg(String(req.requestedDailyKg));
    setRequestUrgency(req.urgency);
    setRequestNotes(req.notes || '');
    setRequestError(null);
    setShowRequestModal(true);
  };

  const handleSaveRequest = (e: React.FormEvent) => {
    e.preventDefault();
    const qtyNum = Number(requestDailyKg);
    if (!requestDailyKg.trim() || Number.isNaN(qtyNum) || qtyNum <= 0) {
      setRequestError('Enter a daily food quantity greater than 0 kg.');
      return;
    }
    if (!requestUrgency) {
      setRequestError('Select an urgency level for this request.');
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
        requiredByDate: new Date().toISOString(),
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

  const handleCancelRequest = (req: NgoDemandRequest) => {
    const res = demandRepository.cancelAuthorized(req.id, { id: ngoId, role: user.role });
    if (res.success) {
      notify(`Cancelled request for ${CATEGORY_LABELS[req.category]}.`, 'info');
    } else {
      notify(res.error || 'Unable to cancel request.', 'error');
    }
  };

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
      {showRequestModal && (
        <AccessibleModal
          isOpen={showRequestModal}
          onClose={() => setShowRequestModal(false)}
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
                onClick={() => setShowRequestModal(false)}
                aria-label="Close request dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded cursor-pointer"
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
                  min="1"
                  max="1000"
                  step="1"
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
                onClick={() => setShowRequestModal(false)}
                className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#50544C] hover:text-[#252923] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer"
              >
                {editingRequest ? 'Save Changes' : 'Post Request'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}
    </div>
  );
};
