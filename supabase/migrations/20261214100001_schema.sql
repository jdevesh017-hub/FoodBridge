-- FoodBridge Phase 9B: Hardened PostgreSQL / Supabase Schema
-- Migration: 20261214100001_schema.sql
-- Isolates private contact phone data from discoverable donation rows and preserves exact
-- 15-state donation lifecycle, 4-tier quantity ledger, and immutable delivery receipts.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Domain Enumerations (1:1 parity with src/types/index.ts)
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'user_role') THEN
    CREATE TYPE public.user_role AS ENUM ('donor', 'ngo', 'volunteer');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'donor_org_type') THEN
    CREATE TYPE public.donor_org_type AS ENUM (
      'restaurant', 'hotel', 'canteen', 'caterer', 'supermarket', 'bakery'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'food_category') THEN
    CREATE TYPE public.food_category AS ENUM (
      'prepared_meals', 'fresh_produce', 'bakery_grains', 'dairy_chilled', 'packaged_dry'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'storage_condition') THEN
    CREATE TYPE public.storage_condition AS ENUM (
      'hot_held', 'refrigerated', 'frozen', 'ambient'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'packaging_condition') THEN
    CREATE TYPE public.packaging_condition AS ENUM (
      'food_grade_sealed', 'covered_clean', 'loose_unsealed', 'damaged_packaging'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'safety_compliance_status') THEN
    CREATE TYPE public.safety_compliance_status AS ENUM (
      'compliant', 'caution_urgent', 'incomplete_flagged', 'rejected_unsafe'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'safety_assessment_outcome') THEN
    CREATE TYPE public.safety_assessment_outcome AS ENUM (
      'SUITABLE_FOR_REVIEW', 'NEEDS_REVIEW', 'REJECTED', 'INCOMPLETE_INFORMATION'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'donation_status') THEN
    CREATE TYPE public.donation_status AS ENUM (
      'available',
      'locking',
      'reserved',
      'assigned',
      'arrived_at_donor',
      'picked_up',
      'in_transit',
      'awaiting_ngo_confirmation',
      'delivered',
      'cancelled_by_donor',
      'cancelled_by_ngo',
      'volunteer_cancelled',
      'pickup_failed',
      'delivery_issue',
      'disputed'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'discrepancy_issue_type') THEN
    CREATE TYPE public.discrepancy_issue_type AS ENUM (
      'damaged_food',
      'quantity_mismatch',
      'safety_temp_breach',
      'packaging_breach',
      'facility_closed'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'demand_urgency') THEN
    CREATE TYPE public.demand_urgency AS ENUM ('high', 'medium', 'normal');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'demand_status') THEN
    CREATE TYPE public.demand_status AS ENUM (
      'active', 'partially_fulfilled', 'fulfilled', 'cancelled', 'expired'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_type WHERE typname = 'record_origin') THEN
    CREATE TYPE public.record_origin AS ENUM ('user_created', 'curated_demo');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Shared Timestamp Trigger Helper
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Core Identity, Verification, and Role-Specific Profiles
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  role public.user_role NOT NULL,
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  phone TEXT NOT NULL CHECK (char_length(trim(phone)) >= 6),
  address TEXT NOT NULL CHECK (char_length(trim(address)) >= 3),
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_at TIMESTAMPTZ,
  verified_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_profiles_role_verified
  ON public.profiles (role, verified);

CREATE TABLE IF NOT EXISTS public.donor_organizations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  owner_user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  organization_name TEXT NOT NULL CHECK (char_length(trim(organization_name)) >= 2),
  organization_type public.donor_org_type NOT NULL DEFAULT 'restaurant',
  address TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  contact_phone TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_donor_orgs_updated_at
  BEFORE UPDATE ON public.donor_organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.ngo_organizations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  owner_user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  organization_name TEXT NOT NULL CHECK (char_length(trim(organization_name)) >= 2),
  ngo_registration_number TEXT NOT NULL UNIQUE CHECK (char_length(trim(ngo_registration_number)) >= 3),
  address TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  contact_phone TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_ngo_orgs_updated_at
  BEFORE UPDATE ON public.ngo_organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.volunteer_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  service_radius_km DOUBLE PRECISION NOT NULL DEFAULT 10 CHECK (service_radius_km > 0 AND service_radius_km <= 200),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_volunteer_profiles_updated_at
  BEFORE UPDATE ON public.volunteer_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Food Donations, Private Contacts & Normalized Safety Assessments
-- ---------------------------------------------------------------------------

-- Note: Private donor contact phone numbers are deliberately stored separately in
-- public.donation_private_contacts so discovery queries on public.donations never expose phone PII.
CREATE TABLE IF NOT EXISTS public.donations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  origin public.record_origin NOT NULL DEFAULT 'user_created',
  donor_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  donor_org_id UUID REFERENCES public.donor_organizations(id) ON DELETE SET NULL,
  donor_name_snapshot TEXT NOT NULL,
  donor_type public.donor_org_type NOT NULL,
  donor_address TEXT NOT NULL,
  donor_lat DOUBLE PRECISION NOT NULL CHECK (donor_lat BETWEEN -90 AND 90),
  donor_lng DOUBLE PRECISION NOT NULL CHECK (donor_lng BETWEEN -180 AND 180),

  food_name TEXT NOT NULL CHECK (char_length(trim(food_name)) >= 2),
  food_category public.food_category NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  dietary_tags TEXT[] NOT NULL DEFAULT '{}',

  -- 4-tier quantity ledger (all weights in kg)
  donor_estimated_kg NUMERIC(8, 2) NOT NULL CHECK (donor_estimated_kg > 0 AND donor_estimated_kg <= 1000),
  measured_kg NUMERIC(8, 2) CHECK (measured_kg IS NULL OR (measured_kg > 0 AND measured_kg <= 1000)),
  pickup_confirmed_kg NUMERIC(8, 2) CHECK (pickup_confirmed_kg IS NULL OR pickup_confirmed_kg > 0),
  delivered_kg NUMERIC(8, 2) CHECK (delivered_kg IS NULL OR delivered_kg > 0),
  discrepancy_kg NUMERIC(8, 2),
  servings_estimate INTEGER NOT NULL CHECK (servings_estimate >= 0),

  pickup_window_start TIMESTAMPTZ NOT NULL,
  pickup_window_end TIMESTAMPTZ NOT NULL,
  special_handling_notes TEXT,
  photo_url TEXT,

  status public.donation_status NOT NULL DEFAULT 'available',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT chk_pickup_window_order CHECK (pickup_window_end > pickup_window_start)
);

CREATE TRIGGER trg_donations_updated_at
  BEFORE UPDATE ON public.donations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_donations_status_pickup
  ON public.donations (status, pickup_window_end);

CREATE INDEX IF NOT EXISTS idx_donations_donor_created
  ON public.donations (donor_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_donations_category_status
  ON public.donations (food_category, status);

-- Strictly scoped private contact info readable only by donor, active reserving NGO, or active assigned volunteer
CREATE TABLE IF NOT EXISTS public.donation_private_contacts (
  donation_id UUID PRIMARY KEY REFERENCES public.donations(id) ON DELETE CASCADE,
  donor_contact_phone TEXT NOT NULL CHECK (char_length(trim(donor_contact_phone)) >= 6),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_donation_private_contacts_updated_at
  BEFORE UPDATE ON public.donation_private_contacts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.food_safety_assessments (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL UNIQUE REFERENCES public.donations(id) ON DELETE CASCADE,
  storage_condition public.storage_condition NOT NULL,
  temperature_celsius NUMERIC(5, 2) CHECK (temperature_celsius IS NULL OR (temperature_celsius BETWEEN -40 AND 120)),
  temperature_unit TEXT NOT NULL DEFAULT 'celsius' CHECK (temperature_unit IN ('celsius', 'fahrenheit')),
  preparation_timestamp TIMESTAMPTZ NOT NULL,
  safe_consume_until TIMESTAMPTZ NOT NULL,
  hours_since_preparation NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (hours_since_preparation >= 0),
  max_safe_holding_hours NUMERIC(6, 2) NOT NULL CHECK (max_safe_holding_hours > 0),
  fssai_rule_citation TEXT NOT NULL,
  is_allergen_labelled BOOLEAN NOT NULL DEFAULT FALSE,
  is_clean_packaged BOOLEAN NOT NULL DEFAULT FALSE,
  packaging_condition public.packaging_condition,
  food_handling_notes TEXT,
  best_before_timestamp TIMESTAMPTZ,

  compliance_status public.safety_compliance_status NOT NULL,
  assessment_outcome public.safety_assessment_outcome NOT NULL,
  assessment_reasons TEXT[] NOT NULL DEFAULT '{}',
  missing_information TEXT[] NOT NULL DEFAULT '{}',
  warnings TEXT[] NOT NULL DEFAULT '{}',
  handling_guidance TEXT[] NOT NULL DEFAULT '{}',
  safety_notes TEXT[] NOT NULL DEFAULT '{}',
  requires_cold_chain_transit BOOLEAN NOT NULL DEFAULT FALSE,
  requires_thermal_transit BOOLEAN NOT NULL DEFAULT FALSE,
  assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_safety_outcome_deadline
  ON public.food_safety_assessments (assessment_outcome, safe_consume_until);

CREATE TABLE IF NOT EXISTS public.food_safety_history (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL REFERENCES public.donations(id) ON DELETE CASCADE,
  previous_outcome public.safety_assessment_outcome,
  new_outcome public.safety_assessment_outcome NOT NULL,
  reasons TEXT[] NOT NULL DEFAULT '{}',
  warnings TEXT[] NOT NULL DEFAULT '{}',
  missing_information TEXT[] NOT NULL DEFAULT '{}',
  changes_summary TEXT NOT NULL,
  assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_safety_history_donation
  ON public.food_safety_history (donation_id, assessed_at DESC);

-- ---------------------------------------------------------------------------
-- 5. Temporary Reservation Holds & Confirmed NGO Reservations
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.reservation_holds (
  donation_id UUID PRIMARY KEY REFERENCES public.donations(id) ON DELETE CASCADE,
  ngo_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  lock_expires_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT chk_hold_expiry CHECK (lock_expires_at > locked_at)
);

CREATE INDEX IF NOT EXISTS idx_reservation_holds_expires
  ON public.reservation_holds (lock_expires_at);

CREATE TABLE IF NOT EXISTS public.reservations (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL REFERENCES public.donations(id) ON DELETE CASCADE,
  ngo_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ngo_org_id UUID REFERENCES public.ngo_organizations(id) ON DELETE SET NULL,
  ngo_name_snapshot TEXT NOT NULL,
  ngo_address TEXT NOT NULL,
  ngo_lat DOUBLE PRECISION NOT NULL CHECK (ngo_lat BETWEEN -90 AND 90),
  ngo_lng DOUBLE PRECISION NOT NULL CHECK (ngo_lng BETWEEN -180 AND 180),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'completed', 'cancelled')),
  release_reason TEXT,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_reservations_updated_at
  BEFORE UPDATE ON public.reservations
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_reservation_per_donation
  ON public.reservations (donation_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_reservations_ngo_status
  ON public.reservations (ngo_id, status, reserved_at DESC);

-- ---------------------------------------------------------------------------
-- 6. Volunteer Courier Assignments & Delivery Lifecycle Events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.volunteer_assignments (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL REFERENCES public.donations(id) ON DELETE CASCADE,
  volunteer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  volunteer_name_snapshot TEXT NOT NULL,
  volunteer_phone_snapshot TEXT NOT NULL,
  pickup_temperature_celsius NUMERIC(5, 2) CHECK (pickup_temperature_celsius IS NULL OR (pickup_temperature_celsius BETWEEN -40 AND 120)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'cancelled_by_volunteer', 'pickup_failed', 'disputed', 'completed')
  ),
  cancellation_reason TEXT,
  accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  arrived_at_donor_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  arrived_at_ngo_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_volunteer_assignments_updated_at
  BEFORE UPDATE ON public.volunteer_assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_assignment_per_donation
  ON public.volunteer_assignments (donation_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_volunteer_assignments_courier
  ON public.volunteer_assignments (volunteer_id, status, accepted_at DESC);

CREATE TABLE IF NOT EXISTS public.delivery_lifecycle_events (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL REFERENCES public.donations(id) ON DELETE CASCADE,
  status public.donation_status NOT NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_label TEXT NOT NULL,
  note TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lifecycle_events_donation
  ON public.delivery_lifecycle_events (donation_id, occurred_at ASC);

-- ---------------------------------------------------------------------------
-- 7. Discrepancy / Issue Reports & Verified Delivery Receipts
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.discrepancy_reports (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  donation_id UUID NOT NULL UNIQUE REFERENCES public.donations(id) ON DELETE CASCADE,
  reported_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reported_by_role public.user_role NOT NULL,
  reporter_name_snapshot TEXT NOT NULL,
  issue_type public.discrepancy_issue_type NOT NULL,
  details TEXT NOT NULL CHECK (char_length(trim(details)) >= 3),
  actual_weight_received_kg NUMERIC(8, 2) CHECK (actual_weight_received_kg IS NULL OR actual_weight_received_kg >= 0),
  resolution_status TEXT NOT NULL DEFAULT 'open' CHECK (resolution_status IN ('open', 'resolved', 'cancelled')),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.delivery_receipts (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  receipt_code TEXT NOT NULL UNIQUE,
  donation_id UUID NOT NULL UNIQUE REFERENCES public.donations(id) ON DELETE RESTRICT,
  reservation_id UUID REFERENCES public.reservations(id) ON DELETE SET NULL,
  assignment_id UUID REFERENCES public.volunteer_assignments(id) ON DELETE SET NULL,
  donor_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  ngo_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  volunteer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,

  donor_name_snapshot TEXT NOT NULL,
  ngo_name_snapshot TEXT NOT NULL,
  volunteer_name_snapshot TEXT NOT NULL,
  receiving_supervisor_name TEXT NOT NULL CHECK (char_length(trim(receiving_supervisor_name)) >= 2),
  food_name_snapshot TEXT NOT NULL,

  donor_estimated_kg NUMERIC(8, 2) NOT NULL CHECK (donor_estimated_kg > 0),
  pickup_confirmed_kg NUMERIC(8, 2) NOT NULL CHECK (pickup_confirmed_kg > 0),
  delivered_kg NUMERIC(8, 2) NOT NULL CHECK (delivered_kg > 0),
  estimated_meals INTEGER NOT NULL CHECK (estimated_meals >= 0),
  estimated_co2e_kg NUMERIC(10, 2) NOT NULL CHECK (estimated_co2e_kg >= 0),
  fssai_rule_citation TEXT NOT NULL,
  confirmation_notes TEXT,
  is_demo_data BOOLEAN NOT NULL DEFAULT FALSE,
  delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receipts_ngo_date
  ON public.delivery_receipts (ngo_id, delivered_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipts_donor_date
  ON public.delivery_receipts (donor_id, delivered_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipts_volunteer_date
  ON public.delivery_receipts (volunteer_id, delivered_at DESC);

-- ---------------------------------------------------------------------------
-- 8. NGO Food Demand Requests & System Audit Logs
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ngo_demand_requests (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  origin public.record_origin NOT NULL DEFAULT 'user_created',
  ngo_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ngo_name_snapshot TEXT NOT NULL,
  category public.food_category NOT NULL,
  requested_daily_kg NUMERIC(8, 2) NOT NULL CHECK (requested_daily_kg > 0),
  servings_target INTEGER NOT NULL CHECK (servings_target >= 0),
  required_by_date TIMESTAMPTZ NOT NULL,
  urgency public.demand_urgency NOT NULL,
  status public.demand_status NOT NULL DEFAULT 'active',
  fulfilled_kg NUMERIC(8, 2) NOT NULL DEFAULT 0 CHECK (fulfilled_kg >= 0),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_ngo_demands_updated_at
  BEFORE UPDATE ON public.ngo_demand_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_demands_ngo_status
  ON public.ngo_demand_requests (ngo_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('donation', 'reservation', 'task', 'demand', 'user')),
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('donor', 'ngo', 'volunteer', 'public', 'system')),
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'donation_created',
      'donation_updated',
      'donation_cancelled',
      'reservation_locked',
      'reservation_confirmed',
      'reservation_released',
      'task_accepted',
      'volunteer_arrived',
      'pickup_confirmed',
      'pickup_failed',
      'delivery_confirmed',
      'delivery_issue_reported',
      'volunteer_cancelled',
      'dispute_raised',
      'dispute_resolved'
    )
  ),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  note TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
  ON public.audit_logs (entity_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
  ON public.audit_logs (actor_id, occurred_at DESC);
