import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToString } from 'react-dom/server';
import { LoginPage } from '../components/auth/LoginPage';
import { RegisterPage } from '../components/auth/RegisterPage';
import { authService } from '../services/authService';
import { storageAdapter } from '../services/storageAdapter';

describe('Phase 2 Dedicated Authentication Views', () => {
  beforeEach(() => {
    storageAdapter.resetDemoData();
    authService.signOut();
  });

  it('LoginPage renders clean sign-in UI with Create an Account below Sign In, concise notice, and collapsed demo accounts', () => {
    const html = renderToString(
      <LoginPage
        onBackHome={() => {}}
        onGoToRegister={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    );

    expect(html).toContain('FoodBridge');
    expect(html).toContain('Back to Home');
    expect(html).toContain('Welcome back');
    expect(html).toContain('Sign In');
    expect(html).toContain('Create an Account');
    expect(html).toContain('Demo authentication:');
    expect(html).toContain('Developer demo accounts');
    // Demo shortcut buttons are collapsed by default
    expect(html).not.toContain('Chef Marcus');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('Select Stakeholder Role');
  });

  it('RegisterPage renders Step 1 role selection with minimal progress indicator when no initialRole is provided', () => {
    const html = renderToString(
      <RegisterPage
        initialRole={null}
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Step 1 of 2');
    expect(html).toContain('Choose your role');
    expect(html).toContain('Food Donor');
    expect(html).toContain('NGO');
    expect(html).toContain('Volunteer');
    expect(html).toContain('Continue');
  });

  it('RegisterPage renders donor-only fields in Step 2, Use Current Location, Select on Map, and hides coords & dev areas by default', () => {
    const html = renderToString(
      <RegisterPage
        initialRole="donor"
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    ).replace(/<!-- -->/g, '');

    expect(html).toContain('Step 2 of 2');
    expect(html).toContain('Register as Food Donor');
    expect(html).toContain('Kitchen or business name');
    expect(html).toContain('Business type');
    expect(html).toContain('Use Current Location');
    expect(html).toContain('Select on Map');
    expect(html).toContain('Advanced: enter coordinates manually');
    expect(html).toContain('Developer test locations');
    // Hidden by default
    expect(html).not.toContain('id="reg-lat"');
    expect(html).not.toContain('Colaba');
    expect(html).not.toContain('NGO registration number');
    expect(html).not.toContain('Maximum delivery distance');
    expect(html).toContain('Back');
    expect(html).toContain('Create Account');
  });

  it('RegisterPage renders NGO-only fields in Step 2 when ngo is preselected', () => {
    const html = renderToString(
      <RegisterPage
        initialRole="ngo"
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    );

    expect(html).toContain('Register as NGO');
    expect(html).toContain('NGO or shelter name');
    expect(html).toContain('NGO registration number');
    expect(html).not.toContain('Business type');
    expect(html).not.toContain('Maximum delivery distance');
  });

  it('RegisterPage renders volunteer-only fields with Maximum delivery distance label in Step 2', () => {
    const html = renderToString(
      <RegisterPage
        initialRole="volunteer"
        onBackHome={() => {}}
        onGoToLogin={() => {}}
        onShowToast={() => {}}
        onAuthenticated={() => {}}
      />
    );

    expect(html).toContain('Register as Volunteer');
    expect(html).toContain('Maximum delivery distance');
    expect(html).not.toContain('Kitchen or business name');
    expect(html).not.toContain('NGO registration number');
  });

  it('authService registers and signs in all three roles without storing passwords', () => {
    const donorReg = authService.register({
      email: 'kitchen@example.org',
      role: 'donor',
      fullName: 'Asha Patel',
      organizationName: 'Harvest Bistro',
      organizationType: 'restaurant',
      phone: '+91 98200 11111',
      address: 'Hill Road, Bandra West',
      lat: 19.0596,
      lng: 72.8295,
    });
    expect(donorReg.success).toBe(true);
    expect(donorReg.user?.role).toBe('donor');
    expect((donorReg.user as unknown as Record<string, unknown>).password).toBeUndefined();

    const ngoReg = authService.register({
      email: 'shelter@example.org',
      role: 'ngo',
      fullName: 'Rohan Nair',
      organizationName: 'Neighborhood Table',
      ngoRegistrationNumber: 'NGO-MH-2026-009',
      phone: '+91 98200 22222',
      address: 'Dadar TT Circle',
      lat: 19.0178,
      lng: 72.8478,
    });
    expect(ngoReg.success).toBe(true);
    expect(ngoReg.user?.role).toBe('ngo');

    const volReg = authService.register({
      email: 'driver@example.org',
      role: 'volunteer',
      fullName: 'Meera Joshi',
      phone: '+91 98200 33333',
      address: 'Andheri East',
      lat: 19.1136,
      lng: 72.8697,
      serviceRadiusKm: 12,
    });
    expect(volReg.success).toBe(true);
    expect(volReg.user?.role).toBe('volunteer');

    authService.signOut();
    expect(authService.signIn('kitchen@example.org').user?.role).toBe('donor');
    expect(authService.signIn('shelter@example.org').user?.role).toBe('ngo');
    expect(authService.signIn('driver@example.org').user?.role).toBe('volunteer');
  });
});
