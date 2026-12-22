import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import fs from 'fs';
import path from 'path';
import { LayoutDashboard, Compass, Package, History, BarChart3, ShieldCheck, Leaf } from 'lucide-react';
import { DashboardLayout } from '../components/common/DashboardLayout';
import { NgoDashboard } from '../components/ngo/NgoDashboard';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { storageAdapter } from '../services/storageAdapter';
import { volunteerService } from '../services/volunteerService';

describe('Phase 4 Redesigned NGO Portal', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('DashboardLayout renders NGO Portal sidebar items, Sign Out, and unverified status without marketing footer', () => {
    const html = renderToString(
      <DashboardLayout
        portalLabel="NGO Portal"
        role="ngo"
        userName="Sister Teresa Roy"
        organizationName="Hope Community Kitchen & Shelter"
        verified={false}
        navItems={[
          { id: 'ngo_overview', label: 'Overview', icon: LayoutDashboard },
          { id: 'ngo_discover', label: 'Discover Food', icon: Compass },
          { id: 'ngo_reservations', label: 'My Claims', icon: Package, badge: 1 },
          { id: 'ngo_history', label: 'Food History', icon: History },
          { id: 'intelligence', label: 'Supply & Demand', icon: BarChart3, section: 'secondary' },
          { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
          { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
        ]}
        activeNavId="ngo_overview"
        onSelectNav={() => {}}
        onLogoClick={() => {}}
        onSignOut={() => {}}
      >
        <div>NGO Content</div>
      </DashboardLayout>
    );

    expect(html).toContain('NGO Portal');
    expect(html).toContain('Pending Verification');
    expect(html).toContain('Overview');
    expect(html).toContain('Discover Food');
    expect(html).toContain('My Claims');
    expect(html).toContain('Food History');
    expect(html).toContain('Supply &amp; Demand');
    expect(html).toContain('Food Safety');
    expect(html).toContain('Our Impact');
    expect(html).toContain('Sign Out');
    expect(html).not.toContain('Privacy Policy');
  });

  it('NGO Overview displays 3 compact stats, demo distinction, active claims, and max 3 nearby donations without clutter', () => {
    const demoNgo = authService.signInWithDemoPersona('ngo');
    expect(demoNgo).not.toBeNull();

    const html = renderToString(
      <NgoDashboard
        user={demoNgo}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Welcome, Sister Teresa Roy');
    expect(html).toContain('Hope Community Kitchen &amp; Shelter');
    expect(html).toContain('Discover Food');
    expect(html).toContain('Active Claims');
    expect(html).toContain('Incoming Deliveries');
    expect(html).toContain('Food Received');
    expect(html).toContain('Demo Data');
    expect(html).toContain('Active Claims Requiring Attention');
    expect(html).toContain('Nearby Available Donations');
    // Removed legacy clutter
    expect(html).not.toContain('Kitchen Facility Profile');
    expect(html).not.toContain('western Mumbai');
    expect(html).not.toContain('Accredited distribution center');
  });

  it('Fresh NGO account sees clean account-records copy and honest empty states', () => {
    const reg = authService.register({
      fullName: 'Meera Kapoor',
      organizationName: 'Dawn Shelter Collective',
      ngoRegistrationNumber: 'NGO-9910',
      email: 'meera@dawnshelter.org',
      phone: '+91 98111 22334',
      address: '8 Station Road, Pune',
      role: 'ngo',
      lat: 18.5204,
      lng: 73.8567,
    });
    expect(reg.success).toBe(true);

    const overviewHtml = renderToString(
      <NgoDashboard
        user={reg.user!}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(overviewHtml).toContain('Showing your account&#x27;s claims and deliveries.');

    const claimsHtml = renderToString(
      <NgoDashboard
        user={reg.user!}
        initialTab="reservations"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(claimsHtml).toContain('No active food claims');
    expect(claimsHtml).not.toContain('safely completed');
  });

  it('Discover Food shows 3 primary filters, More Filters toggle, Reset Filters, Request Food, View Details, and Reserve Food', () => {
    const demoNgo = authService.signInWithDemoPersona('ngo');
    const html = renderToString(
      <NgoDashboard
        user={demoNgo}
        initialTab="discover"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>Discover Food<');
    expect(html).toContain('Request Food');
    expect(html).toContain('All Food Categories');
    expect(html).toContain('All Dietary Requirements');
    for (const km of [5, 10, 25, 50]) expect(html).toContain('Within ' + km + ' km (straight-line)');
    expect(html).toContain('More Filters');
    expect(html).toContain('Reset Filters');
    expect(html).toContain('View Details');
    expect(html).toContain('Reserve Food');
    expect(html).toContain('straight-line');
  });

  it('My Claims shows status tabs and enforces lifecycle-permitted actions for Ready to Receive vs Awaiting Volunteer', () => {
    const demoNgo = authService.signInWithDemoPersona('ngo');
    expect(demoNgo).not.toBeNull();

    // Verify demo NGO already has a reserved item AND create an awaiting_ngo_confirmation item via Volunteer lifecycle
    const available = donationService.getAvailableDonations()[0];
    expect(available).toBeDefined();
    donationService.acquireReservationLock(available.id, demoNgo!.id, 'ngo');
    donationService.confirmReservation(available.id, {
      id: demoNgo!.id,
      name: demoNgo!.organizationName!,
      address: demoNgo!.address,
      lat: demoNgo!.lat!,
      lng: demoNgo!.lng!,
      role: 'ngo',
    });

    const vol = authService.signInWithDemoPersona('volunteer')!;
    volunteerService.acceptTask(available.id, {
      id: vol.id,
      name: vol.fullName,
      phone: vol.phone,
      role: 'volunteer',
    });
    volunteerService.confirmArrivalAtDonor(available.id, vol.id, vol.fullName);
    volunteerService.confirmFoodPickup(available.id, vol.id, vol.fullName, 27, { pickupTempCelsius: 67 });
    volunteerService.confirmArrivalAtNgo(available.id, vol.id, vol.fullName);

    const claimsHtml = renderToString(
      <NgoDashboard
        user={demoNgo}
        initialTab="reservations"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(claimsHtml).toContain('>My Claims<');
    expect(claimsHtml).toContain('All Active');
    expect(claimsHtml).toContain('Awaiting Volunteer');
    expect(claimsHtml).toContain('In Transit');
    expect(claimsHtml).toContain('Ready to Receive (1)');
    expect(claimsHtml).toContain('Confirm Food Received');
    expect(claimsHtml).toContain('Report Issue');
    expect(claimsHtml).toContain('Delivery Progress');
  });

  it('My Claims renders individual status labels (assigned, arrived_at_donor, picked_up) and hides Confirm Food Received on disputed claims', () => {
    const demoNgo = authService.signInWithDemoPersona('ngo')!;
    const vol = authService.signInWithDemoPersona('volunteer')!;

    // Reserve first available -> move to assigned -> check COURIER ASSIGNED
    const lot = donationService.getAvailableDonations()[0];
    donationService.acquireReservationLock(lot.id, demoNgo.id, 'ngo');
    donationService.confirmReservation(lot.id, {
      id: demoNgo.id,
      name: demoNgo.organizationName!,
      address: demoNgo.address,
      lat: demoNgo.lat!,
      lng: demoNgo.lng!,
      role: 'ngo',
    });
    volunteerService.acceptTask(lot.id, { id: vol.id, name: vol.fullName, phone: vol.phone, role: 'volunteer' });

    let html = renderToString(
      <NgoDashboard user={demoNgo} initialTab="reservations" onViewSafetyAudit={() => {}} onShowToast={() => {}} onNavigate={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('COURIER ASSIGNED');
    expect(html).not.toContain('Confirm Food Received');

    // Move to arrived_at_donor -> AT DONOR
    volunteerService.confirmArrivalAtDonor(lot.id, vol.id, vol.fullName);
    html = renderToString(
      <NgoDashboard user={demoNgo} initialTab="reservations" onViewSafetyAudit={() => {}} onShowToast={() => {}} onNavigate={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('AT DONOR');

    // Move to picked_up -> PICKED UP, then report discrepancy -> disputed -> Confirm Food Received must NOT render
    volunteerService.confirmFoodPickup(lot.id, vol.id, vol.fullName, 25, { pickupTempCelsius: 67 });
    html = renderToString(
      <NgoDashboard user={demoNgo} initialTab="reservations" onViewSafetyAudit={() => {}} onShowToast={() => {}} onNavigate={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(html).toContain('PICKED UP');

    volunteerService.reportDiscrepancy(lot.id, demoNgo.id, 'ngo', demoNgo.fullName, {
      issueType: 'damaged_food',
      details: 'Seal broken during transport',
    });
    const disputedHtml = renderToString(
      <NgoDashboard user={demoNgo} initialTab="reservations" onViewSafetyAudit={() => {}} onShowToast={() => {}} onNavigate={() => {}} />
    ).replace(/<!-- -->/g, '');
    expect(disputedHtml).toContain('DISPUTED');
    expect(disputedHtml).not.toContain('Confirm Food Received');

    // Service/repository level must also reject confirmNgoReceipt on disputed claims
    const bypassRes = volunteerService.confirmNgoReceipt(lot.id, demoNgo.id, demoNgo.organizationName!, {
      receivedKg: 25,
      receivingSupervisorName: 'Sister Teresa Roy',
    });
    expect(bypassRes.success).toBe(false);
    expect(bypassRes.error).toContain('unresolved');
  });

  it('Food History renders table + mobile list without exposing raw internal don_ identifiers', () => {
    const demoNgo = authService.signInWithDemoPersona('ngo');
    const html = renderToString(
      <NgoDashboard
        user={demoNgo}
        initialTab="history"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>Food History<');
    expect(html).toContain('Date Received');
    expect(html).toContain('View Details');
    expect(html).not.toMatch(/\bdon_[a-zA-Z0-9_]+\b/);
  });

  it('LeafletMap and DeliveryRouteMap safeguard unmount transitions against _onZoomTransitionEnd errors', () => {
    const rootDir = path.resolve(__dirname, '../../');
    const leafletSrc = fs.readFileSync(path.join(rootDir, 'src/components/map/LeafletMap.tsx'), 'utf-8');
    const routeSrc = fs.readFileSync(path.join(rootDir, 'src/components/delivery/DeliveryRouteMap.tsx'), 'utf-8');

    const shared = fs.readFileSync(path.join(rootDir, 'src/components/map/useCartoMap.tsx'), 'utf-8');
    expect(leafletSrc).toContain('useCartoMap()');
    expect(routeSrc).toContain('useCartoMap()');
    expect(shared).toContain('zoomAnimation: false');
    expect(shared).toContain('map.stop()');
    expect(shared).toContain('map.remove()');
    expect(shared).toContain('tileerror');
  });
});
