import React from 'react';
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';

// Pin relative seed timestamps to local afternoon before module initialization so
// running tests near midnight does not split same-day/7d seed cohorts across weekdays.
vi.hoisted(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 14, 14, 0, 0));
});

import { renderToString } from 'react-dom/server';
import { WasteIntelligenceDashboard } from '../components/intelligence/WasteIntelligenceDashboard';
import { analyticsService } from '../services/analyticsService';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { volunteerService } from '../services/volunteerService';
import { demandRepository, donationRepository } from '../repositories';
import { storageAdapter } from '../services/storageAdapter';
import { NgoDemandRequest } from '../types';

describe('Phase 6: Role-Isolated Waste Insights, NGO Supply & Demand, and Analytics Accuracy', () => {
  afterAll(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('Enforces role and organization isolation in analyticsService and blocks public operational queries', () => {
    const publicScope = analyticsService.resolveAuthorizedFilter('public', null);
    expect(publicScope.authorized).toBe(false);

    const vol = authService.signInWithDemoPersona('volunteer')!;
    const volScope = analyticsService.resolveAuthorizedFilter('volunteer', vol);
    expect(volScope.authorized).toBe(false);

    const donor = authService.signInWithDemoPersona('donor')!;
    // Spoofed donorId must be overridden with signed-in donor's own id
    const donorScope = analyticsService.resolveAuthorizedFilter('donor', donor, {
      donorId: 'donor_city_univ_canteen',
      timeRange: '30d',
    });
    expect(donorScope.authorized).toBe(true);
    expect(donorScope.filter?.donorId).toBe(donor.id);

    const ngo = authService.signInWithDemoPersona('ngo')!;
    // Spoofed ngoId must be overridden with signed-in NGO's own id
    const ngoScope = analyticsService.resolveAuthorizedFilter('ngo', ngo, {
      ngoId: 'ngo_st_judes_pantry',
      timeRange: '30d',
    });
    expect(ngoScope.authorized).toBe(true);
    expect(ngoScope.filter?.ngoId).toBe(ngo.id);
  });

  it('Donor Waste Insights renders donor-only metrics, 30d default, recommendations without fake confidence %, and clean empty state for new donors', () => {
    const demoDonor = authService.signInWithDemoPersona('donor')!;
    const html = renderToString(
      <WasteIntelligenceDashboard
        currentUser={demoDonor}
        currentRole="donor"
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Waste Insights');
    expect(html).toContain('Understand your surplus and plan better.');
    expect(html).toContain('7 days');
    expect(html).toContain('30 days');
    expect(html).toContain('90 days');
    expect(html).toContain('All time');
    expect(html).toContain('Surplus Logged');
    expect(html).toContain('Food Redistributed');
    expect(html).toContain('Recovery Rate');
    expect(html).toContain('Surplus by Category');
    expect(html).toContain('Surplus by Weekday');
    expect(html).toContain('Demo Data');
    expect(html).toContain('Rule-based insight');
    expect(html).toContain('Measures donated surplus only, not total kitchen food waste.');

    // Removed clutter & unsupported claims
    expect(html).not.toContain('Perspective:');
    expect(html).not.toContain('Submit Shelter Demand Target');
    expect(html).not.toContain('88% confidence');
    expect(html).not.toContain('92% confidence');
    expect(html).not.toContain('95% confidence');
    expect(html).not.toContain('96% match');
    expect(html).not.toContain('15%–20%');
    expect(html).not.toContain('240 mins (Codex standard)');
    expect(html).not.toContain('automatically pre-routed');

    // Fresh donor sees clean empty state and zero leaked demo numbers
    const freshDonor = authService.register({
      fullName: 'Anita Sharma',
      email: 'anita@freshkitchen.org',
      phone: '+91 98100 11111',
      role: 'donor',
      organizationName: 'Fresh Harvest Kitchen',
      address: 'Powai, Mumbai',
      lat: 19.1197,
      lng: 72.905,
    }).user!;

    const emptyHtml = renderToString(
      <WasteIntelligenceDashboard
        currentUser={freshDonor}
        currentRole="donor"
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(emptyHtml).toContain('No surplus records in this period');
    expect(emptyHtml).not.toContain('Demo Data');
  });

  it('NGO Supply & Demand scopes data strictly to NGO organization, separates daily targets from historical receipts, and rejects cross-org mutations', () => {
    const hopeNgo = authService.signInWithDemoPersona('ngo')!;
    const ngoHtml = renderToString(
      <WasteIntelligenceDashboard
        currentUser={hopeNgo}
        currentRole="ngo"
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(ngoHtml).toContain('Supply &amp; Demand');
    expect(ngoHtml).toContain('Manage your kitchen&#x27;s food requirements.');
    expect(ngoHtml).toContain('Request Food');
    expect(ngoHtml).toContain('Food Requested');
    expect(ngoHtml).toContain('Food Received (24h)');
    expect(ngoHtml).toContain('Unmet Category Needs');
    expect(ngoHtml).toContain('Food Requirements');
    expect(ngoHtml).toContain('Historical Confirmed Receipts');
    expect(ngoHtml).toContain('Daily Targets vs. Last 24 Hours Confirmed Receipts');
    // Must NOT include St. Jude's dairy/bakery requests inside Hope Kitchen's view
    expect(ngoHtml).not.toContain("St. Jude's Food Pantry");
    expect(ngoHtml).not.toContain('Courier Fleet');

    // Seeded Hope Kitchen active daily requests: 65 + 45 + 50 = 160 kg/day
    const summary = analyticsService.getNgoSupplyAndDemand(hopeNgo.id);
    expect(summary.totalDemandKg).toBe(160);
    // Hope Kitchen's historical seeded deliveries were >24h ago (72h, 120h, 168h, 288h), so 24h received = 0 (not mismatched against 30d history!)
    expect(summary.totalReceivedKg).toBe(0);
    expect(summary.totalUnfulfilledKg).toBe(160);

    // Separate historical receipts over 30d preserves all 4 confirmed Hope Kitchen deliveries (55 + 44.2 + 22 + 35 = 156.2 kg)
    const history30d = analyticsService.getNgoHistoricalReceipts(hopeNgo.id, { timeRange: '30d' });
    expect(history30d.totalReceivedKg).toBe(156.2);
    expect(history30d.completedDeliveriesCount).toBe(4);

    // Fresh NGO has clean zero-demand state (no Infinity or NaN)
    const freshNgo = authService.register({
      fullName: 'Meera Nair',
      email: 'meera@newshelter.org',
      phone: '+91 98200 44444',
      role: 'ngo',
      organizationName: 'Sunrise Community Shelter',
      ngoRegistrationNumber: 'NGO-MH-2026-001',
      address: 'Andheri, Mumbai',
      lat: 19.1136,
      lng: 72.8697,
    }).user!;

    const freshSummary = analyticsService.getNgoSupplyAndDemand(freshNgo.id);
    expect(freshSummary.totalDemandKg).toBe(0);
    expect(freshSummary.totalReceivedKg).toBe(0);
    expect(freshSummary.totalUnfulfilledKg).toBe(0);
    expect(freshSummary.overallCoveragePct).toBeNull();
    freshSummary.metrics.forEach((m) => {
      expect(m.coverageRatioPct).toBeNull();
      expect(Number.isNaN(m.unfulfilledDemandKg)).toBe(false);
    });

    const freshNgoHtml = renderToString(
      <WasteIntelligenceDashboard
        currentUser={freshNgo}
        currentRole="ngo"
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(freshNgoHtml).toContain('No food requests posted yet');
    expect(freshNgoHtml).toContain('No active target');
    expect(freshNgoHtml).not.toContain('Infinity');
    expect(freshNgoHtml).not.toContain('NaN');
  });

  it('Enforces authorized NGO demand creation, update, and cancellation and rejects unauthorized roles', () => {
    const donor = authService.signInWithDemoPersona('donor')!;
    const hopeNgo = authService.signInWithDemoPersona('ngo')!;

    const unauthorizedCreate = demandRepository.createAuthorized(
      {
        id: 'dem_unauth_1',
        origin: 'user_created',
        ngoId: hopeNgo.id,
        ngoName: hopeNgo.organizationName!,
        category: 'prepared_meals',
        requestedDailyKg: 25,
        servingsTarget: 71,
        requiredByDate: new Date().toISOString(),
        urgency: 'high',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date().toISOString(),
      },
      { id: donor.id, role: 'donor' }
    );
    expect(unauthorizedCreate.success).toBe(false);

    const reqRecord: NgoDemandRequest = {
      id: `dem_${Date.now()}_auth`,
      origin: 'user_created',
      ngoId: hopeNgo.id,
      ngoName: hopeNgo.organizationName!,
      category: 'dairy_chilled',
      requestedDailyKg: 20,
      servingsTarget: 57,
      requiredByDate: new Date().toISOString(),
      urgency: 'high',
      status: 'active',
      fulfilledKg: 0,
      notes: 'Milk & yogurt for children',
      createdAt: new Date().toISOString(),
    };
    const created = demandRepository.createAuthorized(reqRecord, { id: hopeNgo.id, role: 'ngo' });
    expect(created.success).toBe(true);

    // Other NGO cannot edit or cancel Hope Kitchen's request
    const crossOrgEdit = demandRepository.updateAuthorized(
      reqRecord.id,
      { requestedDailyKg: 10 },
      { id: 'ngo_st_judes_pantry', role: 'ngo' }
    );
    expect(crossOrgEdit.success).toBe(false);

    // Owning NGO can edit and cancel; cancelled request drops from active demand
    const ownEdit = demandRepository.updateAuthorized(
      reqRecord.id,
      { requestedDailyKg: 30 },
      { id: hopeNgo.id, role: 'ngo' }
    );
    expect(ownEdit.success).toBe(true);
    expect(analyticsService.getNgoSupplyAndDemand(hopeNgo.id, { origin: 'user_created' }).totalDemandKg).toBe(30);

    const ownCancel = demandRepository.cancelAuthorized(reqRecord.id, { id: hopeNgo.id, role: 'ngo' });
    expect(ownCancel.success).toBe(true);
    expect(ownCancel.demand?.status).toBe('cancelled');
    expect(analyticsService.getNgoSupplyAndDemand(hopeNgo.id, { origin: 'user_created' }).totalDemandKg).toBe(0);
  });

  it('Calculates category-wise shortages without letting excess in one category offset shortages in another, and excludes pending/disputed/cancelled records from received', () => {
    const ngo = authService.register({
      fullName: 'Kiran Patel',
      email: 'kiran@pantry.org',
      phone: '+91 98200 55555',
      role: 'ngo',
      organizationName: 'Harbor Kitchen',
      ngoRegistrationNumber: 'NGO-MH-2026-009',
      address: 'Colaba, Mumbai',
      lat: 18.9067,
      lng: 72.8147,
    }).user!;

    const donor = authService.register({
      fullName: 'Chef Kabir',
      email: 'kabir@hotel.org',
      phone: '+91 98200 66666',
      role: 'donor',
      organizationName: 'Harbor Hotel',
      address: 'Colaba, Mumbai',
      lat: 18.91,
      lng: 72.82,
    }).user!;

    const vol = authService.signInWithDemoPersona('volunteer')!;

    // NGO requests 20 kg dairy_chilled AND 10 kg bakery_grains
    demandRepository.createAuthorized(
      {
        id: `dem_${Date.now()}_dairy`,
        origin: 'user_created',
        ngoId: ngo.id,
        ngoName: ngo.organizationName!,
        category: 'dairy_chilled',
        requestedDailyKg: 20,
        servingsTarget: 57,
        requiredByDate: new Date().toISOString(),
        urgency: 'high',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date().toISOString(),
      },
      { id: ngo.id, role: 'ngo' }
    );
    demandRepository.createAuthorized(
      {
        id: `dem_${Date.now()}_bakery`,
        origin: 'user_created',
        ngoId: ngo.id,
        ngoName: ngo.organizationName!,
        category: 'bakery_grains',
        requestedDailyKg: 10,
        servingsTarget: 29,
        requiredByDate: new Date().toISOString(),
        urgency: 'medium',
        status: 'active',
        fulfilledKg: 0,
        createdAt: new Date().toISOString(),
      },
      { id: ngo.id, role: 'ngo' }
    );

    // Deliver 25 kg bakery_grains (+15 kg excess over 10 kg target)
    const b1 = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'bakery',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Artisan Bread',
      foodCategory: 'bakery_grains',
      description: 'Fresh loaves',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 25,
      measuredKg: 25,
      storageCondition: 'ambient',
      preparationTimestamp: new Date(Date.now() - 30 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 3 * 3600000).toISOString(),
    }).donation!;
    donationService.confirmReservation(b1.id, {
      id: ngo.id,
      name: ngo.organizationName!,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(b1.id, { id: vol.id, name: vol.fullName, phone: vol.phone });
    volunteerService.confirmArrivalAtDonor(b1.id, vol.id, vol.fullName);
    volunteerService.confirmFoodPickup(b1.id, vol.id, vol.fullName, 25);
    volunteerService.confirmArrivalAtNgo(b1.id, vol.id, vol.fullName);
    volunteerService.confirmNgoReceipt(b1.id, ngo.id, ngo.organizationName!, {
      receivedKg: 25,
      receivingSupervisorName: 'Kiran Patel',
    });

    // Reserve 15 kg dairy_chilled (pending incoming — must NOT count as received!)
    const dPending = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'hotel',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Chilled Milk Cans',
      foodCategory: 'dairy_chilled',
      description: 'Pasteurized milk',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 15,
      storageCondition: 'refrigerated',
      temperatureCelsius: 4,
      preparationTimestamp: new Date(Date.now() - 30 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 3 * 3600000).toISOString(),
    }).donation!;
    donationService.confirmReservation(dPending.id, {
      id: ngo.id,
      name: ngo.organizationName!,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });

    // Disputed batch must NOT count as received or pending
    const dDisputed = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'hotel',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Spoiled Dairy',
      foodCategory: 'dairy_chilled',
      description: 'Curd',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 10,
      storageCondition: 'refrigerated',
      temperatureCelsius: 4,
      preparationTimestamp: new Date(Date.now() - 30 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 3 * 3600000).toISOString(),
    }).donation!;
    donationService.confirmReservation(dDisputed.id, {
      id: ngo.id,
      name: ngo.organizationName!,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(dDisputed.id, { id: vol.id, name: vol.fullName, phone: vol.phone });
    volunteerService.confirmArrivalAtDonor(dDisputed.id, vol.id, vol.fullName);
    volunteerService.confirmFoodPickup(dDisputed.id, vol.id, vol.fullName, 10, { pickupTempCelsius: 4 });
    volunteerService.reportDiscrepancy(dDisputed.id, vol.id, 'volunteer', vol.fullName, {
      issueType: 'safety_temp_breach',
      details: 'Chiller failure',
    });

    const res = analyticsService.getNgoSupplyAndDemand(ngo.id);
    const bakeryRow = res.metrics.find((m) => m.category === 'bakery_grains')!;
    const dairyRow = res.metrics.find((m) => m.category === 'dairy_chilled')!;

    expect(bakeryRow.receivedKg).toBe(25);
    expect(bakeryRow.unfulfilledDemandKg).toBe(0);
    expect(bakeryRow.excessReceivedKg).toBe(15);
    expect(bakeryRow.coverageRatioPct).toBe(100); // visually capped at 100%

    expect(dairyRow.receivedKg).toBe(0); // pending & disputed excluded
    expect(dairyRow.reservedKg).toBe(15); // only active non-disputed claim in pending incoming
    expect(dairyRow.unfulfilledDemandKg).toBe(20);

    // Category excess in bakery (+15kg) must NOT offset 20kg shortage in dairy
    expect(res.totalDemandKg).toBe(30);
    expect(res.totalReceivedKg).toBe(25);
    expect(res.totalUnfulfilledKg).toBe(20);
    expect(res.netAggregateDeficitKg).toBe(5);
  });

  it('Distinguishes single-day peak from recurring multi-date weekday surplus and requires >= 3 valid records before generating patterns', () => {
    const donor = authService.register({
      fullName: 'Chef Rohan',
      email: 'rohan@bistro.org',
      phone: '+91 98300 77777',
      role: 'donor',
      organizationName: 'Bistro Eight',
      address: 'Bandra, Mumbai',
      lat: 19.06,
      lng: 72.84,
    }).user!;

    // 2 valid + 1 cancelled_by_donor -> still only 2 valid records -> insufficient data!
    for (let i = 0; i < 3; i++) {
      const lot = donationService.createDonation({
        donorId: donor.id,
        donorName: donor.organizationName!,
        donorType: 'restaurant',
        donorAddress: donor.address,
        donorLat: donor.lat,
        donorLng: donor.lng,
        donorContactPhone: donor.phone,
        foodName: `Batch ${i}`,
        foodCategory: 'prepared_meals',
        description: 'Curry',
        dietaryTags: ['vegetarian'],
        donorEstimatedKg: 10,
        storageCondition: 'hot_held',
        temperatureCelsius: 68,
        preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
        isAllergenLabelled: true,
        isCleanPackaged: true,
        packagingCondition: 'food_grade_sealed',
        pickupWindowStart: new Date().toISOString(),
        pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
      }).donation!;
      if (i === 2) {
        donationService.cancelDonationByDonor(lot.id, donor.id, 'Cancelled', 'donor');
      }
    }

    const recsBelowMin = analyticsService.getBetterDecisionRecommendations({
      donorId: donor.id,
      timeRange: '30d',
    });
    expect(recsBelowMin).toHaveLength(1);
    expect(recsBelowMin[0].hasSufficientEvidence).toBe(false);

    // Add 1 more valid batch on the exact same date -> 3 valid records all on 1 single date!
    donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'restaurant',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Batch Same Day',
      foodCategory: 'prepared_meals',
      description: 'Curry',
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

    const recsSameDay = analyticsService.getBetterDecisionRecommendations({
      donorId: donor.id,
      timeRange: '30d',
    });
    expect(recsSameDay.some((r) => r.title.startsWith('Single-Day Peak on'))).toBe(true);
    expect(recsSameDay.some((r) => r.title.startsWith('Recurring '))).toBe(false);

    // Add a batch 7 days earlier (same weekday, second distinct date) + test 7d vs 30d filtering
    const lastWeekBatch = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'restaurant',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Last Week Batch',
      foodCategory: 'prepared_meals',
      description: 'Curry',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 15,
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    }).donation!;
    donationRepository.update(lastWeekBatch.id, {
      createdAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 3600000).toISOString(),
    });

    const kpis7d = analyticsService.getFoodWasteKpis({ donorId: donor.id, timeRange: '7d' });
    const kpis30d = analyticsService.getFoodWasteKpis({ donorId: donor.id, timeRange: '30d' });
    expect(kpis7d.totalSurplusRecordedKg).toBe(32); // 10 + 10 + 12 (excludes cancelled + 7d+1h batch)
    expect(kpis30d.totalSurplusRecordedKg).toBe(47); // includes the 15 kg batch from 7d ago

    const recs30d = analyticsService.getBetterDecisionRecommendations({
      donorId: donor.id,
      timeRange: '30d',
    });
    expect(recs30d.some((r) => r.title.includes('Recurring '))).toBe(true);
  });

  it('Public Waste Intelligence shows concise informational overview without private records or demand forms', () => {
    const publicHtml = renderToString(
      <WasteIntelligenceDashboard
        currentUser={null}
        currentRole="public"
        onNavigate={() => {}}
        onOpenAuth={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(publicHtml).toContain('Understand Surplus');
    expect(publicHtml).toContain('Plan Better');
    expect(publicHtml).toContain('Match Local Needs');
    expect(publicHtml).toContain('How Rule-Based Insights Work');
    expect(publicHtml).toContain('Get Started');
    expect(publicHtml).toContain('Example Illustration (Sample Pilot Data)');
    expect(publicHtml).toContain('3 valid (non-cancelled) listings');
    expect(publicHtml).toContain('2 listings');
    expect(publicHtml).toContain('2 separate calendar dates');
    expect(publicHtml).toContain('single-day peak');

    // Must not expose organization-private records, perspective switcher, or demand modal trigger
    expect(publicHtml).not.toContain('Grand Meridian Banquet');
    expect(publicHtml).not.toContain('Hope Community Kitchen');
    expect(publicHtml).not.toContain('Submit Shelter Demand Target');
    expect(publicHtml).not.toContain('Perspective:');
  });

  it('Renders exact fractional kg immediately without CountUp animation and balances Recommended Actions columns', () => {
    const demoDonor = authService.signInWithDemoPersona('donor')!;
    // Add a fractional 12.75 kg batch for demo donor so 2-decimal fractional precision is exercised
    donationService.createDonation({
      donorId: demoDonor.id,
      donorName: demoDonor.organizationName!,
      donorType: 'hotel',
      donorAddress: demoDonor.address,
      donorLat: demoDonor.lat,
      donorLng: demoDonor.lng,
      donorContactPhone: demoDonor.phone,
      foodName: 'Fractional Dal Batch',
      foodCategory: 'prepared_meals',
      description: 'Cooked dal',
      dietaryTags: ['vegetarian'],
      donorEstimatedKg: 12.75,
      measuredKg: 12.75,
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      preparationTimestamp: new Date(Date.now() - 30 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    });

    const donorHtml = renderToString(
      <WasteIntelligenceDashboard
        currentUser={demoDonor}
        currentRole="donor"
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    // 201.2 + 12.75 = 213.95 kg exact immediate display across summary cards, charts, and recommendations (no CountUp)
    expect(donorHtml).toContain('213.95 <span');
    expect(donorHtml).toContain('173.7 <span');
    expect(donorHtml).toContain('134.75 kg');
    expect(donorHtml).toContain('95.25 kg');
    expect(donorHtml).not.toContain('>0 <span');

    // Recommended Actions grid matches exact card count (2 cards -> md:grid-cols-2, no empty 3rd slot)
    const recsCount = analyticsService.getBetterDecisionRecommendations({
      donorId: demoDonor.id,
      timeRange: '30d',
    }).length;
    expect(recsCount).toBe(2);
    expect(donorHtml).toContain('md:grid-cols-2');
    expect(donorHtml).not.toContain('md:grid-cols-3');
  });
});
