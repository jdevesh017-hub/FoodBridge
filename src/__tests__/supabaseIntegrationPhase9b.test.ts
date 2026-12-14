import { createClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it } from 'vitest';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { storageAdapter } from '../services/storageAdapter';
import { volunteerService } from '../services/volunteerService';

const testUrl = process.env.SUPABASE_TEST_URL;
const testPublicKey = process.env.SUPABASE_TEST_PUBLISHABLE_KEY || process.env.SUPABASE_TEST_ANON_KEY;
const testServiceRoleKey = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

function isLocalSupabaseTarget(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

// Production-safety guard: live DB tests only run against localhost/127.0.0.1 OR an
// explicitly marked remote staging target that differs from any configured VITE_SUPABASE_URL.
const isSafeIsolatedTestTarget = Boolean(
  testUrl &&
    (isLocalSupabaseTarget(testUrl) ||
      (process.env.SUPABASE_TEST_ALLOW_REMOTE === 'true' &&
        process.env.SUPABASE_TEST_TARGET_ENV === 'staging' &&
        testUrl !== process.env.VITE_SUPABASE_URL))
);

const hasLiveDbIntegrationEnv = Boolean(
  isSafeIsolatedTestTarget && testPublicKey && testServiceRoleKey
);

describe('Phase 9B: Mandatory Pickup Temperature Enforcement & Live Database Integration Suite', () => {
  beforeEach(() => {
    const store: Record<string, string> = {};
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store[k] || null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
        removeItem: (k: string) => {
          delete store[k];
        },
        clear: () => {
          Object.keys(store).forEach((k) => delete store[k]);
        },
      },
      configurable: true,
    });
    storageAdapter.resetAll();
  });

  it('Enforces mandatory pickup temperature readings for hot-held, refrigerated, and frozen food in VolunteerService', () => {
    const donor = authService.register({
      fullName: 'Temp Guard Donor',
      email: 'tempguard.donor@test.org',
      role: 'donor',
      organizationName: 'Temp Guard Catering',
      organizationType: 'caterer',
      phone: '+91 94444 00001',
      address: '10 Cold Chain Way',
      lat: 19.07,
      lng: 72.87,
    }).user!;

    const ngo = authService.register({
      fullName: 'Temp Guard NGO',
      email: 'tempguard.ngo@test.org',
      role: 'ngo',
      organizationName: 'Temp Guard Shelter',
      ngoRegistrationNumber: 'NGO-TG-1',
      phone: '+91 94444 00002',
      address: '20 Cold Chain Way',
      lat: 19.075,
      lng: 72.875,
    }).user!;

    const vol = authService.register({
      fullName: 'Temp Guard Courier',
      email: 'tempguard.vol@test.org',
      role: 'volunteer',
      phone: '+91 94444 00003',
      address: '30 Cold Chain Way',
      lat: 19.076,
      lng: 72.876,
      serviceRadiusKm: 15,
    }).user!;

    const scenarios = [
      {
        name: 'Hot Biryani',
        category: 'prepared_meals' as const,
        storage: 'hot_held' as const,
        initialTemp: 70,
        badTemp: 55,
        goodTemp: 66,
      },
      {
        name: 'Chilled Paneer',
        category: 'dairy_chilled' as const,
        storage: 'refrigerated' as const,
        initialTemp: 3,
        badTemp: 9,
        goodTemp: 4,
      },
      {
        name: 'Frozen Mixed Veg',
        category: 'fresh_produce' as const,
        storage: 'frozen' as const,
        initialTemp: -20,
        badTemp: -10,
        goodTemp: -19,
      },
    ];

    for (const s of scenarios) {
      const lot = donationService.createDonation({
        donorId: donor.id,
        donorName: donor.organizationName!,
        donorType: 'caterer',
        donorAddress: donor.address,
        donorLat: donor.lat,
        donorLng: donor.lng,
        donorContactPhone: donor.phone,
        foodName: s.name,
        foodCategory: s.category,
        description: `${s.storage} test batch`,
        dietaryTags: ['vegetarian'],
        donorEstimatedKg: 8,
        storageCondition: s.storage,
        temperatureCelsius: s.initialTemp,
        preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
        isAllergenLabelled: true,
        isCleanPackaged: true,
        packagingCondition: 'food_grade_sealed',
        pickupWindowStart: new Date().toISOString(),
        pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
      }).donation!;

      expect(
        donationService.confirmReservation(lot.id, {
          id: ngo.id,
          name: ngo.organizationName!,
          address: ngo.address,
          lat: ngo.lat,
          lng: ngo.lng,
          role: 'ngo',
        }).success
      ).toBe(true);
      expect(volunteerService.acceptTask(lot.id, { id: vol.id, name: vol.fullName, phone: vol.phone }).success).toBe(true);
      expect(volunteerService.confirmArrivalAtDonor(lot.id, vol.id, vol.fullName).success).toBe(true);

      // Missing temperature MUST fail
      const missingRes = volunteerService.confirmFoodPickup(lot.id, vol.id, vol.fullName, 8);
      expect(missingRes.success).toBe(false);
      expect(missingRes.error).toContain('temperature measurement');

      // Out-of-threshold temperature MUST fail
      const badRes = volunteerService.confirmFoodPickup(lot.id, vol.id, vol.fullName, 8, {
        pickupTempCelsius: s.badTemp,
      });
      expect(badRes.success).toBe(false);

      // Compliant temperature succeeds
      const okRes = volunteerService.confirmFoodPickup(lot.id, vol.id, vol.fullName, 8, {
        pickupTempCelsius: s.goodTemp,
      });
      expect(okRes.success).toBe(true);
    }
  });

  /**
   * Real PostgreSQL / Supabase Integration Tests
   * Requires a disposable local Supabase instance (`supabase start`) or isolated staging test project
   * configured via SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY / SUPABASE_TEST_PUBLISHABLE_KEY,
   * and SUPABASE_TEST_SERVICE_ROLE_KEY.
   */
  describe.skipIf(!hasLiveDbIntegrationEnv)(
    'Live Supabase PostgreSQL RLS, Atomic RPC, Concurrency, and Escalation Suite',
    () => {
      const admin = () =>
        createClient(testUrl!, testServiceRoleKey!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
      const anonClient = () =>
        createClient(testUrl!, testPublicKey!, {
          auth: { autoRefreshToken: false, persistSession: false },
        });

      async function provisionVerifiedUser(
        role: 'donor' | 'ngo' | 'volunteer',
        suffix: string,
        createdUserIds: string[]
      ) {
        const srv = admin();
        const email = `p9b.${role}.${suffix}.${Date.now()}@foodbridge.test`;
        const password = `TestPass!_${suffix}_2026`;
        const { data: created, error: createErr } = await srv.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            role,
            full_name: `Test ${role} ${suffix}`,
            phone: '+91 90000 12345',
            address: '100 Test Road, Mumbai',
            lat: 19.076,
            lng: 72.877,
            organization_name: role === 'volunteer' ? null : `Test ${role} Org ${suffix}`,
            organization_type: 'restaurant',
            ngo_registration_number: role === 'ngo' ? `NGO-${suffix}-${Date.now()}` : null,
            service_radius_km: 15,
          },
        });
        if (createErr || !created.user) throw createErr || new Error('Failed to create test user');
        createdUserIds.push(created.user.id);

        // Verify via service_role admin update (simulating approved account onboarding)
        const { error: profErr } = await srv
          .from('profiles')
          .update({ verified: true })
          .eq('id', created.user.id);
        if (profErr) throw new Error(`Failed verifying profile (${role}): ${profErr.message}`);

        if (role === 'donor') {
          const { error: orgErr } = await srv
            .from('donor_organizations')
            .update({ verified: true })
            .eq('owner_user_id', created.user.id);
          if (orgErr) throw new Error(`Failed verifying donor org: ${orgErr.message}`);
        } else if (role === 'ngo') {
          const { error: ngoErr } = await srv
            .from('ngo_organizations')
            .update({ verified: true })
            .eq('owner_user_id', created.user.id);
          if (ngoErr) throw new Error(`Failed verifying ngo org: ${ngoErr.message}`);
        }

        const client = anonClient();
        const { error: signErr } = await client.auth.signInWithPassword({ email, password });
        if (signErr) throw signErr;
        return { userId: created.user.id, email, client };
      }

      it(
        'Executes full RLS isolation, escalation block, concurrent races, rollback, temperature guard, and receipt uniqueness against PostgreSQL',
        async () => {
          const srv = admin();
          const anon = anonClient();
          const createdUserIds: string[] = [];
          const createdDonationIds: string[] = [];

          try {
            console.info('[Phase 9B Staging] Stage 1/9: Testing anonymous access restrictions');
            const anonProfiles = await anon.from('profiles').select('*');
            expect(anonProfiles.error).not.toBeNull();
            const anonContacts = await anon.from('donation_private_contacts').select('*');
            expect(anonContacts.error).not.toBeNull();
            const publicSummary = await anon.rpc('get_public_impact_summary');
            expect(publicSummary.error).toBeNull();

            console.info('[Phase 9B Staging] Stage 2/9: Provisioning & verifying 6 isolated test users');
            const [donorA, donorB, ngoA, ngoB, volA, volB] = await Promise.all([
              provisionVerifiedUser('donor', 'a', createdUserIds),
              provisionVerifiedUser('donor', 'b', createdUserIds),
              provisionVerifiedUser('ngo', 'a', createdUserIds),
              provisionVerifiedUser('ngo', 'b', createdUserIds),
              provisionVerifiedUser('volunteer', 'a', createdUserIds),
              provisionVerifiedUser('volunteer', 'b', createdUserIds),
            ]);

            console.info('[Phase 9B Staging] Stage 3/9: Verifying privilege escalation & unverified/direct-write blocks');
            const roleEscalation = await donorA.client
              .from('profiles')
              .update({ role: 'ngo' })
              .eq('id', donorA.userId);
            expect(roleEscalation.error).not.toBeNull();

            const verificationEscalation = await donorA.client
              .from('profiles')
              .update({ verified: true })
              .eq('id', donorA.userId);
            expect(verificationEscalation.error).not.toBeNull();

            // Verify unverified user starts verified=false, cannot self-verify, and cannot create donations
            const unverifiedEmail = `p9b.unverified.${Date.now()}@foodbridge.test`;
            const unverifiedPass = 'UnverifiedPass!2026';
            const { data: unvCreated, error: unvCreateErr } = await srv.auth.admin.createUser({
              email: unverifiedEmail,
              password: unverifiedPass,
              email_confirm: true,
              user_metadata: {
                role: 'donor',
                full_name: 'Unverified Donor',
                phone: '+91 90000 99999',
                address: '99 Pending Rd',
                lat: 19.076,
                lng: 72.877,
                organization_name: 'Pending Cafe',
                organization_type: 'restaurant',
              },
            });
            expect(unvCreateErr).toBeNull();
            createdUserIds.push(unvCreated.user!.id);
            const unvClient = anonClient();
            const { error: unvSignErr } = await unvClient.auth.signInWithPassword({
              email: unverifiedEmail,
              password: unverifiedPass,
            });
            expect(unvSignErr).toBeNull();

            const selfVerifyAttempt = await unvClient
              .from('profiles')
              .update({ verified: true })
              .eq('id', unvCreated.user!.id);
            expect(selfVerifyAttempt.error).not.toBeNull();

            const unverifiedDonateAttempt = await unvClient.rpc('create_donation_with_safety', {
              p_food_name: 'Unverified Food',
              p_food_category: 'prepared_meals',
              p_description: 'Should fail',
              p_dietary_tags: ['vegetarian'],
              p_donor_estimated_kg: 5,
              p_measured_kg: null,
              p_storage_condition: 'hot_held',
              p_temperature_celsius: 68,
              p_temperature_unit: 'celsius',
              p_preparation_timestamp: new Date(Date.now() - 10 * 60000).toISOString(),
              p_is_allergen_labelled: true,
              p_is_clean_packaged: true,
              p_packaging_condition: 'food_grade_sealed',
              p_pickup_window_start: new Date().toISOString(),
              p_pickup_window_end: new Date(Date.now() + 2 * 3600000).toISOString(),
            });
            expect(unverifiedDonateAttempt.error).not.toBeNull();

            const directDonationBypass = await donorA.client.from('donations').insert({
              donor_id: donorA.userId,
              donor_name_snapshot: 'Spoof',
              donor_type: 'restaurant',
              donor_address: 'Spoof',
              donor_lat: 19,
              donor_lng: 72,
              food_name: 'Bypass Food',
              food_category: 'prepared_meals',
              donor_estimated_kg: 5,
              servings_estimate: 14,
              pickup_window_start: new Date().toISOString(),
              pickup_window_end: new Date(Date.now() + 3600000).toISOString(),
            });
            expect(directDonationBypass.error).not.toBeNull();

            console.info('[Phase 9B Staging] Stage 4/9: Testing atomic donation rollback & valid creation');
            const rejectedRes = await donorA.client.rpc('create_donation_with_safety', {
              p_food_name: 'Unsafe Lukewarm Curry',
              p_food_category: 'prepared_meals',
              p_description: 'Below threshold',
              p_dietary_tags: ['vegetarian'],
              p_donor_estimated_kg: 10,
              p_measured_kg: null,
              p_storage_condition: 'hot_held',
              p_temperature_celsius: 45,
              p_temperature_unit: 'celsius',
              p_preparation_timestamp: new Date(Date.now() - 15 * 60000).toISOString(),
              p_is_allergen_labelled: true,
              p_is_clean_packaged: true,
              p_packaging_condition: 'food_grade_sealed',
              p_pickup_window_start: new Date().toISOString(),
              p_pickup_window_end: new Date(Date.now() + 2 * 3600000).toISOString(),
            });
            expect((rejectedRes.data as { success?: boolean })?.success).toBe(false);
            const checkRollback = await srv
              .from('donations')
              .select('id')
              .eq('donor_id', donorA.userId)
              .eq('food_name', 'Unsafe Lukewarm Curry');
            expect(checkRollback.data).toEqual([]);

            const validRes = await donorA.client.rpc('create_donation_with_safety', {
              p_food_name: 'Safe Pulao Batch',
              p_food_category: 'prepared_meals',
              p_description: 'Hot held',
              p_dietary_tags: ['vegetarian'],
              p_donor_estimated_kg: 12,
              p_measured_kg: 12,
              p_storage_condition: 'hot_held',
              p_temperature_celsius: 69,
              p_temperature_unit: 'celsius',
              p_preparation_timestamp: new Date(Date.now() - 15 * 60000).toISOString(),
              p_is_allergen_labelled: true,
              p_is_clean_packaged: true,
              p_packaging_condition: 'food_grade_sealed',
              p_pickup_window_start: new Date().toISOString(),
              p_pickup_window_end: new Date(Date.now() + 2 * 3600000).toISOString(),
            });
            expect(validRes.error).toBeNull();
            const donationId = (validRes.data as { donation_id: string }).donation_id;
            expect(donationId).toBeTruthy();
            createdDonationIds.push(donationId);

            console.info('[Phase 9B Staging] Stage 5/9: Verifying cross-account RLS & contact phone isolation');
            const donorBSee = await donorB.client.from('donations').select('id').eq('id', donationId);
            if (donorBSee.error) {
              throw new Error(`donorB query failed unexpectedly: ${donorBSee.error.code} ${donorBSee.error.message}`);
            }
            expect(donorBSee.data).toEqual([]);

            const ngoAContactBefore = await ngoA.client
              .from('donation_private_contacts')
              .select('*')
              .eq('donation_id', donationId);
            expect(ngoAContactBefore.data).toEqual([]);

            // NGO demand isolation: ngoA inserts own demand; ngoB cannot read or mutate it
            const demandInsert = await ngoA.client
              .from('ngo_demand_requests')
              .insert({
                ngo_id: ngoA.userId,
                ngo_name_snapshot: 'Test ngo Org a',
                category: 'prepared_meals',
                requested_daily_kg: 15,
                servings_target: 43,
                required_by_date: new Date().toISOString(),
                urgency: 'high',
                status: 'active',
              })
              .select('id')
              .single();
            expect(demandInsert.error).toBeNull();
            const demandId = demandInsert.data!.id;
            const ngoBSeeDemand = await ngoB.client
              .from('ngo_demand_requests')
              .select('id')
              .eq('id', demandId);
            expect(ngoBSeeDemand.data).toEqual([]);

            console.info('[Phase 9B Staging] Stage 6/9: Testing simultaneous NGO reservation race');
            const [resA, resB] = await Promise.all([
              ngoA.client.rpc('confirm_reservation', { p_donation_id: donationId }),
              ngoB.client.rpc('confirm_reservation', { p_donation_id: donationId }),
            ]);
            const resWins = [resA.data?.success, resB.data?.success].filter(Boolean);
            expect(resWins).toHaveLength(1);
            const winnerNgo = resA.data?.success ? ngoA : ngoB;
            const loserNgo = resA.data?.success ? ngoB : ngoA;

            const loserSee = await loserNgo.client.from('donations').select('id').eq('id', donationId);
            expect(loserSee.data).toEqual([]);

            const winnerContacts = await winnerNgo.client.rpc('get_donation_contact_info', {
              p_donation_id: donationId,
            });
            expect(winnerContacts.error).toBeNull();
            expect((winnerContacts.data as { donorContactPhone?: string })?.donorContactPhone).toBeTruthy();

            console.info('[Phase 9B Staging] Stage 7/9: Testing simultaneous volunteer acceptance & reassignment');
            const [accA, accB] = await Promise.all([
              volA.client.rpc('accept_volunteer_assignment', { p_donation_id: donationId }),
              volB.client.rpc('accept_volunteer_assignment', { p_donation_id: donationId }),
            ]);
            const accWins = [accA.data?.success, accB.data?.success].filter(Boolean);
            expect(accWins).toHaveLength(1);
            const winnerVol = accA.data?.success ? volA : volB;
            const otherVol = accA.data?.success ? volB : volA;

            // Cancel pre-pickup and reassign to other volunteer
            const cancelPrePickup = await winnerVol.client.rpc('cancel_volunteer_assignment', {
              p_donation_id: donationId,
              p_reason: 'Vehicle flat tire',
            });
            expect(cancelPrePickup.data?.success).toBe(true);
            const reassign = await otherVol.client.rpc('accept_volunteer_assignment', {
              p_donation_id: donationId,
            });
            expect(reassign.data?.success).toBe(true);
            const activeVol = otherVol;

            console.info('[Phase 9B Staging] Stage 8/9: Testing invalid transitions & mandatory pickup temperature');
            const invalidJump = await winnerNgo.client.rpc('confirm_ngo_receipt', {
              p_donation_id: donationId,
              p_received_kg: 12,
              p_receiving_supervisor_name: 'Supervisor',
            });
            expect(invalidJump.data?.success).toBe(false);

            await activeVol.client.rpc('advance_delivery_status', {
              p_donation_id: donationId,
              p_next_status: 'arrived_at_donor',
            });
            const missingTempPickup = await activeVol.client.rpc('advance_delivery_status', {
              p_donation_id: donationId,
              p_next_status: 'picked_up',
              p_confirmed_kg: 12,
              p_pickup_temp_celsius: null,
            });
            expect(missingTempPickup.data?.success).toBe(false);

            const validPickup = await activeVol.client.rpc('advance_delivery_status', {
              p_donation_id: donationId,
              p_next_status: 'picked_up',
              p_confirmed_kg: 12,
              p_pickup_temp_celsius: 67,
            });
            expect(validPickup.data?.success).toBe(true);

            // Post-pickup cancel must be rejected
            const cancelPostPickup = await activeVol.client.rpc('cancel_volunteer_assignment', {
              p_donation_id: donationId,
              p_reason: 'Too late',
            });
            expect(cancelPostPickup.data?.success).toBe(false);

            await activeVol.client.rpc('advance_delivery_status', {
              p_donation_id: donationId,
              p_next_status: 'awaiting_ngo_confirmation',
            });

            console.info('[Phase 9B Staging] Stage 9/9: Testing NGO receipt creation & duplicate prevention');
            const rcpt1 = await winnerNgo.client.rpc('confirm_ngo_receipt', {
              p_donation_id: donationId,
              p_received_kg: 12,
              p_receiving_supervisor_name: 'Supervisor',
            });
            expect(rcpt1.data?.success).toBe(true);

            const rcpt2 = await winnerNgo.client.rpc('confirm_ngo_receipt', {
              p_donation_id: donationId,
              p_received_kg: 12,
              p_receiving_supervisor_name: 'Supervisor',
            });
            expect(rcpt2.data?.success).toBe(false);

            const receiptsCount = await srv
              .from('delivery_receipts')
              .select('id', { count: 'exact' })
              .eq('donation_id', donationId);
            expect(receiptsCount.count).toBe(1);
          } finally {
            // Clean up strictly the synthetic records created by this test run in FK-safe order
            if (createdDonationIds.length > 0) {
              await srv.from('delivery_receipts').delete().in('donation_id', createdDonationIds);
              await srv.from('audit_logs').delete().in('entity_id', createdDonationIds);
              await srv.from('donations').delete().in('id', createdDonationIds);
            }
            if (createdUserIds.length > 0) {
              await Promise.all(createdUserIds.map((uid) => srv.auth.admin.deleteUser(uid)));
            }
            console.info('[Phase 9B Staging] Synthetic test record cleanup complete');
          }
        },
        120_000
      );
    }
  );
});
