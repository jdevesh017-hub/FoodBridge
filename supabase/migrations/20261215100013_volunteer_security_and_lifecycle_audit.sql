-- FoodBridge Phase 10C Audit Hardening:
--   1. Reject conflicting pickup replay measurements instead of returning silent idempotent success.
--   2. Re-verify active NGO reservation and Donor/NGO verification before post-arrival physical pickup.
--   3. Permit safe pre-pickup reservation release from volunteer_cancelled once no active assignment exists.
-- Additive migration; never modifies already-applied migrations 001-012.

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
  v_res public.reservations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_donor_verified BOOLEAN := FALSE;
  v_donor_org_verified BOOLEAN := FALSE;
  v_ngo_verified BOOLEAN := FALSE;
  v_ngo_org_verified BOOLEAN := FALSE;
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

  -- Idempotent replay when retrying the exact same stage transition after a lost network response.
  -- Conflicting weight or temperature readings on a picked_up replay must fail loudly and never overwrite.
  IF v_donation.status = p_next_status THEN
    IF p_next_status = 'picked_up' THEN
      IF p_confirmed_kg IS NOT NULL
         AND pg_catalog.round(p_confirmed_kg::NUMERIC, 2) IS DISTINCT FROM v_donation.pickup_confirmed_kg THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'Conflicting pickup replay rejected: verified weight does not match the recorded pickup weight.'
        );
      END IF;
      IF v_assignment.pickup_temperature_celsius IS NOT NULL THEN
        IF p_pickup_temp_celsius IS NULL
           OR pg_catalog.round(p_pickup_temp_celsius::NUMERIC, 2) IS DISTINCT FROM pg_catalog.round(v_assignment.pickup_temperature_celsius::NUMERIC, 2) THEN
          RETURN jsonb_build_object(
            'success', false,
            'error', 'Conflicting pickup replay rejected: pickup temperature does not match the recorded temperature.'
          );
        END IF;
      ELSIF p_pickup_temp_celsius IS NOT NULL THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'Conflicting pickup replay rejected: pickup temperature cannot be altered after confirmation.'
        );
      END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'status', v_donation.status, 'idempotent_replay', true);
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, p_next_status) THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Invalid lifecycle transition from %s to %s.', v_donation.status, p_next_status));
  END IF;

  IF p_next_status = 'picked_up' THEN
    SELECT * INTO v_res FROM public.reservations r
    WHERE r.donation_id = p_donation_id AND r.status = 'active';
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: active NGO reservation no longer exists.');
    END IF;

    SELECT COALESCE(p.verified, FALSE) INTO v_donor_verified FROM public.profiles p WHERE p.id = v_donation.donor_id;
    SELECT COALESCE(dorg.verified, FALSE) INTO v_donor_org_verified FROM public.donor_organizations dorg WHERE dorg.owner_user_id = v_donation.donor_id;
    IF NOT v_donor_verified OR NOT v_donor_org_verified THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: donor verification is suspended or incomplete.');
    END IF;

    SELECT COALESCE(p.verified, FALSE) INTO v_ngo_verified FROM public.profiles p WHERE p.id = v_res.ngo_id;
    SELECT COALESCE(norg.verified, FALSE) INTO v_ngo_org_verified FROM public.ngo_organizations norg WHERE norg.owner_user_id = v_res.ngo_id;
    IF NOT v_ngo_verified OR NOT v_ngo_org_verified THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: recipient NGO verification is suspended. Cancel this pre-pickup assignment instead.');
    END IF;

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
        pickup_temperature_celsius = CASE
          WHEN p_pickup_temp_celsius IS NULL THEN NULL
          ELSE pg_catalog.round(p_pickup_temp_celsius::NUMERIC, 2)
        END,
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

  IF v_donation.status NOT IN ('reserved', 'volunteer_cancelled')
     OR EXISTS (SELECT 1 FROM public.volunteer_assignments va WHERE va.donation_id = p_donation_id AND va.status = 'active') THEN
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

REVOKE ALL ON FUNCTION public.is_donation_participant(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_donation_participant(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.advance_delivery_status(UUID, public.donation_status, NUMERIC, NUMERIC, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.advance_delivery_status(UUID, public.donation_status, NUMERIC, NUMERIC, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.release_reservation(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_reservation(UUID, TEXT) TO authenticated;
