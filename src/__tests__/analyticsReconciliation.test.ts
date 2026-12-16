import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyticsService as analytics } from '../services/analyticsService';
import {
  confirmedDeliveries, DAY_MS, estimateCo2eFromKg, estimateMealsFromKg,
  isActiveDemand, reportingDay,
} from '../services/confirmedDelivery';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { mapSupabaseDonationRow } from '../backend/supabase/donationMapper';
import type { FoodDonation, NgoDemandRequest } from '../types';

const now = Date.parse('2027-01-01T00:30:00+05:30');
const iso = (ms: number) => new Date(ms).toISOString();
const scope = { ngoId: 'ngo', origin: 'user_created' } as const;
const row = (id: string, received = now, kg = 1.19) => ({
  id, donor_id: 'donor', created_at: iso(received - 40 * DAY_MS), origin: 'user_created',
  status: 'delivered', food_category: 'prepared_meals', donor_estimated_kg: 2,
  reservations: [{ ngo_id: 'ngo', status: 'completed' }],
  delivery_receipts: { id: 'receipt-' + id, donation_id: id, delivered_at: iso(received), delivered_kg: kg, is_demo_data: false },
});
const lot = (id: string, received = now, kg = 1.19) => mapSupabaseDonationRow(row(id, received, kg));
const demand = (id: string, status: NgoDemandRequest['status'], days = 0) => ({
  id, status, ngoId: 'ngo', category: 'prepared_meals', requestedDailyKg: 5,
  fulfilledKg: status === 'partially_fulfilled' ? 2 : 0,
  requiredByDate: iso(now + days * DAY_MS), origin: 'user_created',
} as NgoDemandRequest);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Receipt reconciliation', () => {
  it.each([7, 30, 90] as const)('uses confirmation instants at both boundaries of %i days', days => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const cutoff = now - days * DAY_MS;
    const rows = [lot('outside', cutoff - 1), lot('edge', cutoff), lot('now'), lot('future', now + 1)];
    const timeRange = `${days}d` as const;
    const history = analytics.getNgoHistoricalReceipts('ngo', { timeRange }, rows);
    expect(history.totalReceivedKg).toBe(2.38);
    expect(analytics.getNgoHistoricalReceipts('ngo', {timeRange: 'all'}, rows).completedDeliveriesCount).toBe(3);
    expect(analytics.getDonorPipelineSummary({ donorId: 'donor', timeRange }, [rows[1]]).offeredCount).toBe(0);
  });

  it('separates IST calendar buckets at midnight, month and year change from rolling 24h', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const midnight = Date.parse('2026-12-31T18:30:00Z');
    expect(reportingDay(midnight - 1)).toBe('2026-12-31');
    expect(reportingDay(midnight)).toBe('2027-01-01');
    const rows = [lot('a', midnight - 1), lot('b', midnight), lot('c', now + 1)];
    const filter = { ...scope, status: 'delivered' } as const;
    expect(analytics.getPeriodTrends('monthly', filter, rows).map(p => p.deliveredKg)).toEqual([0, 1.19, 1.19]);
    const boundary = midnight - 6 * DAY_MS;
    expect(analytics.getPeriodTrends('weekly', filter, [lot('a', boundary - 1), lot('b', boundary)])
      .map(p => p.deliveredKg)).toEqual([0, 0, 1.19, 1.19]);
    const daily = analytics.getNgoSupplyAndDemand('ngo', {}, {
      donations: [...rows, lot('d', now - DAY_MS), lot('e', now - DAY_MS - 1)], demands: [],
    });
    expect(daily.totalReceivedKg).toBe(3.57);
  });

  it('deduplicates before the statistical gate and uses receipt dates despite stale timeline events', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const a = lot('a'), b = lot('b', now - DAY_MS);
    a.timeline = [{ status: 'delivered', timestamp: iso(now - 50 * DAY_MS), actor: 'NGO' }];
    const rows = [a, b, b, { ...b, id: 'c', impactReceipt: { ...b.impactReceipt!, donationId: 'c' } }, lot('future', now + 1)];
    expect(analytics.getExplainableForecast('ngo_received', scope, rows))
      .toMatchObject({ hasSufficientData: false, recordCount: 2, distinctDaysCount: 2 });
    expect(analytics.getExplainableForecast('ngo_received', scope, [...rows, lot('d')]))
      .toMatchObject({ hasSufficientData: true, recordCount: 3, projectedWeeklyKg: 0.83, projectedDailyAvgKg: 1.79 });
    const donorRows = [a, b, b].map(d => ({...d, createdAt: d.impactReceipt!.deliveredAt}));
    expect(analytics.getExplainableForecast('donor_surplus', {}, donorRows).recordCount).toBe(2);
  });

  it('reconciles all views with SQL eligibility, positive finite receipt kg and unique IDs', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const valid = lot('valid');
    const rows: FoodDonation[] = [valid, valid, lot('zero', now, 0), lot('negative', now, -1),
      lot('invalid', now, NaN), lot('future', now + 1),
      { ...lot('missing'), impactReceipt: undefined },
      { ...lot('demo'), origin: 'curated_demo' },
      { ...lot('flag'), impactReceipt: { ...lot('flag').impactReceipt!, isDemoData: true } },
      ...(['pickup_failed', 'cancelled_by_donor', 'cancelled_by_ngo', 'awaiting_ngo_confirmation', 'disputed', 'delivery_issue'] as const)
        .map(status => ({ ...lot(status), status })),
      ...['open', 'resolved', 'cancelled'].map(resolution_status =>
        mapSupabaseDonationRow({ ...row(resolution_status), discrepancy_reports: { resolution_status } })),
    ];
    expect(confirmedDeliveries(rows, true)).toHaveLength(3);
    expect(analytics.getFoodWasteKpis(scope, rows).totalDeliveredKg).toBe(3.57);
    expect(analytics.getDonorPipelineSummary(scope, rows).confirmedReceivedKg).toBe(3.57);
    expect(analytics.getNgoSupplyAndDemand('ngo', scope, { donations: rows, demands: [] }).totalReceivedKg).toBe(3.57);
    expect(analytics.getCategoryAnalysis(scope, rows)[0].deliveredKg).toBe(3.57);
  });

  it('uses deadlines before pickup only and excludes expired listings from pending quantities', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const rows = ['pickup', 'safety', 'open', 'collected'].map(id => ({
      ...lot(id), impactReceipt: undefined, status: id === 'collected' ? 'picked_up' : 'available',
      pickupWindowEnd: iso(id === 'open' || id === 'safety' ? now + 1 : now),
      safety: { ...lot(id).safety, safeConsumeUntil: iso(id === 'safety' ? now - 1 : now + DAY_MS) },
    } as FoodDonation));
    expect(analytics.getFoodWasteKpis({}, rows).pendingQuantitiesKg).toMatchObject({available: 2, pickedUp: 2});
    expect(analytics.getDonorPipelineSummary({}, rows)).toMatchObject({expiredOrFailedCount: 2, pickedUpInTransitKg: 2});
  });

  it('counts due and future daily targets once and applies shared receipts once per category', () => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const active = demand('a', 'active');
    const demands = [active, active, demand('b', 'partially_fulfilled', 1), demand('c', 'expired'),
      demand('d', 'fulfilled'), demand('e', 'cancelled'), demand('f', 'active', -1)];
    expect(demands.map(d => isActiveDemand(d))).toEqual([true, true, true, false, false, false, false]);
    expect(analytics.getNgoSupplyAndDemand('ngo', {}, { demands, donations: [lot('a', now, 3)] }))
      .toMatchObject({ totalDemandKg: 10, totalUnfulfilledKg: 7, overallCoveragePct: 30 });
  });

  it('rounds aggregate hundredths like numeric, independently from stored receipt estimates', () => {
    expect(estimateCo2eFromKg(1.19)).toBe(2.98);
    expect(estimateCo2eFromKg(1.19 + 1.19)).toBe(5.95);
    expect(estimateMealsFromKg(0.35)).toBe(1);
    expect(estimateMealsFromKg(17.55)).toBe(50);
  });
});

describe('Supabase analytics pagination over actual PostgREST request builders', () => {
  function configure(size: number, fail = false) {
    const requests: URL[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      requests.push(url);
      const q = url.searchParams;
      const after = Number(q.get('id')?.slice(3) ?? 0);
      if (fail && after) return Response.json({ message: 'Page failed' }, {status: 400});
      const count = Math.min(Number(q.get('limit')), size - after);
      const data = Array.from({ length: count }, (_, i) => ({
        ...row(String(after + i + 1).padStart(6, '0')), ngo_id: 'ngo', requested_daily_kg: 1,
      }));
      return Response.json(data);
    });
    const provider = new SupabaseBackendProvider({ url: 'http://127.0.0.1:54321', anonKey: 'sb_publishable_test' },
      { persistSession: false, detectSessionInUrl: false });
    return {provider, requests};
  }
  it.each([0, 999, 1000, 1001, 2501])('reconciles %i rows with tied dates and a unique cursor', async size => {
    const {provider, requests} = configure(size);
    const donor = await provider.donations.findAnalytics!('donor', 'donor');
    const ngo = await provider.donations.findAnalytics!('ngo', 'ngo');
    const needs = await provider.demands.findByNgoId('ngo');
    for (const result of [donor, ngo, needs]) {
      expect(result).toHaveLength(size);
      expect(new Set(result.map(d => d.id)).size).toBe(size);
    }
    for (const {searchParams: q, pathname} of requests) {
      expect(q.get('order')).toBe('id.asc');
      expect(q.get('origin')).toBe('eq.user_created');
      expect(q.get('select')).not.toMatch(/contact|history|assignment|lifecycle|phone|\*/);
      if (pathname.endsWith('donations')) {
        expect(q.get('donor_id') || q.get('reservations.ngo_id')).toMatch(/^eq\.(donor|ngo)$/);
        if (q.has('reservations.ngo_id')) expect(q.get('select')).toContain('reservations!inner');
      } else expect(q.get('ngo_id')).toBe('eq.ngo');
    }
    expect(requests).toHaveLength(3 * (Math.ceil(size / 1000) + 1));
  });
  it('rejects partial data when a subsequent page fails', async () => {
    const {provider} = configure(1001, true);
    await expect(provider.donations.findAnalytics!('ngo','ngo')).rejects.toThrow('Page failed');
    await expect(provider.demands.findByNgoId('ngo')).rejects.toThrow('Page failed');
  });
});
