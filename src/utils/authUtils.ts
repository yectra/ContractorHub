import { fetchAuthSession, signOut as amplifySignOut, type AuthTokens } from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';

const FORCE_REFRESH_COOLDOWN_MS = 8_000;
const RATE_LIMIT_BACKOFF_MS = 30_000;

export interface SafeAuthTokensResult {
  tokens: AuthTokens | null;
  rateLimited: boolean;
  error: unknown;
}

let inflightTokenPromise: Promise<SafeAuthTokensResult> | null = null;
let inflightForceRefresh = false;
let lastForceRefreshAt = 0;
let rateLimitedUntil = 0;

export function isCognitoRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    name?: string;
    code?: string;
    statusCode?: number;
    message?: string;
    $metadata?: { httpStatusCode?: number };
  };
  if (e.$metadata?.httpStatusCode === 429 || e.statusCode === 429) return true;
  const nameOrCode = `${e.name ?? ''} ${e.code ?? ''}`;
  if (/TooManyRequests|LimitExceeded|Throttling/i.test(nameOrCode)) return true;
  const msg = typeof e.message === 'string' ? e.message : '';
  return /too many requests|rate exceeded|throttl|limit exceeded|\b429\b/i.test(msg);
}

export function resetAuthTokenCooldown(): void {
  lastForceRefreshAt = 0;
  rateLimitedUntil = 0;
}

async function readTokensWithoutIdentityPool(forceRefresh: boolean): Promise<AuthTokens | null> {
  // Query User Pool tokens directly so Cognito Identity Pool rate limits/400s cannot block JWT reads.
  const directTokens = await cognitoUserPoolsTokenProvider.getTokens({ forceRefresh });
  if (directTokens?.accessToken || directTokens?.idToken) {
    return directTokens;
  }
  const session = await fetchAuthSession({ forceRefresh });
  return session.tokens ?? null;
}

/**
 * Coalesces concurrent token reads, enforces a cooldown between `forceRefresh: true`
 * requests, backs off on 429/TooManyRequestsException, and falls back to cached tokens.
 */
export async function fetchAuthTokensSafely(options?: {
  forceRefresh?: boolean;
  bypassCooldown?: boolean;
}): Promise<SafeAuthTokensResult> {
  const requestedForce = Boolean(options?.forceRefresh);
  const now = Date.now();
  const inRateLimitBackoff = now < rateLimitedUntil;

  let shouldForce = false;
  if (requestedForce && !inRateLimitBackoff) {
    if (options?.bypassCooldown || now - lastForceRefreshAt >= FORCE_REFRESH_COOLDOWN_MS) {
      shouldForce = true;
    }
  }

  if (inflightTokenPromise) {
    if (!shouldForce || inflightForceRefresh) {
      return inflightTokenPromise;
    }
    try {
      await inflightTokenPromise;
    } catch {
      // Proceed to forced refresh after passive read settles
    }
  }

  const runFetch = async (): Promise<SafeAuthTokensResult> => {
    if (shouldForce) {
      lastForceRefreshAt = Date.now();
    }
    try {
      const tokens = await readTokensWithoutIdentityPool(shouldForce);
      return { tokens, rateLimited: inRateLimitBackoff, error: null };
    } catch (err) {
      const rateLimited = isCognitoRateLimitError(err);
      if (rateLimited) {
        rateLimitedUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
      }
      // Always salvage cached tokens without forceRefresh on transient/Identity/rate-limit errors
      try {
        const cached = await readTokensWithoutIdentityPool(false);
        return { tokens: cached, rateLimited, error: err };
      } catch {
        return { tokens: null, rateLimited, error: err };
      }
    }
  };

  inflightForceRefresh = shouldForce;
  const promise = runFetch().finally(() => {
    inflightTokenPromise = null;
    inflightForceRefresh = false;
  });
  inflightTokenPromise = promise;
  return promise;
}

/**
 * Parses `cognito:groups` claims from array, JSON-array string, or delimited string forms.
 */
export function parseCognitoGroups(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((g) => String(g).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((g) => String(g).trim()).filter(Boolean);
        }
      } catch {
        // Fall through to delimiter split
      }
    }
    return trimmed
      .replace(/^\[|\]$/g, '')
      .split(/[\s,]+/)
      .map((g) => g.replace(/^["']|["']$/g, '').trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Extracts tenant organizationId and scoped admin/tech role flags from group names.
 */
export function parseTenantGroups(groups: string[]): {
  organizationId: string | null;
  isOrgAdmin: boolean;
  isOrgTech: boolean;
} {
  let organizationId: string | null = null;
  let isOrgAdmin = false;
  let isOrgTech = false;

  for (const raw of groups) {
    const g = raw.trim();
    const adminMatch = g.match(/^org:([^:]+):admin$/);
    if (adminMatch) {
      organizationId = adminMatch[1];
      isOrgAdmin = true;
    }
    const techMatch = g.match(/^org:([^:]+):tech$/);
    if (techMatch) {
      if (!organizationId) organizationId = techMatch[1];
      isOrgTech = true;
    }
  }

  return { organizationId, isOrgAdmin, isOrgTech };
}

/**
 * Completely purges all local storage keys, session storage, and cached tokens,
 * signs out from AWS Amplify Auth, and forces a full-page browser redirect to `/`
 * to eliminate all stale in-memory state.
 */
export async function clearAuthSessionAndRedirect(
  customSignOut?: () => Promise<void> | void
): Promise<void> {
  resetAuthTokenCooldown();
  try {
    if (typeof customSignOut === 'function') {
      await customSignOut();
    } else {
      await amplifySignOut();
    }
  } catch (authErr) {
    console.warn('[Auth] Primary signOut failed, attempting amplifySignOut fallback:', authErr);
    try {
      await amplifySignOut();
    } catch (fallbackErr) {
      console.warn('[Auth] Direct amplifySignOut fallback failed:', fallbackErr);
    }
  } finally {
    try {
      // 1. Wipe sessionStorage completely
      sessionStorage.clear();

      // 2. Wipe standard application mock caches
      const standardCacheKeys = [
        'mock_technicians',
        'mock_service_requests',
        'mock_scheduled_jobs',
        'mock_clients',
        'mock_users',
        'sr_scheduled_date_map',
      ];
      standardCacheKeys.forEach((key) => localStorage.removeItem(key));

      // 3. Purge all Amplify, Cognito, tenant, job, and role tokens from localStorage
      const keysToPurge: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith('CognitoIdentityServiceProvider') ||
            key.startsWith('amplify') ||
            key.startsWith('@aws-amplify') ||
            key.startsWith('auth') ||
            key.startsWith('org_') ||
            key.startsWith('mock_') ||
            key.startsWith('checklist_job_') ||
            key.startsWith('photos_job_') ||
            key.startsWith('upload_queue_') ||
            key.startsWith('comments_job_') ||
            key.startsWith('comment_job_') ||
            key.startsWith('job_activity_') ||
            key.includes('role') ||
            key.includes('token'))
        ) {
          keysToPurge.push(key);
        }
      }
      keysToPurge.forEach((k) => localStorage.removeItem(k));
    } catch (storageErr) {
      console.error('[Auth] Error clearing storage during logout:', storageErr);
    }

    // 4. Force a clean hard reload to root `/` to clear all JavaScript memory and prevent stale role state
    window.location.href = '/';
  }
}
