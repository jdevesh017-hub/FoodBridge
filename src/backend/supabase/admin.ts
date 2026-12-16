import type { ImpactStatistics } from '../../types';
import { getSupabasePublicConfig } from '../config';
import { createFoodBridgeSupabaseClient } from './supabaseClient';

export interface Participant {
  id: string;
  full_name: string;
  email: string;
  role: 'donor' | 'ngo' | 'volunteer';
  status: 'pending' | 'verified' | 'rejected' | 'suspended';
  address: string;
  phone: string;
  confirmed: boolean;
  created_at: string;
  organization: string | null;
  organization_type: string | null;
  ngo_registration_number: string | null;
  service_radius_km: number | null;
  last_reason: string | null;
}

interface Handoff { name: string; status: string; at: string }

export interface Lot {
  id: string;
  food_name: string;
  donor: string;
  created_at: string;
  status: string;
  donor_estimated_kg: number;
  pickup_confirmed_kg: number | null;
  pickup_window_end: string;
  reservations: Handoff[] | null;
  assignments: Handoff[] | null;
  receipt_code: string | null;
  delivered_kg: number | null;
  delivered_at: string | null;
  receiving_supervisor_name: string | null;
  issue_type: string | null;
  details: string | null;
  reporter_name_snapshot: string | null;
  reported_at: string | null;
  actual_weight_received_kg: number | null;
  resolution_status: string | null;
  resolved_at: string | null;
  resolution: string | null;
}

export interface Snapshot { users: Participant[]; donations: Lot[]; impact: ImpactStatistics }
export type Decision = 'approve' | 'reject' | 'suspend' | 'reactivate' | 'resolve';

export function createAdminSession() {
  // Separate, memory-only session. No participant session or URL callback is consumed.
  const client = createFoodBridgeSupabaseClient(getSupabasePublicConfig(), {
    persistSession: false, detectSessionInUrl: false, autoRefreshToken: true,
  });
  return {
    async login(email: string, password: string) {
      const {error} = await client.auth.signInWithPassword({email, password});
      if (error) throw new Error('Check your administrator credentials and try again.');
    },
    async load(): Promise<Snapshot> {
      const {data, error} = await client.rpc('admin_dashboard');
      if (error || !data) throw new Error(error?.code === '42501'
        ? 'Administrator access required.' : 'Unable to load administration data. Sign in to retry.');
      return data;
    },
    async decide(id: string, action: Decision, reason: string) {
      const {error} = action === 'resolve'
        ? await client.rpc('admin_resolve_dispute', {p_donation: id, p_reason: reason})
        : await client.rpc('admin_review_account', {p_user: id, p_action: action, p_reason: reason});
      if (error) throw error;
    },
    onLogout(clear: () => void) {
      const {data} = client.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_OUT') clear();
      });
      return () => data.subscription.unsubscribe();
    },
    logout: () => client.auth.signOut({scope: 'local'}),
  };
}
