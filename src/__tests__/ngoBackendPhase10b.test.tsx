import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { NgoDashboard } from '../components/ngo/NgoDashboard';
import { NgoSupplyDemandView } from '../components/intelligence/NgoSupplyDemandView';
import { mapSupabaseDemandRow, mapSupabaseDonationRow } from '../backend/supabase/donationMapper';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { LocalDemoBackendProvider } from '../backend/localDemo/LocalDemoBackendProvider';
import { CreateDonationInput } from '../backend/types';
import * as backendConfig from '../backend/config';
import { BackendOperationError } from '../backend/config';
import { formatReceiptReference } from '../utils/receiptFormat';
import { storageAdapter } from '../services/storageAdapter';
import { authService } from '../services/authService';
import { FoodDonation, UserProfile } from '../types';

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
    return Boolean(cleanTarget && cleanTarget !== cleanProd);
  }
  return false;
}

const CAN_RUN_STAGING_NGO =
  isIsolatedTarget(TEST_STAGING_URL) &&
  Boolean(TEST_STAGING_ANON_KEY) &&
  Boolean(TEST_STAGING_SERVICE_KEY);

describe('Phase 10B: NGO Backend Mapping, UI Isolation & Local Demo Independence', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('mapSupabaseDemandRow maps database columns into NgoDemandRequest with accurate decimals', () => {
    const mapped = mapSupabaseDemandRow({
      id: 'dem_test_1',
      origin: 'user_created',
      ngo_id: 'ngo_user_1',
      ngo_name_snapshot: 'Annapurna Kitchen',
      category: 'prepared_meals',
      requested_daily_kg: '22.50',
      servings_target: 64,
      urgency: 'high',
      required_by_date: '2026-12-20',
      notes: 'Urgent lunch distribution',
      status: 'active',
      fulfilled_kg: '5.25',
      created_at: '2026-12-15T08:00:00.000Z',
      updated_at: '2026-12-15T09:00:00.000Z',
    });

    expect(mapped.id).toBe('dem_test_1');
    expect(mapped.origin).toBe('user_created');
    expect(mapped.ngoId).toBe('ngo_user_1');
    expect(mapped.ngoName).toBe('Annapurna Kitchen');
    expect(mapped.category).toBe('prepared_meals');
    expect(mapped.requestedDailyKg).toBe(22.5);
    expect(mapped.servingsTarget).toBe(64);
    expect(mapped.urgency).toBe('high');
    expect(mapped.requiredByDate).toBe('2026-12-20');
    expect(mapped.notes).toBe('Urgent lunch distribution');
    expect(mapped.status).toBe('active');
    expect(mapped.fulfilledKg).toBe(5.25);
  });

  it('mapSupabaseDonationRow populates volunteerPhone and handles disputed assignment records cleanly', () => {
    const now = '2026-12-15T10:00:00.000Z';
    const mapped = mapSupabaseDonationRow({
      id: 'don_ngo_map_1',
      origin: 'user_created',
      donor_id: 'donor_1',
      donor_name_snapshot: 'Fresh Bakery',
      donor_type: 'bakery',
      donor_address: '42 Baker Street',
      donor_lat: 19.076,
      donor_lng: 72.8777,
      food_name: 'Wholegrain Bread',
      food_category: 'bakery_grains',
      description: 'Assorted loaves',
      dietary_tags: ['vegetarian'],
      donor_estimated_kg: '14.25',
      servings_estimate: 41,
      pickup_window_start: now,
      pickup_window_end: '2026-12-15T15:00:00.000Z',
      status: 'disputed',
      created_at: now,
      updated_at: now,
      reservations: [
        {
          ngo_id: 'ngo_1',
          ngo_name_snapshot: 'Hope Kitchen',
          reserved_at: now,
          status: 'active',
        },
      ],
      volunteer_assignments: [
        {
          volunteer_id: 'vol_1',
          volunteer_name_snapshot: 'Asha Courier',
          volunteer_phone_snapshot: '+91 98200 22222',
          accepted_at: now,
          status: 'disputed',
        },
      ],
      donation_private_contacts: [
        {
          donor_contact_phone: '+91 98200 11111',
        },
      ],
    });

    expect(mapped.status).toBe('disputed');
    expect(mapped.reservedByNgoId).toBe('ngo_1');
    expect(mapped.assignedVolunteerId).toBe('vol_1');
    expect(mapped.assignedVolunteerName).toBe('Asha Courier');
    expect(mapped.donorContactPhone).toBe('+91 98200 11111');
    expect(mapped.volunteerPhone).toBe('+91 98200 22222');
  });

  it('NgoDashboard renders loading state without showing 0 stats or fake empty claims while fetching from Supabase', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const ngoUser: UserProfile = {
        id: 'ngo_verified_ssr',
        fullName: 'Meera Manager',
        email: 'ngo@example.org',
        role: 'ngo',
        organizationName: 'Seva Sadan Kitchen',
        address: '10 Temple Road',
        lat: 19.076,
        lng: 72.8777,
        phone: '+91 98200 33333',
        verified: true,
        isDemoUser: false,
      };

      const html = renderToString(
        <NgoDashboard
          user={ngoUser}
          initialTab="overview"
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      );

      expect(html).toContain("Loading your organization&#x27;s food records...");
      expect(html).not.toContain('Active Claims');
      expect(html).not.toContain('No active food claims');
      expect(html).not.toContain('Artisan Whole Wheat Loaves');
    } finally {
      modeSpy.mockRestore();
    }
  });

  it('NgoSupplyDemandView renders Supabase loading state and hides demo rows without affecting local_demo', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const ngoUser: UserProfile = {
        id: 'ngo_verified_sd',
        fullName: 'Meera Manager',
        email: 'ngo@example.org',
        role: 'ngo',
        organizationName: 'Seva Sadan Kitchen',
        address: '10 Temple Road',
        lat: 19.076,
        lng: 72.8777,
        phone: '+91 98200 33333',
        verified: true,
        isDemoUser: false,
      };

      const html = renderToString(
        <NgoSupplyDemandView user={ngoUser} onNavigate={() => {}} />
      );
      expect(html).toContain('Supply &amp; Demand');
      expect(html).toContain("Loading your organization&#x27;s food requests...");
      expect(html).not.toContain('Asha Community Kitchen');
    } finally {
      modeSpy.mockRestore();
    }
  });

  it('LocalDemoBackendProvider keeps NGO discovery, reservation locks, demand CRUD and receipt confirmation independent', async () => {
    authService.signInWithDemoPersona('ngo');
    const ngo = authService.getCurrentSession().profile!;
    const demoProvider = new LocalDemoBackendProvider();

    const allDonations = await demoProvider.donations.findAll();
    const available = allDonations.filter((d) => d.status === 'available');
    expect(available.length).toBeGreaterThan(0);

    const demandRes = await demoProvider.demands.createAuthorized(
      {
        id: 'dem_local_test_1',
        ngoId: ngo.id,
        ngoName: ngo.organizationName || ngo.fullName,
        category: 'prepared_meals',
        requestedDailyKg: 18.5,
        servingsTarget: 53,
        urgency: 'high',
        requiredByDate: '2026-12-22',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date().toISOString(),
        notes: 'Demo demand test',
      },
      ngo
    );
    expect(demandRes.success).toBe(true);
    const list = await demoProvider.demands.findByNgoId(ngo.id);
    expect(list.some((d) => d.id === demandRes.demand?.id && d.requestedDailyKg === 18.5)).toBe(
      true
    );

    const editRes = await demoProvider.demands.updateAuthorized(
      demandRes.demand!.id,
      { requestedDailyKg: 21.25 },
      ngo
    );
    expect(editRes.success).toBe(true);
    expect(editRes.demand?.requestedDailyKg).toBe(21.25);

    const cancelRes = await demoProvider.demands.cancelAuthorized(demandRes.demand!.id, ngo);
    expect(cancelRes.success).toBe(true);
    expect(cancelRes.demand?.status).toBe('cancelled');

    // Demo delivery tolerance guard rejects extreme quantity discrepancy and keeps awaiting confirmation
    const target = available[0];
    const rsvDemo = await demoProvider.reservations.confirmReservation(target.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
    });
    expect(rsvDemo.success).toBe(true);
    authService.signInWithDemoPersona('volunteer');
    const vol = authService.getCurrentSession().profile!;
    await demoProvider.deliveries.acceptTask(target.id, {
      id: vol.id,
      name: vol.fullName,
      phone: vol.phone,
    });
    await demoProvider.deliveries.confirmArrivalAtDonor(target.id, vol.id, vol.fullName);
    await demoProvider.deliveries.confirmPickup(target.id, vol.id, vol.fullName, target.quantity.donorEstimatedKg, {
      pickupTempCelsius: target.safety.storageCondition === 'frozen' ? -20 : target.safety.storageCondition === 'refrigerated' ? 3 : 68,
    });
    await demoProvider.deliveries.confirmArrivalAtNgo(target.id, vol.id, vol.fullName);
    authService.signInWithDemoPersona('ngo');
    const unreasonableDemo = await demoProvider.deliveries.confirmReceipt(
      target.id,
      ngo.id,
      ngo.organizationName || ngo.fullName,
      {
        receivedKg: 0.2,
        receivingSupervisorName: 'Meera Supervisor',
      }
    );
    expect(unreasonableDemo.success).toBe(false);
    expect(unreasonableDemo.error).toMatch(/Report Issue/i);
  });

  it(
    'SupabaseBackendProvider throws explicit BackendOperationError without localStorage fallback on NGO network failures',
    { timeout: 20_000 },
    async () => {
      authService.signInWithDemoPersona('ngo');
      const broken = new SupabaseBackendProvider(
        { url: 'http://127.0.0.1:59998', anonKey: 'sb_publishable_fake' },
        { persistSession: false, detectSessionInUrl: false }
      );
      await expect(broken.donations.findAll()).rejects.toThrow(BackendOperationError);
      await expect(broken.reservations.acquireLock('don_1', 'ngo_1')).rejects.toThrow(
        BackendOperationError
      );
      await expect(broken.demands.findByNgoId('ngo_1')).rejects.toThrow(BackendOperationError);
    }
  );
});

describe.runIf(CAN_RUN_STAGING_NGO)(
  'Phase 10B Live Staging NGO Integration: Discovery, Privacy, Concurrency, Holds, Demand CRUD & Disputed/Receipt Lifecycle',
  () => {
    it(
      'Verifies real multi-user NGO coordination, RLS/verification gates, lock expiry, dispute block & single receipt persistence',
      { timeout: 120_000 },
      async () => {
        const admin = createClient(TEST_STAGING_URL, TEST_STAGING_SERVICE_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const runTag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const createdUserIds: string[] = [];
        const createdDonationIds: string[] = [];
        const createdDemandIds: string[] = [];

        const makeProvider = () =>
          new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: false, detectSessionInUrl: false }
          );

        const registerUser = async (
          label: string,
          role: 'donor' | 'ngo' | 'volunteer',
          options: { profileVerified: boolean; orgVerified: boolean }
        ) => {
          const email = `p10b_${label}_${runTag}@foodbridge.test`;
          const password = `FB_P10B_${runTag}!Aa9`;
          const phone = `+91 98200 ${label === 'donor_a' ? '11111' : label === 'ngo_a' ? '22222' : '33333'}`;
          const { data: created, error: createErr } = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
              role,
              full_name: `QA ${label}`,
              phone,
              address: `202 ${label} Street`,
              lat: 19.076,
              lng: 72.8777,
              organization_name: role === 'volunteer' ? null : `QA Org ${label}`,
              organization_type: role === 'donor' ? 'restaurant' : undefined,
              ngo_registration_number: role === 'ngo' ? `NGO-${label}-${runTag}` : null,
              service_radius_km: role === 'volunteer' ? 15 : undefined,
              has_insulated_bag: true,
              has_cold_chain_box: true,
            },
          });
          expect(createErr).toBeNull();
          const userId = created.user!.id;
          createdUserIds.push(userId);

          if (options.profileVerified) {
            const { error: verErr } = await admin
              .from('profiles')
              .update({ verified: true })
              .eq('id', userId);
            expect(verErr).toBeNull();
          }

          if (options.orgVerified) {
            if (role === 'donor') {
              const { error: orgErr } = await admin
                .from('donor_organizations')
                .update({ verified: true })
                .eq('owner_user_id', userId);
              expect(orgErr).toBeNull();
            } else if (role === 'ngo') {
              const { error: ngoErr } = await admin
                .from('ngo_organizations')
                .update({ verified: true })
                .eq('owner_user_id', userId);
              expect(ngoErr).toBeNull();
            }
          }

          const provider = makeProvider();
          const loginRes = await provider.auth.signInWithPassword(email, password);
          expect(loginRes.success).toBe(true);
          expect(loginRes.user).not.toBeNull();
          return { userId, email, password, phone, provider, profile: loginRes.user! };
        };

        try {
          console.log(
            '[Phase 10B Staging] 1. Provisioning Donor A, NGO A (unverified), NGO B (verified), Volunteer A'
          );
          const donorA = await registerUser('donor_a', 'donor', {
            profileVerified: true,
            orgVerified: true,
          });
          const ngoA = await registerUser('ngo_a', 'ngo', {
            profileVerified: false,
            orgVerified: false,
          });
          const ngoB = await registerUser('ngo_b', 'ngo', {
            profileVerified: true,
            orgVerified: true,
          });
          const volA = await registerUser('vol_a', 'volunteer', {
            profileVerified: true,
            orgVerified: false,
          });

          const now = Date.now();
          const createPayload = (nameSuffix: string, reqTag: string): CreateDonationInput => ({
            foodName: `Rajma Chawal ${nameSuffix} ${runTag}`,
            foodCategory: 'prepared_meals',
            description: 'Fresh steamed rajma and rice in food-grade sealed trays.',
            dietaryTags: ['vegetarian'],
            donorEstimatedKg: 12.5,
            measuredKg: 12.5,
            storageCondition: 'hot_held',
            temperatureCelsius: 68.5,
            temperatureUnit: 'celsius',
            preparationTimestamp: new Date(now - 35 * 60_000).toISOString(),
            isAllergenLabelled: true,
            isCleanPackaged: true,
            packagingCondition: 'food_grade_sealed',
            pickupWindowStart: new Date(now + 10 * 60_000).toISOString(),
            pickupWindowEnd: new Date(now + 140 * 60_000).toISOString(),
            specialHandlingNotes: 'Keep upright during transit',
            clientRequestId: `${reqTag}_${runTag}`,
          });

          console.log('[Phase 10B Staging] 2. Creating live decimal donations as Donor A');
          const d1Res = await donorA.provider.donations.createAtomic(
            createPayload('Lot 1', 'p10b_lot1')
          );
          const d2Res = await donorA.provider.donations.createAtomic(
            createPayload('Lot 2', 'p10b_lot2')
          );
          const d3Res = await donorA.provider.donations.createAtomic(
            createPayload('Lot 3', 'p10b_lot3')
          );
          expect(d1Res.success).toBe(true);
          expect(d2Res.success).toBe(true);
          expect(d3Res.success).toBe(true);
          const donId1 = d1Res.donationId!;
          const donId2 = d2Res.donationId!;
          const donId3 = d3Res.donationId!;
          createdDonationIds.push(donId1, donId2, donId3);

          // 3. Unverified NGO A verification gating (both profile unverified & profile-only verified)
          console.log('[Phase 10B Staging] 3. Testing unverified NGO & org-unverified server gating');
          await expect(ngoA.provider.reservations.acquireLock(donId1, ngoA.userId)).rejects.toThrow();
          await expect(
            ngoA.provider.reservations.confirmReservation(donId1, {
              id: ngoA.userId,
              name: 'QA Org ngo_a',
              address: '202 ngo_a Street',
              lat: 19.076,
              lng: 72.8777,
            })
          ).rejects.toThrow();
          await expect(
            ngoA.provider.demands.createAuthorized(
              {
                id: 'dem_unverified_1',
                ngoId: ngoA.userId,
                ngoName: 'QA Org ngo_a',
                category: 'prepared_meals',
                requestedDailyKg: 10.5,
                servingsTarget: 30,
                urgency: 'high',
                requiredByDate: '2026-12-22',
                status: 'active',
                fulfilledKg: 0,
                createdAt: new Date().toISOString(),
              },
              ngoA.profile
            )
          ).rejects.toThrow();

          // Direct table insert as unverified NGO must also be blocked at DB trigger/RLS
          const { error: unverifiedDirectDemErr } = await (ngoA.provider as any).client
            .from('ngo_demand_requests')
            .insert({
              ngo_id: ngoA.userId,
              ngo_name_snapshot: 'QA Org ngo_a',
              category: 'prepared_meals',
              requested_daily_kg: 10.5,
              servings_target: 30,
              urgency: 'high',
              required_by_date: '2026-12-22',
            });
          expect(unverifiedDirectDemErr).not.toBeNull();

          // Upgrade ONLY profiles.verified (leave ngo_organizations.verified = FALSE)
          await admin.from('profiles').update({ verified: true }).eq('id', ngoA.userId);
          await expect(ngoA.provider.reservations.acquireLock(donId1, ngoA.userId)).rejects.toThrow();
          await expect(
            ngoA.provider.demands.createAuthorized(
              {
                id: 'dem_unverified_2',
                ngoId: ngoA.userId,
                ngoName: 'QA Org ngo_a',
                category: 'prepared_meals',
                requestedDailyKg: 10.5,
                servingsTarget: 30,
                urgency: 'high',
                requiredByDate: '2026-12-22',
                status: 'active',
                fulfilledKg: 0,
                createdAt: new Date().toISOString(),
              },
              ngoA.profile
            )
          ).rejects.toThrow();

          const { error: splitOrgDirectErr } = await (ngoA.provider as any).client
            .from('ngo_demand_requests')
            .insert({
              ngo_id: ngoA.userId,
              ngo_name_snapshot: 'QA Org ngo_a',
              category: 'prepared_meals',
              requested_daily_kg: 10.5,
              servings_target: 30,
              urgency: 'high',
              required_by_date: '2026-12-22',
            });
          expect(splitOrgDirectErr).not.toBeNull();

          // Now verify ngo_organizations too
          await admin
            .from('ngo_organizations')
            .update({ verified: true })
            .eq('owner_user_id', ngoA.userId);
          const ngoARefreshed = await ngoA.provider.auth.getCurrentSession();
          expect(ngoARefreshed.profile?.verified).toBe(true);

          // 4. Discovery & private contact privacy BEFORE reservation
          console.log('[Phase 10B Staging] 4. Verifying pre-reservation donor contact privacy');
          const discoveredB = await ngoB.provider.donations.findAll();
          const listed1 = discoveredB.find((d: FoodDonation) => d.id === donId1);
          expect(listed1).toBeDefined();
          expect(listed1?.donorContactPhone).toBe('');
          expect(listed1?.quantity.donorEstimatedKg).toBe(12.5);

          // Direct private contact RPC must deny before reservation
          const { error: unauthContactErr } = await (ngoB.provider as any).client.rpc(
            'get_donation_contact_info',
            { p_donation_id: donId1 }
          );
          expect(unauthContactErr).not.toBeNull();

          // 5. Hold acquisition, server expiry, expired hold reclaim, and concurrent confirm_reservation
          console.log(
            '[Phase 10B Staging] 5. Verifying lock expiry reclaim and concurrent reservation safety'
          );
          const lockB = await ngoB.provider.reservations.acquireLock(donId1, ngoB.userId, 90);
          expect(lockB.success).toBe(true);
          expect(lockB.lockExpiresAt).toBeTruthy();

          // NGO A cannot steal active hold
          const stealAttempt = await ngoA.provider.reservations.acquireLock(donId1, ngoA.userId, 90);
          expect(stealAttempt.success).toBe(false);

          // Backdate hold to simulate timeout (satisfying lock_expires_at > locked_at)
          const lockedPastIso = new Date(Date.now() - 100_000).toISOString();
          const expiredIso = new Date(Date.now() - 10_000).toISOString();
          const { error: backdateErr } = await admin
            .from('reservation_holds')
            .update({ locked_at: lockedPastIso, lock_expires_at: expiredIso })
            .eq('donation_id', donId1);
          expect(backdateErr).toBeNull();

          // NGO A reclaims expired hold & races NGO B on confirmReservation
          const reclaimA = await ngoA.provider.reservations.acquireLock(donId1, ngoA.userId, 90);
          expect(reclaimA.success).toBe(true);

          const [confirmA, confirmB] = await Promise.all([
            ngoA.provider.reservations.confirmReservation(donId1, {
              id: ngoA.userId,
              name: 'QA Org ngo_a',
              address: '202 ngo_a Street',
              lat: 19.076,
              lng: 72.8777,
            }),
            ngoB.provider.reservations.confirmReservation(donId1, {
              id: ngoB.userId,
              name: 'QA Org ngo_b',
              address: '202 ngo_b Street',
              lat: 19.076,
              lng: 72.8777,
            }),
          ]);

          expect(confirmA.success).toBe(true);
          expect(confirmB.success).toBe(false);
          expect(confirmA.donation?.status).toBe('reserved');
          expect(confirmA.donation?.reservedByNgoId).toBe(ngoA.userId);
          expect(confirmA.donation?.donorContactPhone).toBe('+91 98200 11111');

          // Same-NGO retry / lost-response replay must NOT duplicate reservation
          const replayConfirmA = await ngoA.provider.reservations.confirmReservation(donId1, {
            id: ngoA.userId,
            name: 'QA Org ngo_a',
            address: '202 ngo_a Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(replayConfirmA.success).toBe(true);
          expect(replayConfirmA.idempotentReplay).toBe(true);
          const { count: resCountDon1 } = await admin
            .from('reservations')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId1)
            .eq('status', 'active');
          expect(resCountDon1).toBe(1);

          // Cross-NGO isolation: NGO B cannot release NGO A's reservation or extend/release another's hold
          const illegalRelease = await ngoB.provider.reservations.releaseReservation(
            donId1,
            ngoB.userId,
            'QA Org ngo_b',
            'Unauthorized attempt'
          );
          expect(illegalRelease.success).toBe(false);

          // Test abandoned hold via releaseLock, reservation release & rediscovery on Lot 3, and contact revocation
          const lockB3 = await ngoB.provider.reservations.acquireLock(donId3, ngoB.userId, 90);
          expect(lockB3.success).toBe(true);
          await ngoA.provider.reservations.releaseLock(donId3, ngoA.userId); // NGO A cannot delete NGO B's hold
          expect((await ngoA.provider.reservations.acquireLock(donId3, ngoA.userId, 90)).success).toBe(false);
          expect((await ngoB.provider.reservations.releaseLock(donId3, ngoB.userId)).success).toBe(true);
          expect((await ngoB.provider.reservations.acquireLock(donId3, ngoB.userId, 90)).success).toBe(true);

          const confB3 = await ngoB.provider.reservations.confirmReservation(donId3, {
            id: ngoB.userId,
            name: 'QA Org ngo_b',
            address: '202 ngo_b Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(confB3.success).toBe(true);
          expect(confB3.donation?.donorContactPhone).toBe('+91 98200 11111');

          const releaseB3 = await ngoB.provider.reservations.releaseReservation(
            donId3,
            ngoB.userId,
            'QA Org ngo_b',
            'Cold storage full'
          );
          expect(releaseB3.success).toBe(true);

          // Donor contact must no longer be visible to NGO B once released back to available
          const availableAfterRelease = await ngoB.provider.donations.findAll();
          const lot3Returned = availableAfterRelease.find((d: FoodDonation) => d.id === donId3);
          expect(lot3Returned).toBeDefined();
          expect(lot3Returned?.status).toBe('available');
          expect(lot3Returned?.donorContactPhone).toBe('');

          // Test food becoming unsafe or expired between hold acquisition and reservation confirm on Lot 4
          const d4Res = await donorA.provider.donations.createAtomic(
            createPayload('Lot 4', 'p10b_lot4')
          );
          expect(d4Res.success).toBe(true);
          const donId4 = d4Res.donationId!;
          createdDonationIds.push(donId4);
          expect((await ngoA.provider.reservations.acquireLock(donId4, ngoA.userId, 90)).success).toBe(true);
          await admin
            .from('food_safety_assessments')
            .update({ assessment_outcome: 'REJECTED', compliance_status: 'rejected_unsafe' })
            .eq('donation_id', donId4);
          const unsafeConfirm = await ngoA.provider.reservations.confirmReservation(donId4, {
            id: ngoA.userId,
            name: 'QA Org ngo_a',
            address: '202 ngo_a Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(unsafeConfirm.success).toBe(false);
          await admin
            .from('food_safety_assessments')
            .update({ assessment_outcome: 'SUITABLE_FOR_REVIEW', compliance_status: 'compliant' })
            .eq('donation_id', donId4);
          const { error: expireErr } = await admin
            .from('donations')
            .update({
              pickup_window_start: new Date(Date.now() - 120 * 60_000).toISOString(),
              pickup_window_end: new Date(Date.now() - 60_000).toISOString(),
            })
            .eq('id', donId4);
          expect(expireErr).toBeNull();
          const expiredConfirm = await ngoA.provider.reservations.confirmReservation(donId4, {
            id: ngoA.userId,
            name: 'QA Org ngo_a',
            address: '202 ngo_a Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(expiredConfirm.success).toBe(false);

          // Test participant losing verification mid-reservation: donor can release stranded Lot 3, or revoked NGO can release
          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId3, {
                id: ngoA.userId,
                name: 'QA Org ngo_a',
                address: '202 ngo_a Street',
                lat: 19.076,
                lng: 72.8777,
              })
            ).success
          ).toBe(true);
          // Verified NGO reservation CANNOT be forcibly released by donor
          const donorBlockedWhileVerified = await donorA.provider.reservations.releaseReservation(
            donId3,
            donorA.userId,
            'QA Org donor_a',
            'Should fail while NGO verified'
          );
          expect(donorBlockedWhileVerified.success).toBe(false);
          // Revoke NGO A org verification -> donor can now free stranded reservation back to available
          await admin
            .from('ngo_organizations')
            .update({ verified: false })
            .eq('owner_user_id', ngoA.userId);
          const donorFreedStranded = await donorA.provider.reservations.releaseReservation(
            donId3,
            donorA.userId,
            'QA Org donor_a',
            'NGO verification suspended'
          );
          expect(donorFreedStranded.success).toBe(true);
          // Restore NGO A verification for downstream steps
          await admin
            .from('ngo_organizations')
            .update({ verified: true })
            .eq('owner_user_id', ngoA.userId);

          // 6. NGO Demand Request CRUD, idempotency, past-date, & server-managed field protection
          console.log('[Phase 10B Staging] 6. Verifying NGO demand CRUD, idempotency & tamper protection');
          const pastDateDemand = await ngoA.provider.demands.createAuthorized(
            {
              id: `dem_past_${runTag}`,
              ngoId: ngoA.userId,
              ngoName: 'QA Org ngo_a',
              category: 'prepared_meals',
              requestedDailyKg: 12,
              servingsTarget: 34,
              urgency: 'medium',
              requiredByDate: '2020-01-01T23:59:59.000Z',
              status: 'active',
              fulfilledKg: 0,
              createdAt: new Date().toISOString(),
            },
            ngoARefreshed.profile!
          );
          expect(pastDateDemand.success).toBe(false);

          const demClientReqId = `dem_idem_${runTag}`;
          const [demCreate1, demCreate2] = await Promise.all([
            ngoA.provider.demands.createAuthorized(
              {
                id: `dem_${runTag}`,
                ngoId: ngoA.userId,
                ngoName: 'QA Org ngo_a',
                category: 'prepared_meals',
                requestedDailyKg: 22.5,
                servingsTarget: 64,
                urgency: 'high',
                requiredByDate: '2026-12-22',
                status: 'active',
                fulfilledKg: 0,
                clientRequestId: demClientReqId,
                createdAt: new Date().toISOString(),
                notes: 'Daily evening shelter meals',
              },
              ngoARefreshed.profile!
            ),
            ngoA.provider.demands.createAuthorized(
              {
                id: `dem_${runTag}_b`,
                ngoId: ngoA.userId,
                ngoName: 'QA Org ngo_a',
                category: 'prepared_meals',
                requestedDailyKg: 22.5,
                servingsTarget: 64,
                urgency: 'high',
                requiredByDate: '2026-12-22',
                status: 'active',
                fulfilledKg: 0,
                clientRequestId: demClientReqId,
                createdAt: new Date().toISOString(),
                notes: 'Daily evening shelter meals',
              },
              ngoARefreshed.profile!
            ),
          ]);
          expect(demCreate1.success).toBe(true);
          expect(demCreate2.success).toBe(true);
          expect(demCreate1.demand!.id).toBe(demCreate2.demand!.id);
          expect(demCreate1.idempotentReplay || demCreate2.idempotentReplay).toBe(true);
          const demandId = demCreate1.demand!.id;
          createdDemandIds.push(demandId);

          // Conflicting payload reusing same clientRequestId must be rejected
          const demConflict = await ngoA.provider.demands.createAuthorized(
            {
              id: `dem_${runTag}_c`,
              ngoId: ngoA.userId,
              ngoName: 'QA Org ngo_a',
              category: 'prepared_meals',
              requestedDailyKg: 99.5,
              servingsTarget: 280,
              urgency: 'high',
              requiredByDate: '2026-12-22',
              status: 'active',
              fulfilledKg: 0,
              clientRequestId: demClientReqId,
              createdAt: new Date().toISOString(),
            },
            ngoARefreshed.profile!
          );
          expect(demConflict.success).toBe(false);

          // Direct REST tamper checks: cannot change fulfilled_kg, origin, ngo_id, status='fulfilled', or DELETE
          const ngoClient = (ngoA.provider as any).client;
          const { error: tamperFulfilledErr } = await ngoClient
            .from('ngo_demand_requests')
            .update({ fulfilled_kg: 22 })
            .eq('id', demandId);
          expect(tamperFulfilledErr).not.toBeNull();
          const { error: tamperStatusErr } = await ngoClient
            .from('ngo_demand_requests')
            .update({ status: 'fulfilled' })
            .eq('id', demandId);
          expect(tamperStatusErr).not.toBeNull();
          const { error: tamperOriginErr } = await ngoClient
            .from('ngo_demand_requests')
            .update({ origin: 'curated_demo' })
            .eq('id', demandId);
          expect(tamperOriginErr).not.toBeNull();
          const { error: tamperDeleteErr } = await ngoClient
            .from('ngo_demand_requests')
            .delete()
            .eq('id', demandId);
          expect(tamperDeleteErr).not.toBeNull();

          // NGO B cannot read or edit NGO A's demand
          const ngoBDemands = await ngoB.provider.demands.findByNgoId(ngoB.userId);
          expect(ngoBDemands.some((d) => d.id === demandId)).toBe(false);
          const crossEdit = await ngoB.provider.demands.updateAuthorized(
            demandId,
            { requestedDailyKg: 99 },
            ngoB.profile
          );
          expect(crossEdit.success).toBe(false);

          const editedDemand = await ngoA.provider.demands.updateAuthorized(
            demandId,
            { requestedDailyKg: 25.75, urgency: 'medium' },
            ngoARefreshed.profile!
          );
          expect(editedDemand.success).toBe(true);
          expect(editedDemand.demand?.requestedDailyKg).toBe(25.75);
          expect(editedDemand.demand?.urgency).toBe('medium');

          const cancelledDemand = await ngoA.provider.demands.cancelAuthorized(
            demandId,
            ngoARefreshed.profile!
          );
          expect(cancelledDemand.success).toBe(true);
          expect(cancelledDemand.demand?.status).toBe('cancelled');

          // Editing a cancelled demand must be rejected by DB trigger
          const editCancelled = await ngoA.provider.demands.updateAuthorized(
            demandId,
            { requestedDailyKg: 30 },
            ngoARefreshed.profile!
          );
          expect(editCancelled.success).toBe(false);

          // 7. Disputed delivery blocks Confirm Food Received; valid Lot 2 receipt confirmation
          console.log(
            '[Phase 10B Staging] 7. Advancing delivery lifecycle for Lot 1 (dispute) & Lot 2 (receipt)'
          );
          const confA2 = await ngoA.provider.reservations.confirmReservation(donId2, {
            id: ngoA.userId,
            name: 'QA Org ngo_a',
            address: '202 ngo_a Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(confA2.success).toBe(true);

          // Advance Lot 1 & Lot 2 to awaiting_ngo_confirmation via Volunteer A
          for (const did of [donId1, donId2]) {
            expect(
              (
                await volA.provider.deliveries.acceptTask(did, {
                  id: volA.userId,
                  name: 'QA vol_a',
                  phone: volA.phone,
                })
              ).success
            ).toBe(true);
            expect(
              (await volA.provider.deliveries.confirmArrivalAtDonor(did, volA.userId, 'QA vol_a'))
                .success
            ).toBe(true);
            expect(
              (
                await volA.provider.deliveries.confirmPickup(did, volA.userId, 'QA vol_a', 12.5, {
                  pickupTempCelsius: 67,
                  notes: 'Sealed thermal pickup',
                })
              ).success
            ).toBe(true);
            expect(
              (
                await volA.provider.deliveries.confirmArrivalAtNgo(
                  did,
                  volA.userId,
                  'QA vol_a',
                  'Arrived at NGO gate'
                )
              ).success
            ).toBe(true);
          }

          // Cross-NGO confirmation blocked
          const ngoBCrossConfirm = await ngoB.provider.deliveries.confirmReceipt(
            donId2,
            ngoB.userId,
            'QA Org ngo_b',
            { receivedKg: 12.5, receivingSupervisorName: 'Intruder' }
          );
          expect(ngoBCrossConfirm.success).toBe(false);

          // Lot 1 -> report discrepancy -> status disputed -> confirmReceipt must FAIL
          const disputeRes = await ngoA.provider.deliveries.reportDiscrepancy(
            donId1,
            ngoA.userId,
            'ngo',
            {
              reportedAt: new Date().toISOString(),
              reportedByRole: 'ngo',
              reporterName: 'QA Org ngo_a',
              issueType: 'packaging_breach',
              details: 'Outer thermal seal torn during transit',
              actualWeightReceivedKg: 11.2,
            }
          );
          expect(disputeRes.success).toBe(true);

          const blockedConfirmOnDisputed = await ngoA.provider.deliveries.confirmReceipt(
            donId1,
            ngoA.userId,
            'QA Org ngo_a',
            { receivedKg: 11.2, receivingSupervisorName: 'Bypass Attempt' }
          );
          expect(blockedConfirmOnDisputed.success).toBe(false);
          expect(blockedConfirmOnDisputed.error).toMatch(/dispute/i);

          // Lot 2 -> unreasonable quantities rejected, directing to Report Issue workflow
          const tooLowReceipt = await ngoA.provider.deliveries.confirmReceipt(
            donId2,
            ngoA.userId,
            'QA Org ngo_a',
            {
              receivedKg: 2.5,
              receivingSupervisorName: 'Meera Supervisor',
            }
          );
          expect(tooLowReceipt.success).toBe(false);
          expect(tooLowReceipt.error).toMatch(/Report Issue/i);

          const tooHighReceipt = await ngoA.provider.deliveries.confirmReceipt(
            donId2,
            ngoA.userId,
            'QA Org ngo_a',
            {
              receivedKg: 45,
              receivingSupervisorName: 'Meera Supervisor',
            }
          );
          expect(tooHighReceipt.success).toBe(false);
          expect(tooHighReceipt.error).toMatch(/Report Issue/i);

          // Lot 2 -> valid confirmReceipt with decimal weight (12.25 kg)
          const receiptRes = await ngoA.provider.deliveries.confirmReceipt(
            donId2,
            ngoA.userId,
            'QA Org ngo_a',
            {
              receivedKg: 12.25,
              receivingSupervisorName: 'Meera Supervisor',
              notes: 'Accepted in good hot-held condition',
            }
          );
          expect(receiptRes.success).toBe(true);
          expect(receiptRes.donation?.status).toBe('delivered');
          expect(receiptRes.donation?.quantity.deliveredKg).toBe(12.25);
          expect(receiptRes.donation?.impactReceipt?.receiptId).toBeTruthy();
          expect(receiptRes.donation?.impactReceipt?.co2PreventedKg).toBe(30.63);
          expect(formatReceiptReference(receiptRes.donation!.impactReceipt!.receiptId)).toMatch(
            /^(FB-|FBR-)/
          );

          // Duplicate confirmReceipt blocked & single receipt enforced
          const dupReceipt = await ngoA.provider.deliveries.confirmReceipt(
            donId2,
            ngoA.userId,
            'QA Org ngo_a',
            {
              receivedKg: 12.25,
              receivingSupervisorName: 'Meera Supervisor',
            }
          );
          expect(dupReceipt.success).toBe(false);

          const { count: receiptRowCount } = await admin
            .from('delivery_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId2);
          expect(receiptRowCount).toBe(1);

          // Re-reserve Lot 3 for NGO A + advance Volunteer A -> test post-pickup release block, released-NGO contact privacy & concurrent receipt vs discrepancy
          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId3, {
                id: ngoA.userId,
                name: 'QA Org ngo_a',
                address: '202 ngo_a Street',
                lat: 19.076,
                lng: 72.8777,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await volA.provider.deliveries.acceptTask(donId3, {
                id: volA.userId,
                name: 'QA vol_a',
                phone: volA.phone,
              })
            ).success
          ).toBe(true);
          // Release reservation MUST FAIL after volunteer assignment/pickup
          const releaseAfterAssign = await ngoA.provider.reservations.releaseReservation(
            donId3,
            ngoA.userId,
            'QA Org ngo_a',
            'Attempt after volunteer assigned'
          );
          expect(releaseAfterAssign.success).toBe(false);

          // Released NGO B must have ZERO access to volunteer_assignments (phone snapshot) or private contacts for Lot 3
          const { data: ngoBAssignments } = await (ngoB.provider as any).client
            .from('volunteer_assignments')
            .select('*')
            .eq('donation_id', donId3);
          expect((ngoBAssignments || []).length).toBe(0);
          const { data: ngoBContacts } = await (ngoB.provider as any).client
            .from('donation_private_contacts')
            .select('*')
            .eq('donation_id', donId3);
          expect((ngoBContacts || []).length).toBe(0);

          expect(
            (await volA.provider.deliveries.confirmArrivalAtDonor(donId3, volA.userId, 'QA vol_a'))
              .success
          ).toBe(true);
          expect(
            (
              await volA.provider.deliveries.confirmPickup(donId3, volA.userId, 'QA vol_a', 12.5, {
                pickupTempCelsius: 67,
                notes: 'Sealed thermal pickup',
              })
            ).success
          ).toBe(true);
          const releasePostPickup = await ngoA.provider.reservations.releaseReservation(
            donId3,
            ngoA.userId,
            'QA Org ngo_a',
            'Attempt post-pickup'
          );
          expect(releasePostPickup.success).toBe(false);
          expect(
            (
              await volA.provider.deliveries.confirmArrivalAtNgo(
                donId3,
                volA.userId,
                'QA vol_a',
                'Arrived at NGO gate'
              )
            ).success
          ).toBe(true);

          // Concurrent confirmReceipt vs reportDiscrepancy on Lot 3 MUST NOT produce contradictory receipt + dispute
          const [raceRcpt3, raceDisc3] = await Promise.all([
            ngoA.provider.deliveries.confirmReceipt(donId3, ngoA.userId, 'QA Org ngo_a', {
              receivedKg: 12.5,
              receivingSupervisorName: 'Meera Supervisor',
            }),
            ngoA.provider.deliveries.reportDiscrepancy(donId3, ngoA.userId, 'ngo', {
              reportedAt: new Date().toISOString(),
              reportedByRole: 'ngo',
              reporterName: 'QA Org ngo_a',
              issueType: 'quantity_mismatch',
              details: 'Concurrent dispute vs receipt check',
              actualWeightReceivedKg: 11,
            }),
          ]);
          expect(raceRcpt3.success !== raceDisc3.success).toBe(true);
          const lot3AfterRace = await ngoA.provider.donations.findById(donId3);
          expect(['delivered', 'disputed']).toContain(lot3AfterRace?.status);
          const { count: rcpt3Count } = await admin
            .from('delivery_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId3);
          const { count: disc3Count } = await admin
            .from('discrepancy_reports')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId3);
          expect((rcpt3Count || 0) + (disc3Count || 0)).toBe(1);

          // Verify fresh provider read-back for Donor A and NGO A matches delivered status
          const freshNgoProvider = makeProvider();
          await freshNgoProvider.auth.signInWithPassword(ngoA.email, ngoA.password);
          const ngoVisible = await freshNgoProvider.donations.findAll();
          const lot2Ngo = ngoVisible.find((d: FoodDonation) => d.id === donId2);
          expect(lot2Ngo?.status).toBe('delivered');
          expect(lot2Ngo?.impactReceipt?.deliveredKg).toBe(12.25);

          const freshDonorProvider = makeProvider();
          await freshDonorProvider.auth.signInWithPassword(donorA.email, donorA.password);
          const donorRows = await freshDonorProvider.donations.findByDonorId!(donorA.userId);
          expect(donorRows.find((d: FoodDonation) => d.id === donId1)?.status).toBe('disputed');
          expect(donorRows.find((d: FoodDonation) => d.id === donId2)?.status).toBe('delivered');
          expect(donorRows.find((d: FoodDonation) => d.id === donId3)?.status).toBe(
            lot3AfterRace?.status
          );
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
            await admin.from('ngo_demand_requests').delete().in('ngo_id', createdUserIds);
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
