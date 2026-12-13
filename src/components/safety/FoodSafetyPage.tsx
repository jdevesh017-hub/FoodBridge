import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FileText,
  Info,
  ShieldCheck,
  Thermometer,
} from 'lucide-react';
import {
  DOCUMENTED_SAFETY_THRESHOLDS,
  DocumentedRuleThreshold,
  FSSAI_LEGAL_CITATIONS,
} from '../../services/fssaiSafetyRules';
import { UserRole } from '../../types';

interface FoodSafetyPageProps {
  currentRole?: UserRole;
}

interface LimitRow {
  key: string;
  label: string;
  stageNote: string;
  threshold: DocumentedRuleThreshold;
  comparator: string;
}

const FOOD_SAFETY_LIMIT_ROWS: LimitRow[] = [
  {
    key: 'minHotHoldingTempC',
    label: 'Hot-held cooked food (kitchen listing & pickup check)',
    stageNote:
      'Recorded >= 65°C at kitchen listing and pickup handover. Transit handling notes cite keeping food >= 60°C above the danger zone.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.minHotHoldingTempC,
    comparator: '>=',
  },
  {
    key: 'maxColdHoldingTempC',
    label: 'Chilled & refrigerated food',
    stageNote: 'Applies to point-in-time temperature checks recorded at listing and pickup.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxColdHoldingTempC,
    comparator: '<=',
  },
  {
    key: 'maxFrozenTempC',
    label: 'Frozen food storage',
    stageNote: 'Triggers manual review if a recorded temperature exceeds -18°C.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC,
    comparator: '<=',
  },
  {
    key: 'maxAmbientTempC',
    label: 'Ambient dry food storage',
    stageNote: 'Cool, dry storage guideline for sealed non-perishable lots.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxAmbientTempC,
    comparator: '<=',
  },
  {
    key: 'maxHotHeldHours',
    label: 'Hot-held ready-to-eat holding window',
    stageNote: 'Prototype dispatch/holding cap measured from donor-recorded preparation time.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxHotHeldHours,
    comparator: '<=',
  },
  {
    key: 'maxAmbientPerishableHours',
    label: 'Ambient perishable exposure limit (5°C–60°C danger zone)',
    stageNote: 'Prototype cap for perishable meals or dairy recorded without thermal or cold control.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxAmbientPerishableHours,
    comparator: '<=',
  },
  {
    key: 'maxRefrigeratedCookedHours',
    label: 'Chilled cooked food holding window',
    stageNote: 'Prototype cap for chilled cooked food recorded <= 5°C at listing and handover.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxRefrigeratedCookedHours,
    comparator: '<=',
  },
  {
    key: 'maxBakeryShelfHours',
    label: 'Uncut bakery & dry grains window',
    stageNote: 'Prototype guideline for dry items protected from moisture and pests.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxBakeryShelfHours,
    comparator: '<=',
  },
  {
    key: 'maxFreshProduceDays',
    label: 'Fresh uncut produce window',
    stageNote: 'Unverified prototype estimate pending local ambient climate verification.',
    threshold: DOCUMENTED_SAFETY_THRESHOLDS.maxFreshProduceDays,
    comparator: '<=',
  },
];

interface RoleResponsibility {
  role: 'donor' | 'ngo' | 'volunteer';
  title: string;
  summary: string;
}

const ROLE_RESPONSIBILITIES: RoleResponsibility[] = [
  {
    role: 'donor',
    title: 'Donors',
    summary:
      'Accurately record preparation time, storage condition, temperature (where required), packaging status, ingredients, and allergen labels before posting surplus.',
  },
  {
    role: 'ngo',
    title: 'NGOs',
    summary:
      'Review food details and safety warnings prior to claiming, physically inspect incoming food upon delivery, and report any weight or quality discrepancies.',
  },
  {
    role: 'volunteer',
    title: 'Volunteers',
    summary:
      'Verify pickup condition and temperature when prompted, transport lots using appropriate insulated or clean containers, and report any handling issues immediately.',
  },
];

function getRuleClassificationLabel(
  status: DocumentedRuleThreshold['verificationStatus']
): { label: string; isRegulatory: boolean } {
  if (status === 'verified_official_standard') {
    return { label: 'Regulatory Reference', isRegulatory: true };
  }
  return { label: 'FoodBridge Prototype Rule', isRegulatory: false };
}

export const FoodSafetyPage: React.FC<FoodSafetyPageProps> = ({ currentRole = 'public' }) => {
  const [referencesOpen, setReferencesOpen] = useState(false);

  const orderedResponsibilities = [...ROLE_RESPONSIBILITIES].sort((a, b) => {
    if (a.role === currentRole) return -1;
    if (b.role === currentRole) return 1;
    return 0;
  });

  const hotMin = DOCUMENTED_SAFETY_THRESHOLDS.minHotHoldingTempC.value;
  const coldMax = DOCUMENTED_SAFETY_THRESHOLDS.maxColdHoldingTempC.value;
  const frozenMax = DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC.value;
  const hotHours = DOCUMENTED_SAFETY_THRESHOLDS.maxHotHeldHours.value;
  const ambientHours = DOCUMENTED_SAFETY_THRESHOLDS.maxAmbientPerishableHours.value;
  const chilledHours = DOCUMENTED_SAFETY_THRESHOLDS.maxRefrigeratedCookedHours.value;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
      {/* Header matching completed dashboards */}
      <div className="pb-5 border-b border-[#E2DFD2] space-y-1.5">
        <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
          Food Safety
        </h1>
        <p className="text-sm text-[#50544C] max-w-3xl">
          Safe food handling is everyone&apos;s responsibility — shared between food donors,
          volunteer drivers, and receiving NGO teams at every handover.
        </p>
      </div>

      {/* Three Core Safety Pillars */}
      <section aria-label="Core food safety areas" className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#E8EDE2] flex items-center justify-center text-[#183D2B]">
            <Thermometer className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
            Safe Food Temperature
          </h2>
          <p className="text-xs text-[#50544C] leading-relaxed">
            Hot cooked meals must stay at <strong>{hotMin}°C or above</strong> at listing and
            pickup, chilled items at <strong>{coldMax}°C or below</strong>, and frozen items at{' '}
            <strong>{frozenMax}°C or below</strong>. Perishable prepared meals and dairy require a
            logged temperature check.
          </p>
        </div>

        <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#E8EDE2] flex items-center justify-center text-[#183D2B]">
            <Clock className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
            Safe Storage Time
          </h2>
          <p className="text-xs text-[#50544C] leading-relaxed">
            Hot-held meals must be collected and served within <strong>{hotHours} hours</strong> of
            preparation. Perishables left at room temperature are capped at{' '}
            <strong>{ambientHours} hours</strong>, while chilled cooked food kept refrigerated at
            listing and pickup is capped at <strong>{chilledHours} hours</strong>.
          </p>
        </div>

        <div className="bg-white p-5 rounded-xl border border-[#E2DFD2] space-y-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#E8EDE2] flex items-center justify-center text-[#183D2B]">
            <FileText className="w-4 h-4" aria-hidden="true" />
          </div>
          <h2 className="font-editorial text-lg font-bold text-[#183D2B]">
            Ingredients &amp; Allergens
          </h2>
          <p className="text-xs text-[#50544C] leading-relaxed">
            Donors disclose ingredients and confirm allergen labelling (gluten, dairy, nuts, soy,
            eggs) before publishing. Receiving NGOs review allergen disclosures and packaging seals
            before serving food to beneficiaries.
          </p>
        </div>
      </section>

      {/* Compact Decision-Support Notice */}
      <section
        aria-label="Decision support disclaimer"
        className="p-4 sm:p-5 bg-[#E8EDE2] rounded-xl border border-[#D3DECD] flex items-start gap-3 text-xs text-[#252923]"
      >
        <Info className="w-4 h-4 text-[#183D2B] shrink-0 mt-0.5" aria-hidden="true" />
        <p className="leading-relaxed text-[#50544C]">
          <strong className="text-[#183D2B]">Decision-support checks only:</strong> FoodBridge&apos;s
          automated checks screen point-in-time recorded preparation timestamps, storage conditions,
          and self-reported temperatures against configured limits. Neither visual inspection nor
          software checks verify continuous transit temperatures or certify microbiological safety.
        </p>
      </section>

      {/* Role-Specific Responsibilities (Authenticated User's Role Shown First) */}
      <section aria-label="Role responsibilities" className="space-y-3">
        <div>
          <h2 className="font-editorial text-lg sm:text-xl font-bold text-[#183D2B]">
            Role Responsibilities
          </h2>
          <p className="text-xs text-[#50544C]">
            Clear handoff accountability at listing, collection, and delivery confirmation.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {orderedResponsibilities.map((item) => {
            const isCurrentRole = item.role === currentRole;
            return (
              <div
                key={item.role}
                className={`p-4 rounded-xl border space-y-1.5 ${
                  isCurrentRole
                    ? 'bg-white border-[#183D2B]'
                    : 'bg-white border-[#E2DFD2]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-sm text-[#183D2B]">{item.title}</h3>
                  {isCurrentRole && (
                    <span className="px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] text-[11px] font-semibold">
                      Your Role
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#50544C] leading-relaxed">{item.summary}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Food Safety Limits Table Read Directly From Validation Engine Config */}
      <section
        aria-label="Food safety limits"
        className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-[#E2DFD2] bg-[#F7F6F0] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-editorial text-lg sm:text-xl font-bold text-[#183D2B]">
              Food Safety Limits
            </h2>
            <p className="text-xs text-[#50544C]">
              Read directly from FoodBridge&apos;s validation rules configuration, distinguishing
              verified regulatory requirements from FoodBridge prototype rules.
            </p>
          </div>
          <span className="text-[11px] text-[#647C50] font-medium">
            {FOOD_SAFETY_LIMIT_ROWS.length} active rule limits
          </span>
        </div>

        <div className="divide-y divide-[#E2DFD2] text-xs">
          {FOOD_SAFETY_LIMIT_ROWS.map((row) => {
            const classification = getRuleClassificationLabel(row.threshold.verificationStatus);
            return (
              <div
                key={row.key}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#252923]">{row.label}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        classification.isRegulatory
                          ? 'bg-[#E8EDE2] text-[#183D2B]'
                          : 'bg-[#F7F6F0] text-[#50544C] border border-[#E2DFD2]'
                      }`}
                    >
                      {classification.label}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#50544C]">{row.stageNote}</p>
                </div>

                <div className="sm:text-right shrink-0">
                  <span className="font-mono font-bold text-sm text-[#183D2B] tabular-nums">
                    {row.comparator} {row.threshold.value} {row.threshold.unit}
                  </span>
                  <p className="text-[10px] text-[#647C50]">{row.threshold.sourceDoc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Accessible Expandable Regulatory References With Official Source Links */}
      <section className="bg-white rounded-xl border border-[#E2DFD2] overflow-hidden">
        <button
          type="button"
          onClick={() => setReferencesOpen((prev) => !prev)}
          aria-expanded={referencesOpen}
          className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[#F7F6F0]/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#183D2B]" aria-hidden="true" />
            <span className="font-editorial text-base font-bold text-[#183D2B]">
              Regulatory &amp; Reference Sources
            </span>
          </div>
          {referencesOpen ? (
            <ChevronUp className="w-4 h-4 text-[#50544C]" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-4 h-4 text-[#50544C]" aria-hidden="true" />
          )}
        </button>

        {referencesOpen && (
          <div className="px-5 pb-5 pt-2 border-t border-[#E2DFD2] space-y-3 text-xs text-[#50544C]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] space-y-1.5">
                <p className="font-semibold text-[#183D2B]">{FSSAI_LEGAL_CITATIONS.hotHolding}</p>
                <p>
                  Schedule 4 (Licensing and Registration of Food Businesses Regulations, 2011) sets
                  general hygiene and 65°C hot-holding / 5°C cold-holding catering limits; Surplus
                  Food Regulations, 2019 (Schedule I) specify safe hot/cold handling and container
                  hygiene for donated surplus food.
                </p>
                <a
                  href="https://www.fssai.gov.in/cms/food-safety-and-standards-regulations.php"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#183D2B] hover:underline"
                >
                  <span>FSSAI Official Regulations</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </div>

              <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] space-y-1.5">
                <p className="font-semibold text-[#183D2B]">{FSSAI_LEGAL_CITATIONS.frozenHolding}</p>
                <p>
                  FAO/WHO Codex Alimentarius Code of Hygienic Practice for Precooked and Cooked
                  Foods in Mass Catering (CXC 39-1993) specifies -18°C or lower for frozen
                  storage and temperature-danger-zone control across mass catering.
                </p>
                <a
                  href="https://www.fao.org/fao-who-codexalimentarius/codex-texts/codes-of-practice/en/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#183D2B] hover:underline"
                >
                  <span>Codex Alimentarius Codes of Practice (FAO/WHO)</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </div>

              <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] space-y-1.5">
                <p className="font-semibold text-[#183D2B]">{FSSAI_LEGAL_CITATIONS.timeControl}</p>
                <p>
                  Time limits shown in FoodBridge (4-hour hot-held window, 2-hour ambient perishable
                  cap, 48-hour chilled cooked cap, 72-hour bakery rule, and 5-day produce estimate)
                  are configurable prototype operational rules informed by food-service hygiene
                  practices rather than fixed statutory expiry times.
                </p>
              </div>

              <div className="p-3 rounded-lg bg-[#F7F6F0] border border-[#E2DFD2] space-y-1.5">
                <p className="font-semibold text-[#183D2B]">{FSSAI_LEGAL_CITATIONS.labeling}</p>
                <p>
                  Food Safety and Standards (Labelling and Display) Regulations require clear
                  allergen disclosures on pre-packaged foods; FoodBridge asks donors to mark
                  allergens and packaging seals at listing for recipient NGO review.
                </p>
                <a
                  href="https://www.fssai.gov.in"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#183D2B] hover:underline"
                >
                  <span>FSSAI Official Portal</span>
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
