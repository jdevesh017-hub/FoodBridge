import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { LandingPage } from '../components/landing/LandingPage';
import { ImpactView } from '../components/impact/ImpactView';
import { DonorWasteInsights } from '../components/intelligence/DonorWasteInsights';
import { NgoSupplyDemandView } from '../components/intelligence/NgoSupplyDemandView';
import { analyticsService } from '../services/analyticsService';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { LocalDemoBackendProvider } from '../backend/localDemo/LocalDemoBackendProvider';
import { CreateDonationInput } from '../backend/types';
import * as backendConfig from '../backend/config';
import { BackendOperationError } from '../backend/config';
import { storageAdapter } from '../services/storageAdapter';
import { authService } from '../services/authService';
import { FoodDonation, NgoDemandRequest, UserProfile } from '../types';

const TEST_STAGING_URL = process.env.SUPABASE_TEST_URL || '';
const TEST_STAGING_ANON_KEY =
  process.env.SUPABASE_TEST_PUBLISHABLE_KEY || process.env.SUPABASE_TEST_ANON_KEY || '';
const TEST_STAGING_SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || '';
const PROD_SUPABASE_URL = process.env.VITE_SUPABASE_URL || '';

function isIsolatedTarget(url: string): boolean {
  if (!url) return false;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url.trim())) return true;
  if (
    process.env.SUPABASE_TEST_ALLOW_REMOTE === 'true' &&
    process.env.SUPABASE_TEST_TARGET_ENV === 'staging'
  ) {
    const cleanProd = PROD_SUPABASE_URL.trim().replace(/\/+$/, '');
    const cleanTarget = url.trim().replace(/\/+$/, '');
    return cleanTarget === 'https://jdisncivvwdltxexwith.supabase.co' && cleanTarget !== cleanProd;
  }
  return false;
}

const CAN_RUN_STAGING_ANALYTICS =
  isIsolatedTarget(TEST_STAGING_URL) &&
  Boolean(TEST_STAGING_ANON_KEY) &&
  Boolean(TEST_STAGING_SERVICE_KEY);

function makeSampleDonation(overrides: Partial<FoodDonation>): FoodDonation {
  const now = Date.now();
  return {
    id: `don_${Math.random().toString(36).slice(2, 8)}`,
    origin: 'user_created',
    donorId: 'donor_a',
    donorName: 'Kitchen A',
    donorType: 'restaurant',
    donorAddress: '10 Main Rd',
    donorLat: 19.076,
    donorLng: 72.8777,
    donorContactPhone: '',
    foodName: 'Sample Batch',
    foodCategory: 'prepared_meals',
    description: 'Clean surplus',
    dietaryTags: ['vegetarian'],
    quantity: {
      donorEstimatedKg: 10,
      servingsEstimate: 29,
    },
    safety: {
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      temperatureUnit: 'celsius',
      preparationTimestamp: new Date(now - 30 * 60_000).toISOString(),
      safeConsumeUntil: new Date(now + 210 * 60_000).toISOString(),
      hoursSincePreparation: 0.5,
      maxSafeHoldingHours: 4,
      fssaiRuleCitation: 'FSSAI Schedule 4 Part II (Hot Holding)',
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      complianceStatus: 'compliant',
      assessmentOutcome: 'SUITABLE_FOR_REVIEW',
      assessmentReasons: [],
      missingInformation: [],
      warnings: [],
      handlingGuidance: [],
      safetyNotes: [],
      requiresColdChainTransit: false,
      requiresThermalTransit: true,
      assessedAt: new Date(now).toISOString(),
    },
    pickupWindowStart: new Date(now).toISOString(),
    pickupWindowEnd: new Date(now + 120 * 60_000).toISOString(),
    status: 'available',
    timeline: [],
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    ...overrides,
  };
}

describe('Phase 10D: Analytics, Forecasting, Demand Deduplication & Supabase Failure Isolation', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('Computes stage accounting, explainable forecast minimum evidence, and non-overlapping NGO demand coverage', () => {
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    // 1. Donor cohort breakdown distinguishes offered, in-transit, confirmed received, expired/failed, cancelled
    const donorLots: FoodDonation[] = [
      makeSampleDonation({
        id: 'd1',
        status: 'delivered',
        quantity: { donorEstimatedKg: 10, servingsEstimate: 29, deliveredKg: 9.75 },
        timeline: [{ status: 'delivered', timestamp: new Date(now - 2 * day).toISOString(), actor: 'NGO' }],
        impactReceipt: {
          receiptId: 'FB-2026-AAA111',
          donationId: 'd1',
          foodName: 'Sample Batch',
          donorEstimatedKg: 10,
          pickupConfirmedKg: 10,
          deliveredKg: 9.75,
          mealsProvided: 28,
          co2PreventedKg: 24.38,
          deliveredAt: new Date(now - 2 * day).toISOString(),
          donorName: 'Kitchen A',
          ngoName: 'Shelter A',
          volunteerName: 'Vol A',
          fssaiRuleCitation: 'FSSAI',
        },
        createdAt: new Date(now - 2 * day).toISOString(),
      }),
      makeSampleDonation({
        id: 'd2',
        status: 'picked_up',
        quantity: { donorEstimatedKg: 6, servingsEstimate: 17, pickupConfirmedKg: 5.8 },
        createdAt: new Date(now - 1 * day).toISOString(),
      }),
      makeSampleDonation({
        id: 'd3',
        status: 'pickup_failed',
        quantity: { donorEstimatedKg: 4, servingsEstimate: 11 },
        createdAt: new Date(now - 1 * day).toISOString(),
      }),
      makeSampleDonation({
        id: 'd4',
        status: 'cancelled_by_donor',
        quantity: { donorEstimatedKg: 15, servingsEstimate: 43 },
        createdAt: new Date(now - 1 * day).toISOString(),
      }),
    ];

    const pipeline = analyticsService.getDonorPipelineSummary({ donorId: 'donor_a', timeRange: '30d' }, donorLots);
    expect(pipeline.offeredKg).toBe(20);
    expect(pipeline.pickedUpInTransitKg).toBe(5.8);
    expect(pipeline.confirmedReceivedKg).toBe(9.75);
    expect(pipeline.expiredOrFailedKg).toBe(4);
    expect(pipeline.cancelledByDonorKg).toBe(15);
    expect(pipeline.estimatedMeals).toBe(28);
    expect(pipeline.estimatedCo2eKg).toBe(24.38);

    // 2. Forecasting remains disabled when <3 valid records or <2 distinct calendar days
    const singleDayForecast = analyticsService.getExplainableForecast(
      'donor_surplus',
      { donorId: 'donor_a' },
      [
        makeSampleDonation({ id: 'f1', createdAt: new Date(now).toISOString() }),
        makeSampleDonation({ id: 'f2', createdAt: new Date(now).toISOString() }),
        makeSampleDonation({ id: 'f3', createdAt: new Date(now).toISOString() }),
      ]
    );
    expect(singleDayForecast.hasSufficientData).toBe(false);
    expect(singleDayForecast.distinctDaysCount).toBe(1);

    const multiDayForecast = analyticsService.getExplainableForecast(
      'donor_surplus',
      { donorId: 'donor_a' },
      donorLots
    );
    expect(multiDayForecast.hasSufficientData).toBe(true);
    expect(multiDayForecast.recordCount).toBe(3);
    expect(multiDayForecast.distinctDaysCount).toBe(2);
    expect(multiDayForecast.projectedDailyAvgKg).toBe(10);
    expect(multiDayForecast.projectedWeeklyKg).toBe(4.67);

    // 3. Overlapping NGO demands never double-count the same confirmed delivery
    const overlappingDemands: NgoDemandRequest[] = [
      {
        id: 'req_1',
        origin: 'user_created',
        ngoId: 'ngo_a',
        ngoName: 'Shelter A',
        category: 'prepared_meals',
        requestedDailyKg: 10,
        servingsTarget: 29,
        requiredByDate: new Date(now + day).toISOString(),
        urgency: 'high',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date(now).toISOString(),
      },
      {
        id: 'req_2',
        origin: 'user_created',
        ngoId: 'ngo_a',
        ngoName: 'Shelter A',
        category: 'prepared_meals',
        requestedDailyKg: 6,
        servingsTarget: 17,
        requiredByDate: new Date(now + day).toISOString(),
        urgency: 'normal',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date(now).toISOString(),
      },
    ];
    const deliveredToday = makeSampleDonation({
      id: 'del_1',
      status: 'delivered',
      reservedByNgoId: 'ngo_a',
      reservedByNgoName: 'Shelter A',
      foodCategory: 'prepared_meals',
      quantity: { donorEstimatedKg: 10.5, servingsEstimate: 30, deliveredKg: 10.25 },
      timeline: [{ status: 'delivered', timestamp: new Date(now - 60_000).toISOString(), actor: 'Shelter A' }],
      impactReceipt: {
        receiptId: 'FB-2026-NGO001',
        donationId: 'del_1',
        foodName: 'Sample Batch',
        donorEstimatedKg: 10.5,
        pickupConfirmedKg: 10.5,
        deliveredKg: 10.25,
        mealsProvided: 29,
        co2PreventedKg: 25.63,
        deliveredAt: new Date(now - 60_000).toISOString(),
        donorName: 'Kitchen A',
        ngoName: 'Shelter A',
        volunteerName: 'Vol A',
        fssaiRuleCitation: 'FSSAI',
      },
    });
    const sd = analyticsService.getNgoSupplyAndDemand(
      'ngo_a',
      { origin: 'user_created' },
      { donations: [deliveredToday, deliveredToday], demands: overlappingDemands }
    );
    expect(sd.totalDemandKg).toBe(16);
    expect(sd.totalReceivedKg).toBe(10.25);
    expect(sd.totalUnfulfilledKg).toBe(5.75);
  });

  it('Correctly sums offeredKg when nominal weights match', () => {
    const lots = [
      makeSampleDonation({ id: 'a1', quantity: { donorEstimatedKg: 10, servingsEstimate: 29 } }),
      makeSampleDonation({ id: 'a2', quantity: { donorEstimatedKg: 6, servingsEstimate: 17 } }),
      makeSampleDonation({ id: 'a3', status: 'pickup_failed', quantity: { donorEstimatedKg: 4, servingsEstimate: 11 } }),
    ];
    const p = analyticsService.getDonorPipelineSummary({ timeRange: '30d' }, lots);
    expect(p.offeredKg).toBe(20);
  });

  it('Suppresses demo data in SSR Supabase mode for LandingPage, ImpactView, DonorWasteInsights, and NgoSupplyDemandView', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const donorProfile: UserProfile = {
        id: 'supa_donor_1',
        fullName: 'Real Donor',
        email: 'real@donor.org',
        phone: '+91 98200 10000',
        role: 'donor',
        organizationName: 'Clean Kitchen Collective',
        verified: true,
        address: 'Bandra, Mumbai',
        lat: 19.0596,
        lng: 72.8295,
      };
      const ngoProfile: UserProfile = {
        ...donorProfile,
        id: 'supa_ngo_1',
        role: 'ngo',
        organizationName: 'Sunrise Pantry',
      };

      const landingHtml = renderToString(
        <LandingPage onNavigate={() => {}} onOpenAuth={() => {}} />
      );
      expect(landingHtml).not.toContain('2,840');
      expect(landingHtml).toContain('Live Data');

      const impactHtml = renderToString(
        <ImpactView currentUser={donorProfile} currentRole="donor" />
      );
      expect(impactHtml).not.toContain('Demo Data');
      expect(impactHtml).not.toContain('2,840');
      expect(impactHtml).toContain('Loading verified platform impact metrics');

      const donorHtml = renderToString(
        <DonorWasteInsights user={donorProfile} onNavigate={() => {}} />
      );
      expect(donorHtml).not.toContain('Grand Meridian');
      expect(donorHtml).toContain('Loading surplus insights from database');

      const ngoHtml = renderToString(
        <NgoSupplyDemandView user={ngoProfile} onNavigate={() => {}} />
      );
      expect(ngoHtml).not.toContain('Hope Community Kitchen');
      expect(ngoHtml).toContain('Supply &amp; Demand');
    } finally {
      modeSpy.mockRestore();
    }
  });

  it('Preserves independent local_demo publicImpact parity', async () => {
    const demo = new LocalDemoBackendProvider();
    authService.signInWithDemoPersona('donor');
    const pub = await demo.publicImpact.getPublicImpactSummary();
    expect(pub.completedRescuesCount).toBe(0);
    const mine = await demo.publicImpact.getMyImpactSummary!();
    expect(mine?.role).toBe('donor');
    expect(mine?.completedDeliveriesCount).toBeGreaterThanOrEqual(1);
  });

  it(
    'Throws explicit BackendOperationError on Supabase publicImpact/myImpact network failure without fallback',
    { timeout: 30_000 },
    async () => {
      const broken = new SupabaseBackendProvider(
        { url: 'http://127.0.0.1:59997', anonKey: 'sb_publishable_fake' },
        { persistSession: false, detectSessionInUrl: false }
      );
      await Promise.all([
        expect(broken.publicImpact.getPublicImpactSummary()).rejects.toThrow(BackendOperationError),
        expect(broken.publicImpact.getMyImpactSummary!()).rejects.toThrow(BackendOperationError),
      ]);
    }
  );
});

describe.runIf(CAN_RUN_STAGING_ANALYTICS)(
  'Phase 10D Live Staging Analytics & Impact Reconciliation Suite',
  () => {
    it(
      'Reconciles public/account impact, non-delivered exclusions, period boundaries, forecast gates, NGO demand gaps & cross-account isolation',
      { timeout: 150_000 },
      async () => {
        const admin = createClient(TEST_STAGING_URL, TEST_STAGING_SERVICE_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const anonClient = createClient(TEST_STAGING_URL, TEST_STAGING_ANON_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });

        const runTag = `p10d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const createdUserIds: string[] = [];
        const createdDonationIds: string[] = [];
        const createdDemandIds: string[] = [];

        const registerUser = async (
          label: string,
          role: 'donor' | 'ngo' | 'volunteer'
        ) => {
          const email = `fb.${runTag}.${label}@gmail.com`;
          const password = `QaP10D!${runTag}`;
          const { data, error } = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
              role,
              full_name: `QA ${label}`,
              phone: role === 'donor' ? '+91 98200 61111' : role === 'ngo' ? '+91 98200 62222' : '+91 98200 63333',
              address: `100 ${label} Marg, Dadar`,
              lat: role === 'ngo' ? 19.04 : 19.0176,
              lng: role === 'ngo' ? 72.87 : 72.8562,
              organization_name: role === 'volunteer' ? null : `QA ${label} Kitchen`,
              organization_type: role === 'donor' ? 'restaurant' : undefined,
              ngo_registration_number: role === 'ngo' ? `NGO-${label}-${runTag}` : null,
              service_radius_km: role === 'volunteer' ? 25 : undefined,
              has_insulated_bag: true,
              has_cold_chain_box: true,
            },
          });
          if (error || !data.user) throw error || new Error(`Failed user create ${label}`);
          const uid = data.user.id;
          createdUserIds.push(uid);
          await admin.from('profiles').update({ verified: true }).eq('id', uid);
          if (role === 'donor') {
            await admin.from('donor_organizations').update({ verified: true }).eq('owner_user_id', uid);
          } else if (role === 'ngo') {
            await admin.from('ngo_organizations').update({ verified: true }).eq('owner_user_id', uid);
          }

          const provider = new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: false, detectSessionInUrl: false }
          );
          const signInRes = await provider.auth.signInWithPassword(email, password);
          expect(signInRes.success).toBe(true);
          return { userId: uid, provider, profile: signInRes.user! };
        };

        try {
          console.log('[Phase 10D Staging] 1. Verifying clean baseline/reconciliation & anonymous boundaries');
          const computeExpectedPublicFromReceipts = async () => {
            const { data: rows, error: rowsError } = await admin
              .from('delivery_receipts')
              .select('donation_id, donor_id, ngo_id, volunteer_id, delivered_kg, donations!inner(status, origin)')
              .eq('is_demo_data', false)
              .eq('donations.origin', 'user_created')
              .eq('donations.status', 'delivered')
              // Compare server-created receipts against the same database clock as migration 015.
              .gt('delivered_kg', 0).lte('delivered_at', 'now');
            if (rowsError) throw rowsError;
            const { data: openDisputes, error: disputesError } = await admin
              .from('discrepancy_reports')
              .select('donation_id')
              .eq('resolution_status', 'open');
            if (disputesError) throw disputesError;
            const disputedIds = new Set((openDisputes || []).map((r) => r.donation_id));
            const eligible = (rows || []).filter((r) => !disputedIds.has(r.donation_id));
            const totalKg = eligible.reduce((s, r) => s + Number(r.delivered_kg || 0), 0);
            const round2 = (n: number) => Math.round(n * 100) / 100;
            return {
              totalSurplusKgDiverted: round2(totalKg),
              totalMealsRedistributed: totalKg > 0 ? Math.round(totalKg / 0.35) : 0,
              co2EquivalentPreventedKg: Math.round(Math.round(totalKg * 100) * 2.5) / 100,
              completedRescuesCount: new Set(eligible.map((r) => r.donation_id)).size,
              participatingDonorsCount: new Set(eligible.map((r) => r.donor_id)).size,
              participatingNgosCount: new Set(eligible.map((r) => r.ngo_id)).size,
              activeVolunteersCount: new Set(eligible.map((r) => r.volunteer_id).filter(Boolean)).size,
            };
          };

          const emptyPublic = await new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: false, detectSessionInUrl: false }
          ).publicImpact.getPublicImpactSummary();
          expect(emptyPublic).toEqual(await computeExpectedPublicFromReceipts());

          const { error: anonMyImpactErr } = await anonClient.rpc('get_my_impact_summary');
          expect(anonMyImpactErr?.code).toBe('42501');

          const donorA = await registerUser('donor_a', 'donor');
          const donorB = await registerUser('donor_b', 'donor');
          const ngoA = await registerUser('ngo_a', 'ngo');
          const ngoB = await registerUser('ngo_b', 'ngo');
          const volA = await registerUser('vol_a', 'volunteer');

          const now = Date.now();
          const makeLot = (
            foodName: string,
            category: CreateDonationInput['foodCategory'],
            kg: number,
            suffix: string
          ): CreateDonationInput => ({
            foodName: `${foodName} ${runTag}`,
            foodCategory: category,
            description: 'Quality surplus from verified kitchen',
            dietaryTags: ['vegetarian'],
            donorEstimatedKg: kg,
            measuredKg: kg,
            storageCondition: 'hot_held',
            temperatureCelsius: 70,
            temperatureUnit: 'celsius',
            preparationTimestamp: new Date(now - 25 * 60_000).toISOString(),
            bestBeforeTimestamp:
              category === 'dairy_chilled' || category === 'packaged_dry'
                ? new Date(now + 48 * 3600_000).toISOString()
                : undefined,
            isAllergenLabelled: true,
            isCleanPackaged: true,
            packagingCondition: 'food_grade_sealed',
            pickupWindowStart: new Date(now).toISOString(),
            pickupWindowEnd: new Date(now + 180 * 60_000).toISOString(),
            clientRequestId: `p10d_${suffix}_${runTag}`,
          });

          // Lot 1: Prepared meals 12.35 listed -> 12.35 picked -> 12.15 delivered
          console.log('[Phase 10D Staging] 2. Creating Lot 1 & verifying non-delivered stages stay 0 impact');
          const lot1Res = await donorA.provider.donations.createAtomic(
            makeLot('Dal Tadka Rice', 'prepared_meals', 12.35, 'lot1')
          );
          expect(lot1Res.success).toBe(true);
          const donId1 = lot1Res.donationId!;
          createdDonationIds.push(donId1);

          expect((await donorA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);

          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId1, {
                id: ngoA.userId,
                name: 'QA ngo_a Kitchen',
                address: '100 ngo_a Marg',
                lat: 19.04,
                lng: 72.87,
              })
            ).success
          ).toBe(true);
          expect((await ngoA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);

          expect(
            (
              await volA.provider.deliveries.acceptTask(donId1, {
                id: volA.userId,
                name: 'QA vol_a',
                phone: '+91 98200 63333',
              })
            ).success
          ).toBe(true);
          expect((await volA.provider.deliveries.confirmArrivalAtDonor(donId1, volA.userId, 'QA vol_a')).success).toBe(true);
          expect(
            (
              await volA.provider.deliveries.confirmPickup(donId1, volA.userId, 'QA vol_a', 12.35, {
                pickupTempCelsius: 69,
              })
            ).success
          ).toBe(true);
          // Picked up does NOT increment impact yet!
          expect((await donorA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);
          expect((await ngoA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);
          expect((await volA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);

          expect((await volA.provider.deliveries.confirmArrivalAtNgo(donId1, volA.userId, 'QA vol_a')).success).toBe(true);
          const rcpt1 = await ngoA.provider.deliveries.confirmReceipt(donId1, ngoA.userId, 'QA ngo_a Kitchen', {
            receivedKg: 12.15,
            receivingSupervisorName: 'Asha Lead',
          });
          expect(rcpt1.success).toBe(true);
          // Duplicate confirmation rejected
          const dupRcpt1 = await ngoA.provider.deliveries.confirmReceipt(donId1, ngoA.userId, 'QA ngo_a Kitchen', {
            receivedKg: 12.15,
            receivingSupervisorName: 'Asha Lead',
          });
          expect(dupRcpt1.success).toBe(false);

          const pubAfter1 = await donorA.provider.publicImpact.getPublicImpactSummary();
          expect(pubAfter1).toEqual(await computeExpectedPublicFromReceipts());
          expect(pubAfter1.totalSurplusKgDiverted).toBeGreaterThanOrEqual(12.15);
          for (const actor of [donorA, ngoA, volA]) {
            const mine = await actor.provider.publicImpact.getMyImpactSummary!();
            expect(mine?.totalKg).toBe(12.15);
            expect(mine?.estimatedMeals).toBe(35);
            expect(mine?.estimatedCo2eKg).toBe(30.38);
            expect(mine?.completedDeliveriesCount).toBe(1);
          }
          expect((await donorB.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);
          expect((await ngoB.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(0);

          // Lot 2: Bakery 5.40 kg completed -> aggregates cleanly with Lot 1 (12.15 + 5.40 = 17.55 kg)
          console.log('[Phase 10D Staging] 3. Completing Lot 2 & testing cancelled/failed/disputed exclusion');
          const lot2Res = await donorA.provider.donations.createAtomic(
            makeLot('Wheat Chapati', 'bakery_grains', 5.4, 'lot2')
          );
          const donId2 = lot2Res.donationId!;
          createdDonationIds.push(donId2);
          await ngoA.provider.reservations.confirmReservation(donId2, {
            id: ngoA.userId,
            name: 'QA ngo_a Kitchen',
            address: '100 ngo_a Marg',
            lat: 19.04,
            lng: 72.87,
          });
          await volA.provider.deliveries.acceptTask(donId2, { id: volA.userId, name: 'QA vol_a', phone: '+91 98200 63333' });
          await volA.provider.deliveries.confirmArrivalAtDonor(donId2, volA.userId, 'QA vol_a');
          await volA.provider.deliveries.confirmPickup(donId2, volA.userId, 'QA vol_a', 5.4, { pickupTempCelsius: 68 });
          await volA.provider.deliveries.confirmArrivalAtNgo(donId2, volA.userId, 'QA vol_a');
          await ngoA.provider.deliveries.confirmReceipt(donId2, ngoA.userId, 'QA ngo_a Kitchen', {
            receivedKg: 5.4,
            receivingSupervisorName: 'Asha Lead',
          });

          // Lot 3 cancelled by donor, Lot 4 pickup_failed, Lot 5 disputed
          const lot3Res = await donorA.provider.donations.createAtomic(
            makeLot('Cancelled Curry', 'prepared_meals', 8, 'lot3')
          );
          const donId3 = lot3Res.donationId!;
          createdDonationIds.push(donId3);
          await donorA.provider.donations.cancelByDonor(donId3, 'Kitchen closed early');

          const lot4Res = await donorA.provider.donations.createAtomic(
            makeLot('Failed Produce', 'fresh_produce', 7.5, 'lot4')
          );
          const donId4 = lot4Res.donationId!;
          createdDonationIds.push(donId4);
          await ngoA.provider.reservations.confirmReservation(donId4, {
            id: ngoA.userId,
            name: 'QA ngo_a Kitchen',
            address: '100 ngo_a Marg',
            lat: 19.04,
            lng: 72.87,
          });
          await volA.provider.deliveries.acceptTask(donId4, { id: volA.userId, name: 'QA vol_a', phone: '+91 98200 63333' });
          await volA.provider.deliveries.confirmArrivalAtDonor(donId4, volA.userId, 'QA vol_a');
          await volA.provider.deliveries.reportPickupFailure(donId4, volA.userId, 'QA vol_a', 'Batch spoiled');

          const lot5Res = await donorA.provider.donations.createAtomic(
            makeLot('Disputed Khichdi', 'prepared_meals', 6.25, 'lot5')
          );
          const donId5 = lot5Res.donationId!;
          createdDonationIds.push(donId5);
          await ngoA.provider.reservations.confirmReservation(donId5, {
            id: ngoA.userId,
            name: 'QA ngo_a Kitchen',
            address: '100 ngo_a Marg',
            lat: 19.04,
            lng: 72.87,
          });
          await volA.provider.deliveries.acceptTask(donId5, { id: volA.userId, name: 'QA vol_a', phone: '+91 98200 63333' });
          await volA.provider.deliveries.confirmArrivalAtDonor(donId5, volA.userId, 'QA vol_a');
          await volA.provider.deliveries.confirmPickup(donId5, volA.userId, 'QA vol_a', 6.25, { pickupTempCelsius: 67 });
          await volA.provider.deliveries.confirmArrivalAtNgo(donId5, volA.userId, 'QA vol_a');
          await ngoA.provider.deliveries.reportDiscrepancy(donId5, ngoA.userId, 'ngo', {
            reportedAt: new Date().toISOString(),
            reportedByRole: 'ngo',
            reporterName: 'Asha Lead',
            issueType: 'damaged_food',
            details: 'Container damaged during transport',
          });

          const pubAfterAll = await donorA.provider.publicImpact.getPublicImpactSummary();
          expect(pubAfterAll).toEqual(await computeExpectedPublicFromReceipts());
          expect(pubAfterAll.totalSurplusKgDiverted).toBeGreaterThanOrEqual(17.55);

          // Account-scoped impact summaries across all 3 participants reconcile to exact 17.55 kg (and exclude Lots 3-5)
          for (const actor of [donorA, ngoA, volA]) {
            const mineAfter2 = await actor.provider.publicImpact.getMyImpactSummary!();
            expect(mineAfter2?.totalKg).toBe(17.55);
            expect(mineAfter2?.estimatedMeals).toBe(50);
            expect(mineAfter2?.estimatedCo2eKg).toBe(43.88);
            expect(mineAfter2?.completedDeliveriesCount).toBe(2);
          }
          const { count: excludedReceipts } = await admin
            .from('delivery_receipts')
            .select('*', { count: 'exact', head: true })
            .in('donation_id', [donId3, donId4, donId5]);
          expect(excludedReceipts).toBe(0);

          const mine = await donorA.provider.publicImpact.getMyImpactSummary!();
          expect(mine?.ownerId).toBe(donorA.userId);
          // This run owns both receipts. Verify both independent demo flags and the upper time bound.
          const receipt = await admin.from('delivery_receipts').select('delivered_at').eq('donation_id', donId2).single().throwOnError();
          for (const change of [{ is_demo_data: true }, { delivered_at: new Date(Date.now() + 86400000).toISOString() }]) {
            await admin.from('delivery_receipts').update(change).eq('donation_id', donId2).throwOnError();
            expect((await donorA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(12.15);
            expect((await ngoA.provider.publicImpact.getPublicImpactSummary()).totalSurplusKgDiverted).toBeCloseTo(pubAfterAll.totalSurplusKgDiverted - 5.4);
            await admin.from('delivery_receipts').update({ is_demo_data: false, delivered_at: receipt.data.delivered_at }).eq('donation_id', donId2).throwOnError();
          }
          await admin.from('donations').update({ origin: 'curated_demo' }).eq('id', donId2).throwOnError();
          expect((await ngoA.provider.publicImpact.getMyImpactSummary!())?.totalKg).toBe(12.15);
          expect((await ngoA.provider.publicImpact.getPublicImpactSummary()).totalSurplusKgDiverted).toBeCloseTo(pubAfterAll.totalSurplusKgDiverted - 5.4);
          await admin.from('donations').update({ origin: 'user_created' }).eq('id', donId2).throwOnError();

          // Donor analytics period filter & forecast check + Donor B isolation
          console.log('[Phase 10D Staging] 4. Verifying Donor date boundaries, forecast gates & isolation');
          const dayMs = 24 * 3600_000;
          await admin.from('donations').update({ created_at: new Date(now - 40 * dayMs).toISOString() }).eq('id', donId2);
          await admin.from('donations').update({ created_at: new Date(now - 4 * dayMs).toISOString() }).eq('id', donId4);

          const donorALive = await donorA.provider.donations.findByDonorId!(donorA.userId);
          expect(donorALive.length).toBe(5);
          const donorBRead = await donorB.provider.donations.findByDonorId!(donorA.userId);
          expect(donorBRead.length).toBe(0);

          const kpi30d = analyticsService.getFoodWasteKpis({ donorId: donorA.userId, timeRange: '30d' }, donorALive);
          const kpi90d = analyticsService.getFoodWasteKpis({ donorId: donorA.userId, timeRange: '90d' }, donorALive);
          expect(kpi30d.completedDeliveriesCount).toBe(1);
          expect(kpi30d.totalDeliveredKg).toBe(12.15);
          expect(kpi90d.completedDeliveriesCount).toBe(2);
          expect(kpi90d.totalDeliveredKg).toBe(17.55);

          const forecast30d = analyticsService.getExplainableForecast('donor_surplus', { donorId: donorA.userId }, donorALive);
          expect(forecast30d.hasSufficientData).toBe(true); // donId1, donId4 (-4d), donId5 span 2 distinct calendar days!

          // NGO Supply & Demand overlapping requests + shortages + isolation
          console.log('[Phase 10D Staging] 5. Verifying NGO Supply & Demand coverage, shortages & isolation');
          const reqPrep1 = await ngoA.provider.demands.createAuthorized(
            {
              id: 'tmp1',
              origin: 'user_created',
              ngoId: ngoA.userId,
              ngoName: 'QA ngo_a Kitchen',
              category: 'prepared_meals',
              requestedDailyKg: 10,
              servingsTarget: 29,
              requiredByDate: new Date(now + dayMs).toISOString(),
              urgency: 'high',
              status: 'active',
              fulfilledKg: 0,
              notes: 'Dinner service',
              clientRequestId: `p10d_dem1_${runTag}`,
              createdAt: new Date().toISOString(),
            },
            { id: ngoA.userId, role: 'ngo' }
          );
          const reqPrep2 = await ngoA.provider.demands.createAuthorized(
            {
              id: 'tmp2',
              origin: 'user_created',
              ngoId: ngoA.userId,
              ngoName: 'QA ngo_a Kitchen',
              category: 'prepared_meals',
              requestedDailyKg: 8,
              servingsTarget: 23,
              requiredByDate: new Date(now + dayMs).toISOString(),
              urgency: 'normal',
              status: 'active',
              fulfilledKg: 0,
              notes: 'Morning buffer',
              clientRequestId: `p10d_dem2_${runTag}`,
              createdAt: new Date().toISOString(),
            },
            { id: ngoA.userId, role: 'ngo' }
          );
          const reqDairy = await ngoA.provider.demands.createAuthorized(
            {
              id: 'tmp3',
              origin: 'user_created',
              ngoId: ngoA.userId,
              ngoName: 'QA ngo_a Kitchen',
              category: 'dairy_chilled',
              requestedDailyKg: 10,
              servingsTarget: 29,
              requiredByDate: new Date(now + dayMs).toISOString(),
              urgency: 'high',
              status: 'active',
              fulfilledKg: 0,
              notes: 'Milk program',
              clientRequestId: `p10d_dem3_${runTag}`,
              createdAt: new Date().toISOString(),
            },
            { id: ngoA.userId, role: 'ngo' }
          );
          expect(reqPrep1.success && reqPrep2.success && reqDairy.success).toBe(true);
          createdDemandIds.push(reqPrep1.demand!.id, reqPrep2.demand!.id, reqDairy.demand!.id);

          // Direct fulfilled_kg manipulation blocked by trigger; NGO B sees zero NGO A demands
          const { error: tamperErr } = await (ngoA.provider as any).client
            .from('ngo_demand_requests')
            .update({ fulfilled_kg: 18 })
            .eq('id', reqPrep1.demand!.id);
          expect(tamperErr).not.toBeNull();
          expect((await ngoB.provider.demands.findByNgoId(ngoA.userId)).length).toBe(0);
          expect((await ngoB.provider.donations.findAll()).some((d) => d.id === donId1)).toBe(false);

          const [ngoDemands, ngoDonations] = await Promise.all([
            ngoA.provider.demands.findByNgoId(ngoA.userId),
            ngoA.provider.donations.findAll(),
          ]);
          const claims = await ngoA.provider.donations.findAnalytics!('ngo', ngoA.userId);
          expect(analyticsService.getNgoHistoricalReceipts(ngoA.userId, { timeRange: '7d' }, claims).totalReceivedKg).toBe(17.55);
          expect(await ngoB.provider.donations.findAnalytics!('ngo', ngoA.userId)).toHaveLength(0);
          expect(await donorB.provider.donations.findAnalytics!('donor', donorA.userId)).toHaveLength(0);
          const ngoSd = analyticsService.getNgoSupplyAndDemand(
            ngoA.userId,
            { origin: 'all' },
            { donations: ngoDonations, demands: ngoDemands }
          );
          expect(ngoSd.totalDemandKg).toBe(28); // 10 + 8 + 10
          // Only Lot 1 (12.15 kg) + Lot 2 (5.40 kg) delivered within 24h (delivered_at is now for both)
          expect(ngoSd.totalReceivedKg).toBe(17.55);
          // prepared_meals: 18 requested vs 12.15 received -> 5.85 unmet
          // bakery_grains: 0 requested vs 5.40 excess (does NOT offset prepared_meals or dairy_chilled!)
          // dairy_chilled: 10 requested vs 0 received -> 10 unmet
          const prepMetric = ngoSd.metrics.find((m) => m.category === 'prepared_meals')!;
          expect(prepMetric.receivedKg).toBe(12.15);
          expect(prepMetric.unfulfilledDemandKg).toBe(5.85);
          expect(ngoSd.totalUnfulfilledKg).toBe(15.85);
          expect(ngoSd.netAggregateDeficitKg).toBe(10.45); // 28 - 17.55

          // Exact server page boundary, tied dates, then one extra row. Never expose these in discovery.
          const ids = Array.from({ length: 1001 }, () => crypto.randomUUID());
          const created = new Date(now).toISOString();
          try {
            for (let i = 0; i < ids.length; i += 250) {
              const batch = ids.slice(i, i + 250);
              await admin.from('donations').insert(batch.map(id => ({
                id, donor_id: donorA.userId, donor_name_snapshot: runTag, donor_type: 'restaurant',
                donor_address: 'QA', donor_lat: 19, donor_lng: 72, food_name: runTag,
                food_category: 'prepared_meals', donor_estimated_kg: 1, servings_estimate: 3,
                pickup_window_start: created, pickup_window_end: new Date(now + dayMs).toISOString(),
                status: 'cancelled_by_donor', created_at: created,
              }))).throwOnError();
              await admin.from('ngo_demand_requests').insert(batch.map(id => ({
                id, ngo_id: ngoA.userId, ngo_name_snapshot: runTag, category: 'prepared_meals',
                requested_daily_kg: 1, servings_target: 3, required_by_date: new Date(now + dayMs).toISOString(),
                urgency: 'normal', created_at: created,
              }))).throwOnError();
            }
            const lots = await donorA.provider.donations.findAnalytics!('donor', donorA.userId);
            const requests = await ngoA.provider.demands.findByNgoId(ngoA.userId);
            expect(new Set(lots.map(d => d.id))).toEqual(new Set([...createdDonationIds, ...ids]));
            expect(new Set(requests.map(r => r.id))).toEqual(new Set([...createdDemandIds, ...ids]));
            expect(analyticsService.getNgoSupplyAndDemand(ngoA.userId, {}, { donations: claims, demands: requests }).totalDemandKg).toBe(1029);
          } finally {
            await admin.from('donations').delete().eq('donor_id', donorA.userId).eq('food_name', runTag).throwOnError();
            await admin.from('ngo_demand_requests').delete().eq('ngo_id', ngoA.userId).eq('ngo_name_snapshot', runTag).throwOnError();
          }
        } finally {
          if (createdDemandIds.length > 0) {
            await admin.from('ngo_demand_requests').delete().in('id', createdDemandIds);
          }
          if (createdDonationIds.length > 0) {
            for (const tbl of [
              'delivery_receipts',
              'discrepancy_reports',
              'delivery_lifecycle_events',
              'volunteer_assignments',
              'reservations',
              'reservation_holds',
              'food_safety_history',
              'food_safety_assessments',
              'donation_private_contacts',
            ]) {
              await admin.from(tbl).delete().in('donation_id', createdDonationIds);
            }
            await admin.from('audit_logs').delete().in('entity_id', createdDonationIds);
            await admin.from('donations').delete().in('id', createdDonationIds);
          }
          if (createdUserIds.length > 0) {
            await admin.from('audit_logs').delete().in('actor_id', createdUserIds);
          }
          for (const uid of createdUserIds) {
            await admin.auth.admin.deleteUser(uid);
          }
        }
      }
    );
  }
);
