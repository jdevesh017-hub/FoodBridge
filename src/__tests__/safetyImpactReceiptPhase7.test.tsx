import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { FoodSafetyPage } from '../components/safety/FoodSafetyPage';
import { ImpactView } from '../components/impact/ImpactView';
import { DeliveryReceiptModal } from '../components/common/DeliveryReceiptModal';
import { DonorDashboard } from '../components/donor/DonorDashboard';
import { NgoDashboard } from '../components/ngo/NgoDashboard';
import { VolunteerDashboard } from '../components/volunteer/VolunteerDashboard';
import { DOCUMENTED_SAFETY_THRESHOLDS } from '../services/fssaiSafetyRules';
import {
  CO2E_ILLUSTRATIVE_FACTOR,
  MEAL_PORTION_KG,
  estimateCo2eFromKg,
  estimateMealsFromKg,
  impactService,
} from '../services/impactService';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { volunteerService } from '../services/volunteerService';
import { deliveryRepository, donationRepository, userRepository } from '../repositories';
import { formatKg } from '../services/analyticsService';
import { storageAdapter } from '../services/storageAdapter';
import { buildDeliveryReceiptView, canIssueDeliveryReceipt } from '../utils/receiptFormat';

describe('Phase 7: Food Safety, Our Impact, and Shared Food Delivery Receipts', () => {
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
    storageAdapter.resetDemoData();
  });

  it('FoodSafetyPage displays simplified pillars, engine-derived limits with regulatory/prototype distinction, and orders user role first', () => {
    const publicHtml = renderToString(<FoodSafetyPage currentRole="public" />).replace(
      /<!-- -->/g,
      ''
    );
    expect(publicHtml).toContain('Food Safety');
    expect(publicHtml).toContain('Safe Food Temperature');
    expect(publicHtml).toContain('Safe Storage Time');
    expect(publicHtml).toContain('Ingredients &amp; Allergens');
    expect(publicHtml).toContain('Food Safety Limits');
    expect(publicHtml).toContain('Regulatory Reference');
    expect(publicHtml).toContain('FoodBridge Prototype Rule');
    expect(publicHtml).toContain(`${DOCUMENTED_SAFETY_THRESHOLDS.minHotHoldingTempC.value} °C`);
    expect(publicHtml).toContain(`${DOCUMENTED_SAFETY_THRESHOLDS.maxColdHoldingTempC.value} °C`);
    expect(publicHtml).toContain(`${DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC.value} °C`);
    expect(publicHtml).toContain(`${DOCUMENTED_SAFETY_THRESHOLDS.maxAmbientTempC.value} °C`);
    expect(publicHtml).toContain('Regulatory &amp; Reference Sources');
    expect(publicHtml).toContain('aria-expanded="false"');
    expect(publicHtml).not.toContain('We mandate physical probe thermometry');

    // Role ordering: NGO signed in puts NGOs first
    const ngoHtml = renderToString(<FoodSafetyPage currentRole="ngo" />).replace(/<!-- -->/g, '');
    const ngoPos = ngoHtml.indexOf('>NGOs<');
    const donorPos = ngoHtml.indexOf('>Donors<');
    expect(ngoPos).toBeGreaterThan(-1);
    expect(ngoPos).toBeLessThan(donorPos);
    expect(ngoHtml).toContain('Your Role');

    // Role ordering: Volunteer signed in puts Volunteers first
    const volHtml = renderToString(<FoodSafetyPage currentRole="volunteer" />).replace(
      /<!-- -->/g,
      ''
    );
    const volPos = volHtml.indexOf('>Volunteers<');
    const volDonorPos = volHtml.indexOf('>Donors<');
    expect(volPos).toBeGreaterThan(-1);
    expect(volPos).toBeLessThan(volDonorPos);
  });

  it('ImpactView renders 4 honest metrics, renames participants, collapses methodology, and omits unsupported claims', () => {
    const publicHtml = renderToString(<ImpactView currentRole="public" />).replace(
      /<!-- -->/g,
      ''
    );
    expect(publicHtml).toContain('Our Impact');
    expect(publicHtml).toContain('Food Saved (kg)');
    expect(publicHtml).toContain('Estimated Meals');
    expect(publicHtml).toContain('Estimated CO₂e Avoided (kg)');
    expect(publicHtml).toContain('Completed Deliveries');
    expect(publicHtml).toContain('Food Donors');
    expect(publicHtml).toContain('NGO Partners');
    expect(publicHtml).toContain('Volunteers');
    expect(publicHtml).toContain('How we calculate impact');
    expect(publicHtml).toContain('Demo Data');
    expect(publicHtml).toContain('Live Records (0)');
    expect(publicHtml).not.toContain('Zero reported spoilage');
    expect(publicHtml).not.toContain('immutable record');
    expect(publicHtml).not.toContain('Equipped with insulated thermal containers');
    expect(publicHtml).not.toContain('Your Account Contribution');
  });

  it('Separates authenticated account contribution from platform totals and updates cleanly across Donor -> NGO -> Volunteer lifecycle without double counting', () => {
    const regDonor = authService.register({
      fullName: 'Live Phase7 Donor',
      email: 'p7donor@example.com',
      role: 'donor',
      organizationName: 'Phase7 Test Kitchen',
      organizationType: 'restaurant',
      phone: '+91 90000 11111',
      address: '10 Test Street',
      lat: 19.076,
      lng: 72.8777,
    });
    const regNgo = authService.register({
      fullName: 'Live Phase7 NGO',
      email: 'p7ngo@example.com',
      role: 'ngo',
      organizationName: 'Phase7 Community Kitchen',
      ngoRegistrationNumber: 'NGO-P7-001',
      phone: '+91 90000 22222',
      address: '20 Shelter Road',
      lat: 19.078,
      lng: 72.879,
    });
    const regVol = authService.register({
      fullName: 'Live Phase7 Driver',
      email: 'p7vol@example.com',
      role: 'volunteer',
      phone: '+91 90000 33333',
      address: '15 Hub Lane',
      lat: 19.077,
      lng: 72.878,
      serviceRadiusKm: 10,
    });

    const donor = regDonor.user!;
    const ngo = regNgo.user!;
    const vol = regVol.user!;

    // Zero completed deliveries initially for fresh accounts
    const initialAccount = impactService.getAccountContributionSummary(donor)!;
    expect(initialAccount.completedDeliveriesCount).toBe(0);
    expect(initialAccount.totalKg).toBe(0);

    // 1. Donor posts 21 kg meal batch
    const created = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'restaurant',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Phase 7 Chickpea Curry & Rice',
      foodCategory: 'prepared_meals',
      description: 'Cooked curry and rice, dairy-free.',
      dietaryTags: ['vegan'],
      donorEstimatedKg: 21,
      measuredKg: 21,
      storageCondition: 'hot_held',
      temperatureCelsius: 68,
      preparationTimestamp: new Date(Date.now() - 20 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    });
    expect(created.success).toBe(true);
    const donation = created.donation!;

    // Also create a cancelled donation & an unconfirmed disputed donation to ensure exclusion
    const cancelled = donationService.createDonation({
      donorId: donor.id,
      donorName: donor.organizationName!,
      donorType: 'restaurant',
      donorAddress: donor.address,
      donorLat: donor.lat,
      donorLng: donor.lng,
      donorContactPhone: donor.phone,
      foodName: 'Cancelled Soup Batch',
      foodCategory: 'prepared_meals',
      description: 'Should not count',
      dietaryTags: [],
      donorEstimatedKg: 50,
      storageCondition: 'hot_held',
      temperatureCelsius: 67,
      preparationTimestamp: new Date(Date.now() - 15 * 60000).toISOString(),
      isAllergenLabelled: true,
      isCleanPackaged: true,
      packagingCondition: 'food_grade_sealed',
      pickupWindowStart: new Date().toISOString(),
      pickupWindowEnd: new Date(Date.now() + 2 * 3600000).toISOString(),
    }).donation!;
    donationService.cancelDonationByDonor(cancelled.id, donor.id, 'No longer surplus', 'donor');

    // Pending/in-progress donation must NOT count before NGO confirmation
    const lockRes = donationService.acquireReservationLock(donation.id, ngo.id, 'ngo', 90);
    expect(lockRes.success).toBe(true);
    const resRes = donationService.confirmReservation(donation.id, {
      id: ngo.id,
      name: ngo.organizationName!,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    expect(resRes.success).toBe(true);
    expect(impactService.getUserSessionVerifiedImpact().completedRescuesCount).toBe(0);
    expect(canIssueDeliveryReceipt(donationRepository.findById(donation.id))).toBe(false);

    // Volunteer accepts, arrives, picks up (with 67°C reading), and arrives at NGO
    expect(
      volunteerService.acceptTask(donation.id, { id: vol.id, name: vol.fullName, phone: vol.phone }).success
    ).toBe(true);
    expect(volunteerService.confirmArrivalAtDonor(donation.id, vol.id, vol.fullName).success).toBe(true);
    expect(
      volunteerService.confirmFoodPickup(donation.id, vol.id, vol.fullName, 21, {
        pickupTempCelsius: 67,
      }).success
    ).toBe(true);
    expect(volunteerService.confirmArrivalAtNgo(donation.id, vol.id, vol.fullName).success).toBe(true);

    // Still awaiting NGO confirmation -> zero completed impact, no receipt
    expect(impactService.getUserSessionVerifiedImpact().completedRescuesCount).toBe(0);
    expect(buildDeliveryReceiptView(donationRepository.findById(donation.id))).toBeNull();

    // NGO confirms receipt with 20.3 kg final received weight
    const confirmRes = volunteerService.confirmNgoReceipt(donation.id, ngo.id, ngo.organizationName!, {
      receivedKg: 20.3,
      receivingSupervisorName: ngo.fullName,
      notes: 'Intact seals on arrival',
    });
    expect(confirmRes.success).toBe(true);

    // Check unified platform + account impact metrics
    const liveImpact = impactService.getUserSessionVerifiedImpact();
    expect(liveImpact.completedRescuesCount).toBe(1);
    expect(liveImpact.totalSurplusKgDiverted).toBe(20.3);
    expect(liveImpact.totalMealsRedistributed).toBe(estimateMealsFromKg(20.3));
    expect(liveImpact.totalMealsRedistributed).toBe(Math.round(20.3 / MEAL_PORTION_KG));
    expect(liveImpact.co2EquivalentPreventedKg).toBe(estimateCo2eFromKg(20.3));
    expect(liveImpact.co2EquivalentPreventedKg).toBe(
      Math.round(20.3 * CO2E_ILLUSTRATIVE_FACTOR * 100) / 100
    );
    expect(liveImpact.participatingDonorsCount).toBe(1);
    expect(liveImpact.participatingNgosCount).toBe(1);
    expect(liveImpact.activeVolunteersCount).toBe(1);

    const donorContrib = impactService.getAccountContributionSummary(donor)!;
    const ngoContrib = impactService.getAccountContributionSummary(ngo)!;
    const volContrib = impactService.getAccountContributionSummary(vol)!;
    expect(donorContrib.totalKg).toBe(20.3);
    expect(ngoContrib.totalKg).toBe(20.3);
    expect(volContrib.totalKg).toBe(20.3);

    // Duplicate delivery confirmation / duplicate record protection
    const deliveredRecord = donationRepository.findById(donation.id)!;
    const dupConfirm = deliveryRepository.confirmReceipt(donation.id, ngo.id, ngo.organizationName!, {
      receivedKg: 20.3,
      receivingSupervisorName: ngo.fullName,
    });
    expect(dupConfirm.success).toBe(false);

    // Shared Food Delivery Receipt validation: consistent across portals, readable ref, no raw rcpt_ or private phone
    const receiptView = buildDeliveryReceiptView(deliveredRecord)!;
    expect(receiptView).not.toBeNull();
    expect(receiptView.receiptRef).toMatch(/^FB-/);
    expect(receiptView.receiptRef).not.toContain('rcpt_');
    expect(receiptView.deliveredKg).toBe(20.3);
    expect(receiptView.isDemoData).toBe(false);

    const modalHtml = renderToString(
      <DeliveryReceiptModal donation={deliveredRecord} onClose={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(modalHtml).toContain('Food Delivery Receipt');
    expect(modalHtml).toContain('NGO Confirmed');
    expect(modalHtml).toContain('Print / Save as PDF');
    expect(modalHtml).toContain(receiptView.receiptRef);
    expect(modalHtml).not.toContain('rcpt_');
    expect(modalHtml).not.toContain('+91 90000');

    // Disputed record never yields a receipt
    const disputedVersion = {
      ...deliveredRecord,
      status: 'disputed' as const,
      discrepancyReport: {
        reportedAt: new Date().toISOString(),
        reportedByRole: 'ngo' as const,
        reporterName: ngo.fullName,
        issueType: 'quantity_mismatch' as const,
        details: 'Shortweight dispute',
      },
    };
    expect(canIssueDeliveryReceipt(disputedVersion)).toBe(false);
    expect(buildDeliveryReceiptView(disputedVersion)).toBeNull();

    // Authenticated ImpactView renders account contribution block
    const authImpactHtml = renderToString(
      <ImpactView currentUser={donor} currentRole="donor" />
    ).replace(/<!-- -->/g, '');
    expect(authImpactHtml).toContain('Your Account Contribution');
    expect(authImpactHtml).toContain('Phase7 Test Kitchen');
  });

  it('Labels receipts originating from demonstration data clearly and handles demo completed deliveries', () => {
    const demoDelivered = donationRepository
      .findAll()
      .find((d) => d.origin === 'curated_demo' && d.status === 'delivered')!;
    expect(demoDelivered).toBeDefined();
    expect(canIssueDeliveryReceipt(demoDelivered)).toBe(true);

    const modalHtml = renderToString(
      <DeliveryReceiptModal donation={demoDelivered} onClose={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(modalHtml).toContain('Food Delivery Receipt');
    expect(modalHtml).toContain('Demo Data');
    expect(modalHtml).toContain('FoodBridge');
    expect(modalHtml).toContain('uncheck Headers and footers');
    expect(modalHtml).not.toContain('+91 98201');
  });

  it('Standardizes previously stored 27.5 kg receipt CO2e to 68.75 kg without mutating stored receiptId, removes CountUp from dashboards, and verifies honest citations', () => {
    const baseDemo = donationRepository
      .findAll()
      .find((d) => d.origin === 'curated_demo' && d.status === 'delivered')!;

    // Simulate a legacy stored 27.5 kg record that had 1-decimal co2PreventedKg: 68.8
    const legacyStored275 = {
      ...baseDemo,
      quantity: { ...baseDemo.quantity, deliveredKg: 27.5 },
      impactReceipt: {
        receiptId: 'rcpt_1797159425024_legacy1',
        donationId: baseDemo.id,
        deliveredAt: baseDemo.updatedAt,
        donorName: baseDemo.donorName,
        ngoName: baseDemo.reservedByNgoName || 'NGO',
        volunteerName: baseDemo.assignedVolunteerName || 'Volunteer',
        foodName: baseDemo.foodName,
        donorEstimatedKg: 27.5,
        pickupConfirmedKg: 27.5,
        deliveredKg: 27.5,
        mealsProvided: 79,
        co2PreventedKg: 68.8,
        fssaiRuleCitation: baseDemo.safety.fssaiRuleCitation,
      },
    };

    const view = buildDeliveryReceiptView(legacyStored275)!;
    expect(view.deliveredKg).toBe(27.5);
    expect(view.estimatedCo2eKg).toBe(68.75);
    expect(view.internalReceiptId).toBe('rcpt_1797159425024_legacy1');
    expect(view.receiptRef).toBe('FB-5024-LEGACY1');
    expect(legacyStored275.impactReceipt.co2PreventedKg).toBe(68.8);

    const legacyModalHtml = renderToString(
      <DeliveryReceiptModal donation={legacyStored275} onClose={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(legacyModalHtml).toContain('68.75 kg');
    expect(legacyModalHtml).toContain('illustrative');

    // Operational dashboard statistics display decimal weights immediately (no CountUp 0 initial render)
    const demoDonor = authService.signInWithDemoPersona('donor')!;
    const donorDashHtml = renderToString(
      <DonorDashboard
        user={demoDonor}
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(donorDashHtml).toContain('173.7 <span');

    const demoNgo = authService.signInWithDemoPersona('ngo')!;
    const ngoDashHtml = renderToString(
      <NgoDashboard
        user={demoNgo}
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(ngoDashHtml).toContain('156.2 <span');

    const demoVol = userRepository.findById('volunteer_priya')!;
    const volExpectedKg = impactService.getAccountContributionSummary(demoVol)!.totalKg;
    expect(volExpectedKg).toBeGreaterThan(0);
    const volDashHtml = renderToString(
      <VolunteerDashboard
        user={demoVol}
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(volDashHtml).toContain(`${formatKg(volExpectedKg)} <span`);

    // Verify inaccurate CAC/GL 20-1995 and continuous-chain claims are gone from Food Safety
    const safetyHtml = renderToString(<FoodSafetyPage currentRole="public" />).replace(/<!-- -->/g, '');
    expect(safetyHtml).not.toContain('CAC/GL 20-1995');
    expect(safetyHtml).not.toContain('continuously chilled');
    expect(DOCUMENTED_SAFETY_THRESHOLDS.maxFrozenTempC.sourceDoc).toContain('CXC 39-1993');
    expect(DOCUMENTED_SAFETY_THRESHOLDS.maxRefrigeratedCookedHours.verificationStatus).toBe(
      'operational_recommended_guideline'
    );
  });
});
