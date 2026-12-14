# FoodBridge Supabase Setup Guide (Manual Developer Steps)

Follow these steps when you are ready to provision a live PostgreSQL + Supabase backend for FoodBridge.

> **Security Rule**: Never place your database password or Supabase `service_role` key in `.env.local` under any `VITE_*` variable, and never commit `.env.local` to Git (`.gitignore` already ignores `.env*` while keeping `.env.example`).

---

## Step 1 — Create a Supabase Account and Project

1. Sign up or sign in at [https://supabase.com](https://supabase.com).
2. Click **New project** in your Supabase organization (the free tier is sufficient for development and testing).
3. Enter a project name (e.g., `foodbridge-dev`), choose a strong database password (save it in a password manager; do **not** put it in frontend files), and select your closest region (e.g., `ap-south-1` Mumbai).
4. Wait ~1–2 minutes for PostgreSQL provisioning to finish.

---

## Step 2 — Obtain Public Client Configuration

In the Supabase Dashboard for your project:

1. Open **Project Settings -> Data API** (or **API Keys**).
2. Copy ONLY these two **public** values:
   - **Project URL** (`https://<project-ref>.supabase.co`) -> maps to `VITE_SUPABASE_URL`
   - **Publishable key** (`sb_publishable_...`) -> maps to `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy **anon** JWT key -> `VITE_SUPABASE_ANON_KEY`; both are supported).
3. Leave the **secret** / **service_role** keys strictly unused in frontend code; only server-side scripts or Edge Functions may ever use them.

---

## Step 3 — Configure Environment Variables Securely

In the project root (`c:\Users\jdeve\FoodBridge\FoodBridge`):

1. Copy `.env.example` to `.env.local` (if you already have `.env.local` with `VITE_CARTO_API_KEY`, append the new keys to it).
2. For **Phase 9A** (keeps frontend in local demo mode while saving your Supabase credentials):
   ```dotenv
   VITE_DEMO_MODE="false"
   VITE_BACKEND_MODE="local_demo"
   VITE_SUPABASE_URL="https://YOUR-PROJECT-REF.supabase.co"
   VITE_SUPABASE_PUBLISHABLE_KEY="sb_publishable_YOUR_KEY"
   # Or, if using a legacy project key:
   # VITE_SUPABASE_ANON_KEY="YOUR-LEGACY-ANON-JWT"
   ```
3. Only switch `VITE_BACKEND_MODE="supabase"` after Phase 9B wires Supabase Auth and async repositories into the UI.

---

## Step 4 — Apply Database Migrations

Apply the three SQL migrations strictly in numeric order:

### Option A: Supabase Dashboard SQL Editor (No CLI required)
1. Open **SQL Editor -> New query** in your Supabase project dashboard.
2. Paste and run `supabase/migrations/001_schema.sql`.
3. Paste and run `supabase/migrations/002_rls_policies.sql`.
4. Paste and run `supabase/migrations/003_transactions_rpc.sql`.

### Option B: Supabase CLI
```bash
npx supabase login
npx supabase link --project-ref YOUR-PROJECT-REF
npx supabase db push
```
Confirm in **Table Editor** and **Database -> Functions** that all 15 tables, RLS policies, triggers, and RPC functions (`confirm_reservation`, `accept_volunteer_assignment`, `confirm_ngo_receipt`, `get_public_impact_summary`, etc.) are present.

---

## Step 5 — Verify Database Connectivity & Security

1. In Supabase **SQL Editor**, verify RLS is active on all core tables:
   ```sql
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
   ORDER BY tablename;
   ```
   Every FoodBridge table should report `rowsecurity = true`.
2. Verify anonymous access to private tables is blocked and `get_public_impact_summary` responds via REST:
   ```bash
   curl -s -X POST "https://YOUR-PROJECT-REF.supabase.co/rest/v1/rpc/get_public_impact_summary" \
     -H "apikey: YOUR-PUBLIC-ANON-KEY" \
     -H "Authorization: Bearer YOUR-PUBLIC-ANON-KEY" \
     -H "Content-Type: application/json" \
     -d "{}"
   ```
   Expected response (on a fresh empty database): zeroed aggregate JSON with no user IDs, emails, phones, or addresses.
3. Verify unauthorized anonymous table reads fail (`401`/`403`/empty permission denied):
   ```bash
   curl -i "https://YOUR-PROJECT-REF.supabase.co/rest/v1/profiles" \
     -H "apikey: YOUR-PUBLIC-ANON-KEY"
   ```
4. Optional live database integration check (once a test Supabase project is provisioned):
   Set `SUPABASE_TEST_URL` and `SUPABASE_TEST_ANON_KEY` in your test environment before running `npm test` so live DB integration checks execute against the real database.
