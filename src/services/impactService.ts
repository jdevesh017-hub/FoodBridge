/**
 * FoodBridge Impact Accounting Service
 * Calculates environmental and community redistribution estimates.
 * Enforces strict isolation: Only NGO-confirmed completed deliveries ('delivered')
 * without unresolved discrepancy reports contribute to recovered-food metrics.
 * Demonstration records are strictly separated from live user-created deliveries.
 */

import { FoodCategory, FoodDonation, ImpactStatistics, UserProfile, WasteIntelligenceMetric } from '../types';
import { DEMO_BASELINE_STATS } from './seedData';
import { donationRepository } from '../repositories';

/** Standard portion assumption: 350 g (0.35 kg) per estimated meal portion */
export const MEAL_PORTION_KG = 0.35;

/** Illustrative landfill-diversion estimation factor (kg CO2e per kg edible food) */
export const CO2E_ILLUSTRATIVE_FACTOR = 2.5;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function estimateMealsFromKg(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  return Math.round(kg / MEAL_PORTION_KG);
}

export function estimateCo2eFromKg(kg: number): number {
  if (!Number.isFinite(kg) || kg <= 0) return 0;
  return round2(kg * CO2E_ILLUSTRATIVE_FACTOR);
}

function getConfirmedDeliveredKg(donation: FoodDonation): number {
  return (
    donation.quantity.deliveredKg ??
    donation.quantity.pickupConfirmedKg ??
    donation.quantity.measuredKg ??
    donation.quantity.donorEstimatedKg ??
    0
  );
}

function isEligibleCompletedDelivery(donation: FoodDonation): boolean {
  return donation.status === 'delivered' && !donation.discrepancyReport;
}

function deduplicateCompletedDonations(donations: FoodDonation[]): FoodDonation[] {
  const seenDonationIds = new Set<string>();
  const seenReceiptIds = new Set<string>();
  const unique: FoodDonation[] = [];

  for (const donation of donations) {
    if (!isEligibleCompletedDelivery(donation)) continue;
    if (seenDonationIds.has(donation.id)) continue;
    const receiptId = donation.impactReceipt?.receiptId;
    if (receiptId && seenReceiptIds.has(receiptId)) continue;

    seenDonationIds.add(donation.id);
    if (receiptId) seenReceiptIds.add(receiptId);
    unique.push(donation);
  }

  return unique;
}

export interface AccountContributionSummary {
  organizationOrUserName: string;
  role: 'donor' | 'ngo' | 'volunteer';
  totalKg: number;
  demoKg: number;
  liveKg: number;
  estimatedMeals: number;
  estimatedCo2eKg: number;
  completedDeliveriesCount: number;
  demoDeliveriesCount: number;
  liveDeliveriesCount: number;
}

export class ImpactService {
  /**
   * Returns NGO-confirmed metrics for live user-created deliveries in the current session.
   * Deduplicated by donation ID and receipt ID; excludes pending, cancelled, failed, and disputed lots.
   */
  public getUserSessionVerifiedImpact(): ImpactStatistics {
    const allDonations = donationRepository.findAll();
    const liveCompleted = deduplicateCompletedDonations(
      allDonations.filter((d) => d.origin === 'user_created')
    );

    let totalKg = 0;
    const donorIds = new Set<string>();
    const ngoIds = new Set<string>();
    const volunteerIds = new Set<string>();

    liveCompleted.forEach((d) => {
      totalKg += getConfirmedDeliveredKg(d);
      if (d.donorId) donorIds.add(d.donorId);
      if (d.reservedByNgoId) ngoIds.add(d.reservedByNgoId);
      if (d.assignedVolunteerId) volunteerIds.add(d.assignedVolunteerId);
    });

    return {
      totalSurplusKgDiverted: round2(totalKg),
      totalMealsRedistributed: estimateMealsFromKg(totalKg),
      completedRescuesCount: liveCompleted.length,
      participatingDonorsCount: donorIds.size,
      participatingNgosCount: ngoIds.size,
      activeVolunteersCount: volunteerIds.size,
      co2EquivalentPreventedKg: estimateCo2eFromKg(totalKg),
    };
  }

  /**
   * Returns the curated baseline pilot demonstration metrics.
   * Clearly labeled in the UI as Demonstration Data.
   */
  public getDemonstrationBaselineStats(): ImpactStatistics {
    return DEMO_BASELINE_STATS;
  }

  /**
   * Returns platform-wide Demo + Live breakdown using consistent meal/CO2e estimation policy.
   */
  public getCombinedImpactSummary(): {
    sessionVerified: ImpactStatistics;
    demoBaseline: ImpactStatistics;
    totalCombinedKg: number;
    totalCombinedMeals: number;
    totalCombinedCo2eKg: number;
    totalCombinedDeliveries: number;
  } {
    const session = this.getUserSessionVerifiedImpact();
    const demo = this.getDemonstrationBaselineStats();
    const totalCombinedKg = round2(demo.totalSurplusKgDiverted + session.totalSurplusKgDiverted);

    return {
      sessionVerified: session,
      demoBaseline: demo,
      totalCombinedKg,
      totalCombinedMeals: estimateMealsFromKg(totalCombinedKg),
      totalCombinedCo2eKg: estimateCo2eFromKg(totalCombinedKg),
      totalCombinedDeliveries: demo.completedRescuesCount + session.completedRescuesCount,
    };
  }

  /**
   * Computes NGO-confirmed completed contribution strictly scoped to an authenticated user's account.
   * Matches the signed-in portal's completed delivery totals and separates Demo vs Live records.
   */
  public getAccountContributionSummary(user: UserProfile): AccountContributionSummary | null {
    if (!user || (user.role !== 'donor' && user.role !== 'ngo' && user.role !== 'volunteer')) {
      return null;
    }

    const allDonations = donationRepository.findAll();
    const scoped = allDonations.filter((d) => {
      if (user.role === 'donor') return d.donorId === user.id;
      if (user.role === 'ngo') return d.reservedByNgoId === user.id;
      return d.assignedVolunteerId === user.id;
    });

    const completed = deduplicateCompletedDonations(scoped);
    let totalKg = 0;
    let demoKg = 0;
    let liveKg = 0;
    let demoDeliveriesCount = 0;
    let liveDeliveriesCount = 0;

    completed.forEach((d) => {
      const kg = getConfirmedDeliveredKg(d);
      totalKg += kg;
      if (d.origin === 'curated_demo') {
        demoKg += kg;
        demoDeliveriesCount++;
      } else {
        liveKg += kg;
        liveDeliveriesCount++;
      }
    });

    return {
      organizationOrUserName: user.organizationName || user.fullName,
      role: user.role,
      totalKg: round2(totalKg),
      demoKg: round2(demoKg),
      liveKg: round2(liveKg),
      estimatedMeals: estimateMealsFromKg(totalKg),
      estimatedCo2eKg: estimateCo2eFromKg(totalKg),
      completedDeliveriesCount: completed.length,
      demoDeliveriesCount,
      liveDeliveriesCount,
    };
  }

  /**
   * Computes surplus category breakdown across stored donations.
   */
  public getCategoryBreakdown(): WasteIntelligenceMetric[] {
    const donations = donationRepository.findAll();
    const categoryTotals: Record<FoodCategory, number> = {
      prepared_meals: 0,
      fresh_produce: 0,
      bakery_grains: 0,
      dairy_chilled: 0,
      packaged_dry: 0,
    };

    let grandTotal = 0;
    donations.forEach((d) => {
      const weight = d.quantity.pickupConfirmedKg || d.quantity.measuredKg || d.quantity.donorEstimatedKg;
      categoryTotals[d.foodCategory] = (categoryTotals[d.foodCategory] || 0) + weight;
      grandTotal += weight;
    });

    if (grandTotal === 0) grandTotal = 1;

    const categories: FoodCategory[] = [
      'prepared_meals',
      'bakery_grains',
      'fresh_produce',
      'dairy_chilled',
      'packaged_dry',
    ];

    return categories.map((cat) => {
      const kg = categoryTotals[cat];
      const pct = Math.round((kg / grandTotal) * 100);
      return {
        category: cat,
        totalKg: round2(kg),
        percentage: pct,
        trend: cat === 'prepared_meals' ? 'up' : 'stable',
      };
    });
  }
}

export const impactService = new ImpactService();
