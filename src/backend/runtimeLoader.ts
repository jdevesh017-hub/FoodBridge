import {
  BackendMode,
  getSupabasePublicConfig,
  resolveBackendMode,
} from './config';
import { IBackendProvider } from './types';

let cachedAsyncProvider: IBackendProvider | null = null;
let cachedEnvKey: string | null = null;

/**
 * Code-split async backend loader for browser runtime so @supabase/supabase-js
 * stays out of the initial local_demo bundle when VITE_BACKEND_MODE='local_demo'.
 * Never falls back to localStorage on configuration or runtime failure.
 */
export async function getBackendProviderAsync(
  env: Record<string, string | boolean | undefined> = import.meta.env
): Promise<IBackendProvider> {
  const mode: BackendMode = resolveBackendMode(env);
  const key =
    mode === 'supabase'
      ? `supabase:${String(env.VITE_SUPABASE_URL || '')}:${String(
          env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || ''
        )}`
      : 'local_demo';

  if (cachedAsyncProvider && cachedEnvKey === key) {
    return cachedAsyncProvider;
  }

  if (mode === 'supabase') {
    const supabaseConfig = getSupabasePublicConfig(env);
    const mod = await import('./supabase/SupabaseBackendProvider');
    cachedAsyncProvider = new mod.SupabaseBackendProvider(supabaseConfig);
  } else {
    const mod = await import('./localDemo/LocalDemoBackendProvider');
    cachedAsyncProvider = new mod.LocalDemoBackendProvider();
  }

  cachedEnvKey = key;
  return cachedAsyncProvider;
}

export function resetBackendProviderForTests(): void {
  cachedAsyncProvider = null;
  cachedEnvKey = null;
}
