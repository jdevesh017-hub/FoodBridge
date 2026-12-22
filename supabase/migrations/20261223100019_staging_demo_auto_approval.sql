-- FoodBridge Temporary Staging Demonstration Auto-Approval
-- Migration: 20261223100019_staging_demo_auto_approval.sql
--
-- Restricts automatic participant approval strictly to the temporary college
-- demonstration window on foodbridge-staging via a server-only toggle table
-- and expiry timestamp. Preserves all RLS, column grants, anti-escalation
-- triggers, administrator membership checks, and suspended/rejected review holds.

CREATE TABLE IF NOT EXISTS public.demo_auto_approval_config (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id = TRUE),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.demo_auto_approval_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.demo_auto_approval_config FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.demo_auto_approval_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.demo_auto_approval_config TO service_role;

INSERT INTO public.demo_auto_approval_config (id, enabled, expires_at, reason)
VALUES (
  TRUE,
  TRUE,
  TIMESTAMPTZ '2026-12-25 00:00:00+05:30',
  'Temporary college presentation staging demonstration (foodbridge-staging only).'
)
ON CONFLICT (id) DO UPDATE
SET enabled = EXCLUDED.enabled,
    expires_at = EXCLUDED.expires_at,
    reason = EXCLUDED.reason,
    updated_at = pg_catalog.now();

CREATE OR REPLACE FUNCTION public.is_staging_demo_auto_approval_active()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.demo_auto_approval_config c
    WHERE c.id = TRUE
      AND c.enabled = TRUE
      AND pg_catalog.now() < c.expires_at
  );
$$;

REVOKE ALL ON FUNCTION public.is_staging_demo_auto_approval_active() FROM PUBLIC, anon, authenticated;

-- Fires strictly after auth.users.email_confirmed_at is set.
-- Automatically approves new donor/ngo/volunteer profiles only while the
-- server-side staging demonstration config is enabled and unexpired.
-- Never creates participant rows for admins or modifies existing/held accounts.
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
  v_auto_approve BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF NEW.email_confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.banned_until IS NOT NULL AND NEW.banned_until > v_now THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.email_confirmed_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.admin_members m WHERE m.user_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.id) THEN
    RETURN NEW;
  END IF;

  -- Skip partial sign-ups lacking complete role metadata; user completes via register_user_profile RPC
  IF v_role_txt NOT IN ('donor', 'ngo', 'volunteer')
     OR v_full_name IS NULL OR pg_catalog.char_length(v_full_name) < 2
     OR v_phone IS NULL OR pg_catalog.char_length(v_phone) < 6
     OR v_address IS NULL OR pg_catalog.char_length(v_address) < 3 THEN
    RETURN NEW;
  END IF;

  v_role := v_role_txt::public.user_role;

  BEGIN
    v_lat := NULLIF(v_meta ->> 'lat', '')::DOUBLE PRECISION;
    v_lng := NULLIF(v_meta ->> 'lng', '')::DOUBLE PRECISION;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN NEW;
  END;

  IF v_lat IS NULL OR v_lng IS NULL OR v_lat < -90 OR v_lat > 90 OR v_lng < -180 OR v_lng > 180 THEN
    RETURN NEW;
  END IF;

  IF v_role = 'donor' AND (v_org_name IS NULL OR pg_catalog.char_length(v_org_name) < 2) THEN
    RETURN NEW;
  END IF;

  IF v_role = 'ngo' AND (
    v_org_name IS NULL OR pg_catalog.char_length(v_org_name) < 2
    OR v_ngo_reg IS NULL OR pg_catalog.char_length(v_ngo_reg) < 3
  ) THEN
    RETURN NEW;
  END IF;

  IF v_org_type_txt IN ('restaurant', 'hotel', 'canteen', 'caterer', 'supermarket', 'bakery') THEN
    v_org_type := v_org_type_txt::public.donor_org_type;
  END IF;

  IF NULLIF(v_meta ->> 'service_radius_km', '') IS NOT NULL THEN
    BEGIN
      v_radius := GREATEST(1, LEAST(200, (v_meta ->> 'service_radius_km')::DOUBLE PRECISION));
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      v_radius := 10;
    END;
  END IF;

  v_auto_approve := public.is_staging_demo_auto_approval_active();

  INSERT INTO public.profiles (
    id, email, role, full_name, phone, address, lat, lng,
    verified, verified_at, verified_by
  )
  VALUES (
    NEW.id, NEW.email, v_role, v_full_name, v_phone, v_address, v_lat, v_lng,
    v_auto_approve, CASE WHEN v_auto_approve THEN v_now ELSE NULL END, NULL
  )
  ON CONFLICT (id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF v_role = 'donor' THEN
    INSERT INTO public.donor_organizations (owner_user_id, organization_name, organization_type, address, lat, lng, contact_phone, verified)
    VALUES (NEW.id, v_org_name, v_org_type, v_address, v_lat, v_lng, v_phone, v_auto_approve)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF v_role = 'ngo' THEN
    INSERT INTO public.ngo_organizations (owner_user_id, organization_name, ngo_registration_number, address, lat, lng, contact_phone, verified)
    VALUES (NEW.id, v_org_name, v_ngo_reg, v_address, v_lat, v_lng, v_phone, v_auto_approve)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF v_role = 'volunteer' THEN
    INSERT INTO public.volunteer_profiles (user_id, service_radius_km, is_active)
    VALUES (NEW.id, v_radius, TRUE)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  IF v_auto_approve THEN
    INSERT INTO public.audit_logs (
      entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note
    )
    VALUES (
      NEW.id::text, 'user', NULL, 'Staging Demo Auto-Approval', 'system', 'account_reviewed',
      jsonb_build_object('action', 'auto_approve', 'role', v_role, 'source', 'auth_trigger'),
      'Automatically approved for temporary staging demonstration.'
    );
  END IF;

  RETURN NEW;
END;
$$;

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
  v_banned_until TIMESTAMPTZ;
  v_existing public.profiles%ROWTYPE;
  v_auto_approve BOOLEAN := FALSE;
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_full_name TEXT := NULLIF(trim(COALESCE(p_full_name, '')), '');
  v_phone TEXT := NULLIF(trim(COALESCE(p_phone, '')), '');
  v_address TEXT := NULLIF(trim(COALESCE(p_address, '')), '');
  v_org_name TEXT := NULLIF(trim(COALESCE(p_organization_name, '')), '');
  v_ngo_reg TEXT := NULLIF(trim(COALESCE(p_ngo_registration_number, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a FoodBridge profile.';
  END IF;

  SELECT u.email, u.email_confirmed_at, u.banned_until
  INTO v_email, v_confirmed_at, v_banned_until
  FROM auth.users u
  WHERE u.id = v_uid;

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Auth user record not found.';
  END IF;

  IF v_banned_until IS NOT NULL AND v_banned_until > v_now THEN
    RAISE EXCEPTION 'This account is suspended from registration.';
  END IF;

  IF v_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Please verify your email address before creating your FoodBridge profile.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.admin_members m WHERE m.user_id = v_uid) THEN
    RAISE EXCEPTION 'Administrator accounts cannot register as FoodBridge participants.';
  END IF;

  SELECT * INTO v_existing
  FROM public.profiles p
  WHERE p.id = v_uid
  FOR UPDATE;

  IF FOUND THEN
    -- Preserve existing role, verification state, and suspended/rejected review_hold.
    IF v_existing.review_hold IS NOT NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'error', 'Account status is restricted by administrator review.',
        'user_id', v_uid,
        'role', v_existing.role,
        'verified', v_existing.verified
      );
    END IF;

    IF v_existing.role = p_role THEN
      IF p_role = 'donor' AND v_org_name IS NOT NULL AND pg_catalog.char_length(v_org_name) >= 2 THEN
        INSERT INTO public.donor_organizations (owner_user_id, organization_name, organization_type, address, lat, lng, contact_phone, verified)
        VALUES (v_uid, v_org_name, COALESCE(p_organization_type, 'restaurant'), COALESCE(v_address, v_existing.address), p_lat, p_lng, COALESCE(v_phone, v_existing.phone), v_existing.verified)
        ON CONFLICT (owner_user_id) DO NOTHING;
      ELSIF p_role = 'ngo' AND v_org_name IS NOT NULL AND pg_catalog.char_length(v_org_name) >= 2 AND v_ngo_reg IS NOT NULL AND pg_catalog.char_length(v_ngo_reg) >= 3 THEN
        INSERT INTO public.ngo_organizations (owner_user_id, organization_name, ngo_registration_number, address, lat, lng, contact_phone, verified)
        VALUES (v_uid, v_org_name, v_ngo_reg, COALESCE(v_address, v_existing.address), p_lat, p_lng, COALESCE(v_phone, v_existing.phone), v_existing.verified)
        ON CONFLICT (owner_user_id) DO NOTHING;
      ELSIF p_role = 'volunteer' THEN
        INSERT INTO public.volunteer_profiles (user_id, service_radius_km, is_active)
        VALUES (v_uid, GREATEST(1, LEAST(200, COALESCE(NULLIF(p_service_radius_km, 0), 10))), TRUE)
        ON CONFLICT (user_id) DO NOTHING;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'user_id', v_uid,
      'role', v_existing.role,
      'verified', v_existing.verified
    );
  END IF;

  IF v_full_name IS NULL OR pg_catalog.char_length(v_full_name) < 2 THEN
    RAISE EXCEPTION 'Full name must be at least 2 characters.';
  END IF;

  IF v_phone IS NULL OR pg_catalog.char_length(v_phone) < 6 THEN
    RAISE EXCEPTION 'A valid phone number is required.';
  END IF;

  IF v_address IS NULL OR pg_catalog.char_length(v_address) < 3 THEN
    RAISE EXCEPTION 'A valid address is required.';
  END IF;

  IF p_lat IS NULL OR p_lng IS NULL OR p_lat < -90 OR p_lat > 90 OR p_lng < -180 OR p_lng > 180 THEN
    RAISE EXCEPTION 'Valid geographic coordinates are required.';
  END IF;

  IF p_role = 'donor' AND (v_org_name IS NULL OR pg_catalog.char_length(v_org_name) < 2) THEN
    RAISE EXCEPTION 'Donor establishment name is required.';
  END IF;

  IF p_role = 'ngo' AND (
    v_org_name IS NULL OR pg_catalog.char_length(v_org_name) < 2
    OR v_ngo_reg IS NULL OR pg_catalog.char_length(v_ngo_reg) < 3
  ) THEN
    RAISE EXCEPTION 'NGO organization name and registration number are required.';
  END IF;

  v_auto_approve := public.is_staging_demo_auto_approval_active();

  INSERT INTO public.profiles (
    id, email, role, full_name, phone, address, lat, lng,
    verified, verified_at, verified_by
  )
  VALUES (
    v_uid, v_email, p_role, v_full_name, v_phone, v_address, p_lat, p_lng,
    v_auto_approve, CASE WHEN v_auto_approve THEN v_now ELSE NULL END, NULL
  )
  ON CONFLICT (id) DO NOTHING;

  IF NOT FOUND THEN
    SELECT * INTO v_existing FROM public.profiles p WHERE p.id = v_uid;
    RETURN jsonb_build_object(
      'success', COALESCE(v_existing.review_hold IS NULL, TRUE),
      'user_id', v_uid,
      'role', COALESCE(v_existing.role, p_role),
      'verified', COALESCE(v_existing.verified, FALSE)
    );
  END IF;

  IF p_role = 'donor' THEN
    INSERT INTO public.donor_organizations (owner_user_id, organization_name, organization_type, address, lat, lng, contact_phone, verified)
    VALUES (v_uid, v_org_name, COALESCE(p_organization_type, 'restaurant'), v_address, p_lat, p_lng, v_phone, v_auto_approve)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF p_role = 'ngo' THEN
    INSERT INTO public.ngo_organizations (owner_user_id, organization_name, ngo_registration_number, address, lat, lng, contact_phone, verified)
    VALUES (v_uid, v_org_name, v_ngo_reg, v_address, p_lat, p_lng, v_phone, v_auto_approve)
    ON CONFLICT (owner_user_id) DO NOTHING;
  ELSIF p_role = 'volunteer' THEN
    INSERT INTO public.volunteer_profiles (user_id, service_radius_km, is_active)
    VALUES (v_uid, GREATEST(1, LEAST(200, COALESCE(NULLIF(p_service_radius_km, 0), 10))), TRUE)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  IF v_auto_approve THEN
    INSERT INTO public.audit_logs (
      entity_id, entity_type, actor_id, actor_name, actor_role, event_type, metadata, note
    )
    VALUES (
      v_uid::text, 'user', NULL, 'Staging Demo Auto-Approval', 'system', 'account_reviewed',
      jsonb_build_object('action', 'auto_approve', 'role', p_role, 'source', 'onboarding_rpc'),
      'Automatically approved for temporary staging demonstration.'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'user_id', v_uid,
    'role', p_role,
    'verified', v_auto_approve
  );
END;
$$;

REVOKE ALL ON FUNCTION public.handle_confirmed_auth_user() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_user_profile(
  public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION,
  TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_user_profile(
  public.user_role, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION,
  TEXT, public.donor_org_type, TEXT, DOUBLE PRECISION
) TO authenticated;
