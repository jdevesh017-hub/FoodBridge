import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BackendConfigurationError,
  BackendOperationError,
  createBackendProvider,
  getSupabasePublicConfig,
  resolveBackendMode,
  SupabaseBackendProvider,
} from '../backend';
import { VALID_LIFECYCLE_TRANSITIONS } from '../services/lifecycleManager';
import { DonationStatus } from '../types';

const liveSupabaseUrl = process.env.SUPABASE_TEST_URL?.trim();
const liveSupabasePublicKey = (
  process.env.SUPABASE_TEST_PUBLISHABLE_KEY || process.env.SUPABASE_TEST_ANON_KEY
)?.trim();
const liveTargetIsNotProd = Boolean(
  liveSupabaseUrl && liveSupabaseUrl !== process.env.VITE_SUPABASE_URL?.trim()
);
const hasLiveSupabaseEnv = Boolean(liveSupabaseUrl && liveSupabasePublicKey && liveTargetIsNotProd);

describe('Phase 9A/9B: Backend Architecture, Official SDK, & Hardened SQL Foundation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Defaults to local_demo mode and supports explicit supabase selection without silent fallback', () => {
    expect(resolveBackendMode({})).toBe('local_demo');
    expect(resolveBackendMode({ VITE_BACKEND_MODE: 'local_demo' })).toBe('local_demo');
    expect(resolveBackendMode({ VITE_BACKEND_MODE: 'supabase' })).toBe('supabase');
    expect(() => resolveBackendMode({ VITE_BACKEND_MODE: 'invalid_backend' })).toThrow(
      BackendConfigurationError
    );

    const localProvider = createBackendProvider({});
    expect(localProvider.mode).toBe('local_demo');

    // Selecting supabase without credentials must fail loudly rather than falling back to localStorage
    expect(() => createBackendProvider({ VITE_BACKEND_MODE: 'supabase' })).toThrow(
      BackendConfigurationError
    );
  });

  it('Supports publishable and legacy anon keys while rejecting secret or service_role keys in VITE_* config', () => {
    expect(() =>
      getSupabasePublicConfig({
        VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'public-anon-jwt-payload',
        VITE_SUPABASE_SERVICE_ROLE_KEY: 'must-never-exist',
      })
    ).toThrow(BackendConfigurationError);

    expect(() =>
      getSupabasePublicConfig({
        VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_leaked_key',
      })
    ).toThrow(BackendConfigurationError);

    expect(() =>
      getSupabasePublicConfig({
        VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
        VITE_SUPABASE_ANON_KEY: 'eyJ_service_role_secret',
      })
    ).toThrow(BackendConfigurationError);

    const publishableConfig = getSupabasePublicConfig({
      VITE_SUPABASE_URL: 'https://exampleproj.supabase.co/',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key',
    });
    expect(publishableConfig.url).toBe('https://exampleproj.supabase.co');
    expect(publishableConfig.anonKey).toBe('sb_publishable_demo_key');

    const legacyAnonConfig = getSupabasePublicConfig({
      VITE_SUPABASE_URL: 'https://exampleproj.supabase.co/',
      VITE_SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy',
    });
    expect(legacyAnonConfig.anonKey).toBe('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.legacy');
  });

  it('Uses official @supabase/supabase-js SDK and propagates BackendOperationError without fallback', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ message: 'permission denied for table donations', code: '42501' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const provider = createBackendProvider({
      VITE_BACKEND_MODE: 'supabase',
      VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key',
    }) as SupabaseBackendProvider;

    expect(provider).toBeInstanceOf(SupabaseBackendProvider);
    await expect(provider.donations.findAll()).rejects.toThrow(BackendOperationError);
    await expect(provider.donations.findAll()).rejects.toThrow(/permission denied/);
    expect(fetchMock).toHaveBeenCalled();

    // Network failure rejects cleanly without silent fallback to localStorage
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(provider.publicImpact.getPublicImpactSummary()).rejects.toThrow(BackendOperationError);
  });

  it('Verifies timestamped SQL migrations enforce search_path="", private contacts, atomic creation, and zero client GUC bypasses', () => {
    const root = process.cwd();
    const configToml = fs.readFileSync(path.join(root, 'supabase/config.toml'), 'utf-8');
    const schemaSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100001_schema.sql'),
      'utf-8'
    );
    const rlsSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100002_rls_policies.sql'),
      'utf-8'
    );
    const rpcSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100003_transactions_rpc.sql'),
      'utf-8'
    );
    const grantsSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100004_grant_role_privileges.sql'),
      'utf-8'
    );
    const colGrantsSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100005_profile_column_update_grants.sql'),
      'utf-8'
    );
    const rlsFixSql = fs.readFileSync(
      path.join(root, 'supabase/migrations/20261214100006_fix_rls_policy_recursion.sql'),
      'utf-8'
    );

    expect(configToml).toContain('enable_confirmations = true');

    // Every TypeScript DonationStatus must appear in PostgreSQL donation_status enum
    const allStatuses = Object.keys(VALID_LIFECYCLE_TRANSITIONS) as DonationStatus[];
    expect(allStatuses).toHaveLength(15);
    for (const status of allStatuses) {
      expect(schemaSql).toContain(`'${status}'`);
    }

    // Core tables including isolated donation_private_contacts must exist and enable RLS
    const requiredTables = [
      'profiles',
      'donor_organizations',
      'ngo_organizations',
      'volunteer_profiles',
      'donations',
      'donation_private_contacts',
      'food_safety_assessments',
      'food_safety_history',
      'reservation_holds',
      'reservations',
      'volunteer_assignments',
      'delivery_lifecycle_events',
      'discrepancy_reports',
      'delivery_receipts',
      'ngo_demand_requests',
      'audit_logs',
    ];
    for (const tbl of requiredTables) {
      expect(schemaSql).toContain(`CREATE TABLE IF NOT EXISTS public.${tbl}`);
      expect(rlsSql).toContain(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    }

    // Direct client mutations revoked on protected operational tables; no client-settable GUC bypass
    expect(rlsSql).not.toContain('foodbridge.rpc_context');
    expect(rlsSql).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon');
    expect(rlsSql).toContain('REVOKE INSERT, UPDATE, DELETE ON public.donations FROM authenticated');
    expect(rlsSql).toContain('REVOKE INSERT, UPDATE, DELETE ON public.delivery_receipts FROM authenticated');
    expect(rlsSql).toContain('is_privileged_server_role');
    expect(rlsSql).toContain('guard_profile_privilege_columns');

    // Every SECURITY DEFINER function uses SET search_path = ''
    expect(rlsSql).not.toMatch(/SET search_path\s*=\s*public/i);
    expect(rpcSql).not.toMatch(/SET search_path\s*=\s*public/i);
    expect(rlsSql).toContain("SET search_path = ''");
    expect(rpcSql).toContain("SET search_path = ''");

    // Atomic donation creation, mandatory pickup temperature, email confirmation trigger, and receipt uniqueness
    expect(schemaSql).toContain('uq_active_reservation_per_donation');
    expect(schemaSql).toContain('uq_active_assignment_per_donation');
    expect(schemaSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.delivery_receipts[\s\S]*donation_id UUID NOT NULL UNIQUE/);
    expect(rpcSql).toContain('create_donation_with_safety');
    expect(rpcSql).toContain('update_donation_with_safety');
    expect(rpcSql).toContain('cancel_donation_by_donor');
    expect(rpcSql).toContain('handle_confirmed_auth_user');
    expect(rpcSql).toContain('require_verified_role_profile');
    expect(rpcSql).toContain('get_donation_contact_info');
    expect(rpcSql).toContain("IF v_safety.storage_condition IN ('hot_held', 'refrigerated', 'frozen') AND p_pickup_temp_celsius IS NULL");
    expect(grantsSql).toContain('GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role');
    expect(grantsSql).toContain('GRANT SELECT, UPDATE ON public.profiles TO authenticated');
    expect(colGrantsSql).toContain('REVOKE UPDATE ON public.profiles FROM authenticated');
    expect(colGrantsSql).toContain('GRANT UPDATE (full_name, phone, address, lat, lng) ON public.profiles TO authenticated');
    expect(rlsFixSql).toContain('public.ngo_has_reservation');
    expect(rlsFixSql).toContain("SET search_path = ''");
  });

  describe.skipIf(!hasLiveSupabaseEnv)('Live Supabase Public Connectivity Check (opt-in via env)', () => {
    it(
      'Connects to live Supabase get_public_impact_summary and blocks anonymous profile reads',
      async () => {
        vi.restoreAllMocks();
        console.info('[Phase 9A Live Check] Initializing Supabase provider (non-production target verified)');

        const provider = createBackendProvider({
          VITE_BACKEND_MODE: 'supabase',
          VITE_SUPABASE_URL: liveSupabaseUrl,
          VITE_SUPABASE_ANON_KEY: liveSupabasePublicKey,
        });

        let summary;
        try {
          summary = await provider.publicImpact.getPublicImpactSummary();
        } catch (err) {
          // Retry once strictly on transient Node fetch/TLS socket failures during parallel test startup
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('fetch failed')) {
            console.info('[Phase 9A Live Check] Transient fetch retry...');
            summary = await provider.publicImpact.getPublicImpactSummary();
          } else {
            throw err;
          }
        }

        console.info('[Phase 9A Live Check] get_public_impact_summary succeeded');
        expect(typeof summary.completedRescuesCount).toBe('number');
        await expect(provider.users.findById('00000000-0000-0000-0000-000000000000')).rejects.toThrow(
          BackendOperationError
        );
      },
      30_000
    );
  });
});
