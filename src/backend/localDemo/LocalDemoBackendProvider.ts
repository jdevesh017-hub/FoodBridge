import {
  auditEventRepository,
  deliveryRepository,
  demandRepository,
  donationRepository,
  reservationRepository,
  userRepository,
} from '../../repositories';
import { impactService } from '../../services/impactService';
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

/**
 * Wraps the existing localStorage demo repositories into the Phase 9A async backend contract.
 * Used exclusively when VITE_BACKEND_MODE resolves to 'local_demo'.
 */
export class LocalDemoBackendProvider implements IBackendProvider {
  public readonly mode = 'local_demo' as const;

  public readonly donations: IAsyncDonationRepository = {
    findAll: async () => donationRepository.findAll(),
    findById: async (id) => donationRepository.findById(id),
    create: async (donation) => donationRepository.create(donation),
    update: async (id, updates) => donationRepository.update(id, updates),
    delete: async (id) => donationRepository.delete(id),
  };

  public readonly users: IAsyncUserRepository = {
    findById: async (id) => userRepository.findById(id),
    findByEmail: async (email) => userRepository.findByEmail(email),
    create: async (user) => userRepository.create(user),
    update: async (id, updates) => userRepository.update(id, updates),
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
    confirmPickup: async (donationId, volId, volName, kg, notes) =>
      deliveryRepository.confirmPickup(donationId, volId, volName, kg, notes),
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
  };
}
