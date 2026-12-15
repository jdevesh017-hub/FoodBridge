import { FoodDonation } from '../types';
import { estimateCo2eFromKg, estimateMealsFromKg } from '../services/impactService';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats an ISO date string into an Indian-friendly date format such as "13 Dec 2026".
 */
export function formatIndianDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const day = String(date.getDate()).padStart(2, '0');
  const month = SHORT_MONTHS[date.getMonth()];
  const year = date.getFullYear();
  return `${day} ${month} ${year}`;
}

/**
 * Formats an ISO date string into "13 Dec 2026, 04:27 PM".
 */
export function formatIndianDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const timeStr = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${formatIndianDate(isoString)}, ${timeStr}`;
}

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
}

/**
 * Produces a readable, stable, collision-resistant receipt reference (e.g. "FB-5024-0ZAC2C")
 * from an internal receiptId while keeping the original internal ID untouched in stored records.
 */
export function formatReceiptReference(receiptId: string, fallbackDonationId?: string): string {
  if (!receiptId) {
    return fallbackDonationId ? `FB-DEMO-${stableShortHash(fallbackDonationId)}` : 'FB-RECEIPT';
  }
  const cleaned = receiptId.replace(/^rcpt_/i, '');
  if (/^FB-/i.test(cleaned)) {
    return cleaned.replace(/_/g, '-').toUpperCase();
  }
  const parts = cleaned.split('_').filter(Boolean);
  if (parts.length >= 2 && /^\d{6,}$/.test(parts[0])) {
    const tailDigits = parts[0].slice(-4);
    const code = parts.slice(1).join('-').toUpperCase();
    return `FB-${tailDigits}-${code}`;
  }
  return `FB-${cleaned.replace(/_/g, '-').toUpperCase()}`;
}

export interface DeliveryReceiptView {
  receiptRef: string;
  internalReceiptId: string;
  donationId: string;
  foodName: string;
  donorName: string;
  ngoName: string;
  volunteerName: string;
  deliveredAt: string;
  deliveredKg: number;
  estimatedMeals: number;
  estimatedCo2eKg: number;
  isDemoData: boolean;
  isNgoConfirmed: boolean;
  safetyObservations: string[];
  ruleCitation: string;
}

/**
 * Returns whether a donation is eligible for a Food Delivery Receipt.
 * Blocks unconfirmed, cancelled, or unresolved disputed deliveries.
 */
export function canIssueDeliveryReceipt(donation: FoodDonation | null | undefined): boolean {
  if (!donation) return false;
  if (donation.status !== 'delivered') return false;
  if (donation.discrepancyReport) return false;
  return Boolean(donation.impactReceipt || donation.origin === 'curated_demo');
}

/**
 * Builds a consistent, privacy-safe Food Delivery Receipt view shared across Donor, NGO, and Volunteer portals.
 * Returns null if the delivery is not NGO-confirmed completed or has an unresolved discrepancy/dispute.
 */
export function buildDeliveryReceiptView(
  donation: FoodDonation | null | undefined
): DeliveryReceiptView | null {
  if (!donation || !canIssueDeliveryReceipt(donation)) {
    return null;
  }

  const receipt = donation.impactReceipt;
  const deliveredKg =
    receipt?.deliveredKg ??
    donation.quantity.deliveredKg ??
    donation.quantity.pickupConfirmedKg ??
    donation.quantity.measuredKg ??
    donation.quantity.donorEstimatedKg;

  const estimatedMeals = estimateMealsFromKg(deliveredKg);
  const estimatedCo2eKg = estimateCo2eFromKg(deliveredKg);

  const deliveredTimelineEntry = [...donation.timeline]
    .reverse()
    .find((entry) => entry.status === 'delivered');

  const deliveredAt =
    receipt?.deliveredAt || deliveredTimelineEntry?.timestamp || donation.updatedAt || donation.createdAt;

  const internalReceiptId = receipt?.receiptId || `demo_${donation.id}`;
  const receiptRef = receipt?.receiptId
    ? formatReceiptReference(receipt.receiptId, donation.id)
    : `FB-DEMO-${stableShortHash(donation.id)}`;

  const storageLabel = donation.safety.storageCondition.replace(/_/g, ' ');
  const packagingLabel = (
    donation.safety.packagingCondition ||
    (donation.safety.isCleanPackaged ? 'food_grade_sealed' : 'unverified')
  ).replace(/_/g, ' ');

  const safetyObservations: string[] = [
    donation.safety.temperatureCelsius !== undefined
      ? `Donor storage recorded at listing: ${storageLabel} (${donation.safety.temperatureCelsius}°C)`
      : `Donor storage recorded at listing: ${storageLabel} (temperature reading not recorded)`,
    `Packaging condition recorded at listing: ${packagingLabel}`,
    `Allergen disclosure marked by donor: ${donation.safety.isAllergenLabelled ? 'Yes' : 'No'}`,
  ];

  const pickupEntry = donation.timeline.find(
    (entry) => entry.status === 'picked_up' && entry.note
  );
  if (pickupEntry?.note) {
    safetyObservations.push(`Pickup handover log: ${pickupEntry.note}`);
  }

  return {
    receiptRef,
    internalReceiptId,
    donationId: donation.id,
    foodName: receipt?.foodName || donation.foodName,
    donorName: receipt?.donorName || donation.donorName,
    ngoName: receipt?.ngoName || donation.reservedByNgoName || 'Partner NGO',
    volunteerName: receipt?.volunteerName || donation.assignedVolunteerName || 'Volunteer Courier',
    deliveredAt,
    deliveredKg,
    estimatedMeals,
    estimatedCo2eKg,
    isDemoData: donation.origin === 'curated_demo',
    isNgoConfirmed: true,
    safetyObservations,
    ruleCitation: receipt?.fssaiRuleCitation || donation.safety.fssaiRuleCitation,
  };
}
