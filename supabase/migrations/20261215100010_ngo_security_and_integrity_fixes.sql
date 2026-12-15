-- FoodBridge Phase 10B: Post-Audit Security, Contact Privacy, Demand Idempotency & Receipt Tolerance Hardening
-- Migration: 20261215100010_ngo_security_and_integrity_fixes.sql
-- Additive migration; never modifies already-applied migrations 001-009.

-- ---------------------------------------------------------------------------
-- 1. Demand Request Server Integrity, Idempotency & Direct-Delete Lockdown
-- ---------------------------------------------------------------------------

ALTER TABLE public.ngo_demand_requests
  ADD COLUMN IF NOT EXISTS client_request_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ngo_demand_client_request
  ON public.ngo_demand_requests (ngo_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

REVOKE DELETE ON public.ngo_demand_requests FROM authenticated;

CREATE OR REPLACE FUNCTION public.guard_demand_request_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
BEGIN
  IF public.is_privileged_server_role() THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR v_profile.role <> 'ngo' OR v_profile.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Forbidden: Only verified NGO accounts may manage food demand requests.';
  END IF;

  SELECT * INTO v_ngo FROM public.ngo_organizations WHERE owner_user_id = auth.uid();
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required to manage food requests.';
  END IF;

  IF NEW.requested_daily_kg IS NULL OR NEW.requested_daily_kg <= 0 OR NEW.requested_daily_kg > 1000 THEN
    RAISE EXCEPTION 'Requested daily quantity must be between 0.01 and 1000 kg.';
  END IF;

  IF NEW.servings_target IS NULL OR NEW.servings_target < 0 THEN
    RAISE EXCEPTION 'Estimated servings target must be zero or greater.';
  END IF;

  IF NEW.required_by_date IS NULL THEN
    RAISE EXCEPTION 'Required by date is mandatory.';
  END IF;

  IF (TG_OP = 'INSERT' OR NEW.required_by_date IS DISTINCT FROM OLD.required_by_date)
     AND NEW.required_by_date < (pg_catalog.now() - INTERVAL '1 day') THEN
    RAISE EXCEPTION 'Required by date cannot be in the past.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.ngo_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Forbidden: Demand requests must belong to your own NGO account.';
    END IF;
    NEW.ngo_name_snapshot := v_ngo.organization_name;
    NEW.origin := 'user_created';
    NEW.status := 'active';
    NEW.fulfilled_kg := 0;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.ngo_id IS DISTINCT FROM OLD.ngo_id OR NEW.origin IS DISTINCT FROM OLD.origin THEN
      RAISE EXCEPTION 'Forbidden: Cannot reassign demand ownership or record origin.';
    END IF;
    IF NEW.fulfilled_kg IS DISTINCT FROM OLD.fulfilled_kg THEN
      RAISE EXCEPTION 'Forbidden: Fulfilled quantities are managed server-side.';
    END IF;
    IF NEW.client_request_id IS DISTINCT FROM OLD.client_request_id THEN
      RAISE EXCEPTION 'Forbidden: client_request_id cannot be modified after creation.';
    END IF;
    IF OLD.status IN ('cancelled', 'fulfilled', 'expired') THEN
      RAISE EXCEPTION 'Cancelled, fulfilled, or expired food requests cannot be modified.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'Forbidden: Server-managed demand fulfilment statuses cannot be changed directly.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_ngo_demand_request(
  p_category public.food_category,
  p_requested_daily_kg NUMERIC,
  p_servings_target INTEGER,
  p_required_by_date TIMESTAMPTZ,
  p_urgency public.demand_urgency,
  p_notes TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_existing public.ngo_demand_requests%ROWTYPE;
  v_created public.ngo_demand_requests%ROWTYPE;
  v_req_key TEXT := NULLIF(trim(COALESCE(p_client_request_id, '')), '');
  v_notes TEXT := COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), 'Daily meal service requirement');
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  SELECT * INTO v_ngo FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required to manage food requests.';
  END IF;

  IF p_requested_daily_kg IS NULL OR p_requested_daily_kg <= 0 OR p_requested_daily_kg > 1000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Requested daily quantity must be between 0.01 and 1000 kg.');
  END IF;

  IF p_servings_target IS NULL OR p_servings_target < 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Estimated servings target must be zero or greater.');
  END IF;

  IF p_required_by_date IS NULL OR p_required_by_date < (pg_catalog.now() - INTERVAL '1 day') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Required by date cannot be in the past.');
  END IF;

  IF v_req_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_profile.id::TEXT || ':' || v_req_key));

    SELECT * INTO v_existing
    FROM public.ngo_demand_requests d
    WHERE d.ngo_id = v_profile.id AND d.client_request_id = v_req_key;

    IF FOUND THEN
      IF v_existing.category <> p_category
         OR v_existing.requested_daily_kg <> p_requested_daily_kg
         OR v_existing.urgency <> p_urgency THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'Conflicting demand request payload reused an existing request ID.'
        );
      END IF;
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'demand', to_jsonb(v_existing)
      );
    END IF;
  END IF;

  INSERT INTO public.ngo_demand_requests (
    origin,
    ngo_id,
    ngo_name_snapshot,
    category,
    requested_daily_kg,
    servings_target,
    required_by_date,
    urgency,
    status,
    fulfilled_kg,
    notes,
    client_request_id
  )
  VALUES (
    'user_created',
    v_profile.id,
    v_ngo.organization_name,
    p_category,
    p_requested_daily_kg,
    p_servings_target,
    p_required_by_date,
    p_urgency,
    'active',
    0,
    v_notes,
    v_req_key
  )
  RETURNING * INTO v_created;

  RETURN jsonb_build_object(
    'success', true,
    'idempotent_replay', false,
    'demand', to_jsonb(v_created)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_ngo_demand_request(public.food_category, NUMERIC, INTEGER, TIMESTAMPTZ, public.demand_urgency, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_ngo_demand_request(public.food_category, NUMERIC, INTEGER, TIMESTAMPTZ, public.demand_urgency, TEXT, TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Contact & Participant Privacy Hardening (Released NGOs / Cancelled Volunteers)
-- ---------------------------------------------------------------------------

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
      WHERE r.donation_id = p_donation_id
        AND r.ngo_id = auth.uid()
        AND r.status IN ('active', 'completed')
    )
    OR EXISTS (
      SELECT 1 FROM public.volunteer_assignments va
      WHERE va.donation_id = p_donation_id
        AND va.volunteer_id = auth.uid()
        AND va.status IN ('active', 'completed', 'disputed')
    )
  );
$$;

DROP POLICY IF EXISTS assignments_select_scoped ON public.volunteer_assignments;
CREATE POLICY assignments_select_scoped
  ON public.volunteer_assignments FOR SELECT
  TO authenticated
  USING (
    volunteer_id = auth.uid()
    OR (
      status IN ('active', 'completed', 'disputed')
      AND (
        EXISTS (
          SELECT 1 FROM public.donations d
          WHERE d.id = volunteer_assignments.donation_id AND d.donor_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1 FROM public.reservations r
          WHERE r.donation_id = volunteer_assignments.donation_id
            AND r.ngo_id = auth.uid()
            AND r.status IN ('active', 'completed')
        )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. Reservation Concurrency, Donor Verification Gate, Idempotency & Revoked-Verification Recovery
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.acquire_reservation_lock(
  p_donation_id UUID,
  p_lease_seconds INTEGER DEFAULT 90
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_donor_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_hold public.reservation_holds%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_expires TIMESTAMPTZ;
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 300);
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  SELECT * INTO v_ngo FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required for this action.';
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Donation is no longer available (status: %s).', v_donation.status));
  END IF;

  SELECT COALESCE(p.verified, FALSE) INTO v_donor_verified FROM public.profiles p WHERE p.id = v_donation.donor_id;
  SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_donation.donor_id;
  IF NOT v_donor_verified OR NOT v_donor_org_verified THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor organization is currently awaiting verification review.');
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: This batch did not pass food safety screening.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Calculated holding deadline has expired.');
  END IF;

  SELECT * INTO v_hold FROM public.reservation_holds rh WHERE rh.donation_id = p_donation_id FOR UPDATE;
  IF FOUND AND v_hold.lock_expires_at > v_now AND v_hold.ngo_id <> v_profile.id THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', pg_catalog.format(
        'Another community organization is currently reviewing this donation (hold expires in %ss).',
        CEIL(EXTRACT(EPOCH FROM (v_hold.lock_expires_at - v_now)))::INT
      )
    );
  END IF;

  v_expires := v_now + pg_catalog.make_interval(secs => v_ttl);

  INSERT INTO public.reservation_holds (donation_id, ngo_id, locked_at, lock_expires_at)
  VALUES (p_donation_id, v_profile.id, v_now, v_expires)
  ON CONFLICT (donation_id)
  DO UPDATE SET ngo_id = EXCLUDED.ngo_id, locked_at = EXCLUDED.locked_at, lock_expires_at = EXCLUDED.lock_expires_at;

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_ngo.organization_name,
    'ngo',
    'reservation_locked',
    jsonb_build_object('leaseSeconds', v_ttl, 'expiresAt', v_expires),
    pg_catalog.format('Atomic reservation lease held for %ss', v_ttl),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_reservation(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_existing_res public.reservations%ROWTYPE;
  v_donor_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_hold public.reservation_holds%ROWTYPE;
  v_res_id UUID;
  v_ngo_name TEXT;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  SELECT * INTO v_ngo FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required for this action.';
  END IF;

  v_ngo_name := COALESCE(v_ngo.organization_name, v_profile.full_name);

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  -- Idempotent replay ONLY when this exact NGO already holds the active reservation pre-volunteer assignment
  IF v_donation.status = 'reserved' THEN
    SELECT * INTO v_existing_res
    FROM public.reservations r
    WHERE r.donation_id = p_donation_id AND r.status = 'active';
    IF FOUND AND v_existing_res.ngo_id = v_profile.id THEN
      RETURN jsonb_build_object(
        'success', true,
        'reservation_id', v_existing_res.id,
        'status', 'reserved',
        'idempotent_replay', true
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Donation is already reserved by another organization.');
  END IF;

  IF v_donation.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Donation is no longer available (status: %s).', v_donation.status));
  END IF;

  SELECT COALESCE(p.verified, FALSE) INTO v_donor_verified FROM public.profiles p WHERE p.id = v_donation.donor_id;
  SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_donation.donor_id;
  IF NOT v_donor_verified OR NOT v_donor_org_verified THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor organization is currently awaiting verification review.');
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: This batch did not pass food safety screening.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Calculated holding deadline has expired.');
  END IF;

  SELECT * INTO v_hold FROM public.reservation_holds rh WHERE rh.donation_id = p_donation_id FOR UPDATE;
  IF FOUND AND v_hold.lock_expires_at > v_now AND v_hold.ngo_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Reservation lock is currently held by another organization.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'reserved') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid lifecycle transition to reserved.');
  END IF;

  INSERT INTO public.reservations (
    donation_id, ngo_id, ngo_org_id, ngo_name_snapshot, ngo_address, ngo_lat, ngo_lng, status, reserved_at
  )
  VALUES (
    p_donation_id,
    v_profile.id,
    v_ngo.id,
    v_ngo_name,
    COALESCE(v_ngo.address, v_profile.address),
    COALESCE(v_ngo.lat, v_profile.lat),
    COALESCE(v_ngo.lng, v_profile.lng),
    'active',
    v_now
  )
  RETURNING id INTO v_res_id;

  DELETE FROM public.reservation_holds WHERE donation_id = p_donation_id;

  UPDATE public.donations
  SET status = 'reserved', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'reserved', v_profile.id, v_ngo_name, pg_catalog.format('Claimed by %s. Ready for volunteer courier dispatch.', v_ngo_name), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_ngo_name,
    'ngo',
    'reservation_confirmed',
    jsonb_build_object('reservationId', v_res_id, 'ngoId', v_profile.id),
    pg_catalog.format('Donation reserved by %s', v_ngo_name),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'reservation_id', v_res_id, 'status', 'reserved', 'idempotent_replay', false);
END;
$$;

-- Allow the reserving NGO (even if verification was later revoked before pickup) OR the owning verified donor
-- (when the reserving NGO lost profile/org verification pre-pickup) to release a stranded 'reserved' claim back to 'available'.
CREATE OR REPLACE FUNCTION public.release_reservation(
  p_donation_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_confirmed_at TIMESTAMPTZ;
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_ngo_profile_verified BOOLEAN := FALSE;
  v_ngo_org_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_actor_name TEXT;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT u.email_confirmed_at INTO v_confirmed_at FROM auth.users u WHERE u.id = v_uid;
  IF v_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Email verification required before performing operations.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not initialized.';
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_res FROM public.reservations r
  WHERE r.donation_id = p_donation_id AND r.status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active reservation found for this donation.');
  END IF;

  IF v_donation.status <> 'reserved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot release reservation once a volunteer has been assigned or picked up food.');
  END IF;

  IF v_res.ngo_id = v_uid AND v_profile.role = 'ngo' THEN
    v_actor_name := v_res.ngo_name_snapshot;
  ELSIF v_donation.donor_id = v_uid AND v_profile.role = 'donor' AND v_profile.verified IS TRUE THEN
    SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified
    FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_uid;
    IF NOT v_donor_org_verified THEN
      RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Verified donor status is required.');
    END IF;

    SELECT COALESCE(np.verified, FALSE) INTO v_ngo_profile_verified FROM public.profiles np WHERE np.id = v_res.ngo_id;
    SELECT COALESCE(norg.verified, FALSE) INTO v_ngo_org_verified FROM public.ngo_organizations norg WHERE norg.owner_user_id = v_res.ngo_id;
    IF v_ngo_profile_verified AND v_ngo_org_verified THEN
      RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Active verified NGO reservations cannot be released directly by the donor.');
    END IF;
    v_actor_name := v_donation.donor_name_snapshot;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can release this reservation.');
  END IF;

  UPDATE public.reservations
  SET status = 'released', release_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Released back to discovery pool'), released_at = v_now, updated_at = v_now
  WHERE id = v_res.id;

  UPDATE public.donations
  SET status = 'available', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (
    p_donation_id,
    'cancelled_by_ngo',
    v_profile.id,
    v_actor_name,
    COALESCE(v_actor_name || ': ' || NULLIF(trim(p_reason), ''), 'Reservation released back to discovery pool.'),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_actor_name,
    v_profile.role::TEXT,
    'reservation_released',
    jsonb_build_object('reason', p_reason, 'previousNgoId', v_res.ngo_id),
    pg_catalog.format('Reservation released by %s', v_actor_name),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'available');
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Receipt Quantity Tolerance Guard (Direct Receipt vs Discrepancy Workflow)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.confirm_ngo_receipt(
  p_donation_id UUID,
  p_received_kg NUMERIC,
  p_receiving_supervisor_name TEXT,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_pickup_kg NUMERIC(8, 2);
  v_min_reasonable NUMERIC(8, 2);
  v_max_reasonable NUMERIC(8, 2);
  v_discrepancy NUMERIC(8, 2);
  v_meals INTEGER;
  v_co2e NUMERIC(10, 2);
  v_receipt_id UUID;
  v_receipt_code TEXT;
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  SELECT * INTO v_ngo FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required for this action.';
  END IF;

  IF p_received_kg IS NULL OR p_received_kg <= 0 OR p_received_kg > 1000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Enter a valid received quantity between 0.01 and 1000 kg.');
  END IF;

  IF COALESCE(trim(p_receiving_supervisor_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Receiving staff or supervisor name is required.');
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_res FROM public.reservations r
  WHERE r.donation_id = p_donation_id AND r.status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_res.ngo_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can confirm receipt.');
  END IF;

  IF v_donation.status = 'delivered' OR EXISTS (SELECT 1 FROM public.delivery_receipts dr WHERE dr.donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate confirmation rejected: Delivery receipt already issued.');
  END IF;

  IF v_donation.status IN ('disputed', 'delivery_issue') OR EXISTS (SELECT 1 FROM public.discrepancy_reports disc WHERE disc.donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot confirm receipt while a delivery issue or dispute is unresolved.');
  END IF;

  IF v_donation.status <> 'awaiting_ngo_confirmation' THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Cannot confirm receipt before arrival at NGO (current status: %s).', v_donation.status));
  END IF;

  v_pickup_kg := COALESCE(v_donation.pickup_confirmed_kg, v_donation.measured_kg, v_donation.donor_estimated_kg);
  v_min_reasonable := GREATEST(0.01, pg_catalog.round((v_pickup_kg * 0.5)::NUMERIC, 2));
  v_max_reasonable := LEAST(1000, pg_catalog.round((v_pickup_kg * 1.25 + 0.5)::NUMERIC, 2));

  IF p_received_kg < v_min_reasonable OR p_received_kg > v_max_reasonable THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', pg_catalog.format(
        'Received weight (%s kg) differs significantly from expected weight (%s kg). Verify the reading or use Report Issue for quantity discrepancies.',
        p_received_kg, v_pickup_kg
      )
    );
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status = 'active'
  FOR UPDATE;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;

  v_discrepancy := pg_catalog.round((p_received_kg - v_pickup_kg)::NUMERIC, 2);
  v_meals := pg_catalog.round(p_received_kg / 0.35)::INTEGER;
  v_co2e := pg_catalog.round((p_received_kg * 2.5)::NUMERIC, 2);
  v_receipt_code := pg_catalog.format('FB-%s-%s', pg_catalog.to_char(v_now, 'YYYY'), upper(substr(replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), 1, 6)));

  INSERT INTO public.delivery_receipts (
    receipt_code,
    donation_id,
    reservation_id,
    assignment_id,
    donor_id,
    ngo_id,
    volunteer_id,
    donor_name_snapshot,
    ngo_name_snapshot,
    volunteer_name_snapshot,
    receiving_supervisor_name,
    food_name_snapshot,
    donor_estimated_kg,
    pickup_confirmed_kg,
    delivered_kg,
    estimated_meals,
    estimated_co2e_kg,
    fssai_rule_citation,
    confirmation_notes,
    is_demo_data,
    delivered_at
  )
  VALUES (
    v_receipt_code,
    p_donation_id,
    v_res.id,
    v_assignment.id,
    v_donation.donor_id,
    v_profile.id,
    v_assignment.volunteer_id,
    v_donation.donor_name_snapshot,
    v_res.ngo_name_snapshot,
    COALESCE(v_assignment.volunteer_name_snapshot, 'Volunteer Courier'),
    trim(p_receiving_supervisor_name),
    v_donation.food_name,
    v_donation.donor_estimated_kg,
    v_pickup_kg,
    p_received_kg,
    v_meals,
    v_co2e,
    COALESCE(v_safety.fssai_rule_citation, 'FSSAI Surplus Food Regs (2019)'),
    p_notes,
    (v_donation.origin = 'curated_demo'),
    v_now
  )
  RETURNING id INTO v_receipt_id;

  UPDATE public.donations
  SET status = 'delivered',
      delivered_kg = p_received_kg,
      discrepancy_kg = v_discrepancy,
      updated_at = v_now
  WHERE id = p_donation_id;

  UPDATE public.reservations
  SET status = 'completed', updated_at = v_now
  WHERE id = v_res.id;

  IF v_assignment.id IS NOT NULL THEN
    UPDATE public.volunteer_assignments
    SET status = 'completed', completed_at = v_now, updated_at = v_now
    WHERE id = v_assignment.id;
  END IF;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (
    p_donation_id,
    'delivered',
    v_profile.id,
    pg_catalog.format('%s (%s)', v_res.ngo_name_snapshot, trim(p_receiving_supervisor_name)),
    pg_catalog.format('Food received and verified: %s kg (~%s estimated meals).', p_received_kg, v_meals),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    pg_catalog.format('%s (%s)', v_res.ngo_name_snapshot, trim(p_receiving_supervisor_name)),
    'ngo',
    'delivery_confirmed',
    jsonb_build_object('receiptId', v_receipt_id, 'receiptCode', v_receipt_code, 'deliveredKg', p_received_kg, 'estimatedMeals', v_meals, 'estimatedCo2eKg', v_co2e),
    pg_catalog.format('Delivery confirmed by NGO: %s kg verified.', p_received_kg),
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'receipt_id', v_receipt_id,
    'receipt_code', v_receipt_code,
    'delivered_kg', p_received_kg,
    'estimated_meals', v_meals,
    'estimated_co2e_kg', v_co2e
  );
END;
$$;
