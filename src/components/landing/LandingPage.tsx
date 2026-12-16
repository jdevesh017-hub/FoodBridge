import { useRefreshRevision } from '../../hooks/useRealtimeRefresh';
import React, { useEffect, useState } from 'react';
import { impactService } from '../../services/impactService';
import { formatKg } from '../../services/analyticsService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend';
import { ArrowRight, Building2, HeartHandshake, MapPin, PackagePlus, Truck } from 'lucide-react';
import { CountUp } from '../common/motion/CountUp';
import { ImpactStatistics, UserRole } from '../../types';

interface LandingPageProps {
  currentRole?: UserRole;
  onNavigate: (view: string) => void;
  onOpenAuth: (tab?: 'signin' | 'register', preselectedRole?: 'donor' | 'ngo' | 'volunteer') => void;
}

export const LandingPage: React.FC<LandingPageProps> = ({
  currentRole = 'public',
  onNavigate,
  onOpenAuth,
}) => {
  const isSupabaseMode = resolveBackendMode() === 'supabase';
  const [liveImpact, setLiveImpact] = useState<ImpactStatistics | null>(null);
  const [loadingLiveImpact, setLoadingLiveImpact] = useState<boolean>(isSupabaseMode);
  const [liveImpactError, setLiveImpactError] = useState<string | null>(null);
  const revision = useRefreshRevision('impact');
  const [impactRetryTick, setImpactRetryTick] = useState(0);

  useEffect(() => {
    if (!isSupabaseMode) return;
    let active = true;
    void getBackendProviderAsync()
      .then((provider) => provider.publicImpact.getPublicImpactSummary())
      .then((stats) => {
        if (!active) return;
        setLiveImpact(stats);
        setLiveImpactError(null);
      })
      .catch((err) => {
        if (!active) return;
        setLiveImpact(null);
        setLiveImpactError(
          err instanceof Error ? err.message : 'Unable to load live platform metrics.'
        );
      })
      .finally(() => {
        if (active) setLoadingLiveImpact(false);
      });
    return () => {
      active = false;
    };
  }, [isSupabaseMode, impactRetryTick, revision]);

  const summary = !isSupabaseMode ? impactService.getCombinedImpactSummary() : null;
  const demoStats = summary?.demoBaseline;
  const sessionStats = summary?.sessionVerified;

  const totalKg = isSupabaseMode
    ? liveImpact?.totalSurplusKgDiverted ?? 0
    : (demoStats?.totalSurplusKgDiverted ?? 0) + (sessionStats?.totalSurplusKgDiverted ?? 0);
  const totalMeals = isSupabaseMode
    ? liveImpact?.totalMealsRedistributed ?? 0
    : summary!.totalCombinedMeals;
  const totalDeliveries = isSupabaseMode
    ? liveImpact?.completedRescuesCount ?? 0
    : (demoStats?.completedRescuesCount ?? 0) + (sessionStats?.completedRescuesCount ?? 0);

  const handleDonateClick = () => {
    if (currentRole === 'donor') {
      onNavigate('donor_dashboard');
    } else {
      onOpenAuth('register', 'donor');
    }
  };

  const handleGetStartedClick = () => {
    if (currentRole === 'donor') {
      onNavigate('donor_dashboard');
    } else if (currentRole === 'ngo') {
      onNavigate('ngo_overview');
    } else if (currentRole === 'volunteer') {
      onNavigate('volunteer_dashboard');
    } else {
      onOpenAuth('register');
    }
  };

  const handleRoleAction = (targetRole: 'donor' | 'ngo' | 'volunteer', targetView: string) => {
    if (currentRole === targetRole) {
      onNavigate(targetView);
    } else {
      onOpenAuth('register', targetRole);
    }
  };

  const handleScrollToHowItWorks = () => {
    const el = document.getElementById('how_it_works');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
    } else {
      onNavigate('how_it_works');
    }
  };

  return (
    <div className="bg-[#F7F6F0]">
      {/* 1. HERO SECTION */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-10 sm:pt-12 sm:pb-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          <div className="lg:col-span-6 space-y-5">
            <h1 className="font-editorial text-4xl sm:text-5xl lg:text-[3.25rem] font-bold text-[#183D2B] leading-[1.12] tracking-tight text-balance">
              Good food deserves a{' '}
              <span className="italic font-normal text-[#C77A54]">second chance</span>.
            </h1>

            <p className="text-base sm:text-lg text-[#50544C] max-w-xl leading-relaxed">
              FoodBridge connects restaurants, hotels, and kitchens with verified NGOs and volunteer drivers so safe
              surplus meals reach local communities instead of going to waste.
            </p>

            <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-3.5">
              <button
                type="button"
                onClick={handleDonateClick}
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg border border-transparent min-h-[44px] cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
              >
                <span>Donate Food</span>
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={handleScrollToHowItWorks}
                className="inline-flex items-center justify-center px-6 py-2.5 text-sm font-semibold text-[#183D2B] bg-white hover:bg-[#E8EDE2] transition-colors rounded-lg border border-[#E2DFD2] min-h-[44px] cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
              >
                How It Works
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="rounded-xl overflow-hidden border border-[#E2DFD2] bg-[#E8EDE2] aspect-[3/2]">
              <img
                src="/images/hero_food_redistribution_1794331332502.webp"
                alt="Community volunteers packing fresh nutritious meals"
                width={800}
                height={533}
                fetchPriority="high"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2. SIMPLE IMPACT STRIP */}
      <section aria-label="Platform impact summary" className="border-y border-[#E2DFD2] bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-9 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 sm:divide-x sm:divide-[#E2DFD2]">
            <div className="sm:pr-6 space-y-1">
              <p className="text-xs font-medium text-[#647C50]">Food Saved</p>
              <p className="font-editorial text-3xl sm:text-4xl font-bold text-[#183D2B] tabular-nums">
                {isSupabaseMode ? (
                  loadingLiveImpact || liveImpactError ? '—' : formatKg(totalKg)
                ) : (
                  <CountUp end={totalKg} />
                )}{' '}
                <span className="text-base font-sans font-normal text-[#50544C]">kg</span>
              </p>
            </div>

            <div className="sm:px-6 space-y-1">
              <p className="text-xs font-medium text-[#647C50]">Meals Provided</p>
              <p className="font-editorial text-3xl sm:text-4xl font-bold text-[#183D2B] tabular-nums">
                {isSupabaseMode ? (
                  loadingLiveImpact || liveImpactError
                    ? '—'
                    : totalMeals.toLocaleString('en-IN')
                ) : (
                  <CountUp end={totalMeals} />
                )}
              </p>
            </div>

            <div className="sm:pl-6 space-y-1">
              <p className="text-xs font-medium text-[#647C50]">Completed Deliveries</p>
              <p className="font-editorial text-3xl sm:text-4xl font-bold text-[#183D2B] tabular-nums">
                {isSupabaseMode ? (
                  loadingLiveImpact || liveImpactError
                    ? '—'
                    : totalDeliveries.toLocaleString('en-IN')
                ) : (
                  <CountUp end={totalDeliveries} />
                )}
              </p>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2DFD2] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#50544C]">
            {isSupabaseMode ? (
              <div className="flex flex-wrap items-center gap-2">
                {liveImpactError ? (
                  <>
                    <span className="inline-block px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-900 font-semibold text-[11px]">
                      Live Data Unavailable
                    </span>
                    <span className="text-red-800">{liveImpactError}</span>
                    <button
                      type="button"
                      onClick={() => { setLoadingLiveImpact(true); setImpactRetryTick((n) => n + 1); }}
                      className="font-semibold text-[#183D2B] underline cursor-pointer"
                    >
                      Retry
                    </button>
                  </>
                ) : (
                  <>
                    <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                      Live Data
                    </span>
                    <span>
                      {loadingLiveImpact
                        ? 'Loading NGO-confirmed deliveries from live platform records...'
                        : 'Showing verified NGO-confirmed deliveries from live platform records (350 g/meal illustrative estimate).'}
                    </span>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-block px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold text-[11px]">
                  Demo Data
                </span>
                <span>
                  Totals include {(demoStats?.totalSurplusKgDiverted ?? 0).toLocaleString('en-US')} kg of sample pilot data
                  and {(sessionStats?.totalSurplusKgDiverted ?? 0).toLocaleString('en-US')} kg from live session deliveries.
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => onNavigate('impact')}
              className="text-[#183D2B] font-semibold hover:underline text-left sm:text-right shrink-0 cursor-pointer"
            >
              View full impact →
            </button>
          </div>
        </div>
      </section>

      {/* 3. HOW IT WORKS */}
      <section
        id="how_it_works"
        className="scroll-mt-24 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-14 space-y-8"
      >
        <div className="max-w-2xl space-y-2">
          <h2 className="font-editorial text-3xl sm:text-4xl font-bold text-[#183D2B]">
            How It Works
          </h2>
          <p className="text-sm sm:text-base text-[#50544C]">
            Three simple steps move surplus food from commercial kitchens to community tables.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] gap-6 md:gap-4 items-start">
          <div className="space-y-2.5">
            <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#183D2B] flex items-center justify-center">
              <PackagePlus className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-editorial text-xl font-bold text-[#183D2B]">1. Donate</h3>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Kitchens list surplus food with quantity, storage type, and pickup deadline.
            </p>
          </div>

          <div className="hidden md:flex items-center justify-center pt-3 text-[#647C50]/70" aria-hidden="true">
            <ArrowRight className="w-5 h-5" />
          </div>

          <div className="space-y-2.5">
            <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#C77A54] flex items-center justify-center">
              <MapPin className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-editorial text-xl font-bold text-[#183D2B]">2. Connect</h3>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Local NGOs browse nearby listings and reserve meals for their community.
            </p>
          </div>

          <div className="hidden md:flex items-center justify-center pt-3 text-[#647C50]/70" aria-hidden="true">
            <ArrowRight className="w-5 h-5" />
          </div>

          <div className="space-y-2.5">
            <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#647C50] flex items-center justify-center">
              <Truck className="w-5 h-5" aria-hidden="true" />
            </div>
            <h3 className="font-editorial text-xl font-bold text-[#183D2B]">3. Deliver</h3>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Volunteer couriers pick up the food, verify handling checks, and deliver it.
            </p>
          </div>
        </div>
      </section>

      {/* 4. WHO CAN PARTICIPATE */}
      <section className="border-t border-[#E2DFD2] bg-[#E8EDE2]/45">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-14 space-y-8">
          <div className="max-w-2xl space-y-2">
            <h2 className="font-editorial text-3xl sm:text-4xl font-bold text-[#183D2B]">
              Who Can Participate
            </h2>
            <p className="text-sm sm:text-base text-[#50544C]">
              FoodBridge brings together three roles to make local food redistribution dependable.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Donors */}
            <div className="bg-white border border-[#E2DFD2] rounded-xl p-6 flex flex-col justify-between space-y-5">
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#183D2B] flex items-center justify-center">
                  <Building2 className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-editorial text-xl font-bold text-[#183D2B]">Donors</h3>
                <p className="text-sm text-[#50544C] leading-relaxed">
                  Restaurants, hotels, and bakeries can list safe surplus food in minutes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRoleAction('donor', 'donor_dashboard')}
                className="w-full py-2.5 px-4 text-sm font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg transition-colors min-h-[44px] whitespace-nowrap cursor-pointer"
              >
                Join as Donor
              </button>
            </div>

            {/* NGOs */}
            <div className="bg-white border border-[#E2DFD2] rounded-xl p-6 flex flex-col justify-between space-y-5">
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#C77A54] flex items-center justify-center">
                  <HeartHandshake className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-editorial text-xl font-bold text-[#183D2B]">NGOs</h3>
                <p className="text-sm text-[#50544C] leading-relaxed">
                  Shelters and community kitchens can find nearby food and confirm intake.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRoleAction('ngo', 'ngo_overview')}
                className="w-full py-2.5 px-4 text-sm font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg transition-colors min-h-[44px] whitespace-nowrap cursor-pointer"
              >
                Join as NGO
              </button>
            </div>

            {/* Volunteers */}
            <div className="bg-white border border-[#E2DFD2] rounded-xl p-6 flex flex-col justify-between space-y-5">
              <div className="space-y-2.5">
                <div className="w-10 h-10 rounded-lg bg-[#E8EDE2] text-[#647C50] flex items-center justify-center">
                  <Truck className="w-5 h-5" aria-hidden="true" />
                </div>
                <h3 className="font-editorial text-xl font-bold text-[#183D2B]">Volunteers</h3>
                <p className="text-sm text-[#50544C] leading-relaxed">
                  Local drivers and riders can claim nearby runs and deliver food safely.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleRoleAction('volunteer', 'volunteer_dashboard')}
                className="w-full py-2.5 px-4 text-sm font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg transition-colors min-h-[44px] whitespace-nowrap cursor-pointer"
              >
                Join as Volunteer
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 5. WASTE INTELLIGENCE FEATURE */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-11 sm:py-14">
        <div className="bg-white border border-[#E2DFD2] rounded-xl p-6 sm:p-7 flex flex-col md:flex-row md:items-center justify-between gap-5">
          <div className="max-w-2xl space-y-1.5">
            <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#183D2B]">
              Waste Intelligence
            </h2>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Track past donations to spot recurring surplus and plan better kitchen portions.
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('intelligence')}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg transition-colors min-h-[44px] shrink-0 cursor-pointer"
          >
            <span>Explore Waste Intelligence</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </section>

      {/* 6. FINAL CALL TO ACTION */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pb-12 sm:pb-14">
        <div className="bg-[#183D2B] text-[#F7F6F0] rounded-xl px-6 py-9 sm:px-10 sm:py-11 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="max-w-xl space-y-1.5">
            <h2 className="font-editorial text-2xl sm:text-3xl font-bold text-white">
              Help good food reach the right table.
            </h2>
            <p className="text-sm sm:text-base text-[#D3DECD] leading-relaxed">
              Register as a food donor, NGO partner, or volunteer courier to start coordinating local food rescues.
            </p>
          </div>

          <button
            type="button"
            onClick={handleGetStartedClick}
            className="inline-flex items-center justify-center gap-2 px-6 py-2.5 text-sm font-semibold text-[#183D2B] bg-[#F7F6F0] hover:bg-white rounded-lg transition-colors min-h-[44px] shrink-0 cursor-pointer"
          >
            <span>Get Started</span>
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </section>
    </div>
  );
};
