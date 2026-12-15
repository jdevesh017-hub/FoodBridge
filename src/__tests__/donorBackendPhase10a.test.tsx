import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { DonorDashboard } from '../components/donor/DonorDashboard';
import { mapSupabaseDonationRow } from '../backend/supabase/donationMapper';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { LocalDemoBackendProvider } from '../backend/localDemo/LocalDemoBackendProvider';
import { formatReceiptReference } from '../utils/receiptFormat';
import { donationService } from '../services/donationService';
import { evaluateFoodSafetyAssessment } from '../services/fssaiSafetyRules';
import * as backendConfig from '../backend/config';
import { BackendOperationError } from '../backend/config';
import { CreateDonationInput } from '../backend/types';
import { storageAdapter } from '../services/storageAdapter';
import { authService } from '../services/authService';
import { UserProfile } from '../types';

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

const CAN_RUN_STAGING_DONOR =
  isIsolatedTarget(TEST_STAGING_URL) &&
  Boolean(TEST_STAGING_ANON_KEY) &&
  Boolean(TEST_STAGING_SERVICE_KEY);

describe('Phase 10A: Donor Backend Mapping, UI Isolation & Local Demo Independence', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('mapSupabaseDonationRow preserves decimal weights, timeline order, safety history, contacts & rounded CO2e', () => {
    const now = '2026-12-15T09:00:00.000Z';
    const mapped = mapSupabaseDonationRow({
      id: 'don_test_1',
      origin: 'user_created',
      donor_id: 'donor_1',
      donor_name_snapshot: 'Test Kitchen',
      donor_type: 'restaurant',
      donor_address: '100 Main Road',
      donor_lat: 19.076,
      donor_lng: 72.8777,
      food_name: 'Steamed Rice & Dal',
      food_category: 'prepared_meals',
      description: 'Fresh surplus batch',
      dietary_tags: ['vegetarian', 'vegan'],
      donor_estimated_kg: '27.5',
      servings_estimate: 79,
      measured_kg: '27.50',
      pickup_confirmed_kg: '27.50',
      delivered_kg: '27.50',
      discrepancy_kg: '0',
      pickup_window_start: now,
      pickup_window_end: '2026-12-15T12:00:00.000Z',
      special_handling_notes: 'Use thermal box',
      status: 'delivered',
      created_at: now,
      updated_at: '2026-12-15T11:15:00.000Z',
      donation_private_contacts: [{ donor_contact_phone: '+91 98200 55555' }],
      food_safety_assessments: [
        {
          storage_condition: 'hot_held',
          temperature_celsius: '69.5',
          temperature_unit: 'celsius',
          preparation_timestamp: '2026-12-15T08:00:00.000Z',
          safe_consume_until: '2026-12-15T12:00:00.000Z',
          hours_since_preparation: 1,
          max_safe_holding_hours: 4,
          fssai_rule_citation: 'FSSAI Surplus Food Regs (2019)',
          is_allergen_labelled: true,
          is_clean_packaged: true,
          packaging_condition: 'food_grade_sealed',
          compliance_status: 'compliant',
          assessment_outcome: 'SUITABLE_FOR_REVIEW',
          assessment_reasons: ['Verified hot holding'],
          missing_information: [],
          warnings: [],
          handling_guidance: ['Keep insulated'],
          safety_notes: [],
          requires_cold_chain_transit: false,
          requires_thermal_transit: true,
          assessed_at: now,
        },
      ],
      food_safety_history: [
        {
          assessed_at: '2026-12-15T09:10:00.000Z',
          previous_outcome: 'NEEDS_REVIEW',
          new_outcome: 'SUITABLE_FOR_REVIEW',
          reasons: ['Temp verified'],
          warnings: [],
          missing_information: [],
          changes_summary: 'Temperature updated',
        },
        {
          assessed_at: '2026-12-15T09:00:00.000Z',
          new_outcome: 'NEEDS_REVIEW',
          reasons: ['Initial'],
          warnings: [],
          missing_information: [],
          changes_summary: 'Created',
        },
      ],
      reservations: [
        {
          ngo_id: 'ngo_1',
          ngo_name_snapshot: 'Hope Shelter',
          ngo_address: '42 Shelter Lane',
          ngo_lat: 19.08,
          ngo_lng: 72.88,
          status: 'completed',
          reserved_at: '2026-12-15T09:15:00.000Z',
        },
      ],
      volunteer_assignments: [
        {
          volunteer_id: 'vol_1',
          volunteer_name_snapshot: 'Ravi Courier',
          status: 'completed',
          accepted_at: '2026-12-15T09:30:00.000Z',
        },
      ],
      delivery_lifecycle_events: [
        {
          status: 'delivered',
          occurred_at: '2026-12-15T11:15:00.000Z',
          actor_label: 'Hope Shelter',
          note: 'Delivered cleanly',
        },
        {
          status: 'available',
          occurred_at: '2026-12-15T09:00:00.000Z',
          actor_label: 'Test Kitchen',
          note: 'Created',
        },
      ],
      delivery_receipts: [
        {
          id: 'rec_uuid_1',
          receipt_code: 'FB-20261215-ABCD',
          donation_id: 'don_test_1',
          delivered_at: '2026-12-15T11:15:00.000Z',
          donor_name_snapshot: 'Test Kitchen',
          ngo_name_snapshot: 'Hope Shelter',
          volunteer_name_snapshot: 'Ravi Courier',
          food_name_snapshot: 'Steamed Rice & Dal',
          donor_estimated_kg: '27.5',
          pickup_confirmed_kg: '27.5',
          delivered_kg: '27.5',
          estimated_meals: 79,
          estimated_co2e_kg: '68.754',
          fssai_rule_citation: 'FSSAI Surplus Food Regs (2019)',
        },
      ],
    });

    expect(mapped.quantity.donorEstimatedKg).toBe(27.5);
    expect(mapped.quantity.deliveredKg).toBe(27.5);
    expect(mapped.donorContactPhone).toBe('+91 98200 55555');
    expect(mapped.safety.temperatureCelsius).toBe(69.5);
    expect(mapped.safetyHistory?.map((h) => h.newOutcome)).toEqual(['NEEDS_REVIEW', 'SUITABLE_FOR_REVIEW']);
    expect(mapped.timeline.map((t) => t.status)).toEqual(['available', 'delivered']);
    expect(mapped.reservedByNgoName).toBe('Hope Shelter');
    expect(mapped.assignedVolunteerName).toBe('Ravi Courier');
    expect(mapped.impactReceipt?.receiptId).toBe('FB-20261215-ABCD');
    expect(formatReceiptReference(mapped.impactReceipt!.receiptId)).toBe('FB-20261215-ABCD');
    expect(mapped.impactReceipt?.co2PreventedKg).toBe(68.75);
  });

  it('DonorDashboard separates verified vs unverified controls and does not render fake zero states while loading in supabase mode', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const baseDonor: UserProfile = {
        id: 'donor_uuid_test',
        email: 'donor@staging.test',
        role: 'donor',
        fullName: 'Live Donor',
        organizationName: 'Clean Kitchen',
        phone: '+91 98200 11111',
        address: '101 Clean Road',
        lat: 19.076,
        lng: 72.8777,
        verified: false,
        isDemoUser: false,
      };

      const unverifiedHtml = renderToString(
        <DonorDashboard
          user={baseDonor}
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      ).replace(/<!-- -->/g, '');

      expect(unverifiedHtml).not.toContain('Grand Meridian Banquet');
      expect(unverifiedHtml).toContain('Loading your account&#x27;s donations...');
      expect(unverifiedHtml).not.toContain('Open, reserved, or in transit');
      expect(unverifiedHtml).toContain('disabled=""');

      const verifiedHtml = renderToString(
        <DonorDashboard
          user={{ ...baseDonor, verified: true }}
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      ).replace(/<!-- -->/g, '');

      expect(verifiedHtml).not.toContain('Grand Meridian Banquet');
      expect(verifiedHtml).toContain('Loading your account&#x27;s donations...');
      expect(verifiedHtml).not.toContain('disabled=""');
    } finally {
      modeSpy.mockRestore();
    }
  });

  it('LocalDemoBackendProvider continues supporting findByDonorId and updateAtomic independently', async () => {
    const demoProvider = new LocalDemoBackendProvider();
    authService.signInWithDemoPersona('donor');
    const donor = authService.getCurrentSession().profile!;

    const now = Date.now();
    const prepTs = new Date(now - 20 * 60_000).toISOString();
    const startTs = new Date(now).toISOString();
    const endTs = new Date(now + 2 * 3600_000).toISOString();
    const legacy = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName || donor.fullName,
      donorType: (donor.organizationType || 'restaurant') as
        | 'bakery'
        | 'canteen'
        | 'caterer'
        | 'hotel'
        | 'restaurant'
        | 'supermarket',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Demo Veg Pulao',
      foodCategory: 'prepared_meals',
      description: 'Fresh demo pulao',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 11.5,
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      temperatureUnit: 'celsius',
      preparationTimestamp: prepTs,
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: startTs,
      pickupWindowEnd: endTs,
    });
    expect(legacy.success).toBe(true);
    const legacyId = legacy.donation!.id;

    const updated = await demoProvider.donations.updateAtomic!(legacyId, {
      foodName: 'Demo Veg Pulao Updated',
      foodCategory: 'prepared_meals',
      description: 'Fresh demo pulao updated',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 13.25,
      storageCondition: 'hot_held',
      temperatureCelsius: 70,
      temperatureUnit: 'celsius',
      preparationTimestamp: prepTs,
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: startTs,
      pickupWindowEnd: endTs,
    });
    expect(updated.success).toBe(true);

    const rows = await demoProvider.donations.findByDonorId!(donor.id);
    const match = rows.find((r) => r.id === legacyId);
    expect(match?.foodName).toBe('Demo Veg Pulao Updated');
    expect(match?.quantity.donorEstimatedKg).toBe(13.25);
  });

  it(
    'SupabaseBackendProvider throws explicit BackendOperationError without localStorage fallback on network failure',
    { timeout: 20_000 },
    async () => {
      authService.signInWithDemoPersona('donor');
      const broken = new SupabaseBackendProvider(
        { url: 'http://127.0.0.1:59998', anonKey: 'sb_publishable_fake' },
        { persistSession: false, detectSessionInUrl: false }
      );
      await expect(broken.donations.findByDonorId!('donor_grand_meridian')).rejects.toThrow(
        BackendOperationError
      );
    }
  );

  it('Enforces consistent frozen temperature rules across client safety assessment and donor validation', () => {
    const prepTs = new Date(Date.now() - 30 * 60_000).toISOString();
    const missingFrozen = evaluateFoodSafetyAssessment({
      category: 'fresh_produce',
      storageCondition: 'frozen',
      temperature: undefined,
      preparationTimestamp: prepTs,
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
    });
    expect(missingFrozen.assessmentOutcome).toBe('INCOMPLETE_INFORMATION');

    const thawedFrozen = evaluateFoodSafetyAssessment({
      category: 'fresh_produce',
      storageCondition: 'frozen',
      temperature: -5,
      preparationTimestamp: prepTs,
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
    });
    expect(thawedFrozen.assessmentOutcome).toBe('REJECTED');

    const safeFrozen = evaluateFoodSafetyAssessment({
      category: 'fresh_produce',
      storageCondition: 'frozen',
      temperature: -20,
      preparationTimestamp: prepTs,
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
    });
    expect(safeFrozen.assessmentOutcome).toBe('SUITABLE_FOR_REVIEW');
  });
});

describe.runIf(CAN_RUN_STAGING_DONOR)(
  'Phase 10A Live Staging Donor CRUD, Safety Rules, Idempotency & Lifecycle Protection',
  () => {
    it(
      'Verifies real staging donor persistence, unverified restrictions, safety rollback, idempotent retry, edit/cancel locks & account isolation',
      { timeout: 120_000 },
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

        const approveRoleUser = async (userId: string, role: 'donor' | 'ngo' | 'volunteer') => {
          const { error: verErr } = await admin
            .from('profiles')
            .update({ verified: true })
            .eq('id', userId);
          expect(verErr).toBeNull();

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
        };

        const registerUser = async (
          label: string,
          role: 'donor' | 'ngo' | 'volunteer',
          verified: boolean
        ) => {
          const email = `p10a_${label}_${runTag}@foodbridge.test`;
          const password = `FB_P10A_${runTag}!Aa9`;
          const { data: created, error: createErr } = await admin.auth.admin.createUser({
            email,
            password,
            email_confirm: true,
            user_metadata: {
              role,
              full_name: `QA ${label}`,
              phone: '+91 98200 10001',
              address: `101 ${label} Street`,
              lat: 19.076,
              lng: 72.8777,
              organization_name: role === 'volunteer' ? null : `QA Org ${label}`,
              organization_type: role === 'donor' ? 'restaurant' : undefined,
              ngo_registration_number: role === 'ngo' ? `NGO-${label}-${runTag}` : null,
              service_radius_km: role === 'volunteer' ? 12 : undefined,
              has_insulated_bag: true,
              has_cold_chain_box: true,
            },
          });
          expect(createErr).toBeNull();
          const userId = created.user!.id;
          createdUserIds.push(userId);

          if (verified) {
            await approveRoleUser(userId, role);
          }

          const provider = makeProvider();
          const loginRes = await provider.auth.signInWithPassword(email, password);
          expect(loginRes.success).toBe(true);
          expect(loginRes.user).not.toBeNull();
          return { userId, email, password, provider };
        };

        try {
          console.log('[Phase 10A Staging] 1. Provisioning Donor A (unverified), Donor B, NGO A, Volunteer A');
          const donorA = await registerUser('donor_a', 'donor', false);
          const donorB = await registerUser('donor_b', 'donor', true);
          const ngoA = await registerUser('ngo_a', 'ngo', true);
          const volA = await registerUser('vol_a', 'volunteer', true);

          const baseNow = Date.now();
          const validInput: CreateDonationInput = {
            foodName: `Idli Sambar Batch ${runTag}`,
            foodCategory: 'prepared_meals',
            description: 'Hot steamed idlis and sambar packed in sealed steel containers.',
            dietaryTags: ['vegetarian', 'vegan'],
            donorEstimatedKg: 14.25,
            measuredKg: 14.25,
            storageCondition: 'hot_held',
            temperatureCelsius: 71.5,
            temperatureUnit: 'celsius',
            preparationTimestamp: new Date(baseNow - 25 * 60_000).toISOString(),
            isAllergenLabelled: true,
            isCleanPackaged: true,
            packagingCondition: 'food_grade_sealed',
            pickupWindowStart: new Date(baseNow).toISOString(),
            pickupWindowEnd: new Date(baseNow + 2.5 * 3600_000).toISOString(),
            foodHandlingNotes: 'Contains mustard seeds; keep insulated.',
            specialHandlingNotes: 'Kitchen gate 2 bell',
            clientRequestId: `req_valid_${runTag}`,
          };

          console.log('[Phase 10A Staging] 2. Confirming unverified profile & org split checks + no insecure overload');
          await expect(donorA.provider.donations.createAtomic(validInput)).rejects.toThrow(
            /verification pending|verified/i
          );

          // Profile verified = true, donor_organizations verified = false MUST still be rejected
          await admin.from('profiles').update({ verified: true }).eq('id', donorA.userId);
          await expect(donorA.provider.donations.createAtomic(validInput)).rejects.toThrow(
            /verification pending|donor organization/i
          );

          // Self-escalating donor_organizations.verified = true MUST fail
          const { error: orgEscErr } = await (donorA.provider as any).client
            .from('donor_organizations')
            .update({ verified: true })
            .eq('owner_user_id', donorA.userId);
          expect(orgEscErr).not.toBeNull();

          // Verify 19-arg RPC invocation (without p_client_request_id) hits hardened function & cannot bypass org verification
          const { error: legacy19ArgErr } = await (donorA.provider as any).client.rpc(
            'create_donation_with_safety',
            {
              p_food_name: validInput.foodName,
              p_food_category: validInput.foodCategory,
              p_description: validInput.description,
              p_dietary_tags: validInput.dietaryTags,
              p_donor_estimated_kg: validInput.donorEstimatedKg,
              p_measured_kg: validInput.measuredKg ?? null,
              p_storage_condition: validInput.storageCondition,
              p_temperature_celsius: validInput.temperatureCelsius ?? null,
              p_temperature_unit: 'celsius',
              p_preparation_timestamp: validInput.preparationTimestamp,
              p_is_allergen_labelled: true,
              p_is_clean_packaged: true,
              p_packaging_condition: 'food_grade_sealed',
              p_pickup_window_start: validInput.pickupWindowStart,
              p_pickup_window_end: validInput.pickupWindowEnd,
              p_food_handling_notes: null,
              p_best_before_timestamp: null,
              p_special_handling_notes: null,
              p_photo_url: null,
            }
          );
          expect(legacy19ArgErr?.message || '').toMatch(/verification pending|donor organization/i);

          // Verify staging OpenAPI exposes only the hardened 20-arg signature with p_client_request_id
          const specRes = await fetch(`${TEST_STAGING_URL}/rest/v1/`, {
            headers: {
              apikey: TEST_STAGING_SERVICE_KEY,
              Authorization: `Bearer ${TEST_STAGING_SERVICE_KEY}`,
              Accept: 'application/openapi+json',
            },
          });
          expect(specRes.ok).toBe(true);
          const openApi = (await specRes.json()) as {
            paths?: Record<string, { post?: { parameters?: Array<{ name?: string; schema?: { properties?: Record<string, unknown> } }> } }>;
          };
          const rpcParams = openApi.paths?.['/rpc/create_donation_with_safety']?.post?.parameters || [];
          const bodyProps = rpcParams.find((p) => p.schema?.properties)?.schema?.properties || {};
          expect(Object.keys(bodyProps)).toContain('p_client_request_id');
          expect(Object.keys(bodyProps)).toHaveLength(20);

          // Approve Donor A completely server-side
          await approveRoleUser(donorA.userId, 'donor');

          console.log('[Phase 10A Staging] 3. Testing atomic safety rejections (danger temp, missing temp, missing best-before, expired)');
          const dangerTempRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Unsafe Warm Curry',
            temperatureCelsius: 42,
            clientRequestId: `req_danger_${runTag}`,
          });
          expect(dangerTempRes.success).toBe(false);

          const missingTempRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Missing Temp Meal',
            temperatureCelsius: undefined,
            clientRequestId: `req_notemp_${runTag}`,
          });
          expect(missingTempRes.success).toBe(false);

          const missingBestBeforeRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Missing Best Before Dairy',
            foodCategory: 'dairy_chilled',
            storageCondition: 'refrigerated',
            temperatureCelsius: 3,
            bestBeforeTimestamp: undefined,
            clientRequestId: `req_nobb_${runTag}`,
          });
          expect(missingBestBeforeRes.success).toBe(false);

          const expiredRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Expired Meal',
            preparationTimestamp: new Date(baseNow - 6 * 3600_000).toISOString(),
            pickupWindowStart: new Date(baseNow - 2 * 3600_000).toISOString(),
            pickupWindowEnd: new Date(baseNow - 5 * 60_000).toISOString(),
            clientRequestId: `req_expired_${runTag}`,
          });
          expect(expiredRes.success).toBe(false);

          const missingFrozenTempRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Frozen Unlogged Veg',
            foodCategory: 'fresh_produce',
            storageCondition: 'frozen',
            temperatureCelsius: undefined,
            clientRequestId: `req_frozen_missing_${runTag}`,
          });
          expect(missingFrozenTempRes.success).toBe(false);

          const thawedFrozenTempRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Frozen Thawed Veg',
            foodCategory: 'fresh_produce',
            storageCondition: 'frozen',
            temperatureCelsius: -5,
            clientRequestId: `req_frozen_bad_${runTag}`,
          });
          expect(thawedFrozenTempRes.success).toBe(false);

          const afterRejectCount = await donorA.provider.donations.findByDonorId!(donorA.userId);
          expect(afterRejectCount).toHaveLength(0);

          console.log('[Phase 10A Staging] 4. Concurrent same-key idempotency, retry & conflicting payload rejection');
          const concurrentResults = await Promise.all([
            donorA.provider.donations.createAtomic(validInput),
            donorA.provider.donations.createAtomic(validInput),
            donorA.provider.donations.createAtomic(validInput),
          ]);
          expect(concurrentResults.every((r) => r.success && r.donationId)).toBe(true);
          const uniqueConcurrentIds = new Set(concurrentResults.map((r) => r.donationId));
          expect(uniqueConcurrentIds.size).toBe(1);
          const donId1 = concurrentResults[0].donationId!;
          createdDonationIds.push(donId1);

          // Verify exactly 1 safety assessment & 1 donation_created audit row
          const { count: safetyRowCount } = await admin
            .from('food_safety_assessments')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId1);
          expect(safetyRowCount).toBe(1);

          const { count: auditCreateCount } = await admin
            .from('audit_logs')
            .select('*', { count: 'exact', head: true })
            .eq('entity_id', donId1)
            .eq('event_type', 'donation_created');
          expect(auditCreateCount).toBe(1);

          // Simulate sequential retry after lost response using exact same clientRequestId
          const createReplay = await donorA.provider.donations.createAtomic(validInput);
          expect(createReplay.success).toBe(true);
          expect(createReplay.donationId).toBe(donId1);
          expect(createReplay.idempotentReplay).toBe(true);

          // Conflicting payload using same clientRequestId MUST be rejected
          const conflictRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: 'Conflicting Payload Item',
            donorEstimatedKg: 99,
          });
          expect(conflictRes.success).toBe(false);
          expect(conflictRes.error).toMatch(/conflict|different/i);

          const donorAListAfterCreate = await donorA.provider.donations.findByDonorId!(donorA.userId);
          expect(donorAListAfterCreate).toHaveLength(1);
          expect(donorAListAfterCreate[0].quantity.donorEstimatedKg).toBe(14.25);
          expect(donorAListAfterCreate[0].donorContactPhone).toBe('+91 98200 10001');
          expect(donorAListAfterCreate[0].safety.temperatureCelsius).toBe(71.5);
          expect(donorAListAfterCreate[0].safetyHistory?.length).toBeGreaterThanOrEqual(1);
          expect(donorAListAfterCreate[0].timeline.length).toBeGreaterThanOrEqual(1);

          console.log('[Phase 10A Staging] 5. Confirming cross-account isolation (Donor B cannot read contacts, edit, or cancel)');
          const donorBContacts = await (donorB.provider as any).client
            .from('donation_private_contacts')
            .select('*')
            .eq('donation_id', donId1);
          expect(donorBContacts.data || []).toHaveLength(0);

          const donorBEdit = await donorB.provider.donations.updateAtomic!(donId1, {
            ...validInput,
            foodName: 'Hijacked',
          });
          expect(donorBEdit.success).toBe(false);

          const donorBCancel = await donorB.provider.donations.cancelByDonor(donId1, 'Hijack attempt');
          expect(donorBCancel.success).toBe(false);

          console.log('[Phase 10A Staging] 6. Editing unreserved donation & verifying fresh-client persistence');
          const editRes = await donorA.provider.donations.updateAtomic!(donId1, {
            ...validInput,
            foodName: `Updated Idli Batch ${runTag}`,
            donorEstimatedKg: 16.5,
            measuredKg: 16.5,
            temperatureCelsius: 68.5,
          });
          expect(editRes.success).toBe(true);

          const freshProvider = makeProvider();
          const reloginRes = await freshProvider.auth.signInWithPassword(donorA.email, donorA.password);
          expect(reloginRes.success).toBe(true);
          const persisted = await freshProvider.donations.findById(donId1);
          expect(persisted?.foodName).toBe(`Updated Idli Batch ${runTag}`);
          expect(persisted?.quantity.donorEstimatedKg).toBe(16.5);
          expect((persisted?.safetyHistory?.length || 0) >= 2).toBe(true);

          console.log('[Phase 10A Staging] 7. Testing edit/cancel locks across hold, reservation & picked_up');
          const lockRes = await ngoA.provider.reservations.acquireLock(donId1, ngoA.userId, 90);
          expect(lockRes.success).toBe(true);

          const editWhileLocked = await donorA.provider.donations.updateAtomic!(donId1, {
            ...validInput,
            foodName: 'Locked Edit Attempt',
          });
          expect(editWhileLocked.success).toBe(false);
          expect(editWhileLocked.error).toMatch(/hold|reserved/i);

          const confirmRes = await ngoA.provider.reservations.confirmReservation(donId1, {
            id: ngoA.userId,
            name: 'QA Org ngo_a',
            address: '101 ngo_a Street',
            lat: 19.076,
            lng: 72.8777,
          });
          expect(confirmRes.success).toBe(true);

          const acceptRes = await volA.provider.deliveries.acceptTask(donId1, {
            id: volA.userId,
            name: 'QA vol_a',
            phone: '+91 98200 10001',
          });
          expect(acceptRes.success).toBe(true);

          const arriveRes = await volA.provider.deliveries.confirmArrivalAtDonor(donId1, volA.userId, 'QA vol_a');
          expect(arriveRes.success).toBe(true);

          const pickupRes = await volA.provider.deliveries.confirmPickup(
            donId1,
            volA.userId,
            'QA vol_a',
            16.25,
            { pickupTempCelsius: 67.5 }
          );
          expect(pickupRes.success).toBe(true);

          const cancelAfterPickup = await donorA.provider.donations.cancelByDonor(donId1, 'Too late');
          expect(cancelAfterPickup.success).toBe(false);

          console.log('[Phase 10A Staging] 8. Creating second donation and cancelling cleanly to History');
          const secondRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: `Cancelable Fruit Tray ${runTag}`,
            foodCategory: 'fresh_produce',
            storageCondition: 'ambient',
            temperatureCelsius: undefined,
            donorEstimatedKg: 6.75,
            measuredKg: undefined,
            clientRequestId: `req_cancel_${runTag}`,
          });
          expect(secondRes.success).toBe(true);
          const donId2 = secondRes.donationId!;
          createdDonationIds.push(donId2);

          const cancelRes = await donorA.provider.donations.cancelByDonor(
            donId2,
            'Surplus lot no longer available'
          );
          expect(cancelRes.success).toBe(true);

          const finalList = await freshProvider.donations.findByDonorId!(donorA.userId);
          expect(finalList).toHaveLength(2);
          const cancelled = finalList.find((d) => d.id === donId2);
          expect(cancelled?.status).toBe('cancelled_by_donor');
          expect(cancelled?.quantity.donorEstimatedKg).toBe(6.75);

          console.log('[Phase 10A Staging] 9. Expired hold allowance & concurrent edit/cancel vs NGO reservation');
          const frozenSafeRes = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: `Frozen Peas Lot ${runTag}`,
            foodCategory: 'fresh_produce',
            storageCondition: 'frozen',
            temperatureCelsius: -20,
            donorEstimatedKg: 9.5,
            measuredKg: undefined,
            clientRequestId: `req_frozen_ok_${runTag}`,
          });
          expect(frozenSafeRes.success).toBe(true);
          const donId3 = frozenSafeRes.donationId!;
          createdDonationIds.push(donId3);

          // Acquire hold then expire it in DB -> donor edit MUST succeed and prune stale hold
          const tempHold = await ngoA.provider.reservations.acquireLock(donId3, ngoA.userId, 90);
          expect(tempHold.success).toBe(true);
          const { error: expireHoldErr } = await admin
            .from('reservation_holds')
            .update({
              locked_at: new Date(Date.now() - 120_000).toISOString(),
              lock_expires_at: new Date(Date.now() - 15_000).toISOString(),
            })
            .eq('donation_id', donId3);
          expect(expireHoldErr).toBeNull();

          const editAfterExpiredHold = await donorA.provider.donations.updateAtomic!(donId3, {
            ...validInput,
            foodName: `Frozen Peas Updated ${runTag}`,
            foodCategory: 'fresh_produce',
            storageCondition: 'frozen',
            temperatureCelsius: -21,
            donorEstimatedKg: 9.75,
          });
          expect(editAfterExpiredHold.success).toBe(true);
          const { count: staleHoldCount } = await admin
            .from('reservation_holds')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId3);
          expect(staleHoldCount).toBe(0);

          // Concurrent donor edit vs NGO reservation confirmation MUST serialize cleanly
          const [raceEdit, raceConfirm] = await Promise.all([
            donorA.provider.donations.updateAtomic!(donId3, {
              ...validInput,
              foodName: `Frozen Peas Race Edit ${runTag}`,
              foodCategory: 'fresh_produce',
              storageCondition: 'frozen',
              temperatureCelsius: -21,
              donorEstimatedKg: 10.25,
            }),
            ngoA.provider.reservations.confirmReservation(donId3, {
              id: ngoA.userId,
              name: 'QA Org ngo_a',
              address: '101 ngo_a Street',
              lat: 19.076,
              lng: 72.8777,
            }),
          ]);
          expect(raceConfirm.success).toBe(true);
          const afterRace1 = await freshProvider.donations.findById(donId3);
          expect(afterRace1?.status).toBe('reserved');
          expect(afterRace1?.reservedByNgoId).toBe(ngoA.userId);
          if (!raceEdit.success) {
            expect(raceEdit.error).toMatch(/hold|reserved/i);
          }

          // Concurrent donor cancel vs NGO reservation confirmation on fresh listing
          const raceCancelLot = await donorA.provider.donations.createAtomic({
            ...validInput,
            foodName: `Cancel Race Batch ${runTag}`,
            clientRequestId: `req_cancel_race_${runTag}`,
          });
          expect(raceCancelLot.success).toBe(true);
          const donId4 = raceCancelLot.donationId!;
          createdDonationIds.push(donId4);

          const [raceCancel, raceConfirm2] = await Promise.all([
            donorA.provider.donations.cancelByDonor(donId4, 'Concurrent cancel test'),
            ngoA.provider.reservations.confirmReservation(donId4, {
              id: ngoA.userId,
              name: 'QA Org ngo_a',
              address: '101 ngo_a Street',
              lat: 19.076,
              lng: 72.8777,
            }),
          ]);
          expect(raceCancel.success).toBe(true);
          const afterRace2 = await freshProvider.donations.findById(donId4);
          expect(afterRace2?.status).toBe('cancelled_by_donor');
          const { count: activeResAfterCancel } = await admin
            .from('reservations')
            .select('*', { count: 'exact', head: true })
            .eq('donation_id', donId4)
            .eq('status', 'active');
          expect(activeResAfterCancel).toBe(0);
          expect(typeof raceConfirm2.success).toBe('boolean');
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
