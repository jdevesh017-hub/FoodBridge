-- FoodBridge Phase 10A Hardening: Conflicting Idempotency Rejection, Frozen Temp Parity & Overload Guard
-- Migration: 20261215100008_donor_rpc_hardening.sql
-- Additive migration; never modifies already-applied migrations 001-007.

-- 1. Canonical payload digest on donations to detect conflicting retries with same client_request_id
ALTER TABLE public.donations
  ADD COLUMN IF NOT EXISTS request_payload_hash TEXT;

-- Ensure legacy 19-arg overload cannot exist alongside the 20-arg idempotent function
DROP FUNCTION IF EXISTS public.create_donation_with_safety(
  TEXT,
  public.food_category,
  TEXT,
  TEXT[],
  NUMERIC,
  NUMERIC,
  public.storage_condition,
  NUMERIC,
  TEXT,
  TIMESTAMPTZ,
  BOOLEAN,
  BOOLEAN,
  public.packaging_condition,
  TIMESTAMPTZ,
  TIMESTAMPTZ,
  TEXT,
  TIMESTAMPTZ,
  TEXT,
  TEXT
);

-- 2. Align compute_server_safety_assessment frozen rules with donor/volunteer controlled-temperature rules
CREATE OR REPLACE FUNCTION public.compute_server_safety_assessment(
  p_food_category public.food_category,
  p_storage_condition public.storage_condition,
  p_temperature_celsius NUMERIC,
  p_preparation_timestamp TIMESTAMPTZ,
  p_is_allergen_labelled BOOLEAN,
  p_is_clean_packaged BOOLEAN,
  p_packaging_condition public.packaging_condition,
  p_best_before_timestamp TIMESTAMPTZ DEFAULT NULL
)
RETURNS TABLE (
  safe_consume_until TIMESTAMPTZ,
  hours_since_preparation NUMERIC(6, 2),
  max_safe_holding_hours NUMERIC(6, 2),
  fssai_rule_citation TEXT,
  compliance_status public.safety_compliance_status,
  assessment_outcome public.safety_assessment_outcome,
  assessment_reasons TEXT[],
  missing_information TEXT[],
  warnings TEXT[],
  handling_guidance TEXT[],
  requires_cold_chain_transit BOOLEAN,
  requires_thermal_transit BOOLEAN
)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_elapsed NUMERIC(6, 2);
  v_max_hours NUMERIC(6, 2) := 4;
  v_outcome public.safety_assessment_outcome := 'SUITABLE_FOR_REVIEW';
  v_compliance public.safety_compliance_status := 'compliant';
  v_citation TEXT := 'FSSAI Surplus Food Regs (2019) / Codex CXC 39-1993';
  v_reasons TEXT[] := '{}';
  v_missing TEXT[] := '{}';
  v_warnings TEXT[] := '{}';
  v_guidance TEXT[] := '{}';
  v_cold BOOLEAN := FALSE;
  v_thermal BOOLEAN := FALSE;
BEGIN
  IF p_preparation_timestamp > v_now THEN
    RAISE EXCEPTION 'Preparation time cannot be set in the future.';
  END IF;

  IF p_temperature_celsius IS NOT NULL AND (p_temperature_celsius < -40 OR p_temperature_celsius > 120) THEN
    RAISE EXCEPTION 'Recorded temperature must be between -40°C and 120°C.';
  END IF;

  v_elapsed := pg_catalog.round(GREATEST(0, EXTRACT(EPOCH FROM (v_now - p_preparation_timestamp)) / 3600.0)::NUMERIC, 2);

  IF p_packaging_condition = 'damaged_packaging' THEN
    v_reasons := array_append(v_reasons, 'Packaging is damaged or unsealed. High risk of contamination.');
    v_outcome := 'REJECTED';
    v_compliance := 'rejected_unsafe';
  ELSIF NOT COALESCE(p_is_clean_packaged, FALSE) AND p_packaging_condition IS DISTINCT FROM 'food_grade_sealed' THEN
    v_warnings := array_append(v_warnings, 'Packaging is not verified as food-grade sealed.');
    v_outcome := 'NEEDS_REVIEW';
    v_compliance := 'incomplete_flagged';
  ELSE
    v_reasons := array_append(v_reasons, 'Packaging verified in food-grade containers.');
  END IF;

  IF NOT COALESCE(p_is_allergen_labelled, FALSE) THEN
    v_warnings := array_append(v_warnings, 'Allergen disclosures not marked on packaging.');
    IF v_outcome = 'SUITABLE_FOR_REVIEW' THEN
      v_outcome := 'NEEDS_REVIEW';
      IF v_compliance = 'compliant' THEN
        v_compliance := 'caution_urgent';
      END IF;
    END IF;
  END IF;

  CASE p_storage_condition
    WHEN 'hot_held' THEN
      v_max_hours := 4;
      v_thermal := TRUE;
      v_citation := 'FSSAI Schedule 4 Part II (Hot Holding)';
      v_guidance := array_append(v_guidance, 'Transport in insulated thermal carriers maintaining >= 65°C.');
      IF p_temperature_celsius IS NULL THEN
        v_missing := array_append(v_missing, 'Core temperature not logged for hot-held food.');
        IF v_outcome <> 'REJECTED' THEN
          v_outcome := 'INCOMPLETE_INFORMATION';
          v_compliance := 'incomplete_flagged';
        END IF;
      ELSIF p_temperature_celsius < 65 THEN
        v_reasons := array_append(v_reasons, pg_catalog.format('Temperature breach: %s°C is below 65°C minimum.', p_temperature_celsius));
        v_outcome := 'REJECTED';
        v_compliance := 'rejected_unsafe';
      END IF;
      IF v_elapsed > v_max_hours THEN
        v_reasons := array_append(v_reasons, 'Hot holding elapsed exceeds 4h operational limit.');
        v_outcome := 'REJECTED';
        v_compliance := 'rejected_unsafe';
      END IF;

    WHEN 'refrigerated' THEN
      v_max_hours := 48;
      v_cold := TRUE;
      v_citation := 'FSSAI Schedule 4 Part II (Cold Holding)';
      v_guidance := array_append(v_guidance, 'Transport in insulated cold carriers maintaining <= 5°C.');
      IF p_temperature_celsius IS NULL THEN
        v_missing := array_append(v_missing, 'Refrigerator temperature not logged for chilled storage.');
        IF v_outcome <> 'REJECTED' THEN
          v_outcome := 'INCOMPLETE_INFORMATION';
          v_compliance := 'incomplete_flagged';
        END IF;
      ELSIF p_temperature_celsius > 5 THEN
        v_reasons := array_append(v_reasons, pg_catalog.format('Temperature breach: %s°C exceeds 5°C cold limit.', p_temperature_celsius));
        v_outcome := 'REJECTED';
        v_compliance := 'rejected_unsafe';
      END IF;
      IF v_elapsed > v_max_hours THEN
        v_reasons := array_append(v_reasons, 'Refrigerated holding elapsed exceeds 48h limit.');
        v_outcome := 'REJECTED';
        v_compliance := 'rejected_unsafe';
      END IF;

    WHEN 'frozen' THEN
      v_max_hours := 720;
      v_cold := TRUE;
      v_citation := 'Codex Alimentarius CXC 39-1993';
      v_guidance := array_append(v_guidance, 'Transport frozen lots with cold packs maintaining <= -18°C.');
      IF p_temperature_celsius IS NULL THEN
        v_missing := array_append(v_missing, 'Frozen storage temperature not logged.');
        IF v_outcome <> 'REJECTED' THEN
          v_outcome := 'INCOMPLETE_INFORMATION';
          v_compliance := 'incomplete_flagged';
        END IF;
      ELSIF p_temperature_celsius > -18 THEN
        v_reasons := array_append(v_reasons, pg_catalog.format('Temperature breach: Frozen storage temperature (%s°C) exceeds -18°C limit.', p_temperature_celsius));
        v_outcome := 'REJECTED';
        v_compliance := 'rejected_unsafe';
      END IF;

    WHEN 'ambient' THEN
      IF p_food_category IN ('prepared_meals', 'dairy_chilled') THEN
        v_max_hours := 2;
        IF v_elapsed > v_max_hours THEN
          v_reasons := array_append(v_reasons, 'Perishable ambient exposure exceeds 2-hour danger-zone limit.');
          v_outcome := 'REJECTED';
          v_compliance := 'rejected_unsafe';
        ELSIF v_outcome = 'SUITABLE_FOR_REVIEW' THEN
          v_outcome := 'NEEDS_REVIEW';
          v_compliance := 'caution_urgent';
        END IF;
      ELSIF p_food_category = 'bakery_grains' THEN
        v_max_hours := 72;
      ELSIF p_food_category = 'fresh_produce' THEN
        v_max_hours := 120;
      ELSE
        v_max_hours := 720;
      END IF;
  END CASE;

  IF p_best_before_timestamp IS NOT NULL AND p_best_before_timestamp < v_now AND v_outcome = 'SUITABLE_FOR_REVIEW' THEN
    v_warnings := array_append(v_warnings, 'Best-before date has elapsed.');
    v_outcome := 'NEEDS_REVIEW';
    v_compliance := 'caution_urgent';
  END IF;

  safe_consume_until := p_preparation_timestamp + pg_catalog.make_interval(secs => (v_max_hours * 3600)::INTEGER);
  hours_since_preparation := v_elapsed;
  max_safe_holding_hours := v_max_hours;
  fssai_rule_citation := v_citation;
  compliance_status := v_compliance;
  assessment_outcome := v_outcome;
  assessment_reasons := v_reasons;
  missing_information := v_missing;
  warnings := v_warnings;
  handling_guidance := v_guidance;
  requires_cold_chain_transit := v_cold;
  requires_thermal_transit := v_thermal;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_server_safety_assessment(
  public.food_category, public.storage_condition, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compute_server_safety_assessment(
  public.food_category, public.storage_condition, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ
) TO authenticated;

-- 3. Harden create_donation_with_safety with payload conflict rejection & frozen temp parity
CREATE OR REPLACE FUNCTION public.create_donation_with_safety(
  p_food_name TEXT,
  p_food_category public.food_category,
  p_description TEXT,
  p_dietary_tags TEXT[],
  p_donor_estimated_kg NUMERIC,
  p_measured_kg NUMERIC,
  p_storage_condition public.storage_condition,
  p_temperature_celsius NUMERIC,
  p_temperature_unit TEXT,
  p_preparation_timestamp TIMESTAMPTZ,
  p_is_allergen_labelled BOOLEAN,
  p_is_clean_packaged BOOLEAN,
  p_packaging_condition public.packaging_condition,
  p_pickup_window_start TIMESTAMPTZ,
  p_pickup_window_end TIMESTAMPTZ,
  p_food_handling_notes TEXT DEFAULT NULL,
  p_best_before_timestamp TIMESTAMPTZ DEFAULT NULL,
  p_special_handling_notes TEXT DEFAULT NULL,
  p_photo_url TEXT DEFAULT NULL,
  p_client_request_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_org public.donor_organizations%ROWTYPE;
  v_existing public.donations%ROWTYPE;
  v_safety RECORD;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_temp_c NUMERIC;
  v_effective_kg NUMERIC;
  v_servings INTEGER;
  v_donation_id UUID;
  v_client_req_id TEXT := NULLIF(trim(COALESCE(p_client_request_id, '')), '');
  v_payload_hash TEXT;
BEGIN
  v_profile := public.require_verified_role_profile('donor');

  SELECT * INTO v_org
  FROM public.donor_organizations dorg
  WHERE dorg.owner_user_id = v_profile.id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donor organization profile not found.');
  END IF;

  IF v_org.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: Donor organization verification is required for this action.';
  END IF;

  v_temp_c := CASE
    WHEN p_temperature_celsius IS NULL THEN NULL
    WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN pg_catalog.round(((p_temperature_celsius - 32.0) * (5.0 / 9.0))::NUMERIC, 2)
    ELSE pg_catalog.round(p_temperature_celsius::NUMERIC, 2)
  END;

  IF v_client_req_id IS NOT NULL THEN
    v_payload_hash := pg_catalog.encode(
      pg_catalog.sha256(
        pg_catalog.convert_to(
          jsonb_build_object(
            'food_name', COALESCE(trim(p_food_name), ''),
            'food_category', p_food_category::TEXT,
            'description', COALESCE(trim(p_description), ''),
            'dietary_tags', COALESCE(p_dietary_tags, '{}'),
            'donor_estimated_kg', p_donor_estimated_kg,
            'measured_kg', p_measured_kg,
            'storage_condition', p_storage_condition::TEXT,
            'temp_c', v_temp_c,
            'prep_ts', pg_catalog.to_char(p_preparation_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'allergen_labelled', COALESCE(p_is_allergen_labelled, FALSE),
            'clean_packaged', COALESCE(p_is_clean_packaged, FALSE),
            'packaging_condition', p_packaging_condition::TEXT,
            'pickup_end', pg_catalog.to_char(p_pickup_window_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'handling_notes', COALESCE(p_food_handling_notes, ''),
            'best_before', COALESCE(pg_catalog.to_char(p_best_before_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), ''),
            'special_notes', COALESCE(p_special_handling_notes, '')
          )::TEXT,
          'UTF8'
        )
      ),
      'hex'
    );

    SELECT * INTO v_existing
    FROM public.donations d
    WHERE d.donor_id = v_profile.id AND d.client_request_id = v_client_req_id;
    IF FOUND THEN
      IF v_existing.request_payload_hash IS NOT NULL
         AND v_existing.request_payload_hash IS DISTINCT FROM v_payload_hash THEN
        RETURN jsonb_build_object(
          'success', false,
          'error', 'Idempotency conflict: This request ID was already used with different donation details.'
        );
      END IF;
      RETURN jsonb_build_object(
        'success', true,
        'donation_id', v_existing.id,
        'status', v_existing.status,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  IF COALESCE(trim(p_food_name), '') = '' OR char_length(trim(p_food_name)) < 2 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Food name must be at least 2 characters.');
  END IF;

  IF p_donor_estimated_kg IS NULL OR p_donor_estimated_kg <= 0 OR p_donor_estimated_kg > 1000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Estimated surplus weight must be between 0.01 and 1000 kg.');
  END IF;

  IF p_measured_kg IS NOT NULL AND (p_measured_kg <= 0 OR p_measured_kg > 1000) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Measured weight must be between 0.01 and 1000 kg.');
  END IF;

  IF p_pickup_window_end <= p_pickup_window_start OR p_pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Pickup deadline must be in the future and after pickup start.');
  END IF;

  IF NOT COALESCE(p_is_allergen_labelled, FALSE) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Allergen disclosure confirmation is required.');
  END IF;

  IF NOT COALESCE(p_is_clean_packaged, FALSE) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sanitized container packaging confirmation is required.');
  END IF;

  IF p_food_category IN ('dairy_chilled', 'packaged_dry') AND p_best_before_timestamp IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Best-before date is required for dairy and packaged dry food.');
  END IF;

  IF (p_food_category IN ('prepared_meals', 'dairy_chilled') OR p_storage_condition IN ('hot_held', 'refrigerated', 'frozen'))
     AND v_temp_c IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'A recorded temperature measurement is required for this category and storage condition.');
  END IF;

  SELECT * INTO v_safety
  FROM public.compute_server_safety_assessment(
    p_food_category,
    p_storage_condition,
    v_temp_c,
    p_preparation_timestamp,
    p_is_allergen_labelled,
    p_is_clean_packaged,
    p_packaging_condition,
    p_best_before_timestamp
  );

  IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', pg_catalog.format(
        'Food safety criteria not met (%s): %s',
        v_safety.assessment_outcome,
        COALESCE(NULLIF(array_to_string(v_safety.assessment_reasons || v_safety.missing_information, ' '), ''), 'Required safety conditions failed.')
      )
    );
  END IF;

  IF p_pickup_window_end > v_safety.safe_consume_until THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Pickup deadline exceeds the calculated safe holding window.'
    );
  END IF;

  v_effective_kg := COALESCE(p_measured_kg, p_donor_estimated_kg);
  v_servings := pg_catalog.round(v_effective_kg / 0.35)::INTEGER;

  BEGIN
    INSERT INTO public.donations (
      origin, donor_id, donor_org_id, donor_name_snapshot, donor_type, donor_address, donor_lat, donor_lng,
      food_name, food_category, description, dietary_tags,
      donor_estimated_kg, measured_kg, servings_estimate,
      pickup_window_start, pickup_window_end, special_handling_notes, photo_url, client_request_id, request_payload_hash, status, created_at, updated_at
    )
    VALUES (
      'user_created',
      v_profile.id,
      v_org.id,
      v_org.organization_name,
      v_org.organization_type,
      v_org.address,
      v_org.lat,
      v_org.lng,
      trim(p_food_name),
      p_food_category,
      COALESCE(trim(p_description), ''),
      COALESCE(p_dietary_tags, '{}'),
      p_donor_estimated_kg,
      p_measured_kg,
      v_servings,
      p_pickup_window_start,
      p_pickup_window_end,
      p_special_handling_notes,
      p_photo_url,
      v_client_req_id,
      v_payload_hash,
      'available',
      v_now,
      v_now
    )
    RETURNING id INTO v_donation_id;
  EXCEPTION
    WHEN unique_violation THEN
      IF v_client_req_id IS NOT NULL THEN
        SELECT * INTO v_existing
        FROM public.donations d
        WHERE d.donor_id = v_profile.id AND d.client_request_id = v_client_req_id;
        IF FOUND THEN
          IF v_existing.request_payload_hash IS NOT NULL
             AND v_existing.request_payload_hash IS DISTINCT FROM v_payload_hash THEN
            RETURN jsonb_build_object(
              'success', false,
              'error', 'Idempotency conflict: This request ID was already used with different donation details.'
            );
          END IF;
          RETURN jsonb_build_object(
            'success', true,
            'donation_id', v_existing.id,
            'status', v_existing.status,
            'idempotent_replay', true
          );
        END IF;
      END IF;
      RAISE;
  END;

  INSERT INTO public.donation_private_contacts (donation_id, donor_contact_phone)
  VALUES (v_donation_id, v_org.contact_phone);

  INSERT INTO public.food_safety_assessments (
    donation_id, storage_condition, temperature_celsius, temperature_unit, preparation_timestamp,
    safe_consume_until, hours_since_preparation, max_safe_holding_hours, fssai_rule_citation,
    is_allergen_labelled, is_clean_packaged, packaging_condition, food_handling_notes, best_before_timestamp,
    compliance_status, assessment_outcome, assessment_reasons, missing_information, warnings,
    handling_guidance, safety_notes, requires_cold_chain_transit, requires_thermal_transit, assessed_at
  )
  VALUES (
    v_donation_id,
    p_storage_condition,
    v_temp_c,
    CASE WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN 'fahrenheit' ELSE 'celsius' END,
    p_preparation_timestamp,
    v_safety.safe_consume_until,
    v_safety.hours_since_preparation,
    v_safety.max_safe_holding_hours,
    v_safety.fssai_rule_citation,
    p_is_allergen_labelled,
    p_is_clean_packaged,
    p_packaging_condition,
    p_food_handling_notes,
    p_best_before_timestamp,
    v_safety.compliance_status,
    v_safety.assessment_outcome,
    v_safety.assessment_reasons,
    v_safety.missing_information,
    v_safety.warnings,
    v_safety.handling_guidance,
    v_safety.assessment_reasons || v_safety.warnings || v_safety.missing_information,
    v_safety.requires_cold_chain_transit,
    v_safety.requires_thermal_transit,
    v_now
  );

  INSERT INTO public.food_safety_history (
    donation_id, previous_outcome, new_outcome, reasons, warnings, missing_information, changes_summary, assessed_at
  )
  VALUES (
    v_donation_id,
    NULL,
    v_safety.assessment_outcome,
    v_safety.assessment_reasons,
    v_safety.warnings,
    v_safety.missing_information,
    'Initial food safety assessment generated upon listing creation.',
    v_now
  );

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (
    v_donation_id,
    'available',
    v_profile.id,
    v_org.organization_name,
    pg_catalog.format('Surplus published (%s). Est. %s portions.', v_safety.assessment_outcome, v_servings),
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    v_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_org.organization_name,
    'donor',
    'donation_created',
    jsonb_build_object('foodName', trim(p_food_name), 'category', p_food_category, 'estimatedKg', p_donor_estimated_kg, 'safetyOutcome', v_safety.assessment_outcome),
    pg_catalog.format('Surplus food created: %s (%s kg)', trim(p_food_name), p_donor_estimated_kg),
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'donation_id', v_donation_id,
    'status', 'available',
    'safety_outcome', v_safety.assessment_outcome,
    'idempotent_replay', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_donation_with_safety(
  TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT,
  TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ,
  TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_donation_with_safety(
  TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT,
  TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ,
  TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT
) TO authenticated;

-- 4. Update update_donation_with_safety with frozen temperature requirement & expired hold pruning
CREATE OR REPLACE FUNCTION public.update_donation_with_safety(
  p_donation_id UUID,
  p_food_name TEXT,
  p_food_category public.food_category,
  p_description TEXT,
  p_dietary_tags TEXT[],
  p_donor_estimated_kg NUMERIC,
  p_measured_kg NUMERIC,
  p_storage_condition public.storage_condition,
  p_temperature_celsius NUMERIC,
  p_temperature_unit TEXT,
  p_preparation_timestamp TIMESTAMPTZ,
  p_is_allergen_labelled BOOLEAN,
  p_is_clean_packaged BOOLEAN,
  p_packaging_condition public.packaging_condition,
  p_pickup_window_start TIMESTAMPTZ,
  p_pickup_window_end TIMESTAMPTZ,
  p_food_handling_notes TEXT DEFAULT NULL,
  p_best_before_timestamp TIMESTAMPTZ DEFAULT NULL,
  p_special_handling_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_org public.donor_organizations%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_prev_safety public.food_safety_assessments%ROWTYPE;
  v_safety RECORD;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_temp_c NUMERIC;
  v_effective_kg NUMERIC;
  v_servings INTEGER;
BEGIN
  v_profile := public.require_verified_role_profile('donor');

  SELECT * INTO v_org
  FROM public.donor_organizations dorg
  WHERE dorg.owner_user_id = v_profile.id;

  IF NOT FOUND OR v_org.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: Donor organization verification is required for this action.';
  END IF;

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.donor_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: You can only edit your own donations.');
  END IF;

  -- Prune expired temporary holds so they never block valid donor updates
  DELETE FROM public.reservation_holds WHERE donation_id = p_donation_id AND lock_expires_at <= v_now;

  IF v_donation.status <> 'available'
     OR EXISTS (SELECT 1 FROM public.reservations r WHERE r.donation_id = p_donation_id AND r.status = 'active')
     OR EXISTS (SELECT 1 FROM public.reservation_holds rh WHERE rh.donation_id = p_donation_id AND rh.lock_expires_at > v_now) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only unreserved available listings without an active NGO hold may be modified.');
  END IF;

  IF COALESCE(trim(p_food_name), '') = '' OR char_length(trim(p_food_name)) < 2 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Food name must be at least 2 characters.');
  END IF;

  IF p_donor_estimated_kg IS NULL OR p_donor_estimated_kg <= 0 OR p_donor_estimated_kg > 1000 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Estimated surplus weight must be between 0.01 and 1000 kg.');
  END IF;

  IF p_measured_kg IS NOT NULL AND (p_measured_kg <= 0 OR p_measured_kg > 1000) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Measured weight must be between 0.01 and 1000 kg.');
  END IF;

  IF p_pickup_window_end <= p_pickup_window_start OR p_pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Pickup deadline must be in the future and after pickup start.');
  END IF;

  IF NOT COALESCE(p_is_allergen_labelled, FALSE) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Allergen disclosure confirmation is required.');
  END IF;

  IF NOT COALESCE(p_is_clean_packaged, FALSE) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sanitized container packaging confirmation is required.');
  END IF;

  IF p_food_category IN ('dairy_chilled', 'packaged_dry') AND p_best_before_timestamp IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Best-before date is required for dairy and packaged dry food.');
  END IF;

  v_temp_c := CASE
    WHEN p_temperature_celsius IS NULL THEN NULL
    WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN pg_catalog.round(((p_temperature_celsius - 32.0) * (5.0 / 9.0))::NUMERIC, 2)
    ELSE pg_catalog.round(p_temperature_celsius::NUMERIC, 2)
  END;

  IF (p_food_category IN ('prepared_meals', 'dairy_chilled') OR p_storage_condition IN ('hot_held', 'refrigerated', 'frozen'))
     AND v_temp_c IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'A recorded temperature measurement is required for this category and storage condition.');
  END IF;

  SELECT * INTO v_safety
  FROM public.compute_server_safety_assessment(
    p_food_category,
    p_storage_condition,
    v_temp_c,
    p_preparation_timestamp,
    p_is_allergen_labelled,
    p_is_clean_packaged,
    p_packaging_condition,
    p_best_before_timestamp
  );

  IF v_safety.assessment_outcome IN ('REJECTED', 'INCOMPLETE_INFORMATION') THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', pg_catalog.format(
        'Food safety criteria not met (%s): %s',
        v_safety.assessment_outcome,
        COALESCE(NULLIF(array_to_string(v_safety.assessment_reasons || v_safety.missing_information, ' '), ''), 'Required safety conditions failed.')
      )
    );
  END IF;

  IF p_pickup_window_end > v_safety.safe_consume_until THEN
    RETURN jsonb_build_object('success', false, 'error', 'Pickup deadline exceeds the calculated safe holding window.');
  END IF;

  SELECT * INTO v_prev_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id FOR UPDATE;

  v_effective_kg := COALESCE(p_measured_kg, p_donor_estimated_kg);
  v_servings := pg_catalog.round(v_effective_kg / 0.35)::INTEGER;

  UPDATE public.donations
  SET food_name = trim(p_food_name),
      food_category = p_food_category,
      description = COALESCE(trim(p_description), ''),
      dietary_tags = COALESCE(p_dietary_tags, '{}'),
      donor_estimated_kg = p_donor_estimated_kg,
      measured_kg = p_measured_kg,
      servings_estimate = v_servings,
      pickup_window_start = p_pickup_window_start,
      pickup_window_end = p_pickup_window_end,
      special_handling_notes = p_special_handling_notes,
      updated_at = v_now
  WHERE id = p_donation_id;

  UPDATE public.food_safety_assessments
  SET storage_condition = p_storage_condition,
      temperature_celsius = v_temp_c,
      temperature_unit = CASE WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN 'fahrenheit' ELSE 'celsius' END,
      preparation_timestamp = p_preparation_timestamp,
      safe_consume_until = v_safety.safe_consume_until,
      hours_since_preparation = v_safety.hours_since_preparation,
      max_safe_holding_hours = v_safety.max_safe_holding_hours,
      fssai_rule_citation = v_safety.fssai_rule_citation,
      is_allergen_labelled = p_is_allergen_labelled,
      is_clean_packaged = p_is_clean_packaged,
      packaging_condition = p_packaging_condition,
      food_handling_notes = p_food_handling_notes,
      best_before_timestamp = p_best_before_timestamp,
      compliance_status = v_safety.compliance_status,
      assessment_outcome = v_safety.assessment_outcome,
      assessment_reasons = v_safety.assessment_reasons,
      missing_information = v_safety.missing_information,
      warnings = v_safety.warnings,
      handling_guidance = v_safety.handling_guidance,
      safety_notes = v_safety.assessment_reasons || v_safety.warnings || v_safety.missing_information,
      requires_cold_chain_transit = v_safety.requires_cold_chain_transit,
      requires_thermal_transit = v_safety.requires_thermal_transit,
      assessed_at = v_now
  WHERE donation_id = p_donation_id;

  INSERT INTO public.food_safety_history (
    donation_id, previous_outcome, new_outcome, reasons, warnings, missing_information, changes_summary, assessed_at
  )
  VALUES (
    p_donation_id,
    v_prev_safety.assessment_outcome,
    v_safety.assessment_outcome,
    v_safety.assessment_reasons,
    v_safety.warnings,
    v_safety.missing_information,
    'Listing edited by donor and safety assessment re-evaluated.',
    v_now
  );

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_donation.donor_name_snapshot,
    'donor',
    'donation_updated',
    jsonb_build_object('foodName', trim(p_food_name), 'estimatedKg', p_donor_estimated_kg, 'safetyOutcome', v_safety.assessment_outcome),
    pg_catalog.format('Surplus listing updated: %s', trim(p_food_name)),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'donation_id', p_donation_id, 'safety_outcome', v_safety.assessment_outcome);
END;
$$;

REVOKE ALL ON FUNCTION public.update_donation_with_safety(
  UUID, TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT,
  TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ,
  TEXT, TIMESTAMPTZ, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_donation_with_safety(
  UUID, TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT,
  TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ,
  TEXT, TIMESTAMPTZ, TEXT
) TO authenticated;

