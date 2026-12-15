-- FoodBridge Phase 10C: Fix Cross-Table RLS Policy Recursion Introduced by Migration 011
-- Migration: 20261215100012_fix_volunteer_rls_recursion.sql
-- Additive migration; never modifies already-applied migrations 001-011.
-- Uses narrow SECURITY DEFINER helpers (SET search_path = '', auth.uid() derived internally)
-- while preserving 011's restriction that cancelled volunteer assignments do not grant post-cancel access.

CREATE OR REPLACE FUNCTION public.volunteer_has_assignment(p_donation_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.volunteer_assignments va
    WHERE va.donation_id = p_donation_id
      AND va.volunteer_id = auth.uid()
      AND va.status IN ('active', 'completed', 'pickup_failed', 'disputed')
  );
$$;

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
