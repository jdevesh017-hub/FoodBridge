-- FoodBridge Phase 9B: Hardened Row-Level Security, Direct-Write Lockdown, and Privacy Isolation
-- Migration: 20261214100002_rls_policies.sql
-- Depends on: 20261214100001_schema.sql

-- ---------------------------------------------------------------------------
-- 1. Security Helper Functions (SET search_path = '' with explicit schemas)
-- ---------------------------------------------------------------------------

-- Checks PostgreSQL execution role directly (cannot be spoofed via user set_config/GUC)
CREATE OR REPLACE FUNCTION public.is_privileged_server_role()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CURRENT_USER IN ('postgres', 'supabase_admin', 'service_role');
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

-- Derives auth.uid() internally so callers cannot probe arbitrary user UUIDs
CREATE OR REPLACE FUNCTION public.is_donation_participant(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = p_donation_id AND d.donor_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.reservations r
      WHERE r.donation_id = p_donation_id AND r.ngo_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.volunteer_assignments va
      WHERE va.donation_id = p_donation_id AND va.volunteer_id = auth.uid()
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_donation_contact_viewer(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = p_donation_id AND d.donor_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.reservations r
      WHERE r.donation_id = p_donation_id AND r.ngo_id = auth.uid() AND r.status IN ('active', 'completed')
    )
    OR EXISTS (
      SELECT 1 FROM public.volunteer_assignments va
      WHERE va.donation_id = p_donation_id AND va.volunteer_id = auth.uid() AND va.status IN ('active', 'completed')
    )
  );
$$;

REVOKE ALL ON FUNCTION public.is_privileged_server_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_privileged_server_role() TO authenticated;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;

REVOKE ALL ON FUNCTION public.is_donation_participant(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_donation_participant(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.is_active_donation_contact_viewer(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_donation_contact_viewer(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Anti-Privilege-Escalation & Demand Integrity Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF public.is_privileged_server_role() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Self-inserted profiles always start unverified until server/admin review
    NEW.verified := FALSE;
    NEW.verified_at := NULL;
    NEW.verified_by := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.email IS DISTINCT FROM OLD.email THEN
      RAISE EXCEPTION 'Forbidden: Account identity fields cannot be modified directly.';
    END IF;
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'Forbidden: Users cannot change their own account role.';
    END IF;
    IF NEW.verified IS DISTINCT FROM OLD.verified
       OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
       OR NEW.verified_by IS DISTINCT FROM OLD.verified_by THEN
      RAISE EXCEPTION 'Forbidden: Users cannot modify their own verification status.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_profile_privileges
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_privilege_columns();

CREATE OR REPLACE FUNCTION public.guard_org_verification_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF public.is_privileged_server_role() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.verified := FALSE;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
      RAISE EXCEPTION 'Forbidden: Organization ownership cannot be reassigned.';
    END IF;
    IF NEW.verified IS DISTINCT FROM OLD.verified THEN
      RAISE EXCEPTION 'Forbidden: Organization verification status is managed server-side.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_donor_org_verified
  BEFORE INSERT OR UPDATE ON public.donor_organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_org_verification_column();

CREATE TRIGGER trg_guard_ngo_org_verified
  BEFORE INSERT OR UPDATE ON public.ngo_organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_org_verification_column();

CREATE OR REPLACE FUNCTION public.guard_demand_request_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF public.is_privileged_server_role() THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR v_profile.role <> 'ngo' OR v_profile.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Forbidden: Only verified NGO accounts may manage food demand requests.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.ngo_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Forbidden: Demand requests must belong to your own NGO account.';
    END IF;
    NEW.origin := 'user_created';
    NEW.fulfilled_kg := 0;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.ngo_id IS DISTINCT FROM OLD.ngo_id OR NEW.origin IS DISTINCT FROM OLD.origin THEN
      RAISE EXCEPTION 'Forbidden: Cannot reassign demand ownership or record origin.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_demand_request_writes
  BEFORE INSERT OR UPDATE ON public.ngo_demand_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_demand_request_writes();

-- ---------------------------------------------------------------------------
-- 3. Revoke Direct Client Mutations on Protected Operational Tables
-- ---------------------------------------------------------------------------

-- Anonymous users have zero table privileges; public totals come solely from get_public_impact_summary().
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

-- Authenticated clients must use hardened SECURITY DEFINER RPCs for donations, safety records,
-- holds, reservations, volunteer assignments, lifecycle events, discrepancies, receipts, and audit logs.
-- Direct PostgREST INSERT/UPDATE/DELETE against these tables is rejected at the SQL privilege level.
REVOKE INSERT, UPDATE, DELETE ON public.donations FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.donation_private_contacts FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.food_safety_assessments FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.food_safety_history FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.reservation_holds FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.reservations FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.volunteer_assignments FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.delivery_lifecycle_events FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.discrepancy_reports FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.delivery_receipts FROM authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM authenticated;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donor_organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ngo_organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donation_private_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_safety_assessments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_safety_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservation_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discrepancy_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ngo_demand_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.donations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.donation_private_contacts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.food_safety_assessments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.reservations FORCE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.discrepancy_reports FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ngo_demand_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. Profiles & Organization Policies
-- ---------------------------------------------------------------------------

CREATE POLICY profiles_select_own
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid());

CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

CREATE POLICY donor_orgs_manage_own
  ON public.donor_organizations FOR ALL
  TO authenticated
  USING (owner_user_id = auth.uid() AND public.current_user_role() = 'donor')
  WITH CHECK (owner_user_id = auth.uid() AND public.current_user_role() = 'donor');

CREATE POLICY ngo_orgs_manage_own
  ON public.ngo_organizations FOR ALL
  TO authenticated
  USING (owner_user_id = auth.uid() AND public.current_user_role() = 'ngo')
  WITH CHECK (owner_user_id = auth.uid() AND public.current_user_role() = 'ngo');

CREATE POLICY volunteer_profiles_manage_own
  ON public.volunteer_profiles FOR ALL
  TO authenticated
  USING (user_id = auth.uid() AND public.current_user_role() = 'volunteer')
  WITH CHECK (user_id = auth.uid() AND public.current_user_role() = 'volunteer');

-- ---------------------------------------------------------------------------
-- 5. Donations, Private Contacts, & Food Safety Read Policies (Writes via RPC)
-- ---------------------------------------------------------------------------

CREATE POLICY donations_select_scoped
  ON public.donations FOR SELECT
  TO authenticated
  USING (
    donor_id = auth.uid()
    OR (
      public.current_user_role() = 'ngo'
      AND (
        status = 'available'
        OR EXISTS (
          SELECT 1 FROM public.reservations r
          WHERE r.donation_id = donations.id AND r.ngo_id = auth.uid()
        )
      )
    )
    OR (
      public.current_user_role() = 'volunteer'
      AND (
        status IN ('reserved', 'volunteer_cancelled')
        OR EXISTS (
          SELECT 1 FROM public.volunteer_assignments va
          WHERE va.donation_id = donations.id AND va.volunteer_id = auth.uid()
        )
      )
    )
  );

-- Private donor contact phone numbers are hidden from browsing NGOs/volunteers until claimed/assigned
CREATE POLICY donation_contacts_select_participants_only
  ON public.donation_private_contacts FOR SELECT
  TO authenticated
  USING (public.is_active_donation_contact_viewer(donation_id));

CREATE POLICY safety_select_scoped
  ON public.food_safety_assessments FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_assessments.donation_id
    )
  );

CREATE POLICY safety_history_select_scoped
  ON public.food_safety_history FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_history.donation_id
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Holds, Reservations, Assignments, Lifecycle Events, Discrepancies, Receipts
-- ---------------------------------------------------------------------------

CREATE POLICY holds_select_own_ngo
  ON public.reservation_holds FOR SELECT
  TO authenticated
  USING (ngo_id = auth.uid() AND public.current_user_role() = 'ngo');

CREATE POLICY reservations_select_scoped
  ON public.reservations FOR SELECT
  TO authenticated
  USING (
    ngo_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = reservations.donation_id AND d.donor_id = auth.uid()
    )
    OR (
      public.current_user_role() = 'volunteer'
      AND (
        EXISTS (
          SELECT 1 FROM public.donations d
          WHERE d.id = reservations.donation_id AND d.status IN ('reserved', 'volunteer_cancelled')
        )
        OR EXISTS (
          SELECT 1 FROM public.volunteer_assignments va
          WHERE va.donation_id = reservations.donation_id AND va.volunteer_id = auth.uid()
        )
      )
    )
  );

CREATE POLICY assignments_select_scoped
  ON public.volunteer_assignments FOR SELECT
  TO authenticated
  USING (
    volunteer_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = volunteer_assignments.donation_id AND d.donor_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.reservations r
      WHERE r.donation_id = volunteer_assignments.donation_id AND r.ngo_id = auth.uid()
    )
  );

CREATE POLICY lifecycle_events_select_scoped
  ON public.delivery_lifecycle_events FOR SELECT
  TO authenticated
  USING (
    public.is_donation_participant(donation_id)
    OR (
      public.current_user_role() = 'ngo'
      AND EXISTS (SELECT 1 FROM public.donations d WHERE d.id = delivery_lifecycle_events.donation_id AND d.status = 'available')
    )
    OR (
      public.current_user_role() = 'volunteer'
      AND EXISTS (SELECT 1 FROM public.donations d WHERE d.id = delivery_lifecycle_events.donation_id AND d.status IN ('reserved', 'volunteer_cancelled'))
    )
  );

CREATE POLICY discrepancies_select_participants
  ON public.discrepancy_reports FOR SELECT
  TO authenticated
  USING (public.is_donation_participant(donation_id));

CREATE POLICY receipts_select_participants
  ON public.delivery_receipts FOR SELECT
  TO authenticated
  USING (
    donor_id = auth.uid()
    OR ngo_id = auth.uid()
    OR volunteer_id = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 7. NGO Demand Requests & Immutable Audit Logs
-- ---------------------------------------------------------------------------

CREATE POLICY demands_manage_own_ngo
  ON public.ngo_demand_requests FOR ALL
  TO authenticated
  USING (ngo_id = auth.uid() AND public.current_user_role() = 'ngo')
  WITH CHECK (ngo_id = auth.uid() AND public.current_user_role() = 'ngo');

CREATE POLICY audit_logs_select_participants
  ON public.audit_logs FOR SELECT
  TO authenticated
  USING (
    actor_id = auth.uid()
    OR (
      entity_type = 'donation'
      AND entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND public.is_donation_participant(entity_id::uuid)
    )
  );
