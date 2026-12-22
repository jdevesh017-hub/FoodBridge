import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import { LayoutDashboard, Compass, Truck, History, ShieldCheck, Leaf } from 'lucide-react';
import { DashboardLayout } from '../components/common/DashboardLayout';
import { VolunteerDashboard } from '../components/volunteer/VolunteerDashboard';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { storageAdapter } from '../services/storageAdapter';
import { volunteerService } from '../services/volunteerService';
import { donationRepository } from '../repositories';
import { LifecycleManager } from '../services/lifecycleManager';
import { formatIndianDate, formatReceiptReference } from '../utils/receiptFormat';

describe('Phase 5 Redesigned Volunteer Portal', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('DashboardLayout renders Volunteer Portal sidebar items, Sign Out, and unverified status without marketing footer', () => {
    const html = renderToString(
      <DashboardLayout
        portalLabel="Volunteer Portal"
        role="volunteer"
        userName="Alex Rivera"
        verified={false}
        navItems={[
          { id: 'volunteer_dashboard', label: 'Overview', icon: LayoutDashboard },
          { id: 'volunteer_available', label: 'Find Deliveries', icon: Compass },
          { id: 'volunteer_active', label: 'My Deliveries', icon: Truck, badge: 1 },
          { id: 'volunteer_history', label: 'Delivery History', icon: History },
          { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
          { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
        ]}
        activeNavId="volunteer_dashboard"
        onSelectNav={() => {}}
        onLogoClick={() => {}}
        onSignOut={() => {}}
      >
        <div>Volunteer Content</div>
      </DashboardLayout>
    );

    expect(html).toContain('Volunteer Portal');
    expect(html).toContain('Pending Verification');
    expect(html).toContain('Overview');
    expect(html).toContain('Find Deliveries');
    expect(html).toContain('My Deliveries');
    expect(html).toContain('Delivery History');
    expect(html).toContain('Food Safety');
    expect(html).toContain('Our Impact');
    expect(html).toContain('Sign Out');
    expect(html).not.toContain('Privacy Policy');
  });

  it('Volunteer Overview displays 3 compact stats, demo distinction, active delivery summary, and removes legacy fleet clutter', () => {
    const demoVol = authService.signInWithDemoPersona('volunteer');
    expect(demoVol).not.toBeNull();
    const ngo = authService.signInWithDemoPersona('ngo')!;

    // Reserve & accept a curated_demo lot so active delivery & demo data breakdown are exercised
    const avail = donationService.getAvailableDonations()[0];
    expect(avail).toBeDefined();
    donationService.confirmReservation(avail.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(avail.id, {
      id: demoVol!.id,
      name: demoVol!.fullName,
      phone: demoVol!.phone,
      role: 'volunteer',
    });

    const html = renderToString(
      <VolunteerDashboard
        user={demoVol}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Welcome, Alex Rivera');
    expect(html).toContain('Service radius: 8 km');
    expect(html).toContain('Active Deliveries');
    expect(html).toContain('Completed Deliveries');
    expect(html).toContain('Food Delivered');
    expect(html).toContain('Demo Data');
    expect(html).toContain('Continue Delivery');
    expect(html).toContain('Current Delivery');
    expect(html).toContain('Nearby Available Deliveries');
    // Legacy fleet/zone clutter removed
    expect(html).not.toContain('Courier Fleet Profile');
    expect(html).not.toContain('Bandra-Kurla / Western Suburbs');
    expect(html).not.toContain('Electric Scooter');
    expect(html).not.toContain('Available Tasks');
  });

  it('Fresh volunteer account displays account-only copy, idle Find Deliveries CTA, and compact empty states', () => {
    const reg = authService.register({
      fullName: 'Rohan Mehta',
      email: 'rohan@volunteer.example',
      phone: '+91 98200 11223',
      role: 'volunteer',
      address: 'Dadar West, Mumbai',
      lat: 19.0178,
      lng: 72.8478,
      serviceRadiusKm: 10,
    });
    expect(reg.success).toBe(true);

    const overviewHtml = renderToString(
      <VolunteerDashboard
        user={reg.user!}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(overviewHtml).toContain('Welcome, Rohan Mehta');
    expect(overviewHtml).toContain('Service radius: 10 km');
    expect(overviewHtml).toContain('Find Deliveries');
    expect(overviewHtml).toContain("Showing your account&#x27;s deliveries.");
    expect(overviewHtml).not.toContain('Demo Data');

    const activeEmptyHtml = renderToString(
      <VolunteerDashboard
        user={reg.user!}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    );
    expect(activeEmptyHtml).toContain('No active deliveries');

    const historyEmptyHtml = renderToString(
      <VolunteerDashboard
        user={reg.user!}
        initialTab="history"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    );
    expect(historyEmptyHtml).toContain('No delivery history yet');
  });

  it('Find Deliveries shows straight-line distance distinction, handling info, View Details, Safety Audit, Accept Delivery, and mobile view toggle', () => {
    const demoVol = authService.signInWithDemoPersona('volunteer')!;
    const ngo = authService.signInWithDemoPersona('ngo')!;
    const available = donationService.getAvailableDonations()[0];
    expect(available).toBeDefined();
    donationService.confirmReservation(available.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });

    const html = renderToString(
      <VolunteerDashboard
        user={demoVol}
        initialTab="available"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Find Deliveries');
    expect(html).toContain('List View');
    expect(html).toContain('Map View');
    expect(html).toContain('straight-line');
    expect(html).toContain('View Details');
    expect(html).toContain('Safety Audit');
    expect(html).toContain('Accept Delivery');
    expect(html).not.toContain('Accept Assignment');
  });

  it('My Deliveries strictly maps actions by delivery lifecycle status and prohibits receipt bypass at awaiting_ngo_confirmation', () => {
    const regVol = authService.register({
      fullName: 'Sara Nair',
      email: 'sara@volunteer.example',
      phone: '+91 98111 22334',
      role: 'volunteer',
      address: 'Bandra, Mumbai',
      lat: 19.0607,
      lng: 72.8362,
      serviceRadiusKm: 15,
    }).user!;

    const ngo = authService.signInWithDemoPersona('ngo')!;
    const target = donationService.getAvailableDonations()[0];
    donationService.confirmReservation(target.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });

    // Stage 1: assigned
    const acc = volunteerService.acceptTask(target.id, {
      id: regVol.id,
      name: regVol.fullName,
      phone: regVol.phone,
      role: 'volunteer',
    });
    expect(acc.success).toBe(true);

    const assignedHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(assignedHtml).toContain('Confirm Arrival at Donor');
    expect(assignedHtml).toContain('Cancel Delivery');
    expect(assignedHtml).not.toContain('Verify &amp; Confirm Pickup');
    expect(assignedHtml).not.toContain('Report Failed Pickup');
    expect(assignedHtml).not.toContain('Report Issue');
    expect(assignedHtml).toContain('Demo · No live sharing');
    expect(assignedHtml).not.toContain('Start Sharing');

    // Stage 2: arrived_at_donor
    expect(volunteerService.confirmArrivalAtDonor(target.id, regVol.id, regVol.fullName).success).toBe(true);
    const atDonorHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(atDonorHtml).toContain('Verify &amp; Confirm Pickup');
    expect(atDonorHtml).toContain('Report Failed Pickup');
    expect(atDonorHtml).toContain('Cancel Delivery');

    // Stage 3: picked_up
    expect(volunteerService.confirmFoodPickup(target.id, regVol.id, regVol.fullName, 20, { pickupTempCelsius: 67 }).success).toBe(true);
    const pickedUpHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(pickedUpHtml).toContain('Confirm Arrival at NGO');
    expect(pickedUpHtml).toContain('Report Issue');
    expect(pickedUpHtml).not.toContain('Cancel Delivery');
    expect(pickedUpHtml).not.toContain('Report Failed Pickup');

    // Stage 4: awaiting_ngo_confirmation (no completion bypass!)
    expect(volunteerService.confirmArrivalAtNgo(target.id, regVol.id, regVol.fullName).success).toBe(true);
    const awaitingHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(awaitingHtml).toContain('Waiting for NGO Receipt Confirmation');
    expect(awaitingHtml).toContain('Report Issue');
    expect(awaitingHtml).not.toContain('Confirm Arrival at NGO');
    expect(awaitingHtml).not.toContain('Mark Delivered');
  });

  it('Delivery History shows clean table rows without raw don_ IDs and counts only verified delivered records', () => {
    const regVol = authService.register({
      fullName: 'Vikram Sethi',
      email: 'vikram@volunteer.example',
      phone: '+91 98222 33445',
      role: 'volunteer',
      address: 'Khar, Mumbai',
      lat: 19.07,
      lng: 72.835,
      serviceRadiusKm: 15,
    }).user!;

    const ngo = authService.signInWithDemoPersona('ngo')!;
    const avail = donationService.getAvailableDonations();
    expect(avail.length).toBeGreaterThanOrEqual(2);

    // Batch 1 -> failed pickup (must appear in history table, NOT counted as completed delivery)
    const d1 = avail[0];
    donationService.confirmReservation(d1.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(d1.id, { id: regVol.id, name: regVol.fullName, phone: regVol.phone });
    volunteerService.confirmArrivalAtDonor(d1.id, regVol.id, regVol.fullName);
    volunteerService.reportFailedPickup(d1.id, regVol.id, regVol.fullName, 'Donor kitchen closed');

    // Batch 2 -> verified delivered (counted as 1 completed delivery)
    const d2 = avail[1];
    donationService.confirmReservation(d2.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(d2.id, { id: regVol.id, name: regVol.fullName, phone: regVol.phone });
    volunteerService.confirmArrivalAtDonor(d2.id, regVol.id, regVol.fullName);
    volunteerService.confirmFoodPickup(d2.id, regVol.id, regVol.fullName, 14, { pickupTempCelsius: 67 });
    volunteerService.confirmArrivalAtNgo(d2.id, regVol.id, regVol.fullName);
    volunteerService.confirmNgoReceipt(d2.id, ngo.id, ngo.organizationName || ngo.fullName, {
      receivedKg: 14,
      receivingSupervisorName: 'Sister Teresa Roy',
    });

    const overviewHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    // 1 verified completed delivery and 14 kg Food Delivered (not counting failed pickup batch)
    expect(overviewHtml).toContain('14');
    expect(overviewHtml).toContain('Completed Deliveries');

    const historyHtml = renderToString(
      <VolunteerDashboard
        user={regVol}
        initialTab="history"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(historyHtml).toContain(d1.foodName.replace(/&/g, '&amp;'));
    expect(historyHtml).toContain(d2.foodName.replace(/&/g, '&amp;'));
    expect(historyHtml).toContain('View Details');
    expect(historyHtml).not.toContain(d1.id);
    expect(historyHtml).not.toContain(d2.id);
  });

  it('Active delivery view includes Get Directions links, Call Donor/NGO actions, Estimated Distance, and Calculated holding deadline', () => {
    const demoVol = authService.signInWithDemoPersona('volunteer')!;
    const ngo = authService.signInWithDemoPersona('ngo')!;
    const target = donationService.getAvailableDonations()[0];
    donationService.confirmReservation(target.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    volunteerService.acceptTask(target.id, {
      id: demoVol.id,
      name: demoVol.fullName,
      phone: demoVol.phone,
      role: 'volunteer',
    });

    const html = renderToString(
      <VolunteerDashboard
        user={demoVol}
        initialTab="active"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Get Directions');
    expect(html).toContain('https://www.google.com/maps/dir/?api=1&amp;destination=');
    expect(html).toContain('Call Donor');
    expect(html).toContain('Call NGO');
    expect(html).toContain('Estimated Distance');
    expect(html).toContain('Calculated holding deadline');
    expect(html).toContain('Demo · No live sharing');
    expect(html).not.toContain('Start Sharing');
  });

  it('Lifecycle regression: cancellation clears previous volunteer, prevents concurrent double acceptance, and blocks expired/unsafe/delivered/disputed reassignment', () => {
    const volA = authService.register({
      fullName: 'Volunteer One',
      email: 'v1@example.com',
      phone: '+91 98000 11111',
      role: 'volunteer',
      address: 'Central Mumbai',
      lat: 19.075,
      lng: 72.875,
      serviceRadiusKm: 12,
    }).user!;
    const volB = authService.register({
      fullName: 'Volunteer Two',
      email: 'v2@example.com',
      phone: '+91 98000 22222',
      role: 'volunteer',
      address: 'West Mumbai',
      lat: 19.065,
      lng: 72.855,
      serviceRadiusKm: 12,
    }).user!;

    const ngo = authService.signInWithDemoPersona('ngo')!;
    const available = donationService.getAvailableDonations();
    const target = available[0];

    donationService.confirmReservation(target.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });

    // 1. Volunteer A accepts -> Volunteer B cannot concurrently accept
    const accA = volunteerService.acceptTask(target.id, {
      id: volA.id,
      name: volA.fullName,
      phone: volA.phone,
    });
    expect(accA.success).toBe(true);
    const concurrentB = volunteerService.acceptTask(target.id, {
      id: volB.id,
      name: volB.fullName,
      phone: volB.phone,
    });
    expect(concurrentB.success).toBe(false);

    // 2. Volunteer A cancels -> previous assignment cleared -> eligible Volunteer B can accept
    const cancelRes = volunteerService.cancelAssignment(target.id, volA.id, volA.fullName, 'Traffic delay');
    expect(cancelRes.success).toBe(true);
    const cancelledRecord = donationRepository.findById(target.id)!;
    expect(cancelledRecord.status).toBe('volunteer_cancelled');
    expect(cancelledRecord.assignedVolunteerId).toBeUndefined();
    expect(cancelledRecord.assignedVolunteerName).toBeUndefined();

    const reassignB = volunteerService.acceptTask(target.id, {
      id: volB.id,
      name: volB.fullName,
      phone: volB.phone,
    });
    expect(reassignB.success).toBe(true);
    expect(reassignB.donation?.assignedVolunteerId).toBe(volB.id);

    // Volunteer A can no longer act on reassigned run
    const unauthorizedArrival = volunteerService.confirmArrivalAtDonor(target.id, volA.id, volA.fullName);
    expect(unauthorizedArrival.success).toBe(false);

    // 3. Pickup enforces safety temperature limits at service level
    volunteerService.confirmArrivalAtDonor(target.id, volB.id, volB.fullName);
    const unsafeTempPickup = volunteerService.confirmFoodPickup(target.id, volB.id, volB.fullName, 20, {
      pickupTempCelsius: 40, // below 65°C for hot_held
    });
    expect(unsafeTempPickup.success).toBe(false);
    expect(unsafeTempPickup.error).toContain('65°C');

    // Valid temp pickup succeeds, NGO receipt remains mandatory
    const validPickup = volunteerService.confirmFoodPickup(target.id, volB.id, volB.fullName, 20, {
      pickupTempCelsius: 68,
    });
    expect(validPickup.success).toBe(true);
    expect(LifecycleManager.validateTransition('picked_up', 'delivered').allowed).toBe(false);
    volunteerService.confirmArrivalAtNgo(target.id, volB.id, volB.fullName);
    volunteerService.confirmNgoReceipt(target.id, ngo.id, ngo.organizationName || ngo.fullName, {
      receivedKg: 20,
      receivingSupervisorName: 'Sister Teresa Roy',
    });

    // Delivered record cannot be accepted or reassigned again
    const acceptDelivered = volunteerService.acceptTask(target.id, {
      id: volA.id,
      name: volA.fullName,
      phone: volA.phone,
    });
    expect(acceptDelivered.success).toBe(false);

    // 4. Expired, unsafe, or disputed records in volunteer_cancelled / reserved cannot be reassigned
    const second = available[1];
    donationService.confirmReservation(second.id, {
      id: ngo.id,
      name: ngo.organizationName || ngo.fullName,
      address: ngo.address,
      lat: ngo.lat,
      lng: ngo.lng,
      role: 'ngo',
    });
    donationRepository.update(second.id, {
      status: 'volunteer_cancelled',
      assignedVolunteerId: undefined,
      safety: {
        ...second.safety,
        safeConsumeUntil: new Date(Date.now() - 60000).toISOString(),
      },
    });
    const expiredAccept = volunteerService.acceptTask(second.id, {
      id: volA.id,
      name: volA.fullName,
      phone: volA.phone,
    });
    expect(expiredAccept.success).toBe(false);
    expect(expiredAccept.error).toContain('expired');

    donationRepository.update(second.id, {
      safety: {
        ...second.safety,
        safeConsumeUntil: new Date(Date.now() + 3600000).toISOString(),
        assessmentOutcome: 'REJECTED',
        complianceStatus: 'rejected_unsafe',
      },
    });
    const unsafeAccept = volunteerService.acceptTask(second.id, {
      id: volA.id,
      name: volA.fullName,
      phone: volA.phone,
    });
    expect(unsafeAccept.success).toBe(false);
    expect(unsafeAccept.error).toContain('unsuitable');

    donationRepository.update(second.id, {
      status: 'disputed',
    });
    const disputedAccept = volunteerService.acceptTask(second.id, {
      id: volA.id,
      name: volA.fullName,
      phone: volA.phone,
    });
    expect(disputedAccept.success).toBe(false);
  });

  it('Receipt formatter produces Indian-friendly dates and readable references without mutating raw IDs', () => {
    expect(formatIndianDate('2026-12-13T10:30:00.000Z')).toMatch(/\d{2} Dec 2026/);
    expect(formatReceiptReference('rcpt_1797159425024_0zac2c')).toBe('FB-5024-0ZAC2C');
    expect(formatReceiptReference('rcpt_yesterday_001')).toBe('FB-YESTERDAY-001');
  });
});
