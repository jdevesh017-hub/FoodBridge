import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { storageAdapter } from '../services/storageAdapter';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { volunteerService } from '../services/volunteerService';
import { analyticsService } from '../services/analyticsService';
import { impactService } from '../services/impactService';
import { LifecycleManager } from '../services/lifecycleManager';
import { demandRepository, deliveryRepository, donationRepository, reservationRepository } from '../repositories';
import { escapeHtml } from '../utils/escapeHtml';

describe('Phase 8: Final Integration, Edge Cases, Security & Resilience QA', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    const store: Record<string, string> = {};
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store[k] || null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
        removeItem: (k: string) => {
          delete store[k];
        },
        clear: () => {
          Object.keys(store).forEach((k) => delete store[k]);
        },
      },
      configurable: true,
    });
    storageAdapter.resetAll();
  });

  it('Enforces expired-window and rejected-safety reservation locks at the repository layer', () => {
    const donor = authService.register({
      fullName: 'QA Donor',
      email: 'qadonor@test.org',
      role: 'donor',
      organizationName: 'QA Bistro',
      organizationType: 'restaurant',
      phone: '+91 91111 00001',
      address: '1 QA Lane',
      lat: 19.07,
      lng: 72.87,
    }).user!;

    const ngo = authService.register({
      fullName: 'QA NGO',
      email: 'qango@test.org',
      role: 'ngo',
      organizationName: 'QA Kitchen',
      ngoRegistrationNumber: 'NGO-QA-1',
      phone: '+91 91111 00002',
      address: '2 QA Road',
      lat: 19.08,
      lng: 72.88,
    }).user!;

    const valid = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'restaurant',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'QA Dal Khichdi',
      foodCategory: 'prepared_meals',
      description: 'Fresh cooked khichdi',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 12,
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    });
    expect(valid.success).toBe(true);
    const id = valid.donation!.id;

    // Backdate pickupWindowEnd so the donation is expired
    donationRepository.update(id, {
      pickupWindowEnd: new Date(Date.now() - 10 * 60000).toISOString(),
    });

    const lockExpired = reservationRepository.acquireLock(id, ngo.id, 90);
    expect(lockExpired.success).toBe(false);
    expect(lockExpired.error).toContain('expired');

    const confirmExpired = reservationRepository.confirmReservation(id, {
      id: ngo.id,
      name: ngo.organizationName!,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
    });
    expect(confirmExpired.success).toBe(false);
    expect(confirmExpired.error).toContain('expired');

    // Restore valid pickup window but mark safety outcome REJECTED
    const current = donationRepository.findById(id)!;
    donationRepository.update(id, {
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
      safety: {
        ...current.safety,
        assessmentOutcome: 'REJECTED',
        complianceStatus: 'rejected_unsafe',
      },
    });
    const lockRejected = reservationRepository.acquireLock(id, ngo.id, 90);
    expect(lockRejected.success).toBe(false);
    expect(lockRejected.error).toContain('safety screening');
  });

  it('Enforces role authorization, invalid transitions, duplicate receipt prevention, and service-level checks across roles', () => {
    const donor = authService.register({
      fullName: 'QA Donor 2',
      email: 'qadonor2@test.org',
      role: 'donor',
      organizationName: 'QA Kitchen 2',
      organizationType: 'hotel',
      phone: '+91 91111 00011',
      address: '10 Main St',
      lat: 19.07,
      lng: 72.87,
    }).user!;

    const ngo = authService.register({
      fullName: 'QA NGO 2',
      email: 'qango2@test.org',
      role: 'ngo',
      organizationName: 'QA Shelter 2',
      ngoRegistrationNumber: 'NGO-QA-2',
      phone: '+91 91111 00012',
      address: '20 Park Rd',
      lat: 19.08,
      lng: 72.88,
    }).user!;

    const volA = authService.register({
      fullName: 'QA Volunteer A',
      email: 'qavolA@test.org',
      role: 'volunteer',
      phone: '+91 91111 00013',
      address: '30 Hub Rd',
      lat: 19.075,
      lng: 72.875,
      serviceRadiusKm: 10,
    }).user!;

    const volB = authService.register({
      fullName: 'QA Volunteer B',
      email: 'qavolB@test.org',
      role: 'volunteer',
      phone: '+91 91111 00014',
      address: '31 Hub Rd',
      lat: 19.076,
      lng: 72.876,
      serviceRadiusKm: 10,
    }).user!;

    const batch = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'hotel',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'QA Pulao Trays',
      foodCategory: 'prepared_meals',
      description: 'Cooked pulao',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 18,
      measuredKg: 18,
      storageCondition: 'hot_held',
      temperatureCelsius: 70,
      preparationTimestamp: new Date(Date.now() - 15 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    }).donation!;

    // Wrong role cannot acquire reservation lock or confirm
    expect(donationService.acquireReservationLock(batch.id, donor.id, 'donor').success).toBe(false);
    expect(
      donationService.confirmReservation(batch.id, {
        id: volA.id,
        name: volA.fullName,
        address: volA.address,
        lat: volA.lat,
        lng: volA.lng,
        role: 'volunteer',
      }).success
    ).toBe(false);

    // NGO confirms reservation
    expect(donationService.acquireReservationLock(batch.id, ngo.id, 'ngo').success).toBe(true);
    expect(
      donationService.confirmReservation(batch.id, {
        id: ngo.id,
        name: ngo.organizationName!,
        address: ngo.address,
        lat: ngo.lat,
        lng: ngo.lng,
        role: 'ngo',
      }).success
    ).toBe(true);

    // Invalid jump directly to receipt confirmation before volunteer pickup & arrival
    expect(
      deliveryRepository.confirmReceipt(batch.id, ngo.id, ngo.organizationName!, {
        receivedKg: 18,
        receivingSupervisorName: ngo.fullName,
      }).success
    ).toBe(false);

    // Volunteer A accepts -> Volunteer B cannot confirm arrival at donor
    expect(
      volunteerService.acceptTask(batch.id, { id: volA.id, name: volA.fullName, phone: volA.phone })
        .success
    ).toBe(true);
    expect(volunteerService.confirmArrivalAtDonor(batch.id, volB.id, volB.fullName).success).toBe(
      false
    );

    // Unsafe temperature at pickup is blocked at service layer
    expect(volunteerService.confirmArrivalAtDonor(batch.id, volA.id, volA.fullName).success).toBe(
      true
    );
    const unsafePickup = volunteerService.confirmFoodPickup(batch.id, volA.id, volA.fullName, 18, {
      pickupTempCelsius: 52,
    });
    expect(unsafePickup.success).toBe(false);
    expect(unsafePickup.error).toContain('below');

    // Valid pickup & arrival -> NGO receipt confirmed -> duplicate blocked
    expect(
      volunteerService.confirmFoodPickup(batch.id, volA.id, volA.fullName, 18, {
        pickupTempCelsius: 67,
      }).success
    ).toBe(true);
    expect(volunteerService.confirmArrivalAtNgo(batch.id, volA.id, volA.fullName).success).toBe(
      true
    );
    expect(
      volunteerService.confirmNgoReceipt(batch.id, ngo.id, ngo.organizationName!, {
        receivedKg: 17.5,
        receivingSupervisorName: ngo.fullName,
      }).success
    ).toBe(true);
    expect(
      volunteerService.confirmNgoReceipt(batch.id, ngo.id, ngo.organizationName!, {
        receivedKg: 17.5,
        receivingSupervisorName: ngo.fullName,
      }).success
    ).toBe(false);
  });

  it('Survives corrupted/malformed localStorage entries without crashes, NaN, or Infinity', () => {
    // Inject corrupted JSON + partial objects + tampered session
    localStorage.setItem('foodbridge_donations_v2', JSON.stringify([{ id: 'bad_partial', status: 'available' }, null, 42]));
    localStorage.setItem('foodbridge_demands_v2', JSON.stringify([{ id: 'bad_demand' }]));
    localStorage.setItem('foodbridge_active_user_v2', JSON.stringify({ role: 'donor', profile: null }));

    const session = storageAdapter.getSession();
    expect(session.role).toBe('public');
    expect(session.profile).toBeNull();

    const donations = storageAdapter.getDonations();
    expect(donations).toEqual([]);

    const demands = storageAdapter.getDemandRequests();
    expect(demands).toEqual([]);

    // Empty metrics never yield NaN or Infinity
    const liveImpact = impactService.getUserSessionVerifiedImpact();
    expect(Number.isFinite(liveImpact.totalSurplusKgDiverted)).toBe(true);
    expect(Number.isFinite(liveImpact.co2EquivalentPreventedKg)).toBe(true);
    expect(liveImpact.totalSurplusKgDiverted).toBe(0);

    const kpis = analyticsService.getFoodWasteKpis({ donorId: 'missing', timeRange: '30d' });
    expect(Number.isFinite(kpis.recoveryRatePct)).toBe(true);
    expect(kpis.recoveryRatePct).toBe(0);

    // Invalid JSON string recovery
    localStorage.setItem('foodbridge_donations_v2', '{not-valid-json');
    expect(Array.isArray(storageAdapter.getDonations())).toBe(true);
  });

  it('Escapes HTML characters safely before rendering Leaflet map strings', () => {
    const payload = '<img src=x onerror="alert(1)"> & \'test\'';
    const escaped = escapeHtml(payload);
    expect(escaped).not.toContain('<img');
    expect(escaped).toContain('&lt;img');
    expect(escaped).toContain('&quot;alert(1)&quot;');
    expect(escaped).toContain('&amp;');
    expect(escaped).toContain('&#39;test&#39;');
  });

  it('Enforces account-level isolation across two Donors, two NGOs, and two Volunteers', () => {
    const donorA = authService.register({
      fullName: 'Donor Alpha',
      email: 'donor.a@test.org',
      role: 'donor',
      organizationName: 'Alpha Kitchen',
      organizationType: 'restaurant',
      phone: '+91 90000 00001',
      address: '10 Alpha St',
      lat: 19.07,
      lng: 72.87,
    }).user!;
    const donorB = authService.register({
      fullName: 'Donor Beta',
      email: 'donor.b@test.org',
      role: 'donor',
      organizationName: 'Beta Bakery',
      organizationType: 'bakery',
      phone: '+91 90000 00002',
      address: '20 Beta St',
      lat: 19.07,
      lng: 72.87,
    }).user!;
    const ngoA = authService.register({
      fullName: 'NGO One',
      email: 'ngo.a@test.org',
      role: 'ngo',
      organizationName: 'Care One',
      ngoRegistrationNumber: 'NGO-1',
      phone: '+91 90000 00003',
      address: '30 Care St',
      lat: 19.075,
      lng: 72.875,
    }).user!;
    const ngoB = authService.register({
      fullName: 'NGO Two',
      email: 'ngo.b@test.org',
      role: 'ngo',
      organizationName: 'Care Two',
      ngoRegistrationNumber: 'NGO-2',
      phone: '+91 90000 00004',
      address: '40 Care St',
      lat: 19.076,
      lng: 72.876,
    }).user!;
    const volA = authService.register({
      fullName: 'Vol A',
      email: 'vol.a@test.org',
      role: 'volunteer',
      phone: '+91 90000 00005',
      address: '50 Courier Ave',
      lat: 19.077,
      lng: 72.877,
      serviceRadiusKm: 15,
    }).user!;
    const volB = authService.register({
      fullName: 'Vol B',
      email: 'vol.b@test.org',
      role: 'volunteer',
      phone: '+91 90000 00006',
      address: '60 Courier Ave',
      lat: 19.078,
      lng: 72.878,
      serviceRadiusKm: 15,
    }).user!;

    const dA = donationService.createDonation({
      donorId: donorA.id,
      donorName: donorA.organizationName!,
      donorType: 'restaurant',
      donorAddress: donorA.address,
      donorLat: donorA.lat,
      donorLng: donorA.lng,
      donorContactPhone: donorA.phone,
      foodName: 'Alpha Veg Biryani',
      foodCategory: 'prepared_meals',
      description: 'Hot veg biryani',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 14,
      storageCondition: 'hot_held',
      temperatureCelsius: 67,
      preparationTimestamp: new Date(Date.now() - 15 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    }).donation!;

    const dB = donationService.createDonation({
      donorId: donorB.id,
      donorName: donorB.organizationName!,
      donorType: 'bakery',
      donorAddress: donorB.address,
      donorLat: donorB.lat,
      donorLng: donorB.lng,
      donorContactPhone: donorB.phone,
      foodName: 'Beta Wholegrain Bread',
      foodCategory: 'bakery_grains',
      description: 'Unsliced loaves',
      dietaryTags: ['vegan'],
      donorEstimatedKg: 9,
      storageCondition: 'ambient',
      temperatureCelsius: 24,
      preparationTimestamp: new Date(Date.now() - 30 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 4 * 3600000).toISOString(),
    }).donation!;

    // Donor isolation in donations and analytics
    const donorAList = donationService.getDonationsByDonor(donorA.id);
    expect(donorAList.map((d) => d.id)).toEqual([dA.id]);
    const donorBAuthFilter = analyticsService.resolveAuthorizedFilter('donor', donorB);
    expect(donorBAuthFilter.authorized).toBe(true);
    expect(donorBAuthFilter.filter?.donorId).toBe(donorB.id);
    const kpiB = analyticsService.getFoodWasteKpis(donorBAuthFilter.filter);
    expect(kpiB.totalSurplusRecordedKg).toBe(9);

    // NGO A creates demand; NGO B cannot edit or cancel NGO A's demand
    const demRes = demandRepository.createAuthorized(
      {
        id: 'dem_iso_a',
        ngoId: ngoA.id,
        ngoName: ngoA.organizationName!,
        category: 'prepared_meals',
        requestedDailyKg: 20,
        servingsTarget: 57,
        urgency: 'high',
        requiredByDate: new Date().toISOString(),
        origin: 'user_created',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date().toISOString(),
      },
      { id: ngoA.id, role: 'ngo' }
    );
    expect(demRes.success).toBe(true);
    const crossEdit = demandRepository.updateAuthorized('dem_iso_a', { requestedDailyKg: 50 }, { id: ngoB.id, role: 'ngo' });
    expect(crossEdit.success).toBe(false);
    const crossCancel = demandRepository.cancelAuthorized('dem_iso_a', { id: ngoB.id, role: 'ngo' });
    expect(crossCancel.success).toBe(false);

    // Complete dA for ngoA + volA; leave dB separate for donorB/ngoB/volB
    expect(reservationRepository.confirmReservation(dA.id, { id: ngoA.id, name: ngoA.organizationName!, address: ngoA.address, lat: ngoA.lat, lng: ngoA.lng }).success).toBe(true);
    expect(volunteerService.acceptTask(dA.id, { id: volA.id, name: volA.fullName, phone: volA.phone }).success).toBe(true);
    expect(volunteerService.confirmArrivalAtDonor(dA.id, volA.id, volA.fullName).success).toBe(true);
    expect(volunteerService.confirmFoodPickup(dA.id, volA.id, volA.fullName, 14, { pickupTempCelsius: 65 }).success).toBe(true);
    expect(volunteerService.confirmArrivalAtNgo(dA.id, volA.id, volA.fullName).success).toBe(true);
    expect(volunteerService.confirmNgoReceipt(dA.id, ngoA.id, ngoA.organizationName!, { receivedKg: 14, receivingSupervisorName: ngoA.fullName }).success).toBe(true);

    // NGO B & Vol B should see 0 impact from dA; NGO A & Vol A see 14 kg once
    expect(impactService.getAccountContributionSummary(ngoA)?.liveKg).toBe(14);
    expect(impactService.getAccountContributionSummary(ngoB)?.liveKg).toBe(0);
    expect(impactService.getAccountContributionSummary(volA)?.liveKg).toBe(14);
    expect(impactService.getAccountContributionSummary(volB)?.liveKg).toBe(0);
    expect(analyticsService.getNgoSupplyAndDemand(ngoB.id).hasActiveDemand).toBe(false);
  });

  it('Enforces hold expiry, reservation release, volunteer cancellation, reassignment, disputed blocks, and invalid transitions', () => {
    const donor = authService.register({
      fullName: 'Flow Donor',
      email: 'flow.donor@test.org',
      role: 'donor',
      organizationName: 'Flow Hotel',
      organizationType: 'hotel',
      phone: '+91 92222 00001',
      address: '1 Flow Rd',
      lat: 19.07,
      lng: 72.87,
    }).user!;
    const ngo1 = authService.register({
      fullName: 'Flow NGO 1',
      email: 'flow.ngo1@test.org',
      role: 'ngo',
      organizationName: 'Flow Shelter 1',
      ngoRegistrationNumber: 'NGO-F1',
      phone: '+91 92222 00002',
      address: '2 Flow Rd',
      lat: 19.075,
      lng: 72.875,
    }).user!;
    const ngo2 = authService.register({
      fullName: 'Flow NGO 2',
      email: 'flow.ngo2@test.org',
      role: 'ngo',
      organizationName: 'Flow Shelter 2',
      ngoRegistrationNumber: 'NGO-F2',
      phone: '+91 92222 00003',
      address: '3 Flow Rd',
      lat: 19.076,
      lng: 72.876,
    }).user!;
    const vol1 = authService.register({
      fullName: 'Flow Vol 1',
      email: 'flow.vol1@test.org',
      role: 'volunteer',
      phone: '+91 92222 00004',
      address: '4 Flow Rd',
      lat: 19.077,
      lng: 72.877,
      serviceRadiusKm: 15,
    }).user!;
    const vol2 = authService.register({
      fullName: 'Flow Vol 2',
      email: 'flow.vol2@test.org',
      role: 'volunteer',
      phone: '+91 92222 00005',
      address: '5 Flow Rd',
      lat: 19.078,
      lng: 72.878,
      serviceRadiusKm: 15,
    }).user!;

    const created = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'hotel',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Flow Rice Bowl',
      foodCategory: 'prepared_meals',
      description: 'Steamed rice and curry',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 10,
      storageCondition: 'hot_held',
      temperatureCelsius: 66,
      preparationTimestamp: new Date(Date.now() - 15 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    }).donation!;

    // Active reservation hold blocks NGO 2; expired hold allows NGO 2 takeover
    expect(reservationRepository.acquireLock(created.id, ngo1.id, 90).success).toBe(true);
    expect(reservationRepository.acquireLock(created.id, ngo2.id, 90).success).toBe(false);
    donationRepository.update(created.id, {
      reservationLock: {
        leaseHolderId: ngo1.id,
        lockedAt: new Date(Date.now() - 120000).toISOString(),
        lockExpiresAt: new Date(Date.now() - 10000).toISOString(),
      },
    });
    expect(reservationRepository.acquireLock(created.id, ngo2.id, 90).success).toBe(true);

    // NGO 2 confirms then releases reservation -> returns to available and clears reservedByNgoId
    expect(reservationRepository.confirmReservation(created.id, { id: ngo2.id, name: ngo2.organizationName!, address: ngo2.address, lat: ngo2.lat, lng: ngo2.lng }).success).toBe(true);
    expect(reservationRepository.releaseReservation(created.id, ngo2.id, ngo2.organizationName!, 'Schedule changed').success).toBe(true);
    const afterRelease = donationRepository.findById(created.id)!;
    expect(afterRelease.status).toBe('available');
    expect(afterRelease.reservedByNgoId).toBeUndefined();

    // NGO 1 reserves -> Vol 1 accepts -> Vol 1 cancels before pickup -> reassigned cleanly to Vol 2
    expect(reservationRepository.confirmReservation(created.id, { id: ngo1.id, name: ngo1.organizationName!, address: ngo1.address, lat: ngo1.lat, lng: ngo1.lng }).success).toBe(true);
    expect(volunteerService.acceptTask(created.id, { id: vol1.id, name: vol1.fullName, phone: vol1.phone }).success).toBe(true);
    expect(volunteerService.acceptTask(created.id, { id: vol2.id, name: vol2.fullName, phone: vol2.phone }).success).toBe(false);
    expect(volunteerService.cancelAssignment(created.id, vol1.id, vol1.fullName, 'Vehicle flat tire').success).toBe(true);
    const cancelledState = donationRepository.findById(created.id)!;
    expect(cancelledState.status).toBe('volunteer_cancelled');
    expect(cancelledState.assignedVolunteerId).toBeUndefined();
    expect(volunteerService.acceptTask(created.id, { id: vol2.id, name: vol2.fullName, phone: vol2.phone }).success).toBe(true);

    // Invalid lifecycle jump blocked
    expect(LifecycleManager.validateTransition('assigned', 'delivered').allowed).toBe(false);

    // Arrival & pickup -> cancellation after pickup blocked
    expect(volunteerService.confirmArrivalAtDonor(created.id, vol2.id, vol2.fullName).success).toBe(true);
    expect(volunteerService.confirmFoodPickup(created.id, vol2.id, vol2.fullName, 10, { pickupTempCelsius: 66 }).success).toBe(true);
    expect(volunteerService.cancelAssignment(created.id, vol2.id, vol2.fullName, 'Too late').success).toBe(false);

    // Report discrepancy -> disputed blocks NGO receipt confirmation and future volunteer reassignment
    expect(
      deliveryRepository.reportDiscrepancy(created.id, ngo1.id, 'ngo', {
        reportedAt: new Date().toISOString(),
        reportedByRole: 'ngo',
        reporterName: ngo1.fullName,
        issueType: 'packaging_breach',
        details: 'Seal broken during transit',
      }).success
    ).toBe(true);
    expect(donationRepository.findById(created.id)!.status).toBe('disputed');
    expect(
      volunteerService.confirmNgoReceipt(created.id, ngo1.id, ngo1.organizationName!, {
        receivedKg: 10,
        receivingSupervisorName: ngo1.fullName,
      }).success
    ).toBe(false);
    expect(volunteerService.acceptTask(created.id, { id: vol1.id, name: vol1.fullName, phone: vol1.phone }).success).toBe(false);
  });

  it('Preserves valid records when localStorage contains corrupt entries and leaves production mode empty of demo data', () => {
    const donor = authService.register({
      fullName: 'Safe Donor',
      email: 'safe@test.org',
      role: 'donor',
      organizationName: 'Safe Cafe',
      organizationType: 'bakery',
      phone: '+91 93333 00001',
      address: '10 Safe St',
      lat: 19.07,
      lng: 72.87,
    }).user!;
    const validDonation = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'bakery',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Safe Sandwiches',
      foodCategory: 'bakery_grains',
      description: 'Fresh loaves',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 6,
      storageCondition: 'ambient',
      temperatureCelsius: 23,
      preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 3 * 3600000).toISOString(),
    }).donation!;

    // Inject one corrupt element alongside valid record in donations array
    localStorage.setItem(
      'foodbridge_donations_v2',
      JSON.stringify([validDonation, { id: 'corrupt_item', status: 'available' }])
    );
    const recoveredDonations = storageAdapter.getDonations();
    expect(recoveredDonations.some((d) => d.id === validDonation.id)).toBe(true);
    expect(recoveredDonations.some((d) => d.id === 'corrupt_item')).toBe(false);

    // Adding a second donation must preserve the first valid donation
    const secondDonation = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'bakery',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Safe Croissants',
      foodCategory: 'bakery_grains',
      description: 'Baked this morning',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 4,
      storageCondition: 'ambient',
      temperatureCelsius: 23,
      preparationTimestamp: new Date(Date.now() - 10 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 3 * 3600000).toISOString(),
    }).donation!;
    const afterAdd = storageAdapter.getDonations();
    expect(afterAdd.some((d) => d.id === validDonation.id)).toBe(true);
    expect(afterAdd.some((d) => d.id === secondDonation.id)).toBe(true);

    // Corrupting donations JSON does not wipe valid users
    localStorage.setItem('foodbridge_donations_v2', '{corrupt-json');
    expect(storageAdapter.getUsers().some((u) => u.email === 'safe@test.org')).toBe(true);

    // Production mode initialization (DEV=false, VITE_DEMO_MODE=false) seeds zero demo accounts or donations
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    storageAdapter.resetAll(false);
    expect(JSON.parse(localStorage.getItem('foodbridge_users_v2')!)).toEqual([]);
    expect(JSON.parse(localStorage.getItem('foodbridge_donations_v2')!)).toEqual([]);
    expect(JSON.parse(localStorage.getItem('foodbridge_demands_v2')!)).toEqual([]);
    expect(authService.signIn('chef.marcus@grandmeridian.com').success).toBe(false);
    expect(authService.signInWithDemoPersona('donor')).toBeNull();
  });
});
