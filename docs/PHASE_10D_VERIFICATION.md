# Phase 10D analytics verification

16 December 2026 · `foodbridge-v2` · base `c1ad05e`

## Accounting rules

| Finding | Rule implemented | Independent check |
| --- | --- | --- |
| A1 and A7 | Use `delivery_receipts.delivered_at` for NGO intake. Use creation time for donor surplus cohorts. Exclude future events. | A 5 kg receipt from a listing created 40 days earlier used to contribute 0 kg to 30-day history. It now contributes 5 kg. The donor 30-day cohort continues to omit the old listing. |
| A2 | A donation must be delivered, undisputed and have a positive finite confirmed weight. Count each donation and receipt once. Never substitute offered or picked-up weight. | The 5 kg open-dispute case now contributes 0 kg to both KPI and pipeline totals. Closed reports no longer suppress eligible receipts. |
| A3 | Deduplicate before measuring activity, volume and forecast evidence. | Two receipts plus a duplicate now give two observations and no forecast. |
| A4 | Include active and partially fulfilled daily targets due today or later. Omit past-due, fulfilled, expired and cancelled requests. | A fulfilled 12 kg request now contributes 0 kg. Overlapping 10 kg and 6 kg requests with 10.25 kg received leave 5.75 kg unmet. |
| A5 | Before pickup, the first elapsed pickup or safety deadline removes a listing from pending stock. | A 5 kg expired listing moves from available to expired/failed. An in-transit listing remains in transit after its original pickup deadline. Neither cancellation nor expiry establishes physical waste. |
| A6 | Calculate meals and CO₂e from the total in hundredths of a kilogram. | 1.19 kg yields 2.98 kg CO₂e, previously 2.97. Two such receipts yield 5.95 kg in aggregate. Adding the two rounded receipt values would give 5.96 kg. |
| S1 | Key the private React subtree by role and account ID. Check the returned owner, scope records and invalidate late responses. | React Profiler checked intermediate commits through switches, logout and delayed responses in donor insights, NGO demand and volunteer impact. |
| S2 | Live summaries require both a user-created donation and a non-demo receipt. Supabase source queries filter origin. | Independently flipping each flag on a synthetic 5.40 kg delivery reduced 17.55 kg to 12.15 kg for public and account impact. |
| S3 | Scope private impact by `auth.uid()`. Explicitly revoke execution from `PUBLIC` and `anon`. | Anonymous access to private impact returned PostgreSQL code 42501. Public aggregate access succeeded. |

Calendar dates use Asia/Kolkata (IST, UTC+05:30). Calendar intervals include the starting midnight and exclude the next midnight. Weekly charts show four consecutive seven-date groups ending today. Monthly charts show three calendar months including the current partial month. Elapsed windows include both the exact cutoff and the observation instant, equivalent to `[now − duration, now + 1 ms)` for JavaScript timestamps. The 24-hour intake, 7/30/90-day history and 30-day forecast all use this convention. All-time history has no lower cutoff. SQL compares confirmation time to the transaction clock. The client uses its device clock and re-evaluates the loaded cohort once a minute. Newly written remote data requires a reload or another fetch.

The local demonstration dataset retains support for older deliveries with an explicit confirmation event and recorded delivered weight. Live impact requires a receipt. Existing receipt records are unchanged. The meal and CO₂e estimates use 350 g per portion and 2.5 kg CO₂e per kg of food. PostgreSQL provides account and public impact estimates. Receipt views calculate estimates individually. Aggregate estimates round once after summing the eligible weights, so the sum of printed estimates may differ.

**Demand** uses the full daily target for each unique open request. A future required date is a deadline, not a start date. There is no receipt allocation ledger. For each category the remaining requirement is the greater of zero and the sum of active daily targets less confirmed receipts in the last 24 hours. Subtracting the request's cumulative `fulfilledKg` as well could count the same receipts twice. Category coverage is a planning estimate. Excess in another category does not erase a shortage.

**Forecasts** require at least three unique qualifying records over at least two IST dates in the trailing 30 days. The active-day average divides total kg by distinct activity dates. The weekly estimate multiplies total kg by 7/30, including inactive dates in the calendar average. Donor estimates use logged non-cancelled surplus. NGO estimates use confirmed intake. Neither is a guaranteed prediction.

## Retrieval and performance

The two dashboards use donor identity or an inner join to the NGO's own active and completed reservations. The analytics projection omits phone numbers, addresses, assignment details, safety history and lifecycle history. Demand records are scoped to the signed-in NGO. The operational dashboards retain full records for detail dialogs. No Supabase failure selects local demo data.

Queries sort by ascending immutable UUID, a unique order even for identical timestamps. Each next page requires an ID strictly greater than the last received ID. A short response alone never ends pagination. An empty response completes it. Errors and non-increasing IDs reject the full result. The configured cap remains 1,000. Separate HTTP requests do not share a database snapshot. Concurrent writes can require a refresh. Server-side impact summaries run as single SQL calls.

| Synthetic rows | Audit median | After shared donor calculations |
| ---: | ---: | ---: |
| 100 | 2.45 ms | 2.43 ms |
| 1,000 | 11.54 ms | 5.89 ms |
| 5,000 | 54.52 ms | 24.20 ms |

The Node/Vite measurement used one warm-up and nine timed runs of donor KPI, pipeline, category, weekday, recommendations, weekly trends and forecast calculations. The updated view shares the filtered cohort and memoizes the result. These are local computation times only. Database, transfer and rendering time are excluded.

Mock HTTP tests exercised the actual Supabase query builders with 0, 999, 1,000, 1,001 and 2,501 rows, tied timestamps, and second-page failure. The staging integration compared the exact IDs for 1,001 extra donor listings and 1,001 extra requests alongside five lifecycle donations and three requests. The expected total active requirement was 1,029 kg.

## Database and privacy

The CLI link in this workspace points at production. All remote commands in this verification explicitly targeted `foodbridge-staging` (`jdisncivvwdltxexwith`). The active, healthy project name and reference were checked before remote work. Migration history ended at 014. A staging dry run contained only [migration 015](../supabase/migrations/20261216100015_analytics_reconciliation.sql). It was applied only on staging. The database history then ended at 015.

Catalog inspection confirmed identical B-tree columns and order for the donor, NGO and volunteer pairs. Migration 015 removed only the three redundant `idx_delivery_receipts_*_delivered` indexes. The original `idx_receipts_*_date` indexes, receipt primary key, unique donation ID and unique receipt code indexes remain.

Both impact functions are security definers with an empty search path. The public function returns platform totals and distinct participant counts. The private function accepts no caller-supplied identity and returns the authenticated owner's ID for validation by the client.

**Small populations** can reveal a single delivery's volume through the difference between successive aggregate totals. Keep the public surface free of identifiers, per-location and per-category drilldowns. If the platform needs stronger protection, consider publishing delayed daily totals or suppressing small cohorts. Those changes would affect the approved live counters and have not been enabled.

| RPC | Anonymous direct / effective | Authenticated direct / effective |
| --- | --- | --- |
| `get_public_impact_summary()` | yes / yes | yes / yes |
| `get_my_impact_summary()` | no / no | yes / yes |

The staging check used both ACL entries and `has_function_privilege`, which includes inherited grants. The catalog showed RLS enabled and forced on donations, reservations, food safety assessments, discrepancy reports, delivery receipts and NGO demand requests. None of these six tables allowed anonymous SELECT. Authenticated reads are subject to policy. The live tests covered cross-account denial, reservation access and participant history.

## Verification and handover

Antigravity previously reported 160 passing tests and a four-profile browser check. The independent baseline ran 153 locally and skipped seven live checks because the terminal lacked the opt-in environment. Both the old staging runner and Phase 10D browser harness were present in the Antigravity scratch directory. The current run used the signed-in Supabase CLI and temporary process variables. No manual credentials were needed.

The live suite requires `SUPABASE_TEST_URL` pointing to the verified staging project, `SUPABASE_TEST_PUBLISHABLE_KEY` or the older anonymous key, `SUPABASE_TEST_SERVICE_ROLE_KEY`, `SUPABASE_TEST_ALLOW_REMOTE=true` and `SUPABASE_TEST_TARGET_ENV=staging`. Only a test process should receive the service credential. Do not put it in Vite settings or a browser. Tests ran serially to avoid moving the shared receipt baseline during another test. The browser harness used the staging Vite mode, isolated Chrome profiles, scoped synthetic fixtures and an explicit target check. It was adapted in temporary storage so that no old profile directory was reused.

| Check | Result |
| --- | --- |
| TypeScript and production build | Passed. The Vite output was written to a temporary directory. |
| Local Vitest | 24 files, 168 passed, 0 failed, 7 skipped. The seven opt-in tests were run separately with staging enabled. |
| Focused live Phase 10D | 6 passed, 0 failed, 0 skipped. |
| Full staging run 1 | 174 passed, 1 failed, 0 skipped. The failure was the pre-existing Phase 10C three-way race expectation. |
| Full staging run 2 | 175 passed, 0 failed, 0 skipped across 24 files, including the seven live checks. No application or test files changed after this run. |
| Account isolation in Chrome | Passed twice with a simulated backend. Run `node scripts/verify-analytics-isolation.mjs` with Chrome installed. Set `CHROME_BIN` for a nonstandard location. |
| Four independent staging profiles | Public landing and impact, donor insights and impact, NGO receipt and demand, and volunteer delivery and impact. Tested 1280, 768, 375 and 320 px. |

The closing browser check initially timed out waiting for a reservation dialog after the NGO page returned to Overview. The temporary runner was changed to wait for the sign-in confirmation and enabled reservation controls. The retry completed the donation, reservation, pickup, delivery and receipt flow. It also verified a second donor saw an empty account. The browser accessed only the staging Supabase origin. All four widths passed without horizontal overflow, console errors or runtime exceptions. The missing CARTO key generated a map warning. Full map-tile rendering remains unverified.

The confirmed 12.15 kg produced 35 estimated portions and 30.38 kg CO₂e. With 24 kg of category targets, the NGO saw 11.85 kg unmet. The final run captured 30 local screenshots. After both attempts the staging checks returned zero users, profiles, donations, demands, reservations, assignments, receipts, discrepancies, lifecycle events, audit logs and safety assessments. Migration 015 remained the latest version.

### Concurrency caveat

The [Phase 10C test](../src/__tests__/volunteerBackendPhase10c.test.tsx#L850) starts pickup, assignment cancellation and NGO release concurrently. It requires exactly one of pickup and cancellation to succeed and always expects release to fail. [Migration 013](../supabase/migrations/20261215100013_volunteer_security_and_lifecycle_audit.sql#L262) permits the reserving NGO to release a volunteer-cancelled listing when there is no active assignment. If cancellation commits first, a later release can legitimately succeed. The first run stopped at the assertion before the test queried the final state, so that transaction order is a plausible explanation, not a verified trace. No Phase 10C test assertion or lifecycle RPC was changed.

### File inventory

| Area | Files |
| --- | --- |
| Routing and rendered state | `src/App.tsx`, `src/components/impact/ImpactView.tsx`, `src/components/intelligence/DonorWasteInsights.tsx`, `src/components/intelligence/NgoSupplyDemandView.tsx`, `src/components/landing/LandingPage.tsx` |
| Role metrics | `src/components/donor/DonorDashboard.tsx`, `src/components/ngo/NgoDashboard.tsx`, `src/components/volunteer/VolunteerDashboard.tsx` |
| Accounting | `src/services/analyticsService.ts`, `src/services/impactService.ts`, new `src/services/confirmedDelivery.ts`, `src/types/index.ts`, `src/utils/receiptFormat.ts` |
| Data access | `src/backend/types.ts`, `src/backend/supabase/SupabaseBackendProvider.ts`, `src/backend/supabase/donationMapper.ts`, existing Phase 10D work in `src/backend/localDemo/LocalDemoBackendProvider.ts` |
| Tests | Existing untracked `src/__tests__/analyticsPhase10d.test.tsx` extended. Added `src/__tests__/analyticsReconciliation.test.ts`, `scripts/analytics-isolation.jsx`, `scripts/verify-analytics-isolation.mjs`. |
| Database | Preserved existing untracked 014. Added `supabase/migrations/20261216100015_analytics_reconciliation.sql`. |
| Documentation and QA | This report, [deferred production work](../PRODUCTION_ROADMAP.md) and `.gitignore`. Staging screenshots and temporary runners are excluded from Git. |

The initial review covered 50 files. The 26 screenshots were local QA evidence. The other 24 were 16 modified source files, one new accounting module, two Vitest files, two reusable browser regression files, two migration files and this report. The closing pass added the roadmap and updated Git exclusions.

No new dependencies, theme edits, commits, pushes or Phase 11 work. The local default remains `local_demo`. The branch is `foodbridge-v2` at `c1ad05e`. Local `main` remains at `25e0f87`. Production was not queried or migrated. Its 001–006 history is from the handover.
