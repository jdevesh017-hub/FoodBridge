import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import { LayoutDashboard, Package, History, BarChart3, ShieldCheck, Leaf } from 'lucide-react';
import { DashboardLayout } from '../components/common/DashboardLayout';
import { DonorDashboard } from '../components/donor/DonorDashboard';
import { DonorDonationForm } from '../components/donor/DonorDonationForm';
import { authService } from '../services/authService';
import { donationService } from '../services/donationService';
import { storageAdapter } from '../services/storageAdapter';

describe('Phase 3 Shared Dashboard Layout & Redesigned Donor Workspace', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('DashboardLayout renders compact header, sidebar navigation items, and Sign Out without marketing footer', () => {
    const html = renderToString(
      <DashboardLayout
        portalLabel="Donor Portal"
        role="donor"
        userName="Chef Marcus Vance"
        organizationName="Grand Meridian Banquet & Hotel"
        verified={true}
        navItems={[
          { id: 'donor_dashboard', label: 'Overview', icon: LayoutDashboard, badge: 1 },
          { id: 'donor_donations', label: 'My Donations', icon: Package },
          { id: 'donor_history', label: 'Donation History', icon: History },
          { id: 'intelligence', label: 'Waste Insights', icon: BarChart3, section: 'secondary' },
          { id: 'safety', label: 'Food Safety', icon: ShieldCheck, section: 'secondary' },
          { id: 'impact', label: 'Our Impact', icon: Leaf, section: 'secondary' },
        ]}
        activeNavId="donor_dashboard"
        onSelectNav={() => {}}
        onLogoClick={() => {}}
        onSignOut={() => {}}
      >
        <div>Workspace Content</div>
      </DashboardLayout>
    );

    expect(html).toContain('FoodBridge');
    expect(html).toContain('Donor Portal');
    expect(html).toContain('Chef Marcus Vance');
    expect(html).toContain('Grand Meridian Banquet &amp; Hotel');
    expect(html).toContain('Overview');
    expect(html).toContain('My Donations');
    expect(html).toContain('Donation History');
    expect(html).toContain('Waste Insights');
    expect(html).toContain('Food Safety');
    expect(html).toContain('Our Impact');
    expect(html).toContain('Sign Out');
    expect(html).toContain('w-52');
    expect(html).not.toContain('Privacy Policy');
  });

  it('DonorDashboard Overview shows 3 accurate statistics, demo distinction, active list, and max 3 recent completed without promo/fake compliance cards', () => {
    const demoDonor = authService.signInWithDemoPersona('donor');
    expect(demoDonor).not.toBeNull();

    const html = renderToString(
      <DonorDashboard
        user={demoDonor}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Welcome, Chef Marcus Vance');
    expect(html).toContain('Grand Meridian Banquet &amp; Hotel');
    expect(html).toContain('Donate Food');
    expect(html).toContain('Active Donations');
    expect(html).toContain('Pending Pickups');
    expect(html).toContain('Food Saved');
    expect(html).toContain('Demo Data');
    expect(html).toContain('Recent Completed Donations');
    expect(html).toContain('View Details');
    // Removed clutter
    expect(html).not.toContain('100% Validated');
    expect(html).not.toContain('Surplus by Category');
    expect(html).not.toContain('Prevent surplus before it leaves');
  });

  it('DonorDashboard My Donations shows clean heading, status filters, View Details, and overflow menu', () => {
    const demoDonor = authService.signInWithDemoPersona('donor');
    const html = renderToString(
      <DonorDashboard
        user={demoDonor}
        initialTab="donations"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>My Donations<');
    expect(html).not.toContain('Welcome, Chef Marcus Vance');
    expect(html).toContain('Donate Food');
    expect(html).toContain('All Active');
    expect(html).toContain('View Details');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('Pickup by');
  });

  it('DonorDashboard Donation History shows clean heading, filters, completion date, and View Details', () => {
    const demoDonor = authService.signInWithDemoPersona('donor');
    const html = renderToString(
      <DonorDashboard
        user={demoDonor}
        initialTab="history"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>Donation History<');
    expect(html).toContain('All History');
    expect(html).toContain('Delivered');
    expect(html).toContain('Cancelled');
    expect(html).toContain('Completion Date');
    expect(html).toContain('View Details');
  });

  it('Fresh donor account shows clean non-duplicate empty states and neutral account-records message', () => {
    const regResult = authService.register({
      fullName: 'Priya Nair',
      organizationName: 'Saffron Community Kitchen',
      organizationType: 'hotel',
      email: 'priya@saffron.org',
      phone: '+91 98000 11223',
      address: '12 MG Road, Pune',
      role: 'donor',
      lat: 18.5204,
      lng: 73.8567,
    });
    expect(regResult.success).toBe(true);

    const overviewHtml = renderToString(
      <DonorDashboard
        user={regResult.user!}
        initialTab="overview"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(overviewHtml).toContain('Showing your account&#x27;s donations.');
    expect(overviewHtml.match(/>Donate Food</g)?.length).toBe(1);

    const layoutUnverifiedHtml = renderToString(
      <DashboardLayout
        portalLabel="Donor Portal"
        role="donor"
        userName="Priya Nair"
        organizationName="Saffron Community Kitchen"
        verified={false}
        navItems={[{ id: 'donor_dashboard', label: 'Overview', icon: LayoutDashboard }]}
        activeNavId="donor_dashboard"
        onSelectNav={() => {}}
        onLogoClick={() => {}}
        onSignOut={() => {}}
      >
        <div>Content</div>
      </DashboardLayout>
    );
    expect(layoutUnverifiedHtml).toContain('Pending Verification');

    const donationsHtml = renderToString(
      <DonorDashboard
        user={regResult.user!}
        initialTab="donations"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(donationsHtml).toContain('No active donations');
    expect(donationsHtml.match(/Donate Food/g)?.length).toBe(1);

    const historyHtml = renderToString(
      <DonorDashboard
        user={regResult.user!}
        initialTab="history"
        onViewSafetyAudit={() => {}}
        onShowToast={() => {}}
        onNavigate={() => {}}
      />
    ).replace(/<!-- -->/g, '');
    expect(historyHtml).toContain('No donation history yet');
    expect(historyHtml.match(/Donate Food/g)?.length).toBe(1);
  });

  it('DonorDonationForm starts with blank safety measurements, unchecked confirmations, and zero preselected dietary tags', () => {
    const demoDonor = authService.signInWithDemoPersona('donor');
    expect(demoDonor).not.toBeNull();

    const html = renderToString(
      <DonorDonationForm
        user={demoDonor!}
        onCancel={() => {}}
        onSuccess={() => {}}
        onShowToast={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>Donate Food<');
    expect(html).toContain('1. Food Details');
    expect(html).toContain('2. Food Safety');
    expect(html).toContain('3. Pickup Details');
    expect(html).toContain('Post Donation');
    expect(html).toContain(demoDonor!.address);
    expect(html).toContain('Select storage condition');
    expect(html).toContain('Select packaging condition');
    expect(html).toContain('<textarea id="donor-special-notes"');
    // No assumed temperature or checkboxes checked
    expect(html).not.toContain('value="68"');
    expect(html).not.toContain('checked=""');
    // Only Estimated and °C toggles are pressed by default, no dietary tag is pressed
    expect(html.match(/aria-pressed="true"/g)?.length).toBe(2);
  });

  it('DonorDonationForm loads existing donation values in Edit mode', () => {
    const demoDonor = authService.signInWithDemoPersona('donor');
    expect(demoDonor).not.toBeNull();
    const availableListing = donationService
      .getDonationsByDonor(demoDonor!.id)
      .find((d) => d.status === 'available');
    expect(availableListing).toBeDefined();

    const html = renderToString(
      <DonorDonationForm
        user={demoDonor!}
        editingDonation={availableListing!}
        onCancel={() => {}}
        onSuccess={() => {}}
        onShowToast={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('>Edit Donation<');
    expect(html).toContain('Save Changes');
    expect(html).toContain('Fresh Vegetable Pulao &amp; Dal Makhani');
    expect(html).toContain('<option value="hot_held" selected="">');
    expect(html).toContain('<option value="food_grade_sealed" selected="">');
    expect(html).toContain('checked=""');
  });
});
