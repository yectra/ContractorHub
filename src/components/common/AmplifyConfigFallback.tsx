import styles from '../../styles/UI/RoleUI.module.scss';

interface AmplifyConfigFallbackProps {
  configError?: string | null;
}

/**
 * Non-crashing fallback displayed when amplify_outputs.json is missing,
 * empty, or contains unconfigured placeholder values.
 */
export default function AmplifyConfigFallback({
  configError,
}: AmplifyConfigFallbackProps) {
  return (
    <div className={styles.roleNoticeContainer} role="alert">
      <div className={styles.roleNoticeCard}>
        <h2 className={styles.roleNoticeTitle}>AWS Amplify Configuration Required</h2>
        <p className={styles.roleNoticeDescription}>
          <code>amplify_outputs.json</code> is missing, empty, or contains unconfigured
          placeholder values. Authentication and AppSync data sync are disabled until
          backend outputs are generated.
        </p>
        <p className={styles.roleNoticeDescription}>
          Run <code>npx ampx sandbox</code> locally to generate{' '}
          <code>amplify_outputs.json</code>, or refer to{' '}
          <code>amplify_outputs.example.json</code> and <code>README.md</code>.
        </p>
        {configError ? (
          <p className={styles.roleNoticeDescription}>
            Configuration error: {configError}
          </p>
        ) : null}
      </div>
    </div>
  );
}
