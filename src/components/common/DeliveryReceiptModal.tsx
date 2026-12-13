import React from 'react';
import { Printer, X, CheckCircle2 } from 'lucide-react';
import { FoodDonation } from '../../types';
import { buildDeliveryReceiptView, formatIndianDateTime } from '../../utils/receiptFormat';
import { AccessibleModal } from './AccessibleModal';
import { formatKg } from '../../services/analyticsService';
import { CO2E_ILLUSTRATIVE_FACTOR, MEAL_PORTION_KG } from '../../services/impactService';

interface DeliveryReceiptModalProps {
  donation: FoodDonation | null;
  onClose: () => void;
}

/**
 * Shared Food Delivery Receipt modal used identically across Donor, NGO, and Volunteer portals.
 * Includes FoodBridge branding, single-page A4 print styling, consistent max-2-decimal CO2e formatting,
 * and avoids exposing private phone/email contact details.
 */
export const DeliveryReceiptModal: React.FC<DeliveryReceiptModalProps> = ({
  donation,
  onClose,
}) => {
  const receipt = buildDeliveryReceiptView(donation);

  if (!donation || !receipt) {
    return null;
  }

  const handlePrint = () => {
    document.body.classList.add('fb-printing-receipt');
    const cleanup = () => {
      document.body.classList.remove('fb-printing-receipt');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    try {
      window.print();
    } finally {
      window.setTimeout(cleanup, 300);
    }
  };

  return (
    <AccessibleModal
      isOpen={Boolean(receipt)}
      onClose={onClose}
      aria-labelledby="food-delivery-receipt-title"
    >
      <div className="fb-receipt-printable bg-[#F7F6F0] rounded-xl max-w-lg w-full border border-[#E2DFD2] shadow-2xl p-4 sm:p-6 space-y-4 max-h-[90vh] overflow-y-auto print:bg-white print:space-y-3 print:text-[11px]">
        {/* Brand + Receipt Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E2DFD2] pb-3 print:pb-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <svg
                className="w-5 h-5 text-[#183D2B] shrink-0"
                viewBox="0 0 32 32"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <path d="M8 22C8 14 14 8 22 8C22 16 16 22 8 22Z" fill="currentColor" fillOpacity="0.9" />
                <path d="M13 26C13 20 18 15 24 15C24 21 19 26 13 26Z" fill="#C77A54" fillOpacity="0.85" />
              </svg>
              <span className="font-editorial text-sm font-bold tracking-tight text-[#183D2B]">
                FoodBridge
              </span>
              <span className="text-[11px] text-[#647C50]">· Surplus Redistribution Record</span>
            </div>

            <h3
              id="food-delivery-receipt-title"
              className="font-editorial text-lg sm:text-xl font-bold text-[#183D2B] print:text-xl"
            >
              Food Delivery Receipt
            </h3>

            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {receipt.isNgoConfirmed && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#E8EDE2] text-[#183D2B] font-semibold print:border print:border-[#D3DECD]">
                  <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  <span>NGO Confirmed</span>
                </span>
              )}
              {receipt.isDemoData && (
                <span className="inline-block px-2 py-0.5 rounded bg-white border border-[#E2DFD2] text-[#50544C] font-semibold">
                  Demo Data
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close delivery receipt"
            className="fb-receipt-no-print text-[#50544C] hover:text-[#252923] p-1.5 min-w-[36px] min-h-[36px] flex items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-[#183D2B] focus-visible:outline-none cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Printable Body Card */}
        <div className="bg-white p-4 rounded-lg border border-[#E2DFD2] space-y-3.5 text-xs print:p-4 print:space-y-3">
          <div className="flex flex-wrap justify-between items-center gap-2 text-[11px] text-[#647C50] font-mono pb-2 border-b border-[#E2DFD2]">
            <span>Receipt Ref: {receipt.receiptRef}</span>
            <span>Completed: {formatIndianDateTime(receipt.deliveredAt)}</span>
          </div>

          <div className="space-y-1.5">
            <p className="font-semibold text-sm text-[#183D2B] print:text-base">{receipt.foodName}</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] pt-1 print:grid-cols-3">
              <div>
                <p className="text-[#647C50]">Donor</p>
                <p className="font-medium text-[#252923]">{receipt.donorName}</p>
              </div>
              <div>
                <p className="text-[#647C50]">Recipient NGO</p>
                <p className="font-medium text-[#252923]">{receipt.ngoName}</p>
              </div>
              <div>
                <p className="text-[#647C50]">Volunteer</p>
                <p className="font-medium text-[#252923]">{receipt.volunteerName}</p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 p-3 bg-[#E8EDE2] rounded-lg text-center print:border print:border-[#D3DECD]">
            <div>
              <p className="text-[10px] text-[#647C50]">Received Weight</p>
              <p className="font-bold font-mono text-sm text-[#183D2B] tabular-nums">
                {formatKg(receipt.deliveredKg)} kg
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#647C50]">Estimated Meals</p>
              <p className="font-bold font-mono text-sm text-[#183D2B] tabular-nums">
                ~{receipt.estimatedMeals.toLocaleString('en-IN')}
              </p>
              <p className="text-[9px] text-[#50544C]">
                {Math.round(MEAL_PORTION_KG * 1000)} g/portion illustrative est.
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#647C50]">Est. CO₂e Avoided</p>
              <p className="font-bold font-mono text-sm text-[#183D2B] tabular-nums">
                {formatKg(receipt.estimatedCo2eKg)} kg
              </p>
              <p className="text-[9px] text-[#50544C]">
                {CO2E_ILLUSTRATIVE_FACTOR} kg/kg illustrative est.
              </p>
            </div>
          </div>

          <div className="pt-2 border-t border-[#E2DFD2] space-y-1.5">
            <p className="text-[11px] font-semibold text-[#183D2B]">
              Recorded Safety Observations
            </p>
            <ul className="space-y-1 text-[11px] text-[#50544C] list-disc list-inside">
              {receipt.safetyObservations.map((obs, idx) => (
                <li key={idx}>{obs}</li>
              ))}
            </ul>
          </div>

          <p className="text-[10px] text-[#50544C] border-t border-[#E2DFD2] pt-2 leading-relaxed">
            This receipt documents NGO-confirmed delivery weight and point-in-time recorded
            observations only. It does not verify continuous transit temperatures or provide official
            food safety certification. Meal and CO₂e totals are illustrative planning estimates.
            Guideline ref: {receipt.ruleCitation}.
          </p>
        </div>

        {/* Non-printable Controls + Chrome Header/Footer Tip */}
        <div className="fb-receipt-no-print space-y-2.5 pt-1">
          <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-[#183D2B] bg-white border border-[#E2DFD2] hover:bg-[#E8EDE2]/60 rounded-lg inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Print / Save as PDF</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-[38px] px-4 py-2 text-xs font-semibold text-white bg-[#183D2B] hover:bg-[#254F38] rounded-lg cursor-pointer flex items-center justify-center"
            >
              Close Receipt
            </button>
          </div>

          <p className="text-[10px] text-[#50544C] sm:text-right">
            Print tip: In Chrome&apos;s Print dialog, open More settings and uncheck Headers and
            footers for a clean one-page PDF.
          </p>
        </div>
      </div>
    </AccessibleModal>
  );
};
