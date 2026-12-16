import {
  auditEventRepository,
  deliveryRepository,
  demandRepository,
  donationRepository,
  reservationRepository,
  userRepository,
} from '../../repositories';
import { authService } from '../../services/authService';
import { donationService } from '../../services/donationService';
import { impactService } from '../../services/impactService';
import { volunteerService } from '../../services/volunteerService';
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

/**
 * Wraps the existing localStorage demo repositories and services into the async backend contract.
 * Used exclusively when VITE_BACKEND_MODE resolves to 'local_demo'.
 */
export class LocalDemoBackendProvider implements IBackendProvider {
  public readonly mode = 'local_demo' as const;

  public readonly auth: IAsyncAuthGateway = {
    getCurrentSession: async () => {
      const s = authService.getCurrentSession();
      return {
        ...s,
        isAuthenticated: s.role !== 'public' && Boolean(s.profile),
        emailConfirmed: Boolean(s.profile),
        needsOnboarding: false,
      };
    },
    refreshSessionProfile: async () => {
      const s = authService.getCurrentSession();
      return {
        ...s,
        isAuthenticated: s.role !== 'public' && Boolean(s.profile),
        emailConfirmed: Boolean(s.profile),
        needsOnboarding: false,
      };
    },
    signUp: async (input: AuthRegistrationInput) => {
      const res = authService.register({
        email: input.email,
        role: input.role,
        fullName: input.fullName,
        phone: input.phone,
        address: input.address,
        lat: input.lat,
        lng: input.lng,
        organizationName: input.organizationName,
        organizationType: input.organizationType,
        ngoRegistrationNumber: input.ngoRegistrationNumber,
        serviceRadiusKm: input.serviceRadiusKm,
      });
      return { success: res.success, user: res.user ?? null, error: res.error };
    },
    signInWithPassword: async (email: string) => {
      const res = authService.signIn(email);
      return { success: res.success, user: res.user ?? null, error: res.error };
    },
    completeProfileOnboarding: async (input) => {
      const res = authService.register({
        email: input.email,
        role: input.role,
        fullName: input.fullName,
        phone: input.phone,
        address: input.address,
        lat: input.lat,
        lng: input.lng,
        organizationName: input.organizationName,
        organizationType: input.organizationType,
        ngoRegistrationNumber: input.ngoRegistrationNumber,
        serviceRadiusKm: input.serviceRadiusKm,
      });
      return { success: res.success, user: res.user ?? null, error: res.error };
    },
    resendConfirmationEmail: async () => ({
      success: false,
      error: 'Email confirmation is only active in Supabase backend mode.',
    }),
    requestPasswordReset: async () => ({
      success: false,
      error: 'Password recovery is only active in Supabase backend mode.',
    }),
    updatePassword: async () => ({
      success: false,
      error: 'Password updates are only active in Supabase backend mode.',
    }),
    onAuthStateChange: () => () => {},
    signOut: async () => {
      authService.signOut();
    },
  };

  public readonly donations: IAsyncDonationRepository = {
    findAll: async () => donationRepository.findAll(),
    findByDonorId: async (donorId) => donationService.getDonationsByDonor(donorId),
    findById: async (id) => donationRepository.findById(id),
    createAtomic: async (_input, legacyFallback) => {
      if (!legacyFallback) {
        return { success: false, error: 'Donation payload is required in local demo mode.' };
      }
      const created = donationRepository.create(legacyFallback);
      return { success: true, donationId: created.id };
    },
    updateAtomic: async (donationId, input) => {
      const existing = donationRepository.findById(donationId);
      if (!existing) return { success: false, error: 'Donation not found.' };
      const res = donationService.updateDonation(donationId, existing.donorId, input, 'donor');
      return { success: res.success, donationId: res.donation?.id, error: res.error };
    },
    cancelByDonor: async (donationId, reason) => {
      const existing = donationRepository.findById(donationId);
      if (!existing) return { success: false, error: 'Donation not found.' };
      return donationService.cancelDonationByDonor(
        donationId,
        existing.donorId,
        reason || 'Cancelled by donor'
      );
    },
    getContactInfo: async (donationId) => {
      const existing = donationRepository.findById(donationId);
      if (!existing) return {};
      return {
        donorContactPhone: existing.donorContactPhone,
        volunteerPhone: existing.volunteerPhone,
      };
    },
  };

  public readonly users: IAsyncUserRepository = {
    findById: async (id) => userRepository.findById(id),
    findByEmail: async (email) => userRepository.findByEmail(email),
    updateOwnProfile: async (id, updates) => userRepository.update(id, updates),
  };

  public readonly reservations: IAsyncReservationRepository = {
    acquireLock: async (donationId, ngoId, leaseSeconds) =>
      reservationRepository.acquireLock(donationId, ngoId, leaseSeconds),
    releaseLock: async (donationId, ngoId) => reservationRepository.releaseLock(donationId, ngoId),
    confirmReservation: async (donationId, ngo) => reservationRepository.confirmReservation(donationId, ngo),
    releaseReservation: async (donationId, ngoId, ngoName, reason) =>
      reservationRepository.releaseReservation(donationId, ngoId, ngoName, reason),
  };

  public readonly deliveries: IAsyncDeliveryRepository = {
    getAvailableTasks: async (loc, maxDist) => deliveryRepository.getAvailableTasks(loc, maxDist),
    getMyActiveDeliveries: async (volId) => deliveryRepository.getMyActiveDeliveries(volId),
    getMyDeliveryHistory: async (volId) => deliveryRepository.getMyDeliveryHistory(volId),
    acceptTask: async (donationId, vol) => deliveryRepository.acceptTask(donationId, vol),
    confirmArrivalAtDonor: async (donationId, volId, volName) =>
      deliveryRepository.confirmArrivalAtDonor(donationId, volId, volName),
    confirmPickup: async (donationId, volId, volName, kg, options) =>
      volunteerService.confirmFoodPickup(donationId, volId, volName, kg, options),
    confirmArrivalAtNgo: async (donationId, volId, volName, notes) =>
      deliveryRepository.confirmArrivalAtNgo(donationId, volId, volName, notes),
    confirmReceipt: async (donationId, ngoId, ngoName, params) =>
      deliveryRepository.confirmReceipt(donationId, ngoId, ngoName, params),
    reportPickupFailure: async (donationId, volId, volName, reason, details) =>
      deliveryRepository.reportPickupFailure(donationId, volId, volName, reason, details),
    cancelAssignment: async (donationId, volId, volName, reason) =>
      deliveryRepository.cancelAssignment(donationId, volId, volName, reason),
    reportDiscrepancy: async (donationId, actorId, actorRole, report) =>
      deliveryRepository.reportDiscrepancy(donationId, actorId, actorRole, report),
  };

  public readonly demands: IAsyncDemandRepository = {
    findByNgoId: async (ngoId) => demandRepository.findByNgoId(ngoId),
    createAuthorized: async (demand, actor) => demandRepository.createAuthorized(demand, actor),
    updateAuthorized: async (id, updates, actor) => demandRepository.updateAuthorized(id, updates, actor),
    cancelAuthorized: async (id, actor) => demandRepository.cancelAuthorized(id, actor),
  };

  public readonly auditEvents: IAsyncAuditEventRepository = {
    findByEntityId: async (entityId) => auditEventRepository.findByEntityId(entityId),
    record: async (event) => auditEventRepository.record(event),
  };

  public readonly publicImpact: IAsyncPublicImpactGateway = {
    getPublicImpactSummary: async () => impactService.getUserSessionVerifiedImpact(),
    getMyImpactSummary: async () => {
      const s = authService.getCurrentSession();
      return s.profile ? impactService.getAccountContributionSummary(s.profile) : null;
    },
  };
}
