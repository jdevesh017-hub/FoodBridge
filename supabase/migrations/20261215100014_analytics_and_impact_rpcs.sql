-- FoodBridge Phase 10D: Authoritative Platform & Account Impact RPCs and Analytics Indexes
-- Migration: 20261215100014_analytics_and_impact_rpcs.sql
-- Additive migration; never modifies already-applied migrations 001-013.

-- ---------------------------------------------------------------------------
-- 1. Harden Public Platform Impact Summary (Consistent Aggregate Rounding & Dispute Exclusion)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_public_impact_summary()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_total_kg NUMERIC := 0;
  v_rescues INTEGER := 0;
  v_donors INTEGER := 0;
  v_ngos INTEGER := 0;
  v_volunteers INTEGER := 0;
BEGIN
  SELECT
    COALESCE(SUM(dr.delivered_kg), 0),
    COUNT(DISTINCT dr.donation_id)::INTEGER,
    COUNT(DISTINCT dr.donor_id)::INTEGER,
    COUNT(DISTINCT dr.ngo_id)::INTEGER,
    COUNT(DISTINCT dr.volunteer_id) FILTER (WHERE dr.volunteer_id IS NOT NULL)::INTEGER
  INTO
    v_total_kg,
    v_rescues,
    v_donors,
    v_ngos,
    v_volunteers
  FROM public.delivery_receipts dr
  JOIN public.donations d ON d.id = dr.donation_id
  WHERE dr.is_demo_data = FALSE
    AND d.origin = 'user_created'
    AND d.status = 'delivered'
    AND dr.delivered_kg > 0
    AND NOT EXISTS (
      SELECT 1
      FROM public.discrepancy_reports disc
      WHERE disc.donation_id = dr.donation_id
        AND disc.resolution_status = 'open'
    );

  RETURN jsonb_build_object(
    'totalSurplusKgDiverted', pg_catalog.round(v_total_kg::NUMERIC, 2),
    'totalMealsRedistributed', CASE WHEN v_total_kg > 0 THEN pg_catalog.round(v_total_kg / 0.35)::INTEGER ELSE 0 END,
    'co2EquivalentPreventedKg', pg_catalog.round((v_total_kg * 2.5)::NUMERIC, 2),
    'completedRescuesCount', v_rescues,
    'participatingDonorsCount', v_donors,
    'participatingNgosCount', v_ngos,
    'activeVolunteersCount', v_volunteers
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_impact_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_impact_summary() TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Authenticated Account-Scoped Impact Contribution RPC (Donor / NGO / Volunteer)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_impact_summary()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_org_name TEXT;
  v_total_kg NUMERIC := 0;
  v_demo_kg NUMERIC := 0;
  v_live_kg NUMERIC := 0;
  v_total_count INTEGER := 0;
  v_demo_count INTEGER := 0;
  v_live_count INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to read account contribution summary.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND OR v_profile.role NOT IN ('donor', 'ngo', 'volunteer') THEN
    RETURN NULL;
  END IF;

  IF v_profile.role = 'donor' THEN
    SELECT dorg.organization_name INTO v_org_name
    FROM public.donor_organizations dorg
    WHERE dorg.owner_user_id = v_uid;
  ELSIF v_profile.role = 'ngo' THEN
    SELECT norg.organization_name INTO v_org_name
    FROM public.ngo_organizations norg
    WHERE norg.owner_user_id = v_uid;
  END IF;
  v_org_name := COALESCE(NULLIF(trim(COALESCE(v_org_name, '')), ''), v_profile.full_name);

  SELECT
    COALESCE(SUM(dr.delivered_kg), 0),
    COALESCE(SUM(dr.delivered_kg) FILTER (WHERE dr.is_demo_data = TRUE), 0),
    COALESCE(SUM(dr.delivered_kg) FILTER (WHERE dr.is_demo_data = FALSE), 0),
    COUNT(DISTINCT dr.donation_id)::INTEGER,
    COUNT(DISTINCT dr.donation_id) FILTER (WHERE dr.is_demo_data = TRUE)::INTEGER,
    COUNT(DISTINCT dr.donation_id) FILTER (WHERE dr.is_demo_data = FALSE)::INTEGER
  INTO
    v_total_kg,
    v_demo_kg,
    v_live_kg,
    v_total_count,
    v_demo_count,
    v_live_count
  FROM public.delivery_receipts dr
  JOIN public.donations d ON d.id = dr.donation_id
  WHERE d.status = 'delivered'
    AND dr.delivered_kg > 0
    AND NOT EXISTS (
      SELECT 1
      FROM public.discrepancy_reports disc
      WHERE disc.donation_id = dr.donation_id
        AND disc.resolution_status = 'open'
    )
    AND (
      (v_profile.role = 'donor' AND dr.donor_id = v_uid)
      OR (v_profile.role = 'ngo' AND dr.ngo_id = v_uid)
      OR (v_profile.role = 'volunteer' AND dr.volunteer_id = v_uid)
    );

  RETURN jsonb_build_object(
    'organizationOrUserName', v_org_name,
    'role', v_profile.role::TEXT,
    'totalKg', pg_catalog.round(v_total_kg::NUMERIC, 2),
    'demoKg', pg_catalog.round(v_demo_kg::NUMERIC, 2),
    'liveKg', pg_catalog.round(v_live_kg::NUMERIC, 2),
    'estimatedMeals', CASE WHEN v_total_kg > 0 THEN pg_catalog.round(v_total_kg / 0.35)::INTEGER ELSE 0 END,
    'estimatedCo2eKg', pg_catalog.round((v_total_kg * 2.5)::NUMERIC, 2),
    'completedDeliveriesCount', v_total_count,
    'demoDeliveriesCount', v_demo_count,
    'liveDeliveriesCount', v_live_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_impact_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_impact_summary() TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Analytics & History Performance Indexes
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_donations_donor_created
  ON public.donations (donor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_receipts_donor_delivered
  ON public.delivery_receipts (donor_id, delivered_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_receipts_ngo_delivered
  ON public.delivery_receipts (ngo_id, delivered_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_receipts_volunteer_delivered
  ON public.delivery_receipts (volunteer_id, delivered_at DESC);
