import React, { useEffect, useState, Suspense } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HeartHandshake,
  Mail,
  MapPin,
  Navigation,
  Truck,
  AlertCircle,
} from 'lucide-react';
import { authService } from '../../services/authService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend/runtimeLoader';
import { IAsyncAuthGateway } from '../../backend/types';
import { UserProfile, UserRole } from '../../types';

const LocationPickerMap = React.lazy(() => import('../map/LocationPickerMap'));

export type RegistrableRole = 'donor' | 'ngo' | 'volunteer';

interface RegisterPageProps {
  initialRole?: RegistrableRole | null;
  onBackHome: () => void;
  onGoToLogin: () => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onAuthenticated: (
    role: UserRole,
    meta?: { user?: UserProfile | null }
  ) => void;
  modeOverride?: 'local_demo' | 'supabase';
  authGatewayOverride?: IAsyncAuthGateway;
  onboardingUser?: { email: string; authUserId?: string } | null;
}

const DEV_TEST_LOCATIONS = [
  { label: 'Colaba', lat: 18.9067, lng: 72.8147, address: 'Colaba Causeway, Mumbai 400005' },
  { label: 'Bandra West', lat: 19.0596, lng: 72.8295, address: 'Hill Road, Bandra West, Mumbai 400050' },
  { label: 'Andheri East', lat: 19.1136, lng: 72.8697, address: 'Chakala, Andheri East, Mumbai 400093' },
  { label: 'Dadar Central', lat: 19.0178, lng: 72.8478, address: 'Dadar TT Circle, Mumbai 400014' },
];

const ROLE_OPTIONS: {
  id: RegistrableRole;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  iconColor: string;
}[] = [
  {
    id: 'donor',
    title: 'Food Donor',
    description: 'Offer surplus food from your kitchen.',
    icon: Building2,
    iconColor: 'text-[#183D2B]',
  },
  {
    id: 'ngo',
    title: 'NGO',
    description: 'Reserve food for your community.',
    icon: HeartHandshake,
    iconColor: 'text-[#C77A54]',
  },
  {
    id: 'volunteer',
    title: 'Volunteer',
    description: 'Deliver food from donors to NGOs.',
    icon: Truck,
    iconColor: 'text-[#647C50]',
  },
];

function buildEmailRedirectUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const cleanPath = window.location.pathname || '/';
  return `${window.location.origin}${cleanPath}#/login`;
}

export const RegisterPage: React.FC<RegisterPageProps> = ({
  initialRole = null,
  onBackHome,
  onGoToLogin,
  onShowToast,
  onAuthenticated,
  modeOverride,
  authGatewayOverride,
  onboardingUser = null,
}) => {
  const activeMode = modeOverride ?? resolveBackendMode();
  const isSupabaseMode = activeMode === 'supabase';
  const isDevOrDemo =
    !isSupabaseMode && Boolean(import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true');
  const isCompletingOnboarding = Boolean(isSupabaseMode && onboardingUser);

  const [step, setStep] = useState<1 | 2>(initialRole ? 2 : 1);
  const [selectedRole, setSelectedRole] = useState<RegistrableRole>(initialRole || 'donor');

  // Form fields preserved across step switches
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState(onboardingUser?.email || '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [organizationType, setOrganizationType] = useState<
    'restaurant' | 'hotel' | 'canteen' | 'caterer' | 'supermarket' | 'bakery'
  >('hotel');
  const [ngoRegNo, setNgoRegNo] = useState('');
  const [address, setAddress] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [serviceRadius, setServiceRadius] = useState<number>(10);

  const [showMapPicker, setShowMapPicker] = useState(false);
  const [showAdvancedLocation, setShowAdvancedLocation] = useState(false);
  const [showDevLocations, setShowDevLocations] = useState(false);
  const [locationSource, setLocationSource] = useState<'gps' | 'map' | 'manual' | 'dev' | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [pendingConfirmationEmail, setPendingConfirmationEmail] = useState<string | null>(null);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (onboardingUser?.email) {
      setEmail(onboardingUser.email);
    }
  }, [onboardingUser]);

  const getAuthGateway = async (): Promise<IAsyncAuthGateway> =>
    authGatewayOverride ?? (await getBackendProviderAsync()).auth;

  const handleDevLocationSelect = (preset: (typeof DEV_TEST_LOCATIONS)[number]) => {
    setAddress(preset.address);
    setLat(preset.lat.toString());
    setLng(preset.lng.toString());
    setLocationSource('dev');
    setErrorMessage(null);
  };

  const handleGetCurrentLocation = () => {
    if (!navigator.geolocation) {
      setErrorMessage(
        'Location detection is unavailable in this browser. Select your location on the map or enter coordinates under advanced options.'
      );
      return;
    }

    setIsLocating(true);
    setErrorMessage(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        setLat(pos.coords.latitude.toFixed(4));
        setLng(pos.coords.longitude.toFixed(4));
        setLocationSource('gps');
        onShowToast('Current location selected.', 'success');
      },
      () => {
        setIsLocating(false);
        setErrorMessage(
          'Could not access your current location. Please use Select on Map or enter coordinates under advanced options.'
        );
      },
      { timeout: 8000 }
    );
  };

  const handleMapConfirm = (pickedLat: number, pickedLng: number) => {
    setLat(pickedLat.toString());
    setLng(pickedLng.toString());
    setLocationSource('map');
    setShowMapPicker(false);
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (!lat.trim() || !lng.trim()) {
      setErrorMessage(
        'Please select a location using Current Location, Select on Map, or enter coordinates under Advanced location.'
      );
      return;
    }

    const parsedLat = parseFloat(lat);
    const parsedLng = parseFloat(lng);

    if (
      isNaN(parsedLat) ||
      isNaN(parsedLng) ||
      parsedLat < -90 ||
      parsedLat > 90 ||
      parsedLng < -180 ||
      parsedLng > 180
    ) {
      setShowAdvancedLocation(true);
      setErrorMessage('Please enter valid latitude (-90 to 90) and longitude (-180 to 180) values.');
      return;
    }

    if (!isSupabaseMode) {
      const res = authService.register({
        email,
        role: selectedRole,
        fullName,
        organizationName: selectedRole !== 'volunteer' ? organizationName : undefined,
        organizationType: selectedRole === 'donor' ? organizationType : undefined,
        ngoRegistrationNumber: selectedRole === 'ngo' ? ngoRegNo : undefined,
        phone,
        address,
        lat: parsedLat,
        lng: parsedLng,
        serviceRadiusKm: selectedRole === 'volunteer' ? serviceRadius : undefined,
      });

      if (res.success && res.user) {
        onShowToast(`Welcome to FoodBridge, ${res.user.fullName}.`, 'success');
        onAuthenticated(selectedRole, { user: res.user });
      } else {
        setErrorMessage(res.error || 'Could not create your account. Please review your details and try again.');
      }
      return;
    }

    if (!isCompletingOnboarding) {
      if (password.length < 8) {
        setErrorMessage('Please choose a password with at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMessage('Password and confirmation password do not match.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const auth = await getAuthGateway();
      const payload = {
        email: email.trim(),
        role: selectedRole,
        fullName: fullName.trim(),
        organizationName: selectedRole !== 'volunteer' ? organizationName.trim() : undefined,
        organizationType: selectedRole === 'donor' ? organizationType : undefined,
        ngoRegistrationNumber: selectedRole === 'ngo' ? ngoRegNo.trim() : undefined,
        phone: phone.trim(),
        address: address.trim(),
        lat: Math.round(parsedLat * 10000) / 10000,
        lng: Math.round(parsedLng * 10000) / 10000,
        serviceRadiusKm: selectedRole === 'volunteer' ? serviceRadius : undefined,
      };

      const res = isCompletingOnboarding
        ? await auth.completeProfileOnboarding(payload)
        : await auth.signUp(
            { ...payload, password },
            { emailRedirectTo: buildEmailRedirectUrl() }
          );

      if (!res.success) {
        setErrorMessage(
          res.error || 'Could not create your account. Please review your details and try again.'
        );
        return;
      }

      if (res.requiresEmailConfirmation) {
        setPendingConfirmationEmail(email.trim());
        onShowToast('Account created. Confirm your email to activate sign-in.', 'success');
        return;
      }

      if (res.user) {
        onShowToast(`Welcome to FoodBridge, ${res.user.fullName}.`, 'success');
        onAuthenticated(res.user.role, { user: res.user });
      } else {
        onShowToast('Account saved. Sign in after confirming your email.', 'info');
        onGoToLogin();
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to reach FoodBridge registration service. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!pendingConfirmationEmail) return;
    setIsResending(true);
    setResendMessage(null);
    setErrorMessage(null);
    try {
      const auth = await getAuthGateway();
      if (!auth.resendConfirmationEmail) return;
      const res = await auth.resendConfirmationEmail(
        pendingConfirmationEmail,
        buildEmailRedirectUrl()
      );
      if (res.success) {
        setResendMessage(`Confirmation email resent to ${pendingConfirmationEmail}.`);
      } else {
        setErrorMessage(res.error || 'Could not resend confirmation email.');
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to resend confirmation email.'
      );
    } finally {
      setIsResending(false);
    }
  };

  const selectedRoleMeta = ROLE_OPTIONS.find((r) => r.id === selectedRole) || ROLE_OPTIONS[0];
  const parsedLatNum = parseFloat(lat);
  const parsedLngNum = parseFloat(lng);
  const hasCoordinates = !isNaN(parsedLatNum) && !isNaN(parsedLngNum) && lat.trim() !== '' && lng.trim() !== '';

  return (
    <div className="min-h-[calc(100vh-44px)] bg-[#F7F6F0] flex flex-col">
      {/* Top Bar: Logo & Back to Home */}
      <header className="max-w-5xl w-full mx-auto px-4 sm:px-6 pt-8 pb-4 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBackHome}
          className="flex items-center gap-2.5 text-left min-h-[44px] px-1 rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
        >
          <svg
            className="w-7 h-7 text-[#183D2B] shrink-0"
            viewBox="0 0 32 32"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path d="M8 22C8 14 14 8 22 8C22 16 16 22 8 22Z" fill="currentColor" fillOpacity="0.9" />
            <path d="M13 26C13 20 18 15 24 15C24 21 19 26 13 26Z" fill="#C77A54" fillOpacity="0.85" />
          </svg>
          <span className="font-editorial text-xl font-bold tracking-tight text-[#183D2B]">
            FoodBridge
          </span>
        </button>

        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#50544C] hover:text-[#183D2B] transition-colors min-h-[44px] px-2 rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          <span className="whitespace-nowrap"><span className="hidden min-[360px]:inline">Back to Home</span><span className="min-[360px]:hidden">Home</span></span>
        </button>
      </header>

      {/* Centred Registration Card */}
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 sm:px-6 py-4 sm:py-6">
        {pendingConfirmationEmail ? (
          <div className="w-full max-w-lg bg-white border border-[#E2DFD2] rounded-xl p-6 sm:p-7 space-y-4">
            <div className="w-11 h-11 rounded-lg bg-[#E8EDE2] text-[#183D2B] flex items-center justify-center">
              <Mail className="w-5 h-5" aria-hidden="true" />
            </div>

            <div className="space-y-1.5">
              <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                Confirm your email address
              </h1>
              <p className="text-sm text-[#50544C] leading-relaxed">
                We sent a confirmation link to{' '}
                <span className="font-semibold text-[#252923]">{pendingConfirmationEmail}</span>.
                Open that link to finish creating your profile.
              </p>
            </div>

            <div className="p-3.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg space-y-2 text-xs text-[#50544C]">
              <p>
                <span className="font-semibold text-[#183D2B]">1. Email confirmation:</span>{' '}
                Required before you can sign in and initialize your profile.
              </p>
              <p>
                <span className="font-semibold text-[#183D2B]">2. Account verification:</span>{' '}
                New accounts remain pending administrator approval before operational food actions are enabled.
              </p>
            </div>

            {resendMessage && (
              <div
                role="status"
                className="p-2.5 bg-[#E8EDE2]/70 border border-[#647C50]/40 rounded-lg text-xs text-[#252923]"
              >
                {resendMessage}
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/40 rounded-lg text-xs text-[#252923]"
              >
                {errorMessage}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <button
                type="button"
                onClick={handleResendConfirmation}
                disabled={isResending}
                className="sm:flex-1 min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/60 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                {isResending ? 'Sending...' : 'Resend confirmation email'}
              </button>
              <button
                type="button"
                onClick={onGoToLogin}
                className="sm:flex-1 min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer"
              >
                Go to Sign In
              </button>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-2xl bg-white border border-[#E2DFD2] rounded-xl p-5 sm:p-7 space-y-5">
            {/* Minimal 2-Step Progress Indicator & Header */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-4">
                <span className="text-xs font-semibold text-[#647C50]">
                  Step {step} of 2 · {step === 1 ? 'Role' : 'Details'}
                </span>
                <div className="flex items-center gap-1.5 w-28" aria-hidden="true">
                  <span className="h-1.5 flex-1 rounded-full bg-[#183D2B]" />
                  <span className={`h-1.5 flex-1 rounded-full ${step === 2 ? 'bg-[#183D2B]' : 'bg-[#E2DFD2]'}`} />
                </div>
              </div>

              <div>
                <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
                  {step === 1
                    ? 'Choose your role'
                    : isCompletingOnboarding
                    ? `Complete your ${selectedRoleMeta.title} profile`
                    : `Register as ${selectedRoleMeta.title}`}
                </h1>
                <p className="text-sm text-[#50544C] mt-0.5">
                  {step === 1
                    ? 'Select how you want to take part in FoodBridge.'
                    : isCompletingOnboarding
                    ? 'Your email is confirmed. Save your contact and location details to finish setup.'
                    : 'Enter your contact and location details to set up your portal.'}
                </p>
              </div>
            </div>

            {step === 1 ? (
              /* STEP 1: CHOOSE ROLE */
              <div className="space-y-5">
                <div role="radiogroup" aria-label="Account role" className="space-y-2.5">
                  {ROLE_OPTIONS.map((option, index) => {
                    const Icon = option.icon;
                    const isSelected = selectedRole === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        tabIndex={isSelected ? 0 : -1}
                        onKeyDown={event => {
                          const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 :
                            ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0;
                          if (!step) return;
                          event.preventDefault();
                          const next = (index + step + ROLE_OPTIONS.length) % ROLE_OPTIONS.length;
                          setSelectedRole(ROLE_OPTIONS[next].id);
                          event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                        }}
                        onClick={() => setSelectedRole(option.id)}
                        className={`w-full text-left p-4 rounded-xl border transition-colors flex items-start gap-3.5 cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none ${
                          isSelected
                            ? 'border-[#183D2B] bg-[#E8EDE2]/55 ring-1 ring-[#183D2B]'
                            : 'border-[#E2DFD2] bg-white hover:border-[#647C50]'
                        }`}
                      >
                        <div
                          className={`w-10 h-10 rounded-lg bg-[#E8EDE2] ${option.iconColor} flex items-center justify-center shrink-0 mt-0.5`}
                        >
                          <Icon className="w-5 h-5" aria-hidden="true" />
                        </div>
                        <div className="space-y-0.5">
                          <p className="font-editorial text-lg font-bold text-[#183D2B]">{option.title}</p>
                          <p className="text-sm text-[#50544C] leading-relaxed">{option.description}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setStep(2);
                  }}
                  className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors inline-flex items-center justify-center gap-2 cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
                >
                  <span>Continue</span>
                  <ArrowRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            ) : (
              /* STEP 2: ENTER ROLE-SPECIFIC DETAILS */
              <form onSubmit={handleSubmit} className="space-y-3.5">
                {errorMessage && (
                  <div
                    role="alert"
                    className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/40 rounded-lg text-xs text-[#252923] flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                {/* Common Identity & Contact */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label htmlFor="reg-fullname" className="block text-xs font-semibold text-[#252923] mb-1">
                      Full name *
                    </label>
                    <input
                      id="reg-fullname"
                      type="text"
                      required
                      autoComplete="name"
                      placeholder="e.g. Elena Rostova"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-phone" className="block text-xs font-semibold text-[#252923] mb-1">
                      Phone number *
                    </label>
                    <input
                      id="reg-phone"
                      type="tel"
                      required
                      autoComplete="tel"
                      placeholder="+91 98200 00000"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="reg-email" className="block text-xs font-semibold text-[#252923] mb-1">
                    Email address *
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    readOnly={isCompletingOnboarding}
                    autoComplete="email"
                    placeholder="you@organization.org"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={`w-full px-3.5 py-2 text-base sm:text-sm border border-[#E2DFD2] rounded-lg text-[#252923] focus:border-[#183D2B] focus:outline-none ${
                      isCompletingOnboarding ? 'bg-[#E8EDE2]/50 text-[#50544C]' : 'bg-[#F7F6F0]/60 focus:bg-white'
                    }`}
                  />
                </div>

                {isSupabaseMode && !isCompletingOnboarding && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="reg-password" className="block text-xs font-semibold text-[#252923] mb-1">
                        Password *
                      </label>
                      <input
                        id="reg-password"
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="At least 8 characters"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      />
                    </div>

                    <div>
                      <label htmlFor="reg-confirm-password" className="block text-xs font-semibold text-[#252923] mb-1">
                        Confirm password *
                      </label>
                      <input
                        id="reg-confirm-password"
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="Repeat password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {/* Donor-specific fields */}
                {selectedRole === 'donor' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="reg-org-name" className="block text-xs font-semibold text-[#252923] mb-1">
                        Kitchen or business name *
                      </label>
                      <input
                        id="reg-org-name"
                        type="text"
                        required
                        placeholder="e.g. Artisan Breadworks"
                        value={organizationName}
                        onChange={(e) => setOrganizationName(e.target.value)}
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-donor-type" className="block text-xs font-semibold text-[#252923] mb-1">
                        Business type *
                      </label>
                      <select
                        id="reg-donor-type"
                        value={organizationType}
                        onChange={(e) =>
                          setOrganizationType(
                            e.target.value as
                              | 'restaurant'
                              | 'hotel'
                              | 'canteen'
                              | 'caterer'
                              | 'supermarket'
                              | 'bakery'
                          )
                        }
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      >
                        <option value="hotel">Hotel &amp; Banquet</option>
                        <option value="restaurant">Restaurant or Café</option>
                        <option value="canteen">College or Office Canteen</option>
                        <option value="caterer">Event Caterer</option>
                        <option value="bakery">Bakery</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* NGO-specific fields */}
                {selectedRole === 'ngo' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="reg-ngo-name" className="block text-xs font-semibold text-[#252923] mb-1">
                        NGO or shelter name *
                      </label>
                      <input
                        id="reg-ngo-name"
                        type="text"
                        required
                        placeholder="e.g. St. Jude Food Shelter"
                        value={organizationName}
                        onChange={(e) => setOrganizationName(e.target.value)}
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-ngo-number" className="block text-xs font-semibold text-[#252923] mb-1">
                        NGO registration number *
                      </label>
                      <input
                        id="reg-ngo-number"
                        type="text"
                        required
                        placeholder="e.g. NGO-MH-2024-00123"
                        value={ngoRegNo}
                        onChange={(e) => setNgoRegNo(e.target.value)}
                        className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {/* Volunteer-specific field */}
                {selectedRole === 'volunteer' && (
                  <div>
                    <label htmlFor="reg-radius" className="block text-xs font-semibold text-[#252923] mb-1">
                      Maximum delivery distance: {serviceRadius} km
                    </label>
                    <input
                      id="reg-radius"
                      type="range"
                      min="3"
                      max="25"
                      value={serviceRadius}
                      onChange={(e) => setServiceRadius(Number(e.target.value))}
                      className="w-full accent-[#183D2B]"
                    />
                  </div>
                )}

                {/* Location Section */}
                <div className="space-y-2.5 pt-2.5 border-t border-[#E2DFD2]">
                  <div>
                    <label htmlFor="reg-address" className="block text-xs font-semibold text-[#252923] mb-1">
                      {selectedRole === 'volunteer' ? 'Area or street address *' : 'Street address *'}
                    </label>
                    <input
                      id="reg-address"
                      type="text"
                      required
                      autoComplete="street-address"
                      placeholder="Street, neighborhood, city"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      className="w-full px-3.5 py-2 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                    />
                  </div>

                  {/* Location Pin Controls */}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleGetCurrentLocation}
                      disabled={isLocating}
                      className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-[#183D2B] bg-[#E8EDE2] hover:bg-[#dce3d4] rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isLocating ? 'Detecting location...' : 'Use Current Location'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowMapPicker(!showMapPicker)}
                      aria-expanded={showMapPicker}
                      className="min-h-[40px] px-3.5 py-2 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/50 rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5 text-[#C77A54]" aria-hidden="true" />
                      <span>{showMapPicker ? 'Hide Map' : hasCoordinates ? 'Adjust on Map' : 'Select on Map'}</span>
                    </button>

                    {hasCoordinates && (
                      <span
                        role="status"
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#183D2B] bg-[#E8EDE2]/60 px-2.5 py-1.5 rounded-lg"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#647C50] shrink-0" aria-hidden="true" />
                        <span>
                          Location selected
                          {locationSource === 'gps'
                            ? ' (GPS)'
                            : locationSource === 'map'
                            ? ' (Map pin)'
                            : ''}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Lazy-loaded Map Picker */}
                  {showMapPicker && (
                    <Suspense
                      fallback={
                        <div className="h-[260px] bg-[#E8EDE2]/50 rounded-xl border border-[#E2DFD2] flex items-center justify-center text-xs text-[#647C50]">
                          Loading map...
                        </div>
                      }
                    >
                      <LocationPickerMap
                        initialLat={hasCoordinates ? parsedLatNum : undefined}
                        initialLng={hasCoordinates ? parsedLngNum : undefined}
                        onConfirm={handleMapConfirm}
                        onCancel={() => setShowMapPicker(false)}
                      />
                    </Suspense>
                  )}

                  {/* Collapsible Fallback & Dev Test Locations (dev presets hidden in Supabase mode) */}
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedLocation(!showAdvancedLocation)}
                      aria-expanded={showAdvancedLocation}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#50544C] hover:text-[#183D2B] cursor-pointer py-1"
                    >
                      {showAdvancedLocation ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>Advanced: enter coordinates manually</span>
                    </button>

                    {isDevOrDemo && (
                      <button
                        type="button"
                        onClick={() => setShowDevLocations(!showDevLocations)}
                        aria-expanded={showDevLocations}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#647C50] hover:text-[#183D2B] cursor-pointer py-1"
                      >
                        {showDevLocations ? (
                          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>Sample locations</span>
                      </button>
                    )}
                  </div>

                  {showAdvancedLocation && (
                    <div className="grid grid-cols-2 gap-3 p-3 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg">
                      <div>
                        <label htmlFor="reg-lat" className="block text-[11px] font-medium text-[#50544C] mb-1">
                          Latitude *
                        </label>
                        <input
                          id="reg-lat"
                          type="number"
                          step="0.0001"
                          placeholder="e.g. 19.0760"
                          value={lat}
                          onChange={(e) => {
                            setLat(e.target.value);
                            setLocationSource('manual');
                          }}
                          className="w-full px-3 py-1.5 text-base sm:text-xs bg-white border border-[#E2DFD2] rounded-lg font-mono focus:border-[#183D2B] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label htmlFor="reg-lng" className="block text-[11px] font-medium text-[#50544C] mb-1">
                          Longitude *
                        </label>
                        <input
                          id="reg-lng"
                          type="number"
                          step="0.0001"
                          placeholder="e.g. 72.8777"
                          value={lng}
                          onChange={(e) => {
                            setLng(e.target.value);
                            setLocationSource('manual');
                          }}
                          className="w-full px-3 py-1.5 text-base sm:text-xs bg-white border border-[#E2DFD2] rounded-lg font-mono focus:border-[#183D2B] focus:outline-none"
                        />
                      </div>
                    </div>
                  )}

                  {isDevOrDemo && showDevLocations && (
                    <div className="p-2.5 bg-[#F7F6F0] border border-[#E2DFD2] rounded-lg flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[#50544C] mr-1">Test areas (dev only):</span>
                      {DEV_TEST_LOCATIONS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => handleDevLocationSelect(preset)}
                          className="px-2.5 py-1 text-xs rounded border border-[#E2DFD2] bg-white hover:bg-[#E8EDE2] text-[#252923] cursor-pointer"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Concise Mode Notice */}
                {isSupabaseMode ? (
                  <p className="text-xs text-[#50544C] pt-1">
                    <span className="font-semibold text-[#183D2B]">Verification:</span> Email confirmation
                    is required first; new accounts stay pending FoodBridge administrator approval.
                  </p>
                ) : (
                  <p className="text-xs text-[#50544C] pt-1">
                    <span className="font-semibold text-[#183D2B]">Demo mode:</span> Accounts stay in this browser and use email only.
                  </p>
                )}

                {/* Back & Create Account Actions */}
                <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-3 pt-1">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      setErrorMessage(null);
                      setShowMapPicker(false);
                      setStep(1);
                    }}
                    className="sm:w-1/3 min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/60 rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="sm:w-2/3 min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {isSubmitting
                      ? isCompletingOnboarding
                        ? 'Saving profile...'
                        : 'Creating account...'
                      : isCompletingOnboarding
                      ? 'Save Profile'
                      : 'Create Account'}
                  </button>
                </div>
              </form>
            )}

            {/* Switch to Login */}
            {!isCompletingOnboarding && (
              <div className="pt-3 border-t border-[#E2DFD2] text-center text-sm text-[#50544C]">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={onGoToLogin}
                  className="font-semibold text-[#183D2B] hover:underline cursor-pointer"
                >
                  Sign in
                </button>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
