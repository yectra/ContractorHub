import styles from '../../styles/UI/RoleUI.module.scss';

interface AmplifyConfigFallbackProps {
  configError?: string | null;
  validationErrors?: string[];
}

/**
 * Non-crashing fallback displayed when amplify_outputs.json is missing,
 * empty, malformed, or fails Amplify.configure validation.
 */
export default function AmplifyConfigFallback({
  configError,
  validationErrors = [],
}: AmplifyConfigFallbackProps) {
  const details =
    validationErrors.length > 0
      ? validationErrors
      : configError
        ? [configError]
        : [];

  return (
    <div className={styles.roleNoticeContainer} role="alert">
      <div className={styles.roleNoticeCard}>
        <h2 className={styles.roleNoticeTitle}>AWS Amplify Configuration Required</h2>
        <p className={styles.roleNoticeDescription}>
          <code>amplify_outputs.json</code> is missing, incomplete, or failed validation.
          Authentication and AppSync data operations are paused until valid backend
          outputs are available.
        </p>
        {details.length > 0 ? (
          <ul
            className={styles.roleNoticeDescription}
            style={{ textAlign: 'left', paddingLeft: '1.25rem', marginTop: 0 }}
          >
            {details.map((detail) => (
              <li key={detail}>{detail}</li>
            ))}
          </ul>
        ) : null}
        <p className={styles.roleNoticeDescription}>
          Run <code>npx ampx sandbox</code> locally to generate{' '}
          <code>amplify_outputs.json</code>, then restart the dev server if it was
          already running. See <code>amplify_outputs.example.json</code> and{' '}
          <code>README.md</code> for setup details.
        </p>
      </div>
    </div>
  );
}
