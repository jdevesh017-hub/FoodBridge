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
  IAsyncAuditEventRepository,
  IAsyncDeliveryRepository,
  IAsyncDemandRepository,
  IAsyncDonationRepository,
  IAsyncPublicImpactGateway,
  IAsyncReservationRepository,
  IAsyncUserRepository,
  IBackendProvider,
} from '../types';
import { SupabaseHttpClient } from './SupabaseHttpClient';

interface RpcResultPayload {
  success?: boolean;
  error?: string;
}

/**
 * Phase 9A Supabase Backend Provider Foundation.
 * Targets PostgreSQL tables and atomic RPCs defined in supabase/migrations/001..003.
 * Never falls back to localStorage on configuration, network, or authorization failures.
 */
export class SupabaseBackendProvider implements IBackendProvider {
  public readonly mode = 'supabase' as const;
  public readonly client: SupabaseHttpClient;

  constructor(config: SupabasePublicConfig) {
    this.client = new SupabaseHttpClient(config);
  }

  public setAccessToken(token: string | null): void {
    this.client.setAccessToken(token);
  }

  public readonly donations: IAsyncDonationRepository = {
    findAll: async () => {
      return this.client.rest<FoodDonation[]>(
        'donations?select=*,food_safety_assessments(*),reservations(*),volunteer_assignments(*),discrepancy_reports(*),delivery_receipts(*)&order=created_at.desc'
      );
    },
    findById: async (id) => {
      const rows = await this.client.rest<FoodDonation[]>(
        `donations?id=eq.${encodeURIComponent(id)}&select=*,food_safety_assessments(*),reservations(*),volunteer_assignments(*),discrepancy_reports(*),delivery_receipts(*)&limit=1`
      );
      return rows[0] || null;
    },
    create: async () => {
      throw new BackendOperationError(
        'Normalized multi-table donation creation will be wired to authenticated donor RPCs in Phase 9B.',
        501,
        'NOT_WIRED_PHASE_9A'
      );
    },
    update: async (id, updates) => {
      const rows = await this.client.rest<FoodDonation[]>(
        `donations?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: updates,
        }
      );
      return rows[0] || null;
    },
    delete: async (id) => {
      await this.client.rest(`donations?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return true;
    },
  };

  public readonly users: IAsyncUserRepository = {
    findById: async (id) => {
      const rows = await this.client.rest<UserProfile[]>(
        `profiles?id=eq.${encodeURIComponent(id)}&limit=1`
      );
      return rows[0] || null;
    },
    findByEmail: async (email) => {
      const rows = await this.client.rest<UserProfile[]>(
        `profiles?email=eq.${encodeURIComponent(email.trim().toLowerCase())}&limit=1`
      );
      return rows[0] || null;
    },
    create: async (user) => {
      await this.client.rpc('register_user_profile', {
        p_role: user.role,
        p_full_name: user.fullName,
        p_phone: user.phone,
        p_address: user.address,
        p_lat: user.lat,
        p_lng: user.lng,
        p_organization_name: user.organizationName ?? null,
        p_organization_type: user.organizationType ?? 'restaurant',
        p_ngo_registration_number: user.ngoRegistrationNumber ?? null,
        p_service_radius_km: user.serviceRadiusKm ?? 10,
      });
      return user;
    },
    update: async (id, updates) => {
      const rows = await this.client.rest<UserProfile[]>(
        `profiles?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: {
            full_name: updates.fullName,
            phone: updates.phone,
            address: updates.address,
            lat: updates.lat,
            lng: updates.lng,
          },
        }
      );
      return rows[0] || null;
    },
  };

  public readonly reservations: IAsyncReservationRepository = {
    acquireLock: async (donationId, _ngoId, leaseSeconds = 90) => {
      const res = await this.client.rpc<RpcResultPayload>('acquire_reservation_lock', {
        p_donation_id: donationId,
        p_lease_seconds: leaseSeconds,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    releaseLock: async (donationId) => {
      const res = await this.client.rpc<RpcResultPayload>('release_reservation_lock', {
        p_donation_id: donationId,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    confirmReservation: async (donationId) => {
      const res = await this.client.rpc<RpcResultPayload>('confirm_reservation', {
        p_donation_id: donationId,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    releaseReservation: async (donationId, _ngoId, _ngoName, reason) => {
      const res = await this.client.rpc<RpcResultPayload>('release_reservation', {
        p_donation_id: donationId,
        p_reason: reason ?? null,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
  };

  public readonly deliveries: IAsyncDeliveryRepository = {
    getAvailableTasks: async () => {
      return this.client.rest<FoodDonation[]>(
        'donations?status=in.(reserved,volunteer_cancelled)&select=*,food_safety_assessments(*),reservations(*)&order=created_at.desc'
      );
    },
    getMyActiveDeliveries: async () => {
      return this.client.rest<FoodDonation[]>(
        'donations?status=in.(assigned,arrived_at_donor,picked_up,in_transit,awaiting_ngo_confirmation)&select=*,food_safety_assessments(*),reservations(*),volunteer_assignments(*)'
      );
    },
    getMyDeliveryHistory: async () => {
      return this.client.rest<FoodDonation[]>(
        'donations?status=in.(delivered,pickup_failed,delivery_issue,disputed)&select=*,delivery_receipts(*),discrepancy_reports(*)&order=updated_at.desc'
      );
    },
    acceptTask: async (donationId) => {
      const res = await this.client.rpc<RpcResultPayload>('accept_volunteer_assignment', {
        p_donation_id: donationId,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    confirmArrivalAtDonor: async (donationId) => {
      const res = await this.client.rpc<RpcResultPayload>('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'arrived_at_donor',
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    confirmPickup: async (donationId, _volunteerId, _volunteerName, confirmedKg, notes) => {
      const res = await this.client.rpc<RpcResultPayload>('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'picked_up',
        p_confirmed_kg: confirmedKg ?? null,
        p_notes: notes ?? null,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    confirmArrivalAtNgo: async (donationId, _volunteerId, _volunteerName, notes) => {
      const res = await this.client.rpc<RpcResultPayload>('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'awaiting_ngo_confirmation',
        p_notes: notes ?? null,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    confirmReceipt: async (donationId, _ngoId, _ngoName, params) => {
      const res = await this.client.rpc<RpcResultPayload>('confirm_ngo_receipt', {
        p_donation_id: donationId,
        p_received_kg: params.receivedKg,
        p_receiving_supervisor_name: params.receivingSupervisorName,
        p_notes: params.notes ?? null,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    reportPickupFailure: async (donationId, _volunteerId, _volunteerName, reason, details) => {
      const res = await this.client.rpc<RpcResultPayload>('advance_delivery_status', {
        p_donation_id: donationId,
        p_next_status: 'pickup_failed',
        p_notes: `${reason}${details ? `: ${details}` : ''}`,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    cancelAssignment: async (donationId, _volunteerId, _volunteerName, reason) => {
      const res = await this.client.rpc<RpcResultPayload>('cancel_volunteer_assignment', {
        p_donation_id: donationId,
        p_reason: reason,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
    reportDiscrepancy: async (donationId, _actorId, _actorRole, report: DiscrepancyReport) => {
      const res = await this.client.rpc<RpcResultPayload>('report_delivery_discrepancy', {
        p_donation_id: donationId,
        p_issue_type: report.issueType,
        p_details: report.details,
        p_actual_weight_kg: report.actualWeightReceivedKg ?? null,
      });
      return { success: Boolean(res?.success), error: res?.error };
    },
  };

  public readonly demands: IAsyncDemandRepository = {
    findByNgoId: async (ngoId) => {
      return this.client.rest<NgoDemandRequest[]>(
        `ngo_demand_requests?ngo_id=eq.${encodeURIComponent(ngoId)}&order=created_at.desc`
      );
    },
    createAuthorized: async (demand) => {
      const rows = await this.client.rest<NgoDemandRequest[]>('ngo_demand_requests', {
        method: 'POST',
        prefer: 'return=representation',
        body: {
          ngo_id: demand.ngoId,
          ngo_name_snapshot: demand.ngoName,
          category: demand.category,
          requested_daily_kg: demand.requestedDailyKg,
          servings_target: demand.servingsTarget,
          required_by_date: demand.requiredByDate,
          urgency: demand.urgency,
          status: 'active',
          notes: demand.notes ?? null,
        },
      });
      return { success: true, demand: rows[0] };
    },
    updateAuthorized: async (id, updates) => {
      const rows = await this.client.rest<NgoDemandRequest[]>(
        `ngo_demand_requests?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: updates,
        }
      );
      return rows[0] ? { success: true, demand: rows[0] } : { success: false, error: 'Food request not found.' };
    },
    cancelAuthorized: async (id) => {
      const rows = await this.client.rest<NgoDemandRequest[]>(
        `ngo_demand_requests?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          prefer: 'return=representation',
          body: { status: 'cancelled' },
        }
      );
      return rows[0] ? { success: true, demand: rows[0] } : { success: false, error: 'Food request not found.' };
    },
  };

  public readonly auditEvents: IAsyncAuditEventRepository = {
    findByEntityId: async (entityId) => {
      return this.client.rest<AuditEvent[]>(
        `audit_logs?entity_id=eq.${encodeURIComponent(entityId)}&order=occurred_at.asc`
      );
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
      return this.client.rpc<ImpactStatistics>('get_public_impact_summary', {});
    },
  };
}
