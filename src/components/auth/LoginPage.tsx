import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Mail,
} from 'lucide-react';
import { authService } from '../../services/authService';
import { resolveBackendMode } from '../../backend/config';
import { getBackendProviderAsync } from '../../backend/runtimeLoader';
import { IAsyncAuthGateway } from '../../backend/types';
import { UserProfile, UserRole } from '../../types';

export type LoginSubView = 'signin' | 'forgot_password' | 'reset_password';

interface LoginPageProps {
  onBackHome: () => void;
  onGoToRegister: () => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onAuthenticated: (
    role: UserRole,
    meta?: { user?: UserProfile | null; needsOnboarding?: boolean; email?: string }
  ) => void;
  modeOverride?: 'local_demo' | 'supabase';
  authGatewayOverride?: IAsyncAuthGateway;
  initialSubView?: LoginSubView;
  initialBanner?: { type: 'info' | 'success' | 'warning' | 'error'; message: string } | null;
}

function buildAuthRedirectUrl(targetHash: 'login' | 'reset_password'): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const cleanPath = window.location.pathname || '/';
  return `${window.location.origin}${cleanPath}#/${targetHash}`;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onBackHome,
  onGoToRegister,
  onShowToast,
  onAuthenticated,
  modeOverride,
  authGatewayOverride,
  initialSubView = 'signin',
  initialBanner = null,
}) => {
  const activeMode = modeOverride ?? resolveBackendMode();
  const isSupabaseMode = activeMode === 'supabase';
  const isDevOrDemo =
    !isSupabaseMode && Boolean(import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true');

  const [subView, setSubView] = useState<LoginSubView>(initialSubView);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [needsEmailResend, setNeedsEmailResend] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(
    initialBanner?.type === 'success' || initialBanner?.type === 'info' ? initialBanner.message : null
  );
  const [showDemoAccounts, setShowDemoAccounts] = useState(false);

  useEffect(() => {
    setSubView(initialSubView);
  }, [initialSubView]);

  useEffect(() => {
    if (!initialBanner) return;
    if (initialBanner.type === 'error' || initialBanner.type === 'warning') {
      setErrorMessage(initialBanner.message);
      setStatusMessage(null);
    } else {
      setStatusMessage(initialBanner.message);
      setErrorMessage(null);
    }
  }, [initialBanner]);

  const getAuthGateway = async (): Promise<IAsyncAuthGateway> =>
    authGatewayOverride ?? (await getBackendProviderAsync()).auth;

  const handleSubmitSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    setNeedsEmailResend(false);

    if (!isSupabaseMode) {
      const res = authService.signIn(email);
      if (res.success && res.user) {
        onShowToast(`Signed in as ${res.user.fullName}.`, 'success');
        onAuthenticated(res.user.role, { user: res.user });
      } else {
        setErrorMessage(
          res.error ||
            'We could not find an account with that email address. Please check it or create a new account.'
        );
      }
      return;
    }

    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsSubmitting(true);
    try {
      const auth = await getAuthGateway();
      const res = await auth.signInWithPassword(email, password);
      if (res.success && res.needsOnboarding) {
        onShowToast('Email confirmed. Please finish your FoodBridge profile details.', 'info');
        onAuthenticated('public', { needsOnboarding: true, email: email.trim() });
      } else if (res.success && res.user) {
        onShowToast(`Signed in as ${res.user.fullName}.`, 'success');
        onAuthenticated(res.user.role, { user: res.user });
      } else {
        if (res.requiresEmailConfirmation) {
          setNeedsEmailResend(true);
        }
        setErrorMessage(res.error || 'Could not sign in with those credentials.');
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Unable to reach FoodBridge authentication service. Please try again.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (!isSupabaseMode || !email.trim()) {
      setErrorMessage('Enter your registered email address first.');
      return;
    }
    setIsResending(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const auth = await getAuthGateway();
      if (!auth.resendConfirmationEmail) {
        setErrorMessage('Resend confirmation is unavailable.');
        return;
      }
      const res = await auth.resendConfirmationEmail(
        email,
        buildAuthRedirectUrl('login')
      );
      if (res.success) {
        setStatusMessage(
          `Confirmation email sent to ${email.trim()}. Check your inbox and spam folder.`
        );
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

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    if (!email.trim()) {
      setErrorMessage('Please enter your registered email address.');
      return;
    }

    setIsSubmitting(true);
    try {
      const auth = await getAuthGateway();
      if (!auth.requestPasswordReset) {
        setErrorMessage('Password recovery is unavailable.');
        return;
      }
      const res = await auth.requestPasswordReset(
        email,
        buildAuthRedirectUrl('reset_password')
      );
      if (res.success) {
        setStatusMessage(
          `If an account exists for ${email.trim()}, a password recovery link has been sent.`
        );
      } else {
        setErrorMessage(res.error || 'Could not send password reset email.');
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to request password recovery.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (password.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setIsSubmitting(true);
    try {
      const auth = await getAuthGateway();
      if (!auth.updatePassword) {
        setErrorMessage('Password update is unavailable.');
        return;
      }
      const res = await auth.updatePassword(password);
      if (res.success) {
        setPassword('');
        setConfirmPassword('');
        const resolved = await auth.getCurrentSession();
        if (resolved.profile) {
          onShowToast('Your password has been updated.', 'success');
          onAuthenticated(resolved.profile.role, { user: resolved.profile });
        } else if (resolved.needsOnboarding) {
          onShowToast('Password updated. Please finish your profile details.', 'info');
          onAuthenticated('public', {
            needsOnboarding: true,
            email: resolved.pendingEmail,
          });
        } else {
          setSubView('signin');
          setStatusMessage('Password updated. Please sign in with your new password.');
        }
      } else {
        setErrorMessage(res.error || 'Could not update password.');
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to update password.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDemoSignIn = (role: 'donor' | 'ngo' | 'volunteer') => {
    if (isSupabaseMode) return;
    const demoUser = authService.signInWithDemoPersona(role);
    if (demoUser) {
      onShowToast(`Signed in with demo account (${demoUser.fullName}).`, 'info');
      onAuthenticated(role, { user: demoUser });
    }
  };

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

      {/* Centred Login Form */}
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 sm:px-6 py-4 sm:py-6">
        <div className="w-full max-w-md bg-white border border-[#E2DFD2] rounded-xl p-6 sm:p-7 space-y-4">
          <div className="space-y-1">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              {subView === 'forgot_password'
                ? 'Reset password'
                : subView === 'reset_password'
                ? 'Set new password'
                : 'Welcome back'}
            </h1>
            <p className="text-sm text-[#50544C]">
              {subView === 'forgot_password'
                ? 'Enter your email address to receive a password reset link.'
                : subView === 'reset_password'
                ? 'Choose a new password with at least 8 characters.'
                : isSupabaseMode
                ? 'Sign in with your email and password to open your portal.'
                : 'Sign in with your registered email to open your portal.'}
            </p>
          </div>

          {statusMessage && (
            <div
              role="status"
              className="p-2.5 bg-[#E8EDE2]/70 border border-[#647C50]/40 rounded-lg text-xs text-[#252923] flex items-start gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-[#183D2B] shrink-0 mt-0.5" aria-hidden="true" />
              <span>{statusMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/40 rounded-lg text-xs text-[#252923] space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
              {needsEmailResend && isSupabaseMode && (
                <button
                  type="button"
                  onClick={handleResendConfirmation}
                  disabled={isResending}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#183D2B] hover:underline cursor-pointer disabled:opacity-60"
                >
                  <Mail className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{isResending ? 'Sending confirmation email...' : 'Resend verification email'}</span>
                </button>
              )}
            </div>
          )}

          {subView === 'signin' && (
            <form onSubmit={handleSubmitSignIn} className="space-y-3.5">
              <div>
                <label htmlFor="login-email" className="block text-xs font-semibold text-[#252923] mb-1">
                  Email address
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@organization.org"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                />
              </div>

              {isSupabaseMode && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor="login-password" className="block text-xs font-semibold text-[#252923]">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMessage(null);
                        setStatusMessage(null);
                        setNeedsEmailResend(false);
                        setSubView('forgot_password');
                      }}
                      className="text-xs font-medium text-[#183D2B] hover:underline cursor-pointer"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      placeholder="Enter your password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="w-full px-3.5 py-2.5 pr-10 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#50544C] hover:text-[#183D2B] cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none disabled:opacity-60"
              >
                {isSubmitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          )}

          {subView === 'forgot_password' && isSupabaseMode && (
            <form onSubmit={handleForgotPassword} className="space-y-3.5">
              <div>
                <label htmlFor="reset-email" className="block text-xs font-semibold text-[#252923] mb-1">
                  Registered email address
                </label>
                <input
                  id="reset-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@organization.org"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isSubmitting ? 'Sending reset link...' : 'Send Reset Link'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setStatusMessage(null);
                    setSubView('signin');
                  }}
                  className="w-full min-h-[40px] py-2 px-4 text-xs font-semibold text-[#183D2B] hover:underline cursor-pointer"
                >
                  Back to Sign In
                </button>
              </div>
            </form>
          )}

          {subView === 'reset_password' && isSupabaseMode && (
            <form onSubmit={handleUpdatePassword} className="space-y-3.5">
              <div>
                <label htmlFor="new-password" className="block text-xs font-semibold text-[#252923] mb-1">
                  New password *
                </label>
                <input
                  id="new-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="confirm-new-password" className="block text-xs font-semibold text-[#252923] mb-1">
                  Confirm new password *
                </label>
                <input
                  id="confirm-new-password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Repeat new password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm bg-[#F7F6F0]/60 border border-[#E2DFD2] rounded-lg text-[#252923] focus:bg-white focus:border-[#183D2B] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer disabled:opacity-60"
              >
                {isSubmitting ? 'Updating password...' : 'Update Password'}
              </button>
            </form>
          )}

          <p className="text-center text-sm text-[#50544C]">
            New to FoodBridge?{' '}
            <button
              type="button"
              onClick={onGoToRegister}
              className="font-semibold text-[#183D2B] hover:underline cursor-pointer"
            >
              Create an Account
            </button>
          </p>

          {/* Concise Mode Notice */}
          {isSupabaseMode ? (
            <p className="text-xs text-[#50544C] border-t border-[#E2DFD2] pt-3">
              <span className="font-semibold text-[#183D2B]">Account access:</span> Email
              confirmation activates sign-in when enabled; approved Donor, NGO, and Volunteer accounts
              gain immediate portal access.
            </p>
          ) : (
            <p className="text-xs text-[#50544C] border-t border-[#E2DFD2] pt-3">
              <span className="font-semibold text-[#183D2B]">Demo authentication:</span> Use an email saved in this browser. No password is required.
            </p>
          )}

          {/* Collapsed Developer-Only Demo Shortcuts (strictly disabled in Supabase mode) */}
          {isDevOrDemo && subView === 'signin' && (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowDemoAccounts(!showDemoAccounts)}
                aria-expanded={showDemoAccounts}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#647C50] hover:text-[#183D2B] cursor-pointer"
              >
                {showDemoAccounts ? (
                  <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Try a demo account</span>
              </button>

              {showDemoAccounts && (
                <div className="mt-2.5 grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleDemoSignIn('donor')}
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-[#F7F6F0] hover:bg-[#E8EDE2] border border-[#E2DFD2] rounded-lg flex items-center justify-between text-[#252923] transition-colors cursor-pointer"
                  >
                    <span className="font-medium">Chef Marcus · Grand Meridian</span>
                    <span className="text-[#647C50] font-semibold">Donor</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDemoSignIn('ngo')}
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-[#F7F6F0] hover:bg-[#E8EDE2] border border-[#E2DFD2] rounded-lg flex items-center justify-between text-[#252923] transition-colors cursor-pointer"
                  >
                    <span className="font-medium">Sister Teresa · Hope Kitchen</span>
                    <span className="text-[#C77A54] font-semibold">NGO</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDemoSignIn('volunteer')}
                    className="w-full min-h-[38px] px-3 py-1.5 text-xs bg-[#F7F6F0] hover:bg-[#E8EDE2] border border-[#E2DFD2] rounded-lg flex items-center justify-between text-[#252923] transition-colors cursor-pointer"
                  >
                    <span className="font-medium">Alex Rivera · Local Courier</span>
                    <span className="text-[#183D2B] font-semibold">Volunteer</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};
