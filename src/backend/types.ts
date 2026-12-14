import {
  AuditEvent,
  DiscrepancyReport,
  FoodDonation,
  ImpactStatistics,
  NgoDemandRequest,
  UserProfile,
  UserRole,
} from '../types';
import { BackendMode } from './config';

/**
 * Asynchronous Repository & Backend Provider Contracts (Phase 9A Foundation)
 * Designed so Supabase RPC/PostgREST adapters and localStorage demo adapters share a single
 * interface without altering existing synchronous Phase 1-8 repositories or tests.
 */

export interface IAsyncDonationRepository {
  findAll(): Promise<FoodDonation[]>;
  findById(id: string): Promise<FoodDonation | null>;
  create(donation: FoodDonation): Promise<FoodDonation>;
  update(id: string, updates: Partial<FoodDonation>): Promise<FoodDonation | null>;
  delete(id: string): Promise<boolean>;
}

export interface IAsyncUserRepository {
  findById(id: string): Promise<UserProfile | null>;
  findByEmail(email: string): Promise<UserProfile | null>;
  create(user: UserProfile): Promise<UserProfile>;
  update(id: string, updates: Partial<UserProfile>): Promise<UserProfile | null>;
}

export interface IAsyncReservationRepository {
  acquireLock(
    donationId: string,
    ngoId: string,
    leaseSeconds?: number
  ): Promise<{ success: boolean; error?: string }>;
  releaseLock(donationId: string, ngoId: string): Promise<{ success: boolean; error?: string }>;
  confirmReservation(
    donationId: string,
    ngo: { id: string; name: string; address: string; lat: number; lng: number }
  ): Promise<{ success: boolean; donation?: FoodDonation; error?: string }>;
  releaseReservation(
    donationId: string,
    ngoId: string,
    ngoName: string,
    reason?: string
  ): Promise<{ success: boolean; error?: string }>;
}

export interface IAsyncDeliveryRepository {
  getAvailableTasks(
    volunteerLocation?: { lat: number; lng: number },
    maxDistanceKm?: number
  ): Promise<FoodDonation[]>;
  getMyActiveDeliveries(volunteerId: string): Promise<FoodDonation[]>;
  getMyDeliveryHistory(volunteerId: string): Promise<FoodDonation[]>;
  acceptTask(
    donationId: string,
    volunteer: { id: string; name: string; phone: string }
  ): Promise<{ success: boolean; donation?: FoodDonation; error?: string }>;
  confirmArrivalAtDonor(
    donationId: string,
    volunteerId: string,
    volunteerName: string
  ): Promise<{ success: boolean; error?: string }>;
  confirmPickup(
    donationId: string,
    volunteerId: string,
    volunteerName: string,
    confirmedKg?: number,
    notes?: string
  ): Promise<{ success: boolean; donation?: FoodDonation; error?: string }>;
  confirmArrivalAtNgo(
    donationId: string,
    volunteerId: string,
    volunteerName: string,
    notes?: string
  ): Promise<{ success: boolean; donation?: FoodDonation; error?: string }>;
  confirmReceipt(
    donationId: string,
    ngoId: string,
    ngoName: string,
    params: {
      receivedKg: number;
      receivingSupervisorName: string;
      notes?: string;
    }
  ): Promise<{ success: boolean; donation?: FoodDonation; error?: string }>;
  reportPickupFailure(
    donationId: string,
    volunteerId: string,
    volunteerName: string,
    reason: string,
    details?: string
  ): Promise<{ success: boolean; error?: string }>;
  cancelAssignment(
    donationId: string,
    volunteerId: string,
    volunteerName: string,
    reason: string
  ): Promise<{ success: boolean; error?: string }>;
  reportDiscrepancy(
    donationId: string,
    actorId: string,
    actorRole: 'donor' | 'ngo' | 'volunteer',
    report: DiscrepancyReport
  ): Promise<{ success: boolean; error?: string }>;
}

export interface IAsyncDemandRepository {
  findByNgoId(ngoId: string): Promise<NgoDemandRequest[]>;
  createAuthorized(
    demand: NgoDemandRequest,
    actor: { id: string; role: UserRole }
  ): Promise<{ success: boolean; demand?: NgoDemandRequest; error?: string }>;
  updateAuthorized(
    id: string,
    updates: Partial<
      Pick<
        NgoDemandRequest,
        'category' | 'requestedDailyKg' | 'servingsTarget' | 'urgency' | 'notes' | 'requiredByDate' | 'status'
      >
    >,
    actor: { id: string; role: UserRole }
  ): Promise<{ success: boolean; demand?: NgoDemandRequest; error?: string }>;
  cancelAuthorized(
    id: string,
    actor: { id: string; role: UserRole }
  ): Promise<{ success: boolean; demand?: NgoDemandRequest; error?: string }>;
}

export interface IAsyncAuditEventRepository {
  findByEntityId(entityId: string): Promise<AuditEvent[]>;
  record(
    event: Omit<AuditEvent, 'id' | 'timestamp'> & { timestamp?: string }
  ): Promise<AuditEvent>;
}

export interface IAsyncPublicImpactGateway {
  getPublicImpactSummary(): Promise<ImpactStatistics>;
}

export interface IBackendProvider {
  readonly mode: BackendMode;
  readonly donations: IAsyncDonationRepository;
  readonly users: IAsyncUserRepository;
  readonly reservations: IAsyncReservationRepository;
  readonly deliveries: IAsyncDeliveryRepository;
  readonly demands: IAsyncDemandRepository;
  readonly auditEvents: IAsyncAuditEventRepository;
  readonly publicImpact: IAsyncPublicImpactGateway;
}
