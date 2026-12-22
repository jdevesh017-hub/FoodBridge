# College presentation · December 2026

Use the staging deployment on branch `foodbridge-v2` and Supabase project `foodbridge-staging` (`jdisncivvwdltxexwith`). Synthetic data only. Simulate handovers, use a fictional address and avoid sharing real GPS positions.

## Before the presentation

1. Keep **Vercel Authentication → All Deployments** enabled. In the staging project's Deployments list open the current deployment → Share → **Anyone with the link** → Copy Link. Test that exact [shareable link](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/sharable-links) in a private browser without signing into Vercel. Keep it off public pages. Anyone with it can reach FoodBridge.
2. Use separate browser profiles or devices per role. Open the share link once in each. Use the same deployed hostname with path `/admin` in the presenter's own browser. Never distribute the administrator password or project credentials.
3. Use the three existing approved accounts as backups. For a live registration choose a fresh fictional email such as `demo-kitchen-27@foodbridge.test`, complete all required fields, select a map pin, and submit. Migration `019` automatically approves new Donor, NGO, and Volunteer demonstration accounts on `foodbridge-staging` until `2026-12-25T00:00:00+05:30`, so the presenter lands directly in the active role dashboard without waiting for manual administrator approval. Suspended and rejected accounts remain blocked, and public administrator registration remains impossible.
4. The staging-only Auth settings are **Allow new users to sign up** on and **Confirm email** off. Email ownership is unverified even if older page copy mentions confirmation. No inbox or recovery email is needed for this demo. The staging Auth endpoint is reachable independently of Vercel. Never use actual personal email addresses.
5. Demonstrate donor listing → NGO reservation → volunteer assignment and pickup → delivery → NGO receipt. Show the resulting impact once. Keep a fallback session ready. Signing out can invalidate another session for the same account.

## Build settings

Add `FOODBRIDGE_DEMO_SIGNUP=synthetic` to the staging Vercel project's **Production** label only. This is a build variable. Use `confirmed` instead only with working email delivery and confirmation enabled. Keep the original four browser variables, system variables, branch and deployment protection. The override rejects other projects, branches, mismatched Auth flags and builds from 25 December 2026 at midnight IST. The cutoff does not change the running website or close signup.

## Immediately after presenting

- In `foodbridge-staging` Auth, disable **Allow new users to sign up** and restore **Confirm email**. Verify both settings.
- In `foodbridge-staging` SQL Editor (as database owner), disable temporary automatic participant approval immediately:

  ```sql
  update public.demo_auto_approval_config
  set enabled = false,
      reason = 'College presentation concluded; normal manual verification restored.',
      updated_at = now()
  where id = true;
  ```

- Remove the temporary `FOODBRIDGE_DEMO_SIGNUP` build variable from `foodbridge-staging-preview` on Vercel and redeploy `foodbridge-v2` so `scripts/check-vercel-preview.mjs` enforces closed signup again.
- Revoke the examiner share link in Vercel's Share menu and test a fresh private browser.
- Revoke any temporary administrator membership using [the administrator guide](ADMIN_PORTAL.md), end demo sessions and retire only identified synthetic accounts and their fixtures. Remove the private login file once access is revoked. Enabling confirmation does not reverify auto-confirmed users.
- Before any future public registration, configure verified SMTP, test confirmation and recovery with an external inbox, review rate limits and finish physical-device checks. Keep `main` and production (`ppeseadzkhlnazcanskn`) untouched.
