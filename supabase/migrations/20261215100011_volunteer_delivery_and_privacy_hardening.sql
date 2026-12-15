-- FoodBridge Phase 10C: Volunteer Delivery Lifecycle, Privacy Isolation & Safety Hardening
-- Migration: 20261215100011_volunteer_delivery_and_privacy_hardening.sql
-- Additive migration; never modifies already-applied migrations 001-010.

-- ---------------------------------------------------------------------------
-- 1. Exclude Cancelled Volunteer Assignments from Post-Cancel Read Access
-- ---------------------------------------------------------------------------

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
          WHERE va.donation_id = donations.id
            AND va.volunteer_id = auth.uid()
            AND va.status IN ('active', 'completed', 'pickup_failed', 'disputed')
        )
      )
    )
  );

DROP POLICY IF EXISTS reservations_select_scoped ON public.reservations;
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
          WHERE va.donation_id = reservations.donation_id
            AND va.volunteer_id = auth.uid()
            AND va.status IN ('active', 'completed', 'pickup_failed', 'disputed')
        )
      )
    )
  );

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
        AND va.status IN ('active', 'completed', 'pickup_failed', 'disputed')
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- 2. Harden accept_volunteer_assignment (Donor/NGO Verification + Safe Idempotency)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_volunteer_assignment(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_donor_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_ngo_verified BOOLEAN := FALSE;
  v_ngo_org_verified BOOLEAN := FALSE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_existing_assignment public.volunteer_assignments%ROWTYPE;
  v_assignment_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('volunteer');

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  -- Idempotent replay ONLY when this exact volunteer already holds the active pre-arrival assignment
  IF v_donation.status = 'assigned' THEN
    SELECT * INTO v_existing_assignment
    FROM public.volunteer_assignments va
    WHERE va.donation_id = p_donation_id AND va.status = 'active';
    IF FOUND AND v_existing_assignment.volunteer_id = v_profile.id THEN
      RETURN jsonb_build_object(
        'success', true,
        'assignment_id', v_existing_assignment.id,
        'status', 'assigned',
        'idempotent_replay', true
      );
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Task is already assigned to another delivery volunteer.');
  END IF;

  IF v_donation.status NOT IN ('reserved', 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Task is not available for assignment (status: %s).', v_donation.status));
  END IF;

  IF EXISTS (SELECT 1 FROM public.discrepancy_reports dr WHERE dr.donation_id = p_donation_id AND dr.resolution_status = 'open') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery while an issue or dispute is unresolved.');
  END IF;

  SELECT * INTO v_res FROM public.reservations r
  WHERE r.donation_id = p_donation_id AND r.status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: active NGO reservation not found.');
  END IF;

  SELECT COALESCE(p.verified, FALSE) INTO v_donor_verified FROM public.profiles p WHERE p.id = v_donation.donor_id;
  SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_donation.donor_id;
  IF NOT v_donor_verified OR NOT v_donor_org_verified THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: donor account verification is pending.');
  END IF;

  SELECT COALESCE(p.verified, FALSE) INTO v_ngo_verified FROM public.profiles p WHERE p.id = v_res.ngo_id;
  SELECT COALESCE(norg.verified, FALSE) INTO v_ngo_org_verified FROM public.ngo_organizations norg WHERE norg.owner_user_id = v_res.ngo_id;
  IF NOT v_ngo_verified OR NOT v_ngo_org_verified THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: recipient NGO verification is pending.');
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') OR v_safety.compliance_status = 'rejected_unsafe' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: safety screening flagged this batch as unsuitable.');
  END IF;
  IF v_safety.safe_consume_until <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: calculated holding deadline has expired.');
  END IF;

  IF EXISTS (SELECT 1 FROM public.volunteer_assignments va WHERE va.donation_id = p_donation_id AND va.status = 'active') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task is already assigned to a delivery volunteer.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'assigned') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Invalid lifecycle transition to assigned.');
  END IF;

  INSERT INTO public.volunteer_assignments (
    donation_id, volunteer_id, volunteer_name_snapshot, volunteer_phone_snapshot, status, accepted_at
  )
  VALUES (p_donation_id, v_profile.id, v_profile.full_name, v_profile.phone, 'active', v_now)
  RETURNING id INTO v_assignment_id;

  UPDATE public.donations
  SET status = 'assigned', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'assigned', v_profile.id, v_profile.full_name, 'Volunteer courier accepted assignment.', v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_profile.full_name,
    'volunteer',
    'task_accepted',
    jsonb_build_object('assignmentId', v_assignment_id),
    pg_catalog.format('Delivery task accepted by %s', v_profile.full_name),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'assignment_id', v_assignment_id, 'status', 'assigned', 'idempotent_replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Harden advance_delivery_status (Weight Bounds, Deadline Check, Replay Safety)
-- ---------------------------------------------------------------------------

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
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_listed_kg NUMERIC(8, 2);
  v_min_kg NUMERIC(8, 2);
  v_max_kg NUMERIC(8, 2);
  v_effective_kg NUMERIC(8, 2);
BEGIN
  v_profile := public.require_verified_role_profile('volunteer');

  IF p_next_status NOT IN ('arrived_at_donor', 'picked_up', 'in_transit', 'awaiting_ngo_confirmation', 'pickup_failed') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unsupported volunteer status transition.');
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_assignment.volunteer_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can update this delivery.');
  END IF;

  -- Idempotent replay when retrying the exact same stage transition after a lost network response
  IF v_donation.status = p_next_status THEN
    RETURN jsonb_build_object('success', true, 'status', v_donation.status, 'idempotent_replay', true);
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, p_next_status) THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Invalid lifecycle transition from %s to %s.', v_donation.status, p_next_status));
  END IF;

  IF p_next_status = 'picked_up' THEN
    SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: food safety assessment is missing.');
    END IF;
    IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') OR v_safety.compliance_status = 'rejected_unsafe' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: batch safety screening did not pass.');
    END IF;
    IF v_donation.pickup_window_end <= v_now THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: donor pickup window has expired. Report a failed pickup instead.');
    END IF;
    IF v_safety.safe_consume_until <= v_now THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: calculated holding deadline has expired.');
    END IF;

    v_listed_kg := COALESCE(v_donation.measured_kg, v_donation.donor_estimated_kg);
    IF p_confirmed_kg IS NULL OR p_confirmed_kg <= 0 OR p_confirmed_kg > 1000 THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: verified weight must be between 0.01 and 1000 kg.');
    END IF;

    v_min_kg := GREATEST(0.01, pg_catalog.round((v_listed_kg * 0.5)::NUMERIC, 2));
    v_max_kg := LEAST(1000, pg_catalog.round((v_listed_kg * 1.25 + 0.5)::NUMERIC, 2));
    IF p_confirmed_kg < v_min_kg OR p_confirmed_kg > v_max_kg THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', pg_catalog.format(
          'Pickup blocked: verified weight (%s kg) differs significantly from listed weight (%s kg). Verify scale weight or report a failed pickup.',
          p_confirmed_kg, v_listed_kg
        )
      );
    END IF;

    IF v_safety.storage_condition IN ('hot_held', 'refrigerated', 'frozen') AND p_pickup_temp_celsius IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', pg_catalog.format('Pickup blocked: temperature measurement (°C) is required for %s food.', replace(v_safety.storage_condition::TEXT, '_', ' '))
      );
    END IF;

    IF p_pickup_temp_celsius IS NOT NULL THEN
      IF p_pickup_temp_celsius < -40 OR p_pickup_temp_celsius > 120 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: temperature reading must be between -40°C and 120°C.');
      END IF;
      IF v_safety.storage_condition = 'hot_held' AND p_pickup_temp_celsius < 65 THEN
        RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Pickup blocked: hot-held temperature (%s°C) is below 65°C.', p_pickup_temp_celsius));
      END IF;
      IF v_safety.storage_condition = 'refrigerated' AND p_pickup_temp_celsius > 5 THEN
        RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Pickup blocked: chilled temperature (%s°C) exceeds 5°C.', p_pickup_temp_celsius));
      END IF;
      IF v_safety.storage_condition = 'frozen' AND p_pickup_temp_celsius > -18 THEN
        RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Pickup blocked: frozen temperature (%s°C) exceeds -18°C.', p_pickup_temp_celsius));
      END IF;
    END IF;

    v_effective_kg := pg_catalog.round(p_confirmed_kg::NUMERIC, 2);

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
    IF COALESCE(trim(p_notes), '') = '' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Reason is required to report a failed pickup.');
    END IF;
    UPDATE public.donations SET status = 'pickup_failed', updated_at = v_now WHERE id = p_donation_id;
    UPDATE public.volunteer_assignments SET status = 'pickup_failed', updated_at = v_now WHERE id = v_assignment.id;
  END IF;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, p_next_status, v_profile.id, v_assignment.volunteer_name_snapshot, p_notes, v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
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

  RETURN jsonb_build_object('success', true, 'status', p_next_status, 'idempotent_replay', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Harden cancel_volunteer_assignment (Idempotent Replay & Suspended Volunteer Recovery)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cancel_volunteer_assignment(
  p_donation_id UUID,
  p_reason TEXT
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
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_vol_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_ngo_org_verified BOOLEAN := FALSE;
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

  IF COALESCE(trim(p_reason), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cancellation reason is required.');
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  -- Idempotent replay when the volunteer's pre-pickup cancel already committed
  IF v_donation.status = 'volunteer_cancelled' THEN
    IF EXISTS (
      SELECT 1 FROM public.volunteer_assignments va
      WHERE va.donation_id = p_donation_id
        AND va.volunteer_id = v_uid
        AND va.status = 'cancelled_by_volunteer'
    ) THEN
      RETURN jsonb_build_object('success', true, 'status', 'volunteer_cancelled', 'idempotent_replay', true);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'Task has already been cancelled and returned for reassignment.');
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'No active volunteer assignment found.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot cancel assignment after food pickup has been confirmed.');
  END IF;

  IF v_assignment.volunteer_id = v_uid AND v_profile.role = 'volunteer' THEN
    -- Assigned volunteer may cancel pre-pickup even if verification was subsequently suspended
    v_actor_name := v_assignment.volunteer_name_snapshot;
  ELSIF v_profile.verified IS TRUE AND v_profile.role IN ('donor', 'ngo') THEN
    -- Allow verified donor or reserving NGO to unstick a pre-pickup task ONLY if the volunteer lost verification
    SELECT COALESCE(vp.verified, FALSE) INTO v_vol_verified
    FROM public.profiles vp WHERE vp.id = v_assignment.volunteer_id;
    IF v_vol_verified THEN
      RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can cancel an active verified assignment.');
    END IF;

    IF v_profile.role = 'donor' AND v_donation.donor_id = v_uid THEN
      SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified
      FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_uid;
      IF NOT v_donor_org_verified THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Verified donor status required.');
      END IF;
      v_actor_name := v_donation.donor_name_snapshot;
    ELSIF v_profile.role = 'ngo' THEN
      SELECT * INTO v_res FROM public.reservations r
      WHERE r.donation_id = p_donation_id AND r.ngo_id = v_uid AND r.status = 'active';
      SELECT COALESCE(norg.verified, FALSE) INTO v_ngo_org_verified
      FROM public.ngo_organizations norg WHERE norg.owner_user_id = v_uid;
      IF NOT FOUND OR NOT v_ngo_org_verified THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the reserving NGO can release a suspended courier assignment.');
      END IF;
      v_actor_name := v_res.ngo_name_snapshot;
    ELSE
      RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only participants of this delivery may release a suspended assignment.');
    END IF;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can cancel this assignment.');
  END IF;

  UPDATE public.volunteer_assignments
  SET status = 'cancelled_by_volunteer', cancellation_reason = trim(p_reason), cancelled_at = v_now, updated_at = v_now
  WHERE id = v_assignment.id;

  UPDATE public.donations
  SET status = 'volunteer_cancelled', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'volunteer_cancelled', v_profile.id, v_actor_name, trim(p_reason), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_actor_name,
    v_profile.role::TEXT,
    'volunteer_cancelled',
    jsonb_build_object('reason', trim(p_reason), 'previousVolunteerId', v_assignment.volunteer_id),
    pg_catalog.format('Volunteer assignment cancelled by %s: %s', v_actor_name, trim(p_reason)),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'volunteer_cancelled', 'idempotent_replay', false);
END;
$$;
