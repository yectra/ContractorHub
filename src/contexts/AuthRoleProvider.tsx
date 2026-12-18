import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { fetchUserAttributes } from 'aws-amplify/auth';
import { Hub } from 'aws-amplify/utils';
import { useAuthenticator } from '@aws-amplify/ui-react';
import { AuthRoleContext, type UserRole } from './AuthRoleContext';
import {
  clearAuthSessionAndRedirect,
  fetchAuthTokensSafely,
  isCognitoRateLimitError,
  parseCognitoGroups,
  parseTenantGroups,
  resetAuthTokenCooldown,
} from '../utils/authUtils';
import {
  clearActiveTenantContext,
  organizationAPI,
  setActiveTenantContext,
  userProfileAPI,
} from '../services/api';

function extractClaimString(
  accessPayload: Record<string, unknown> | undefined,
  idPayload: Record<string, unknown> | undefined,
  keys: string[]
): string | null {
  for (const key of keys) {
    const accVal = accessPayload?.[key];
    if (typeof accVal === 'string' && accVal.trim()) return accVal.trim();
    const idVal = idPayload?.[key];
    if (typeof idVal === 'string' && idVal.trim()) return idVal.trim();
  }
  return null;
}

export function AuthRoleProvider({ children }: { children: ReactNode }) {
  const { authStatus, signOut } = useAuthenticator((context) => [context.authStatus, context.signOut]);
  const [role, setRoleState] = useState<UserRole>(null);
  const [groups, setGroupsState] = useState<string[]>([]);
  const [userEmailState, setUserEmailState] = useState<string | null>(null);
  const [userSubState, setUserSubState] = useState<string | null>(null);
  const [organizationIdState, setOrganizationIdState] = useState<string | null>(null);
  const [organizationNameState, setOrganizationNameState] = useState<string | null>(null);
  const [orgStatusState, setOrgStatusState] = useState<string | null>(null);
  const [needsOnboardingState, setNeedsOnboardingState] = useState<boolean>(false);
  const [isLoading, setIsLoadingState] = useState<boolean>(true);
  const [error, setErrorState] = useState<string | null>(null);

  const activeFetchPromiseRef = useRef<Promise<UserRole> | null>(null);
  const activeForceRefreshRef = useRef<boolean>(false);
  const isMountedRef = useRef(true);

  const setRole = useCallback((newRole: UserRole) => {
    setRoleState((prev) => (prev !== newRole ? newRole : prev));
  }, []);

  const setGroups = useCallback((newGroups: string[]) => {
    setGroupsState((prev) => {
      if (prev.length === newGroups.length && prev.every((g, i) => g === newGroups[i])) {
        return prev;
      }
      return newGroups;
    });
  }, []);

  const setIsLoading = useCallback((loading: boolean) => {
    setIsLoadingState((prev) => (prev !== loading ? loading : prev));
  }, []);

  const setError = useCallback((newError: string | null) => {
    setErrorState((prev) => (prev !== newError ? newError : prev));
  }, []);

  const resetAuthState = useCallback(() => {
    resetAuthTokenCooldown();
    setRole(null);
    setGroups([]);
    setUserEmailState(null);
    setUserSubState(null);
    setOrganizationIdState(null);
    setOrganizationNameState(null);
    setOrgStatusState(null);
    setNeedsOnboardingState(false);
    setIsLoading(false);
    setError(null);
    clearActiveTenantContext();
  }, [setRole, setGroups, setIsLoading, setError]);

  const evaluateSession = useCallback(
    async (forceRefresh = false): Promise<UserRole> => {
      if (authStatus !== 'authenticated') {
        resetAuthState();
        return null;
      }

      if (activeFetchPromiseRef.current) {
        if (!forceRefresh || activeForceRefreshRef.current) {
          return activeFetchPromiseRef.current;
        }
        try {
          await activeFetchPromiseRef.current;
        } catch {
          // Continue with coalesced forced evaluation
        }
      }

      setIsLoading(true);
      activeForceRefreshRef.current = forceRefresh;

      const fetchPromise = (async () => {
        try {
          const initialResult = await fetchAuthTokensSafely({ forceRefresh });
          if (!isMountedRef.current) return null;

          let accessToken = initialResult.tokens?.accessToken;
          let idToken = initialResult.tokens?.idToken;
          let rateLimited = initialResult.rateLimited;

          if (!accessToken && !idToken) {
            setRole(null);
            clearActiveTenantContext();
            if (rateLimited) {
              setError('Cognito rate limit reached while refreshing your session. Please wait a few seconds and try again.');
            } else if (initialResult.error && !isCognitoRateLimitError(initialResult.error)) {
              setError(
                initialResult.error instanceof Error
                  ? initialResult.error.message
                  : 'Unable to read your session tokens. Please sign out and sign back in.'
              );
            }
            return null;
          }

          const extractGroups = (
            acc: typeof accessToken,
            idt: typeof idToken
          ): string[] => {
            const accGroups = parseCognitoGroups(acc?.payload?.['cognito:groups']);
            const idGroups = parseCognitoGroups(idt?.payload?.['cognito:groups']);
            return Array.from(new Set([...accGroups, ...idGroups]));
          };

          let accessGroups = parseCognitoGroups(accessToken?.payload?.['cognito:groups']);
          let tenantFromAccessGroups = parseTenantGroups(accessGroups);
          let userGroups = extractGroups(accessToken, idToken);
          let tenantFromGroups = parseTenantGroups(userGroups);

          const resolvedSub =
            (idToken?.payload?.sub as string | undefined) ||
            (accessToken?.payload?.sub as string | undefined) ||
            null;

          let userEmail: string | undefined =
            (idToken?.payload?.email as string | undefined) ||
            (accessToken?.payload?.username as string | undefined);

          let customRole: string | undefined =
            extractClaimString(accessToken?.payload, idToken?.payload, ['orgRole', 'custom:role']) ||
            undefined;

          if ((!userEmail || !customRole) && !rateLimited) {
            try {
              const attrs = await fetchUserAttributes();
              userEmail = userEmail || attrs.email;
              customRole =
                customRole ||
                attrs['custom:role'] ||
                (attrs as Record<string, string | undefined>)['role'];
            } catch (attrErr) {
              if (isCognitoRateLimitError(attrErr)) {
                rateLimited = true;
              }
              console.warn('[AuthRole] Could not fetch user attributes from Cognito:', attrErr);
            }
          }

          let organizationId: string | null =
            tenantFromAccessGroups.organizationId ||
            tenantFromGroups.organizationId ||
            extractClaimString(accessToken?.payload, idToken?.payload, [
              'organizationId',
              'custom:organizationId',
            ]);

          let orgStatus = extractClaimString(accessToken?.payload, idToken?.payload, ['orgStatus']);

          let profileRole: string | undefined;
          // If Access Token lacks org:<id>:admin/tech group claims, inspect own UserProfile and try a cooldown-guarded refresh
          if ((!tenantFromAccessGroups.organizationId || !organizationId) && resolvedSub) {
            try {
              const ownProfile = await userProfileAPI.getOwnUserProfileBySub(resolvedSub);
              if (ownProfile?.organizationId) {
                organizationId = ownProfile.organizationId;
                orgStatus = ownProfile.status ?? orgStatus;
                profileRole = ownProfile.role ?? undefined;

                if (!tenantFromAccessGroups.organizationId && !rateLimited) {
                  const refreshedResult = await fetchAuthTokensSafely({ forceRefresh: true });
                  rateLimited = rateLimited || refreshedResult.rateLimited;
                  if (isMountedRef.current && refreshedResult.tokens) {
                    accessToken = refreshedResult.tokens.accessToken;
                    idToken = refreshedResult.tokens.idToken;
                    accessGroups = parseCognitoGroups(accessToken?.payload?.['cognito:groups']);
                    tenantFromAccessGroups = parseTenantGroups(accessGroups);
                    userGroups = extractGroups(accessToken, idToken);
                    tenantFromGroups = parseTenantGroups(userGroups);
                    organizationId =
                      tenantFromAccessGroups.organizationId ||
                      tenantFromGroups.organizationId ||
                      extractClaimString(accessToken?.payload, idToken?.payload, [
                        'organizationId',
                        'custom:organizationId',
                      ]) ||
                      organizationId;
                    orgStatus =
                      extractClaimString(accessToken?.payload, idToken?.payload, ['orgStatus']) ||
                      orgStatus;
                    customRole =
                      extractClaimString(accessToken?.payload, idToken?.payload, [
                        'orgRole',
                        'custom:role',
                      ]) || customRole;
                  }
                }
              }
            } catch {
              // User has no profile or hasn't completed onboarding yet
            }
          }

          if (!isMountedRef.current) return null;

          setGroups(userGroups);

          const tokenNeedsOnboarding =
            accessToken?.payload?.needsOnboarding === 'true' ||
            idToken?.payload?.needsOnboarding === 'true';
          const needsOnboarding = !organizationId || (tokenNeedsOnboarding && !organizationId);
          const missingAccessTokenOrgClaim = Boolean(
            organizationId &&
            orgStatus !== 'Inactive' &&
            accessToken &&
            !tenantFromAccessGroups.organizationId
          );

          // Require access-token org:<id>:admin/tech claim when a Cognito accessToken is active
          // so users do not enter /admin or /tech-dashboard only to fail AppSync mutation auth.
          let resolvedRole: UserRole = null;
          if (organizationId && orgStatus !== 'Inactive' && !missingAccessTokenOrgClaim) {
            if (tenantFromAccessGroups.isOrgAdmin || tenantFromGroups.isOrgAdmin) {
              resolvedRole = 'Admin';
            } else if (tenantFromAccessGroups.isOrgTech || tenantFromGroups.isOrgTech) {
              resolvedRole = 'Technician';
            } else {
              const hasAdminGroup = userGroups.some((g) => {
                const lower = g.trim().toLowerCase();
                return lower === 'admin' || lower === 'dispatcher' || lower === 'dispatch';
              });
              const hasTechGroup = userGroups.some((g) => {
                const lower = g.trim().toLowerCase();
                return lower === 'technician' || lower === 'tech';
              });
              const normalizedRole = (profileRole || customRole || '').trim().toLowerCase();
              const isAdminAttr =
                normalizedRole === 'admin' ||
                normalizedRole === 'dispatcher' ||
                normalizedRole === 'dispatch';
              const isTechAttr = normalizedRole === 'technician' || normalizedRole === 'tech';

              if (hasAdminGroup || isAdminAttr) {
                resolvedRole = 'Admin';
              } else if (hasTechGroup || isTechAttr) {
                resolvedRole = 'Technician';
              }
            }
          }

          // Synchronize active tenant context for API create/query/cache helpers
          setActiveTenantContext({
            organizationId,
            userSub: resolvedSub,
            role: resolvedRole,
          });

          let organizationName: string | null = null;
          if (organizationId && !missingAccessTokenOrgClaim) {
            try {
              const orgRecord = await organizationAPI.getOrganization(organizationId);
              organizationName = orgRecord?.name ?? null;
            } catch {
              organizationName = null;
            }
          }

          if (isMountedRef.current) {
            setRole(resolvedRole);
            setUserEmailState(userEmail ? userEmail.trim().toLowerCase() : null);
            setUserSubState(resolvedSub);
            setOrganizationIdState(organizationId);
            setOrganizationNameState(organizationName);
            setOrgStatusState(orgStatus);
            setNeedsOnboardingState(needsOnboarding);
            setError(
              orgStatus === 'Inactive'
                ? 'Your organization account is inactive. Contact your administrator.'
                : missingAccessTokenOrgClaim
                ? rateLimited
                  ? 'Cognito rate limit reached while refreshing your organization claim. Please wait a few seconds and click Refresh Role Session, or sign out and sign back in.'
                  : 'Your session access token does not include your organization claim yet. Please refresh your session or sign out and sign back in.'
                : null
            );
          }

          return resolvedRole;
        } catch (err) {
          if (isMountedRef.current) {
            console.error('[AuthRole] Error resolving tenant auth session:', err);
            setError(err instanceof Error ? err.message : 'Failed to retrieve user role');
            setRole(null);
            clearActiveTenantContext();
          }
          return null;
        } finally {
          activeFetchPromiseRef.current = null;
          activeForceRefreshRef.current = false;
          if (isMountedRef.current) {
            setIsLoading(false);
          }
        }
      })();

      activeFetchPromiseRef.current = fetchPromise;
      return fetchPromise;
    },
    [authStatus, resetAuthState, setRole, setGroups, setIsLoading, setError]
  );

  useEffect(() => {
    isMountedRef.current = true;

    const hubListener = Hub.listen('auth', ({ payload }) => {
      switch (payload.event) {
        case 'signedIn':
        case 'tokenRefresh':
          // Never pass forceRefresh=true on tokenRefresh/signedIn to avoid a Hub feedback loop.
          void evaluateSession(false);
          break;
        case 'signedOut':
          resetAuthState();
          break;
      }
    });

    const timer = setTimeout(() => {
      if (authStatus === 'authenticated') {
        void evaluateSession(false);
      } else {
        resetAuthState();
      }
    }, 0);

    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      hubListener();
    };
  }, [authStatus, evaluateSession, resetAuthState]);

  const logout = useCallback(async () => {
    clearActiveTenantContext();
    await clearAuthSessionAndRedirect(signOut);
  }, [signOut]);

  const value = useMemo(
    () => ({
      role,
      groups,
      userEmail: userEmailState,
      userSub: userSubState,
      organizationId: organizationIdState,
      organizationName: organizationNameState,
      orgStatus: orgStatusState,
      needsOnboarding: needsOnboardingState,
      isLoading,
      error,
      isAdmin: role === 'Admin',
      isTechnician: role === 'Technician',
      setRole,
      refreshRole: () => evaluateSession(true),
      logout,
    }),
    [
      role,
      groups,
      userEmailState,
      userSubState,
      organizationIdState,
      organizationNameState,
      orgStatusState,
      needsOnboardingState,
      isLoading,
      error,
      setRole,
      evaluateSession,
      logout,
    ]
  );

  return <AuthRoleContext.Provider value={value}>{children}</AuthRoleContext.Provider>;
}
