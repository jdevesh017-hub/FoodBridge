import { BackendOperationError, SupabasePublicConfig } from '../config';

export interface SupabaseSessionTokens {
  accessToken: string;
}

/**
 * Lightweight PostgREST / RPC HTTP client using only public Supabase config (URL + anon key).
 * Raises explicit BackendOperationError on any transport or database error without fallback.
 */
export class SupabaseHttpClient {
  private readonly config: SupabasePublicConfig;
  private accessToken: string | null = null;

  constructor(config: SupabasePublicConfig) {
    this.config = config;
  }

  public setAccessToken(token: string | null): void {
    this.accessToken = token;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const isPublishableKey = this.config.anonKey.startsWith('sb_publishable_');
    const headers: Record<string, string> = {
      apikey: this.config.anonKey,
      'Content-Type': 'application/json',
      ...extra,
    };

    // Legacy anon keys are JWTs and use Authorization: Bearer <anonKey>;
    // Newer sb_publishable_* keys are non-JWTs and only send Bearer when a user session JWT is active.
    if (this.accessToken) {
      headers.Authorization = `Bearer ${this.accessToken}`;
    } else if (!isPublishableKey) {
      headers.Authorization = `Bearer ${this.config.anonKey}`;
    }

    return headers;
  }

  public async rest<T>(
    pathWithQuery: string,
    init: {
      method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      prefer?: string;
    } = {}
  ): Promise<T> {
    const method = init.method || 'GET';
    const headers = this.buildHeaders(init.prefer ? { Prefer: init.prefer } : undefined);

    let response: Response;
    try {
      response = await fetch(`${this.config.url}/rest/v1/${pathWithQuery.replace(/^\/+/, '')}`, {
        method,
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
    } catch (err) {
      throw new BackendOperationError(
        `Supabase network request failed: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      const msg =
        (errObj?.message as string) ||
        (errObj?.error_description as string) ||
        (errObj?.hint as string) ||
        `Supabase REST error (${response.status})`;
      throw new BackendOperationError(msg, response.status, errObj?.code as string | undefined);
    }

    return parsed as T;
  }

  public async rpc<T>(fnName: string, params: Record<string, unknown> = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.config.url}/rest/v1/rpc/${fnName}`, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(params),
      });
    } catch (err) {
      throw new BackendOperationError(
        `Supabase RPC "${fnName}" failed: ${err instanceof Error ? err.message : 'Network error'}`
      );
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!response.ok) {
      const errObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      const msg = (errObj?.message as string) || `Supabase RPC "${fnName}" failed (${response.status})`;
      throw new BackendOperationError(msg, response.status, errObj?.code as string | undefined);
    }

    return parsed as T;
  }
}
