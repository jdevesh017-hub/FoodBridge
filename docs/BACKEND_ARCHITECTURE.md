# FoodBridge Backend Architecture & PostgreSQL Foundation (Phase 9A)

## 1. Existing Frontend Persistence Audit

Before introducing PostgreSQL persistence, all `localStorage` dependencies were mapped across `src/`:

| Layer | Current Mechanism | Migration Impact |
| --- | --- | --- |
| `src/services/storageAdapter.ts` | Versioned browser `localStorage` (`foodbridge_*_v2`) + synchronous `subscribe()` events | Preserved strictly for `local_demo` mode; production builds (`!DEV && VITE_DEMO_MODE !== 'true'`) do not auto-seed demo accounts or records |
| `src/repositories/index.ts` | Exposes synchronous singletons (`LocalStorageDonationRepository`, etc.) | Left untouched in Phase 9A so all 122 existing unit and component tests pass without churn |
| `src/services/authService.ts` | Email-only login, role registration, and dev demo persona switcher | Replaced in Phase 9B with Supabase Auth (`auth.users`) + `register_user_profile` RPC in `supabase` mode |
| `src/App.tsx`, `DonorWasteInsights.tsx`, `NgoSupplyDemandView.tsx`, `RoleSwitcherBanner.tsx` | Call `storageAdapter.subscribe()` / `getDonations()` / `resetDemoData()` | Decoupled in Phase 9B behind async `IBackendProvider` hooks and Supabase Realtime / Auth listeners |

### Dual-Mode Factory Without Silent Fallback

The new foundation under `src/backend/` isolates persistence behind `IBackendProvider`:

- `VITE_BACKEND_MODE="local_demo"` -> `LocalDemoBackendProvider` wraps existing local repositories.
- `VITE_BACKEND_MODE="supabase"` -> `SupabaseBackendProvider` connects to `/rest/v1/*` and `/rest/v1/rpc/*` using only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.
- If `supabase` mode is missing public credentials, `createBackendProvider()` throws `BackendConfigurationError`. If any Supabase request fails, `SupabaseHttpClient` throws `BackendOperationError`. It **never** silently falls back to `localStorage`.

---

## 2. Normalized PostgreSQL Schema (`supabase/migrations/001_schema.sql`)

```
auth.users (Supabase Auth)
  └── 1:1 ──▶ public.profiles (role: donor | ngo | volunteer, verified, location)
                ├── 1:0..1 ──▶ public.donor_organizations
                ├── 1:0..1 ──▶ public.ngo_organizations (unique registration no.)
                ├── 1:0..1 ──▶ public.volunteer_profiles (service_radius_km)
                ├── 1:N    ──▶ public.ngo_demand_requests
                └── 1:N    ──▶ public.donations (15-state donation_status, 4-tier kg ledger)
                                 ├── 1:1    ──▶ public.food_safety_assessments
                                 ├── 1:N    ──▶ public.food_safety_history
                                 ├── 1:0..1 ──▶ public.reservation_holds (lease TTL)
                                 ├── 1:N    ──▶ public.reservations (partial UNIQUE active claim)
                                 ├── 1:N    ──▶ public.volunteer_assignments (partial UNIQUE active run)
                                 ├── 1:N    ──▶ public.delivery_lifecycle_events
                                 ├── 1:0..1 ──▶ public.discrepancy_reports (UNIQUE donation_id)
                                 └── 1:0..1 ──▶ public.delivery_receipts (UNIQUE donation_id, receipt_code)
```

All PostgreSQL enums match `src/types/index.ts` verbatim (`donation_status`, `food_category`, `storage_condition`, `packaging_condition`, `safety_compliance_status`, `safety_assessment_outcome`, `discrepancy_issue_type`).

---

## 3. Security & Row-Level Security (`supabase/migrations/002_rls_policies.sql`)

- **Anonymous (`anon`) lockdown**: Direct table access is revoked (`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon`). Public pages read only aggregated non-PII totals via `public.get_public_impact_summary()`.
- **Privilege escalation guard**: `guard_profile_privilege_columns` and `guard_org_verification_column` triggers forbid authenticated users from changing their own `role` or `verified` flags; only `service_role` or admin SQL operations can verify organizations.
- **Role-scoped visibility & mutations**:
  - **Donors** manage only their own `donations` while `status = 'available'`.
  - **NGOs** discover `available` donations and read/manage only their own `reservations`, holds, and `ngo_demand_requests`.
  - **Volunteers** discover `reserved` / `volunteer_cancelled` tasks and update only their own `active` `volunteer_assignments`.
  - **`delivery_receipts`, `discrepancy_reports`, `reservations`, `volunteer_assignments`, and `audit_logs`** block direct client writes; all state transitions execute through audited `SECURITY DEFINER` RPCs.

---

## 4. Atomic Transactional RPCs (`supabase/migrations/003_transactions_rpc.sql`)

All multi-step lifecycle transitions lock the target `donations` row with `SELECT ... FOR UPDATE` and validate against server `NOW()` timestamps and `validate_lifecycle_transition()`:

1. `acquire_reservation_lock(p_donation_id, p_lease_seconds)` & `release_reservation_lock(p_donation_id)`
2. `confirm_reservation(p_donation_id)` & `release_reservation(p_donation_id, p_reason)`
3. `accept_volunteer_assignment(p_donation_id)`
4. `advance_delivery_status(p_donation_id, p_next_status, p_confirmed_kg, p_pickup_temp_celsius, p_notes)` (enforces hot `>= 65°C`, chilled `<= 5°C`, frozen `<= -18°C`, and holding deadlines)
5. `cancel_volunteer_assignment(p_donation_id, p_reason)` (prohibited after `picked_up`)
6. `report_delivery_discrepancy(p_donation_id, p_issue_type, p_details, p_actual_weight_kg)` (blocks duplicate reports and prevents receipt sign-off)
7. `confirm_ngo_receipt(p_donation_id, p_received_kg, p_receiving_supervisor_name, p_notes)` (requires reserving NGO, `status = 'awaiting_ngo_confirmation'`, no dispute, and issues strictly one `delivery_receipts` row)

---

## 5. Client Library Evaluation (`@supabase/supabase-js` vs. Custom HTTP)

- **Phase 9A Decision**: `SupabaseHttpClient` is a minimal zero-dependency REST/RPC stub so Phase 9A adds zero npm dependencies and `0 B` to the production bundle while keeping the dual-mode repository architecture testable.
- **Phase 9B Recommendation**: **Adopt the official `@supabase/supabase-js` client** rather than extending a custom HTTP + auth implementation. `@supabase/supabase-js` provides battle-tested PKCE / email-password session persistence, automatic JWT refresh (`onAuthStateChange`), native handling of both `sb_publishable_...` and legacy `anon` keys, typed PostgREST queries, and Realtime channel subscriptions without custom token-management risk.

## 6. Pending Live Database Verification & Recommended Scope of Phase 9B

> **Verification Status**: In Phase 9A, SQL syntax/constraints and repository contracts are verified via local static/unit checks only. **Live PostgreSQL execution, RLS policy enforcement, privilege triggers, and concurrent transaction tests remain pending** until a Supabase project is provisioned and wired in Phase 9B.

Phase 9B will wire the React UI and services to Supabase using this Phase 9A foundation:
1. Install `@supabase/supabase-js` and replace `SupabaseHttpClient` calls with the official client + Supabase Auth (`onAuthStateChange`).
2. Add an atomic Donor `create_donation_with_safety` RPC and async repository orchestration in `DonationService` and `VolunteerService`.
3. Update `LoginPage` and `RegisterPage` for real Supabase Auth sessions (while keeping email-only demo persona mode strictly gated to `VITE_BACKEND_MODE="local_demo"`).
4. Replace `storageAdapter.subscribe()` listeners with Supabase Realtime / query invalidation hooks.
5. Run live RLS, concurrency (`FOR UPDATE`), direct-write bypass, and duplicate receipt tests against the real Supabase database.
