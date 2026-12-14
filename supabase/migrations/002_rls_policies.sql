-- FoodBridge Phase 9A: Row-Level Security (RLS), Privilege Protection, and Privacy Isolation
-- Depends on: 001_schema.sql

-- ---------------------------------------------------------------------------
-- 1. Security Helper Functions (SECURITY DEFINER to avoid RLS recursion)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS public.user_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_service_role()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role';
$$;

CREATE OR REPLACE FUNCTION public.is_donation_participant(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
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

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;

REVOKE ALL ON FUNCTION public.is_donation_participant(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_donation_participant(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Anti-Privilege-Escalation Triggers (Users cannot self-promote or self-verify)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF public.is_service_role() OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Newly self-registered users are always unverified until server/admin review
    NEW.verified := FALSE;
    NEW.verified_at := NULL;
    NEW.verified_by := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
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
SET search_path = public
AS $$
BEGIN
  IF public.is_service_role() OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.verified := FALSE;
  ELSIF TG_OP = 'UPDATE' AND NEW.verified IS DISTINCT FROM OLD.verified THEN
    RAISE EXCEPTION 'Forbidden: Organization verification status is managed server-side.';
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

-- ---------------------------------------------------------------------------
-- 3. Lock Down Anonymous Access & Enable RLS on Every Table
-- ---------------------------------------------------------------------------

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donor_organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ngo_organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.volunteer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.donations ENABLE ROW LEVEL SECURITY;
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

-- Force RLS even for table owners in non-superuser contexts (service_role bypasses RLS in Supabase)
ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE public.donations FORCE ROW LEVEL SECURITY;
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

CREATE POLICY profiles_insert_own
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (id = auth.uid() AND verified = FALSE);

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
-- 5. Donations & Food Safety Policies
-- ---------------------------------------------------------------------------

-- Donors see their own donations.
-- NGOs see eligible available donations + donations they reserved/completed.
-- Volunteers see unassigned reserved/reopened tasks + tasks they accepted/completed.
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

-- Only donor accounts can create donations under their own donor_id, starting as 'available'
CREATE POLICY donations_insert_donor_only
  ON public.donations FOR INSERT
  TO authenticated
  WITH CHECK (
    donor_id = auth.uid()
    AND public.current_user_role() = 'donor'
    AND status = 'available'
  );

-- Donors may edit/cancel ONLY their own unreserved 'available' donations directly;
-- all cross-role transitions must run through transactional SECURITY DEFINER RPCs.
CREATE POLICY donations_update_donor_available_only
  ON public.donations FOR UPDATE
  TO authenticated
  USING (
    donor_id = auth.uid()
    AND public.current_user_role() = 'donor'
    AND status = 'available'
  )
  WITH CHECK (
    donor_id = auth.uid()
    AND public.current_user_role() = 'donor'
    AND status IN ('available', 'cancelled_by_donor')
  );

-- Safety assessments follow donation visibility; donor can write initial/available updates
CREATE POLICY safety_select_scoped
  ON public.food_safety_assessments FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_assessments.donation_id
    )
  );

CREATE POLICY safety_insert_donor_only
  ON public.food_safety_assessments FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_assessments.donation_id
        AND d.donor_id = auth.uid()
        AND d.status = 'available'
    )
  );

CREATE POLICY safety_update_donor_available
  ON public.food_safety_assessments FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_assessments.donation_id
        AND d.donor_id = auth.uid()
        AND d.status = 'available'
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

CREATE POLICY safety_history_insert_donor_only
  ON public.food_safety_history FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.donations d
      WHERE d.id = food_safety_history.donation_id
        AND d.donor_id = auth.uid()
        AND d.status = 'available'
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Holds, Reservations, Assignments, Lifecycle Events (RPC-Governed Writes)
-- ---------------------------------------------------------------------------

-- NGOs can inspect their own active hold; locking is executed atomically via RPC
CREATE POLICY holds_select_own_ngo
  ON public.reservation_holds FOR SELECT
  TO authenticated
  USING (ngo_id = auth.uid() AND public.current_user_role() = 'ngo');

-- Reservations readable by the reserving NGO, the listing donor, or eligible/assigned volunteers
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

-- Assignments readable by the assigned volunteer, listing donor, or reserving NGO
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

-- Timeline lifecycle events readable by authorized participants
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

-- Discrepancies readable only by participants; written solely by report_delivery_discrepancy RPC
CREATE POLICY discrepancies_select_participants
  ON public.discrepancy_reports FOR SELECT
  TO authenticated
  USING (public.is_donation_participant(donation_id));

-- Delivery receipts readable only by donor, recipient NGO, or volunteer; written solely by confirm_ngo_receipt RPC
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

-- NGOs manage strictly their own organization's food requests
CREATE POLICY demands_manage_own_ngo
  ON public.ngo_demand_requests FOR ALL
  TO authenticated
  USING (ngo_id = auth.uid() AND public.current_user_role() = 'ngo')
  WITH CHECK (ngo_id = auth.uid() AND public.current_user_role() = 'ngo');

-- Audit logs readable only by actors or donation participants; inserts occur via SECURITY DEFINER RPCs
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

-- ---------------------------------------------------------------------------
-- 8. Direct-Write Guards Preventing Lifecycle or Safety Bypass
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_donation_direct_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF public.is_service_role()
     OR COALESCE(current_setting('foodbridge.rpc_context', true), '') = '1'
     OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.origin := 'user_created';
    NEW.status := 'available';
    NEW.pickup_confirmed_kg := NULL;
    NEW.delivered_kg := NULL;
    NEW.discrepancy_kg := NULL;
    IF NEW.pickup_window_end <= NOW() THEN
      RAISE EXCEPTION 'Pickup deadline cannot be in the past.';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.donor_id IS DISTINCT FROM OLD.donor_id
       OR NEW.origin IS DISTINCT FROM OLD.origin
       OR NEW.pickup_confirmed_kg IS DISTINCT FROM OLD.pickup_confirmed_kg
       OR NEW.delivered_kg IS DISTINCT FROM OLD.delivered_kg
       OR NEW.discrepancy_kg IS DISTINCT FROM OLD.discrepancy_kg THEN
      RAISE EXCEPTION 'Forbidden: Delivery weights, origin, and ownership cannot be modified directly.';
    END IF;

    IF OLD.status <> 'available'
       OR EXISTS (SELECT 1 FROM public.reservations r WHERE r.donation_id = OLD.id AND r.status = 'active') THEN
      RAISE EXCEPTION 'Forbidden: Reserved or in-flight donations cannot be edited directly.';
    END IF;

    IF NEW.status NOT IN ('available', 'cancelled_by_donor') THEN
      RAISE EXCEPTION 'Forbidden: Direct updates may only keep available status or cancel an available listing.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_donation_direct_writes
  BEFORE INSERT OR UPDATE ON public.donations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_donation_direct_writes();

CREATE OR REPLACE FUNCTION public.guard_safety_assessment_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_pickup_end TIMESTAMPTZ;
BEGIN
  IF public.is_service_role()
     OR COALESCE(current_setting('foodbridge.rpc_context', true), '') = '1'
     OR auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT pickup_window_end INTO v_pickup_end FROM public.donations WHERE id = NEW.donation_id;
  IF v_pickup_end IS NOT NULL AND NEW.assessment_outcome <> 'REJECTED' AND v_pickup_end > NEW.safe_consume_until THEN
    RAISE EXCEPTION 'Pickup deadline exceeds the calculated safe holding window.';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_safety_assessment_writes
  BEFORE INSERT OR UPDATE ON public.food_safety_assessments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_safety_assessment_writes();
