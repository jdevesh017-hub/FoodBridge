import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { VolunteerDashboard } from '../components/volunteer/VolunteerDashboard';
import { mapSupabaseDonationRow } from '../backend/supabase/donationMapper';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { LocalDemoBackendProvider } from '../backend/localDemo/LocalDemoBackendProvider';
import { CreateDonationInput } from '../backend/types';
import * as backendConfig from '../backend/config';
import { BackendOperationError } from '../backend/config';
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

const CAN_RUN_STAGING_VOLUNTEER =
  isIsolatedTarget(TEST_STAGING_URL) &&
  Boolean(TEST_STAGING_ANON_KEY) &&
  Boolean(TEST_STAGING_SERVICE_KEY);

describe('Phase 10C: Volunteer Backend Mapping, UI Isolation & Local Demo Independence', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('mapSupabaseDonationRow maps pickup_failed volunteer assignments cleanly for Delivery History', () => {
    const now = '2026-12-15T12:00:00.000Z';
    const mapped = mapSupabaseDonationRow({
      id: 'don_vol_fail_1',
      origin: 'user_created',
      donor_id: 'donor_1',
      donor_name_snapshot: 'Harbor Canteen',
      donor_type: 'canteen',
      donor_address: '15 Dock Road',
      donor_lat: 19.076,
      donor_lng: 72.8777,
      food_name: 'Curd Rice',
      food_category: 'prepared_meals',
      description: 'Chilled curd rice trays',
      dietary_tags: ['vegetarian'],
      donor_estimated_kg: '11.25',
      servings_estimate: 32,
      pickup_window_start: now,
      pickup_window_end: '2026-12-15T15:00:00.000Z',
      status: 'pickup_failed',
      created_at: now,
      updated_at: now,
      reservations: [
        {
          ngo_id: 'ngo_1',
          ngo_name_snapshot: 'Asha Shelter',
          ngo_address: '20 Link Road',
          ngo_lat: 19.08,
          ngo_lng: 72.88,
          reserved_at: now,
          status: 'active',
        },
      ],
      volunteer_assignments: [
        {
          volunteer_id: 'vol_1',
          volunteer_name_snapshot: 'Rohan Courier',
          volunteer_phone_snapshot: '+91 98200 77777',
          accepted_at: now,
          status: 'pickup_failed',
        },
      ],
    });

    expect(mapped.status).toBe('pickup_failed');
    expect(mapped.assignedVolunteerId).toBe('vol_1');
    expect(mapped.assignedVolunteerName).toBe('Rohan Courier');
    expect(mapped.ngoAddress).toBe('20 Link Road');
  });

  it('VolunteerDashboard renders loading state without showing 0 stats or demo records while fetching from Supabase', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const volUser: UserProfile = {
        id: 'vol_verified_ssr',
        fullName: 'Rohan Courier',
        email: 'rohan@example.org',
        role: 'volunteer',
        address: 'Dadar West',
        lat: 19.0178,
        lng: 72.8478,
        phone: '+91 98200 77777',
        serviceRadiusKm: 12,
        verified: true,
        isDemoUser: false,
      };

      const html = renderToString(
        <VolunteerDashboard
          user={volUser}
          initialTab="overview"
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      );

      expect(html).toContain('Loading your volunteer delivery records...');
      expect(html).not.toContain('Active Deliveries');
      expect(html).not.toContain('Hope Community Kitchen');
      expect(html).not.toContain('Grand Meridian');
    } finally {
      modeSpy.mockRestore();
    }
  });

  it('LocalDemoBackendProvider keeps volunteer discovery, assignment, pickup checks and history independent', async () => {
    authService.signInWithDemoPersona('ngo');
    const ngo = authService.getCurrentSession().profile!;
    authService.signInWithDemoPersona('volunteer');
    const vol = authService.getCurrentSession().profile!;
    const demoProvider = new LocalDemoBackendProvider();

    const allDonations = await demoProvider.donations.findAll();
    const open = allDonations.find((d) => d.status === 'available')!;
    expect(open).toBeDefined();

    await demoProvider.reservations.confirmReservation(open.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
    });

    const availTasks = await demoProvider.deliveries.getAvailableTasks({
      lat: vol.lat,
      lng: vol.lng,
    });
    expect(availTasks.some((t) => t.id === open.id)).toBe(true);

    const acc = await demoProvider.deliveries.acceptTask(open.id, {
      id: vol.id,
      name: vol.fullName,
      phone: vol.phone,
    });
    expect(acc.success).toBe(true);

    const active = await demoProvider.deliveries.getMyActiveDeliveries(vol.id);
    expect(active.some((a) => a.id === open.id)).toBe(true);
  });

  it(
    'SupabaseBackendProvider throws explicit BackendOperationError without localStorage fallback on volunteer network failures',
    { timeout: 30_000 },
    async () => {
      authService.signInWithDemoPersona('volunteer');
      const broken = new SupabaseBackendProvider(
        { url: 'http://127.0.0.1:59998', anonKey: 'sb_publishable_fake' },
        { persistSession: false, detectSessionInUrl: false }
      );
      await Promise.all([
        expect(broken.deliveries.getAvailableTasks()).rejects.toThrow(BackendOperationError),
        expect(broken.deliveries.getMyActiveDeliveries('vol_1')).rejects.toThrow(
          BackendOperationError
        ),
        expect(broken.deliveries.getMyDeliveryHistory('vol_1')).rejects.toThrow(
          BackendOperationError
        ),
        expect(
          broken.deliveries.acceptTask('don_1', { id: 'vol_1', name: 'Vol', phone: '+91 98200 11111' })
        ).rejects.toThrow(BackendOperationError),
      ]);
    }
  );
});

describe.runIf(CAN_RUN_STAGING_VOLUNTEER)(
  'Phase 10C Live Staging Volunteer Integration: Full Multi-Role Lifecycle, Safety, Cancellation & Privacy',
  () => {
    it(
      'Executes real Donor->NGO->Volunteer->NGO lifecycle, race checks, temperature/weight guards, cancel/reassignment, and cross-account isolation',
      { timeout: 150_000 },
      async () => {
        const admin = createClient(TEST_STAGING_URL, TEST_STAGING_SERVICE_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const runTag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const createdUserIds: string[] = [];
        const createdDonationIds: string[] = [];

        const makeProvider = () =>
          new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: false, detectSessionInUrl: false }
          );

        const registerUser = async (
          label: string,
          role: 'donor' | 'ngo' | 'volunteer',
          verified: boolean
        ) => {
          const email = `p10c_${label}_${runTag}@foodbridge.test`;
          const password = `FB_P10C_${runTag}!Aa9`;
          const phone =
            role === 'donor'
              ? '+91 98200 11111'
              : role === 'ngo'
                ? '+91 98200 22222'
                : label === 'vol_a'
                  ? '+91 98200 33333'
                  : '+91 98200 44444';
          const { data: created, error: createErr } = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
              role,
              full_name: `QA ${label}`,
              phone,
              address: `303 ${label} Marg`,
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

          if (verified) {
            await admin.from('profiles').update({ verified: true }).eq('id', userId);
            if (role === 'donor') {
              await admin
                .from('donor_organizations')
                .update({ verified: true })
                .eq('owner_user_id', userId);
            } else if (role === 'ngo') {
              await admin
                .from('ngo_organizations')
                .update({ verified: true })
                .eq('owner_user_id', userId);
            }
          }

          const provider = makeProvider();
          const loginRes = await provider.auth.signInWithPassword(email, password);
          expect(loginRes.success).toBe(true);
          return { userId, email, password, phone, provider, profile: loginRes.user! };
        };

        try {
          console.log('[Phase 10C Staging] 1. Provisioning Donor A, NGO A, Vol A (unverified), Vol B');
          const donorA = await registerUser('donor_a', 'donor', true);
          const ngoA = await registerUser('ngo_a', 'ngo', true);
          const volA = await registerUser('vol_a', 'volunteer', false);
          const volB = await registerUser('vol_b', 'volunteer', true);

          const now = Date.now();
          const makeInput = (
            foodName: string,
            storageCondition: CreateDonationInput['storageCondition'],
            tempC: number,
            category: CreateDonationInput['foodCategory'],
            reqSuffix: string
          ): CreateDonationInput => ({
            foodName: `${foodName} ${runTag}`,
            foodCategory: category,
            description: 'Quality surplus prepared in sanitary commercial kitchen.',
            dietaryTags: ['vegetarian'],
            donorEstimatedKg: 14.25,
            measuredKg: 14.25,
            storageCondition,
            temperatureCelsius: tempC,
            temperatureUnit: 'celsius',
            preparationTimestamp: new Date(now - 30 * 60_000).toISOString(),
            bestBeforeTimestamp:
              category === 'dairy_chilled'
                ? new Date(now + 48 * 3600_000).toISOString()
                : undefined,
            isAllergenLabelled: true,
            isCleanPackaged: true,
            packagingCondition: 'food_grade_sealed',
            pickupWindowStart: new Date(now + 5 * 60_000).toISOString(),
            pickupWindowEnd: new Date(now + 150 * 60_000).toISOString(),
            specialHandlingNotes: 'Keep upright in insulated crate',
            clientRequestId: `p10c_${reqSuffix}_${runTag}`,
          });

          // Donor creates 3 lots cleanly
          const lot1Res = await donorA.provider.donations.createAtomic(
            makeInput('Chole Bhature Lot', 'hot_held', 69.5, 'prepared_meals', 'lot1')
          );
          if (lot1Res.donationId) createdDonationIds.push(lot1Res.donationId);
          const lot2Res = await donorA.provider.donations.createAtomic(
            makeInput('Frozen Peas Lot', 'frozen', -20, 'fresh_produce', 'lot2')
          );
          if (lot2Res.donationId) createdDonationIds.push(lot2Res.donationId);
          const lot3Res = await donorA.provider.donations.createAtomic(
            makeInput('Chilled Paneer Lot', 'refrigerated', 3.5, 'dairy_chilled', 'lot3')
          );
          if (lot3Res.donationId) createdDonationIds.push(lot3Res.donationId);
          expect(lot1Res.success && lot2Res.success && lot3Res.success).toBe(true);
          const donId1 = lot1Res.donationId!;
          const donId2 = lot2Res.donationId!;
          const donId3 = lot3Res.donationId!;

          // NGO discovers & reserves all 3
          for (const did of [donId1, donId2, donId3]) {
            const conf = await ngoA.provider.reservations.confirmReservation(did, {
              id: ngoA.userId,
              name: 'QA Org ngo_a',
              address: '303 ngo_a Marg',
              lat: 19.076,
              lng: 72.8777,
            });
            expect(conf.success).toBe(true);
          }

          // Pre-assignment privacy & unverified volunteer block
          console.log('[Phase 10C Staging] 2. Checking pre-assignment contact privacy & unverified block');
          const availB = await volB.provider.deliveries.getAvailableTasks({ lat: 19.076, lng: 72.8777 });
          const listedLot1 = availB.find((d) => d.id === donId1);
          expect(listedLot1).toBeDefined();
          expect(listedLot1?.donorContactPhone).toBe('');
          await expect(volB.provider.donations.getContactInfo(donId1)).rejects.toThrow();

          await expect(
            volA.provider.deliveries.acceptTask(donId1, {
              id: volA.userId,
              name: 'QA vol_a',
              phone: volA.phone,
            })
          ).rejects.toThrow();

          // Approve Vol A
          await admin.from('profiles').update({ verified: true }).eq('id', volA.userId);

          // Concurrent acceptance race between Vol A and Vol B on Lot 1 -> strictly 1 wins
          console.log('[Phase 10C Staging] 3. Testing concurrent acceptTask & same-volunteer replay');
          const [raceAccA, raceAccB] = await Promise.all([
            volA.provider.deliveries.acceptTask(donId1, {
              id: volA.userId,
              name: 'QA vol_a',
              phone: volA.phone,
            }),
            volB.provider.deliveries.acceptTask(donId1, {
              id: volB.userId,
              name: 'QA vol_b',
              phone: volB.phone,
            }),
          ]);
          expect(raceAccA.success !== raceAccB.success).toBe(true);
          const winner = raceAccA.success ? volA : volB;
          const loser = raceAccA.success ? volB : volA;

          // Winner lost-response replay -> succeeds with 1 assignment row
          const replayAcc = await winner.provider.deliveries.acceptTask(donId1, {
            id: winner.userId,
            name: winner.profile.fullName,
            phone: winner.phone,
          });
          expect(replayAcc.success).toBe(true);
          const { count: assignCount1 } = await admin
            .from('volunteer_assignments')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId1)
            .eq('status', 'active');
          expect(assignCount1).toBe(1);

          // Direct REST bypass blocked
          const { error: directWriteErr } = await (winner.provider as any).client
            .from('donations')
            .update({ status: 'delivered' })
            .eq('id', donId1);
          expect(directWriteErr).not.toBeNull();

          // Invalid transition jump before arrival & loser unauthorized isolation
          const skipToPickup = await winner.provider.deliveries.confirmPickup(
            donId1,
            winner.userId,
            winner.profile.fullName,
            14.25,
            { pickupTempCelsius: 67 }
          );
          expect(skipToPickup.success).toBe(false);
          const loserMutate = await loser.provider.deliveries.confirmArrivalAtDonor(
            donId1,
            loser.userId,
            loser.profile.fullName
          );
          expect(loserMutate.success).toBe(false);
          const loserActive = await loser.provider.deliveries.getMyActiveDeliveries(loser.userId);
          expect(loserActive.some((d) => d.id === donId1)).toBe(false);

          // Scoped contact info accessible to winning volunteer
          const contacts = await winner.provider.donations.getContactInfo(donId1);
          expect(contacts.donorContactPhone).toBe('+91 98200 11111');
          expect(contacts.ngoContactPhone).toBe('+91 98200 22222');

          // Winner can also hold a second active assignment simultaneously (no arbitrary cap)
          expect(
            (
              await winner.provider.deliveries.acceptTask(donId2, {
                id: winner.userId,
                name: winner.profile.fullName,
                phone: winner.phone,
              })
            ).success
          ).toBe(true);
          const winnerActiveBoth = await winner.provider.deliveries.getMyActiveDeliveries(winner.userId);
          expect(winnerActiveBoth.length).toBe(2);

          // Advance Lot 1 arrival at donor + replay check
          console.log('[Phase 10C Staging] 4. Testing arrival, pickup safety & weight validation on Lot 1');
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtDonor(
                donId1,
                winner.userId,
                winner.profile.fullName
              )
            ).success
          ).toBe(true);
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtDonor(
                donId1,
                winner.userId,
                winner.profile.fullName
              )
            ).success
          ).toBe(true);

          // Missing temp on hot_held blocked
          expect(
            (
              await winner.provider.deliveries.confirmPickup(
                donId1,
                winner.userId,
                winner.profile.fullName,
                14.15
              )
            ).success
          ).toBe(false);
          // Danger zone temp (<65C) blocked
          expect(
            (
              await winner.provider.deliveries.confirmPickup(
                donId1,
                winner.userId,
                winner.profile.fullName,
                14.15,
                { pickupTempCelsius: 48 }
              )
            ).success
          ).toBe(false);
          // Unreasonable weights blocked
          expect(
            (
              await winner.provider.deliveries.confirmPickup(
                donId1,
                winner.userId,
                winner.profile.fullName,
                2.0,
                { pickupTempCelsius: 67.5 }
              )
            ).success
          ).toBe(false);
          expect(
            (
              await winner.provider.deliveries.confirmPickup(
                donId1,
                winner.userId,
                winner.profile.fullName,
                40.0,
                { pickupTempCelsius: 67.5 }
              )
            ).success
          ).toBe(false);

          // Valid pickup succeeds
          const validPickup1 = await winner.provider.deliveries.confirmPickup(
            donId1,
            winner.userId,
            winner.profile.fullName,
            14.15,
            { pickupTempCelsius: 67.5, notes: 'Hot box sealed' }
          );
          expect(validPickup1.success).toBe(true);

          // Matching replay succeeds idempotently WITHOUT duplicate timeline/audit entries
          const matchingReplay1 = await winner.provider.deliveries.confirmPickup(
            donId1,
            winner.userId,
            winner.profile.fullName,
            14.15,
            { pickupTempCelsius: 67.5, notes: 'Hot box sealed' }
          );
          expect(matchingReplay1.success).toBe(true);
          const { count: pickupEvtCount } = await admin
            .from('delivery_lifecycle_events')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId1)
            .eq('status', 'picked_up');
          expect(pickupEvtCount).toBe(1);
          const { count: pickupAuditCount } = await admin
            .from('audit_logs')
            .select('*', { count: 'exact', head: true })
            .eq('entity_id', donId1)
            .eq('event_type', 'pickup_confirmed');
          expect(pickupAuditCount).toBe(1);

          // Conflicting replay MUST reject and NEVER overwrite recorded measurements
          const conflictingWeightReplay = await winner.provider.deliveries.confirmPickup(
            donId1,
            winner.userId,
            winner.profile.fullName,
            13.25,
            { pickupTempCelsius: 67.5 }
          );
          expect(conflictingWeightReplay.success).toBe(false);
          const conflictingTempReplay = await winner.provider.deliveries.confirmPickup(
            donId1,
            winner.userId,
            winner.profile.fullName,
            14.15,
            { pickupTempCelsius: 72.5 }
          );
          expect(conflictingTempReplay.success).toBe(false);
          const { data: lot1Stored } = await admin
            .from('donations')
            .select('pickup_confirmed_kg')
            .eq('id', donId1)
            .single();
          expect(Number(lot1Stored?.pickup_confirmed_kg)).toBe(14.15);

          // Cancellation after pickup MUST FAIL
          const cancelPostPickup = await winner.provider.deliveries.cancelAssignment(
            donId1,
            winner.userId,
            winner.profile.fullName,
            'Traffic'
          );
          expect(cancelPostPickup.success).toBe(false);

          // Handover at NGO -> volunteer cannot confirm NGO receipt
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtNgo(
                donId1,
                winner.userId,
                winner.profile.fullName,
                'Arrived at NGO gate'
              )
            ).success
          ).toBe(true);
          await expect(
            winner.provider.deliveries.confirmReceipt(donId1, ngoA.userId, 'QA Org ngo_a', {
              receivedKg: 14.05,
              receivingSupervisorName: 'Intruder Vol',
            })
          ).rejects.toThrow();

          // NGO confirms receipt (14.05 kg) -> all 3 roles see identical completed receipt & 35.13 CO2e
          console.log('[Phase 10C Staging] 5. NGO receipt confirmation & cross-role receipt match');
          const rcptRes = await ngoA.provider.deliveries.confirmReceipt(
            donId1,
            ngoA.userId,
            'QA Org ngo_a',
            { receivedKg: 14.05, receivingSupervisorName: 'Meera Supervisor' }
          );
          expect(rcptRes.success).toBe(true);
          expect(rcptRes.donation?.impactReceipt?.deliveredKg).toBe(14.05);
          expect(rcptRes.donation?.impactReceipt?.co2PreventedKg).toBe(35.13);

          // Duplicate NGO confirmation MUST fail cleanly without creating a 2nd receipt
          const dupRcptRes = await ngoA.provider.deliveries.confirmReceipt(
            donId1,
            ngoA.userId,
            'QA Org ngo_a',
            { receivedKg: 14.05, receivingSupervisorName: 'Meera Supervisor' }
          );
          expect(dupRcptRes.success).toBe(false);
          const { count: rcptCount1 } = await admin
            .from('delivery_receipts')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId1);
          expect(rcptCount1).toBe(1);

          const [donorList, ngoList, volHist] = await Promise.all([
            donorA.provider.donations.findByDonorId!(donorA.userId),
            ngoA.provider.donations.findAll(),
            winner.provider.deliveries.getMyDeliveryHistory(winner.userId),
          ]);
          const dLot1 = donorList.find((d) => d.id === donId1);
          const nLot1 = ngoList.find((d) => d.id === donId1);
          const vLot1 = volHist.find((d) => d.id === donId1);
          expect(dLot1?.status).toBe('delivered');
          expect(nLot1?.status).toBe('delivered');
          expect(vLot1?.status).toBe('delivered');
          expect(dLot1?.impactReceipt?.receiptId).toBe(nLot1?.impactReceipt?.receiptId);
          expect(vLot1?.impactReceipt?.receiptId).toBe(nLot1?.impactReceipt?.receiptId);
          expect(vLot1?.impactReceipt?.deliveredKg).toBe(14.05);

          // Stage 2: Cancellation, post-cancel privacy, frozen check, dispute exclusion & failed pickup
          console.log('[Phase 10C Staging] 6. Testing cancel/reassignment, frozen guard, dispute & failed pickup');
          const cancelLot2 = await winner.provider.deliveries.cancelAssignment(
            donId2,
            winner.userId,
            winner.profile.fullName,
            'Vehicle flat tire'
          );
          expect(cancelLot2.success).toBe(true);
          // Lost-response replay on cancel returns success cleanly
          expect(
            (
              await winner.provider.deliveries.cancelAssignment(
                donId2,
                winner.userId,
                winner.profile.fullName,
                'Vehicle flat tire'
              )
            ).success
          ).toBe(true);

          // Reassign Lot 2 to the other volunteer (loser)
          expect(
            (
              await loser.provider.deliveries.acceptTask(donId2, {
                id: loser.userId,
                name: loser.profile.fullName,
                phone: loser.phone,
              })
            ).success
          ).toBe(true);

          // Cancelled volunteer CANNOT view reassigned Lot 2 or mutate it or read its contacts
          const cancelledRead = await winner.provider.donations.findById(donId2);
          expect(cancelledRead).toBeNull();
          await expect(winner.provider.donations.getContactInfo(donId2)).rejects.toThrow();
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtDonor(
                donId2,
                winner.userId,
                winner.profile.fullName
              )
            ).success
          ).toBe(false);

          // Frozen pickup safety + dispute exclusion
          expect(
            (
              await loser.provider.deliveries.confirmArrivalAtDonor(
                donId2,
                loser.userId,
                loser.profile.fullName
              )
            ).success
          ).toBe(true);
          // Thawed frozen reading (-10C > -18C) rejected
          expect(
            (
              await loser.provider.deliveries.confirmPickup(
                donId2,
                loser.userId,
                loser.profile.fullName,
                14.25,
                { pickupTempCelsius: -10 }
              )
            ).success
          ).toBe(false);
          expect(
            (
              await loser.provider.deliveries.confirmPickup(
                donId2,
                loser.userId,
                loser.profile.fullName,
                14.25,
                { pickupTempCelsius: -20 }
              )
            ).success
          ).toBe(true);
          expect(
            (
              await loser.provider.deliveries.reportDiscrepancy(
                donId2,
                loser.userId,
                'volunteer',
                {
                  reportedAt: new Date().toISOString(),
                  reportedByRole: 'volunteer',
                  reporterName: loser.profile.fullName,
                  issueType: 'facility_closed',
                  details: 'NGO kitchen closed at arrival',
                }
              )
            ).success
          ).toBe(true);
          const loserHist = await loser.provider.deliveries.getMyDeliveryHistory(loser.userId);
          expect(loserHist.find((d) => d.id === donId2)?.status).toBe('disputed');

          // Lot 3: expired pickup window blocked -> reportPickupFailure succeeds cleanly
          expect(
            (
              await winner.provider.deliveries.acceptTask(donId3, {
                id: winner.userId,
                name: winner.profile.fullName,
                phone: winner.phone,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtDonor(
                donId3,
                winner.userId,
                winner.profile.fullName
              )
            ).success
          ).toBe(true);
          await admin
            .from('donations')
            .update({
              pickup_window_start: new Date(now - 180 * 60_000).toISOString(),
              pickup_window_end: new Date(now - 60_000).toISOString(),
            })
            .eq('id', donId3);
          const expiredPickupRes = await winner.provider.deliveries.confirmPickup(
            donId3,
            winner.userId,
            winner.profile.fullName,
            14.25,
            { pickupTempCelsius: 3.5 }
          );
          expect(expiredPickupRes.success).toBe(false);

          const failPickupRes = await winner.provider.deliveries.reportPickupFailure(
            donId3,
            winner.userId,
            winner.profile.fullName,
            'Pickup window expired before handover'
          );
          expect(failPickupRes.success).toBe(true);
          const winnerHist3 = await winner.provider.deliveries.getMyDeliveryHistory(winner.userId);
          expect(winnerHist3.find((d) => d.id === donId3)?.status).toBe('pickup_failed');
          expect(winnerHist3.filter((d) => d.status === 'delivered').length).toBe(1);

          // Disputed and pickup_failed batches NEVER reappear in eligible discovery/task queues or receipts
          const [openVolTasksAfter, openNgoLotsAfter] = await Promise.all([
            volB.provider.deliveries.getAvailableTasks({ lat: 19.076, lng: 72.8777 }),
            ngoA.provider.donations.findAll().then((rows) => rows.filter((d) => d.status === 'available')),
          ]);
          expect(openVolTasksAfter.some((d) => d.id === donId2 || d.id === donId3)).toBe(false);
          expect(openNgoLotsAfter.some((d) => d.id === donId2 || d.id === donId3)).toBe(false);
          expect(
            (
              await loser.provider.deliveries.acceptTask(donId3, {
                id: loser.userId,
                name: loser.profile.fullName,
                phone: loser.phone,
              })
            ).success
          ).toBe(false);
          const { count: nonDeliveredReceiptCount } = await admin
            .from('delivery_receipts')
            .select('*', { count: 'exact', head: true })
            .in('donation_id', [donId2, donId3]);
          expect(nonDeliveredReceiptCount).toBe(0);

          // Lot 4: 3-way simultaneous cancelAssignment vs releaseReservation vs confirmPickup
          console.log('[Phase 10C Staging] 8. Testing 3-way race & verification suspension/recovery');
          const lot4Res = await donorA.provider.donations.createAtomic(
            makeInput('Rajma Chawal Race Lot', 'hot_held', 68.5, 'prepared_meals', 'lot4')
          );
          if (lot4Res.donationId) createdDonationIds.push(lot4Res.donationId);
          expect(lot4Res.success).toBe(true);
          const donId4 = lot4Res.donationId!;
          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId4, {
                id: ngoA.userId,
                name: 'QA Org ngo_a',
                address: '303 ngo_a Marg',
                lat: 19.076,
                lng: 72.8777,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await winner.provider.deliveries.acceptTask(donId4, {
                id: winner.userId,
                name: winner.profile.fullName,
                phone: winner.phone,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await winner.provider.deliveries.confirmArrivalAtDonor(
                donId4,
                winner.userId,
                winner.profile.fullName
              )
            ).success
          ).toBe(true);
          const beforeCancellation = await ngoA.provider.reservations.releaseReservation(
            donId4, ngoA.userId, 'Release while a volunteer is active'
          );
          expect(beforeCancellation.success).toBe(false);
          const [racePickup, raceCancel, raceRelease] = await Promise.all([
            winner.provider.deliveries.confirmPickup(
              donId4,
              winner.userId,
              winner.profile.fullName,
              14.25,
              { pickupTempCelsius: 68.5 }
            ),
            winner.provider.deliveries.cancelAssignment(
              donId4,
              winner.userId,
              winner.profile.fullName,
              'Concurrent cancel vs pickup test'
            ),
            ngoA.provider.reservations.releaseReservation(
              donId4,
              ngoA.userId,
              'Concurrent NGO release attempt'
            ),
          ]);
          expect(racePickup.success !== raceCancel.success).toBe(true);
          // Migration 013 allows release if cancellation acquired the row lock first.
          // Pickup must always exclude release, regardless of the order of the requests.
          if (raceRelease.success) expect(raceCancel.success).toBe(true);
          const { data: lot4Row, error: lot4Error } = await admin
            .from('donations')
            .select('status,reservations(status),volunteer_assignments(status)')
            .eq('id', donId4)
            .single();
          expect(lot4Error).toBeNull();
          expect(lot4Row).toEqual({
            status: racePickup.success ? 'picked_up' : raceRelease.success ? 'available' : 'volunteer_cancelled',
            reservations: [{ status: raceRelease.success ? 'released' : 'active' }],
            volunteer_assignments: [{ status: raceCancel.success ? 'cancelled_by_volunteer' : 'active' }],
          });

          // Lot 5: Verification revocation recovery, exact threshold boundaries, and anonymous denial
          const anonClient = createClient(TEST_STAGING_URL, TEST_STAGING_ANON_KEY, {
            auth: { autoRefreshToken: false, persistSession: false },
          });
          const [anonDon, anonAssign, anonRcpt, anonContacts] = await Promise.all([
            anonClient.from('donations').select('id'),
            anonClient.from('volunteer_assignments').select('id'),
            anonClient.from('delivery_receipts').select('id'),
            anonClient.from('donation_private_contacts').select('donor_contact_phone'),
          ]);
          expect((anonDon.data || []).length).toBe(0);
          expect((anonAssign.data || []).length).toBe(0);
          expect((anonRcpt.data || []).length).toBe(0);
          expect((anonContacts.data || []).length).toBe(0);

          const lot5Res = await donorA.provider.donations.createAtomic(
            makeInput('Dahi Curd Boundary Lot', 'refrigerated', 4.0, 'dairy_chilled', 'lot5')
          );
          if (lot5Res.donationId) createdDonationIds.push(lot5Res.donationId);
          expect(lot5Res.success).toBe(true);
          const donId5 = lot5Res.donationId!;
          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId5, {
                id: ngoA.userId,
                name: 'QA Org ngo_a',
                address: '303 ngo_a Marg',
                lat: 19.076,
                lng: 72.8777,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await volB.provider.deliveries.acceptTask(donId5, {
                id: volB.userId,
                name: volB.profile.fullName,
                phone: volB.phone,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await volB.provider.deliveries.confirmArrivalAtDonor(
                donId5,
                volB.userId,
                volB.profile.fullName
              )
            ).success
          ).toBe(true);

          // If NGO loses verification pre-pickup, physical pickup is blocked and pre-pickup cancel + donor release recover cleanly
          await admin
            .from('ngo_organizations')
            .update({ verified: false })
            .eq('owner_user_id', ngoA.userId);
          const blockedPickupSuspendedNgo = await volB.provider.deliveries.confirmPickup(
            donId5,
            volB.userId,
            volB.profile.fullName,
            14.25,
            { pickupTempCelsius: 4.5 }
          );
          expect(blockedPickupSuspendedNgo.success).toBe(false);

          expect(
            (
              await volB.provider.deliveries.cancelAssignment(
                donId5,
                volB.userId,
                volB.profile.fullName,
                'NGO verification suspended pre-pickup'
              )
            ).success
          ).toBe(true);
          expect(
            (
              await donorA.provider.reservations.releaseReservation(
                donId5,
                donorA.userId,
                'Recovering claim from suspended NGO after volunteer cancellation'
              )
            ).success
          ).toBe(true);

          // Restore NGO verification -> reserve again -> accept -> test exact 5.1C fail vs 5.0C pass
          await admin
            .from('ngo_organizations')
            .update({ verified: true })
            .eq('owner_user_id', ngoA.userId);
          expect(
            (
              await ngoA.provider.reservations.confirmReservation(donId5, {
                id: ngoA.userId,
                name: 'QA Org ngo_a',
                address: '303 ngo_a Marg',
                lat: 19.076,
                lng: 72.8777,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await volB.provider.deliveries.acceptTask(donId5, {
                id: volB.userId,
                name: volB.profile.fullName,
                phone: volB.phone,
              })
            ).success
          ).toBe(true);
          expect(
            (
              await volB.provider.deliveries.confirmArrivalAtDonor(
                donId5,
                volB.userId,
                volB.profile.fullName
              )
            ).success
          ).toBe(true);
          expect(
            (
              await volB.provider.deliveries.confirmPickup(
                donId5,
                volB.userId,
                volB.profile.fullName,
                14.25,
                { pickupTempCelsius: 5.1 }
              )
            ).success
          ).toBe(false);
          expect(
            (
              await volB.provider.deliveries.confirmPickup(
                donId5,
                volB.userId,
                volB.profile.fullName,
                14.25,
                { pickupTempCelsius: 5.0 }
              )
            ).success
          ).toBe(true);
        } finally {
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
