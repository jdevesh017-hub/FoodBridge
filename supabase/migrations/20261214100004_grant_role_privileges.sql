-- FoodBridge Phase 9B: Explicit Schema, Table, Sequence, and Privileged-Role Grants
-- Migration: 20261214100004_grant_role_privileges.sql
-- Reason: Tables created via Supabase CLI login roles do not inherit postgres Dashboard
-- default privileges automatically. Grants minimal required privileges to authenticated
-- and full administrative privileges to service_role while keeping anon locked down.

-- 1. Schema & Sequence Usage
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- 2. Full Backend / Admin Privileges for service_role (RLS bypassed via BYPASSRLS)
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO service_role;

-- 3. Keep anon strictly locked down (reads public aggregates solely via get_public_impact_summary)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

-- 4. Minimal Least-Privilege Grants for authenticated (enforced alongside RLS & triggers)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;

-- Read-only operational tables for authenticated users (all writes must go through SECURITY DEFINER RPCs)
GRANT SELECT ON
  public.donations,
  public.donation_private_contacts,
  public.food_safety_assessments,
  public.food_safety_history,
  public.reservation_holds,
  public.reservations,
  public.volunteer_assignments,
  public.delivery_lifecycle_events,
  public.discrepancy_reports,
  public.delivery_receipts,
  public.audit_logs
TO authenticated;

-- User profile & role-specific organization tables (guarded by anti-escalation triggers)
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE ON
  public.donor_organizations,
  public.ngo_organizations,
  public.volunteer_profiles
TO authenticated;

-- NGO category demand requests (guarded by RLS demands_manage_own_ngo & guard_demand_request_writes)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ngo_demand_requests TO authenticated;

-- 5. Recognize CLI migration-owner role membership in is_privileged_server_role()
-- Allows SECURITY DEFINER functions owned by the CLI migration role (a member of postgres)
-- as well as service_role/postgres to satisfy trigger guards without client-settable GUCs.
CREATE OR REPLACE FUNCTION public.is_privileged_server_role()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CURRENT_USER IN ('postgres', 'supabase_admin', 'service_role')
      OR pg_catalog.pg_has_role(CURRENT_USER, 'postgres', 'MEMBER');
$$;
