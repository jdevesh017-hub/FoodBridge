/**
 * FoodBridge Backend Runtime Configuration
 * Supports two isolated modes:
 * - 'local_demo': Browser localStorage prototype mode for offline development and demos
 * - 'supabase': Multi-user PostgreSQL + Supabase Auth backend mode
 *
 * Strictly forbids silently falling back to localStorage when 'supabase' mode is misconfigured or failing.
 */

export type BackendMode = 'local_demo' | 'supabase';

export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

export class BackendConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackendConfigurationError';
  }
}

export class BackendOperationError extends Error {
  public readonly statusCode?: number;
  public readonly code?: string;

  constructor(message: string, statusCode?: number, code?: string) {
    super(message);
    this.name = 'BackendOperationError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Resolves the configured backend mode from environment variables.
 * Defaults to 'local_demo' unless explicitly set to 'supabase'.
 */
export function resolveBackendMode(env: Record<string, string | boolean | undefined> = import.meta.env): BackendMode {
  const rawMode = typeof env.VITE_BACKEND_MODE === 'string' ? env.VITE_BACKEND_MODE.trim().toLowerCase() : '';
  if (!rawMode || rawMode === 'local_demo' || rawMode === 'local' || rawMode === 'demo') {
    return 'local_demo';
  }
  if (rawMode === 'supabase') {
    return 'supabase';
  }
  throw new BackendConfigurationError(
    `Unsupported VITE_BACKEND_MODE value "${rawMode}". Expected "local_demo" or "supabase".`
  );
}

/**
 * Validates that public Supabase configuration is present and does not accidentally contain
 * server-only secrets (such as service_role JWTs or database passwords).
 */
export function getSupabasePublicConfig(
  env: Record<string, string | boolean | undefined> = import.meta.env
): SupabasePublicConfig {
  const url = typeof env.VITE_SUPABASE_URL === 'string' ? env.VITE_SUPABASE_URL.trim().replace(/\/+$/, '') : '';
  const publishableKey =
    typeof env.VITE_SUPABASE_PUBLISHABLE_KEY === 'string' ? env.VITE_SUPABASE_PUBLISHABLE_KEY.trim() : '';
  const legacyAnonKey =
    typeof env.VITE_SUPABASE_ANON_KEY === 'string' ? env.VITE_SUPABASE_ANON_KEY.trim() : '';
  const anonKey = publishableKey || legacyAnonKey;

  if (!url) {
    throw new BackendConfigurationError(
      'Supabase backend mode requires VITE_SUPABASE_URL to be configured.'
    );
  }
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url)) {
    throw new BackendConfigurationError(
      `VITE_SUPABASE_URL ("${url}") must be a valid https://<project-ref>.supabase.co or local Supabase URL.`
    );
  }

  if (!anonKey) {
    throw new BackendConfigurationError(
      'Supabase backend mode requires VITE_SUPABASE_PUBLISHABLE_KEY or VITE_SUPABASE_ANON_KEY to be configured.'
    );
  }

  // Reject any accidental exposure of Supabase service_role, sb_secret_, or Postgres secrets in frontend env
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('VITE_') && /SERVICE_ROLE|SECRET_KEY|DB_PASS|DATABASE_URL|POSTGRES_PASSWORD/i.test(key)) {
      throw new BackendConfigurationError(
        `Security violation: Server-side secret variable "${key}" must never use the VITE_ prefix.`
      );
    }
    if (
      (key === 'VITE_SUPABASE_ANON_KEY' || key === 'VITE_SUPABASE_PUBLISHABLE_KEY') &&
      typeof value === 'string' &&
      (value.includes('service_role') || value.startsWith('sb_secret_'))
    ) {
      throw new BackendConfigurationError(
        `Security violation: Secret/service_role credential detected in ${key}.`
      );
    }
  }

  return { url, anonKey };
}
