import {
  BackendMode,
  getSupabasePublicConfig,
  resolveBackendMode,
} from './config';
import { LocalDemoBackendProvider } from './localDemo/LocalDemoBackendProvider';
import { SupabaseBackendProvider } from './supabase/SupabaseBackendProvider';
import { IBackendProvider } from './types';

/**
 * Selects the configured backend provider without silently falling back to localStorage
 * when 'supabase' mode is chosen.
 */
export function createBackendProvider(
  env: Record<string, string | boolean | undefined> = import.meta.env
): IBackendProvider {
  const mode: BackendMode = resolveBackendMode(env);

  if (mode === 'supabase') {
    const supabaseConfig = getSupabasePublicConfig(env);
    return new SupabaseBackendProvider(supabaseConfig);
  }

  return new LocalDemoBackendProvider();
}
