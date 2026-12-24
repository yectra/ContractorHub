import React, { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Snackbar,
  TextField,
} from '@mui/material';
import PaymentIcon from '@mui/icons-material/Payment';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { paymentAPI, type SendClientPaymentLinkResult } from '../../services/api';
import styles from '../../styles/UI/ClientPayment.module.scss';

export type ClientPaymentStatus = 'PENDING' | 'LINK_SENT' | 'PAID' | 'FAILED';

export interface ClientPaymentActionProps {
  jobId: string;
  jobLabel?: string;
  jobStatus?: string | null;
  clientName?: string | null;
  clientEmail?: string | null;
  defaultAmountCents?: number | null;
  defaultCurrency?: string | null;
  paymentStatus?: string | null;
  paymentLinkUrl?: string | null;
  paidAt?: string | null;
  isAdmin: boolean;
  compact?: boolean;
  onSent?: (result: SendClientPaymentLinkResult) => void | Promise<void>;
}

const CURRENCIES = ['usd', 'cad', 'eur', 'gbp', 'aud', 'inr'] as const;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizePaymentStatus(status?: string | null): ClientPaymentStatus {
  const upper = String(status || 'PENDING').trim().toUpperCase();
  if (upper === 'LINK_SENT' || upper === 'PAID' || upper === 'FAILED') {
    return upper;
  }
  return 'PENDING';
}

function formatMoney(amountCents: number | null | undefined, currency: string): string {
  if (!amountCents || amountCents <= 0) return '';
  const code = (currency || 'usd').toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
    }).format(amountCents / 100);
  } catch {
    return `${code} ${(amountCents / 100).toFixed(2)}`;
  }
}

function getBadgeClass(status: ClientPaymentStatus): string {
  if (status === 'PAID') return styles.statusPaid;
  if (status === 'LINK_SENT') return styles.statusLinkSent;
  if (status === 'FAILED') return styles.statusFailed;
  return styles.statusPending;
}

function getBadgeLabel(status: ClientPaymentStatus): string {
  if (status === 'LINK_SENT') return 'LINK SENT';
  return status;
}

export const ClientPaymentAction: React.FC<ClientPaymentActionProps> = ({
  jobId,
  jobLabel,
  jobStatus,
  clientName,
  clientEmail,
  defaultAmountCents,
  defaultCurrency,
  paymentStatus,
  paymentLinkUrl,
  paidAt,
  isAdmin,
  compact = false,
  onSent,
}) => {
  const [open, setOpen] = useState(false);
  const [amountText, setAmountText] = useState('');
  const [currency, setCurrency] = useState('usd');
  const [emailInput, setEmailInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [localOverride, setLocalOverride] = useState<{
    status: ClientPaymentStatus;
    amountCents?: number | null;
    currency?: string | null;
    linkUrl?: string | null;
    maskedRecipient?: string | null;
    messageId?: string | null;
  } | null>(null);

  const effectiveStatus = localOverride?.status ?? normalizePaymentStatus(paymentStatus);
  const effectiveAmountCents = localOverride?.amountCents ?? defaultAmountCents ?? null;
  const effectiveCurrency = (localOverride?.currency ?? defaultCurrency ?? 'usd').toLowerCase();
  const effectiveLinkUrl = localOverride?.linkUrl ?? paymentLinkUrl ?? null;

  const isCompleted = String(jobStatus || '').trim() === 'Completed';
  const canSend = isAdmin && isCompleted && effectiveStatus !== 'PAID';

  const formattedAmount = useMemo(
    () => formatMoney(effectiveAmountCents, effectiveCurrency),
    [effectiveAmountCents, effectiveCurrency]
  );

  const handleOpen = () => {
    setError(null);
    setAmountText(
      effectiveAmountCents && effectiveAmountCents > 0
        ? (effectiveAmountCents / 100).toFixed(2)
        : ''
    );
    setCurrency(
      CURRENCIES.includes(effectiveCurrency as (typeof CURRENCIES)[number])
        ? effectiveCurrency
        : 'usd'
    );
    setEmailInput((clientEmail || '').trim());
    setOpen(true);
  };

  const handleCopyLink = async () => {
    if (!effectiveLinkUrl || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(effectiveLinkUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmit = async () => {
    setError(null);
    const parsedAmount = Number(amountText);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid service amount greater than 0.');
      return;
    }
    const amountCents = Math.round(parsedAmount * 100);
    if (amountCents <= 0) {
      setError('Payment amount must be at least $0.01.');
      return;
    }
    const trimmedEmail = emailInput.trim();
    if (!trimmedEmail || !EMAIL_REGEX.test(trimmedEmail)) {
      setError('Enter a valid client email address.');
      return;
    }

    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const successUrl = origin ? `${origin}/payment/success` : undefined;
    const cancelUrl = origin ? `${origin}/payment/cancel` : undefined;

    setSubmitting(true);
    try {
      const result = await paymentAPI.sendClientPaymentLink({
        jobId,
        amountCents,
        currency,
        clientEmail: trimmedEmail,
        clientName: clientName || undefined,
        successUrl,
        cancelUrl,
      });

      if (!result.success) {
        setError(result.error || 'Failed to send Stripe payment link.');
        return;
      }

      const fallbackMasked = (() => {
        const at = trimmedEmail.indexOf('@');
        return at > 0 ? `${trimmedEmail.charAt(0)}***@${trimmedEmail.slice(at + 1)}` : '';
      })();
      const confirmedRecipient = result.maskedRecipient || fallbackMasked;

      setLocalOverride({
        status: normalizePaymentStatus(result.clientPaymentStatus || 'LINK_SENT'),
        amountCents: result.clientPaymentAmountCents ?? amountCents,
        currency: result.clientPaymentCurrency ?? currency,
        linkUrl: result.paymentLinkUrl ?? null,
        maskedRecipient: confirmedRecipient || null,
        messageId: result.messageId ?? null,
      });
      setToastMessage(
        confirmedRecipient
          ? `Payment link queued via SES to ${confirmedRecipient}${result.messageId ? ` (ID: ${result.messageId.slice(0, 16)}...)` : ''}`
          : 'Payment link queued via SES.'
      );
      setOpen(false);
      if (onSent) {
        await onSent(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send payment link.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isCompleted && effectiveStatus === 'PENDING') {
    return null;
  }

  const dialog = (
    <Dialog open={open} onClose={() => !submitting && setOpen(false)} maxWidth="xs" fullWidth>
      <DialogTitle>Send Client Payment Link</DialogTitle>
      <DialogContent dividers>
        <div className={styles.dialogStack}>
          <p className={styles.dialogSummary}>
            Creates a Stripe Payment Link for <strong>{jobLabel || jobId}</strong> and emails it
            via AWS SES. Status updates to PAID automatically after Stripe confirms payment.
          </p>
          {error && <Alert severity="error">{error}</Alert>}
          <div className={styles.dialogRow}>
            <TextField
              label="Service Amount"
              type="number"
              size="small"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              disabled={submitting}
              className={styles.dialogAmountField}
              slotProps={{
                input: {
                  startAdornment: (
                    <InputAdornment position="start">
                      {currency.toUpperCase()}
                    </InputAdornment>
                  ),
                },
                htmlInput: { min: '0.01', step: '0.01' },
              }}
            />
            <FormControl size="small" className={styles.dialogCurrencyField}>
              <InputLabel>Currency</InputLabel>
              <Select
                label="Currency"
                value={currency}
                disabled={submitting}
                onChange={(e) => setCurrency(String(e.target.value))}
              >
                {CURRENCIES.map((cur) => (
                  <MenuItem key={cur} value={cur}>
                    {cur.toUpperCase()}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </div>
          <TextField
            label="Client Email"
            type="email"
            size="small"
            fullWidth
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            disabled={submitting}
          />
        </div>
      </DialogContent>
      <DialogActions className={styles.dialogActions}>
        <Button onClick={() => setOpen(false)} color="inherit" disabled={submitting}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => void handleSubmit()}
          disabled={submitting}
          startIcon={submitting ? <CircularProgress size={16} color="inherit" /> : <PaymentIcon />}
          className={styles.sendButton}
        >
          {submitting ? 'Sending...' : 'Send Payment Link'}
        </Button>
      </DialogActions>
    </Dialog>
  );

  if (compact) {
    return (
      <div className={styles.compactWrapper}>
        <span className={`${styles.statusBadge} ${getBadgeClass(effectiveStatus)}`}>
          {getBadgeLabel(effectiveStatus)}
        </span>
        {canSend && (
          <button
            type="button"
            className={styles.compactButton}
            onClick={(e) => {
              e.stopPropagation();
              handleOpen();
            }}
          >
            {effectiveStatus === 'PENDING' ? 'Send Payment Link' : 'Resend Link'}
          </button>
        )}
        {dialog}
        <Snackbar
          open={Boolean(toastMessage)}
          autoHideDuration={6000}
          onClose={() => setToastMessage(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        >
          <Alert
            onClose={() => setToastMessage(null)}
            severity="success"
            variant="filled"
            className={styles.toastAlert}
          >
            {toastMessage}
          </Alert>
        </Snackbar>
      </div>
    );
  }

  return (
    <div className={styles.paymentCard}>
      <div className={styles.paymentHeader}>
        <span className={styles.paymentTitle}>Client Payment</span>
        <span className={`${styles.statusBadge} ${getBadgeClass(effectiveStatus)}`}>
          {getBadgeLabel(effectiveStatus)}
        </span>
      </div>

      <div className={styles.paymentMeta}>
        {formattedAmount && <div className={styles.paymentAmount}>{formattedAmount}</div>}
        {effectiveStatus === 'PAID' && paidAt && (
          <div className={styles.paymentSubtext}>
            Paid on {new Date(paidAt).toLocaleString()}
          </div>
        )}
        {effectiveStatus === 'LINK_SENT' && (
          <div className={styles.paymentSubtext}>
            {localOverride?.maskedRecipient
              ? `Queued to ${localOverride.maskedRecipient} — awaiting Stripe confirmation`
              : 'Awaiting Stripe webhook confirmation'}
          </div>
        )}
        {effectiveStatus === 'FAILED' && (
          <div className={styles.paymentSubtext}>
            Payment attempt failed. You can resend a link.
          </div>
        )}
      </div>

      {effectiveLinkUrl && effectiveStatus !== 'PAID' && (
        <div className={styles.paymentLinkRow}>
          <a
            href={effectiveLinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.paymentExternalLink}
          >
            Open Stripe Link
          </a>
          <Button
            size="small"
            variant="text"
            startIcon={<ContentCopyIcon fontSize="small" />}
            onClick={() => void handleCopyLink()}
          >
            Copy
          </Button>
          {copied && <span className={styles.copyConfirm}>Copied</span>}
        </div>
      )}

      {canSend && (
        <Button
          variant="contained"
          size="small"
          fullWidth
          startIcon={<PaymentIcon />}
          onClick={handleOpen}
          className={styles.sendButton}
        >
          {effectiveStatus === 'PENDING' ? 'Send Payment Link' : 'Resend Payment Link'}
        </Button>
      )}
      {dialog}
      <Snackbar
        open={Boolean(toastMessage)}
        autoHideDuration={6000}
        onClose={() => setToastMessage(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setToastMessage(null)}
          severity="success"
          variant="filled"
          className={styles.toastAlert}
        >
          {toastMessage}
        </Alert>
      </Snackbar>
    </div>
  );
};

export default ClientPaymentAction;
