import { useEffect, useState } from 'react';
import { CircularProgress } from '@mui/material';
import SecurityIcon from '@mui/icons-material/Security';
import { useNavigate, Navigate, useLocation } from 'react-router-dom';
import { useUserRole } from '../../hooks/useUserRole';
import OrganizationOnboarding from './OrganizationOnboarding';
import styles from '../../styles/UI/RoleUI.module.scss';

export default function RoleBasedRouter() {
  const { role, organizationId, needsOnboarding, isLoading, error, refreshRole, logout } =
    useUserRole();
  const [refreshing, setRefreshing] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  const requestedLocation = (location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null)
    ?.from;
  const requestedPath = requestedLocation?.pathname;
  const returnTo =
    requestedPath?.startsWith('/') &&
    !requestedPath.startsWith('//') &&
    requestedPath !== '/login'
      ? `${requestedPath}${requestedLocation?.search ?? ''}${requestedLocation?.hash ?? ''}`
      : null;

  useEffect(() => {
    if (!isLoading && organizationId && !needsOnboarding && role) {
      const defaultDestination = role === 'Admin' ? '/admin' : '/tech-dashboard';
      navigate(returnTo ?? defaultDestination, { replace: true });
    }
  }, [role, organizationId, needsOnboarding, isLoading, navigate, returnTo]);

  if (isLoading) {
    return (
      <div className={styles.roleLoaderContainer}>
        <div className={styles.roleLoaderCard}>
          <CircularProgress className={styles.roleLoaderSpinner} size={48} thickness={4} />
          <h2 className={styles.roleLoaderTitle}>Verifying Permissions</h2>
          <p className={styles.roleLoaderSubtext}>
            Retrieving Cognito User Group claims and preparing your organization workspace...
          </p>
        </div>
      </div>
    );
  }

  // Signed-in users without an organization must create or join one before accessing dashboards
  if (needsOnboarding || !organizationId) {
    return <OrganizationOnboarding />;
  }

  // Admin / Dispatcher Role View Redirection
  if (role === 'Admin') {
    return <Navigate to={returnTo ?? '/admin'} replace />;
  }

  // Technician Role View Redirection
  if (role === 'Technician') {
    return <Navigate to={returnTo ?? '/tech-dashboard'} replace />;
  }

  // Fallback state if organization exists but role claim is pending refresh
  return (
    <div className={styles.roleNoticeContainer}>
      <div className={styles.roleNoticeCard}>
        <div className={styles.roleNoticeIconWrap}>
          <SecurityIcon fontSize="large" />
        </div>
        <h2 className={styles.roleNoticeTitle}>Role Assignment Required</h2>
        <p className={styles.roleNoticeDescription}>
          {error
            ? `Notice: ${error}`
            : 'Your organization membership is still synchronizing. Refresh your session or sign out and back in.'}
        </p>
        <div className={styles.roleButtonGroup}>
          <button
            type="button"
            className={styles.rolePrimaryBtn}
            disabled={refreshing}
            onClick={() => {
              setRefreshing(true);
              void refreshRole().finally(() => setRefreshing(false));
            }}
          >
            {refreshing ? 'Refreshing Session...' : 'Refresh Role Session'}
          </button>
          <button
            type="button"
            className={styles.roleSecondaryBtn}
            onClick={() => void logout()}
          >
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
}
