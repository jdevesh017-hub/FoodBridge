import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnalyticsTimeRange, FoodCategory, FoodDonation, UserProfile } from '../../types';
import { analyticsService, formatKg, MEAL_PORTION_KG } from '../../services/analyticsService';
import { getBackendProviderAsync } from '../../backend';
import { resolveBackendMode } from '../../backend/config';
import { storageAdapter } from '../../services/storageAdapter';
import { EmptyState } from '../common/EmptyState';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Lightbulb,
  Plus,
  RotateCcw,
} from 'lucide-react';

interface DonorWasteInsightsProps {
  user: UserProfile;
  onNavigate: (view: string) => void;
}

const CATEGORY_LABELS: Record<FoodCategory, string> = {
  prepared_meals: 'Prepared Cooked Meals',
  bakery_grains: 'Bakery & Grains',
  fresh_produce: 'Fresh Produce',
  dairy_chilled: 'Dairy & Chilled',
  packaged_dry: 'Packaged Dry Food',
};

const TIME_RANGE_OPTIONS: { id: AnalyticsTimeRange; label: string }[] = [
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: '90d', label: '90 days' },
  { id: 'all', label: 'All time' },
];

export const DonorWasteInsights: React.FC<DonorWasteInsightsProps> = props => (
  <DonorWasteInsightsContent key={JSON.stringify([props.user.role, props.user.id])} {...props} />
);

const DonorWasteInsightsContent: React.FC<DonorWasteInsightsProps> = ({ user, onNavigate }) => {
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [timeRange, setTimeRange] = useState<AnalyticsTimeRange>('30d');
  const [dataOrigin, setDataOrigin] = useState<'all' | 'user_created' | 'curated_demo'>('all');
  const [selectedCategory, setSelectedCategory] = useState<'all' | FoodCategory>('all');
  const [trendMode, setTrendMode] = useState<'weekly' | 'monthly'>('weekly');
  const [tick, setTick] = useState(0);

  // Supabase async donor analytics state (strictly scoped to signed-in donor; clears on account switch/logout)
  const [remoteDonations, setRemoteDonations] = useState<FoodDonation[]>([]);
  const [loadingRemote, setLoadingRemote] = useState<boolean>(isSupabaseMode);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const revision = useRefreshRevision('analytics');
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    // Re-evaluate rolling windows and pickup deadlines while the view remains open.
    const refresh = () => setTick(t => t + 1);
    const timer = window.setInterval(refresh, 60_000);
    const unsubscribe = isSupabaseMode ? undefined : storageAdapter.subscribe(refresh);
    return () => {
      window.clearInterval(timer);
      unsubscribe?.();
    };
  }, [isSupabaseMode]);

  useEffect(() => {
    if (!isSupabaseMode) return;
    if (!user.id || user.role !== 'donor') {
      setLoadingRemote(false);
      return;
    }

    const seq = ++loadSeqRef.current;
    void getBackendProviderAsync()
      .then((provider) =>
        provider.donations.findAnalytics!('donor', user.id)
      )
      .then((rows) => {
        if (loadSeqRef.current !== seq) return;
        setRemoteDonations(rows.filter((d) => d.donorId === user.id));
        setRemoteError(null);
      })
      .catch((err) => {
        if (loadSeqRef.current !== seq) return;
        setRemoteDonations([]);
        setRemoteError(
          err instanceof Error
            ? err.message
            : 'Unable to load surplus analytics from FoodBridge servers.'
        );
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoadingRemote(false);
        }
      });
    return () => { ++loadSeqRef.current; };
  }, [isSupabaseMode, user.id, user.role, reloadNonce, revision]);

  const effectiveOrigin = isSupabaseMode ? 'user_created' : dataOrigin;
  const authScope = analyticsService.resolveAuthorizedFilter('donor', user, {
    timeRange,
    origin: effectiveOrigin,
    category: selectedCategory,
  });

  const metrics = useMemo(() => {
    if (!authScope.filter || (isSupabaseMode && (loadingRemote || remoteError))) return null;
    return analyticsService.getDonorInsights(
      authScope.filter, trendMode, isSupabaseMode ? remoteDonations : undefined
    );
  }, [isSupabaseMode, user.id, user.role, tick, effectiveOrigin, remoteDonations, timeRange, selectedCategory, trendMode, loadingRemote, remoteError]);

  if (!authScope.authorized || !authScope.filter) {
    return null;
  }

  const canOperateSupabase = !isSupabaseMode || Boolean(user.verified);

  if (isSupabaseMode && (loadingRemote || remoteError)) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
          <div className="space-y-1">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Waste Insights
            </h1>
            <p className="text-sm text-[#50544C]">Understand your surplus and plan better.</p>
          </div>
          <button
            type="button"
            disabled={!canOperateSupabase}
            onClick={() => onNavigate('donor_create')}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Donate Food</span>
          </button>
        </div>

        {loadingRemote ? (
          <div
            role="status"
            aria-live="polite"
            className="bg-white border border-[#E2DFD2] rounded-xl p-8 flex flex-col items-center justify-center gap-3"
          >
            <div className="w-7 h-7 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
            <p className="text-sm text-[#50544C]">Loading surplus insights from database...</p>
          </div>
        ) : (
          <div
            role="alert"
            className="bg-white border border-red-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
          >
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-red-900">Unable to load Waste Insights</p>
                <p className="text-xs text-red-800">{remoteError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setLoadingRemote(true);
                setRemoteError(null);
                setReloadNonce((n) => n + 1);
              }}
              className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg shrink-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  if (!metrics) return null;
  const { kpis, pipeline, categoryBreakdown, weekdayDistribution, recommendations, periodTrends, forecast } = metrics;
  const hasDemoRecords = !isSupabaseMode && pipeline.includesDemoData;
  const demoSurplusKg = pipeline.demoSurplusKg;
  const liveSurplusKg = pipeline.liveSurplusKg;

  const visibleRecommendations = recommendations.slice(0, 3);
  const recommendationsGridClass =
    visibleRecommendations.length === 1
      ? 'grid-cols-1'
      : visibleRecommendations.length === 2
      ? 'grid-cols-1 md:grid-cols-2'
      : 'grid-cols-1 md:grid-cols-3';

  const topCategoryRow = [...categoryBreakdown].sort((a, b) => b.recordedKg - a.recordedKg)[0];
  const peakWeekday = [...weekdayDistribution].sort((a, b) => b.recordedKg - a.recordedKg)[0];
  const maxWeekdayKg = Math.max(...weekdayDistribution.map((w) => w.recordedKg), 0);
  const maxPeriodKg = Math.max(...periodTrends.map((b) => Math.max(b.recordedKg, b.deliveredKg)), 0);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header matching Donor Dashboard */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[#E2DFD2]">
        <div className="space-y-1">
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
            Waste Insights
          </h1>
          <p className="text-sm text-[#50544C]">Understand your surplus and plan better.</p>
        </div>

        <button
          type="button"
          disabled={!canOperateSupabase}
          onClick={() => onNavigate('donor_create')}
          title={
            !canOperateSupabase
              ? 'Administrator verification is required before posting food donations'
              : undefined
          }
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Plus className="w-4 h-4" aria-hidden="true" />
          <span>Donate Food</span>
        </button>
      </div>

      {/* Filters: 7d / 30d / 90d / All time + Data Source */}
      <div className="bg-white p-3.5 sm:p-4 rounded-xl border border-[#E2DFD2] flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
        <div
          role="group"
          aria-label="Reporting date range"
          className="inline-flex flex-wrap items-center gap-1 bg-[#E8EDE2] p-1 rounded-lg w-fit max-w-full"
        >
          {TIME_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTimeRange(opt.id)}
              aria-pressed={timeRange === opt.id}
              className={`px-3 py-1.5 rounded-md font-semibold whitespace-nowrap min-h-[36px] transition-colors cursor-pointer ${
                timeRange === opt.id
                  ? 'bg-white text-[#183D2B]'
                  : 'text-[#50544C] hover:text-[#252923]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!isSupabaseMode && (
            <>
              <label htmlFor="donor-insights-origin" className="text-[#50544C] font-medium">
                Records:
              </label>
              <select
                id="donor-insights-origin"
                aria-label="Data source filter"
                value={dataOrigin}
                onChange={(e) => setDataOrigin(e.target.value as 'all' | 'user_created' | 'curated_demo')}
                className="min-h-[38px] px-3 py-1.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg text-[#252923] text-base sm:text-xs"
              >
                <option value="all">All organization records</option>
                <option value="user_created">Live session records only</option>
                <option value="curated_demo">Demo pilot records only</option>
              </select>
            </>
          )}

          {selectedCategory !== 'all' && (
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#C77A54] hover:underline cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Clear category</span>
            </button>
          )}
        </div>
      </div>

      {/* Empty State for Fresh Donors / Empty Range */}
      {pipeline.offeredCount === 0 && pipeline.cancelledByDonorCount === 0 ? (
        <div className="space-y-4">
          <EmptyState
            variant="donor-donations"
            compact
            title="No surplus records in this period"
            description="Once you log food surplus batches for your kitchen, this page will track your redistribution rate, category mix, and weekday patterns."
            actionText={
              timeRange !== 'all' || (!isSupabaseMode && dataOrigin !== 'all') || selectedCategory !== 'all'
                ? 'View All Time'
                : canOperateSupabase
                ? 'Donate Food'
                : undefined
            }
            actionIcon={
              timeRange !== 'all' || (!isSupabaseMode && dataOrigin !== 'all') || selectedCategory !== 'all' ? (
                <RotateCcw className="w-4 h-4" />
              ) : canOperateSupabase ? (
                <Plus className="w-4 h-4" />
              ) : undefined
            }
            onAction={
              timeRange !== 'all' || (!isSupabaseMode && dataOrigin !== 'all') || selectedCategory !== 'all' || canOperateSupabase
                ? () => {
                    if (timeRange !== 'all' || (!isSupabaseMode && dataOrigin !== 'all') || selectedCategory !== 'all') {
                      setTimeRange('all');
                      setDataOrigin('all');
                      setSelectedCategory('all');
                    } else if (canOperateSupabase) {
                      onNavigate('donor_create');
                    }
                  }
                : undefined
            }
          />
        </div>
      ) : (
        <>
          {/* 3 Primary Metrics */}
          <section aria-label="Donor surplus metrics" className="space-y-2.5">
            <div className="bg-white border border-[#E2DFD2] rounded-xl grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E2DFD2]">
              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Surplus Logged</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(kpis.totalSurplusRecordedKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  ~{Math.round(kpis.totalSurplusRecordedKg / MEAL_PORTION_KG).toLocaleString()} estimated
                  meal portions ({kpis.totalRecordsCount}{' '}
                  {kpis.totalRecordsCount === 1 ? 'listing' : 'listings'})
                </p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Food Redistributed</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {formatKg(kpis.totalDeliveredKg)}{' '}
                  <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  Confirmed by NGOs across {kpis.completedDeliveriesCount}{' '}
                  {kpis.completedDeliveriesCount === 1 ? 'delivery' : 'deliveries'}
                </p>
              </div>

              <div className="p-5 space-y-1">
                <p className="text-xs font-medium text-[#647C50]">Recovery Rate</p>
                <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
                  {kpis.recoveryRatePct}
                  <span className="text-base font-sans font-normal text-[#50544C]">%</span>
                </p>
                <p className="text-xs text-[#50544C]">
                  Confirmed delivered weight vs. valid logged surplus
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#50544C]">
              {hasDemoRecords ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                    Demo Data
                  </span>
                  <span>
                    Includes {formatKg(demoSurplusKg)} kg from sample pilot records and{' '}
                    {formatKg(Math.max(0, liveSurplusKg))} kg from your live session listings.
                  </span>
                </div>
              ) : (
                <span>Showing surplus records for {user.organizationName || user.fullName}.</span>
              )}

              <span className="text-[11px] text-[#50544C]">
                Measures donated surplus only, not total kitchen food waste.
              </span>
            </div>

            {/* Stage Accounting & Illustrative Environmental/Meal Contribution */}
            <div className="bg-white border border-[#E2DFD2] rounded-xl p-4 sm:p-5 grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
              <div>
                <p className="text-[#647C50] font-medium">Picked Up (In Transit)</p>
                <p className="font-mono font-bold text-sm text-[#183D2B] mt-0.5 tabular-nums">
                  {formatKg(pipeline.pickedUpInTransitKg)} kg
                </p>
                <p className="text-[11px] text-[#50544C]">Not counted as delivered until NGO receipt</p>
              </div>
              <div>
                <p className="text-[#647C50] font-medium">Expired / Failed / Disputed</p>
                <p className="font-mono font-bold text-sm text-[#C77A54] mt-0.5 tabular-nums">
                  {formatKg(pipeline.expiredOrFailedKg)} kg ({pipeline.expiredOrFailedCount})
                </p>
                <p className="text-[11px] text-[#50544C]">
                  Cancelled: {formatKg(pipeline.cancelledByDonorKg)} kg ({pipeline.cancelledByDonorCount}) · Not proven waste
                </p>
              </div>
              <div>
                <p className="text-[#647C50] font-medium">Est. Meal Contribution</p>
                <p className="font-mono font-bold text-sm text-[#183D2B] mt-0.5 tabular-nums">
                  ~{pipeline.estimatedMeals.toLocaleString('en-IN')} portions
                </p>
                <p className="text-[11px] text-[#50544C]">Illustrative 350 g/meal on confirmed receipts</p>
              </div>
              <div>
                <p className="text-[#647C50] font-medium">Est. CO₂e Avoided</p>
                <p className="font-mono font-bold text-sm text-[#183D2B] mt-0.5 tabular-nums">
                  {formatKg(pipeline.estimatedCo2eKg)} kg
                </p>
                <p className="text-[11px] text-[#50544C]">Illustrative 2.5 kg/kg estimate only</p>
              </div>
            </div>
          </section>

          {/* Recommended Actions (Max 3) */}
          <section aria-label="Recommended actions" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                  Recommended Actions
                </h2>
                <p className="text-xs text-[#50544C]">
                  Generated from your filtered surplus logs using deterministic threshold rules.
                </p>
              </div>
              <span className="text-[11px] font-semibold px-2.5 py-1 rounded bg-[#E8EDE2] text-[#183D2B]">
                Rule-based insight
              </span>
            </div>

            <div className={`grid ${recommendationsGridClass} gap-4`}>
              {visibleRecommendations.map((rec) => (
                <article
                  key={rec.id}
                  className={`rounded-xl p-5 border flex flex-col justify-between space-y-4 ${
                    rec.hasSufficientEvidence
                      ? 'bg-white border-[#E2DFD2]'
                      : 'bg-[#F7F6F0] border-dashed border-[#D3DECD]'
                  }`}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-[#647C50]">
                        {rec.supportingRecordCount}{' '}
                        {rec.supportingRecordCount === 1 ? 'record' : 'records'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          rec.hasSufficientEvidence
                            ? 'bg-[#E8EDE2] text-[#183D2B]'
                            : 'bg-white border border-[#E2DFD2] text-[#50544C]'
                        }`}
                      >
                        {rec.hasSufficientEvidence ? 'Rule-based insight' : 'Limited data'}
                      </span>
                    </div>

                    <h3 className="font-editorial text-base font-bold text-[#183D2B] leading-snug">
                      {rec.title}
                    </h3>

                    <p className="text-xs text-[#50544C] leading-relaxed">
                      <span className="font-semibold text-[#252923]">Observation:</span>{' '}
                      {rec.detectedPattern}
                    </p>

                    <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] text-xs space-y-1">
                      <p className="font-semibold text-[#183D2B] flex items-center gap-1.5">
                        <Lightbulb className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                        <span>Suggested action</span>
                      </p>
                      <p className="text-[#50544C] leading-relaxed">{rec.suggestedAction}</p>
                    </div>
                  </div>

                  <p className="pt-2.5 border-t border-[#E2DFD2] text-[11px] text-[#647C50]">
                    Period: {rec.analysisPeriod}
                  </p>
                </article>
              ))}
            </div>
          </section>

          {/* 2-Column Charts: Surplus by Category & Surplus by Weekday */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Surplus by Category */}
            <div className="lg:col-span-7 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2DFD2]">
                <div>
                  <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                    Surplus by Category
                  </h2>
                  <p className="text-xs text-[#50544C]">
                    Click a category to focus recommendations and weekday cadence.
                  </p>
                </div>
                {topCategoryRow && topCategoryRow.recordedKg > 0 && (
                  <span className="text-xs text-[#647C50]">
                    Highest: {CATEGORY_LABELS[topCategoryRow.category]} ({formatKg(topCategoryRow.recordedKg)} kg)
                  </span>
                )}
              </div>

              <div className="space-y-3">
                {categoryBreakdown.map((item) => {
                  const isSelected = selectedCategory === item.category;
                  const deliveredPct =
                    item.recordedKg > 0 ? Math.min(100, (item.deliveredKg / item.recordedKg) * 100) : 0;
                  const pendingPct =
                    item.recordedKg > 0
                      ? Math.min(100 - deliveredPct, (item.pendingKg / item.recordedKg) * 100)
                      : 0;

                  return (
                    <button
                      key={item.category}
                      type="button"
                      onClick={() => setSelectedCategory(isSelected ? 'all' : item.category)}
                      aria-pressed={isSelected}
                      className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-[#183D2B] bg-[#E8EDE2]/60 ring-1 ring-[#183D2B]'
                          : 'border-[#E2DFD2] hover:border-[#647C50] bg-white'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-2">
                        <span className="font-semibold text-[#252923]">
                          {CATEGORY_LABELS[item.category]}
                        </span>
                        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
                          <span className="font-bold text-[#183D2B]">{formatKg(item.recordedKg)} kg</span>
                          <span className="text-[#647C50]">{formatKg(item.deliveredKg)} kg delivered</span>
                          <span className="text-[#50544C]">({item.percentageOfTotal}%)</span>
                        </div>
                      </div>

                      <div className="w-full h-2 bg-[#E8EDE2] rounded-full overflow-hidden flex">
                        {deliveredPct > 0 && (
                          <div
                            className="h-full bg-[#183D2B]"
                            style={{ width: `${deliveredPct}%` }}
                          />
                        )}
                        {pendingPct > 0 && (
                          <div
                            className="h-full bg-[#647C50]/60"
                            style={{ width: `${pendingPct}%` }}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="pt-2 border-t border-[#E2DFD2] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#50544C]">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#183D2B] inline-block" />
                    Delivered
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#647C50]/60 inline-block" />
                    In pipeline
                  </span>
                </div>
                <span>All category values shown in kg</span>
              </div>
            </div>

            {/* Surplus by Weekday (True 0-height bars for zero values) */}
            <div className="lg:col-span-5 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-[#E2DFD2]">
                <div>
                  <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                    Surplus by Weekday
                  </h2>
                  <p className="text-xs text-[#50544C]">
                    Distribution by listing creation day in kilograms (kg).
                  </p>
                </div>
                <Calendar className="w-4 h-4 text-[#647C50]" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-7 gap-1.5 sm:gap-2 pt-4 items-end h-44">
                {weekdayDistribution.map((w) => {
                  const heightPct =
                    maxWeekdayKg > 0 && w.recordedKg > 0
                      ? Math.round((w.recordedKg / maxWeekdayKg) * 100)
                      : 0;
                  return (
                    <div
                      key={w.day}
                      className="flex flex-col items-center gap-1.5 h-full justify-end"
                    >
                      <span className="font-mono text-[10px] tabular-nums text-[#50544C]">
                        {w.recordedKg > 0 ? `${formatKg(w.recordedKg)} kg` : '0 kg'}
                      </span>
                      <div className="w-full flex-1 flex items-end bg-[#F7F6F0] rounded-t overflow-hidden">
                        <div
                          className={`w-full rounded-t transition-all duration-300 ${
                            w.percentage >= 30 ? 'bg-[#183D2B]' : 'bg-[#647C50]'
                          }`}
                          style={{ height: `${heightPct}%` }}
                          title={`${w.day}: ${formatKg(w.recordedKg)} kg across ${w.count} listings (${w.distinctDatesCount || 0} dates)`}
                        />
                      </div>
                      <span className="text-[11px] font-semibold text-[#252923]">{w.day}</span>
                    </div>
                  );
                })}
              </div>

              {peakWeekday && peakWeekday.recordedKg > 0 && (
                <p className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] text-xs text-[#50544C] leading-relaxed">
                  {(peakWeekday.distinctDatesCount || 0) >= 2 ? (
                    <>
                      <span className="font-semibold text-[#183D2B]">Weekday observation:</span>{' '}
                      {peakWeekday.day} shows the highest volume ({formatKg(peakWeekday.recordedKg)} kg across{' '}
                      {peakWeekday.distinctDatesCount} separate dates).
                    </>
                  ) : (
                    <>
                      <span className="font-semibold text-[#183D2B]">Single-date observation:</span>{' '}
                      {peakWeekday.day} volume ({formatKg(peakWeekday.recordedKg)} kg) comes from 1 observed
                      date so far.
                    </>
                  )}
                </p>
              )}

              <button
                type="button"
                onClick={() => onNavigate('donor_donations')}
                className="text-xs font-semibold text-[#183D2B] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <span>Manage active listings</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </section>

          {/* Weekly / Monthly Trends & Explainable Rolling Estimate */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2DFD2]">
                <div>
                  <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                    {trendMode === 'weekly' ? 'Weekly' : 'Monthly'} Surplus &amp; Delivery Trends
                  </h2>
                  <p className="text-xs text-[#50544C]">
                    Historical logged surplus vs. NGO-confirmed received weight.
                  </p>
                </div>
                <div role="group" aria-label="Trend period mode" className="inline-flex bg-[#E8EDE2] p-1 rounded-lg text-xs">
                  {(['weekly', 'monthly'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setTrendMode(m)}
                      className={`px-2.5 py-1 rounded-md font-semibold capitalize cursor-pointer ${
                        trendMode === m ? 'bg-white text-[#183D2B]' : 'text-[#50544C]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                {periodTrends.map((bucket) => {
                  const recWidth =
                    maxPeriodKg > 0 && bucket.recordedKg > 0
                      ? Math.max(2, Math.round((bucket.recordedKg / maxPeriodKg) * 100))
                      : 0;
                  const delWidth =
                    maxPeriodKg > 0 && bucket.deliveredKg > 0
                      ? Math.max(2, Math.round((bucket.deliveredKg / maxPeriodKg) * 100))
                      : 0;

                  return (
                    <div key={`${bucket.label}_${bucket.rangeNote}`} className="space-y-1 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#183D2B]">
                          {bucket.label}{' '}
                          <span className="font-normal text-[#50544C]">
                            ({bucket.rangeNote}{bucket.isPartialPeriod ? ' · partial' : ''})
                          </span>
                        </span>
                        <span className="font-mono tabular-nums text-[#252923]">
                          {formatKg(bucket.recordedKg)} kg offered ·{' '}
                          <span className="text-[#647C50]">{formatKg(bucket.deliveredKg)} kg received</span>
                        </span>
                      </div>
                      <div className="w-full h-2 bg-[#F7F6F0] rounded-full overflow-hidden flex gap-0.5">
                        {recWidth > 0 && (
                          <div
                            className="h-full bg-[#647C50]/45 rounded-l-full"
                            style={{ width: `${recWidth}%` }}
                          />
                        )}
                        {delWidth > 0 && (
                          <div
                            className="h-full bg-[#183D2B] rounded-r-full"
                            style={{ width: `${delWidth}%` }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-5 bg-white p-5 sm:p-6 rounded-xl border border-[#E2DFD2] space-y-3">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#E2DFD2]">
                <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                  Rolling Surplus Estimate
                </h2>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B]">
                  {forecast.hasSufficientData ? 'Statistical estimate' : 'Insufficient data'}
                </span>
              </div>

              {forecast.hasSufficientData ? (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                      <p className="text-[11px] text-[#647C50]">Est. Weekly Pace</p>
                      <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                        {formatKg(forecast.projectedWeeklyKg ?? 0)} kg
                      </p>
                    </div>
                    <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                      <p className="text-[11px] text-[#647C50]">Active-Day Avg</p>
                      <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                        {formatKg(forecast.projectedDailyAvgKg ?? 0)} kg
                      </p>
                    </div>
                  </div>
                  <p className="text-[#50544C] leading-relaxed">{forecast.basisDescription}</p>
                  <p className="text-[11px] text-[#647C50] leading-relaxed">{forecast.limitationNote}</p>
                </div>
              ) : (
                <div className="p-4 rounded-lg bg-[#F7F6F0] border border-dashed border-[#D3DECD] space-y-1.5 text-xs">
                  <p className="font-semibold text-[#183D2B]">Insufficient History for Forecasting</p>
                  <p className="text-[#50544C] leading-relaxed">{forecast.basisDescription}</p>
                  <p className="text-[#647C50] leading-relaxed">{forecast.limitationNote}</p>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
