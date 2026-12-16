/**
 * FoodBridge Food Waste Intelligence & Analytics Service
 * Pure computational engine for role-scoped surplus analytics, normalized supply vs demand
 * calculations, and traceable rule-based planning recommendations.
 *
 * Accounting Principles:
 * - Supabase screens pass scoped records. Only local_demo reads local repositories.
 * - Client filtering complements PostgreSQL RLS and account-scoped RPCs.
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

import {
  DAY_MS, IST_OFFSET_MS, confirmedDeliveries, estimateCo2eFromKg, estimateMealsFromKg,
  getConfirmedDeliveredKg, getDeliveredTimestampMs, isActiveDemand, isConfirmedDelivery,
  isExpiredBeforePickup, reportingDay, reportingDayNumber, uniqueDonations,
} from './confirmedDelivery';
export { MEAL_PORTION_KG, CO2_PER_KG_FOOD } from './confirmedDelivery';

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

export interface DonorPipelineSummary {
  offeredKg: number;
  offeredCount: number;
  pickedUpInTransitKg: number;
  confirmedReceivedKg: number;
  completedDeliveriesCount: number;
  expiredOrFailedKg: number;
  expiredOrFailedCount: number;
  cancelledByDonorKg: number;
  cancelledByDonorCount: number;
  estimatedMeals: number;
  estimatedCo2eKg: number;
  includesDemoData: boolean;
  demoSurplusKg: number;
  liveSurplusKg: number;
}

export interface PeriodTrendBucket {
  label: string;
  rangeNote: string;
  recordedKg: number;
  deliveredKg: number;
  recordsCount: number;
  activeDaysCount: number;
  isPartialPeriod: boolean;
}

export interface ExplainableForecastSummary {
  hasSufficientData: boolean;
  recordCount: number;
  distinctDaysCount: number;
  minimumRecordsRequired: number;
  minimumDaysRequired: number;
  projectedDailyAvgKg: number | null;
  projectedWeeklyKg: number | null;
  topCategory: FoodCategory | null;
  basisDescription: string;
  limitationNote: string;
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
    if (actorProfile?.role !== actorRole || actorRole === 'public' || actorRole === 'volunteer' || !actorProfile?.id) {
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
    options?: Partial<AnalyticsFilterOptions>,
    byReceipt = false
  ): FoodDonation[] {
    options ??= {};
    const now = Date.now();
    const days = { '7d': 7, '30d': 30, '90d': 90, all: Infinity }[options.timeRange ?? 'all'];
    const cutoffMs = now - days * DAY_MS;
    return uniqueDonations(donations.filter((d) => {
      const eventTime = byReceipt ? getDeliveredTimestampMs(d) : Date.parse(d.createdAt);
      if (!(eventTime >= cutoffMs && eventTime <= now)) return false;
      if (byReceipt && !isConfirmedDelivery(d, now, eventTime)) return false;
      if (options.origin === 'user_created' && d.impactReceipt?.isDemoData) return false;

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
    }));
  }

  /**
   * Calculates core Food Waste Overview KPIs from a consistent donation cohort.
   * Recovery Rate = (Confirmed delivered kg across cohort) / (Valid logged surplus kg across cohort).
   */
  public getFoodWasteKpis(
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): FoodWasteKpis {
    const rawDonations = sourceDonations ?? donationRepository.findAll();
    return this.summarizeKpis(this.filterDonations(rawDonations, options));
  }

  private summarizeKpis(filtered: FoodDonation[]): FoodWasteKpis {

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

      if (isExpiredBeforePickup(d)) return;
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
      } else if (isConfirmedDelivery(d)) {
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
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): CategorySurplusBreakdown[] {
    const rawDonations = sourceDonations ?? donationRepository.findAll();
    return this.summarizeCategories(this.filterDonations(rawDonations, options));
  }

  private summarizeCategories(filtered: FoodDonation[]): CategorySurplusBreakdown[] {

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

      if (isConfirmedDelivery(d)) {
        bucket.delivered += getConfirmedDeliveredKg(d);
      } else if (PENDING_PIPELINE_STATUSES.includes(d.status) && !isExpiredBeforePickup(d)) {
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
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): DailyTrendPoint[] {
    const rawDonations = sourceDonations ?? donationRepository.findAll();
    const filtered = this.filterDonations(rawDonations, options, Boolean(options?.ngoId && options.status === 'delivered'));

    const now = Date.now();
    const points = new Map<string, DailyTrendPoint>();
    for (let i = days - 1; i >= 0; i--) {
      const date = reportingDay(now - i * DAY_MS);
      const label = new Date(date).toLocaleDateString(undefined, {
        weekday: 'short', month: 'numeric', day: 'numeric', timeZone: 'UTC',
      });
      points.set(date, { date, label, recordedKg: 0, deliveredKg: 0 });
    }
    for (const d of filtered) {
      const recorded = points.get(reportingDay(Date.parse(d.createdAt)));
      if (recorded && d.status !== 'cancelled_by_donor') recorded.recordedKg += getNominalSurplusKg(d);
      if (isConfirmedDelivery(d, now)) {
        const received = points.get(reportingDay(getDeliveredTimestampMs(d)));
        if (received) received.deliveredKg += getConfirmedDeliveredKg(d);
      }
    }
    return Array.from(points.values(), p => ({
      ...p, recordedKg: round2(p.recordedKg), deliveredKg: round2(p.deliveredKg),
    }));
  }

  /**
   * Day-of-week distribution tracking distinct calendar dates to distinguish
   * single high-surplus days from recurring multi-date weekday patterns.
   */
  public getWeekdayDistribution(
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): WeekdayDistributionPoint[] {
    const rawDonations = sourceDonations ?? donationRepository.findAll();
    return this.summarizeWeekdays(this.filterDonations(rawDonations, options));
  }

  private summarizeWeekdays(filtered: FoodDonation[]): WeekdayDistributionPoint[] {

    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const distribution = dayLabels.map((name, idx) => ({
      day: name,
      dayIndex: idx,
      recordedKg: 0,
      count: 0,
      dateKeys: new Set<number>(),
    }));

    let grandTotal = 0;

    filtered.forEach((d) => {
      if (d.status === 'cancelled_by_donor') return;
      const dateKey = reportingDayNumber(Date.parse(d.createdAt));
      // 1970-01-01 was a Thursday.
      const item = distribution[((dateKey + 4) % 7 + 7) % 7];
      const weight = getNominalSurplusKg(d);
      item.recordedKg += weight;
      item.count++;
      item.dateKeys.add(dateKey);
      grandTotal += weight;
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
    options?: Partial<Pick<AnalyticsFilterOptions, 'origin' | 'category'>>,
    sources?: { donations?: FoodDonation[]; demands?: NgoDemandRequest[] }
  ): NgoSupplyDemandSummary {
    const originFilter = options?.origin || 'all';
    const categoryFilter = options?.category || 'all';
    const nowMs = Date.now();
    const dayCutoffMs = nowMs - 24 * 60 * 60 * 1000;

    const allDonations = sources?.donations ?? donationRepository.findAll();
    const allDemands = sources?.demands ?? demandRepository.findAll();

    const demandIds = new Set<string>();
    const scopedDemands = allDemands.filter((dem) => {
      if (dem.ngoId !== ngoId || demandIds.has(dem.id)) return false;
      demandIds.add(dem.id);
      if (!isActiveDemand(dem, nowMs)) return false;
      if (categoryFilter !== 'all' && dem.category !== categoryFilter) return false;
      if (originFilter === 'curated_demo' && !isDemoDemandRecord(dem)) return false;
      if (originFilter === 'user_created' && isDemoDemandRecord(dem)) return false;
      return true;
    });

    const scopedDonations = this.filterDonations(allDonations, {
      ngoId, origin: originFilter, category: categoryFilter,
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
      if (INCOMING_NGO_STATUSES.includes(d.status) && !isExpiredBeforePickup(d)) {
        bucket.reservedPending += d.quantity.pickupConfirmedKg ?? getNominalSurplusKg(d);
      }

      // Only NGO-confirmed deliveries within the matching 24h daily window count as received
      if (isConfirmedDelivery(d, nowMs)) {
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
    options?: Partial<Pick<AnalyticsFilterOptions, 'timeRange' | 'origin'>>,
    sourceDonations?: FoodDonation[]
  ): NgoHistoricalReceiptsSummary {
    const timeRange = options?.timeRange || '30d';
    const origin = options?.origin || 'all';

    const scoped = this.filterDonations(sourceDonations ?? donationRepository.findAll(), {
      timeRange, origin, ngoId, status: 'delivered',
    }, true);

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
      if (!isActiveDemand(dem)) return false;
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
      if (INCOMING_NGO_STATUSES.includes(d.status) && !isExpiredBeforePickup(d)) {
        b.reserved += d.quantity.pickupConfirmedKg ?? getNominalSurplusKg(d);
      }
      if (isConfirmedDelivery(d)) {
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
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): RecurringPatternInsight[] {
    const raw = sourceDonations ?? donationRepository.findAll();
    const valid = this.filterDonations(raw, options).filter(
      (d) => d.status !== 'cancelled_by_donor'
    );
    const insights: RecurringPatternInsight[] = [];
    if (valid.length < 3) return insights;

    const windowLabel = formatWindowLabel(options?.timeRange);
    const weekdays = this.getWeekdayDistribution(options, raw);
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

    const topCat = [...this.getCategoryAnalysis(options, raw)].sort((a, b) => b.recordedKg - a.recordedKg)[0];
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
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): WastePreventionRecommendation[] {
    const raw = sourceDonations ?? donationRepository.findAll();
    const scoped = this.filterDonations(raw, options);
    return this.recommend(scoped, options, this.summarizeCategories(scoped), this.summarizeWeekdays(scoped));
  }

  // One scoped cohort per render. Trends and estimates intentionally use independent windows.
  public getDonorInsights(options: AnalyticsFilterOptions, mode: 'weekly' | 'monthly', source?: FoodDonation[]) {
    const raw = source ?? donationRepository.findAll();
    const scoped = this.filterDonations(raw, options);
    const categories = this.summarizeCategories(scoped);
    const weekdayDistribution = this.summarizeWeekdays(scoped);
    return {
      kpis: this.summarizeKpis(scoped),
      pipeline: this.summarizePipeline(scoped),
      weekdayDistribution,
      categoryBreakdown: options.category === 'all' ? categories :
        this.getCategoryAnalysis({ ...options, category: 'all' }, raw),
      recommendations: this.recommend(scoped, options, categories, weekdayDistribution),
      periodTrends: this.getPeriodTrends(mode, { ...options, timeRange: 'all' }, raw),
      forecast: this.getExplainableForecast('donor_surplus', options, raw),
    };
  }

  private recommend(
    scoped: FoodDonation[], options: Partial<AnalyticsFilterOptions> | undefined,
    categories: CategorySurplusBreakdown[], weekdays: WeekdayDistributionPoint[]
  ): WastePreventionRecommendation[] {
    const valid = scoped.filter(d => d.status !== 'cancelled_by_donor');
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
   * Computes honest stage-wise donor accounting (offered, picked up, confirmed received, expired/failed, cancelled)
   * without classifying expired/cancelled listings as proven kitchen waste.
   */
  public getDonorPipelineSummary(
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): DonorPipelineSummary {
    const raw = sourceDonations ?? donationRepository.findAll();
    return this.summarizePipeline(this.filterDonations(raw, options));
  }

  private summarizePipeline(scoped: FoodDonation[]): DonorPipelineSummary {

    let offeredKg = 0;
    let offeredCount = 0;
    let pickedUpInTransitKg = 0;
    let confirmedReceivedKg = 0;
    let completedDeliveriesCount = 0;
    let expiredOrFailedKg = 0;
    let expiredOrFailedCount = 0;
    let cancelledByDonorKg = 0;
    let cancelledByDonorCount = 0;
    let demoSurplusKg = 0;
    let liveSurplusKg = 0;
    let includesDemoData = false;

    scoped.forEach((d) => {
      const nominalKg = getNominalSurplusKg(d);
      if (d.origin === 'curated_demo') includesDemoData = true;

      if (d.status === 'cancelled_by_donor') {
        cancelledByDonorKg += nominalKg;
        cancelledByDonorCount++;
        return;
      }

      offeredKg += nominalKg;
      offeredCount++;
      if (d.origin === 'curated_demo') demoSurplusKg += nominalKg;
      else liveSurplusKg += nominalKg;

      if (['picked_up', 'in_transit', 'awaiting_ngo_confirmation'].includes(d.status)) {
        pickedUpInTransitKg += d.quantity.pickupConfirmedKg ?? nominalKg;
      } else if (isConfirmedDelivery(d)) {
        confirmedReceivedKg += getConfirmedDeliveredKg(d);
        completedDeliveriesCount++;
      } else if (isExpiredBeforePickup(d) || ['pickup_failed', 'disputed', 'delivery_issue'].includes(d.status)) {
        expiredOrFailedKg += nominalKg;
        expiredOrFailedCount++;
      }
    });

    const deliveredRounded = round2(confirmedReceivedKg);
    return {
      offeredKg: round2(offeredKg),
      offeredCount,
      pickedUpInTransitKg: round2(pickedUpInTransitKg),
      confirmedReceivedKg: deliveredRounded,
      completedDeliveriesCount,
      expiredOrFailedKg: round2(expiredOrFailedKg),
      expiredOrFailedCount,
      cancelledByDonorKg: round2(cancelledByDonorKg),
      cancelledByDonorCount,
      estimatedMeals: estimateMealsFromKg(deliveredRounded),
      estimatedCo2eKg: estimateCo2eFromKg(deliveredRounded),
      includesDemoData,
      demoSurplusKg: round2(demoSurplusKg),
      liveSurplusKg: round2(liveSurplusKg),
    };
  }

  /**
   * Weekly (4 buckets) or Monthly (3 buckets) comparison based on IST calendar windows,
   * reporting partial windows and distinct active calendar dates honestly.
   */
  public getPeriodTrends(
    mode: 'weekly' | 'monthly',
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): PeriodTrendBucket[] {
    const raw = sourceDonations ?? donationRepository.findAll();
    const receiptOnly = Boolean(options?.ngoId && options.status === 'delivered');
    const rows = this.filterDonations(raw, options, receiptOnly);
    const now = Date.now();
    const today = reportingDay(now);
    const midnight = reportingDayNumber(now) * DAY_MS - IST_OFFSET_MS;
    const [year, month] = today.split('-').map(Number);
    const weekly = mode === 'weekly';
    const monthStart = (offset: number) => Date.UTC(year, month - 1 + offset, 1) - IST_OFFSET_MS;
    const label = (ms: number) => new Date(ms).toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata', month: 'short', ...(weekly ? { day: 'numeric' } : { year: 'numeric' }),
    });
    const buckets = Array.from({ length: weekly ? 4 : 3 }, (_, index) => {
      const i = (weekly ? 3 : 2) - index;
      const end = weekly ? midnight + (1 - 7 * i) * DAY_MS : monthStart(1 - i);
      const start = weekly ? end - 7 * DAY_MS : monthStart(-i);
      return {
        start, end, dates: new Set<number>(),
        label: weekly && !i ? 'Last 7 days' : label(start),
        rangeNote: weekly ? label(start) + ' – ' + label(end - 1) :
          i === 0 ? 'Month to date (partial)' : 'Full calendar month',
        recordedKg: 0, deliveredKg: 0, recordsCount: 0, isPartialPeriod: i === 0,
      };
    });
    const bucketAt = (ms: number) => buckets.find(b => ms >= b.start && ms < b.end);
    for (const d of rows) {
      if (!receiptOnly && d.status !== 'cancelled_by_donor') {
        const created = Date.parse(d.createdAt);
        const bucket = bucketAt(created);
        if (bucket) {
          bucket.recordedKg += getNominalSurplusKg(d);
          bucket.recordsCount++;
          bucket.dates.add(reportingDayNumber(created));
        }
      }
      if (d.status !== 'delivered') continue;
      const received = getDeliveredTimestampMs(d);
      const bucket = bucketAt(received);
      if (bucket && isConfirmedDelivery(d, now, received)) {
        bucket.deliveredKg += getConfirmedDeliveredKg(d);
        if (receiptOnly) bucket.recordsCount++;
        bucket.dates.add(reportingDayNumber(received));
      }
    }
    return buckets.map(({ dates, start, end, ...bucket }) => ({
      ...bucket, recordedKg: round2(bucket.recordedKg), deliveredKg: round2(bucket.deliveredKg),
      activeDaysCount: dates.size,
    }));
  }

  /**
   * Explainable rolling-average estimate requiring >= 3 valid records across >= 2 distinct calendar days
   * in the trailing 30-day window. Never fabricates forecasts or claims AI/ML predictions.
   */
  public getExplainableForecast(
    mode: 'donor_surplus' | 'ngo_received',
    options?: Partial<AnalyticsFilterOptions>,
    sourceDonations?: FoodDonation[]
  ): ExplainableForecastSummary {
    const raw = sourceDonations ?? donationRepository.findAll();
    const recent30d = this.filterDonations(raw, {
      ...options,
      timeRange: '30d',
      status: mode === 'ngo_received' ? 'delivered' : options?.status || 'all',
    }, mode === 'ngo_received').filter(d => mode === 'ngo_received' ||
      (d.status !== 'cancelled_by_donor' && getNominalSurplusKg(d) > 0));

    const daySet = new Set<number>();
    const catTotals: Record<FoodCategory, number> = {
      prepared_meals: 0,
      bakery_grains: 0,
      fresh_produce: 0,
      dairy_chilled: 0,
      packaged_dry: 0,
    };

    let totalKg = 0;
    recent30d.forEach((d) => {
      const kg = mode === 'ngo_received' ? getConfirmedDeliveredKg(d) : getNominalSurplusKg(d);
      totalKg += kg;
      catTotals[d.foodCategory] = (catTotals[d.foodCategory] || 0) + kg;
      const ts = mode === 'ngo_received' ? getDeliveredTimestampMs(d) : new Date(d.createdAt).getTime();
      daySet.add(reportingDayNumber(ts));
    });

    const minRecords = 3;
    const minDays = 2;
    const distinctDays = daySet.size;

    if (recent30d.length < minRecords || distinctDays < minDays || totalKg <= 0) {
      return {
        hasSufficientData: false,
        recordCount: recent30d.length,
        distinctDaysCount: distinctDays,
        minimumRecordsRequired: minRecords,
        minimumDaysRequired: minDays,
        projectedDailyAvgKg: null,
        projectedWeeklyKg: null,
        topCategory: null,
        basisDescription: `Found ${recent30d.length} qualifying ${
          recent30d.length === 1 ? 'record' : 'records'
        } across ${distinctDays} calendar ${distinctDays === 1 ? 'day' : 'days'} in the last 30 days.`,
        limitationNote: `At least ${minRecords} qualifying records spanning ${minDays} or more distinct calendar days are required before a rolling-average estimate is shown.`,
      };
    }

    const dailyAvgActive = totalKg / distinctDays;
    // Estimate next-7-day cadence scaled conservatively by active frequency over the observed 30d window
    const weeklyRollingEstimate = (totalKg / 30) * 7;
    const topCat = (Object.entries(catTotals).sort((a, b) => b[1] - a[1])[0]?.[0] || null) as FoodCategory | null;

    return {
      hasSufficientData: true,
      recordCount: recent30d.length,
      distinctDaysCount: distinctDays,
      minimumRecordsRequired: minRecords,
      minimumDaysRequired: minDays,
      projectedDailyAvgKg: round2(dailyAvgActive),
      projectedWeeklyKg: round2(weeklyRollingEstimate),
      topCategory: topCat,
      basisDescription: `Simple rolling average calculated from ${recent30d.length} unique records (${formatKg(totalKg)} kg total) across ${distinctDays} active calendar days over the past 30 days. Weekly estimate = total kg × 7 / 30.`,
      limitationNote:
        'Illustrative statistical average based strictly on past recorded activity (not an AI/ML prediction or guaranteed future volume).',
    };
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
            PENDING_PIPELINE_STATUSES.includes(d.status) && !isExpiredBeforePickup(d)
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
      const deliveredClaims = confirmedDeliveries(myClaims);

      let totalReceivedKg = 0;
      deliveredClaims.forEach((d) => {
        totalReceivedKg += getConfirmedDeliveredKg(d);
      });

      const supplyDemand = this.getNgoSupplyAndDemand(ngoId);

      return {
        role: 'ngo',
        ngoStats: {
          totalReceivedKg: round2(totalReceivedKg),
          mealsProvided: estimateMealsFromKg(totalReceivedKg),
          activeReservationsCount: myClaims.filter((d) => INCOMING_NGO_STATUSES.includes(d.status) && !isExpiredBeforePickup(d)).length,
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
      const completed = confirmedDeliveries(myTasks);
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
