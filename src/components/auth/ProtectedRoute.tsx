import type { ReactNode } from 'react';
import { useAuthenticator } from '@aws-amplify/ui-react';
import { CircularProgress } from '@mui/material';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import styles from '../../styles/UI/RoleUI.module.scss';

interface ProtectedRouteProps {
  children?: ReactNode;
}

/** Requires an active Amplify Authenticator session before rendering a route. */
export default function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { authStatus } = useAuthenticator((context) => [context.authStatus]);
  const location = useLocation();

  if (authStatus === 'configuring') {
    return (
      <div className={styles.roleLoaderContainer} role="status" aria-live="polite">
        <div className={styles.roleLoaderCard}>
          <CircularProgress className={styles.roleLoaderSpinner} size={48} thickness={4} />
          <h2 className={styles.roleLoaderTitle}>Checking your session</h2>
          <p className={styles.roleLoaderSubtext}>Please wait while we verify your sign-in.</p>
        </div>
      </div>
    );
  }

  if (authStatus !== 'authenticated') {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children ? <>{children}</> : <Outlet />;
}
