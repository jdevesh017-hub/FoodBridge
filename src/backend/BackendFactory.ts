import {
  BackendMode,
  getSupabasePublicConfig,
  resolveBackendMode,
} from './config';
import { LocalDemoBackendProvider } from './localDemo/LocalDemoBackendProvider';
import { SupabaseBackendProvider } from './supabase/SupabaseBackendProvider';
import { IBackendProvider } from './types';

let cachedAsyncProvider: IBackendProvider | null = null;
let cachedEnvKey: string | null = null;

/**
 * Synchronous factory retained for server/Node integration tests.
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

/**
 * Code-split async backend loader for browser runtime so @supabase/supabase-js
 * stays out of the initial local_demo bundle when VITE_BACKEND_MODE='local_demo'.
 */
export { getBackendProviderAsync, resetBackendProviderForTests } from './runtimeLoader';
