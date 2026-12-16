import { resolveBackendMode } from '../../backend/config';
import React, { useState } from 'react';
import { X, FileText } from 'lucide-react';
import { AccessibleModal } from './AccessibleModal';

interface FooterProps {
  onNavigate: (view: string) => void;
}

export const Footer: React.FC<FooterProps> = ({ onNavigate }) => {
  const [activeModal, setActiveModal] = useState<'privacy' | 'terms' | null>(null);

  return (
    <footer className="bg-[#183D2B] text-[#F7F6F0] py-10 border-t border-[#2A523C]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-8">
          {/* Brand Summary */}
          <div className="space-y-3 max-w-sm">
            <div className="flex items-center gap-2.5">
              <svg
                className="w-7 h-7 text-[#E8EDE2]"
                viewBox="0 0 32 32"
                fill="none"
                aria-hidden="true"
              >
                <path d="M8 22C8 14 14 8 22 8C22 16 16 22 8 22Z" fill="currentColor" fillOpacity="0.9" />
                <path d="M13 26C13 20 18 15 24 15C24 21 19 26 13 26Z" fill="#C77A54" />
              </svg>
              <span className="font-editorial text-xl font-bold tracking-tight text-white">
                FoodBridge
              </span>
            </div>
            <p className="text-xs sm:text-sm text-[#D3DECD] leading-relaxed">
              Connecting surplus food from kitchens with community organizations and volunteer drivers safely.
            </p>
          </div>

          {/* Platform Links */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#A3B899]">
              Platform
            </p>
            <ul className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-[#D3DECD]">
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('how_it_works')}
                  className="hover:text-white transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
                >
                  How It Works
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('impact')}
                  className="hover:text-white transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
                >
                  Our Impact
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('safety')}
                  className="hover:text-white transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
                >
                  Food Safety
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => onNavigate('intelligence')}
                  className="hover:text-white transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
                >
                  Waste Intelligence
                </button>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Legal Row */}
        <div className="pt-6 border-t border-[#2A523C] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-[#A3B899]">
          <p>© {new Date().getFullYear()} FoodBridge. Non-commercial surplus food redistribution.</p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveModal('privacy')}
              className="hover:text-white underline transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => setActiveModal('terms')}
              className="hover:text-white underline transition-colors focus-visible:ring-2 focus-visible:ring-white rounded cursor-pointer"
            >
              Terms of Use
            </button>
          </div>
        </div>
      </div>

      {/* Policy Modal */}
      {activeModal && (
        <AccessibleModal
          isOpen={Boolean(activeModal)}
          onClose={() => setActiveModal(null)}
          aria-labelledby="policy-dialog-title"
        >
          <div className="bg-[#F7F6F0] text-[#252923] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-xl p-5 sm:p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E2DFD2] pb-3">
              <div className="flex items-center gap-2">
                <FileText className="w-5 h-5 text-[#183D2B] shrink-0" aria-hidden="true" />
                <h3 id="policy-dialog-title" className="font-editorial text-lg font-bold text-[#183D2B]">
                  {activeModal === 'privacy' ? 'Privacy & Local Storage Notice' : 'Terms of Redistribution'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                aria-label="Close dialog"
                className="text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#50544C] leading-relaxed">
              {activeModal === 'privacy' ? (
                <>
                  <p>
                    <strong>1. Account data.</strong>{' '}
                    {resolveBackendMode() === 'supabase'
                      ? 'FoodBridge stores your account and delivery records online. Sign out on shared devices.'
                      : 'Demo accounts and activity stay in this browser. Use sample details on shared devices.'}
                  </p>
                  <p>
                    <strong>2. Address Visibility:</strong> Pickup and delivery addresses are used to coordinate food
                    transfers between verified participants on active runs.
                  </p>
                </>
              ) : (
                <>
                  <p>
                    <strong>1. Non-Commercial Use:</strong> Food donated through FoodBridge must be distributed free of
                    charge to people who need it and must never be resold.
                  </p>
                  <p>
                    <strong>2. Food Safety Responsibility:</strong> Donors, NGOs, and couriers are expected to follow
                    local food handling and temperature guidelines before serving meals.
                  </p>
                </>
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-[#E2DFD2]">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}
    </footer>
  );
};
