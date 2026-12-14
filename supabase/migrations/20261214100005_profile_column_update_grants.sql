-- FoodBridge Phase 9B: Column-Level Update Privileges on Profiles & Organizations
-- Migration: 20261214100005_profile_column_update_grants.sql
-- Prevents authenticated users from even referencing privilege columns (role, verified,
-- verified_at, verified_by, email, id) in UPDATE statements, regardless of prior value.

REVOKE UPDATE ON public.profiles FROM authenticated;
GRANT UPDATE (full_name, phone, address, lat, lng) ON public.profiles TO authenticated;

REVOKE UPDATE ON public.donor_organizations FROM authenticated;
GRANT UPDATE (organization_name, organization_type, address, lat, lng, contact_phone) ON public.donor_organizations TO authenticated;

REVOKE UPDATE ON public.ngo_organizations FROM authenticated;
GRANT UPDATE (organization_name, ngo_registration_number, address, lat, lng, contact_phone) ON public.ngo_organizations TO authenticated;
