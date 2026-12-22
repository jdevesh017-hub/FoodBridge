import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createRefreshSubscriber } from '../backend/supabase/realtimeRefresh';

function setup() {
  vi.useFakeTimers();
  const channels = new Map<string, Record<string, () => void>>();
  const client = {
    channel(topic: string, options: { config: { private: boolean } }) {
      expect(options.config.private).toBe(true);
      expect(channels.has(topic)).toBe(false);
      const events: Record<string, () => void> = {};
      channels.set(topic, events);
      return {
        topic,
        on(type: string, filter: { event: string }, callback: () => void) {
          expect(type).toBe('broadcast');
          events[filter.event] = callback;
        },
        subscribe(callback: (status: string) => void) {
          events.join = () => callback('SUBSCRIBED');
        },
      };
    },
    async removeChannel({ topic }: { topic: string }) {
      await Promise.resolve();
      channels.delete(topic);
    },
  };
  return { channels, subscribe: createRefreshSubscriber(client as unknown as SupabaseClient), refresh: vi.fn() };
}

afterEach(() => { vi.useRealTimers(); });

describe('Realtime refresh hints', () => {
  it('combines related pool and participant messages and never polls while idle', async () => {
    const { channels, subscribe, refresh } = setup();
    const stop = subscribe({ id: 'a', role: 'ngo' }, refresh);
    await vi.advanceTimersByTimeAsync(0);
    const owner = channels.get('fb:user:a')!;
    const pool = channels.get('fb:pool:ngo')!;
    pool.refresh();
    owner.refresh();
    pool.refresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(refresh.mock.calls).toEqual([['account']]);
    owner.demand();
    await vi.advanceTimersByTimeAsync(500);
    pool.refresh();
    await vi.advanceTimersByTimeAsync(500);
    expect(refresh.mock.calls).toEqual([['account'], ['demand'], ['pool']]);
    stop();
  });

  it('delivers GPS hints only on the private account channel and ignores late hints', async () => {
    const { channels, subscribe, refresh } = setup();
    const stop = subscribe({ id: 'n', role: 'ngo' }, refresh);
    await vi.advanceTimersByTimeAsync(0);
    const account = channels.get('fb:user:n')!;
    expect(channels.get('fb:pool:ngo')!.gps).toBeUndefined();
    account.gps();
    stop();
    account.gps();
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh.mock.calls).toEqual([['gps']]);
  });

  it('reconciles after reconnect and ignores timers and late callbacks after logout', async () => {
    const { channels, subscribe, refresh } = setup();
    const stop = subscribe({ id: 'v', role: 'volunteer' }, refresh);
    await vi.advanceTimersByTimeAsync(0);
    const old = channels.get('fb:user:v')!;
    for (let i = 0; i < 2; i++) {
      old.join();
      channels.get('fb:pool:volunteer')!.join();
      await vi.advanceTimersByTimeAsync(500);
    }
    old.refresh();
    stop();
    old.refresh();
    await vi.advanceTimersByTimeAsync(1000);
    expect(channels.size).toBe(0);
    expect(refresh.mock.calls).toEqual([['account'], ['account']]);
  });

  it('survives StrictMode and a same-role account switch during channel teardown', async () => {
    const { channels, subscribe, refresh } = setup();
    subscribe({ id: 'a', role: 'ngo' }, refresh)();
    const stop = subscribe({ id: 'a', role: 'ngo' }, refresh);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    const next = subscribe({ id: 'b', role: 'ngo' }, refresh);
    await vi.advanceTimersByTimeAsync(0);
    expect([...channels.keys()].sort()).toEqual(['fb:pool:ngo', 'fb:user:b']);
    next();
  });

  it('limits donors to their own account and keeps aggregate refresh separate', async () => {
    const { channels, subscribe, refresh } = setup();
    const donor = subscribe({ id: 'd', role: 'donor' }, refresh);
    const impact = subscribe('impact', refresh);
    await vi.advanceTimersByTimeAsync(0);
    expect([...channels.keys()].sort()).toEqual(['fb:impact', 'fb:user:d']);
    channels.get('fb:impact')!.refresh();
    await vi.advanceTimersByTimeAsync(500);
    expect(refresh.mock.calls).toEqual([['impact']]);
    impact();
    donor();
  });
});
