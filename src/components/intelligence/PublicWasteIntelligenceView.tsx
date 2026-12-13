import React from 'react';
import { UserRole } from '../../types';
import { DEMO_BASELINE_STATS } from '../../services/seedData';
import { ArrowRight, BarChart3, Calendar, HeartHandshake, Info, ShieldCheck } from 'lucide-react';

interface PublicWasteIntelligenceViewProps {
  currentRole?: UserRole;
  onNavigate?: (view: string) => void;
  onOpenAuth?: (tab: 'signin' | 'register') => void;
}

const EXAMPLE_CATEGORY_MIX = [
  { label: 'Prepared Cooked Meals', share: '41%', note: 'Often clustered around meal service close' },
  { label: 'Fresh Produce', share: '22%', note: 'Short shelf life requiring timely collection' },
  { label: 'Packaged Dry Food', share: '17%', note: 'Pantry stock rotation surpluses' },
  { label: 'Bakery & Grains', share: '12%', note: 'End-of-day bake leftovers' },
  { label: 'Dairy & Chilled', share: '8%', note: 'Requires refrigerated transit' },
];

export const PublicWasteIntelligenceView: React.FC<PublicWasteIntelligenceViewProps> = ({
  currentRole = 'public',
  onNavigate,
  onOpenAuth,
}) => {
  const handleGetStarted = () => {
    if (currentRole === 'volunteer' && onNavigate) {
      onNavigate('volunteer_dashboard');
      return;
    }
    if (onOpenAuth) {
      onOpenAuth('register');
    } else if (onNavigate) {
      onNavigate('register');
    }
  };

  return (
    <div className="bg-[#F7F6F0] text-[#252923]">
      {/* Simple Hero */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 sm:py-16 border-b border-[#E2DFD2]">
        <div className="max-w-3xl space-y-5">
          <h1 className="font-editorial text-3xl sm:text-5xl font-bold text-[#183D2B] tracking-tight leading-tight">
            Practical surplus tracking to prevent food waste before it happens.
          </h1>
          <p className="text-base sm:text-lg text-[#50544C] leading-relaxed">
            FoodBridge helps kitchens understand recurring surplus categories and weekdays, while
            giving partner NGOs a clear view of their daily food requirements and incoming deliveries.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={handleGetStarted}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] transition-colors rounded-lg min-h-[44px] cursor-pointer"
            >
              <span>{currentRole === 'volunteer' ? 'Return to Volunteer Portal' : 'Get Started'}</span>
              <ArrowRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* 3 Core Explanations */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 border-b border-[#E2DFD2]">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white p-6 rounded-xl border border-[#E2DFD2] space-y-2.5">
            <BarChart3 className="w-5 h-5 text-[#183D2B]" aria-hidden="true" />
            <h2 className="font-editorial text-xl font-bold text-[#183D2B]">Understand Surplus</h2>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Food donors see their own logged surplus weights, verified deliveries, and category
              mix across 7, 30, or 90 days in one place.
            </p>
          </div>

          <div className="bg-white p-6 rounded-xl border border-[#E2DFD2] space-y-2.5">
            <Calendar className="w-5 h-5 text-[#C77A54]" aria-hidden="true" />
            <h2 className="font-editorial text-xl font-bold text-[#183D2B]">Plan Better</h2>
            <p className="text-sm text-[#50544C] leading-relaxed">
              Kitchens can separate isolated single-day spikes from multi-date weekday surpluses to
              adjust prep quantities realistically over time.
            </p>
          </div>

          <div className="bg-white p-6 rounded-xl border border-[#E2DFD2] space-y-2.5">
            <HeartHandshake className="w-5 h-5 text-[#647C50]" aria-hidden="true" />
            <h2 className="font-editorial text-xl font-bold text-[#183D2B]">Match Local Needs</h2>
            <p className="text-sm text-[#50544C] leading-relaxed">
              NGO kitchens manage category targets, compare daily requests against confirmed
              receipts, and highlight unmet nutritional gaps.
            </p>
          </div>
        </div>
      </section>

      {/* Transparent Rule-Based Insights + Labeled Aggregate Illustration */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-8">
        <div className="bg-white p-6 sm:p-8 rounded-xl border border-[#E2DFD2] grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 space-y-3">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#183D2B]">
              <ShieldCheck className="w-4 h-4 text-[#647C50]" aria-hidden="true" />
              <span>How Rule-Based Insights Work</span>
            </div>
            <h2 className="font-editorial text-2xl font-bold text-[#183D2B]">
              Traceable threshold rules instead of black-box guesses
            </h2>
            <p className="text-sm text-[#50544C] leading-relaxed">
              FoodBridge does not use external AI predictions or hidden confidence scores. Each
              signed-in donor organization sees transparent threshold rules computed directly from
              its own logged batches. A minimum dataset of <strong>3 valid (non-cancelled) listings</strong>{' '}
              is required before insights unlock, and each individual rule applies its own pattern
              evidence threshold: category focus requires at least <strong>2 listings</strong> in that
              category, while a recurring weekday pattern requires at least <strong>2 listings across 2 separate calendar dates</strong>{' '}
              representing 30% or more of period volume. High volume on a single calendar date is
              labeled separately as a single-day peak rather than a recurring pattern.
            </p>
            <p className="text-xs text-[#647C50]">
              Organization-specific analytics and demand requests are accessible only after signing
              in as a Donor or NGO.
            </p>
          </div>

          <div className="lg:col-span-6 bg-[#F7F6F0] p-5 rounded-xl border border-[#E2DFD2] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#183D2B]">
                <Info className="w-3.5 h-3.5 text-[#647C50]" aria-hidden="true" />
                <span>Example Illustration (Sample Pilot Data)</span>
              </span>
              <span className="font-mono text-xs text-[#50544C]">
                {DEMO_BASELINE_STATS.totalSurplusKgDiverted.toLocaleString()} kg pilot reference
              </span>
            </div>

            <div className="divide-y divide-[#E2DFD2] text-xs">
              {EXAMPLE_CATEGORY_MIX.map((row) => (
                <div key={row.label} className="py-2 flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-[#183D2B]">{row.label}</p>
                    <p className="text-[11px] text-[#50544C]">{row.note}</p>
                  </div>
                  <span className="font-mono font-bold text-[#183D2B] shrink-0">{row.share}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
