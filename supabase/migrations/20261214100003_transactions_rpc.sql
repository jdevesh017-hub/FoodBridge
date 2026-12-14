-- FoodBridge Phase 9B: Hardened Atomic Transactions, Safety Enforcement, and Email-Confirmed Onboarding
-- Migration: 20261214100003_transactions_rpc.sql
-- Depends on: 20261214100001_schema.sql, 20261214100002_rls_policies.sql

-- ---------------------------------------------------------------------------
-- 1. Pure Lifecycle & Auth Verification Helpers (SET search_path = '')
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_lifecycle_transition(
  p_current public.donation_status,
  p_next public.donation_status
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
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

-- Central authenticated + email-confirmed + role + verification gate for operational RPCs
CREATE OR REPLACE FUNCTION public.require_verified_role_profile(
  p_required_role public.user_role DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_confirmed_at TIMESTAMPTZ;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT u.email_confirmed_at INTO v_confirmed_at
  FROM auth.users u
  WHERE u.id = v_uid;

  IF v_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Email verification required before performing operations.';
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not initialized.';
  END IF;

  IF p_required_role IS NOT NULL AND v_profile.role <> p_required_role THEN
    RAISE EXCEPTION 'Permission denied: Action requires % role.', p_required_role;
  END IF;

  IF v_profile.verified IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Account verification pending: Verified account status is required for this action.';
  END IF;

  RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public.require_verified_role_profile(public.user_role) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. Email-Confirmed Account Onboarding (Trigger + Authenticated RPC)
-- ---------------------------------------------------------------------------

-- Fires strictly after auth.users.email_confirmed_at is set; never pre-verifies accounts.
CREATE OR REPLACE FUNCTION public.handle_confirmed_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_meta JSONB := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb);
  v_role_txt TEXT := NULLIF(trim(COALESCE(v_meta ->> 'role', '')), '');
  v_role public.user_role;
  v_full_name TEXT := NULLIF(trim(COALESCE(v_meta ->> 'full_name', '')), '');
  v_phone TEXT := NULLIF(trim(COALESCE(v_meta ->> 'phone', '')), '');
  v_address TEXT := NULLIF(trim(COALESCE(v_meta ->> 'address', '')), '');
  v_lat DOUBLE PRECISION;
  v_lng DOUBLE PRECISION;
  v_org_name TEXT := NULLIF(trim(COALESCE(v_meta ->> 'organization_name', '')), '');
  v_org_type_txt TEXT := NULLIF(trim(COALESCE(v_meta ->> 'organization_type', '')), '');
  v_org_type public.donor_org_type := 'restaurant';
  v_ngo_reg TEXT := NULLIF(trim(COALESCE(v_meta ->> 'ngo_registration_number', '')), '');
  v_radius DOUBLE PRECISION := 10;
BEGIN
  IF NEW.email_confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.email_confirmed_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Skip partial sign-ups lacking complete role metadata; user completes via register_user_profile RPC
  IF v_role_txt NOT IN ('donor', 'ngo', 'volunteer')
     OR v_full_name IS NULL
     OR v_phone IS NULL
     OR v_address IS NULL THEN
    RETURN NEW;
  END IF;

  v_role := v_role_txt::public.user_role;
  v_lat := NULLIF(v_meta ->> 'lat', '')::DOUBLE PRECISION;
  v_lng := NULLIF(v_meta ->> 'lng', '')::DOUBLE PRECISION;

  IF v_lat IS NULL OR v_lng IS NULL OR v_lat < -90 OR v_lat > 90 OR v_lng < -180 OR v_lng > 180 THEN
    RETURN NEW;
  END IF;

  IF v_role = 'donor' AND v_org_name IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_role = 'ngo' AND (v_org_name IS NULL OR v_ngo_reg IS NULL) THEN
    RETURN NEW;
  END IF;

  IF v_org_type_txt IN ('restaurant', 'hotel', 'canteen', 'caterer', 'supermarket', 'bakery') THEN
    v_org_type := v_org_type_txt::public.donor_org_type;
  END IF;

  IF NULLIF(v_meta ->> 'service_radius_km', '') IS NOT NULL THEN
    v_radius := GREATEST(1, LEAST(200, (v_meta ->> 'service_radius_km')::DOUBLE PRECISION));
  END IF;

  INSERT INTO public.profiles (id, email, role, full_name, phone, address, lat, lng, verified)
  VALUES (NEW.id, NEW.email, v_role, v_full_name, v_phone, v_address, v_lat, v_lng, FALSE)
  ON CONFLICT (id) DO NOTHING;

  IF v_role = 'donor' THEN
    INSERT INTO public.donor_organizations (owner_user_id, organization_name, organization_type, address, lat, lng, contact_phone, verified)
    VALUES (NEW.id, v_org_name, v_org_type, v_address, v_lat, v_lng, v_phone, FALSE)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF v_role = 'ngo' THEN
    INSERT INTO public.ngo_organizations (owner_user_id, organization_name, ngo_registration_number, address, lat, lng, contact_phone, verified)
    VALUES (NEW.id, v_org_name, v_ngo_reg, v_address, v_lat, v_lng, v_phone, FALSE)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF v_role = 'volunteer' THEN
    INSERT INTO public.volunteer_profiles (user_id, service_radius_km, is_active)
    VALUES (NEW.id, v_radius, TRUE)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_on_auth_user_confirmed ON auth.users;
CREATE TRIGGER trg_on_auth_user_confirmed
  AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_confirmed_auth_user();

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
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT;
  v_confirmed_at TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a FoodBridge profile.';
  END IF;

  SELECT u.email, u.email_confirmed_at
  INTO v_email, v_confirmed_at
  FROM auth.users u
  WHERE u.id = v_uid;

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Auth user record not found.';
  END IF;

  IF v_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Please verify your email address before creating your FoodBridge profile.';
  END IF;

  IF p_lat < -90 OR p_lat > 90 OR p_lng < -180 OR p_lng > 180 THEN
    RAISE EXCEPTION 'Valid geographic coordinates are required.';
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
    VALUES (v_uid, GREATEST(1, LEAST(200, COALESCE(NULLIF(p_service_radius_km, 0), 10))), TRUE)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('success', true, 'user_id', v_uid, 'role', p_role, 'verified', false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Server-Side Food Safety Evaluation & Atomic Donation Creation / Edits
-- ---------------------------------------------------------------------------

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
      IF p_temperature_celsius IS NOT NULL AND p_temperature_celsius > -18 THEN
        v_warnings := array_append(v_warnings, pg_catalog.format('Frozen storage temperature (%s°C) exceeds -18°C.', p_temperature_celsius));
        IF v_outcome = 'SUITABLE_FOR_REVIEW' THEN
          v_outcome := 'NEEDS_REVIEW';
          v_compliance := 'caution_urgent';
        END IF;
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

REVOKE ALL ON FUNCTION public.compute_server_safety_assessment(public.food_category, public.storage_condition, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ) FROM PUBLIC;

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
  p_photo_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_org public.donor_organizations%ROWTYPE;
  v_safety RECORD;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_temp_c NUMERIC;
  v_effective_kg NUMERIC;
  v_servings INTEGER;
  v_donation_id UUID;
BEGIN
  v_profile := public.require_verified_role_profile('donor');

  SELECT * INTO v_org
  FROM public.donor_organizations dorg
  WHERE dorg.owner_user_id = v_profile.id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donor organization profile not found.');
  END IF;

  IF COALESCE(trim(p_food_name), '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Food name is required.');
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

  v_temp_c := CASE
    WHEN p_temperature_celsius IS NULL THEN NULL
    WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN pg_catalog.round(((p_temperature_celsius - 32.0) * (5.0 / 9.0))::NUMERIC, 2)
    ELSE pg_catalog.round(p_temperature_celsius::NUMERIC, 2)
  END;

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

  IF v_safety.assessment_outcome = 'REJECTED' THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', pg_catalog.format('Food safety criteria not met (REJECTED): %s', array_to_string(v_safety.assessment_reasons, ' '))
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

  INSERT INTO public.donations (
    origin, donor_id, donor_org_id, donor_name_snapshot, donor_type, donor_address, donor_lat, donor_lng,
    food_name, food_category, description, dietary_tags,
    donor_estimated_kg, measured_kg, servings_estimate,
    pickup_window_start, pickup_window_end, special_handling_notes, photo_url, status, created_at, updated_at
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
    'available',
    v_now,
    v_now
  )
  RETURNING id INTO v_donation_id;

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

  RETURN jsonb_build_object('success', true, 'donation_id', v_donation_id, 'status', 'available', 'safety_outcome', v_safety.assessment_outcome);
END;
$$;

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
  v_donation public.donations%ROWTYPE;
  v_prev_safety public.food_safety_assessments%ROWTYPE;
  v_safety RECORD;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_temp_c NUMERIC;
  v_effective_kg NUMERIC;
  v_servings INTEGER;
BEGIN
  v_profile := public.require_verified_role_profile('donor');

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.donor_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: You can only edit your own donations.');
  END IF;

  IF v_donation.status <> 'available' OR EXISTS (
    SELECT 1 FROM public.reservations r WHERE r.donation_id = p_donation_id AND r.status = 'active'
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Only unreserved available listings may be modified.');
  END IF;

  IF p_pickup_window_end <= p_pickup_window_start OR p_pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Pickup deadline must be in the future and after pickup start.');
  END IF;

  v_temp_c := CASE
    WHEN p_temperature_celsius IS NULL THEN NULL
    WHEN lower(COALESCE(p_temperature_unit, 'celsius')) = 'fahrenheit' THEN pg_catalog.round(((p_temperature_celsius - 32.0) * (5.0 / 9.0))::NUMERIC, 2)
    ELSE pg_catalog.round(p_temperature_celsius::NUMERIC, 2)
  END;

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

  IF v_safety.assessment_outcome = 'REJECTED' THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Food safety criteria not met (REJECTED): %s', array_to_string(v_safety.assessment_reasons, ' ')));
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

CREATE OR REPLACE FUNCTION public.cancel_donation_by_donor(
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
  v_donation public.donations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('donor');

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Donation not found.');
  END IF;

  IF v_donation.donor_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: You can only cancel your own donations.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'cancelled_by_donor') THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Cannot cancel donation in status %s.', v_donation.status));
  END IF;

  DELETE FROM public.reservation_holds WHERE donation_id = p_donation_id;

  UPDATE public.reservations
  SET status = 'cancelled', release_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by donor'), released_at = v_now, updated_at = v_now
  WHERE donation_id = p_donation_id AND status = 'active';

  UPDATE public.volunteer_assignments
  SET status = 'cancelled_by_volunteer', cancellation_reason = 'Cancelled by donor before pickup', cancelled_at = v_now, updated_at = v_now
  WHERE donation_id = p_donation_id AND status = 'active';

  UPDATE public.donations
  SET status = 'cancelled_by_donor', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'cancelled_by_donor', v_profile.id, v_donation.donor_name_snapshot, COALESCE(NULLIF(trim(p_reason), ''), 'Cancelled by donor'), v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_donation.donor_name_snapshot,
    'donor',
    'donation_cancelled',
    jsonb_build_object('reason', p_reason),
    COALESCE(NULLIF(trim(p_reason), ''), 'Donation cancelled by donor'),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'status', 'cancelled_by_donor');
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reservation Lease Hold Acquire & Release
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
  v_donation public.donations%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_hold public.reservation_holds%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_expires TIMESTAMPTZ;
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 90), 15), 300);
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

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
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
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
    v_profile.full_name,
    'ngo',
    'reservation_locked',
    jsonb_build_object('leaseSeconds', v_ttl, 'expiresAt', v_expires),
    pg_catalog.format('Atomic reservation lease held for %ss', v_ttl),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'expires_at', v_expires);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_reservation_lock(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

  DELETE FROM public.reservation_holds
  WHERE donation_id = p_donation_id AND ngo_id = v_profile.id;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Confirm & Release NGO Reservation
-- ---------------------------------------------------------------------------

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
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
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
  v_donation public.donations%ROWTYPE;
  v_res public.reservations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('ngo');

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

-- ---------------------------------------------------------------------------
-- 6. Volunteer Acceptance, Mandatory Pickup Temp Checks, Cancel & Discrepancy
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
  v_safety public.food_safety_assessments%ROWTYPE;
  v_assignment_id UUID;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('volunteer');

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  IF v_donation.status NOT IN ('reserved', 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Task is not available for assignment (status: %s).', v_donation.status));
  END IF;

  IF EXISTS (SELECT 1 FROM public.discrepancy_reports dr WHERE dr.donation_id = p_donation_id AND dr.resolution_status = 'open') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery while an issue or dispute is unresolved.');
  END IF;

  IF v_donation.pickup_window_end <= v_now THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: pickup window has expired.');
  END IF;

  SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot accept delivery: food safety assessment is missing.');
  END IF;
  IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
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
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_safety public.food_safety_assessments%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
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

  IF NOT public.validate_lifecycle_transition(v_donation.status, p_next_status) THEN
    RETURN jsonb_build_object('success', false, 'error', pg_catalog.format('Invalid lifecycle transition from %s to %s.', v_donation.status, p_next_status));
  END IF;

  IF p_next_status = 'picked_up' THEN
    SELECT * INTO v_safety FROM public.food_safety_assessments f WHERE f.donation_id = p_donation_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: food safety assessment is missing.');
    END IF;
    IF v_safety.assessment_outcome = 'REJECTED' OR v_safety.compliance_status = 'rejected_unsafe' THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: batch safety screening did not pass.');
    END IF;
    IF v_safety.safe_consume_until <= v_now THEN
      RETURN jsonb_build_object('success', false, 'error', 'Pickup blocked: calculated holding deadline has expired.');
    END IF;

    -- Mandatory pickup temperature enforcement for hot-held, refrigerated, and frozen lots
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
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_assignment public.volunteer_assignments%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile('volunteer');

  SELECT * INTO v_donation FROM public.donations d WHERE d.id = p_donation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Task not found.');
  END IF;

  SELECT * INTO v_assignment FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status = 'active'
  FOR UPDATE;

  IF NOT FOUND OR v_assignment.volunteer_id <> v_profile.id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized: Only the assigned volunteer can cancel this assignment.');
  END IF;

  IF NOT public.validate_lifecycle_transition(v_donation.status, 'volunteer_cancelled') THEN
    RETURN jsonb_build_object('success', false, 'error', 'Cannot cancel assignment after food pickup has been confirmed.');
  END IF;

  UPDATE public.volunteer_assignments
  SET status = 'cancelled_by_volunteer', cancellation_reason = p_reason, cancelled_at = v_now, updated_at = v_now
  WHERE id = v_assignment.id;

  UPDATE public.donations
  SET status = 'volunteer_cancelled', updated_at = v_now
  WHERE id = p_donation_id;

  INSERT INTO public.delivery_lifecycle_events (donation_id, status, actor_user_id, actor_label, note, occurred_at)
  VALUES (p_donation_id, 'volunteer_cancelled', v_profile.id, v_assignment.volunteer_name_snapshot, p_reason, v_now);

  INSERT INTO public.audit_logs (entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note, occurred_at)
  VALUES (
    p_donation_id::TEXT,
    'donation',
    v_profile.id,
    v_assignment.volunteer_name_snapshot,
    'volunteer',
    'volunteer_cancelled',
    jsonb_build_object('reason', p_reason),
    pg_catalog.format('Volunteer released assignment: %s', p_reason),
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
SET search_path = ''
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_donation public.donations%ROWTYPE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  v_profile := public.require_verified_role_profile(NULL);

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

-- ---------------------------------------------------------------------------
-- 7. Atomic NGO Receipt Confirmation & Strictly Scoped Contact Retrieval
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

  IF p_received_kg IS NULL OR p_received_kg <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Enter a valid received quantity greater than 0 kg.');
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

-- Returns operational contact phone numbers strictly for active participants of the batch
CREATE OR REPLACE FUNCTION public.get_donation_contact_info(p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_donor_phone TEXT;
  v_ngo_phone TEXT;
  v_vol_phone TEXT;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_donation_contact_viewer(p_donation_id) THEN
    RAISE EXCEPTION 'Forbidden: Contact details are accessible only to active donation participants.';
  END IF;

  SELECT dpc.donor_contact_phone INTO v_donor_phone
  FROM public.donation_private_contacts dpc
  WHERE dpc.donation_id = p_donation_id;

  SELECT p.phone INTO v_ngo_phone
  FROM public.reservations r
  JOIN public.profiles p ON p.id = r.ngo_id
  WHERE r.donation_id = p_donation_id AND r.status IN ('active', 'completed')
  LIMIT 1;

  SELECT va.volunteer_phone_snapshot INTO v_vol_phone
  FROM public.volunteer_assignments va
  WHERE va.donation_id = p_donation_id AND va.status IN ('active', 'completed')
  LIMIT 1;

  RETURN jsonb_build_object(
    'donorContactPhone', v_donor_phone,
    'ngoContactPhone', v_ngo_phone,
    'volunteerPhone', v_vol_phone
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Privacy-Safe Public Aggregate Impact Summary (Zero PII Exposed)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_public_impact_summary()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'totalSurplusKgDiverted', COALESCE(pg_catalog.round(SUM(delivered_kg)::NUMERIC, 2), 0),
    'totalMealsRedistributed', COALESCE(SUM(estimated_meals), 0),
    'co2EquivalentPreventedKg', COALESCE(pg_catalog.round(SUM(estimated_co2e_kg)::NUMERIC, 2), 0),
    'completedRescuesCount', COUNT(*),
    'participatingDonorsCount', COUNT(DISTINCT donor_id),
    'participatingNgosCount', COUNT(DISTINCT ngo_id),
    'activeVolunteersCount', COUNT(DISTINCT volunteer_id)
  )
  FROM public.delivery_receipts
  WHERE is_demo_data = FALSE;
$$;

-- Explicit minimal execution privileges
REVOKE ALL ON FUNCTION public.validate_lifecycle_transition(public.donation_status, public.donation_status) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_lifecycle_transition(public.donation_status, public.donation_status) TO authenticated;

REVOKE ALL ON FUNCTION public.handle_confirmed_auth_user() FROM PUBLIC;

REVOKE ALL ON FUNCTION public.register_user_profile(public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_user_profile(public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION) TO authenticated;

REVOKE ALL ON FUNCTION public.create_donation_with_safety(TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_donation_with_safety(TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.update_donation_with_safety(UUID, TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_donation_with_safety(UUID, TEXT, public.food_category, TEXT, TEXT[], NUMERIC, NUMERIC, public.storage_condition, NUMERIC, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN, public.packaging_condition, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.cancel_donation_by_donor(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_donation_by_donor(UUID, TEXT) TO authenticated;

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

REVOKE ALL ON FUNCTION public.get_donation_contact_info(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_donation_contact_info(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.get_public_impact_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_impact_summary() TO anon, authenticated;
