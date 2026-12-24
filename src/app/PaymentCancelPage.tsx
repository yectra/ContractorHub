import HighlightOffIcon from '@mui/icons-material/HighlightOff';
import styles from '../styles/UI/PaymentResult.module.scss';

export default function PaymentCancelPage() {
  return (
    <main className={styles.container}>
      <section className={styles.card}>
        <div className={styles.iconWrapCancel} aria-hidden="true">
          <HighlightOffIcon fontSize="large" />
        </div>
        <h1 className={styles.title}>Payment canceled</h1>
        <p className={styles.description}>
          Your Stripe checkout was canceled and no payment was completed.
        </p>
        <p className={styles.note}>
          You can return to the payment link in your email whenever you are ready, or contact our
          dispatch team if you need assistance.
        </p>
      </section>
    </main>
  );
}
