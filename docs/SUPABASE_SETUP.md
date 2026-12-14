# FoodBridge Supabase CLI Migration & Verification Guide

Follow this reproducible Supabase CLI workflow before enabling `VITE_BACKEND_MODE="supabase"`.

> **Security Rule**: Never place your database password, `SUPABASE_SERVICE_ROLE_KEY`, or `sb_secret_*` keys inside `.env.local` under any `VITE_*` variable, and never commit `.env.local` or secrets to Git.

---

## 1. Environment Variables

In `.env.local` (already excluded via `.gitignore`):
```dotenv
VITE_DEMO_MODE="false"
VITE_BACKEND_MODE="local_demo"
VITE_SUPABASE_URL="https://YOUR-PROJECT-REF.supabase.co"
VITE_SUPABASE_PUBLISHABLE_KEY="sb_publishable_YOUR_KEY"
# Optional legacy fallback key if your project uses legacy JWT anon keys:
# VITE_SUPABASE_ANON_KEY="YOUR-LEGACY-ANON-JWT"
```

---

## 2. Reproducible Supabase CLI Migration Workflow

FoodBridge uses timestamped migrations under `supabase/migrations/` and project config in `supabase/config.toml`:
1. `supabase/migrations/20261214100001_schema.sql`
2. `supabase/migrations/20261214100002_rls_policies.sql`
3. `supabase/migrations/20261214100003_transactions_rpc.sql`
4. `supabase/migrations/20261214100004_grant_role_privileges.sql`
5. `supabase/migrations/20261214100005_profile_column_update_grants.sql`
6. `supabase/migrations/20261214100006_fix_rls_policy_recursion.sql`

### Step A — Verify Supabase GitHub Integration (Before CLI or Dashboard Deployment)
In **Supabase Dashboard -> Project Settings -> Integrations -> GitHub**, confirm whether automatic branch deployment is enabled. If automatic GitHub integration is inactive (recommended during initial setup), run migrations explicitly with Supabase CLI below so migration history stays deterministic.

### Step B — Link & Inspect Remote Schema / Migration History First
```bash
npx supabase@latest login
npx supabase@latest link --project-ref YOUR-PROJECT-REF

# 1. Inspect existing remote migration history (expected empty on a fresh project)
npx supabase@latest migration list --remote

# 2. Preview any existing remote schema drift before applying changes
npx supabase@latest db diff --remote
```
Never run `supabase db reset --remote` (or `--linked`) against production or shared projects.

### Step C — Preview & Apply Versioned Migrations Safely
```bash
# Dry-run the pending migrations against your linked remote database without modifying it
npx supabase@latest db push --remote --dry-run

# Confirm ONLY these 6 versions are queued:
#   - 20261214100001_schema.sql
#   - 20261214100002_rls_policies.sql
#   - 20261214100003_transactions_rpc.sql
#   - 20261214100004_grant_role_privileges.sql
#   - 20261214100005_profile_column_update_grants.sql
#   - 20261214100006_fix_rls_policy_recursion.sql

# Apply tracked migrations to remote PostgreSQL (records versions in supabase_migrations.schema_migrations)
npx supabase@latest db push --remote

# Verify all 6 migrations show matching Local & Remote versions
npx supabase@latest migration list --remote
```

---

## 3. Isolated Local or Staging Database Testing

`src/__tests__/supabaseIntegrationPhase9b.test.ts` includes a production-safety guard: live database tests refuse to run against any remote URL unless it is `localhost` / `127.0.0.1` OR explicitly declared as an isolated staging project distinct from `VITE_SUPABASE_URL`.

### Option 1: Disposable Local Stack (Requires Docker Desktop)
```bash
npx supabase@latest start
# Copy the local API URL, publishable/anon key, and service_role key printed by `supabase start`:
$env:SUPABASE_TEST_URL="http://127.0.0.1:54321"
$env:SUPABASE_TEST_ANON_KEY="<local-anon-key>"
$env:SUPABASE_TEST_SERVICE_ROLE_KEY="<local-service-role-key>"
npm test
npx supabase@latest stop
```

### Option 2: Isolated Staging Supabase Project (No Docker Required)
Create a separate staging Supabase project (never your production project), apply all 6 migrations via `supabase link` + `supabase db push --remote`, then run:
```powershell
$env:SUPABASE_TEST_URL="https://YOUR-STAGING-REF.supabase.co"
$env:SUPABASE_TEST_PUBLISHABLE_KEY="sb_publishable_YOUR_STAGING_KEY"
$env:SUPABASE_TEST_SERVICE_ROLE_KEY="<staging-service-role-key>"
$env:SUPABASE_TEST_ALLOW_REMOTE="true"
$env:SUPABASE_TEST_TARGET_ENV="staging"
npm.cmd test
```
