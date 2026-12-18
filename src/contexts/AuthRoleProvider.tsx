import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode } from 'react';
import { fetchAuthSession, fetchUserAttributes } from 'aws-amplify/auth';
import { Hub } from 'aws-amplify/utils';
import { useAuthenticator } from '@aws-amplify/ui-react';
import { AuthRoleContext, type UserRole } from './AuthRoleContext';
import { clearAuthSessionAndRedirect } from '../utils/authUtils';
import {
  clearActiveTenantContext,
  organizationAPI,
  setActiveTenantContext,
  userProfileAPI,
} from '../services/api';

function parseTenantGroups(groups: string[]): {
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
    async (forceRefresh = true): Promise<UserRole> => {
      if (authStatus !== 'authenticated') {
        resetAuthState();
        return null;
      }

      if (activeFetchPromiseRef.current) {
        return activeFetchPromiseRef.current;
      }

      setIsLoading(true);

      const fetchPromise = (async () => {
        try {
          let session;
          try {
            session = await fetchAuthSession({ forceRefresh });
          } catch (sessionErr) {
            console.warn('[AuthRole] fetchAuthSession with forceRefresh failed, falling back:', sessionErr);
            session = await fetchAuthSession();
          }

          if (!isMountedRef.current) return null;

          let accessToken = session.tokens?.accessToken;
          let idToken = session.tokens?.idToken;

          const parseRawGroups = (raw: unknown): string[] => {
            if (Array.isArray(raw)) {
              return raw.map((g) => String(g).trim()).filter(Boolean);
            }
            if (typeof raw === 'string' && raw.trim()) {
              return raw.split(/[\s,]+/).map((g) => g.trim()).filter(Boolean);
            }
            return [];
          };

          const extractGroups = (
            acc: typeof accessToken,
            idt: typeof idToken
          ): string[] => {
            const accGroups = parseRawGroups(acc?.payload?.['cognito:groups']);
            const idGroups = parseRawGroups(idt?.payload?.['cognito:groups']);
            return Array.from(new Set([...accGroups, ...idGroups]));
          };

          let accessGroups = parseRawGroups(accessToken?.payload?.['cognito:groups']);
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
            (idToken?.payload?.orgRole as string | undefined) ||
            (idToken?.payload?.['custom:role'] as string | undefined) ||
            (accessToken?.payload?.['custom:role'] as string | undefined);

          if (!userEmail || !customRole) {
            try {
              const attrs = await fetchUserAttributes();
              userEmail = userEmail || attrs.email;
              customRole =
                customRole ||
                attrs['custom:role'] ||
                (attrs as Record<string, string | undefined>)['role'];
            } catch (attrErr) {
              console.warn('[AuthRole] Could not fetch user attributes from Cognito:', attrErr);
            }
          }

          let organizationId: string | null =
            tenantFromGroups.organizationId ||
            (typeof idToken?.payload?.organizationId === 'string' &&
            idToken.payload.organizationId.trim()
              ? idToken.payload.organizationId.trim()
              : null) ||
            (typeof idToken?.payload?.['custom:organizationId'] === 'string' &&
            idToken.payload['custom:organizationId'].trim()
              ? idToken.payload['custom:organizationId'].trim()
              : null);

          let orgStatus =
            (typeof idToken?.payload?.orgStatus === 'string' && idToken.payload.orgStatus) ||
            null;

          let profileRole: string | undefined;
          // If Access Token lacks org:<id>:admin/tech group claims, inspect own UserProfile and force token refresh
          if ((!tenantFromAccessGroups.organizationId || !organizationId) && resolvedSub) {
            try {
              const ownProfile = await userProfileAPI.getOwnUserProfileBySub(resolvedSub);
              if (ownProfile?.organizationId) {
                organizationId = ownProfile.organizationId;
                orgStatus = ownProfile.status ?? orgStatus;
                profileRole = ownProfile.role ?? undefined;

                // Ensure V2_0 Pre-Token Generation mints org:<id>:admin / org:<id>:tech into Access Token
                if (!tenantFromAccessGroups.organizationId) {
                  try {
                    const refreshed = await fetchAuthSession({ forceRefresh: true });
                    if (isMountedRef.current && refreshed.tokens) {
                      accessToken = refreshed.tokens.accessToken;
                      idToken = refreshed.tokens.idToken;
                      accessGroups = parseRawGroups(accessToken?.payload?.['cognito:groups']);
                      tenantFromAccessGroups = parseTenantGroups(accessGroups);
                      userGroups = extractGroups(accessToken, idToken);
                      tenantFromGroups = parseTenantGroups(userGroups);
                    }
                  } catch (refreshErr) {
                    console.warn('[AuthRole] Failed to force-refresh org claims:', refreshErr);
                  }
                }
              }
            } catch {
              // User has no profile or hasn't completed onboarding yet
            }
          }

          setGroups(userGroups);

          const tokenNeedsOnboarding = idToken?.payload?.needsOnboarding === 'true';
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
          if (organizationId) {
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
                ? 'Your session access token does not include your organization claim yet. Please refresh your session or sign out and sign back in.'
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
          void evaluateSession(true);
          break;
        case 'signedOut':
          resetAuthState();
          break;
      }
    });

    const timer = setTimeout(() => {
      if (authStatus === 'authenticated') {
        void evaluateSession(true);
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
