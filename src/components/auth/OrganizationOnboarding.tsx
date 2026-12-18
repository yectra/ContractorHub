import { useState, type FormEvent } from 'react';
import { CircularProgress } from '@mui/material';
import BusinessIcon from '@mui/icons-material/Business';
import { useNavigate } from 'react-router-dom';
import { organizationAPI } from '../../services/api';
import { useUserRole } from '../../hooks/useUserRole';
import {
  fetchAuthTokensSafely,
  parseCognitoGroups,
  type SafeAuthTokensResult,
} from '../../utils/authUtils';
import styles from '../../styles/UI/OrganizationOnboarding.module.css';

export default function OrganizationOnboarding() {
  const { userEmail, refreshRole, logout } = useUserRole();
  const navigate = useNavigate();

  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedName = businessName.trim();
    if (trimmedName.length < 2) {
      setError('Please enter your business or organization name (at least 2 characters).');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const result = await organizationAPI.bootstrapOrganization({
        businessName: trimmedName,
        ownerName: ownerName.trim() || undefined,
        phone: phone.trim() || undefined,
      });

      const targetOrgId = result?.organizationId;
      if (!result?.success || !targetOrgId) {
        if (targetOrgId) {
          // Account already has an organization; refresh User Pool tokens without hammering Cognito.
          const refreshedExisting = await fetchAuthTokensSafely({
            forceRefresh: true,
            bypassCooldown: true,
          });
          const expectedExistingGroup = `org:${targetOrgId}:admin`;
          const existingGroups = parseCognitoGroups(
            refreshedExisting.tokens?.accessToken?.payload?.['cognito:groups']
          );
          if (existingGroups.includes(expectedExistingGroup)) {
            await refreshRole();
            navigate('/admin', { replace: true });
            return;
          }
        }
        setError(result?.error || 'Could not create your organization. Please try again.');
        return;
      }

      // Refresh User Pool tokens once (skipping Identity Pool) so Pre-Token V2_0 injects org:<id>:admin.
      const expectedGroup = `org:${targetOrgId}:admin`;
      const hasAccessTokenOrgGroup = (res: SafeAuthTokensResult): boolean => {
        const accGroups = parseCognitoGroups(res.tokens?.accessToken?.payload?.['cognito:groups']);
        return accGroups.includes(expectedGroup);
      };

      let refreshed = await fetchAuthTokensSafely({ forceRefresh: true, bypassCooldown: true });
      if (!refreshed.rateLimited && refreshed.tokens?.accessToken && !hasAccessTokenOrgGroup(refreshed)) {
        await new Promise((resolve) => setTimeout(resolve, 800));
        refreshed = await fetchAuthTokensSafely({ forceRefresh: true, bypassCooldown: true });
      }

      // Only update AuthRoleProvider (which unmounts onboarding once organizationId is set)
      // after confirming the Access Token includes the tenant group claim.
      if (refreshed.tokens?.accessToken && !hasAccessTokenOrgGroup(refreshed)) {
        setError(
          refreshed.rateLimited
            ? 'Organization created, but Cognito rate-limited the session refresh. Please wait a few seconds and try again, or sign out and sign back in.'
            : 'Organization created, but your session access token does not yet include your organization admin claim. Please click Create Organization Workspace again or sign out and sign back in.'
        );
        return;
      }

      await refreshRole();
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize organization.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={styles.onboardingContainer}>
      <div className={styles.onboardingCard}>
        <div className={styles.onboardingHeader}>
          <div className={styles.onboardingIconWrap}>
            <BusinessIcon fontSize="large" />
          </div>
          <h1 className={styles.onboardingTitle}>Set Up Your Organization</h1>
          <p className={styles.onboardingSubtitle}>
            Create an isolated workspace for your dispatchers, technicians, clients, and jobs
            {userEmail ? ` (${userEmail})` : ''}.
          </p>
        </div>

        <form onSubmit={handleSubmit} className={styles.onboardingForm}>
          {error && <div className={styles.onboardingError}>{error}</div>}

          <div className={styles.onboardingField}>
            <label htmlFor="org-business-name" className={styles.onboardingLabel}>
              Business / Organization Name *
            </label>
            <input
              id="org-business-name"
              type="text"
              required
              minLength={2}
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="e.g. Acme Mechanical Services"
              className={styles.onboardingInput}
              disabled={submitting}
            />
          </div>

          <div className={styles.onboardingField}>
            <label htmlFor="org-owner-name" className={styles.onboardingLabel}>
              Your Full Name
            </label>
            <input
              id="org-owner-name"
              type="text"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
              placeholder="e.g. Jordan Taylor"
              className={styles.onboardingInput}
              disabled={submitting}
            />
          </div>

          <div className={styles.onboardingField}>
            <label htmlFor="org-phone" className={styles.onboardingLabel}>
              Phone (optional)
            </label>
            <input
              id="org-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. +1-555-0100"
              className={styles.onboardingInput}
              disabled={submitting}
            />
          </div>

          <div className={styles.onboardingActions}>
            <button type="submit" className={styles.onboardingSubmitBtn} disabled={submitting}>
              {submitting ? (
                <>
                  <CircularProgress size={16} color="inherit" />
                  Creating Workspace...
                </>
              ) : (
                'Create Organization Workspace'
              )}
            </button>

            <button
              type="button"
              className={styles.onboardingSecondaryBtn}
              onClick={() => void logout()}
              disabled={submitting}
            >
              Sign Out / Switch Account
            </button>
          </div>
        </form>

        <p className={styles.onboardingHint}>
          Invited to an existing team? Sign in with the invited email address, or ask your
          organization administrator to send an invite from User Management.
        </p>
      </div>
    </div>
  );
}
