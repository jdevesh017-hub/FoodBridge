# FoodBridge controlled Vercel preview

For the December college presentation only, use the [temporary demonstration instructions](COLLEGE_DEMO.md). The closed-signup setup below remains the default.

Use a dedicated Vercel project for `foodbridge-v2` and the Supabase project **foodbridge-staging** (`jdisncivvwdltxexwith`). Keep the production database, GitHub default branch and local demo settings unchanged. These instructions start after release approval.

## 1. Clear the release blockers

1. Confirm the approved Phase 13B work and the preview files are committed and pushed to `origin/foodbridge-v2` after approval. Run `git status --short --branch`, `git rev-parse HEAD` and `git ls-remote origin refs/heads/foodbridge-v2`. Expect a clean tree and matching hashes. GitHub builds cannot see local changes.
2. In **foodbridge-staging** only, open Authentication → Sign In / Providers and turn off **Allow new users to sign up**. Keep email confirmation enabled. Check [Supabase signup settings](https://supabase.com/docs/guides/auth/general-configuration). Use approved test identities provisioned by the project owner and complete normal onboarding and role verification. Keep registration closed throughout the demonstration.
3. Staging already has migrations 001–018. No database command or Supabase integration is needed. Avoid running linked Supabase CLI commands from this checkout.

## 2. Create the Vercel project before connecting GitHub

The [Git integration](https://vercel.com/docs/git) normally selects `main` for production. Create an [empty project](https://vercel.com/docs/cli/project) first so the build checks and access protection are configured before the first Git build. Use the same Vercel account and scope throughout. Choose an available project name if needed.

```sh
npx --yes vercel@latest login
npx --yes vercel@latest project create foodbridge-staging-preview
```

Open the project in Vercel and configure Settings → Build and Deployment. Use the [Vite preset](https://vercel.com/docs/frameworks/frontend/vite) with these overrides.

| Setting | Value |
| --- | --- |
| Root directory | Repository root (`./`) |
| Node.js | 26.x |
| Install command | `npm ci` |
| Build command | `node scripts/check-vercel-preview.mjs && npm run build` |
| Output directory | `dist` |

Under Settings → Environment Variables, enable [access to System Environment Variables](https://vercel.com/docs/environment-variables/system-environment-variables). Vercel supplies `VERCEL_ENV` and `VERCEL_GIT_COMMIT_REF` automatically. Leave these values under Vercel's control.

Under Settings → Deployment Protection, enable **Vercel Authentication → All Deployments** and save before connecting Git. [All Deployments is free on Hobby](https://vercel.com/changelog/protect-production-deployments-for-free-on-every-plan) and covers production domains too. Use only approved testers with Vercel access. Leave exceptions and public bypass links disabled. The build script cannot inspect dashboard protection settings.

## 3. Configure browser variables

Add each value individually in **this dedicated project**. Select both **Preview** and **Production** [environment scopes](https://vercel.com/docs/environment-variables) with the same staging values. Leave Development unset. Check for conflicting team or branch overrides. The Production scope here is only a Vercel label. Never configure the FoodBridge production database in either scope.

| Name | Value |
| --- | --- |
| `VITE_BACKEND_MODE` | `supabase` |
| `VITE_SUPABASE_URL` | `https://jdisncivvwdltxexwith.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Publishable key from foodbridge-staging → Settings → API Keys |
| `VITE_CARTO_API_KEY` | Browser-safe CARTO basemap key with minimal permissions. Allow the exact preview origin in any referrer restrictions and preserve local access. |

Vite embeds these values in public JavaScript at build time. Redeploy after changing them. Never upload an environment file, service-role key, secret key, database password or SMTP credentials. No legacy anon key or demo flag is required. Keep `.env.local` set to `VITE_BACKEND_MODE=local_demo`.

The build command in `vercel.json` runs automatically. Set the same project-level override before connecting Git so branches without that file also fail closed if the script is absent. Both Preview and Production require `foodbridge-v2`, Supabase mode, the exact staging URL and both browser keys. The script checks staging Auth and blocks open registration, failed requests and inconclusive responses. Recheck signup before sharing access because settings can change after the build.

## 4. Connect and build only the approved branch

1. Grant the Vercel GitHub app access to `jdevesh017-hub/FoodBridge` only. Use Settings → Git → Connected Git Repository to connect that repository, or use the [Git connection command](https://vercel.com/docs/cli/git) below.

   ```sh
   npx --yes vercel@latest git connect https://github.com/jdevesh017-hub/FoodBridge.git --project foodbridge-staging-preview
   ```

2. Under Settings → Environments → Production → Branch Tracking, select `foodbridge-v2` for this staging-only project. Leave the GitHub default branch unchanged. Cancel any initial build of `main` or any other branch.
3. Under Deployments → Create Deployment enter `foodbridge-v2` or `https://github.com/jdevesh017-hub/FoodBridge/tree/foodbridge-v2`. Verify the approved commit. Either Preview or Production is acceptable with All Deployments enabled and the staging checks passing.
4. Copy the stable **branch** HTTPS domain from the deployment's Domains list. Use this same address for browser testing, CARTO and Auth. Open a signed-out private window for each URL, including the project domain, and verify the Vercel access gate appears before FoodBridge. Withhold access if it does not.

## 5. Set staging Auth URLs and email

In foodbridge-staging → Authentication → URL Configuration, substitute the actual branch hostname below. Retain existing local staging allowlist entries for `localhost:3001` and `127.0.0.1:3001`.

| Setting or purpose | URL |
| --- | --- |
| Site URL | `https://<preview-host>` |
| Redirect URLs – root | `https://<preview-host>/` |
| Redirect URLs – confirmation and resend | `https://<preview-host>/#/login` |
| Redirect URLs – password recovery | `https://<preview-host>/#/reset_password` |

FoodBridge uses hash routes. The browser handles fragments, and the root accepts the PKCE query string. There is no separate `/auth/callback` route. The two rewrites in `vercel.json` serve the SPA for direct visits to `/admin` and `/admin/`. Keep the Supabase confirmation link and intended redirect in any custom email template. Follow the [redirect URL guidance](https://supabase.com/docs/guides/auth/redirect-urls) and avoid wildcard access across Vercel projects.

Sign in through the Vercel gate first. Request a recovery link and open it on the same origin, device and browser profile that initiated the [PKCE flow](https://supabase.com/docs/guides/auth/sessions/pkce-flow). Verify the password change and sign-in. Use an approved test inbox for email checks and keep signup disabled.

If using [Supabase's built-in sender](https://supabase.com/docs/guides/auth/auth-smtp), delivery is best effort, limited to authorized project team addresses and currently two emails per hour per project. Confirm the actual staging SMTP configuration before inviting testers. For later production use, consider the [Resend free tier](https://resend.com/pricing) with a verified sending domain, SPF, DKIM and DMARC. Disable link tracking and store SMTP credentials only in Supabase Auth.

## 6. Hosted checks before a demonstration

- Confirm the approved SHA, approved branch, Vercel gate and closed staging signup. Verify Auth, REST and Realtime requests use only the staging project. Keep request URLs containing keys and callback codes out of screenshots and logs.
- Verify the landing page, fonts, images, impact view and Leaflet tiles. Refresh login, recovery and both admin paths. Check signed-out dashboard protection, regular user denial at the admin portal and role-specific dashboard access.
- On a physical phone, open the protected HTTPS branch URL in Safari or Chrome. Enable device location services. Deny the first [location request](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition), verify the fallback, then grant precise location in site settings. Test picker placement, touch dragging, pinch zoom and recentering.
- Use an approved test delivery with separate donor, NGO and volunteer sessions. On the volunteer phone select **Start Sharing**. Walk a short safe distance with the page foregrounded. Verify authorized viewers see position changes, a manually panned map stays put and an unrelated account sees no position.
- Interrupt connectivity briefly, check stale or unavailable location handling, then reconnect. Select **Stop Sharing**, confirm the position clears, and verify logout ends sharing. Finish the test workflow and remove only its synthetic data.
