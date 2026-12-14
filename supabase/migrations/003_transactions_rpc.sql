-- FoodBridge Phase 9A: Atomic Lifecycle Transactions, Safety Guards, and Public Aggregates
-- Depends on: 001_schema.sql, 002_rls_policies.sql

-- ---------------------------------------------------------------------------
-- 1. Pure Lifecycle Transition Validator (1:1 parity with LifecycleManager)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_lifecycle_transition(
  p_current public.donation_status,
  p_next public.donation_status
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  IF p_current IN ('delivered', 'cancelled_by_donor') THEN
    RETURN FALSE;
  END IF;

  IF p_current = p_next THEN
    RETURN TRUE;
  END IF;

  RETURN CASE p_current
    WHEN 'available' THEN p_next IN ('reserved', 'cancelled_by_donor')
    WHEN 'locking' THEN p_next IN ('available', 'reserved')
    WHEN 'reserved' THEN p_next IN ('assigned', 'available', 'cancelled_by_donor', 'cancelled_by_ngo')
    WHEN 'assigned' THEN p_next IN ('arrived_at_donor', 'reserved', 'volunteer_cancelled', 'cancelled_by_donor')
    WHEN 'arrived_at_donor' THEN p_next IN ('picked_up', 'pickup_failed', 'reserved', 'volunteer_cancelled')
    WHEN 'picked_up' THEN p_next IN ('awaiting_ngo_confirmation', 'disputed')
    WHEN 'in_transit' THEN p_next IN ('awaiting_ngo_confirmation', 'disputed')
    WHEN 'awaiting_ngo_confirmation' THEN p_next IN ('delivered', 'disputed', 'delivery_issue')
    WHEN 'cancelled_by_ngo' THEN p_next = 'available'
    WHEN 'volunteer_cancelled' THEN p_next IN ('reserved', 'assigned')
    WHEN 'pickup_failed' THEN p_next IN ('available', 'cancelled_by_donor')
    WHEN 'delivery_issue' THEN p_next IN ('disputed', 'delivered')
    WHEN 'disputed' THEN p_next IN ('delivered', 'cancelled_by_donor')
    ELSE FALSE
  END;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Atomic Account Profile Onboarding (Verified always starts FALSE)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.register_user_profile(
  p_role public.user_role,
  p_full_name TEXT,
  p_phone TEXT,
  p_address TEXT,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_organization_name TEXT DEFAULT NULL,
  p_organization_type public.donor_org_type DEFAULT 'restaurant',
  p_ngo_registration_number TEXT DEFAULT NULL,
  p_service_radius_km DOUBLE PRECISION DEFAULT 10
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a FoodBridge profile.';
  END IF;

  SELECT email INTO v_email FROM auth.users WHERE id = v_uid;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Auth user record not found.';
  END IF;

  IF p_role = 'donor' AND COALESCE(trim(p_organization_name), '') = '' THEN
    RAISE EXCEPTION 'Donor establishment name is required.';
  END IF;

  IF p_role = 'ngo' AND (COALESCE(trim(p_organization_name), '') = '' OR COALESCE(trim(p_ngo_registration_number), '') = '') THEN
    RAISE EXCEPTION 'NGO organization name and registration number are required.';
  END IF;

  INSERT INTO public.profiles (id, email, role, full_name, phone, address, lat, lng, verified)
  VALUES (v_uid, v_email, p_role, trim(p_full_name), trim(p_phone), trim(p_address), p_lat, p_lng, FALSE)
  ON CONFLICT (id) DO NOTHING;

  IF p_role = 'donor' THEN
    INSERT INTO public.donor_organizations (owner_user_id, organization_name, organization_type, address, lat, lng, contact_phone, verified)
    VALUES (v_uid, trim(p_organization_name), COALESCE(p_organization_type, 'restaurant'), trim(p_address), p_lat, p_lng, trim(p_phone), FALSE)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF p_role = 'ngo' THEN
    INSERT INTO public.ngo_organizations (owner_user_id, organization_name, ngo_registration_number, address, lat, lng, contact_phone, verified)
    VALUES (v_uid, trim(p_organization_name), trim(p_ngo_registration_number), trim(p_address), p_lat, p_lng, trim(p_phone), FALSE)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF p_role = 'volunteer' THEN
    INSERT INTO public.volunteer_profiles (user_id, service_radius_km, is_active)
    VALUES (v_uid, COALESCE(NULLIF(p_service_radius_km, 0), 10), TRUE)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('success', true, 'user_id', v_uid, 'role', p_role, 'verified', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Reservation Lease Hold Acquire & Release
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.acquire_reservation_lock(
  p_donation_id UUID,
  p_lease_seconds INTEGER DEFAULT 90
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_hold public.reservation_holds%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_expires TIMESTAMPTZ;
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 300);
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role <> 'ngo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Permission denied: Only registered NGOs can reserve surplus food.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', format('Donation is no longer available (status: %s).', v_donation.status));
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments WHERE donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: This batch did not pass food safety screening.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Calculated holding deadline has expired.');
  END IF;

  -- Check existing active hold under row lock
  SELECT * INTO v_hold FROM public.reservation_holds WHERE donation_id = p_donation_id FOR UPDATE;
  IF FOUND AND v_hold.lock_expires_at > v_now AND v_hold.ngo_id <> v_uid THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', format(
        'Another community organization is currently reviewing this donation (hold expires in %ss).',
        CEIL(EXTRACT(EPOCH FROM (v_hold.lock_expires_at - v_now)))::INT
      )
    );
  END IF;

  v_expires := v_now + make_interval(secs => v_ttl);

  INSERT INTO public.reservation_holds (donation_id, ngo_id, locked_at, lock_expires_at)
  VALUES (p_donation_id, v_uid, v_now, v_expires)
  ON CONFLICT (donation_id)
  DO UPDATE SET ngo_id = EXCLUDED.ngo_id, locked_at = EXCLUDED.locked_at, lock_expires_at = EXCLUDED.lock_expires_at;

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_profile.full_name,
    'ngo',
    'reservation_locked',
    jsonb_build_object('leaseSeconds', v_ttl, 'expiresAt', v_expires),
    format('Atomic reservation lease held for %ss', v_ttl),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_reservation_lock(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  DELETE FROM public.reservation_holds
  WHERE donation_id = p_donation_id AND ngo_id = v_uid;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Confirm & Release NGO Reservation
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.confirm_reservation(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_ngo public.ngo_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_hold public.reservation_holds%ROWTYPE;
  v_res_id UUID;
  v_ngo_name TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role <> 'ngo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Permission denied: Only registered NGOs can confirm reservations.');
  END IF;

  SELECT * INTO v_ngo FROM public.ngo_organizations WHERE owner_user_id = v_uid;
  v_ngo_name := COALESCE(v_ngo.organization_name, v_profile.full_name);

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.status <> 'available' THEN
    RETURN jsonb_build_object('success', false, 'error', format('Donation is no longer available (status: %s).', v_donation.status));
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: The donor pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments WHERE donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: This batch did not pass food safety screening.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot reserve: Calculated holding deadline has expired.');
  END IF;

  SELECT * INTO v_hold FROM public.reservation_holds WHERE donation_id = p_donation_id FOR UPDATE;
  IF FOUND AND v_hold.lock_expires_at > v_now AND v_hold.ngo_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Reservation lock is currently held by another organization.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'reserved') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid lifecycle transition to reserved.');
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

  INSERT INTO public.reservations (
    donation_id, ngo_id, ngo_org_id, ngo_name_snapshot, ngo_address, ngo_lat, ngo_lng, status, reserved_at
  )
  VALUES (
    p_donation_id,
    v_uid,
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
  VALUES (p_donation_id, 'reserved', v_uid, v_ngo_name, format('Claimed by %s. Ready for volunteer courier dispatch.', v_ngo_name), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_ngo_name,
    'ngo',
    'reservation_confirmed',
    jsonb_build_object('reservationId', v_res_id, 'ngoId', v_uid),
    format('Donation reserved by %s', v_ngo_name),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'reservation_id', v_res_id, 'status', 'reserved');
END;
$$;

CREATE OR REPLACE FUNCTION public.release_reservation(
  p_donation_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_res FROM public.reservations
  WHERE donation_id = p_donation_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_res.ngo_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can release this reservation.');
  END IF;

  IF v_donation.status <> 'reserved' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot release reservation once a volunteer has been assigned or picked up food.');
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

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
    v_uid,
    v_res.ngo_name_snapshot,
    COALESCE('Reservation released by ' || v_res.ngo_name_snapshot || ': ' || NULLIF(trim(p_reason), ''), 'Reservation released back to discovery pool.'),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_res.ngo_name_snapshot,
    'ngo',
    'reservation_released',
    jsonb_build_object('reason', p_reason),
    format('Reservation released by %s', v_res.ngo_name_snapshot),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'available');
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Volunteer Task Acceptance, Progression, Cancellation & Discrepancy
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_volunteer_assignment(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_assignment_id UUID;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role <> 'volunteer' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only registered volunteers can accept delivery tasks.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  IF v_donation.status NOT IN ('reserved', 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', format('Task is not available for assignment (status: %s).', v_donation.status));
  END IF;

  IF EXISTS (SELECT 1 FROM public.discrepancy_reports WHERE donation_id = p_donation_id AND resolution_status = 'open') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery while an issue or dispute is unresolved.');
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments WHERE donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: safety screening flagged this batch as unsuitable.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: calculated holding deadline has expired.');
  END IF;

  IF EXISTS (SELECT 1 FROM public.volunteer_assignments WHERE donation_id = p_donation_id AND status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task is already assigned to a delivery volunteer.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'assigned') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid lifecycle transition to assigned.');
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

  INSERT INTO public.volunteer_assignments (
    donation_id, volunteer_id, volunteer_name_snapshot, volunteer_phone_snapshot, status, accepted_at
  )
  VALUES (p_donation_id, v_uid, v_profile.full_name, v_profile.phone, 'active', v_now)
  RETURNING id INTO v_assignment_id;

  UPDATE public.donations
  SET status = 'assigned', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'assigned', v_uid, v_profile.full_name, 'Volunteer courier accepted assignment.', v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_profile.full_name,
    'volunteer',
    'task_accepted',
    jsonb_build_object('assignmentId', v_assignment_id),
    format('Delivery task accepted by %s', v_profile.full_name),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'assignment_id', v_assignment_id, 'status', 'assigned');
END;
$$;

CREATE OR REPLACE FUNCTION public.advance_delivery_status(
  p_donation_id UUID,
  p_next_status public.donation_status,
  p_confirmed_kg NUMERIC DEFAULT NULL,
  p_pickup_temp_celsius NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_donation public.donations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_effective_kg NUMERIC(8, 2);
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF p_next_status NOT IN ('arrived_at_donor', 'picked_up', 'in_transit', 'awaiting_ngo_confirmation', 'pickup_failed') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unsupported volunteer status transition.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments
  WHERE donation_id = p_donation_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_assignment.volunteer_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can update this delivery.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, p_next_status) THEN
    RETURN jsonb_build_object('success', false, 'error', format('Invalid lifecycle transition from %s to %s.', v_donation.status, p_next_status));
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

  IF p_next_status = 'picked_up' THEN
    SELECT * INTO v_safety FROM public.food_safety_assessments WHERE donation_id = p_donation_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: food safety assessment is missing.');
    END IF;
    IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: batch safety screening did not pass.');
    END IF;
    IF v_safety.safe_consume_until <= v_now THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: calculated holding deadline has expired.');
    END IF;
    IF p_pickup_temp_celsius IS NOT NULL THEN
      IF v_safety.storage_condition = 'hot_held' AND p_pickup_temp_celsius < 65 THEN
        RETURN jsonb_build_object('success', false, 'error', format('Pickup blocked: hot-held temperature (%s°C) is below 65°C.', p_pickup_temp_celsius));
      END IF;
      IF v_safety.storage_condition = 'refrigerated' AND p_pickup_temp_celsius > 5 THEN
        RETURN jsonb_build_object('success', false, 'error', format('Pickup blocked: chilled temperature (%s°C) exceeds 5°C.', p_pickup_temp_celsius));
      END IF;
      IF v_safety.storage_condition = 'frozen' AND p_pickup_temp_celsius > -18 THEN
        RETURN jsonb_build_object('success', false, 'error', format('Pickup blocked: frozen temperature (%s°C) exceeds -18°C.', p_pickup_temp_celsius));
      END IF;
    END IF;

    v_effective_kg := COALESCE(NULLIF(p_confirmed_kg, 0), v_donation.measured_kg, v_donation.donor_estimated_kg);

    UPDATE public.donations
    SET status = 'picked_up', pickup_confirmed_kg = v_effective_kg, updated_at = v_now
    WHERE id = p_donation_id;

    UPDATE public.volunteer_assignments
    SET picked_up_at = v_now,
        pickup_temperature_celsius = COALESCE(p_pickup_temp_celsius, pickup_temperature_celsius),
        updated_at = v_now
    WHERE id = v_assignment.id;
  ELSIF p_next_status = 'arrived_at_donor' THEN
    UPDATE public.donations SET status = 'arrived_at_donor', updated_at = v_now WHERE id = p_donation_id;
    UPDATE public.volunteer_assignments SET arrived_at_donor_at = v_now, updated_at = v_now WHERE id = v_assignment.id;
  ELSIF p_next_status = 'in_transit' THEN
    UPDATE public.donations SET status = 'in_transit', updated_at = v_now WHERE id = p_donation_id;
  ELSIF p_next_status = 'awaiting_ngo_confirmation' THEN
    UPDATE public.donations SET status = 'awaiting_ngo_confirmation', updated_at = v_now WHERE id = p_donation_id;
    UPDATE public.volunteer_assignments SET arrived_at_ngo_at = v_now, updated_at = v_now WHERE id = v_assignment.id;
  ELSIF p_next_status = 'pickup_failed' THEN
    UPDATE public.donations SET status = 'pickup_failed', updated_at = v_now WHERE id = p_donation_id;
    UPDATE public.volunteer_assignments SET status = 'pickup_failed', updated_at = v_now WHERE id = v_assignment.id;
  END IF;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, p_next_status, v_uid, v_assignment.volunteer_name_snapshot, p_notes, v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_assignment.volunteer_name_snapshot,
    'volunteer',
    CASE
      WHEN p_next_status = 'arrived_at_donor' THEN 'volunteer_arrived'
      WHEN p_next_status = 'picked_up' THEN 'pickup_confirmed'
      WHEN p_next_status = 'pickup_failed' THEN 'pickup_failed'
      ELSE 'volunteer_arrived'
    END,
    jsonb_build_object('status', p_next_status, 'confirmedKg', p_confirmed_kg, 'pickupTempC', p_pickup_temp_celsius),
    p_notes,
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', p_next_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_volunteer_assignment(
  p_donation_id UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_donation public.donations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments
  WHERE donation_id = p_donation_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_assignment.volunteer_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can cancel this assignment.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot cancel assignment after food pickup has been confirmed.');
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

  UPDATE public.volunteer_assignments
  SET status = 'cancelled_by_volunteer', cancellation_reason = p_reason, cancelled_at = v_now, updated_at = v_now
  WHERE id = v_assignment.id;

  UPDATE public.donations
  SET status = 'volunteer_cancelled', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'volunteer_cancelled', v_uid, v_assignment.volunteer_name_snapshot, p_reason, v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    v_assignment.volunteer_name_snapshot,
    'volunteer',
    'volunteer_cancelled',
    jsonb_build_object('reason', p_reason),
    format('Volunteer released assignment: %s', p_reason),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'volunteer_cancelled');
END;
$$;

CREATE OR REPLACE FUNCTION public.report_delivery_discrepancy(
  p_donation_id UUID,
  p_issue_type public.discrepancy_issue_type,
  p_details TEXT,
  p_actual_weight_kg NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF NOT public.is_donation_participant(p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only participants of this donation can report a discrepancy.');
  END IF;

  IF EXISTS (SELECT 1 FROM public.discrepancy_reports WHERE donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'A discrepancy report has already been logged for this donation.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'disputed') THEN
    RETURN jsonb_build_object('success', false, 'error', format('Cannot dispute donation from status %s.', v_donation.status));
  END IF;

  PERFORM set_config('foodbridge.rpc_context', '1', true);

  INSERT INTO public.discrepancy_reports (
    donation_id, reported_by_user_id, reported_by_role, reporter_name_snapshot, issue_type, details, actual_weight_received_kg, reported_at
  )
  VALUES (p_donation_id, v_uid, v_profile.role, v_profile.full_name, p_issue_type, trim(p_details), p_actual_weight_kg, v_now);

  UPDATE public.donations
  SET status = 'disputed', updated_at = v_now
  WHERE id = p_donation_id;

  UPDATE public.volunteer_assignments
  SET status = 'disputed', updated_at = v_now
  WHERE donation_id = p_donation_id AND status = 'active';

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'disputed', v_uid, v_profile.full_name, format('[%s] %s', p_issue_type, trim(p_details)), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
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

-- ---------------------------------------------------------------------------
-- 6. Atomic NGO Receipt Confirmation & Single Immutable Receipt Creation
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
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
  v_pickup_kg NUMERIC(8, 2);
  v_discrepancy NUMERIC(8, 2);
  v_meals INTEGER;
  v_co2e NUMERIC(10, 2);
  v_receipt_id UUID;
  v_receipt_code TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Authentication required.');
  END IF;

  IF p_received_kg IS NULL OR p_received_kg <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Enter a valid received quantity greater than 0 kg.');
  END IF;

  IF COALESCE(trim(p_receiving_supervisor_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Receiving staff or supervisor name is required.');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF v_profile.role <> 'ngo' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only NGO recipients can confirm delivery receipt.');
  END IF;

  SELECT * INTO v_donation FROM public.donations WHERE id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_res FROM public.reservations
  WHERE donation_id = p_donation_id AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_res.ngo_id <> v_uid THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can confirm receipt.');
  END IF;

  IF v_donation.status = 'delivered' OR EXISTS (SELECT 1 FROM public.delivery_receipts WHERE donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Duplicate confirmation rejected: Delivery receipt already issued.');
  END IF;

  IF v_donation.status IN ('disputed', 'delivery_issue') OR EXISTS (SELECT 1 FROM public.discrepancy_reports WHERE donation_id = p_donation_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot confirm receipt while a delivery issue or dispute is unresolved.');
  END IF;

  IF v_donation.status <> 'awaiting_ngo_confirmation' THEN
    RETURN jsonb_build_object('success', false, 'error', format('Cannot confirm receipt before arrival at NGO (current status: %s).', v_donation.status));
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments
  WHERE donation_id = p_donation_id AND status = 'active'
  FOR UPDATE;

  SELECT * INTO v_safety FROM public.food_safety_assessments WHERE donation_id = p_donation_id;

  v_pickup_kg := COALESCE(v_donation.pickup_confirmed_kg, v_donation.measured_kg, v_donation.donor_estimated_kg);
  v_discrepancy := ROUND(p_received_kg - v_pickup_kg, 2);
  v_meals := ROUND(p_received_kg / 0.35)::INTEGER;
  v_co2e := ROUND(p_received_kg * 2.5, 2);
  v_receipt_code := format('FB-%s-%s', to_char(v_now, 'YYYY'), upper(substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 6)));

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
    v_uid,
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

  PERFORM set_config('foodbridge.rpc_context', '1', true);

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
    v_uid,
    format('%s (%s)', v_res.ngo_name_snapshot, trim(p_receiving_supervisor_name)),
    format('Food received and verified: %s kg (~%s estimated meals).', p_received_kg, v_meals),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_uid,
    format('%s (%s)', v_res.ngo_name_snapshot, trim(p_receiving_supervisor_name)),
    'ngo',
    'delivery_confirmed',
    jsonb_build_object('receiptId', v_receipt_id, 'receiptCode', v_receipt_code, 'deliveredKg', p_received_kg, 'estimatedMeals', v_meals, 'estimatedCo2eKg', v_co2e),
    format('Delivery confirmed by NGO: %s kg verified.', p_received_kg),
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

-- ---------------------------------------------------------------------------
-- 7. Privacy-Safe Public Aggregate Impact Summary (Zero PII Exposed)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_public_impact_summary()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'totalSurplusKgDiverted', COALESCE(ROUND(SUM(delivered_kg)::NUMERIC, 2), 0),
    'totalMealsRedistributed', COALESCE(SUM(estimated_meals), 0),
    'co2EquivalentPreventedKg', COALESCE(ROUND(SUM(estimated_co2e_kg)::NUMERIC, 2), 0),
    'completedRescuesCount', COUNT(*),
    'participatingDonorsCount', COUNT(DISTINCT donor_id),
    'participatingNgosCount', COUNT(DISTINCT ngo_id),
    'activeVolunteersCount', COUNT(DISTINCT volunteer_id)
  )
  FROM public.delivery_receipts
  WHERE is_demo_data = FALSE;
$$;

REVOKE ALL ON FUNCTION public.register_user_profile(public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_user_profile(public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION) TO authenticated;

REVOKE ALL ON FUNCTION public.acquire_reservation_lock(UUID, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.acquire_reservation_lock(UUID, INTEGER) TO authenticated;

REVOKE ALL ON FUNCTION public.release_reservation_lock(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_reservation_lock(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_reservation(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_reservation(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.release_reservation(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_reservation(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.accept_volunteer_assignment(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accept_volunteer_assignment(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.advance_delivery_status(UUID, public.donation_status, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.advance_delivery_status(UUID, public.donation_status, NUMERIC, NUMERIC, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_volunteer_assignment(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_volunteer_assignment(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.report_delivery_discrepancy(UUID, public.discrepancy_issue_type, TEXT, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.report_delivery_discrepancy(UUID, public.discrepancy_issue_type, TEXT, NUMERIC) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_ngo_receipt(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_ngo_receipt(UUID, NUMERIC, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.get_public_impact_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_impact_summary() TO anon, authenticated;
