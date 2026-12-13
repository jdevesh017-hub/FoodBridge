import React, { useState } from 'react';
import { ArrowLeft, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { authService } from '../../services/authService';
import { UserRole } from '../../types';

interface LoginPageProps {
  onBackHome: () => void;
  onGoToRegister: () => void;
  onShowToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  onAuthenticated: (role: UserRole) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onBackHome,
  onGoToRegister,
  onShowToast,
  onAuthenticated,
}) => {
  const [email, setEmail] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showDemoAccounts, setShowDemoAccounts] = useState(false);

  const isDevOrDemo = Boolean(import.meta.env.DEV || import.meta.env.VITE_DEMO_MODE === 'true');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const res = authService.signIn(email);
    if (res.success && res.user) {
      onShowToast(`Signed in as ${res.user.fullName}.`, 'success');
      onAuthenticated(res.user.role);
    } else {
      setErrorMessage(
        res.error || 'We could not find an account with that email address. Please check it or create a new account.'
      );
    }
  };

  const handleDemoSignIn = (role: 'donor' | 'ngo' | 'volunteer') => {
    const demoUser = authService.signInWithDemoPersona(role);
    if (demoUser) {
      onShowToast(`Signed in with demo account (${demoUser.fullName}).`, 'info');
      onAuthenticated(role);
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
          <span>Back to Home</span>
        </button>
      </header>

      {/* Centred Login Form */}
      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-4 sm:py-6">
        <div className="w-full max-w-md bg-white border border-[#E2DFD2] rounded-xl p-6 sm:p-7 space-y-4">
          <div className="space-y-1">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#183D2B]">
              Welcome back
            </h1>
            <p className="text-sm text-[#50544C]">
              Sign in with your registered email to open your portal.
            </p>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="p-2.5 bg-[#C77A54]/10 border border-[#C77A54]/40 rounded-lg text-xs text-[#252923] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[#C77A54] shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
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

            <button
              type="submit"
              className="w-full min-h-[44px] py-2.5 px-4 text-sm font-semibold text-[#F7F6F0] bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none"
            >
              Sign In
            </button>
          </form>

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

          {/* Concise Demo Auth Notice */}
          <p className="text-xs text-[#50544C] border-t border-[#E2DFD2] pt-3">
            <span className="font-semibold text-[#183D2B]">Demo authentication:</span> Local browser sign-in by email
            for testing; production password auth is not enabled yet.
          </p>

          {/* Collapsed Developer-Only Demo Shortcuts */}
          {isDevOrDemo && (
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
                <span>Developer demo accounts</span>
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
