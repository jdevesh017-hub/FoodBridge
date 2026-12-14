-- FoodBridge Phase 9B: Break Cross-Table RLS Policy Recursion on Donations / Reservations / Assignments
-- Migration: 20261214100006_fix_rls_policy_recursion.sql
-- Reason: donations_select_scoped referenced reservations & volunteer_assignments while their
-- SELECT policies referenced donations, causing PostgreSQL 42P17 infinite recursion.
-- Uses narrow SECURITY DEFINER helpers (SET search_path = '', auth.uid() derived internally).

CREATE OR REPLACE FUNCTION public.is_donation_donor(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.donations d
    WHERE d.id = p_donation_id AND d.donor_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_donation_volunteer_discoverable(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.donations d
    WHERE d.id = p_donation_id AND d.status IN ('reserved', 'volunteer_cancelled')
  );
$$;

CREATE OR REPLACE FUNCTION public.ngo_has_reservation(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.donation_id = p_donation_id AND r.ngo_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.volunteer_has_assignment(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.volunteer_assignments va
    WHERE va.donation_id = p_donation_id AND va.volunteer_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_donation_donor(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_donation_donor(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.is_donation_volunteer_discoverable(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_donation_volunteer_discoverable(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.ngo_has_reservation(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ngo_has_reservation(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.volunteer_has_assignment(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.volunteer_has_assignment(UUID) TO authenticated;

DROP POLICY IF EXISTS donations_select_scoped ON public.donations;
CREATE POLICY donations_select_scoped
  ON public.donations FOR SELECT
  TO authenticated
  USING (
    donor_id = auth.uid()
    OR (
      public.current_user_role() = 'ngo'
      AND (
        status = 'available'
        OR public.ngo_has_reservation(id)
      )
    )
    OR (
      public.current_user_role() = 'volunteer'
      AND (
        status IN ('reserved', 'volunteer_cancelled')
        OR public.volunteer_has_assignment(id)
      )
    )
  );

DROP POLICY IF EXISTS reservations_select_scoped ON public.reservations;
CREATE POLICY reservations_select_scoped
  ON public.reservations FOR SELECT
  TO authenticated
  USING (
    ngo_id = auth.uid()
    OR public.is_donation_donor(donation_id)
    OR (
      public.current_user_role() = 'volunteer'
      AND (
        public.is_donation_volunteer_discoverable(donation_id)
        OR public.volunteer_has_assignment(donation_id)
      )
    )
  );

DROP POLICY IF EXISTS assignments_select_scoped ON public.volunteer_assignments;
CREATE POLICY assignments_select_scoped
  ON public.volunteer_assignments FOR SELECT
  TO authenticated
  USING (
    volunteer_id = auth.uid()
    OR public.is_donation_donor(donation_id)
    OR public.ngo_has_reservation(donation_id)
  );
