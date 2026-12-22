import type { SupabaseClient } from '@supabase/supabase-js';
import type { DeviceFix } from '../../utils/deviceLocation';

type Reply =
  | { state: 'started'; consent: string }
  | { state: 'busy' | 'stopped' | 'throttled' }
  | { state: 'position'; lat: number; lng: number; accuracy: number; measuredAt: string; ageMs: number };

export type DeliveryGps = ReturnType<typeof createDeliveryGps>;

export function createDeliveryGps(client: SupabaseClient) {
  async function request(assignment: string, action: 'read' | 'start' | 'publish' | 'stop', consent?: string, fix?: DeviceFix) {
    const { data, error, status } = await client.rpc('delivery_location', {
      p_assignment: assignment, p_action: action, p_consent: consent,
      p_lat: fix?.lat, p_lng: fix?.lng, p_accuracy: fix?.accuracy,
      p_measured_at: fix && new Date(fix.timestamp).toISOString(),
    }).abortSignal(AbortSignal.timeout(10000));
    if (error) {
      if (!status || status >= 500) throw new Error('Connection lost');
      throw new Error(error.code === '22023' ? 'Invalid GPS reading. Check your device clock.' : 'Sharing no longer authorized or expired.');
    }
    return data as Reply;
  }
  // Allow Sign Out to withdraw consent before Supabase invalidates the session.
  let withdraw: (() => Promise<void>) | undefined;
  return {
    request,
    onSignOut(callback: () => Promise<void>) {
      withdraw = callback;
      return () => { if (withdraw === callback) withdraw = undefined; };
    },
    async stopSharing() { await withdraw?.(); },
  };
}
