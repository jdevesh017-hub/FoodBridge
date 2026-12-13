/**
 * FoodBridge Food Waste Intelligence & Analytics Service
 * Pure computational engine for role-scoped surplus analytics, normalized supply vs demand
 * calculations, and traceable rule-based planning recommendations.
 *
 * Accounting Principles:
 * - Calculations derive strictly from actual stored records (localStorage in prototype).
 * - Organization scope (donorId / ngoId) and role access checks are enforced in service queries.
 *   Note: Client-side localStorage cannot enforce production-grade server authorization.
 * - Full numeric precision is retained during accumulation; rounding occurs only on formatted output.
 * - Daily NGO demand targets are compared strictly against the matching 24-hour confirmed intake
 *   period; multi-day historical deliveries are reported separately.
 */

import {
  AnalyticsFilterOptions,
  AnalyticsTimeRange,
  CategorySurplusBreakdown,
  DailyTrendPoint,
  FoodCategory,
  FoodDonation,
  FoodWasteKpis,
  NgoDemandRequest,
  RecurringPatternInsight,
  RoleAnalyticsSummary,
  SupplyVsDemandMetric,
  UserProfile,
  UserRole,
  WastePreventionRecommendation,
  WeekdayDistributionPoint,
} from '../types';
import { demandRepository, donationRepository } from '../repositories';

export const MEAL_PORTION_KG = 0.35; // 350 g illustrative meal-portion conversion factor
export const CO2_PER_KG_FOOD = 2.5; // 2.5 kg CO2e/kg illustrative landfill-diversion estimation factor

export const ALL_FOOD_CATEGORIES: FoodCategory[] = [
  'prepared_meals',
  'bakery_grains',
  'fresh_produce',
  'dairy_chilled',
  'packaged_dry',
];

const PENDING_PIPELINE_STATUSES = [
  'available',
  'reserved',
  'assigned',
  'arrived_at_donor',
  'picked_up',
  'in_transit',
  'awaiting_ngo_confirmation',
];

const INCOMING_NGO_STATUSES = [
  'reserved',
  'assigned',
  'arrived_at_donor',
  'picked_up',
  'in_transit',
  'awaiting_ngo_confirmation',
];

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatKg(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = round2(value);
  return Number.isInteger(rounded)
    ? rounded.toLocaleString('en-IN')
    : rounded.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
}

function getNominalSurplusKg(d: FoodDonation): number {
  return d.quantity.measuredKg ?? d.quantity.donorEstimatedKg ?? 0;
}

function getConfirmedDeliveredKg(d: FoodDonation): number {
  return (
    d.quantity.deliveredKg ??
    d.quantity.pickupConfirmedKg ??
    d.quantity.measuredKg ??
    d.quantity.donorEstimatedKg ??
    0
  );
}

function getDeliveredTimestampMs(d: FoodDonation): number {
  const deliveredEntry = d.timeline.find((t) => t.status === 'delivered');
  const raw = deliveredEntry?.timestamp || d.updatedAt || d.createdAt;
  return new Date(raw).getTime();
}

export function isDemoDemandRecord(d: NgoDemandRequest): boolean {
  if (d.origin) {
    return d.origin === 'curated_demo';
  }
  return d.id.startsWith('dem_hope_') || d.id.startsWith('dem_st_judes_');
}

function formatWindowLabel(timeRange?: AnalyticsTimeRange): string {
  switch (timeRange) {
    case '7d':
      return 'Last 7 days';
    case '30d':
      return 'Last 30 days';
    case '90d':
      return 'Last 90 days';
    case 'all':
    default:
      return 'All time';
  }
}

export interface NgoSupplyDemandSummary {
  reportingPeriodLabel: string;
  metrics: SupplyVsDemandMetric[];
  totalDemandKg: number;
  totalSupplyKg: number;
  totalReceivedKg: number;
  totalPendingIncomingKg: number;
  totalUnfulfilledKg: number; // Sum of per-category max(0, reqCat - recCat)
  netAggregateDeficitKg: number; // max(0, totalDemand - totalReceived), shown distinctly
  overallCoveragePct: number | null;
  hasActiveDemand: boolean;
  includesDemoData: boolean;
  demoDemandKg: number;
  liveDemandKg: number;
}

export interface NgoHistoricalReceiptsSummary {
  timeRange: AnalyticsTimeRange;
  totalReceivedKg: number;
  completedDeliveriesCount: number;
  byCategory: {
    category: FoodCategory;
    receivedKg: number;
    deliveriesCount: number;
  }[];
  includesDemoData: boolean;
}

export class AnalyticsService {
  /**
   * Resolves and enforces organization-level scope for authenticated analytics queries.
   * Public and volunteer actors cannot query organization-private donor/NGO operational datasets.
   */
  public resolveAuthorizedFilter(
    actorRole: UserRole,
    actorProfile: UserProfile | null,
    requestedOptions?: Partial<AnalyticsFilterOptions>
  ): { authorized: boolean; filter?: AnalyticsFilterOptions; error?: string } {
    if (actorRole === 'public' || actorRole === 'volunteer' || !actorProfile?.id) {
      return {
        authorized: false,
        error: 'Analytics access is restricted to signed-in donor and NGO organizations.',
      };
    }

    const baseRange: AnalyticsTimeRange = requestedOptions?.timeRange || '30d';
    const baseCategory = requestedOptions?.category || 'all';
    const baseOrigin = requestedOptions?.origin || 'all';
    const baseStatus = requestedOptions?.status || 'all';

    if (actorRole === 'donor') {
      return {
        authorized: true,
        filter: {
          timeRange: baseRange,
          category: baseCategory,
          origin: baseOrigin,
          status: baseStatus,
          donorId: actorProfile.id,
        },
      };
    }

    return {
      authorized: true,
      filter: {
        timeRange: baseRange,
        category: baseCategory,
        origin: baseOrigin,
        status: baseStatus,
        ngoId: actorProfile.id,
      },
    };
  }

  /**
   * Filters donation records by time range, category, actor ownership, status, and data origin.
   */
  public filterDonations(
    donations: FoodDonation[],
    options?: Partial<AnalyticsFilterOptions>
  ): FoodDonation[] {
    if (!options) return donations;

    const now = Date.now();
    let cutoffMs = 0;

    switch (options.timeRange) {
      case '7d':
        cutoffMs = now - 7 * 24 * 60 * 60 * 1000;
        break;
      case '30d':
        cutoffMs = now - 30 * 24 * 60 * 60 * 1000;
        break;
      case '90d':
        cutoffMs = now - 90 * 24 * 60 * 60 * 1000;
        break;
      case 'all':
      default:
        cutoffMs = 0;
        break;
    }

    return donations.filter((d) => {
      if (cutoffMs > 0) {
        const dTime = new Date(d.createdAt).getTime();
        if (Number.isNaN(dTime) || dTime < cutoffMs) return false;
      }

      if (options.category && options.category !== 'all' && d.foodCategory !== options.category) {
        return false;
      }

      if (options.donorId && d.donorId !== options.donorId) {
        return false;
      }

      if (options.ngoId && d.reservedByNgoId !== options.ngoId) {
        return false;
      }

      if (options.volunteerId && d.assignedVolunteerId !== options.volunteerId) {
        return false;
      }

      if (options.status && options.status !== 'all' && d.status !== options.status) {
        return false;
      }

      if (options.origin && options.origin !== 'all' && d.origin !== options.origin) {
        return false;
      }

      return true;
    });
  }

  /**
   * Calculates core Food Waste Overview KPIs from a consistent donation cohort.
   * Recovery Rate = (Confirmed delivered kg across cohort) / (Valid logged surplus kg across cohort).
   */
  public getFoodWasteKpis(options?: Partial<AnalyticsFilterOptions>): FoodWasteKpis {
    const rawDonations = donationRepository.findAll();
    const filtered = this.filterDonations(rawDonations, options);

    if (filtered.length === 0) {
      return {
        totalSurplusRecordedKg: 0,
        totalDeliveredKg: 0,
        recoveryRatePct: 0,
        pendingQuantitiesKg: {
          available: 0,
          reserved: 0,
          assigned: 0,
          pickedUp: 0,
          totalPending: 0,
        },
        failedPickupsCount: 0,
        averageDeliveryMinutes: null,
        completedDeliveriesCount: 0,
        totalRecordsCount: 0,
        hasSufficientData: false,
      };
    }

    let totalSurplusRecordedKg = 0;
    let totalDeliveredKg = 0;
    let availableKg = 0;
    let reservedKg = 0;
    let assignedKg = 0;
    let pickedUpKg = 0;
    let failedCount = 0;
    let completedDeliveriesCount = 0;
    let validCohortRecords = 0;
    const deliveryDurationsMinutes: number[] = [];

    filtered.forEach((d) => {
      const nominalKg = getNominalSurplusKg(d);

      if (d.status !== 'cancelled_by_donor') {
        totalSurplusRecordedKg += nominalKg;
        validCohortRecords++;
      }

      if (d.status === 'available') {
        availableKg += nominalKg;
      } else if (d.status === 'reserved') {
        reservedKg += nominalKg;
      } else if (d.status === 'assigned' || d.status === 'arrived_at_donor') {
        assignedKg += nominalKg;
      } else if (
        d.status === 'picked_up' ||
        d.status === 'in_transit' ||
        d.status === 'awaiting_ngo_confirmation'
      ) {
        pickedUpKg += d.quantity.pickupConfirmedKg ?? nominalKg;
      } else if (d.status === 'delivered') {
        completedDeliveriesCount++;
        totalDeliveredKg += getConfirmedDeliveredKg(d);

        const pickedUpEntry = d.timeline.find((t) => t.status === 'picked_up');
        const deliveredEntry = d.timeline.find((t) => t.status === 'delivered');
        if (pickedUpEntry && deliveredEntry) {
          const tPickup = new Date(pickedUpEntry.timestamp).getTime();
          const tDelivered = new Date(deliveredEntry.timestamp).getTime();
          if (!Number.isNaN(tPickup) && !Number.isNaN(tDelivered) && tDelivered > tPickup) {
            const diffMins = (tDelivered - tPickup) / (1000 * 60);
            if (diffMins >= 5 && diffMins <= 480) {
              deliveryDurationsMinutes.push(diffMins);
            }
          }
        }
      } else if (d.status === 'pickup_failed') {
        failedCount++;
      }
    });

    const totalPending = availableKg + reservedKg + assignedKg + pickedUpKg;
    const recoveryRatePct =
      totalSurplusRecordedKg > 0
        ? Math.round((totalDeliveredKg / totalSurplusRecordedKg) * 1000) / 10
        : 0;

    let averageDeliveryMinutes: number | null = null;
    if (deliveryDurationsMinutes.length > 0) {
      const sumMins = deliveryDurationsMinutes.reduce((a, b) => a + b, 0);
      averageDeliveryMinutes = Math.round(sumMins / deliveryDurationsMinutes.length);
    }

    return {
      totalSurplusRecordedKg: round2(totalSurplusRecordedKg),
      totalDeliveredKg: round2(totalDeliveredKg),
      recoveryRatePct,
      pendingQuantitiesKg: {
        available: round2(availableKg),
        reserved: round2(reservedKg),
        assigned: round2(assignedKg),
        pickedUp: round2(pickedUpKg),
        totalPending: round2(totalPending),
      },
      failedPickupsCount: failedCount,
      averageDeliveryMinutes,
      completedDeliveriesCount,
      totalRecordsCount: validCohortRecords,
      hasSufficientData: validCohortRecords > 0,
    };
  }

  /**
   * Computes category-wise surplus quantities and redistribution status.
   */
  public getCategoryAnalysis(
    options?: Partial<AnalyticsFilterOptions>
  ): CategorySurplusBreakdown[] {
    const rawDonations = donationRepository.findAll();
    const filtered = this.filterDonations(rawDonations, options);

    const categoryMap: Record<FoodCategory, { recorded: number; delivered: number; pending: number }> = {
      prepared_meals: { recorded: 0, delivered: 0, pending: 0 },
      bakery_grains: { recorded: 0, delivered: 0, pending: 0 },
      fresh_produce: { recorded: 0, delivered: 0, pending: 0 },
      dairy_chilled: { recorded: 0, delivered: 0, pending: 0 },
      packaged_dry: { recorded: 0, delivered: 0, pending: 0 },
    };

    let grandTotalRecorded = 0;

    filtered.forEach((d) => {
      const weight = getNominalSurplusKg(d);
      const bucket = categoryMap[d.foodCategory];
      if (!bucket) return;

      if (d.status !== 'cancelled_by_donor') {
        bucket.recorded += weight;
        grandTotalRecorded += weight;
      }

      if (d.status === 'delivered') {
        bucket.delivered += getConfirmedDeliveredKg(d);
      } else if (PENDING_PIPELINE_STATUSES.includes(d.status)) {
        bucket.pending += weight;
      }
    });

    return ALL_FOOD_CATEGORIES.map((cat) => {
      const item = categoryMap[cat];
      const pct =
        grandTotalRecorded > 0 ? Math.round((item.recorded / grandTotalRecorded) * 100) : 0;

      return {
        category: cat,
        recordedKg: round2(item.recorded),
        deliveredKg: round2(item.delivered),
        pendingKg: round2(item.pending),
        percentageOfTotal: pct,
      };
    });
  }

  /**
   * Daily Trends over recent period.
   */
  public getDailyTrends(
    days = 10,
    options?: Partial<AnalyticsFilterOptions>
  ): DailyTrendPoint[] {
    const rawDonations = donationRepository.findAll();
    const filtered = this.filterDonations(rawDonations, options);

    const result: DailyTrendPoint[] = [];
    const now = new Date();

    for (let i = days - 1; i >= 0; i--) {
      const targetDate = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const yyyy = targetDate.getFullYear();
      const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
      const dd = String(targetDate.getDate()).padStart(2, '0');
      const dateKey = `${yyyy}-${mm}-${dd}`;

      const weekdayLabel = targetDate.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'numeric',
        day: 'numeric',
      });

      let dayRecorded = 0;
      let dayDelivered = 0;

      filtered.forEach((d) => {
        const dCreated = new Date(d.createdAt);
        if (!Number.isNaN(dCreated.getTime())) {
          const itemKey = `${dCreated.getFullYear()}-${String(dCreated.getMonth() + 1).padStart(
            2,
            '0'
          )}-${String(dCreated.getDate()).padStart(2, '0')}`;
          if (itemKey === dateKey && d.status !== 'cancelled_by_donor') {
            dayRecorded += getNominalSurplusKg(d);
          }
        }

        if (d.status === 'delivered') {
          const dDelivered = new Date(getDeliveredTimestampMs(d));
          if (!Number.isNaN(dDelivered.getTime())) {
            const deliveredKey = `${dDelivered.getFullYear()}-${String(
              dDelivered.getMonth() + 1
            ).padStart(2, '0')}-${String(dDelivered.getDate()).padStart(2, '0')}`;
            if (deliveredKey === dateKey) {
              dayDelivered += getConfirmedDeliveredKg(d);
            }
          }
        }
      });

      result.push({
        date: dateKey,
        label: weekdayLabel,
        recordedKg: round2(dayRecorded),
        deliveredKg: round2(dayDelivered),
      });
    }

    return result;
  }

  /**
   * Day-of-week distribution tracking distinct calendar dates to distinguish
   * single high-surplus days from recurring multi-date weekday patterns.
   */
  public getWeekdayDistribution(
    options?: Partial<AnalyticsFilterOptions>
  ): WeekdayDistributionPoint[] {
    const rawDonations = donationRepository.findAll();
    const filtered = this.filterDonations(rawDonations, options);

    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const distribution = dayLabels.map((name, idx) => ({
      day: name,
      dayIndex: idx,
      recordedKg: 0,
      count: 0,
      dateKeys: new Set<string>(),
    }));

    let grandTotal = 0;

    filtered.forEach((d) => {
      if (d.status === 'cancelled_by_donor') return;
      const dDate = new Date(d.createdAt);
      if (!Number.isNaN(dDate.getTime())) {
        const dayIdx = dDate.getDay();
        const weight = getNominalSurplusKg(d);
        distribution[dayIdx].recordedKg += weight;
        distribution[dayIdx].count += 1;
        const dateKey = `${dDate.getFullYear()}-${String(dDate.getMonth() + 1).padStart(
          2,
          '0'
        )}-${String(dDate.getDate()).padStart(2, '0')}`;
        distribution[dayIdx].dateKeys.add(dateKey);
        grandTotal += weight;
      }
    });

    return distribution.map((item) => ({
      day: item.day,
      dayIndex: item.dayIndex,
      recordedKg: round2(item.recordedKg),
      count: item.count,
      distinctDatesCount: item.dateKeys.size,
      percentage: grandTotal > 0 ? Math.round((item.recordedKg / grandTotal) * 100) : 0,
    }));
  }

  /**
   * Computes NGO Supply & Demand balance on a normalized, comparable 24-hour daily period.
   * - Scoped strictly by ngoId (when provided) and data origin across both demands & donations.
   * - Daily requestedDailyKg targets are compared ONLY against confirmed 'delivered' receipts
   *   from the last 24 hours (never against 30 days of historical deliveries).
   * - Pending reservations and disputed/cancelled records are NOT counted as received food.
   * - Total unmet demand = sum of per-category shortages max(0, reqCat - recCat), so excess
   *   in one category never masks a shortage in another.
   */
  public getNgoSupplyAndDemand(
    ngoId: string,
    options?: Partial<Pick<AnalyticsFilterOptions, 'origin' | 'category'>>
  ): NgoSupplyDemandSummary {
    const originFilter = options?.origin || 'all';
    const categoryFilter = options?.category || 'all';
    const nowMs = Date.now();
    const dayCutoffMs = nowMs - 24 * 60 * 60 * 1000;

    const allDonations = donationRepository.findAll();
    const allDemands = demandRepository.findAll();

    const scopedDemands = allDemands.filter((dem) => {
      if (dem.ngoId !== ngoId) return false;
      if (dem.status === 'cancelled' || dem.status === 'expired') return false;
      if (categoryFilter !== 'all' && dem.category !== categoryFilter) return false;
      if (originFilter === 'curated_demo' && !isDemoDemandRecord(dem)) return false;
      if (originFilter === 'user_created' && isDemoDemandRecord(dem)) return false;
      return true;
    });

    const scopedDonations = allDonations.filter((d) => {
      if (d.reservedByNgoId !== ngoId) return false;
      if (categoryFilter !== 'all' && d.foodCategory !== categoryFilter) return false;
      if (originFilter !== 'all' && d.origin !== originFilter) return false;
      return true;
    });

    const categoryTotals: Record<
      FoodCategory,
      { supply24h: number; reservedPending: number; received24h: number; requestedDaily: number }
    > = {
      prepared_meals: { supply24h: 0, reservedPending: 0, received24h: 0, requestedDaily: 0 },
      bakery_grains: { supply24h: 0, reservedPending: 0, received24h: 0, requestedDaily: 0 },
      fresh_produce: { supply24h: 0, reservedPending: 0, received24h: 0, requestedDaily: 0 },
      dairy_chilled: { supply24h: 0, reservedPending: 0, received24h: 0, requestedDaily: 0 },
      packaged_dry: { supply24h: 0, reservedPending: 0, received24h: 0, requestedDaily: 0 },
    };

    let demoDemandKg = 0;
    let liveDemandKg = 0;
    let includesDemoData = false;

    scopedDemands.forEach((dem) => {
      const bucket = categoryTotals[dem.category];
      if (!bucket) return;
      bucket.requestedDaily += dem.requestedDailyKg;
      if (isDemoDemandRecord(dem)) {
        demoDemandKg += dem.requestedDailyKg;
        includesDemoData = true;
      } else {
        liveDemandKg += dem.requestedDailyKg;
      }
    });

    scopedDonations.forEach((d) => {
      const bucket = categoryTotals[d.foodCategory];
      if (!bucket) return;

      const createdMs = new Date(d.createdAt).getTime();
      if (d.origin === 'curated_demo') {
        includesDemoData = true;
      }

      if (d.status !== 'cancelled_by_donor' && !Number.isNaN(createdMs) && createdMs >= dayCutoffMs) {
        bucket.supply24h += getNominalSurplusKg(d);
      }

      // Only in-flight non-disputed, non-cancelled claims count as Pending Incoming
      if (INCOMING_NGO_STATUSES.includes(d.status)) {
        bucket.reservedPending += d.quantity.pickupConfirmedKg ?? getNominalSurplusKg(d);
      }

      // Only NGO-confirmed deliveries within the matching 24h daily window count as received
      if (d.status === 'delivered') {
        const deliveredMs = getDeliveredTimestampMs(d);
        if (!Number.isNaN(deliveredMs) && deliveredMs >= dayCutoffMs) {
          bucket.received24h += getConfirmedDeliveredKg(d);
        }
      }
    });

    let totalDemandRaw = 0;
    let totalSupplyRaw = 0;
    let totalReceivedRaw = 0;
    let totalPendingRaw = 0;
    let totalCategoryUnmetRaw = 0;

    const metrics: SupplyVsDemandMetric[] = ALL_FOOD_CATEGORIES.map((cat) => {
      const item = categoryTotals[cat];
      const unmetRaw = Math.max(0, item.requestedDaily - item.received24h);
      const excessRaw = Math.max(0, item.received24h - item.requestedDaily);
      const coverageRatioPct =
        item.requestedDaily > 0
          ? Math.min(100, Math.round((item.received24h / item.requestedDaily) * 100))
          : null;

      totalDemandRaw += item.requestedDaily;
      totalSupplyRaw += item.supply24h;
      totalReceivedRaw += item.received24h;
      totalPendingRaw += item.reservedPending;
      totalCategoryUnmetRaw += unmetRaw;

      return {
        category: cat,
        supplyRecordedKg: round2(item.supply24h),
        demandRequestedKg: round2(item.requestedDaily),
        reservedKg: round2(item.reservedPending),
        receivedKg: round2(item.received24h),
        excessReceivedKg: round2(excessRaw),
        unfulfilledDemandKg: round2(unmetRaw),
        coverageRatioPct,
      };
    });

    const overallCoveragePct =
      totalDemandRaw > 0
        ? Math.min(100, Math.round(((totalDemandRaw - totalCategoryUnmetRaw) / totalDemandRaw) * 100))
        : null;

    return {
      reportingPeriodLabel: 'Daily targets vs. last 24 hours confirmed receipts',
      metrics,
      totalDemandKg: round2(totalDemandRaw),
      totalSupplyKg: round2(totalSupplyRaw),
      totalReceivedKg: round2(totalReceivedRaw),
      totalPendingIncomingKg: round2(totalPendingRaw),
      totalUnfulfilledKg: round2(totalCategoryUnmetRaw),
      netAggregateDeficitKg: round2(Math.max(0, totalDemandRaw - totalReceivedRaw)),
      overallCoveragePct,
      hasActiveDemand: totalDemandRaw > 0,
      includesDemoData,
      demoDemandKg: round2(demoDemandKg),
      liveDemandKg: round2(liveDemandKg),
    };
  }

  /**
   * Separate multi-day historical confirmed receipts for an NGO without inventing
   * extrapolated multi-day demand totals from requestedDailyKg.
   */
  public getNgoHistoricalReceipts(
    ngoId: string,
    options?: Partial<Pick<AnalyticsFilterOptions, 'timeRange' | 'origin'>>
  ): NgoHistoricalReceiptsSummary {
    const timeRange = options?.timeRange || '30d';
    const origin = options?.origin || 'all';

    const scoped = this.filterDonations(donationRepository.findAll(), {
      timeRange,
      origin,
      ngoId,
      status: 'delivered',
    });

    const map: Record<FoodCategory, { received: number; count: number }> = {
      prepared_meals: { received: 0, count: 0 },
      bakery_grains: { received: 0, count: 0 },
      fresh_produce: { received: 0, count: 0 },
      dairy_chilled: { received: 0, count: 0 },
      packaged_dry: { received: 0, count: 0 },
    };

    let totalReceived = 0;
    let includesDemoData = false;

    scoped.forEach((d) => {
      if (d.origin === 'curated_demo') includesDemoData = true;
      const kg = getConfirmedDeliveredKg(d);
      totalReceived += kg;
      if (map[d.foodCategory]) {
        map[d.foodCategory].received += kg;
        map[d.foodCategory].count += 1;
      }
    });

    return {
      timeRange,
      totalReceivedKg: round2(totalReceived),
      completedDeliveriesCount: scoped.length,
      byCategory: ALL_FOOD_CATEGORIES.map((cat) => ({
        category: cat,
        receivedKg: round2(map[cat].received),
        deliveriesCount: map[cat].count,
      })),
      includesDemoData,
    };
  }

  /**
   * Backward-compatible Supply vs Demand helper. Enforces scope by ngoId and origin,
   * and compares active daily demands only against confirmed 24h deliveries.
   */
  public getSupplyVsDemand(options?: Partial<AnalyticsFilterOptions>): {
    metrics: SupplyVsDemandMetric[];
    totalDemandKg: number;
    totalSupplyKg: number;
    totalReceivedKg: number;
    totalUnfulfilledKg: number;
    netAggregateDeficitKg: number;
    overallCoveragePct: number | null;
  } {
    const targetNgoId = options?.ngoId;
    if (targetNgoId) {
      const scoped = this.getNgoSupplyAndDemand(targetNgoId, {
        origin: options?.origin,
        category: options?.category,
      });
      return {
        metrics: scoped.metrics,
        totalDemandKg: scoped.totalDemandKg,
        totalSupplyKg: scoped.totalSupplyKg,
        totalReceivedKg: scoped.totalReceivedKg,
        totalUnfulfilledKg: scoped.totalUnfulfilledKg,
        netAggregateDeficitKg: scoped.netAggregateDeficitKg,
        overallCoveragePct: scoped.overallCoveragePct,
      };
    }

    // Without ngoId, only aggregate non-cancelled active demands matching origin/category vs 24h receipts
    const originFilter = options?.origin || 'all';
    const categoryFilter = options?.category || 'all';
    const dayCutoffMs = Date.now() - 24 * 60 * 60 * 1000;

    const demands = demandRepository.findAll().filter((dem) => {
      if (dem.status === 'cancelled' || dem.status === 'expired') return false;
      if (categoryFilter !== 'all' && dem.category !== categoryFilter) return false;
      if (originFilter === 'curated_demo' && !isDemoDemandRecord(dem)) return false;
      if (originFilter === 'user_created' && isDemoDemandRecord(dem)) return false;
      return true;
    });

    const donations = this.filterDonations(donationRepository.findAll(), {
      category: categoryFilter,
      origin: originFilter,
    });

    const catMap: Record<FoodCategory, { supply: number; reserved: number; received: number; demand: number }> = {
      prepared_meals: { supply: 0, reserved: 0, received: 0, demand: 0 },
      bakery_grains: { supply: 0, reserved: 0, received: 0, demand: 0 },
      fresh_produce: { supply: 0, reserved: 0, received: 0, demand: 0 },
      dairy_chilled: { supply: 0, reserved: 0, received: 0, demand: 0 },
      packaged_dry: { supply: 0, reserved: 0, received: 0, demand: 0 },
    };

    demands.forEach((dem) => {
      if (catMap[dem.category]) catMap[dem.category].demand += dem.requestedDailyKg;
    });

    donations.forEach((d) => {
      const b = catMap[d.foodCategory];
      if (!b) return;
      const createdMs = new Date(d.createdAt).getTime();
      if (d.status !== 'cancelled_by_donor' && !Number.isNaN(createdMs) && createdMs >= dayCutoffMs) {
        b.supply += getNominalSurplusKg(d);
      }
      if (INCOMING_NGO_STATUSES.includes(d.status)) {
        b.reserved += d.quantity.pickupConfirmedKg ?? getNominalSurplusKg(d);
      }
      if (d.status === 'delivered') {
        const delMs = getDeliveredTimestampMs(d);
        if (!Number.isNaN(delMs) && delMs >= dayCutoffMs) {
          b.received += getConfirmedDeliveredKg(d);
        }
      }
    });

    let totalDemand = 0;
    let totalSupply = 0;
    let totalReceived = 0;
    let totalUnmet = 0;

    const metrics: SupplyVsDemandMetric[] = ALL_FOOD_CATEGORIES.map((cat) => {
      const s = catMap[cat];
      const unmet = Math.max(0, s.demand - s.received);
      const excess = Math.max(0, s.received - s.demand);
      const cov = s.demand > 0 ? Math.min(100, Math.round((s.received / s.demand) * 100)) : null;

      totalDemand += s.demand;
      totalSupply += s.supply;
      totalReceived += s.received;
      totalUnmet += unmet;

      return {
        category: cat,
        supplyRecordedKg: round2(s.supply),
        demandRequestedKg: round2(s.demand),
        reservedKg: round2(s.reserved),
        receivedKg: round2(s.received),
        excessReceivedKg: round2(excess),
        unfulfilledDemandKg: round2(unmet),
        coverageRatioPct: cov,
      };
    });

    return {
      metrics,
      totalDemandKg: round2(totalDemand),
      totalSupplyKg: round2(totalSupply),
      totalReceivedKg: round2(totalReceived),
      totalUnfulfilledKg: round2(totalUnmet),
      netAggregateDeficitKg: round2(Math.max(0, totalDemand - totalReceived)),
      overallCoveragePct:
        totalDemand > 0 ? Math.min(100, Math.round(((totalDemand - totalUnmet) / totalDemand) * 100)) : null,
    };
  }

  /**
   * Generates rule-based, verifiable observations requiring >= 3 valid records
   * and distinguishing single-day spikes from multi-date recurring weekday patterns.
   */
  public getRecurringPatterns(
    options?: Partial<AnalyticsFilterOptions>
  ): RecurringPatternInsight[] {
    const valid = this.filterDonations(donationRepository.findAll(), options).filter(
      (d) => d.status !== 'cancelled_by_donor'
    );
    const insights: RecurringPatternInsight[] = [];
    if (valid.length < 3) return insights;

    const windowLabel = formatWindowLabel(options?.timeRange);
    const weekdays = this.getWeekdayDistribution(options);
    const peakDay = [...weekdays].sort((a, b) => b.recordedKg - a.recordedKg)[0];

    if (peakDay && peakDay.percentage >= 25 && peakDay.count >= 2 && (peakDay.distinctDatesCount || 0) >= 2) {
      insights.push({
        id: `pat_weekday_${peakDay.dayIndex}`,
        type: 'weekday_cadence',
        title: `${peakDay.day} Recurring Surplus`,
        description: `${peakDay.day} listings make up ${peakDay.percentage}% of surplus volume (${peakDay.recordedKg} kg across ${peakDay.distinctDatesCount} separate dates).`,
        supportingRecordCount: peakDay.count,
        analysisPeriod: windowLabel,
        confidenceScore: 0,
        evidenceDetails: `Observed across ${peakDay.count} listings on ${peakDay.distinctDatesCount} distinct ${peakDay.day} dates.`,
      });
    }

    const topCat = [...this.getCategoryAnalysis(options)].sort((a, b) => b.recordedKg - a.recordedKg)[0];
    if (topCat && topCat.percentageOfTotal >= 35 && topCat.recordedKg > 0) {
      const catCount = valid.filter((d) => d.foodCategory === topCat.category).length;
      if (catCount >= 2) {
        insights.push({
          id: `pat_cat_${topCat.category}`,
          type: 'category_spike',
          title: `Highest Surplus Category: ${topCat.category.replace(/_/g, ' ')}`,
          description: `${topCat.category.replace(/_/g, ' ')} accounts for ${topCat.percentageOfTotal}% of logged surplus (${topCat.recordedKg} kg across ${catCount} listings).`,
          supportingRecordCount: catCount,
          analysisPeriod: windowLabel,
          confidenceScore: 0,
          evidenceDetails: `Derived from ${catCount} logged listings in ${windowLabel.toLowerCase()}.`,
        });
      }
    }

    return insights;
  }

  /**
   * Generates up to 3 traceable rule-based recommendations for donors from filtered records.
   * - Never invents confidence scores (92%/95%/96%) or unverified reduction promises (15%-20%).
   * - Never infers safety compliance or dispatch times from delivery duration alone.
   * - Returns explicit insufficient-data guidance when fewer than 3 valid batches exist.
   */
  public getBetterDecisionRecommendations(
    options?: Partial<AnalyticsFilterOptions>
  ): WastePreventionRecommendation[] {
    const valid = this.filterDonations(donationRepository.findAll(), options).filter(
      (d) => d.status !== 'cancelled_by_donor'
    );
    const windowLabel = formatWindowLabel(options?.timeRange);

    if (valid.length < 3) {
      return [
        {
          id: 'rec_insufficient_data',
          title: 'More Surplus Records Needed',
          detectedPattern: `Only ${valid.length} valid surplus ${
            valid.length === 1 ? 'listing' : 'listings'
          } found in ${windowLabel.toLowerCase()}.`,
          supportingRecordCount: valid.length,
          analysisPeriod: windowLabel,
          suggestedAction:
            'Log at least 3 surplus batches in this period to unlock category and weekday planning suggestions.',
          confidenceIndicator: 'emerging',
          confidenceScore: 0,
          targetAudience: 'donor',
          hasSufficientEvidence: false,
        },
      ];
    }

    const recommendations: WastePreventionRecommendation[] = [];

    // Rule 1: Highest-volume category observation
    const categories = this.getCategoryAnalysis(options);
    const topCategory = [...categories].sort((a, b) => b.recordedKg - a.recordedKg)[0];
    if (topCategory && topCategory.recordedKg > 0) {
      const catRecords = valid.filter((d) => d.foodCategory === topCategory.category);
      if (catRecords.length >= 2) {
        const categoryActionMap: Record<FoodCategory, string> = {
          prepared_meals:
            'Review batch sizes and split large tray preparations closer to meal service times when repeat leftovers occur.',
          bakery_grains:
            'Adjust end-of-day bake quantities or prioritize items with longer ambient shelf stability for afternoon service.',
          fresh_produce:
            'Inspect cold-room stock rotation early in the day and list fragile produce earlier in the pickup window.',
          dairy_chilled:
            'Audit chilled stock par levels before reorder cycles and post near-deadline lots early to allow refrigerated pickup.',
          packaged_dry:
            'Review pantry stock rotation schedules and flag surplus sealed sacks ahead of monthly inventory counts.',
        };

        recommendations.push({
          id: `rec_top_category_${topCategory.category}`,
          title: `Focus on ${topCategory.category.replace(/_/g, ' ')}`,
          detectedPattern: `${topCategory.category.replace(/_/g, ' ')} represents ${
            topCategory.percentageOfTotal
          }% of your logged surplus (${formatKg(topCategory.recordedKg)} kg across ${catRecords.length} batches).`,
          supportingRecordCount: catRecords.length,
          analysisPeriod: windowLabel,
          suggestedAction: categoryActionMap[topCategory.category],
          confidenceIndicator: 'high',
          confidenceScore: 0,
          category: topCategory.category,
          targetAudience: 'donor',
          hasSufficientEvidence: true,
        });
      }
    }

    // Rule 2: Weekday pattern vs single-day peak
    const weekdays = this.getWeekdayDistribution(options);
    const peakDay = [...weekdays].sort((a, b) => b.recordedKg - a.recordedKg)[0];
    if (peakDay && peakDay.recordedKg > 0 && peakDay.percentage >= 30) {
      const distinctDates = peakDay.distinctDatesCount || 0;
      if (distinctDates >= 2 && peakDay.count >= 2) {
        recommendations.push({
          id: `rec_weekday_recurring_${peakDay.dayIndex}`,
          title: `Recurring ${peakDay.day} Surplus`,
          detectedPattern: `${peakDay.day} accounts for ${peakDay.percentage}% of logged volume (${formatKg(peakDay.recordedKg)} kg across ${distinctDates} separate ${peakDay.day}s).`,
          supportingRecordCount: peakDay.count,
          analysisPeriod: windowLabel,
          suggestedAction: `Compare ${peakDay.day} prep quantities against actual guest attendance and schedule pickup windows before peak kitchen closing.`,
          confidenceIndicator: 'high',
          confidenceScore: 0,
          targetAudience: 'donor',
          hasSufficientEvidence: true,
        });
      } else {
        recommendations.push({
          id: `rec_weekday_single_${peakDay.dayIndex}`,
          title: `Single-Day Peak on ${peakDay.day}`,
          detectedPattern: `${formatKg(peakDay.recordedKg)} kg (${peakDay.percentage}% of period total) was logged on a single ${peakDay.day} (${peakDay.count} ${
            peakDay.count === 1 ? 'listing' : 'listings'
          }).`,
          supportingRecordCount: peakDay.count,
          analysisPeriod: windowLabel,
          suggestedAction:
            'Monitor upcoming weeks before treating this single-day spike as a recurring production habit.',
          confidenceIndicator: 'medium',
          confidenceScore: 0,
          targetAudience: 'donor',
          hasSufficientEvidence: true,
        });
      }
    }

    // Rule 3: Unrecovered / missed / incomplete listings follow-up
    const unrecovered = valid.filter((d) =>
      ['pickup_failed', 'cancelled_by_ngo', 'disputed', 'delivery_issue'].includes(d.status)
    );
    if (unrecovered.length > 0) {
      const unrecoveredKg = round2(
        unrecovered.reduce((sum, d) => sum + getNominalSurplusKg(d), 0)
      );
      recommendations.push({
        id: 'rec_unrecovered_follow_up',
        title: 'Review Uncompleted Handovers',
        detectedPattern: `${unrecovered.length} logged ${
          unrecovered.length === 1 ? 'batch' : 'batches'
        } (${formatKg(unrecoveredKg)} kg) ended in failed pickup, issue report, or release.`,
        supportingRecordCount: unrecovered.length,
        analysisPeriod: windowLabel,
        suggestedAction:
          'Post surplus earlier with sealed packaging and clear pickup instructions so volunteers and NGOs have enough handover margin.',
        confidenceIndicator: 'medium',
        confidenceScore: 0,
        targetAudience: 'donor',
        hasSufficientEvidence: true,
      });
    } else {
      const unweighedCount = valid.filter((d) => d.quantity.measuredKg === undefined).length;
      if (unweighedCount > 0) {
        recommendations.push({
          id: 'rec_weigh_batches',
          title: 'Log Weighed Quantities When Possible',
          detectedPattern: `${unweighedCount} of ${valid.length} logged batches relied on estimated weight without a measured kg entry.`,
          supportingRecordCount: unweighedCount,
          analysisPeriod: windowLabel,
          suggestedAction:
            'Weigh packed crates before posting when a scale is available to keep recovery rate tracking accurate.',
          confidenceIndicator: 'medium',
          confidenceScore: 0,
          targetAudience: 'donor',
          hasSufficientEvidence: true,
        });
      }
    }

    return recommendations.slice(0, 3);
  }

  /**
   * Generates a strict role- and organization-scoped summary.
   */
  public getRoleAnalyticsSummary(
    role: UserRole,
    userProfile: UserProfile | null
  ): RoleAnalyticsSummary {
    const rawDonations = donationRepository.findAll();

    if (role === 'donor') {
      const donorId = userProfile?.id;
      if (!donorId) {
        return {
          role: 'donor',
          donorStats: {
            ownSurplusKg: 0,
            ownDeliveredKg: 0,
            ownRecoveryRatePct: 0,
            topCategory: null,
            activeSurplusListingsCount: 0,
            completedDeliveriesCount: 0,
            recommendations: [],
          },
        };
      }
      const myDonations = rawDonations.filter((d) => d.donorId === donorId);
      const kpis = this.getFoodWasteKpis({ donorId });
      const categories = this.getCategoryAnalysis({ donorId });
      const topCat = [...categories].sort((a, b) => b.recordedKg - a.recordedKg)[0];
      const recs = this.getBetterDecisionRecommendations({ donorId });

      return {
        role: 'donor',
        donorStats: {
          ownSurplusKg: kpis.totalSurplusRecordedKg,
          ownDeliveredKg: kpis.totalDeliveredKg,
          ownRecoveryRatePct: kpis.recoveryRatePct,
          topCategory: topCat && topCat.recordedKg > 0 ? topCat.category : null,
          activeSurplusListingsCount: myDonations.filter((d) =>
            ['available', 'reserved', 'assigned', 'arrived_at_donor', 'picked_up'].includes(d.status)
          ).length,
          completedDeliveriesCount: kpis.completedDeliveriesCount,
          recommendations: recs,
        },
      };
    }

    if (role === 'ngo') {
      const ngoId = userProfile?.id;
      if (!ngoId) {
        return {
          role: 'ngo',
          ngoStats: {
            totalReceivedKg: 0,
            mealsProvided: 0,
            activeReservationsCount: 0,
            demandFulfillmentPct: 0,
            unfulfilledKg: 0,
          },
        };
      }
      const myClaims = rawDonations.filter((d) => d.reservedByNgoId === ngoId);
      const deliveredClaims = myClaims.filter((d) => d.status === 'delivered');

      let totalReceivedKg = 0;
      deliveredClaims.forEach((d) => {
        totalReceivedKg += getConfirmedDeliveredKg(d);
      });

      const supplyDemand = this.getNgoSupplyAndDemand(ngoId);

      return {
        role: 'ngo',
        ngoStats: {
          totalReceivedKg: round2(totalReceivedKg),
          mealsProvided: Math.round(totalReceivedKg / MEAL_PORTION_KG),
          activeReservationsCount: myClaims.filter((d) => INCOMING_NGO_STATUSES.includes(d.status)).length,
          demandFulfillmentPct: supplyDemand.overallCoveragePct ?? 0,
          unfulfilledKg: supplyDemand.totalUnfulfilledKg,
        },
      };
    }

    if (role === 'volunteer') {
      const volunteerId = userProfile?.id;
      if (!volunteerId) {
        return {
          role: 'volunteer',
          volunteerStats: {
            completedDeliveriesCount: 0,
            totalDeliveredKg: 0,
            failedPickupsCount: 0,
            deliverySuccessRatePct: 100,
            avgDeliveryDurationMinutes: null,
          },
        };
      }
      const myTasks = rawDonations.filter((d) => d.assignedVolunteerId === volunteerId);
      const completed = myTasks.filter((d) => d.status === 'delivered');
      const failed = myTasks.filter((d) => d.status === 'pickup_failed');

      let deliveredKg = 0;
      completed.forEach((d) => {
        deliveredKg += getConfirmedDeliveredKg(d);
      });

      const totalHandled = completed.length + failed.length;
      const successRatePct =
        totalHandled > 0 ? Math.round((completed.length / totalHandled) * 100) : 100;
      const kpis = this.getFoodWasteKpis({ volunteerId });

      return {
        role: 'volunteer',
        volunteerStats: {
          completedDeliveriesCount: completed.length,
          totalDeliveredKg: round2(deliveredKg),
          failedPickupsCount: failed.length,
          deliverySuccessRatePct: successRatePct,
          avgDeliveryDurationMinutes: kpis.averageDeliveryMinutes,
        },
      };
    }

    return { role: 'public' };
  }
}

export const analyticsService = new AnalyticsService();
