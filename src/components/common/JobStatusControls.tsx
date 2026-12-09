import React from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Alert,
  Tooltip,
  Typography,
} from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CancelIcon from '@mui/icons-material/Cancel';
import ReplayIcon from '@mui/icons-material/Replay';
import RefreshIcon from '@mui/icons-material/Refresh';
import {
  getAllowedStatusActions,
  getStatusDisplayLabel,
  normalizeJobStatus,
  type ActorRole,
  type AllowedStatusAction,
  type CanonicalJobStatus,
} from '../../utils/jobStateMachine';

export interface JobStatusControlsProps {
  confirmedStatus: string | null | undefined;
  role?: ActorRole;
  isUpdating?: boolean;
  pendingTargetStatus?: CanonicalJobStatus | null;
  errorMessage?: string | null;
  onRetry?: () => void;
  onDismissError?: () => void;
  onSelectTransition: (action: AllowedStatusAction) => void;
  completeBlockedReason?: string | null;
  includeUnassign?: boolean;
  compact?: boolean;
  hideRoleNote?: boolean;
}

const STATUS_BUTTON_TYPOGRAPHY_SX = {
  fontFamily:
    "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
  fontSize: '0.78rem',
  fontWeight: 600,
  letterSpacing: '0.01em',
  lineHeight: 1.2,
  textTransform: 'none' as const,
  borderRadius: '8px',
  '& .MuiButton-startIcon': {
    marginRight: '6px',
  },
  '& .MuiButton-startIcon svg': {
    fontSize: '1rem',
  },
};

function getStatusChipColor(
  status: CanonicalJobStatus
): 'default' | 'primary' | 'warning' | 'success' | 'error' {
  switch (status) {
    case 'InProgress':
      return 'warning';
    case 'Completed':
      return 'success';
    case 'Cancelled':
      return 'error';
    case 'Reopened':
    case 'Scheduled':
      return 'primary';
    case 'Unassigned':
    default:
      return 'default';
  }
}

function getActionButtonProps(action: AllowedStatusAction) {
  if (action.isOverride) {
    return {
      color: 'primary' as const,
      variant: 'outlined' as const,
      icon: <PlayArrowIcon />,
    };
  }
  switch (action.targetStatus) {
    case 'InProgress':
      return {
        color: 'primary' as const,
        variant: 'contained' as const,
        icon: <PlayArrowIcon />,
      };
    case 'Completed':
      return {
        color: 'success' as const,
        variant: 'contained' as const,
        icon: <CheckCircleIcon />,
      };
    case 'Cancelled':
      return {
        color: 'error' as const,
        variant: 'outlined' as const,
        icon: <CancelIcon />,
      };
    case 'Reopened':
      return {
        color: 'warning' as const,
        variant: 'outlined' as const,
        icon: <ReplayIcon />,
      };
    default:
      return {
        color: 'inherit' as const,
        variant: 'outlined' as const,
        icon: undefined,
      };
  }
}

export const JobStatusControls: React.FC<JobStatusControlsProps> = ({
  confirmedStatus,
  role,
  isUpdating = false,
  pendingTargetStatus = null,
  errorMessage = null,
  onRetry,
  onDismissError,
  onSelectTransition,
  completeBlockedReason = null,
  includeUnassign = false,
  compact = false,
  hideRoleNote = false,
}) => {
  const normalizedCurrent = normalizeJobStatus(confirmedStatus);
  const statusLabel = getStatusDisplayLabel(confirmedStatus);
  const actions = getAllowedStatusActions(normalizedCurrent, role, {
    includeUnassign,
    includeUnauthorized: false,
  });

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          flexWrap: 'wrap',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
            SERVER STATUS:
          </Typography>
          <Chip
            data-testid="confirmed-job-status-badge"
            label={statusLabel.toUpperCase()}
            color={getStatusChipColor(normalizedCurrent)}
            size={compact ? 'small' : 'medium'}
            sx={{ fontWeight: 700 }}
          />
        </Box>
      </Box>

      {errorMessage && (
        <Alert
          severity="error"
          onClose={onDismissError}
          action={
            onRetry ? (
              <Button
                color="inherit"
                size="small"
                startIcon={<RefreshIcon />}
                onClick={onRetry}
                disabled={isUpdating}
                sx={STATUS_BUTTON_TYPOGRAPHY_SX}
              >
                Retry
              </Button>
            ) : undefined
          }
          sx={{ py: 0.5 }}
        >
          {errorMessage}
        </Alert>
      )}

      <Box
        sx={{
          display: 'flex',
          flexDirection: compact ? 'row' : 'column',
          gap: 1,
          flexWrap: 'wrap',
        }}
      >
        {actions.map((action) => {
          const btnProps = getActionButtonProps(action);
          const isThisPending =
            isUpdating && pendingTargetStatus === action.targetStatus;
          const blockedByChecklist =
            action.targetStatus === 'Completed' && Boolean(completeBlockedReason);
          const isDisabled =
            isUpdating || !action.authorized || blockedByChecklist;

          const tooltipText = !action.authorized
            ? action.disabledReason || 'Not authorized'
            : blockedByChecklist
            ? completeBlockedReason || 'Complete all checklist items first'
            : action.description;

          return (
            <Tooltip key={action.targetStatus} title={tooltipText} arrow>
              <span style={{ width: compact ? 'auto' : '100%' }}>
                <Button
                  id={`status-action-${action.targetStatus.toLowerCase()}`}
                  type="button"
                  fullWidth={!compact}
                  size={compact ? 'small' : 'medium'}
                  variant={btnProps.variant}
                  color={btnProps.color}
                  disabled={isDisabled}
                  onClick={() => onSelectTransition(action)}
                  startIcon={
                    isThisPending ? (
                      <CircularProgress size={16} color="inherit" />
                    ) : (
                      btnProps.icon
                    )
                  }
                  sx={{
                    ...STATUS_BUTTON_TYPOGRAPHY_SX,
                    minHeight: compact ? '34px' : '38px',
                    px: compact ? 1.5 : 1.75,
                    py: 0,
                  }}
                >
                  {isThisPending
                    ? `Updating to ${getStatusDisplayLabel(action.targetStatus)}...`
                    : blockedByChecklist && !compact
                    ? 'Check All Items to Complete'
                    : action.buttonLabel}
                </Button>
              </span>
            </Tooltip>
          );
        })}
      </Box>

      {!hideRoleNote && role === 'Technician' && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontSize: '0.7rem', lineHeight: 1.3 }}
        >
          Cancel, reopen, and reschedule actions are managed by Dispatch.
        </Typography>
      )}
    </Box>
  );
};

export default JobStatusControls;
