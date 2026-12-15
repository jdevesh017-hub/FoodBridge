import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import { LoginPage } from '../components/auth/LoginPage';
import { RegisterPage } from '../components/auth/RegisterPage';
import { AccountStatusView } from '../components/auth/AccountStatusView';
import { DonorDashboard } from '../components/donor/DonorDashboard';
import { NgoDashboard } from '../components/ngo/NgoDashboard';
import { VolunteerDashboard } from '../components/volunteer/VolunteerDashboard';
import * as backendConfig from '../backend/config';
import {
  BackendOperationError,
  getSupabasePublicConfig,
  resolveBackendMode,
} from '../backend/config';
import { SupabaseBackendProvider } from '../backend/supabase/SupabaseBackendProvider';
import { AuthRegistrationInput, IAsyncAuthGateway } from '../backend/types';
import { storageAdapter } from '../services/storageAdapter';
import { authService } from '../services/authService';
import { UserProfile } from '../types';

const TEST_STAGING_URL = process.env.SUPABASE_TEST_URL || '';
const TEST_STAGING_ANON_KEY =
  process.env.SUPABASE_TEST_PUBLISHABLE_KEY || process.env.SUPABASE_TEST_ANON_KEY || '';
const TEST_STAGING_SERVICE_KEY = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY || '';
const PROD_SUPABASE_URL = process.env.VITE_SUPABASE_URL || '';

function isIsolatedTarget(url: string): boolean {
  if (!url) return false;
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(url.trim())) return true;
  if (
    process.env.SUPABASE_TEST_ALLOW_REMOTE === 'true' &&
    process.env.SUPABASE_TEST_TARGET_ENV === 'staging'
  ) {
    const cleanProd = PROD_SUPABASE_URL.trim().replace(/\/+$/, '');
    const cleanTarget = url.trim().replace(/\/+$/, '');
    return Boolean(cleanTarget && cleanTarget !== cleanProd);
  }
  return false;
}

const CAN_RUN_STAGING_AUTH =
  isIsolatedTarget(TEST_STAGING_URL) &&
  Boolean(TEST_STAGING_ANON_KEY) &&
  Boolean(TEST_STAGING_SERVICE_KEY);

describe('Phase 9C: Supabase Auth UI, Verification Distinction & Isolation', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('LoginPage in supabase mode renders password login, Forgot password, Reset password, and hides demo accounts', () => {
    const mockAuth: IAsyncAuthGateway = {
      getCurrentSession: async () => ({
        role: 'public',
        profile: null,
        isDemoMode: false,
      }),
      signUp: async () => ({ success: false }),
      signInWithPassword: async () => ({ success: false }),
      completeProfileOnboarding: async () => ({ success: false }),
      signOut: async () => {},
    };

    const signInHtml = renderToString(
      <LoginPage
        modeOverride="supabase"
        authGatewayOverride={mockAuth}
        onBackHome={() => {}}
        onGoToRegister={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(signInHtml).toContain('Welcome back');
    expect(signInHtml).toContain('type="password"');
    expect(signInHtml).toContain('Forgot password?');
    expect(signInHtml).toContain('Email confirmation activates sign-in');
    expect(signInHtml).not.toContain('Developer demo accounts');
    expect(signInHtml).not.toContain('Chef Marcus');

    const forgotHtml = renderToString(
      <LoginPage
        modeOverride="supabase"
        authGatewayOverride={mockAuth}
        initialSubView="forgot_password"
        onBackHome={() => {}}
        onGoToRegister={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(forgotHtml).toContain('Reset password');
    expect(forgotHtml).toContain('Send Reset Link');

    const resetHtml = renderToString(
      <LoginPage
        modeOverride="supabase"
        authGatewayOverride={mockAuth}
        initialSubView="reset_password"
        onBackHome={() => {}}
        onGoToRegister={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(resetHtml).toContain('Set new password');
    expect(resetHtml).toContain('Update Password');
  });

  it('RegisterPage in supabase mode renders password confirmation, hides dev test locations, and supports onboarding completion', () => {
    const step2Html = renderToString(
      <RegisterPage
        modeOverride="supabase"
        initialRole="ngo"
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(step2Html).toContain('Password *');
    expect(step2Html).toContain('Confirm password *');
    expect(step2Html).toContain('NGO registration number *');
    expect(step2Html).not.toContain('Developer test locations');
    expect(step2Html).not.toContain('Demo mode:');

    const onboardingHtml = renderToString(
      <RegisterPage
        modeOverride="supabase"
        initialRole="volunteer"
        onboardingUser={{ email: 'onboard@foodbridge.test', authUserId: 'uid_123' }}
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(onboardingHtml).toContain('Complete your Volunteer profile');
    expect(onboardingHtml).toContain('Save Profile');
    expect(onboardingHtml).not.toContain('Confirm password *');
  });

  it('AccountStatusView clearly distinguishes email confirmation from FoodBridge administrator verification', () => {
    const pendingUser: UserProfile = {
      id: 'usr_pending_1',
      email: 'pending.ngo@example.org',
      role: 'ngo',
      fullName: 'Sister Asha',
      organizationName: 'Community Harvest Shelter',
      ngoRegistrationNumber: 'NGO-2026-0091',
      phone: '+91 98200 12345',
      address: '42 Harbor Road',
      lat: 19.076,
      lng: 72.8777,
      verified: false,
      isDemoUser: false,
    };

    const pendingHtml = renderToString(
      <AccountStatusView
        user={pendingUser}
        isSupabaseMode={true}
        onRefreshStatus={() => {}}
        onGoToPortal={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(pendingHtml).toContain('Step 1 · Email Address');
    expect(pendingHtml).toContain('Confirmed');
    expect(pendingHtml).toContain('Step 2 · FoodBridge Verification');
    expect(pendingHtml).toContain('Pending Review');
    expect(pendingHtml).toContain('Phase 9C Scope Notice');

    const verifiedHtml = renderToString(
      <AccountStatusView
        user={{ ...pendingUser, verified: true }}
        isSupabaseMode={true}
        onGoToPortal={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(verifiedHtml).toContain('Verified');
    expect(verifiedHtml).not.toContain('Pending Review');
  });

  it('Refuses localStorage fallback on unreachable Supabase endpoint and enforces Supabase config validation', async () => {
    expect(resolveBackendMode({ VITE_BACKEND_MODE: 'supabase' })).toBe('supabase');
    expect(() =>
      getSupabasePublicConfig({
        VITE_BACKEND_MODE: 'supabase',
        VITE_SUPABASE_URL: 'https://invalid.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_not_allowed',
      })
    ).toThrow(/Security violation/i);

    const brokenProvider = new SupabaseBackendProvider(
      { url: 'http://127.0.0.1:59999', anonKey: 'sb_publishable_test' },
      { persistSession: false, detectSessionInUrl: false }
    );
    await expect(brokenProvider.publicImpact.getPublicImpactSummary()).rejects.toThrow(
      BackendOperationError
    );
  });

  it('Prevents localStorage spoofing from granting a session in SupabaseBackendProvider', async () => {
    // Inject a forged demo donor session into localStorage adapter
    authService.signInWithDemoPersona('donor');
    expect(authService.getCurrentSession().role).toBe('donor');

    const provider = new SupabaseBackendProvider(
      { url: 'https://example-unused.supabase.co', anonKey: 'sb_publishable_fake' },
      { persistSession: false, detectSessionInUrl: false }
    );
    const resolved = await provider.auth.getCurrentSession();
    expect(resolved.role).toBe('public');
    expect(resolved.profile).toBeNull();
    expect(resolved.isDemoMode).toBe(false);
  });

  it('Disables operational dashboard writes and hides local demo records when backend mode is supabase', () => {
    const modeSpy = vi.spyOn(backendConfig, 'resolveBackendMode').mockReturnValue('supabase');
    try {
      const donorUser: UserProfile = {
        id: 'donor_grand_meridian',
        email: 'donor@example.org',
        role: 'donor',
        fullName: 'Live Donor',
        organizationName: 'Verified Donor Kitchen',
        phone: '+91 98200 11111',
        address: '101 Live St',
        lat: 19.076,
        lng: 72.8777,
        verified: false,
        isDemoUser: false,
      };
      const ngoUser: UserProfile = { ...donorUser, id: 'ngo_hope_kitchen', role: 'ngo', organizationName: 'Live Shelter' };
      const volUser: UserProfile = { ...donorUser, id: 'volunteer_alex', role: 'volunteer', organizationName: undefined };

      const donorHtml = renderToString(
        <DonorDashboard
          user={donorUser}
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      ).replace(/<!-- -->/g, '');
      expect(donorHtml).not.toContain('Grand Meridian Banquet');
      expect(donorHtml).toContain('disabled=""');

      const ngoHtml = renderToString(
        <NgoDashboard
          user={ngoUser}
          initialTab="discover"
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      ).replace(/<!-- -->/g, '');
      expect(ngoHtml).not.toContain('Artisan Whole Wheat Loaves');
      expect(ngoHtml).toContain('disabled=""');

      const volHtml = renderToString(
        <VolunteerDashboard
          user={volUser}
          initialTab="overview"
          onViewSafetyAudit={() => {}}
          onShowToast={() => {}}
          onNavigate={() => {}}
        />
      ).replace(/<!-- -->/g, '');
      expect(volHtml).not.toContain('Hope Community Kitchen');
    } finally {
      modeSpy.mockRestore();
    }
  });
});

describe.runIf(CAN_RUN_STAGING_AUTH)(
  'Phase 9C Live Staging Auth, Onboarding, Approval, Recovery & Isolation Suite',
  () => {
    it(
      'Verifies 3-role onboarding, duplicate/invalid/unconfirmed errors, verification lifecycle, recovery, refresh & isolation on foodbridge-staging',
      { timeout: 120_000 },
      async () => {
        const admin = createClient(TEST_STAGING_URL, TEST_STAGING_SERVICE_KEY, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const runTag = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const createdUserIds: string[] = [];

        const donorEmail = `fb.p9c.donor.${runTag}@example.com`;
        const ngoEmail = `fb.p9c.ngo.${runTag}@example.com`;
        const volEmail = `fb.p9c.vol.${runTag}@example.com`;
        const partialEmail = `fb.p9c.partial.${runTag}@example.com`;
        const sharedPassword = `Fb9cPass#${runTag}!`;

        const makeProvider = (persist = false) =>
          new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: persist, detectSessionInUrl: false }
          );

        const donorInput: AuthRegistrationInput = {
          email: donorEmail,
          password: sharedPassword,
          role: 'donor',
          fullName: 'Phase9C Donor',
          phone: '+91 98200 10001',
          address: '101 Donor Plaza',
          lat: 19.076,
          lng: 72.8777,
          organizationName: `Phase9C Kitchen ${runTag}`,
          organizationType: 'restaurant',
        };

        try {
          const donorProvider = makeProvider();

          // 1. Live signUp behavior (respects email confirmation; does not claim inbox delivery)
          console.info('[Phase 9C Staging] 1/9 Testing live signUp & unconfirmed email block');
          const signUpRes = await donorProvider.auth.signUp(donorInput);
          if (!signUpRes.success) {
            console.warn('[Phase 9C Staging] live signUp blocked by provider:', signUpRes.error);
          }
          const isMailerOrDomainRestriction = Boolean(
            !signUpRes.success &&
              signUpRes.error &&
              /rate limit|invalid|bounce|disabled|smtp|sending/i.test(signUpRes.error)
          );

          let donorId: string;
          if (!isMailerOrDomainRestriction) {
            expect(signUpRes.success).toBe(true);
            expect(signUpRes.requiresEmailConfirmation).toBe(true);
            expect(signUpRes.user).toBeNull();

            const listRes = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
            const matchedDonor = listRes.data.users.find((u) => u.email === donorEmail);
            expect(matchedDonor).toBeDefined();
            donorId = matchedDonor!.id;
            createdUserIds.push(donorId);

            // Profile must NOT exist prior to email confirmation
            const { data: preConfirmProfile } = await admin
              .from('profiles')
              .select('id')
              .eq('id', donorId)
              .maybeSingle();
            expect(preConfirmProfile).toBeNull();

            // Signing in before email confirmation is blocked
            const unconfirmedSignIn = await donorProvider.auth.signInWithPassword(
              donorEmail,
              sharedPassword
            );
            expect(unconfirmedSignIn.success).toBe(false);
            expect(unconfirmedSignIn.requiresEmailConfirmation).toBe(true);

            // Duplicate signup against existing email must fail cleanly
            const dupRes = await donorProvider.auth.signUp(donorInput);
            expect(dupRes.success).toBe(false);

            // Confirm email via admin to verify confirmation trigger (SMTP inbox delivery remains separately documented)
            await admin.auth.admin.updateUserById(donorId, { email_confirm: true });
          } else {
            // Fallback if built-in SMTP hourly cap was hit during repeated test runs
            const created = await admin.auth.admin.createUser({
              email: donorEmail,
              password: sharedPassword,
              email_confirm: false,
              user_metadata: {
                role: 'donor',
                full_name: donorInput.fullName,
                phone: donorInput.phone,
                address: donorInput.address,
                lat: donorInput.lat,
                lng: donorInput.lng,
                organization_name: donorInput.organizationName,
                organization_type: donorInput.organizationType,
              },
            });
            donorId = created.data.user!.id;
            createdUserIds.push(donorId);
            const unconfirmedSignIn = await donorProvider.auth.signInWithPassword(
              donorEmail,
              sharedPassword
            );
            expect(unconfirmedSignIn.success).toBe(false);
            expect(unconfirmedSignIn.requiresEmailConfirmation).toBe(true);

            // Duplicate signup against existing email must fail cleanly
            const dupRes = await donorProvider.auth.signUp(donorInput);
            expect(dupRes.success).toBe(false);

            await admin.auth.admin.updateUserById(donorId, { email_confirm: true });
          }

          // 2. Invalid credentials rejected
          console.info('[Phase 9C Staging] 2/9 Testing invalid credentials');
          const wrongPassRes = await donorProvider.auth.signInWithPassword(
            donorEmail,
            'WrongPassword999!'
          );
          expect(wrongPassRes.success).toBe(false);
          expect(wrongPassRes.error).toMatch(/invalid/i);

          // 3. Valid sign-in after confirmation -> profile & org created exactly once with verified=false
          console.info('[Phase 9C Staging] 3/9 Testing confirmed donor profile & pending verification');
          const donorSignIn = await donorProvider.auth.signInWithPassword(donorEmail, sharedPassword);
          expect(donorSignIn.success).toBe(true);
          expect(donorSignIn.user?.id).toBe(donorId);
          expect(donorSignIn.user?.role).toBe('donor');
          expect(donorSignIn.user?.verified).toBe(false);
          expect(donorSignIn.user?.organizationName).toBe(donorInput.organizationName);

          // Repeat RPC onboarding must stay idempotent without creating duplicates or flipping verified
          await donorProvider.auth.completeProfileOnboarding(donorInput);
          const { count: donorProfileCount } = await admin
            .from('profiles')
            .select('*', { count: 'exact', head: true })
            .eq('id', donorId);
          expect(donorProfileCount).toBe(1);

          // Unverified donor is blocked from operational writes by PostgreSQL
          await expect(
            donorProvider.donations.createAtomic({
              foodName: 'Blocked Unverified Rice',
              foodCategory: 'prepared_meals',
              description: 'Test',
              dietaryTags: [],
              donorEstimatedKg: 5,
              storageCondition: 'hot_held',
              temperatureCelsius: 68,
              preparationTimestamp: new Date(Date.now() - 10 * 60000).toISOString(),
              isAllergenLabelled: true,
              isCleanPackaged: true,
              packagingCondition: 'food_grade_sealed',
              pickupWindowStart: new Date().toISOString(),
              pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
            })
          ).rejects.toThrow(/verification pending/i);

          // 4. Unauthorized self-verification & role escalation must fail
          console.info('[Phase 9C Staging] 4/9 Testing unauthorized self-verification & role escalation blocks');
          const { error: selfVerifyErr } = await donorProvider.client
            .from('profiles')
            .update({ verified: true })
            .eq('id', donorId);
          expect(selfVerifyErr).not.toBeNull();

          const { error: roleSwapErr } = await donorProvider.client
            .from('profiles')
            .update({ role: 'ngo' })
            .eq('id', donorId);
          expect(roleSwapErr).not.toBeNull();

          // 5. Authorized admin approval unlocks verified=true cleanly on refreshSessionProfile
          console.info('[Phase 9C Staging] 5/9 Testing privileged admin approval & profile refresh');
          await admin.from('profiles').update({ verified: true }).eq('id', donorId);
          await admin
            .from('donor_organizations')
            .update({ verified: true })
            .eq('owner_user_id', donorId);

          const refreshed = await donorProvider.auth.refreshSessionProfile!();
          expect(refreshed.profile?.verified).toBe(true);

          // 6. NGO & Volunteer role registration + incomplete onboarding recovery
          console.info('[Phase 9C Staging] 6/9 Testing NGO, Volunteer, and incomplete onboarding recovery');
          const ngoCreate = await admin.auth.admin.createUser({
            email: ngoEmail,
            password: sharedPassword,
            email_confirm: true,
            user_metadata: {
              role: 'ngo',
              full_name: 'Phase9C NGO Lead',
              phone: '+91 98200 20002',
              address: '202 Shelter Ave',
              lat: 19.062,
              lng: 72.855,
              organization_name: `Phase9C Shelter ${runTag}`,
              ngo_registration_number: `NGO-P9C-${runTag}`,
            },
          });
          const ngoId = ngoCreate.data.user!.id;
          createdUserIds.push(ngoId);

          const ngoProvider = makeProvider();
          const ngoSignIn = await ngoProvider.auth.signInWithPassword(ngoEmail, sharedPassword);
          expect(ngoSignIn.success).toBe(true);
          expect(ngoSignIn.user?.role).toBe('ngo');
          expect(ngoSignIn.user?.verified).toBe(false);
          expect(ngoSignIn.user?.ngoRegistrationNumber).toBe(`NGO-P9C-${runTag}`);

          // Incomplete onboarding user (confirmed email, no metadata) -> needsOnboarding: true -> completes once
          const partialCreate = await admin.auth.admin.createUser({
            email: partialEmail,
            password: sharedPassword,
            email_confirm: true,
          });
          const partialId = partialCreate.data.user!.id;
          createdUserIds.push(partialId);

          const volProvider = makeProvider();
          const partialSignIn = await volProvider.auth.signInWithPassword(partialEmail, sharedPassword);
          expect(partialSignIn.success).toBe(true);
          expect(partialSignIn.needsOnboarding).toBe(true);
          expect(partialSignIn.user).toBeNull();

          const onboarded = await volProvider.auth.completeProfileOnboarding({
            email: partialEmail,
            role: 'volunteer',
            fullName: 'Phase9C Volunteer',
            phone: '+91 98200 30003',
            address: '303 Courier Lane',
            lat: 19.07,
            lng: 72.86,
            serviceRadiusKm: 15,
          });
          expect(onboarded.success).toBe(true);
          expect(onboarded.user?.role).toBe('volunteer');
          expect(onboarded.user?.verified).toBe(false);
          expect(onboarded.user?.serviceRadiusKm).toBe(15);

          // Also create standard Volunteer metadata signup path
          const volCreate = await admin.auth.admin.createUser({
            email: volEmail,
            password: sharedPassword,
            email_confirm: true,
            user_metadata: {
              role: 'volunteer',
              full_name: 'Phase9C Courier Two',
              phone: '+91 98200 40004',
              address: '404 Dispatch Road',
              lat: 19.08,
              lng: 72.87,
              service_radius_km: 12,
            },
          });
          createdUserIds.push(volCreate.data.user!.id);

          // 7. Cross-account profile isolation
          console.info('[Phase 9C Staging] 7/9 Testing cross-account isolation');
          const { data: crossReadProfile } = await ngoProvider.client
            .from('profiles')
            .select('id, email')
            .eq('id', donorId)
            .maybeSingle();
          expect(crossReadProfile).toBeNull();

          // 8. Session restoration, expired/revoked session handling, password update & logout
          console.info('[Phase 9C Staging] 8/9 Testing session refresh, password update, expiry, & logout');
          const storageBacking = new Map<string, string>();
          const memStorage = {
            getItem: (k: string) => storageBacking.get(k) ?? null,
            setItem: (k: string, v: string) => {
              storageBacking.set(k, v);
            },
            removeItem: (k: string) => {
              storageBacking.delete(k);
            },
          };

          const persistentProvider = new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: true, detectSessionInUrl: false, storage: memStorage }
          );
          const pSignIn = await persistentProvider.auth.signInWithPassword(ngoEmail, sharedPassword);
          expect(pSignIn.user?.id).toBe(ngoId);

          // Second client instance restores session from storage
          const restoredProvider = new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: true, detectSessionInUrl: false, storage: memStorage }
          );
          const restoredSession = await restoredProvider.auth.getCurrentSession();
          expect(restoredSession.profile?.id).toBe(ngoId);
          expect(restoredSession.role).toBe('ngo');

          // Password update on authenticated recovery/user session
          const updatedPassword = `Fb9cNewPass#${runTag}!`;
          const pwdRes = await restoredProvider.auth.updatePassword!(updatedPassword);
          expect(pwdRes.success).toBe(true);

          await restoredProvider.auth.signOut();
          const postSignOut = await restoredProvider.auth.getCurrentSession();
          expect(postSignOut.role).toBe('public');
          expect(postSignOut.profile).toBeNull();

          // Old password rejected; new password succeeds
          const oldPwdAttempt = await ngoProvider.auth.signInWithPassword(ngoEmail, sharedPassword);
          expect(oldPwdAttempt.success).toBe(false);
          const newPwdAttempt = await ngoProvider.auth.signInWithPassword(ngoEmail, updatedPassword);
          expect(newPwdAttempt.success).toBe(true);
          await ngoProvider.auth.signOut();

          // Simulate expired/invalidated JWT stored locally -> getCurrentSession reports sessionExpired
          await persistentProvider.auth.signInWithPassword(ngoEmail, updatedPassword);
          const storageKey = [...storageBacking.keys()].find((k) => k.includes('auth-token'));
          expect(storageKey).toBeDefined();
          const parsedToken = JSON.parse(storageBacking.get(storageKey!)!);
          parsedToken.access_token = `${parsedToken.access_token}tampered`;
          parsedToken.refresh_token = 'invalid-refresh-token';
          storageBacking.set(storageKey!, JSON.stringify(parsedToken));

          const expiredProvider = new SupabaseBackendProvider(
            { url: TEST_STAGING_URL, anonKey: TEST_STAGING_ANON_KEY },
            { persistSession: true, detectSessionInUrl: false, storage: memStorage }
          );
          const expiredSession = await expiredProvider.auth.getCurrentSession();
          expect(expiredSession.role).toBe('public');
          expect(expiredSession.profile).toBeNull();
          expect(expiredSession.sessionExpired).toBe(true);

          await donorProvider.auth.signOut();
          await volProvider.auth.signOut();
          console.info('[Phase 9C Staging] 9/9 All staging auth verification checks succeeded');
        } finally {
          for (const uid of createdUserIds) {
            await admin.from('audit_logs').delete().eq('actor_id', uid);
            await admin.from('ngo_organizations').delete().eq('owner_user_id', uid);
            await admin.from('donor_organizations').delete().eq('owner_user_id', uid);
            await admin.from('volunteer_profiles').delete().eq('user_id', uid);
            await admin.from('profiles').delete().eq('id', uid);
            await admin.auth.admin.deleteUser(uid);
          }
        }
      }
    );
  }
);
