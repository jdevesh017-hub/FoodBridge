import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  Building2,
  ChevronDown,
  ChevronUp,
  HeartHandshake,
  Leaf,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import {
  AccountContributionSummary,
  CO2E_ILLUSTRATIVE_FACTOR,
  MEAL_PORTION_KG,
  estimateCo2eFromKg,
  estimateMealsFromKg,
  impactService,
} from '../../services/impactService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend/runtimeLoader';
import { formatKg } from '../../services/analyticsService';
import { ImpactStatistics, UserProfile, UserRole } from '../../types';
import { EmptyState } from '../common/EmptyState';

interface ImpactViewProps {
  currentUser?: UserProfile | null;
  currentRole?: UserRole;
  onNavigate?: (view: string) => void;
}

type ImpactSourceFilter = 'combined' | 'demo' | 'live';

const ZERO_LIVE_IMPACT: ImpactStatistics = {
  totalSurplusKgDiverted: 0,
  totalMealsRedistributed: 0,
  completedRescuesCount: 0,
  participatingDonorsCount: 0,
  participatingNgosCount: 0,
  activeVolunteersCount: 0,
  co2EquivalentPreventedKg: 0,
};

export const ImpactView: React.FC<ImpactViewProps> = props => (
  <ImpactViewContent key={JSON.stringify([props.currentRole, props.currentUser?.id])} {...props} />
);

const ImpactViewContent: React.FC<ImpactViewProps> = ({
  currentUser = null,
  currentRole = 'public',
  onNavigate,
}) => {
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [sourceFilter, setSourceFilter] = useState<ImpactSourceFilter>(
    isSupabaseMode ? 'live' : 'combined'
  );
  const [methodologyOpen, setMethodologyOpen] = useState(false);
  const [remoteLiveSummary, setRemoteLiveSummary] = useState<ImpactStatistics>(ZERO_LIVE_IMPACT);
  const [remoteAccountSummary, setRemoteAccountSummary] =
    useState<AccountContributionSummary | null>(null);
  const [loadingRemote, setLoadingRemote] = useState<boolean>(isSupabaseMode);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const revision = useRefreshRevision('impact');
  const [reloadNonce, setReloadNonce] = useState(0);
  const loadSeqRef = useRef(0);

  const isAuthenticated =
    Boolean(currentUser?.id) && currentUser?.role === currentRole &&
    (currentRole === 'donor' || currentRole === 'ngo' || currentRole === 'volunteer');
  const currentUserId = isAuthenticated ? currentUser?.id || '' : '';

  useEffect(() => {
    if (!isSupabaseMode) return;
    setRemoteError(null);

    const seq = ++loadSeqRef.current;
    void getBackendProviderAsync()
      .then((provider) =>
        Promise.all([
          provider.publicImpact.getPublicImpactSummary(),
          currentUserId && provider.publicImpact.getMyImpactSummary
            ? provider.publicImpact.getMyImpactSummary()
            : Promise.resolve(null),
        ])
      )
      .then(([pubStats, acctStats]) => {
        if (loadSeqRef.current !== seq) return;
        setRemoteLiveSummary(pubStats);
        if (acctStats && (acctStats.ownerId !== currentUserId || acctStats.role !== currentRole)) {
          throw new Error('Account changed while loading impact. Please retry.');
        }
        setRemoteAccountSummary(acctStats);
        setRemoteError(null);
      })
      .catch((err) => {
        if (loadSeqRef.current !== seq) return;
        setRemoteLiveSummary(ZERO_LIVE_IMPACT);
        setRemoteAccountSummary(null);
        setRemoteError(
          err instanceof Error
            ? err.message
            : 'Unable to load platform impact data from FoodBridge servers.'
        );
      })
      .finally(() => {
        if (loadSeqRef.current === seq) {
          setLoadingRemote(false);
        }
      });
    return () => { ++loadSeqRef.current; };
  }, [isSupabaseMode, currentUserId, currentRole, reloadNonce, revision]);

  const summary = !isSupabaseMode ? impactService.getCombinedImpactSummary() : null;
  const demo = isSupabaseMode || !summary ? ZERO_LIVE_IMPACT : summary.demoBaseline;
  const live = isSupabaseMode ? remoteLiveSummary : summary!.sessionVerified;

  const accountSummary = isSupabaseMode
    ? remoteAccountSummary
    : isAuthenticated && currentUser
    ? impactService.getAccountContributionSummary(currentUser)
    : null;

  const activeStats = isSupabaseMode
    ? live
    : sourceFilter === 'demo'
    ? demo
    : sourceFilter === 'live'
    ? live
    : {
        totalSurplusKgDiverted: summary!.totalCombinedKg,
        totalMealsRedistributed: summary!.totalCombinedMeals,
        completedRescuesCount: summary!.totalCombinedDeliveries,
        participatingDonorsCount:
          demo.participatingDonorsCount + live.participatingDonorsCount,
        participatingNgosCount: demo.participatingNgosCount + live.participatingNgosCount,
        activeVolunteersCount: demo.activeVolunteersCount + live.activeVolunteersCount,
        co2EquivalentPreventedKg: summary!.totalCombinedCo2eKg,
      };

  const filteredAccountMetrics = accountSummary
    ? !isSupabaseMode && sourceFilter === 'demo'
      ? {
          kg: accountSummary.demoKg,
          meals: estimateMealsFromKg(accountSummary.demoKg),
          co2eKg: estimateCo2eFromKg(accountSummary.demoKg),
          deliveries: accountSummary.demoDeliveriesCount,
        }
      : !isSupabaseMode && sourceFilter === 'live'
      ? {
          kg: accountSummary.liveKg,
          meals: estimateMealsFromKg(accountSummary.liveKg),
          co2eKg: estimateCo2eFromKg(accountSummary.liveKg),
          deliveries: accountSummary.liveDeliveriesCount,
        }
      : {
          kg: accountSummary.totalKg,
          meals: accountSummary.estimatedMeals,
          co2eKg: accountSummary.estimatedCo2eKg,
          deliveries: accountSummary.completedDeliveriesCount,
        }
    : null;

  const isLiveEmpty = sourceFilter === 'live' && live.completedRescuesCount === 0;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header matching completed dashboards */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#E2DFD2] pb-5">
        <div className="space-y-1">
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
            Our Impact
          </h1>
          <p className="text-sm text-[#50544C] max-w-2xl">
            {isSupabaseMode
              ? 'Platform-wide surplus redistribution totals aggregated strictly from verified NGO-confirmed delivery receipts.'
              : 'Platform-wide surplus redistribution totals from NGO-confirmed completed deliveries, with clear separation between demonstration pilot records and live session records.'}
          </p>
        </div>

        {/* Source Filter (local_demo) or Live Data Indicator (supabase) */}
        {isSupabaseMode ? (
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#E8EDE2] text-[#183D2B] text-xs font-semibold self-start md:self-auto">
            <span>Live Platform Data</span>
            {!loadingRemote && !remoteError && (
              <span className="font-mono">({live.completedRescuesCount})</span>
            )}
          </div>
        ) : (
          <div
            role="group"
            aria-label="Impact data source filter"
            className="inline-flex flex-wrap items-center gap-1 bg-[#E8EDE2] p-1 rounded-lg text-xs self-start md:self-auto w-fit max-w-full"
          >
            {(
              [
                { id: 'combined', label: 'Combined' },
                { id: 'demo', label: 'Demo Data' },
                { id: 'live', label: `Live Records (${live.completedRescuesCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSourceFilter(opt.id)}
                aria-pressed={sourceFilter === opt.id}
                className={`px-3 py-1.5 rounded-md font-semibold transition-colors whitespace-nowrap min-h-[36px] cursor-pointer ${
                  sourceFilter === opt.id
                    ? 'bg-white text-[#183D2B]'
                    : 'text-[#50544C] hover:text-[#252923]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {isSupabaseMode && loadingRemote ? (
        <div
          role="status"
          aria-live="polite"
          className="bg-white border border-[#E2DFD2] rounded-xl p-8 flex flex-col items-center justify-center gap-3"
        >
          <div className="w-7 h-7 border-2 border-[#183D2B]/20 border-t-[#183D2B] rounded-full animate-spin" />
          <p className="text-sm text-[#50544C]">Loading verified platform impact metrics...</p>
        </div>
      ) : isSupabaseMode && remoteError ? (
        <div
          role="alert"
          className="bg-white border border-red-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-red-900">Unable to load Our Impact</p>
              <p className="text-xs text-red-800">{remoteError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => { setLoadingRemote(true); setReloadNonce((n) => n + 1); }}
            className="min-h-[40px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg shrink-0 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* Explicit Scope + Source Disclosure Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#50544C]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                {isSupabaseMode
                  ? 'Live Platform Data'
                  : sourceFilter === 'demo'
                  ? 'Demo Data'
                  : sourceFilter === 'live'
                  ? 'Live Records'
                  : 'Platform-Wide · Combined Breakdown'}
              </span>
              {!isSupabaseMode && sourceFilter === 'combined' && (
                <span>
                  Includes {formatKg(demo.totalSurplusKgDiverted)} kg from demonstration pilot records
                  and {formatKg(live.totalSurplusKgDiverted)} kg from live NGO-confirmed deliveries.
                </span>
              )}
              {!isSupabaseMode && sourceFilter === 'demo' && (
                <span>Showing illustrative pilot baseline records only (excluded from live records).</span>
              )}
              {(isSupabaseMode || sourceFilter === 'live') && (
                <span>
                  {isSupabaseMode
                    ? 'Showing verified NGO-confirmed deliveries from live platform records.'
                    : 'Showing NGO-confirmed completed deliveries created in this browser session.'}
                </span>
              )}
            </div>
            <span className="text-[11px]">Scope: Platform-wide aggregate</span>
          </div>

      {/* Live Empty State OR Four Primary Impact Metric Cards */}
      {isLiveEmpty ? (
        <EmptyState
          variant="donor-history"
          compact
          title="No live completed deliveries yet"
          description="Live platform impact updates automatically once a delivery is confirmed as received by an NGO. Cancelled, pending, and unresolved disputed deliveries are excluded."
          actionText={
            onNavigate && currentRole === 'donor'
              ? 'Donate Food'
              : onNavigate && currentRole === 'ngo'
              ? 'Discover Food'
              : onNavigate && currentRole === 'volunteer'
              ? 'Find Deliveries'
              : undefined
          }
          onAction={
            onNavigate && currentRole === 'donor'
              ? () => onNavigate('donor_create')
              : onNavigate && currentRole === 'ngo'
              ? () => onNavigate('ngo_discover')
              : onNavigate && currentRole === 'volunteer'
              ? () => onNavigate('volunteer_available')
              : undefined
          }
        />
      ) : (
        <section aria-label="Platform impact metrics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#647C50]">
              <span>Food Saved (kg)</span>
              <Leaf className="w-4 h-4 text-[#183D2B]" aria-hidden="true" />
            </div>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              {formatKg(activeStats.totalSurplusKgDiverted)}{' '}
              <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
            </p>
            <p className="text-xs text-[#50544C]">Confirmed delivered food weight</p>
          </div>

          <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#647C50]">
              <span>Estimated Meals</span>
              <HeartHandshake className="w-4 h-4 text-[#C77A54]" aria-hidden="true" />
            </div>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              ~{activeStats.totalMealsRedistributed.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#50544C]">
              Illustrative estimate at {Math.round(MEAL_PORTION_KG * 1000)} g/portion (not
              confirmed meals consumed)
            </p>
          </div>

          <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#647C50]">
              <span>Estimated CO₂e Avoided (kg)</span>
              <ShieldCheck className="w-4 h-4 text-[#647C50]" aria-hidden="true" />
            </div>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              {formatKg(activeStats.co2EquivalentPreventedKg)}{' '}
              <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
            </p>
            <p className="text-xs text-[#50544C]">
              Illustrative {CO2E_ILLUSTRATIVE_FACTOR} kg/kg estimate (not measured emissions)
            </p>
          </div>

          <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#647C50]">
              <span>Completed Deliveries</span>
              <Award className="w-4 h-4 text-[#C77A54]" aria-hidden="true" />
            </div>
            <p className="font-editorial text-3xl font-bold text-[#183D2B] tabular-nums">
              {activeStats.completedRescuesCount.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#50544C]">NGO-confirmed completed handovers</p>
          </div>
        </section>
      )}

      {/* Authenticated Account-Specific Contribution (Follows Same Active Source Filter) */}
      {accountSummary && filteredAccountMetrics && (
        <section
          aria-label="Your account contribution"
          className="bg-white rounded-xl border border-[#E2DFD2] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2DFD2]">
            <div>
              <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
                Your Account Contribution
              </h2>
              <p className="text-xs text-[#50544C]">
                Scoped strictly to confirmed completed deliveries for{' '}
                <strong className="text-[#252923]">{accountSummary.organizationOrUserName}</strong>{' '}
                under the active{' '}
                <strong className="text-[#252923]">
                  {sourceFilter === 'demo'
                    ? 'Demo Data'
                    : sourceFilter === 'live'
                    ? 'Live Records'
                    : 'Combined'}
                </strong>{' '}
                filter.
              </p>
            </div>
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded bg-[#E8EDE2] text-[#183D2B] capitalize">
              {accountSummary.role} Scope
            </span>
          </div>

          {filteredAccountMetrics.deliveries === 0 ? (
            <p className="text-xs text-[#50544C]">
              {sourceFilter === 'live'
                ? 'No live completed deliveries confirmed for your account yet. Once an NGO confirms receipt of a live delivery you participated in, it appears here.'
                : 'No completed deliveries confirmed for your account under this filter yet.'}
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                  <p className="text-[11px] text-[#647C50]">Food Saved</p>
                  <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                    {formatKg(filteredAccountMetrics.kg)} kg
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                  <p className="text-[11px] text-[#647C50]">Estimated Meals</p>
                  <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                    ~{filteredAccountMetrics.meals.toLocaleString('en-IN')}
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                  <p className="text-[11px] text-[#647C50]">Estimated CO₂e Avoided</p>
                  <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                    {formatKg(filteredAccountMetrics.co2eKg)} kg
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2]">
                  <p className="text-[11px] text-[#647C50]">Completed Deliveries</p>
                  <p className="font-editorial text-xl font-bold text-[#183D2B] tabular-nums">
                    {filteredAccountMetrics.deliveries}
                  </p>
                </div>
              </div>

              {!isSupabaseMode && sourceFilter === 'combined' && (
                <p className="text-[11px] text-[#50544C]">
                  Account breakdown: {formatKg(accountSummary.demoKg)} kg from demonstration records
                  ({accountSummary.demoDeliveriesCount}) and {formatKg(accountSummary.liveKg)} kg
                  from live session deliveries ({accountSummary.liveDeliveriesCount}).
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Participant Strip */}
      <section
        aria-label="Participating organizations and volunteers"
        className="bg-[#E8EDE2] p-5 sm:p-6 rounded-xl border border-[#D3DECD] space-y-4 text-[#183D2B]"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#647C50]">
              <Building2 className="w-4 h-4 text-[#183D2B]" aria-hidden="true" />
              <span>Food Donors</span>
            </div>
            <p className="font-editorial text-2xl sm:text-3xl font-bold tabular-nums">
              {activeStats.participatingDonorsCount.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#50544C]">Donors with completed handovers</p>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#647C50]">
              <HeartHandshake className="w-4 h-4 text-[#C77A54]" aria-hidden="true" />
              <span>NGO Partners</span>
            </div>
            <p className="font-editorial text-2xl sm:text-3xl font-bold tabular-nums">
              {activeStats.participatingNgosCount.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#50544C]">NGOs confirming completed receipts</p>
          </div>

          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#647C50]">
              <Truck className="w-4 h-4 text-[#647C50]" aria-hidden="true" />
              <span>Volunteers</span>
            </div>
            <p className="font-editorial text-2xl sm:text-3xl font-bold tabular-nums">
              {activeStats.activeVolunteersCount.toLocaleString('en-IN')}
            </p>
            <p className="text-xs text-[#50544C]">Volunteers with completed rescues</p>
          </div>
        </div>

        <p className="text-[11px] text-[#50544C] border-t border-[#D3DECD] pt-3">
          {isSupabaseMode
            ? 'Participant counts reflect unique Donor, NGO, and Volunteer accounts with at least one NGO-confirmed completed rescue (distinct from total registered accounts).'
            : 'Participant counts reflect unique donor, NGO, and volunteer IDs tied to NGO-confirmed completed deliveries (for Live Records) alongside the static pilot demonstration baseline.'}
        </p>
      </section>

      {/* Expandable Methodology Section */}
      <section className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
        <button
          type="button"
          onClick={() => setMethodologyOpen((prev) => !prev)}
          aria-expanded={methodologyOpen}
          className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[#F7F6F0]/60 transition-colors cursor-pointer"
        >
          <span className="font-editorial text-base sm:text-lg font-bold text-[#183D2B]">
            How we calculate impact
          </span>
          {methodologyOpen ? (
            <ChevronUp className="w-4 h-4 text-[#50544C]" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#50544C]" aria-hidden="true" />
          )}
        </button>

        {methodologyOpen && (
          <div className="px-5 pb-5 pt-2 border-t border-[#E2DFD2] grid grid-cols-1 md:grid-cols-3 gap-5 text-xs text-[#50544C]">
            <div className="space-y-1">
              <p className="font-semibold text-[#183D2B]">1. Eligible Deliveries Only</p>
              <p className="leading-relaxed">
                Only NGO-confirmed completed deliveries without unresolved discrepancy or dispute
                reports are counted. Each donation and receipt ID is deduplicated so repeat
                renders or role switches never double count totals.
              </p>
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-[#183D2B]">2. Illustrative Meal-Equivalent Estimate</p>
              <p className="leading-relaxed">
                Estimated meals are an illustrative planning figure calculated from confirmed
                delivered weight using <code className="font-mono text-[#252923]">Math.round(kg / 0.35)</code>{' '}
                (350 g per portion), not a headcount of meals consumed.
              </p>
            </div>
            <div className="space-y-1">
              <p className="font-semibold text-[#183D2B]">3. Illustrative CO₂e Factor</p>
              <p className="leading-relaxed">
                Estimated CO₂e avoided uses an illustrative {CO2E_ILLUSTRATIVE_FACTOR} kg CO₂e per
                kg food factor rounded to 2 decimal places. Actual climate impact varies by food
                category, transport distance, and local waste-disposal baseline.
              </p>
            </div>
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
};
