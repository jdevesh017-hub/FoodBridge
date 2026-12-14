# FoodBridge Backend Architecture & PostgreSQL Hardening (Phase 9A / 9B Preparation)

## 1. Existing Persistence Audit & Dual-Mode Boundary

All Phase 1–8 synchronous `localStorage` flows ([repositories/index.ts](file:///c:/Users/jdeve/FoodBridge/FoodBridge/src/repositories/index.ts)) remain intact for `VITE_BACKEND_MODE="local_demo"`, keeping all offline/demo tests deterministic.

The async provider boundary under `src/backend/` integrates the official **`@supabase/supabase-js`** SDK without maintaining a duplicate custom HTTP or Auth client:
- `VITE_BACKEND_MODE="local_demo"` -> `LocalDemoBackendProvider` adapts existing local repositories and services.
- `VITE_BACKEND_MODE="supabase"` -> `SupabaseBackendProvider` initializes `createFoodBridgeSupabaseClient` (`@supabase/supabase-js` with PKCE flow and publishable/legacy anon key support).
- Missing credentials or Supabase errors raise `BackendConfigurationError` / `BackendOperationError` and **never** silently fall back to `localStorage`.

---

## 2. Hardened PostgreSQL Schema & Privacy Design (`supabase/migrations/20261214100001_schema.sql`)

- **Normalized Entities**: `profiles`, `donor_organizations`, `ngo_organizations`, `volunteer_profiles`, `donations`, `donation_private_contacts`, `food_safety_assessments`, `food_safety_history`, `reservation_holds`, `reservations`, `volunteer_assignments`, `delivery_lifecycle_events`, `discrepancy_reports`, `delivery_receipts`, `ngo_demand_requests`, and `audit_logs`.
- **Private Contact Isolation**: Donor pickup phone numbers live in `public.donation_private_contacts` instead of `public.donations`, ensuring NGO discovery queries never leak contact phone numbers prior to reservation/assignment.
- **Anti-Duplication Constraints**: Partial unique indexes (`uq_active_reservation_per_donation`, `uq_active_assignment_per_donation`) and `UNIQUE (donation_id)` on `discrepancy_reports` and `delivery_receipts`.

---

## 3. Security, RLS, and Direct-Write Lockdown (`supabase/migrations/20261214100002_rls_policies.sql`)

- **Anonymous (`anon`) Lockdown**: `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon`. Public totals read strictly via `public.get_public_impact_summary()`.
- **Direct Client Write Lockdown**: `REVOKE INSERT, UPDATE, DELETE` from `authenticated` on `donations`, `donation_private_contacts`, `food_safety_assessments`, `food_safety_history`, `reservation_holds`, `reservations`, `volunteer_assignments`, `delivery_lifecycle_events`, `discrepancy_reports`, `delivery_receipts`, and `audit_logs`. All operational mutations execute exclusively through `SECURITY DEFINER` RPCs—removing any reliance on client-settable custom GUCs.
- **Safe `SECURITY DEFINER` Isolation**: All security helper and RPC functions specify `SET search_path = ''`, schema-qualify every reference, revoke `PUBLIC` execute grants, derive `auth.uid()` internally, and check PostgreSQL `CURRENT_USER` (`is_privileged_server_role()`) inside privilege triggers.
- **Account Verification & Escalation Guards**: Users cannot alter `role`, `verified`, `verified_at`, or `verified_by`. Operational RPCs enforce confirmed email (`auth.users.email_confirmed_at IS NOT NULL`), role match, ownership, and `profiles.verified = TRUE`.

---

## 4. Atomic Lifecycle & Email-Confirmed Auth (`supabase/migrations/20261214100003_transactions_rpc.sql`)

- **Email Confirmation Onboarding**: `handle_confirmed_auth_user()` fires after `auth.users.email_confirmed_at IS NOT NULL`, and `register_user_profile()` requires confirmed email (`verified = FALSE` initially). Email confirmation is never bypassed.
- **Atomic Donation Creation/Edits**: `create_donation_with_safety` and `update_donation_with_safety` evaluate FSSAI/Codex thresholds server-side, reject unsafe/expired lots cleanly with zero partial rows, and record `donations`, private contacts, safety assessments, history, and audit events in one transaction.
- **Mandatory Pickup Temperature Enforcement**: `advance_delivery_status` (`picked_up`) rejects missing (`NULL`) or out-of-range temperature readings on `hot_held` (`>= 65°C`), `refrigerated` (`<= 5°C`), and `frozen` (`<= -18°C`) batches—matched in client-side `volunteerService.ts` and `VolunteerDashboard.tsx`.
- **Single-Receipt & Discrepancy Guarantees**: `confirm_ngo_receipt` locks `donations` `FOR UPDATE`, rejects duplicates or open disputes, and emits strictly one `delivery_receipts` row.

---

## 5. GitHub Integration & Migration Status

- **Repository Check**: `.github/` has no GitHub Actions workflows in this repository.
- **Supabase-Managed Integration Note**: Even without `.github/workflows/*.yml`, Supabase Dashboard supports a managed **Supabase GitHub Integration** that can track `supabase/migrations/` automatically when linked to a repository branch. Verify **Supabase Dashboard -> Project Settings -> Integrations -> GitHub** is not silently connected to another branch before pushing or deploying.
- **Live Verification Status**: TypeScript, Vite build, and Vitest unit/contract checks pass locally. Because Docker / local PostgreSQL and remote test `service_role` credentials are not provisioned in this environment, **live execution of SQL migrations, RLS policies, privilege triggers, and concurrent transaction tests remains pending** until executed against a local `supabase start` database or isolated staging project.
