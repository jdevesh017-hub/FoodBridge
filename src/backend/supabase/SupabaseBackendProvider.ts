import { SupabaseClient } from '@supabase/supabase-js';
import {
  AuditEvent,
  DiscrepancyReport,
  FoodDonation,
  ImpactStatistics,
  NgoDemandRequest,
  UserProfile,
} from '../../types';
import { BackendOperationError, SupabasePublicConfig } from '../config';
import {
  AuthRegistrationInput,
  IAsyncAuditEventRepository,
  IAsyncAuthGateway,
  IAsyncDeliveryRepository,
  IAsyncDemandRepository,
  IAsyncDonationRepository,
  IAsyncPublicImpactGateway,
  IAsyncReservationRepository,
  IAsyncUserRepository,
  IBackendProvider,
} from '../types';
import { createFoodBridgeSupabaseClient } from './supabaseClient';

interface RpcOutcome {
  success?: boolean;
  error?: string;
  donation_id?: string;
}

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

  constructor(
    config: SupabasePublicConfig,
    options?: { persistSession?: boolean; detectSessionInUrl?: boolean }
  ) {
    this.client = createFoodBridgeSupabaseClient(config, options);
  }

  public readonly auth: IAsyncAuthGateway = {
    getCurrentSession: async () => {
      const { data: sessionData, error: sessionError } = await this.client.auth.getSession();
      throwIfSupabaseError(sessionError, 'Failed to read Supabase Auth session');
      const authUser = sessionData.session?.user;
      if (!authUser) {
        return { role: 'public', profile: null, isDemoMode: false };
      }
      if (!authUser.email_confirmed_at) {
        return { role: 'public', profile: null, isDemoMode: false };
      }

      const { data: profileRow, error: profileError } = await this.client
        .from('profiles')
        .select('*')
        .eq('id', authUser.id)
        .maybeSingle();
      throwIfSupabaseError(profileError, 'Failed to load authenticated profile');

      if (!profileRow) {
        return { role: 'public', profile: null, isDemoMode: false };
      }

      return {
        role: profileRow.role,
        profile: {
          id: profileRow.id,
          email: profileRow.email,
          role: profileRow.role,
          fullName: profileRow.full_name,
          phone: profileRow.phone,
          address: profileRow.address,
          lat: profileRow.lat,
          lng: profileRow.lng,
          verified: Boolean(profileRow.verified),
          isDemoUser: false,
        },
        isDemoMode: false,
      };
    },

    signUp: async (input: AuthRegistrationInput) => {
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
        return { success: false, error: error.message };
      }

      // When email confirmation is required, session is null until the user verifies their email.
      if (!data.session) {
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
      const { data, error } = await this.client.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      if (!data.user?.email_confirmed_at) {
        await this.client.auth.signOut();
        return {
          success: false,
          requiresEmailConfirmation: true,
          error: 'Please confirm your email address before signing in.',
        };
      }

      const session = await this.auth.getCurrentSession();
      return {
        success: true,
        user: session.profile,
        requiresEmailConfirmation: false,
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
      };
    },

    signOut: async () => {
      const { error } = await this.client.auth.signOut();
      throwIfSupabaseError(error, 'Failed to sign out of Supabase Auth');
    },
  };

  public readonly donations: IAsyncDonationRepository = {
    findAll: async () => {
      const { data, error } = await this.client
        .from('donations')
        .select(
          '*,food_safety_assessments(*),reservations(*),volunteer_assignments(*),discrepancy_reports(*),delivery_receipts(*)'
        )
        .order('created_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to query donations');
      return (data || []) as unknown as FoodDonation[];
    },

    findById: async (id) => {
      const { data, error } = await this.client
        .from('donations')
        .select(
          '*,food_safety_assessments(*),reservations(*),volunteer_assignments(*),discrepancy_reports(*),delivery_receipts(*)'
        )
        .eq('id', id)
        .maybeSingle();
      throwIfSupabaseError(error, 'Failed to query donation');
      return (data as unknown as FoodDonation) || null;
    },

    createAtomic: async (input) => {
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
      });
      throwIfSupabaseError(error, 'Failed to create donation atomically');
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
      return { success: Boolean(res.success), error: res.error };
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
      return { success: Boolean(res.success), error: res.error };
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
    getAvailableTasks: async () => {
      const { data, error } = await this.client
        .from('donations')
        .select('*,food_safety_assessments(*),reservations(*)')
        .in('status', ['reserved', 'volunteer_cancelled'])
        .order('created_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to fetch available delivery tasks');
      return (data || []) as unknown as FoodDonation[];
    },

    getMyActiveDeliveries: async () => {
      const { data, error } = await this.client
        .from('donations')
        .select('*,food_safety_assessments(*),reservations(*),volunteer_assignments(*)')
        .in('status', ['assigned', 'arrived_at_donor', 'picked_up', 'in_transit', 'awaiting_ngo_confirmation']);
      throwIfSupabaseError(error, 'Failed to fetch active deliveries');
      return (data || []) as unknown as FoodDonation[];
    },

    getMyDeliveryHistory: async () => {
      const { data, error } = await this.client
        .from('donations')
        .select('*,delivery_receipts(*),discrepancy_reports(*)')
        .in('status', ['delivered', 'pickup_failed', 'delivery_issue', 'disputed'])
        .order('updated_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to fetch delivery history');
      return (data || []) as unknown as FoodDonation[];
    },

    acceptTask: async (donationId) => {
      const { data, error } = await this.client.rpc('accept_volunteer_assignment', {
        p_donation_id: donationId,
      });
      throwIfSupabaseError(error, 'Failed to accept delivery assignment');
      const res = (data || {}) as RpcOutcome;
      return { success: Boolean(res.success), error: res.error };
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
      return { success: Boolean(res.success), error: res.error };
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
      const { data, error } = await this.client
        .from('ngo_demand_requests')
        .select('*')
        .eq('ngo_id', ngoId)
        .order('created_at', { ascending: false });
      throwIfSupabaseError(error, 'Failed to query NGO demand requests');
      return (data || []) as unknown as NgoDemandRequest[];
    },

    createAuthorized: async (demand) => {
      const { data, error } = await this.client
        .from('ngo_demand_requests')
        .insert({
          ngo_id: demand.ngoId,
          ngo_name_snapshot: demand.ngoName,
          category: demand.category,
          requested_daily_kg: demand.requestedDailyKg,
          servings_target: demand.servingsTarget,
          required_by_date: demand.requiredByDate,
          urgency: demand.urgency,
          status: 'active',
          notes: demand.notes ?? null,
        })
        .select()
        .single();
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true, demand: data as unknown as NgoDemandRequest };
    },

    updateAuthorized: async (id, updates) => {
      const { data, error } = await this.client
        .from('ngo_demand_requests')
        .update({
          category: updates.category,
          requested_daily_kg: updates.requestedDailyKg,
          servings_target: updates.servingsTarget,
          urgency: updates.urgency,
          notes: updates.notes,
          required_by_date: updates.requiredByDate,
          status: updates.status,
        })
        .eq('id', id)
        .select()
        .maybeSingle();
      if (error) {
        return { success: false, error: error.message };
      }
      return data ? { success: true, demand: data as unknown as NgoDemandRequest } : { success: false, error: 'Food request not found.' };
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
      return data ? { success: true, demand: data as unknown as NgoDemandRequest } : { success: false, error: 'Food request not found.' };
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
      return data as ImpactStatistics;
    },
  };
}
