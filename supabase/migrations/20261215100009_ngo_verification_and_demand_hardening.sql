-- FoodBridge Phase 10B: NGO Organization Verification, Demand Integrity & Reservation Safety Hardening
-- Migration: 20261215100009_ngo_verification_and_demand_hardening.sql
-- Additive migration; never modifies already-applied migrations 001-008.

-- 1. Enforce both profile AND NGO organization verification + validation on ngo_demand_requests writes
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
    IF OLD.status IN ('cancelled', 'fulfilled') THEN
      RAISE EXCEPTION 'Cancelled or fulfilled food requests cannot be modified.';
    END IF;
    NEW.fulfilled_kg := OLD.fulfilled_kg;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Enforce NGO organization verification & strict hold/safety checks on acquire_reservation_lock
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

REVOKE ALL ON FUNCTION public.acquire_reservation_lock(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acquire_reservation_lock(UUID, INTEGER) TO authenticated;

-- 3. Enforce NGO organization verification in release_reservation_lock
CREATE OR REPLACE FUNCTION public.release_reservation_lock(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  SELECT * INTO v_ngo FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
  IF NOT FOUND OR v_ngo.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: NGO organization verification is required for this action.';
  END IF;

  DELETE FROM public.reservation_holds
  WHERE donation_id = p_donation_id AND ngo_id = v_profile.id;

  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.release_reservation_lock(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_reservation_lock(UUID) TO authenticated;

-- 4. Enforce NGO organization verification & safety revalidation in confirm_reservation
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

  IF v_donation.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Donation is no longer available (status: %s).', v_donation.status));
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

  RETURN jsonb_build_object('success', true, 'reservation_id', v_res_id, 'status', 'reserved');
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_reservation(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_reservation(UUID) TO authenticated;

-- 5. Enforce NGO organization verification in release_reservation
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
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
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

  SELECT * INTO v_res FROM public.reservations r
  WHERE r.donation_id = p_donation_id AND r.status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_res.ngo_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can release this reservation.');
  END IF;

  IF v_donation.status <> 'reserved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot release reservation once a volunteer has been assigned or picked up food.');
  END IF;

  UPDATE public.reservations
  SET status = 'released', release_reason = p_reason, released_at = v_now, updated_at = v_now
  WHERE id = v_res.id;

  UPDATE public.donations
  SET status = 'available', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (
    p_donation_id,
    'cancelled_by_ngo',
    v_profile.id,
    v_res.ngo_name_snapshot,
    COALESCE('Reservation released by ' || v_res.ngo_name_snapshot || ': ' || NULLIF(trim(p_reason), ''), 'Reservation released back to discovery pool.'),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_res.ngo_name_snapshot,
    'ngo',
    'reservation_released',
    jsonb_build_object('reason', p_reason),
    pg_catalog.format('Reservation released by %s', v_res.ngo_name_snapshot),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'available');
END;
$$;

REVOKE ALL ON FUNCTION public.release_reservation(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_reservation(UUID, TEXT) TO authenticated;

-- 6. Enforce NGO organization verification in confirm_ngo_receipt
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

  SELECT * INTO v_assignment FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status = 'active'
  FOR UPDATE;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;

  v_pickup_kg := COALESCE(v_donation.pickup_confirmed_kg, v_donation.measured_kg, v_donation.donor_estimated_kg);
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

REVOKE ALL ON FUNCTION public.confirm_ngo_receipt(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_ngo_receipt(UUID, NUMERIC, TEXT, TEXT) TO authenticated;

-- 7. Enforce org verification for NGO/Donor discrepancy reporting too
CREATE OR REPLACE FUNCTION public.report_delivery_discrepancy(
  p_donation_id UUID,
  p_issue_type public.discrepancy_issue_type,
  p_details TEXT,
  p_actual_weight_kg NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_org_verified BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile(NULL);

  IF v_profile.role = 'ngo' THEN
    SELECT COALESCE(n.verified, FALSE) INTO v_org_verified
    FROM public.ngo_organizations n WHERE n.owner_user_id = v_profile.id;
    IF NOT COALESCE(v_org_verified, FALSE) THEN
      RAISE EXCEPTION 'Account verification pending: NGO organization verification is required for this action.';
    END IF;
  ELSIF v_profile.role = 'donor' THEN
    SELECT COALESCE(dorg.verified, FALSE) INTO v_org_verified
    FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_profile.id;
    IF NOT COALESCE(v_org_verified, FALSE) THEN
      RAISE EXCEPTION 'Account verification pending: Donor organization verification is required for this action.';
    END IF;
  END IF;

  IF COALESCE(trim(p_details), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Issue details are required.');
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF NOT public.is_donation_participant(p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only participants of this donation can report a discrepancy.');
  END IF;

  IF EXISTS (SELECT 1 FROM public.discrepancy_reports dr WHERE dr.donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'A discrepancy report has already been logged for this donation.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'disputed') THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Cannot dispute donation from status %s.', v_donation.status));
  END IF;

  INSERT INTO public.discrepancy_reports (
    donation_id, reported_by_user_id, reported_by_role, reporter_name_snapshot, issue_type, details, actual_weight_received_kg, reported_at
  )
  VALUES (p_donation_id, v_profile.id, v_profile.role, v_profile.full_name, p_issue_type, trim(p_details), p_actual_weight_kg, v_now);

  UPDATE public.donations
  SET status = 'disputed', updated_at = v_now
  WHERE id = p_donation_id;

  UPDATE public.volunteer_assignments
  SET status = 'disputed', updated_at = v_now
  WHERE donation_id = p_donation_id AND status = 'active';

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'disputed', v_profile.id, v_profile.full_name, pg_catalog.format('[%s] %s', p_issue_type, trim(p_details)), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_profile.full_name,
    v_profile.role::TEXT,
    'delivery_issue_reported',
    jsonb_build_object('issueType', p_issue_type, 'actualWeightKg', p_actual_weight_kg),
    trim(p_details),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'disputed');
END;
$$;

REVOKE ALL ON FUNCTION public.report_delivery_discrepancy(UUID, public.discrepancy_issue_type, TEXT, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.report_delivery_discrepancy(UUID, public.discrepancy_issue_type, TEXT, NUMERIC) TO authenticated;
