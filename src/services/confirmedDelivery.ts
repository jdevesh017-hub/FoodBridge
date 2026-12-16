import type { FoodDonation, NgoDemandRequest } from '../types';

export const MEAL_PORTION_KG = 0.35;
export const CO2_PER_KG_FOOD = 2.5;
export const IST_OFFSET_MS = 330 * 60_000;
export const DAY_MS = 86_400_000;

// FoodBridge reports Indian calendar dates. IST has no seasonal clock changes.
export function reportingDayNumber(ms: number): number {
  return Math.floor((ms + IST_OFFSET_MS) / DAY_MS);
}

export function reportingDay(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isActiveDemand(request: NgoDemandRequest, now = Date.now()): boolean {
  const due = Date.parse(request.requiredByDate);
  return (request.status === 'active' || request.status === 'partially_fulfilled') &&
    request.requestedDailyKg > 0 && Number.isFinite(due) && reportingDayNumber(due) >= reportingDayNumber(now);
}

export function isExpiredBeforePickup(d: FoodDonation, now = Date.now()): boolean {
  return ['available', 'locking', 'reserved', 'assigned', 'arrived_at_donor', 'volunteer_cancelled'].includes(d.status)
    && (Date.parse(d.pickupWindowEnd) <= now || Date.parse(d.safety.safeConsumeUntil) <= now);
}

// Receipt weights are NUMERIC(8,2). Convert once to hundredths before applying factors.
function hundredths(kg: number): number {
  return Number.isFinite(kg) && kg > 0 ? Math.round(kg * 100) : 0;
}

export function estimateMealsFromKg(kg: number): number {
  return Math.round(hundredths(kg) / (MEAL_PORTION_KG * 100));
}

export function estimateCo2eFromKg(kg: number): number {
  return Math.round(hundredths(kg) * CO2_PER_KG_FOOD) / 100;
}

export function getDeliveredTimestampMs(d: FoodDonation): number {
  // Legacy local_demo deliveries can have a confirmation event without a receipt.
  return Date.parse(d.impactReceipt ? d.impactReceipt.deliveredAt :
    d.timeline.find(t => t.status === 'delivered')?.timestamp ?? '');
}

export function getConfirmedDeliveredKg(d: FoodDonation): number {
  return d.impactReceipt ? d.impactReceipt.deliveredKg : d.quantity.deliveredKg ?? 0;
}

export function isConfirmedDelivery(d: FoodDonation, now = Date.now(), received?: number): boolean {
  if (d.status !== 'delivered' || d.discrepancyReport) return false;
  const receipt = d.impactReceipt;
  if (receipt && (!receipt.receiptId || receipt.donationId !== d.id)) return false;
  if (d.origin === 'user_created' && receipt?.isDemoData) return false;
  const kg = getConfirmedDeliveredKg(d);
  return Number.isFinite(kg) && kg > 0 && (received ?? getDeliveredTimestampMs(d)) <= now;
}

export function uniqueDonations(rows: FoodDonation[]): FoodDonation[] {
  const donations = new Set<string>();
  const receipts = new Set<string>();
  return rows.filter(d => {
    const receipt = d.impactReceipt?.receiptId;
    if (donations.has(d.id) || (receipt && receipts.has(receipt))) return false;
    donations.add(d.id);
    if (receipt) receipts.add(receipt);
    return true;
  });
}

export function confirmedDeliveries(rows: FoodDonation[], liveOnly = false, now = Date.now()) {
  return uniqueDonations(rows.filter(d => isConfirmedDelivery(d, now) &&
    (!liveOnly || (d.origin === 'user_created' && d.impactReceipt?.isDemoData === false))));
}
