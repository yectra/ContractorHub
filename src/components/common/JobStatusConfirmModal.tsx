import React, { useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Typography,
  Box,
  Chip,
  Alert,
  CircularProgress,
} from '@mui/material';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ReplayIcon from '@mui/icons-material/Replay';
import CancelOutlinedIcon from '@mui/icons-material/CancelOutlined';
import {
  getStatusDisplayLabel,
  normalizeJobStatus,
  type CanonicalJobStatus,
} from '../../utils/jobStateMachine';

export interface JobStatusConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
  currentStatus: string | null | undefined;
  targetStatus: CanonicalJobStatus | null;
  jobLabel?: string;
  requireReason?: boolean;
  reasonPrompt?: string;
  isSubmitting?: boolean;
  errorMessage?: string | null;
}

export const JobStatusConfirmModal: React.FC<JobStatusConfirmModalProps> = ({
  open,
  onClose,
  onConfirm,
  currentStatus,
  targetStatus,
  jobLabel,
  requireReason = false,
  reasonPrompt,
  isSubmitting = false,
  errorMessage = null,
}) => {
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prevSessionKey, setPrevSessionKey] = useState<string>('');

  const sessionKey = `${open}::${targetStatus ?? ''}`;
  if (sessionKey !== prevSessionKey) {
    setPrevSessionKey(sessionKey);
    if (open) {
      setReason('');
      setValidationError(null);
    }
  }

  if (!targetStatus) return null;

  const fromNormalized = normalizeJobStatus(currentStatus);
  const fromLabel = getStatusDisplayLabel(fromNormalized);
  const toLabel = getStatusDisplayLabel(targetStatus);

  const isCancel = targetStatus === 'Cancelled';
  const isReopen = targetStatus === 'Reopened';
  const isComplete = targetStatus === 'Completed';

  const effectiveRequireReason = requireReason || isCancel || isReopen;

  const titleText = isCancel
    ? 'Confirm Job Cancellation'
    : isReopen
    ? 'Authorize & Reopen Job'
    : isComplete
    ? 'Confirm Job Completion'
    : `Confirm Transition to ${toLabel}`;

  const confirmButtonLabel = isCancel
    ? 'Confirm Cancel Job'
    : isReopen
    ? 'Confirm Reopen Job'
    : isComplete
    ? 'Confirm Complete Job'
    : `Confirm ${toLabel}`;

  const handleConfirmClick = async () => {
    const trimmed = reason.trim();
    if (effectiveRequireReason && !trimmed) {
      setValidationError(
        `Please enter a reason before changing status to ${toLabel}.`
      );
      return;
    }
    setValidationError(null);
    await onConfirm(trimmed);
  };

  return (
    <Dialog
      open={open}
      onClose={() => !isSubmitting && onClose()}
      maxWidth="sm"
      fullWidth
      aria-labelledby="status-confirm-dialog-title"
    >
      <DialogTitle
        id="status-confirm-dialog-title"
        sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 700 }}
      >
        {isCancel ? (
          <CancelOutlinedIcon color="error" />
        ) : isReopen ? (
          <ReplayIcon color="warning" />
        ) : isComplete ? (
          <CheckCircleIcon color="success" />
        ) : (
          <WarningAmberIcon color="warning" />
        )}
        <span>{titleText}</span>
      </DialogTitle>

      <DialogContent dividers>
        {jobLabel && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Work Order: <strong>{jobLabel}</strong>
          </Typography>
        )}

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2, flexWrap: 'wrap' }}>
          <Chip label={fromLabel} size="small" variant="outlined" />
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            &rarr;
          </Typography>
          <Chip
            label={toLabel}
            size="small"
            color={isCancel ? 'error' : isComplete ? 'success' : 'warning'}
          />
        </Box>

        <Alert
          severity={isCancel ? 'error' : isReopen ? 'warning' : 'info'}
          sx={{ mb: 2 }}
        >
          {isCancel
            ? 'Cancelling this job will lock field execution edits and notify the schedule.'
            : isReopen
            ? 'Reopening a terminal job requires explicit authorization and logs an audit reason.'
            : isComplete
            ? 'Completing this job locks checklist and photo attachments from further edits.'
            : `Are you sure you want to transition this job from ${fromLabel} to ${toLabel}?`}
        </Alert>

        <TextField
          id="status-transition-reason-input"
          label={
            effectiveRequireReason
              ? 'Reason (Required)'
              : 'Completion Notes / Reason (Optional)'
          }
          placeholder={
            reasonPrompt ||
            (isCancel
              ? 'e.g. Client rescheduled or cancelled appointment'
              : isReopen
              ? 'e.g. Follow-up inspection required by customer'
              : 'e.g. Repair verified and tested with client')
          }
          multiline
          rows={3}
          fullWidth
          required={effectiveRequireReason}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (validationError && e.target.value.trim()) {
              setValidationError(null);
            }
          }}
          disabled={isSubmitting}
          error={Boolean(validationError)}
          helperText={validationError}
          autoFocus
        />

        {errorMessage && (
          <Alert severity="error" sx={{ mt: 2 }}>
            {errorMessage}
          </Alert>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2 }}>
        <Button
          type="button"
          variant="outlined"
          onClick={onClose}
          disabled={isSubmitting}
        >
          Go Back
        </Button>
        <Button
          id="confirm-status-transition-btn"
          type="button"
          variant="contained"
          color={isCancel ? 'error' : isComplete ? 'success' : 'warning'}
          onClick={handleConfirmClick}
          disabled={isSubmitting}
          startIcon={
            isSubmitting ? <CircularProgress size={16} color="inherit" /> : undefined
          }
        >
          {isSubmitting ? 'Updating...' : confirmButtonLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default JobStatusConfirmModal;
