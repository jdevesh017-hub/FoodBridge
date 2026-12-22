import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceFix, point } from '../utils/deviceLocation';
import { shouldPublish, watchDelivery } from '../hooks/useDeliveryGps';
import { mapSupabaseDonationRow } from '../backend/supabase/donationMapper';

describe('delivery GPS', () => {
  it('accepts the equator and prime meridian while rejecting missing and invalid pins', () => {
    expect(point(0, 73)).toEqual([0, 73]);
    expect(point(45, 0)).toEqual([45, 0]);
    expect(point(undefined, 73)).toBeUndefined();
    expect(point(45, undefined)).toBeUndefined();
    expect(point(91, 0)).toBeUndefined();
    expect(point(0, -181)).toBeUndefined();
    expect(point(NaN, Infinity)).toBeUndefined();
  });

  it('requires a recent, valid measurement, including accuracy', () => {
    const read = (accuracy: number, age: number) => deviceFix({
      coords: { latitude: 19, longitude: 72, accuracy }, timestamp: Date.now() - age,
    } as GeolocationPosition);
    expect(read(12, 100)).toMatchObject({ lat: 19, lng: 72, accuracy: 12 });
    for (const bad of [0, -1, NaN, Infinity, 5001]) expect(read(bad, 100)).toBeUndefined();
    expect(read(12, 21000)).toBeUndefined();
    expect(read(12, -6000)).toBeUndefined();
  });

  it('filters jitter and limits movement writes while requiring a fresh stationary fix', () => {
    const first = { lat: 19, lng: 72, timestamp: 100, accuracy: 12 };
    const moved = { ...first, lat: 19.00015, timestamp: 12100 };
    expect(shouldPublish(undefined, first, 0)).toBe(true);
    expect(shouldPublish(first, moved, 11999)).toBe(false);
    expect(shouldPublish(first, moved, 12000)).toBe(true);
    expect(shouldPublish(first, { ...moved, accuracy: 100 }, 12000)).toBe(false);
    expect(shouldPublish(first, first, 30000)).toBe(false);
    expect(shouldPublish(first, { ...first, timestamp: 24100 }, 24000)).toBe(true);
  });

  it('never binds a completed or cancelled assignment to live tracking', () => {
    const row = (status: string) => mapSupabaseDonationRow({
      status: 'assigned', volunteer_assignments: [{ id: 'trip', status }],
    });
    expect(row('active').assignmentId).toBe('trip');
    for (const state of ['completed', 'disputed', 'cancelled_by_volunteer', 'pickup_failed']) {
      expect(row(state).assignmentId).toBeUndefined();
    }
  });
});

const request = vi.hoisted(() => vi.fn());
vi.mock('../backend/runtimeLoader', () => ({
  getBackendProviderAsync: async () => ({ gps: { request, onSignOut: () => () => {} } }),
}));

describe('volunteer consent', () => {
  let success: PositionCallback;
  let failure: PositionErrorCallback;
  const clearWatch = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    const events = new EventTarget();
    vi.stubGlobal('window', Object.assign(events, { setInterval, clearInterval }));
    vi.stubGlobal('navigator', {
      onLine: true,
      geolocation: {
        watchPosition(ok: PositionCallback, error: PositionErrorCallback) {
          success = ok;
          failure = error;
          return 0;
        },
        clearWatch,
        getCurrentPosition: vi.fn(),
      },
    });
    request.mockResolvedValue({ state: 'stopped' });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  const measure = () => success({
    coords: { latitude: 19, longitude: 72, accuracy: 8 }, timestamp: Date.now(),
  } as GeolocationPosition);

  it('sends nothing on denial and ignores callbacks after the watch is cleared', async () => {
    const end = vi.fn();
    watchDelivery('trip', vi.fn(), end);
    failure({ code: 1 } as GeolocationPositionError);
    measure();
    await vi.advanceTimersByTimeAsync(30000);
    expect(end).toHaveBeenCalledWith(expect.stringContaining('denied'));
    expect(clearWatch).toHaveBeenCalledWith(0);
    expect(request).not.toHaveBeenCalled();
  });

  it('revokes a late consent response without ever publishing', async () => {
    let finish!: (value: unknown) => void;
    request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const stop = watchDelivery('trip', vi.fn(), vi.fn());
    measure();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledWith('trip', 'start');
    stop();
    finish({ state: 'started', consent: 'one' });
    await vi.advanceTimersByTimeAsync(0);
    expect(request.mock.calls).toEqual([['trip', 'start'], ['trip', 'stop', 'one']]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('backs off on connection errors and never restarts after withdrawal', async () => {
    request.mockResolvedValueOnce({ state: 'started', consent: 'one' })
      .mockRejectedValueOnce(new Error('Connection lost'));
    const stop = watchDelivery('trip', vi.fn(), vi.fn());
    measure();
    await vi.advanceTimersByTimeAsync(10000);
    measure();
    expect(request).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(new Event('online'));
    measure();
    await vi.advanceTimersByTimeAsync(60000);
    expect(request.mock.calls.map(call => call[1])).toEqual(['start', 'publish', 'stop']);
    expect(clearWatch).toHaveBeenCalledWith(0);
  });
});
