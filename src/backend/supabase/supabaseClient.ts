import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { SupabasePublicConfig } from '../config';

/**
 * Official @supabase/supabase-js client factory.
 * Supports both newer Supabase publishable keys (sb_publishable_*) and legacy anon JWTs,
 * using PKCE flow and browser session persistence when running in 'supabase' mode.
 */
export function createFoodBridgeSupabaseClient(
  config: SupabasePublicConfig,
  options?: {
    persistSession?: boolean;
    autoRefreshToken?: boolean;
    detectSessionInUrl?: boolean;
    storage?: {
      getItem: (key: string) => string | null;
      setItem: (key: string, value: string) => void;
      removeItem: (key: string) => void;
    };
  }
): SupabaseClient {
  const isBrowser = typeof window !== 'undefined';
  return createClient(config.url, config.anonKey, {
    auth: {
      flowType: 'pkce',
      autoRefreshToken: options?.autoRefreshToken ?? isBrowser,
      persistSession: options?.persistSession ?? isBrowser,
      detectSessionInUrl: options?.detectSessionInUrl ?? isBrowser,
      ...(options?.storage ? { storage: options.storage } : {}),
    },
  });
}
