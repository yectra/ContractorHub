import CheckCircleOutlinedIcon from '@mui/icons-material/CheckCircleOutlined';
import styles from '../styles/UI/PaymentResult.module.scss';

export default function PaymentSuccessPage() {
  return (
    <main className={styles.container}>
      <section className={styles.card}>
        <div className={styles.iconWrapSuccess} aria-hidden="true">
          <CheckCircleOutlinedIcon fontSize="large" />
        </div>
        <h1 className={styles.title}>Thank you for your payment</h1>
        <p className={styles.description}>
          Your checkout session with Stripe has been submitted.
        </p>
        <p className={styles.note}>
          Payment status is updated automatically after Stripe confirms the transaction. You can
          safely close this window.
        </p>
      </section>
    </main>
  );
}
