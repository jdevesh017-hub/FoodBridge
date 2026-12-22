import type { DeliveryGps } from './supabase/deliveryGps';
import {
  AuditEvent,
  DietaryTag,
  DiscrepancyReport,
  FoodCategory,
  FoodDonation,
  ImpactStatistics,
  NgoDemandRequest,
  PackagingCondition,
  StorageCondition,
  TemperatureUnit,
  UserProfile,
  UserRole,
} from '../types';
import { BackendMode } from './config';

/**
 * Asynchronous Repository & Auth Provider Contracts (Phase 9A/9B Foundation)
 * Uses official @supabase/supabase-js in 'supabase' mode and localStorage adapters in 'local_demo' mode.
 */

export interface AuthRegistrationInput {
  email: string;
  password?: string;
  role: Exclude<UserRole, 'public'>;
  fullName: string;
  phone: string;
  address: string;
  lat: number;
  lng: number;
  organizationName?: string;
  organizationType?: 'restaurant' | 'hotel' | 'canteen' | 'caterer' | 'supermarket' | 'bakery';
  ngoRegistrationNumber?: string;
  serviceRadiusKm?: number;
}

export interface AuthSessionResult {
  success: boolean;
  user?: UserProfile | null;
  requiresEmailConfirmation?: boolean;
  needsOnboarding?: boolean;
  message?: string;
  error?: string;
}

export interface ResolvedAuthSession {
  role: UserRole;
  profile: UserProfile | null;
  isDemoMode: boolean;
  isAuthenticated?: boolean;
  emailConfirmed?: boolean;
  needsOnboarding?: boolean;
  pendingEmail?: string;
  authUserId?: string;
  sessionExpired?: boolean;
}

export type AuthChangeEventType =
  | 'SIGNED_IN'
  | 'SIGNED_OUT'
  | 'TOKEN_REFRESHED'
  | 'PASSWORD_RECOVERY'
  | 'USER_UPDATED'
  | 'SESSION_EXPIRED';

export interface IAsyncAuthGateway {
  getCurrentSession(): Promise<ResolvedAuthSession>;
  refreshSessionProfile?(): Promise<ResolvedAuthSession>;
  signUp(
    input: AuthRegistrationInput,
    options?: { emailRedirectTo?: string }
  ): Promise<AuthSessionResult>;
  signInWithPassword(email: string, password: string): Promise<AuthSessionResult>;
  completeProfileOnboarding(input: Omit<AuthRegistrationInput, 'password'>): Promise<AuthSessionResult>;
  resendConfirmationEmail?(
    email: string,
    emailRedirectTo?: string
  ): Promise<{ success: boolean; error?: string }>;
  requestPasswordReset?(
    email: string,
    redirectTo?: string
  ): Promise<{ success: boolean; error?: string }>;
  updatePassword?(newPassword: string): Promise<{ success: boolean; error?: string }>;
  onAuthStateChange?(
    listener: (event: AuthChangeEventType, session: ResolvedAuthSession) => void
  ): () => void;
  signOut(): Promise<void>;
}

export interface CreateDonationInput {
  foodName: string;
  foodCategory: FoodCategory;
  description: string;
  dietaryTags: DietaryTag[];
  donorEstimatedKg: number;
  measuredKg?: number;
  storageCondition: StorageCondition;
  temperatureCelsius?: number;
  temperatureUnit?: TemperatureUnit;
  preparationTimestamp: string;
  isAllergenLabelled: boolean;
  isCleanPackaged: boolean;
  packagingCondition: PackagingCondition;
  pickupWindowStart: string;
  pickupWindowEnd: string;
  foodHandlingNotes?: string;
  bestBeforeTimestamp?: string;
  specialHandlingNotes?: string;
  photoUrl?: string;
  clientRequestId?: string;
}

export type UpdateDonationInput = Omit<CreateDonationInput, 'photoUrl' | 'clientRequestId'>;

export interface IAsyncDonationRepository {
  findAll(): Promise<FoodDonation[]>;
  findAnalytics?(role: 'donor' | 'ngo', ownerId: string): Promise<FoodDonation[]>;
  findByDonorId?(donorId: string): Promise<FoodDonation[]>;
  findById(id: string): Promise<FoodDonation | null>;
  createAtomic(
    input: CreateDonationInput,
    legacyFallback?: FoodDonation
  ): Promise<{
    success: boolean;
    donationId?: string;
    idempotentReplay?: boolean;
    error?: string;
  }>;
  updateAtomic?(
    donationId: string,
    input: UpdateDonationInput
  ): Promise<{ success: boolean; donationId?: string; error?: string }>;
  cancelByDonor(donationId: string, reason?: string): Promise<{ success: boolean; error?: string }>;
  getContactInfo(donationId: string): Promise<{ donorContactPhone?: string; ngoContactPhone?: string; volunteerPhone?: string }>;
}

export interface IAsyncUserRepository {
  findById(id: string): Promise<UserProfile | null>;
  findByEmail(email: string): Promise<UserProfile | null>;
  updateOwnProfile(
    id: string,
    updates: Partial<Pick<UserProfile, 'fullName' | 'phone' | 'address' | 'lat' | 'lng'>>
  ): Promise<UserProfile | null>;
}

export interface IAsyncReservationRepository {
  acquireLock(
    donationId: string,
    ngoId: string,
    leaseSeconds?: number
  ): Promise<{ success: boolean; lockExpiresAt?: string; error?: string }>;
  releaseLock(donationId: string, ngoId: string): Promise<{ success: boolean; error?: string }>;
  confirmReservation(
    donationId: string,
    ngo: { id: string; name: string; address: string; lat: number; lng: number }
  ): Promise<{ success: boolean; donation?: FoodDonation; idempotentReplay?: boolean; error?: string }>;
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
    options?: { pickupTempCelsius?: number; notes?: string }
  ): Promise<{ success: boolean; error?: string }>;
  confirmArrivalAtNgo(
    donationId: string,
    volunteerId: string,
    volunteerName: string,
    notes?: string
  ): Promise<{ success: boolean; error?: string }>;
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
  ): Promise<{ success: boolean; demand?: NgoDemandRequest; idempotentReplay?: boolean; error?: string }>;
  updateAuthorized(
    id: string,
    updates: Partial<
      Pick<
        NgoDemandRequest,
        'category' | 'requestedDailyKg' | 'servingsTarget' | 'urgency' | 'notes' | 'requiredByDate'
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

export interface AccountImpactSummary {
  ownerId?: string;
  organizationOrUserName: string;
  role: 'donor' | 'ngo' | 'volunteer';
  totalKg: number;
  demoKg: number;
  liveKg: number;
  estimatedMeals: number;
  estimatedCo2eKg: number;
  completedDeliveriesCount: number;
  demoDeliveriesCount: number;
  liveDeliveriesCount: number;
}

export interface IAsyncPublicImpactGateway {
  getPublicImpactSummary(): Promise<ImpactStatistics>;
  getMyImpactSummary?(): Promise<AccountImpactSummary | null>;
}

export type RefreshScope = 'impact' | { id: string; role: Exclude<UserRole, 'public'> };
export type RefreshReason = 'account' | 'pool' | 'demand' | 'impact' | 'gps';

export interface IBackendProvider {
  readonly gps?: DeliveryGps;
  saveLocationPin?(id: string, lat: number, lng: number): Promise<void>;
  subscribeRefresh?(scope: RefreshScope, refresh: (reason: RefreshReason) => void): () => void;
  getActiveCount?(role: Exclude<UserRole, 'public'>, id: string): Promise<number>;
  readonly mode: BackendMode;
  readonly auth: IAsyncAuthGateway;
  readonly donations: IAsyncDonationRepository;
  readonly users: IAsyncUserRepository;
  readonly reservations: IAsyncReservationRepository;
  readonly deliveries: IAsyncDeliveryRepository;
  readonly demands: IAsyncDemandRepository;
  readonly auditEvents: IAsyncAuditEventRepository;
  readonly publicImpact: IAsyncPublicImpactGateway;
}
