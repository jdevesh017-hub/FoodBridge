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

const liveSupabaseUrl = process.env.SUPABASE_TEST_URL;
const liveSupabaseAnonKey = process.env.SUPABASE_TEST_ANON_KEY;
const hasLiveSupabaseEnv = Boolean(liveSupabaseUrl && liveSupabaseAnonKey);

describe('Phase 9A: Backend Architecture, Dual-Mode Provider & SQL Foundation', () => {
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

  it('Uses apikey without non-JWT Bearer header for sb_publishable_* keys when unauthenticated', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ completedRescuesCount: 0 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const provider = createBackendProvider({
      VITE_BACKEND_MODE: 'supabase',
      VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_demo_key',
    }) as SupabaseBackendProvider;

    await provider.publicImpact.getPublicImpactSummary();
    const firstCallInit = fetchMock.mock.calls[0][1] as RequestInit;
    const firstHeaders = firstCallInit.headers as Record<string, string>;
    expect(firstHeaders.apikey).toBe('sb_publishable_demo_key');
    expect(firstHeaders.Authorization).toBeUndefined();

    // Once user JWT accessToken is set, Authorization Bearer is included
    provider.setAccessToken('user.jwt.token');
    await provider.publicImpact.getPublicImpactSummary();
    const secondCallInit = fetchMock.mock.calls[1][1] as RequestInit;
    const secondHeaders = secondCallInit.headers as Record<string, string>;
    expect(secondHeaders.Authorization).toBe('Bearer user.jwt.token');
  });

  it('Propagates explicit BackendOperationError on Supabase failure and never falls back to localStorage', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ message: 'permission denied for table donations', code: '42501' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const provider = createBackendProvider({
      VITE_BACKEND_MODE: 'supabase',
      VITE_SUPABASE_URL: 'https://exampleproj.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_demo_anon_key',
    });

    expect(provider).toBeInstanceOf(SupabaseBackendProvider);
    await expect(provider.donations.findAll()).rejects.toThrow(BackendOperationError);
    await expect(provider.donations.findAll()).rejects.toThrow(/permission denied/);
    expect(fetchMock).toHaveBeenCalled();

    // Network failure also rejects cleanly without silent fallback
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(provider.publicImpact.getPublicImpactSummary()).rejects.toThrow(BackendOperationError);
  });

  it('Verifies SQL migrations preserve all 15 lifecycle states, RLS coverage, and anti-duplication constraints', () => {
    const root = process.cwd();
    const schemaSql = fs.readFileSync(path.join(root, 'supabase/migrations/001_schema.sql'), 'utf-8');
    const rlsSql = fs.readFileSync(path.join(root, 'supabase/migrations/002_rls_policies.sql'), 'utf-8');
    const rpcSql = fs.readFileSync(path.join(root, 'supabase/migrations/003_transactions_rpc.sql'), 'utf-8');

    // Every TypeScript DonationStatus must appear in the PostgreSQL donation_status enum
    const allStatuses = Object.keys(VALID_LIFECYCLE_TRANSITIONS) as DonationStatus[];
    expect(allStatuses).toHaveLength(15);
    for (const status of allStatuses) {
      expect(schemaSql).toContain(`'${status}'`);
    }

    // Core normalized tables must exist and enable Row-Level Security
    const requiredTables = [
      'profiles',
      'donor_organizations',
      'ngo_organizations',
      'volunteer_profiles',
      'donations',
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

    // Privilege escalation, direct-write guards, atomic row locking, single-active partial indexes, and unique receipt constraints
    expect(rlsSql).toContain('guard_profile_privilege_columns');
    expect(rlsSql).toContain('guard_donation_direct_writes');
    expect(rlsSql).toContain('guard_safety_assessment_writes');
    expect(rlsSql).toContain('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon');
    expect(schemaSql).toContain('uq_active_reservation_per_donation');
    expect(schemaSql).toContain('uq_active_assignment_per_donation');
    expect(schemaSql).toMatch(/CREATE TABLE IF NOT EXISTS public\.delivery_receipts[\s\S]*donation_id UUID NOT NULL UNIQUE/);
    expect(rpcSql).toContain('FOR UPDATE');
    expect(rpcSql).toContain('Food safety assessment is missing');
    expect(rpcSql).toContain('confirm_ngo_receipt');
    expect(rpcSql).toContain('accept_volunteer_assignment');
    expect(rpcSql).toContain('acquire_reservation_lock');
    expect(rpcSql).toContain('get_public_impact_summary');
  });

  describe.skipIf(!hasLiveSupabaseEnv)('Live Supabase Database Connectivity & RLS (opt-in via env)', () => {
    it('Connects to live Supabase RPC get_public_impact_summary and blocks anonymous profile reads', async () => {
      const provider = createBackendProvider({
        VITE_BACKEND_MODE: 'supabase',
        VITE_SUPABASE_URL: liveSupabaseUrl,
        VITE_SUPABASE_ANON_KEY: liveSupabaseAnonKey,
      });

      const summary = await provider.publicImpact.getPublicImpactSummary();
      expect(typeof summary.completedRescuesCount).toBe('number');

      await expect(provider.users.findById('00000000-0000-0000-0000-000000000000')).rejects.toThrow(
        BackendOperationError
      );
    });
  });
});
