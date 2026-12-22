import { createDeliveryGps } from './deliveryGps';
import { createRefreshSubscriber } from './realtimeRefresh';
import { CLAIMED_ACTIVE_STATUSES, DELIVERY_ACTIVE_STATUSES, DONOR_ACTIVE_STATUSES } from '../activeStatuses';
import { SupabaseClient } from '@supabase/supabase-js';
import {
  AuditEvent,
  DiscrepancyReport,
  FoodDonation,
  ImpactStatistics,
  UserProfile,
} from '../../types';
import { BackendOperationError, SupabasePublicConfig } from '../config';
import {
  AuthChangeEventType,
  AuthRegistrationInput,
  CreateDonationInput,
  IAsyncAuditEventRepository,
  IAsyncAuthGateway,
  IAsyncDeliveryRepository,
  IAsyncDemandRepository,
  IAsyncDonationRepository,
  IAsyncPublicImpactGateway,
  IAsyncReservationRepository,
  IAsyncUserRepository,
  IBackendProvider,
  ResolvedAuthSession,
  UpdateDonationInput,
} from '../types';
import { createFoodBridgeSupabaseClient } from './supabaseClient';
import { mapSupabaseDemandRow, mapSupabaseDonationRow } from './donationMapper';
import { calculateDistanceKm } from '../../services/volunteerService';

interface RpcOutcome {
  success?: boolean;
  error?: string;
  donation_id?: string;
  idempotent_replay?: boolean;
  expires_at?: string;
}

const DONATION_EMBEDDED_SELECT =
  '*,food_safety_assessments(*),food_safety_history(*),donation_private_contacts(*),reservations(*),volunteer_assignments(*),delivery_lifecycle_events(*),discrepancy_reports(*),delivery_receipts(*)';

// Keyset pagination by immutable, unique UUID. The server may cap even a short page.
// Stop only on an empty page, and never publish a partial result after a failed request.
type Row = Record<string, unknown>;
async function readPages(
  fetchPage: (after?: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  context: string
): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const { data, error } = await fetchPage(cursor);
    throwIfSupabaseError(error, context);
    if (!Array.isArray(data)) throw new BackendOperationError(context);
    if (!data.length) return rows;
    for (const row of data) {
      if (!row.id || (cursor && row.id <= cursor)) throw new BackendOperationError('Invalid page order');
      cursor = row.id;
      rows.push(row);
    }
  }
}

const ANALYTICS_SELECT = [
  'id,donor_id,origin,food_category,status,created_at,pickup_window_end',
  'donor_estimated_kg,measured_kg,pickup_confirmed_kg',
  'food_safety_assessments(safe_consume_until)',
  'discrepancy_reports(resolution_status)',
  'delivery_receipts(id,donation_id,delivered_kg,delivered_at,is_demo_data)',
].join(',');

function throwIfSupabaseError(
  error: { message: string; code?: string; status?: number; details?: string; hint?: string } | null,
  context: string
): void {
  if (error) {
    const extra = [error.details, error.hint].filter(Boolean).join(' | ');
    const fullMsg = extra ? `${context}: ${error.message} (${extra})` : `${context}: ${error.message}`;
    throw new BackendOperationError(fullMsg, error.status, error.code);
  }
}

/**
 * Official @supabase/supabase-js Backend Provider.
 * Connects strictly to PostgreSQL RLS tables, Auth sessions, and SECURITY DEFINER RPCs.
 * Never silently falls back to localStorage on misconfiguration, network, or permission errors.
 */
export class SupabaseBackendProvider implements IBackendProvider {
  public readonly mode = 'supabase' as const;
  public readonly client: SupabaseClient;
  public readonly gps: ReturnType<typeof createDeliveryGps>;
  public readonly subscribeRefresh: ReturnType<typeof createRefreshSubscriber>;

  constructor(
    config: SupabasePublicConfig,
    options?: {
      persistSession?: boolean;
      detectSessionInUrl?: boolean;
      storage?: {
        getItem: (key: string) => string | null;
        setItem: (key: string, value: string) => void;
        removeItem: (key: string) => void;
      };
    }
  ) {
    this.client = createFoodBridgeSupabaseClient(config, options);
    this.gps = createDeliveryGps(this.client);
    this.subscribeRefresh = createRefreshSubscriber(this.client);
  }

  async saveLocationPin(id: string, lat: number, lng: number) {
    const { error } = await this.client.rpc('save_location_pin', { p_user: id, p_lat: lat, p_lng: lng });
    throwIfSupabaseError(error, 'Failed to update location');
  }

  // Shared pages have a sidebar but no dashboard supplying its count.
  async getActiveCount(role: 'donor' | 'ngo' | 'volunteer', id: string) {
    const table = this.client.from('donations');
    const options = { count: 'exact', head: true } as const;
    const query = role === 'donor'
      ? table.select('id', options).eq('donor_id', id).in('status', DONOR_ACTIVE_STATUSES)
      : role === 'ngo'
        ? table.select('id,reservations!inner(ngo_id)', options)
            .eq('reservations.ngo_id', id).eq('reservations.status', 'active')
            .in('status', CLAIMED_ACTIVE_STATUSES)
        : table.select('id,volunteer_assignments!inner(volunteer_id)', options)
            .eq('volunteer_assignments.volunteer_id', id).eq('volunteer_assignments.status', 'active')
            .in('status', DELIVERY_ACTIVE_STATUSES);
    const { count, error } = await query;
    throwIfSupabaseError(error, 'Failed to count active donations');
    return count ?? 0;
  }

  private async loadAuthoritativeProfile(userId: string): Promise<UserProfile | null> {
    const { data: profileRow, error: profileError } = await this.client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    throwIfSupabaseError(profileError, 'Failed to load authenticated profile');

    if (!profileRow) {
      return null;
    }

    let organizationName: string | undefined;
    let organizationType: string | undefined;
    let ngoRegistrationNumber: string | undefined;
    let serviceRadiusKm: number | undefined;
    let orgVerified = true;

    if (profileRow.role === 'donor') {
      const { data: donorOrg, error: donorOrgError } = await this.client
        .from('donor_organizations')
        .select('organization_name, organization_type, verified')
        .eq('owner_user_id', userId)
        .maybeSingle();
      throwIfSupabaseError(donorOrgError, 'Failed to load donor organization profile');
      if (donorOrg) {
        organizationName = donorOrg.organization_name;
        organizationType = donorOrg.organization_type;
        orgVerified = Boolean(donorOrg.verified);
      } else {
        orgVerified = false;
      }
    } else if (profileRow.role === 'ngo') {
      const { data: ngoOrg, error: ngoOrgError } = await this.client
        .from('ngo_organizations')
        .select('organization_name, ngo_registration_number, verified')
        .eq('owner_user_id', userId)
        .maybeSingle();
      throwIfSupabaseError(ngoOrgError, 'Failed to load NGO organization profile');
      if (ngoOrg) {
        organizationName = ngoOrg.organization_name;
        ngoRegistrationNumber = ngoOrg.ngo_registration_number;
        orgVerified = Boolean(ngoOrg.verified);
      } else {
        orgVerified = false;
      }
    } else if (profileRow.role === 'volunteer') {
      const { data: volProfile, error: volError } = await this.client
        .from('volunteer_profiles')
        .select('service_radius_km')
        .eq('user_id', userId)
        .maybeSingle();
      throwIfSupabaseError(volError, 'Failed to load volunteer profile');
      if (volProfile) {
        serviceRadiusKm = volProfile.service_radius_km;
      }
    }

    return {
      id: profileRow.id,
      email: profileRow.email,
      role: profileRow.role,
      fullName: profileRow.full_name,
      organizationName,
      organizationType,
      ngoRegistrationNumber,
      phone: profileRow.phone,
      address: profileRow.address,
      lat: profileRow.lat,
      lng: profileRow.lng,
      serviceRadiusKm,
      verified: Boolean(profileRow.verified) && orgVerified,
      reviewHold: profileRow.review_hold ?? undefined,
      isDemoUser: false,
    };
  }

  public readonly auth: IAsyncAuthGateway = {
    getCurrentSession: async (): Promise<ResolvedAuthSession> => {
      const { data: sessionData, error: sessionError } = await this.client.auth.getSession();
      throwIfSupabaseError(sessionError, 'Failed to read Supabase Auth session');
      const localSession = sessionData.session;
      if (!localSession?.user) {
        return {
          role: 'public',
          profile: null,
          isDemoMode: false,
          isAuthenticated: false,
          emailConfirmed: false,
          needsOnboarding: false,
        };
      }

      // Authoritatively validate session & email confirmation status with Supabase Auth server
      const { data: userData, error: userError } = await this.client.auth.getUser();
      if (userError) {
        const msg = userError.message || '';
        const isExpiredOrInvalid =
          userError.status === 401 ||
          userError.status === 403 ||
          /expired|invalid|jwt|session|user from sub claim/i.test(msg);
        if (isExpiredOrInvalid) {
          await this.client.auth.signOut({ scope: 'local' });
          return {
            role: 'public',
            profile: null,
            isDemoMode: false,
            isAuthenticated: false,
            emailConfirmed: false,
            needsOnboarding: false,
            sessionExpired: true,
          };
        }
        throwIfSupabaseError(userError, 'Failed to verify Supabase Auth session');
      }

      const authUser = userData.user;
      if (!authUser) {
        return {
          role: 'public',
          profile: null,
          isDemoMode: false,
          isAuthenticated: false,
          emailConfirmed: false,
          needsOnboarding: false,
        };
      }

      if (!authUser.email_confirmed_at) {
        await this.client.auth.signOut({ scope: 'local' });
        return {
          role: 'public',
          profile: null,
          isDemoMode: false,
          isAuthenticated: false,
          emailConfirmed: false,
          needsOnboarding: false,
          pendingEmail: authUser.email,
        };
      }

      const profile = await this.loadAuthoritativeProfile(authUser.id);
      if (!profile) {
        return {
          role: 'public',
          profile: null,
          isDemoMode: false,
          isAuthenticated: true,
          emailConfirmed: true,
          needsOnboarding: true,
          pendingEmail: authUser.email,
          authUserId: authUser.id,
        };
      }

      return {
        role: profile.role,
        profile,
        isDemoMode: false,
        isAuthenticated: true,
        emailConfirmed: true,
        needsOnboarding: false,
        authUserId: authUser.id,
      };
    },

    refreshSessionProfile: async () => this.auth.getCurrentSession(),

    signUp: async (input: AuthRegistrationInput, options?: { emailRedirectTo?: string }) => {
      if (!input.password || input.password.length < 8) {
        return {
          success: false,
          error: 'A password of at least 8 characters is required for account registration.',
        };
      }

      const { data, error } = await this.client.auth.signUp({
        email: input.email.trim(),
        password: input.password,
        options: {
          emailRedirectTo: options?.emailRedirectTo,
          data: {
            role: input.role,
            full_name: input.fullName.trim(),
            phone: input.phone.trim(),
            address: input.address.trim(),
            lat: input.lat,
            lng: input.lng,
            organization_name: input.organizationName?.trim() || null,
            organization_type: input.organizationType || 'restaurant',
            ngo_registration_number: input.ngoRegistrationNumber?.trim() || null,
            service_radius_km: input.serviceRadiusKm ?? 10,
          },
        },
      });

      if (error) {
        if (/already registered|already exists|duplicate/i.test(error.message)) {
          return {
            success: false,
            error: 'An account with this email address already exists. Please sign in or reset your password.',
          };
        }
        return { success: false, error: error.message };
      }

      // Supabase returns empty identities when email enumeration protection hides duplicate signups
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        return {
          success: false,
          error: 'An account with this email address already exists. Please sign in or use Forgot password.',
        };
      }

      // When email confirmation is required, session is null until the user verifies their email.
      if (!data.session) {
        return {
          success: true,
          user: null,
          requiresEmailConfirmation: true,
        };
      }

      if (!data.user?.email_confirmed_at) {
        await this.client.auth.signOut({ scope: 'local' });
        return {
          success: true,
          user: null,
          requiresEmailConfirmation: true,
        };
      }

      // If an active confirmed session is already established, ensure profile rows exist idempotently.
      return this.auth.completeProfileOnboarding(input);
    },

    signInWithPassword: async (email: string, password: string) => {
      const cleanEmail = email.trim();
      if (!cleanEmail || !password) {
        return { success: false, error: 'Email address and password are required.' };
      }

      const { data, error } = await this.client.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (error) {
        if (/email not confirmed/i.test(error.message)) {
          return {
            success: false,
            requiresEmailConfirmation: true,
            error: 'Your email address is not confirmed yet. Check your inbox or resend the confirmation email below.',
          };
        }
        if (/invalid login credentials/i.test(error.message)) {
          return { success: false, error: 'Invalid email or password.' };
        }
        return { success: false, error: error.message };
      }

      if (!data.user?.email_confirmed_at) {
        await this.client.auth.signOut({ scope: 'local' });
        return {
          success: false,
          requiresEmailConfirmation: true,
          error: 'Please confirm your email address before signing in.',
        };
      }

      const session = await this.auth.getCurrentSession();
      if (session.needsOnboarding) {
        return {
          success: true,
          user: null,
          requiresEmailConfirmation: false,
          needsOnboarding: true,
        };
      }

      return {
        success: true,
        user: session.profile,
        requiresEmailConfirmation: false,
        needsOnboarding: false,
      };
    },

    completeProfileOnboarding: async (input) => {
      const { data, error } = await this.client.rpc('register_user_profile', {
        p_role: input.role,
        p_full_name: input.fullName.trim(),
        p_phone: input.phone.trim(),
        p_address: input.address.trim(),
        p_lat: input.lat,
        p_lng: input.lng,
        p_organization_name: input.organizationName?.trim() || null,
        p_organization_type: input.organizationType || 'restaurant',
        p_ngo_registration_number: input.ngoRegistrationNumber?.trim() || null,
        p_service_radius_km: input.serviceRadiusKm ?? 10,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      const session = await this.auth.getCurrentSession();
      return {
        success: Boolean((data as RpcOutcome)?.success ?? true),
        user: session.profile,
        needsOnboarding: session.needsOnboarding,
      };
    },

    resendConfirmationEmail: async (email: string, emailRedirectTo?: string) => {
      const cleanEmail = email.trim();
      if (!cleanEmail) {
        return { success: false, error: 'Please enter your email address first.' };
      }
      const { error } = await this.client.auth.resend({
        type: 'signup',
        email: cleanEmail,
        options: emailRedirectTo ? { emailRedirectTo } : undefined,
      });
      if (error) {
        if (/rate limit|for security purposes/i.test(error.message)) {
          return {
            success: false,
            error: 'Please wait a moment before requesting another confirmation email.',
          };
        }
        return { success: false, error: error.message };
      }
      return { success: true };
    },

    requestPasswordReset: async (email: string, redirectTo?: string) => {
      const cleanEmail = email.trim();
      if (!cleanEmail) {
        return { success: false, error: 'Please enter your email address.' };
      }
      const { error } = await this.client.auth.resetPasswordForEmail(
        cleanEmail,
        redirectTo ? { redirectTo } : undefined
      );
      if (error) {
        if (/rate limit|for security purposes/i.test(error.message)) {
          return {
            success: false,
            error: 'Too many password reset requests. Please wait a minute and try again.',
          };
        }
        return { success: false, error: error.message };
      }
      return { success: true };
    },

    updatePassword: async (newPassword: string) => {
      if (!newPassword || newPassword.length < 8) {
        return { success: false, error: 'New password must be at least 8 characters long.' };
      }
      const { error } = await this.client.auth.updateUser({ password: newPassword });
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true };
    },

    onAuthStateChange: (listener) => {
      let generation = 0;
      const { data } = this.client.auth.onAuthStateChange((event) => {
        const current = ++generation;
        // Defer async session resolution outside GoTrue callback lock
        setTimeout(() => {
          void (async () => {
            try {
              if (generation !== current) return;
              const resolved = await this.auth.getCurrentSession();
              if (generation !== current) return;
              const mappedEvent: AuthChangeEventType = resolved.sessionExpired
                ? 'SESSION_EXPIRED'
                : event === 'PASSWORD_RECOVERY'
                ? 'PASSWORD_RECOVERY'
                : event === 'TOKEN_REFRESHED'
                ? 'TOKEN_REFRESHED'
                : event === 'USER_UPDATED'
                ? 'USER_UPDATED'
                : event === 'SIGNED_OUT'
                ? 'SIGNED_OUT'
                : 'SIGNED_IN';
              listener(mappedEvent, resolved);
            } catch (err) {
              console.error('[SupabaseAuth] Error resolving session on auth state change:', err);
            }
          })();
        }, 0);
      });
      return () => {
        ++generation;
        data.subscription.unsubscribe();
      };
    },

    signOut: async () => {
      await this.gps.stopSharing();
      const { error } = await this.client.auth.signOut();
      if (error) {
        // Always ensure local token is cleared even if remote session already expired
        await this.client.auth.signOut({ scope: 'local' });
        if (!/session|jwt|not found|expired/i.test(error.message)) {
          throwIfSupabaseError(error, 'Failed to sign out of Supabase Auth');
        }
      }
    },
  };

  // Operational history still needs full records for existing receipt and detail modals.
  private async readDonationHistory(donorId?: string, volunteerHistory = false) {
    const rows = await readPages(after => {
      let query = this.client.from('donations').select(DONATION_EMBEDDED_SELECT);
      if (donorId !== undefined) query = query.eq('donor_id', donorId);
      if (volunteerHistory) query = query.in('status', ['delivered', 'pickup_failed', 'delivery_issue', 'disputed']);
      if (after) query = query.gt('id', after);
      return query.order('id').limit(1000);
    }, 'Failed to load donation history');
    const date = volunteerHistory ? 'updatedAt' : 'createdAt';
    return rows.map(mapSupabaseDonationRow).sort((a, b) => Date.parse(b[date]) - Date.parse(a[date]));
  }

  public readonly donations: IAsyncDonationRepository = {
    findAnalytics: async (role, ownerId) => {
      const fields = role === 'ngo'
        ? ANALYTICS_SELECT + ',reservations!inner(ngo_id,status)'
        : ANALYTICS_SELECT;
      const rows = await readPages(after => {
        let query = this.client.from('donations').select(fields).eq('origin', 'user_created');
        query = role === 'ngo'
          ? query.eq('reservations.ngo_id', ownerId).in('reservations.status', ['active', 'completed'])
          : query.eq('donor_id', ownerId);
        if (after) query = query.gt('id', after);
        return query.order('id').limit(1000);
      }, 'Failed to load account analytics');
      return rows.map(mapSupabaseDonationRow).filter(d =>
        (role === 'ngo' ? d.reservedByNgoId : d.donorId) === ownerId &&
        d.origin === 'user_created' && (!d.impactReceipt || d.impactReceipt.isDemoData === false)
      );
    },

    findAll: async () => this.readDonationHistory(),
    findByDonorId: async donorId => this.readDonationHistory(donorId),

    findById: async (id) => {
      const { data, error } = await this.client
        .from('donations')
        .select(DONATION_EMBEDDED_SELECT)
        .eq('id', id)
        .maybeSingle();
      throwIfSupabaseError(error, 'Failed to query donation');
      return data ? mapSupabaseDonationRow(data as Record<string, unknown>) : null;
    },

    createAtomic: async (input: CreateDonationInput) => {
      const { data, error } = await this.client.rpc('create_donation_with_safety', {
        p_food_name: input.foodName,
        p_food_category: input.foodCategory,
        p_description: input.description,
        p_dietary_tags: input.dietaryTags,
        p_donor_estimated_kg: input.donorEstimatedKg,
        p_measured_kg: input.measuredKg ?? null,
        p_storage_condition: input.storageCondition,
        p_temperature_celsius: input.temperatureCelsius ?? null,
        p_temperature_unit: input.temperatureUnit || 'celsius',
        p_preparation_timestamp: input.preparationTimestamp,
        p_is_allergen_labelled: input.isAllergenLabelled,
        p_is_clean_packaged: input.isCleanPackaged,
        p_packaging_condition: input.packagingCondition,
        p_pickup_window_start: input.pickupWindowStart,
        p_pickup_window_end: input.pickupWindowEnd,
        p_food_handling_notes: input.foodHandlingNotes ?? null,
        p_best_before_timestamp: input.bestBeforeTimestamp ?? null,
        p_special_handling_notes: input.specialHandlingNotes ?? null,
        p_photo_url: input.photoUrl ?? null,
        p_client_request_id: input.clientRequestId ?? null,
      });
      throwIfSupabaseError(error, 'Failed to create donation atomically');
      const res = (data || {}) as RpcOutcome;
      return {
        success: Boolean(res.success),
        donationId: res.donation_id,
        idempotentReplay: Boolean(res.idempotent_replay),
        error: res.error,
      };
    },

    updateAtomic: async (donationId: string, input: UpdateDonationInput) => {
      const { data, error } = await this.client.rpc('update_donation_with_safety', {
        p_donation_id: donationId,
        p_food_name: input.foodName,
        p_food_category: input.foodCategory,
        p_description: input.description,
        p_dietary_tags: input.dietaryTags,
        p_donor_estimated_kg: input.donorEstimatedKg,
        p_measured_kg: input.measuredKg ?? null,
        p_storage_condition: input.storageCondition,
        p_temperature_celsius: input.temperatureCelsius ?? null,
        p_temperature_unit: input.temperatureUnit || 'celsius',
        p_preparation_timestamp: input.preparationTimestamp,
        p_is_allergen_labelled: input.isAllergenLabelled,
        p_is_clean_packaged: input.isCleanPackaged,
        p_packaging_condition: input.packagingCondition,
        p_pickup_window_start: input.pickupWindowStart,
        p_pickup_window_end: input.pickupWindowEnd,
        p_food_handling_notes: input.foodHandlingNotes ?? null,
        p_best_before_timestamp: input.bestBeforeTimestamp ?? null,
        p_special_handling_notes: input.specialHandlingNotes ?? null,
      });
      throwIfSupabaseError(error, 'Failed to update donation');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), donationId: res.donation_id, error: res.error };
    },

    cancelByDonor: async (donationId, reason) => {
      const { data, error } = await this.client.rpc('cancel_donation_by_donor', {
        p_donation_id: donationId,
        p_reason: reason ?? null,
      });
      throwIfSupabaseError(error, 'Failed to cancel donation');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    getContactInfo: async (donationId) => {
      const { data, error } = await this.client.rpc('get_donation_contact_info', {
        p_donation_id: donationId,
      });
      throwIfSupabaseError(error, 'Failed to load participant contact details');
      return (data || {}) as {
        donorContactPhone?: string;
        ngoContactPhone?: string;
        volunteerPhone?: string;
      };
    },
  };

  public readonly users: IAsyncUserRepository = {
    findById: async (id) => {
      const { data, error } = await this.client
        .from('profiles')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      throwIfSupabaseError(error, 'Failed to query user profile');
      return (data as unknown as UserProfile) || null;
    },

    findByEmail: async (email) => {
      const { data, error } = await this.client
        .from('profiles')
        .select('*')
        .eq('email', email.trim().toLowerCase())
        .maybeSingle();
      throwIfSupabaseError(error, 'Failed to query user profile by email');
      return (data as unknown as UserProfile) || null;
    },

    updateOwnProfile: async (id, updates) => {
      const { data, error } = await this.client
        .from('profiles')
        .update({
          full_name: updates.fullName,
          phone: updates.phone,
          address: updates.address,
          lat: updates.lat,
          lng: updates.lng,
        })
        .eq('id', id)
        .select()
        .maybeSingle();
      throwIfSupabaseError(error, 'Failed to update profile');
      return (data as unknown as UserProfile) || null;
    },
  };

  public readonly reservations: IAsyncReservationRepository = {
    acquireLock: async (donationId, _ngoId, leaseSeconds = 90) => {
      const { data, error } = await this.client.rpc('acquire_reservation_lock', {
        p_donation_id: donationId,
        p_lease_seconds: leaseSeconds,
      });
      throwIfSupabaseError(error, 'Failed to acquire reservation hold');
      const res = (data || {}) as RpcOutcome;
      return {
        success: Boolean(res.success),
        lockExpiresAt: res.expires_at,
        error: res.error,
      };
    },

    releaseLock: async (donationId) => {
      const { data, error } = await this.client.rpc('release_reservation_lock', {
        p_donation_id: donationId,
      });
      throwIfSupabaseError(error, 'Failed to release reservation hold');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    confirmReservation: async (donationId) => {
      const { data, error } = await this.client.rpc('confirm_reservation', {
        p_donation_id: donationId,
      });
      throwIfSupabaseError(error, 'Failed to confirm reservation');
      const res = (data || {}) as RpcOutcome;
      if (!res.success) {
        return { success: false, error: res.error };
      }
      const donation = (await this.donations.findById(donationId)) ?? undefined;
      return { success: true, donation, idempotentReplay: Boolean(res.idempotent_replay) };
    },

    releaseReservation: async (donationId, _ngoId, _ngoName, reason) => {
      const { data, error } = await this.client.rpc('release_reservation', {
        p_donation_id: donationId,
        p_reason: reason ?? null,
      });
      throwIfSupabaseError(error, 'Failed to release reservation');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },
  };

  public readonly deliveries: IAsyncDeliveryRepository = {
    getAvailableTasks: async (volunteerLocation, maxDistanceKm) => {
      const { data, error } = await this.client
        .from('donations')
        .select(DONATION_EMBEDDED_SELECT)
        .in('status', ['reserved', 'volunteer_cancelled'])
        .order('created_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to fetch available delivery tasks');

      const nowMs = Date.now();
      const mapped = (data || []).map((row) =>
        mapSupabaseDonationRow(row as Record<string, unknown>)
      );

      const eligible = mapped
        .filter((d) => {
          if (d.status === 'reserved' && d.assignedVolunteerId) return false;
          if (d.discrepancyReport) return false;
          if (
            d.safety.assessmentOutcome === 'REJECTED' ||
            d.safety.assessmentOutcome === 'INCOMPLETE_INFORMATION' ||
            d.safety.complianceStatus === 'rejected_unsafe'
          ) {
            return false;
          }
          const pickupEndMs = new Date(d.pickupWindowEnd).getTime();
          if (Number.isFinite(pickupEndMs) && pickupEndMs <= nowMs) return false;
          const safeUntilMs = new Date(d.safety.safeConsumeUntil).getTime();
          if (Number.isFinite(safeUntilMs) && safeUntilMs <= nowMs) return false;
          return true;
        })
        .map((d) => {
          const hasVolLoc =
            volunteerLocation &&
            Number.isFinite(volunteerLocation.lat) &&
            Number.isFinite(volunteerLocation.lng) &&
            !(volunteerLocation.lat === 0 && volunteerLocation.lng === 0);
          const hasDonorLoc =
            Number.isFinite(d.donorLat) &&
            Number.isFinite(d.donorLng) &&
            !(d.donorLat === 0 && d.donorLng === 0);
          const distanceKm =
            hasVolLoc && hasDonorLoc
              ? calculateDistanceKm(
                  volunteerLocation!.lat,
                  volunteerLocation!.lng,
                  d.donorLat,
                  d.donorLng
                )
              : 0;
          return { ...d, distanceKm };
        });

      if (typeof maxDistanceKm === 'number' && maxDistanceKm > 0) {
        return eligible.filter((d) => d.distanceKm <= maxDistanceKm);
      }
      return eligible;
    },

    getMyActiveDeliveries: async (volunteerId) => {
      const { data, error } = await this.client
        .from('donations')
        .select(DONATION_EMBEDDED_SELECT)
        .in('status', DELIVERY_ACTIVE_STATUSES)
        .order('updated_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to fetch active deliveries');
      return (data || [])
        .map((row) => mapSupabaseDonationRow(row as Record<string, unknown>))
        .filter((d) => !volunteerId || d.assignedVolunteerId === volunteerId);
    },

    getMyDeliveryHistory: async (volunteerId) => {
      const history = await this.readDonationHistory(undefined, true);
      return history.filter((d) => !volunteerId || d.assignedVolunteerId === volunteerId);
    },

    acceptTask: async (donationId) => {
      const { data, error } = await this.client.rpc('accept_volunteer_assignment', {
        p_donation_id: donationId,
      });
      throwIfSupabaseError(error, 'Failed to accept delivery assignment');
      const res = (data || {}) as RpcOutcome;
      if (!res.success) {
        return { success: false, error: res.error };
      }
      const donation = (await this.donations.findById(donationId)) ?? undefined;
      return { success: true, donation };
    },

    confirmArrivalAtDonor: async (donationId) => {
      const { data, error } = await this.client.rpc('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'arrived_at_donor',
      });
      throwIfSupabaseError(error, 'Failed to confirm arrival at donor');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    confirmPickup: async (donationId, _volunteerId, _volunteerName, confirmedKg, options) => {
      const { data, error } = await this.client.rpc('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'picked_up',
        p_confirmed_kg: confirmedKg ?? null,
        p_pickup_temp_celsius: options?.pickupTempCelsius ?? null,
        p_notes: options?.notes ?? null,
      });
      throwIfSupabaseError(error, 'Failed to confirm food pickup');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    confirmArrivalAtNgo: async (donationId, _volunteerId, _volunteerName, notes) => {
      const { data, error } = await this.client.rpc('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'awaiting_ngo_confirmation',
        p_notes: notes ?? null,
      });
      throwIfSupabaseError(error, 'Failed to confirm arrival at NGO');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    confirmReceipt: async (donationId, _ngoId, _ngoName, params) => {
      const { data, error } = await this.client.rpc('confirm_ngo_receipt', {
        p_donation_id: donationId,
        p_received_kg: params.receivedKg,
        p_receiving_supervisor_name: params.receivingSupervisorName,
        p_notes: params.notes ?? null,
      });
      throwIfSupabaseError(error, 'Failed to confirm NGO receipt');
      const res = (data || {}) as RpcOutcome;
      if (!res.success) {
        return { success: false, error: res.error };
      }
      const donation = (await this.donations.findById(donationId)) ?? undefined;
      return { success: true, donation };
    },

    reportPickupFailure: async (donationId, _volunteerId, _volunteerName, reason, details) => {
      const { data, error } = await this.client.rpc('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'pickup_failed',
        p_notes: `${reason}${details ? `: ${details}` : ''}`,
      });
      throwIfSupabaseError(error, 'Failed to report failed pickup');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    cancelAssignment: async (donationId, _volunteerId, _volunteerName, reason) => {
      const { data, error } = await this.client.rpc('cancel_volunteer_assignment', {
        p_donation_id: donationId,
        p_reason: reason,
      });
      throwIfSupabaseError(error, 'Failed to cancel volunteer assignment');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },

    reportDiscrepancy: async (donationId, _actorId, _actorRole, report: DiscrepancyReport) => {
      const { data, error } = await this.client.rpc('report_delivery_discrepancy', {
        p_donation_id: donationId,
        p_issue_type: report.issueType,
        p_details: report.details,
        p_actual_weight_kg: report.actualWeightReceivedKg ?? null,
      });
      throwIfSupabaseError(error, 'Failed to report delivery discrepancy');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
    },
  };

  public readonly demands: IAsyncDemandRepository = {
    findByNgoId: async (ngoId) => {
      const rows = await readPages(after => {
        let query = this.client.from('ngo_demand_requests')
          .select('id,origin,ngo_id,ngo_name_snapshot,category,requested_daily_kg,servings_target,required_by_date,urgency,status,fulfilled_kg,notes,created_at,updated_at')
          .eq('ngo_id', ngoId).eq('origin', 'user_created');
        if (after) query = query.gt('id', after);
        return query.order('id').limit(1000);
      }, 'Failed to query NGO demand requests');
      return rows.map(mapSupabaseDemandRow).sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },

    createAuthorized: async (demand) => {
      const { data, error } = await this.client.rpc('create_ngo_demand_request', {
        p_category: demand.category,
        p_requested_daily_kg: demand.requestedDailyKg,
        p_servings_target: demand.servingsTarget,
        p_required_by_date: demand.requiredByDate,
        p_urgency: demand.urgency,
        p_notes: demand.notes ?? null,
        p_client_request_id: demand.clientRequestId ?? null,
      });
      throwIfSupabaseError(error, 'Failed to create NGO demand request');
      const res = (data || {}) as RpcOutcome & { demand?: Record<string, unknown> };
      if (!res.success) {
        return { success: false, error: res.error };
      }
      return {
        success: true,
        idempotentReplay: Boolean(res.idempotent_replay),
        demand: res.demand ? mapSupabaseDemandRow(res.demand) : undefined,
      };
    },

    updateAuthorized: async (id, updates) => {
      const patch: Record<string, unknown> = {};
      if (updates.category !== undefined) patch.category = updates.category;
      if (updates.requestedDailyKg !== undefined) patch.requested_daily_kg = updates.requestedDailyKg;
      if (updates.servingsTarget !== undefined) patch.servings_target = updates.servingsTarget;
      if (updates.urgency !== undefined) patch.urgency = updates.urgency;
      if (updates.notes !== undefined) patch.notes = updates.notes;
      if (updates.requiredByDate !== undefined) patch.required_by_date = updates.requiredByDate;

      const { data, error } = await this.client
        .from('ngo_demand_requests')
        .update(patch)
        .eq('id', id)
        .select()
        .maybeSingle();
      if (error) {
        return { success: false, error: error.message };
      }
      return data
        ? { success: true, demand: mapSupabaseDemandRow(data as Record<string, unknown>) }
        : { success: false, error: 'Food request not found.' };
    },

    cancelAuthorized: async (id) => {
      const { data, error } = await this.client
        .from('ngo_demand_requests')
        .update({ status: 'cancelled' })
        .eq('id', id)
        .select()
        .maybeSingle();
      if (error) {
        return { success: false, error: error.message };
      }
      return data
        ? { success: true, demand: mapSupabaseDemandRow(data as Record<string, unknown>) }
        : { success: false, error: 'Food request not found.' };
    },
  };

  public readonly auditEvents: IAsyncAuditEventRepository = {
    findByEntityId: async (entityId) => {
      const { data, error } = await this.client
        .from('audit_logs')
        .select('*')
        .eq('entity_id', entityId)
        .order('occurred_at', { ascending: true });
      throwIfSupabaseError(error, 'Failed to read audit logs');
      return (data || []) as unknown as AuditEvent[];
    },

    record: async () => {
      throw new BackendOperationError(
        'Direct client writes to audit_logs are forbidden by RLS; audit logs are emitted server-side.',
        403,
        'AUDIT_SERVER_ONLY'
      );
    },
  };

  public readonly publicImpact: IAsyncPublicImpactGateway = {
    getPublicImpactSummary: async () => {
      const { data, error } = await this.client.rpc('get_public_impact_summary');
      throwIfSupabaseError(error, 'Failed to read public impact summary');
      const raw = (data || {}) as Record<string, unknown>;
      return {
        totalSurplusKgDiverted: Number(raw.totalSurplusKgDiverted ?? 0),
        totalMealsRedistributed: Number(raw.totalMealsRedistributed ?? 0),
        co2EquivalentPreventedKg: Number(raw.co2EquivalentPreventedKg ?? 0),
        completedRescuesCount: Number(raw.completedRescuesCount ?? 0),
        participatingDonorsCount: Number(raw.participatingDonorsCount ?? 0),
        participatingNgosCount: Number(raw.participatingNgosCount ?? 0),
        activeVolunteersCount: Number(raw.activeVolunteersCount ?? 0),
      };
    },
    getMyImpactSummary: async () => {
      const { data, error } = await this.client.rpc('get_my_impact_summary');
      throwIfSupabaseError(error, 'Failed to read account contribution summary');
      if (!data) return null;
      const raw = data as Record<string, unknown>;
      return {
        ownerId: String(raw.ownerId ?? ''),
        organizationOrUserName: String(raw.organizationOrUserName ?? ''),
        role: (raw.role as 'donor' | 'ngo' | 'volunteer') || 'donor',
        totalKg: Number(raw.totalKg ?? 0),
        demoKg: Number(raw.demoKg ?? 0),
        liveKg: Number(raw.liveKg ?? 0),
        estimatedMeals: Number(raw.estimatedMeals ?? 0),
        estimatedCo2eKg: Number(raw.estimatedCo2eKg ?? 0),
        completedDeliveriesCount: Number(raw.completedDeliveriesCount ?? 0),
        demoDeliveriesCount: Number(raw.demoDeliveriesCount ?? 0),
        liveDeliveriesCount: Number(raw.liveDeliveriesCount ?? 0),
      };
    },
  };
}
