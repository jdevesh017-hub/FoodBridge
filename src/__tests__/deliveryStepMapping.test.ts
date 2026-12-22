import { describe, it, expect } from 'vitest';
import { DonationStatus } from '../types';
import {
  DELIVERY_STEPS,
  getDeliveryStepInfo,
} from '../utils/deliveryStepMapping';

describe('deliveryStepMapping Utility', () => {
  const allStatuses: DonationStatus[] = [
    'available',
    'locking',
    'reserved',
    'assigned',
    'arrived_at_donor',
    'picked_up',
    'in_transit',
    'awaiting_ngo_confirmation',
    'delivered',
    'cancelled_by_donor',
    'cancelled_by_ngo',
    'volunteer_cancelled',
    'pickup_failed',
    'delivery_issue',
    'disputed',
  ];

  it('contains exactly 4 sequential delivery steps matching requirements', () => {
    expect(DELIVERY_STEPS).toHaveLength(4);
    expect(DELIVERY_STEPS.map((s) => s.id)).toEqual([
      'reserved',
      'assigned',
      'picked_up',
      'delivered',
    ]);
  });

  it('maps every single donation status to its step index without errors', () => {
    for (const status of allStatuses) {
      const info = getDeliveryStepInfo(status);
      expect(info).toBeDefined();
      expect(typeof info.stepIndex).toBe('number');
      expect(typeof info.stepNumber).toBe('number');
      expect(typeof info.stepLabel).toBe('string');
      expect(info.stepLabel.length).toBeGreaterThan(0);
    }
  });

  it('correctly maps 4 active delivery milestone statuses', () => {
    // Step 1: Reserved
    const reservedInfo = getDeliveryStepInfo('reserved');
    expect(reservedInfo.stepIndex).toBe(0);
    expect(reservedInfo.stepNumber).toBe(1);
    expect(reservedInfo.isComplete).toBe(false);

    // Step 2: Courier Assigned & Arrived at Kitchen
    const assignedInfo = getDeliveryStepInfo('assigned');
    expect(assignedInfo.stepIndex).toBe(1);
    expect(assignedInfo.stepNumber).toBe(2);

    const arrivedInfo = getDeliveryStepInfo('arrived_at_donor');
    expect(arrivedInfo.stepIndex).toBe(1);
    expect(arrivedInfo.stepNumber).toBe(2);

    // Step 3: Picked Up / In Transit / Arrived at NGO
    const pickedUpInfo = getDeliveryStepInfo('picked_up');
    expect(pickedUpInfo.stepIndex).toBe(2);
    expect(pickedUpInfo.stepNumber).toBe(3);

    const inTransitInfo = getDeliveryStepInfo('in_transit');
    expect(inTransitInfo.stepIndex).toBe(2);
    expect(inTransitInfo.stepNumber).toBe(3);

    const awaitingInfo = getDeliveryStepInfo('awaiting_ngo_confirmation');
    expect(awaitingInfo.stepIndex).toBe(2);
    expect(awaitingInfo.stepNumber).toBe(3);

    // Step 4: Delivered
    const deliveredInfo = getDeliveryStepInfo('delivered');
    expect(deliveredInfo.stepIndex).toBe(3);
    expect(deliveredInfo.stepNumber).toBe(4);
    expect(deliveredInfo.isComplete).toBe(true);
  });

  it('handles cancellation and exception states safely', () => {
    const cancelledDonor = getDeliveryStepInfo('cancelled_by_donor');
    expect(cancelledDonor.stepIndex).toBe(-1);
    expect(cancelledDonor.isCancelled).toBe(true);

    const failed = getDeliveryStepInfo('pickup_failed');
    expect(failed.stepIndex).toBe(-1);
    expect(failed.isException).toBe(true);

    const disputed = getDeliveryStepInfo('disputed');
    expect(disputed.stepIndex).toBe(3);
    expect(disputed.isComplete).toBe(true);
    expect(disputed.isException).toBe(true);
  });

  it('never derives a courier position from a delivery status', () => {
    for (const status of allStatuses) {
      expect(getDeliveryStepInfo(status)).not.toHaveProperty('courierLocationPhase');
    }
  });
});
