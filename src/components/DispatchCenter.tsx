import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Box,
  IconButton,
  Card,
  CardContent,
  Typography,
  Chip,
  Avatar,
  Divider,
  Alert,
  Snackbar,
  Button,
  CircularProgress,
  TextField,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  OutlinedInput,
  Modal,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import PriorityHighIcon from '@mui/icons-material/PriorityHigh';
import AccessTimeIcon from '@mui/icons-material/AccessTime';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import PhoneIcon from '@mui/icons-material/Phone';
import AttachMoneyIcon from '@mui/icons-material/AttachMoney';
import SaveIcon from '@mui/icons-material/Save';
import DeleteIcon from '@mui/icons-material/Delete';
import CancelIcon from '@mui/icons-material/Cancel';
import PersonAddIcon from '@mui/icons-material/PersonAdd';
import CloseIcon from '@mui/icons-material/Close';
import { useSearchParams } from 'react-router-dom';
import { useAuthenticator } from '@aws-amplify/ui-react';
import type { Schema } from '../../amplify/data/resource';

type ServiceRequest = Schema['ServiceRequest']['type'];

import {
  useServiceRequests,
  useTechnicians,
  useScheduledJobs,
  useClients,
} from '../hooks/useDispatchData';
import {
  scheduledJobAPI,
  populateJobRelations,
  updateChecklist,
} from '../services/api';
import {
  sendJobUpdatedNotification,
  sendJobDeletedNotification,
  resolveClientForJob,
  sendTechnicianJobAssignmentNotification,
  sendTechnicianJobUpdateNotification,
  resolveTechnicianForJob,
} from '../services/mailService';
import CreateTechnicianModal, {
  type CreateTechnicianData,
} from './admin/modals/CreateTechnicianModal';
import DeleteServiceRequestModal from './modals/DeleteServiceRequestModal';
import AppLayout from './layout/AppLayout';

import styles from '../styles/UI/Dashboard.module.scss';
import modalStyles from '../styles/UI/DispatchCenter.module.scss';
import { formatJobNumber, getCanonicalJobId } from '../utils/formatters';
import {
  getTodayString,
  getCalendarMinDateString,
  isDateWithinCalendarRange,
  parseStartHour,
  parseDurationHours,
  isPastDateTime,
  findTechnicianConflict,
  formatTimeSlot,
  formatDisplayDate,
  formatHourToString,
  resolveRequestSchedule,
  resolveRequestTimeForGridHour,
} from '../utils/jobHelpers';
import {
  validateRequiredText,
  CHECKLIST_STEP_MAX_LENGTH,
  stripInvisibleChars,
  validateChecklistStep,
} from '../utils/validation';
import { useUserRole } from '../hooks/useUserRole';
import {
  getAllowedStatusActions,
  getStatusDisplayLabel,
  isOptimisticLockConflictError,
  isTerminalJobStatus,
  normalizeJobStatus,
  toServiceRequestStatus,
  validateStatusTransition,
  type AllowedStatusAction,
  type CanonicalJobStatus,
  type JobSnapshot,
} from '../utils/jobStateMachine';
import { buildConflictFieldDiffs } from '../utils/jobLifecycleHelpers';
import JobStatusConfirmModal from './common/JobStatusConfirmModal';
import JobConflictModal from './common/JobConflictModal';
import JobStatusControls from './common/JobStatusControls';

// Hours for the schedule grid (7 AM to 7 PM inclusive - 13 hourly slots)
const hours = Array.from({ length: 13 }, (_, i) => i + 7);

const compactSelectLabelSx = {
  backgroundColor: '#ffffff',
  lineHeight: 1.2,
  px: 0.5,
  transform: 'translate(14px, -7px) scale(0.75)',
  '&.MuiInputLabel-shrink': {
    transform: 'translate(14px, -7px) scale(0.75)',
  },
};

const compactSelectSx = {
  height: 36,
  alignItems: 'center',
  '& .MuiSelect-select': {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    minHeight: '20px !important',
    paddingTop: '12px',
    paddingBottom: '4px',
    paddingLeft: '10px',
    paddingRight: '28px !important',
    lineHeight: '18px',
  },
};

export interface DispatchChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface JobChecklistEditorProps {
  open: boolean;
  onClose: () => void;
  jobId?: string | null;
  jobNotes?: string | null;
  items?: DispatchChecklistItem[];
  onItemsChange?: (items: DispatchChecklistItem[]) => void;
  onSave?: (items: DispatchChecklistItem[]) => Promise<void> | void;
  updateScheduledJob?: (id: string, input: { notes?: string }) => Promise<unknown>;
  onNotification?: (message: string, type?: 'success' | 'error' | 'warning') => void;
}

const isValidChecklistItem = (item: any): boolean =>
  item != null &&
  typeof item.text === 'string' &&
  stripInvisibleChars(item.text).trim().length > 0;

const mapChecklistItem = (item: any, idx: number): DispatchChecklistItem => ({
  id: String(item.id || `step-${idx + 1}`),
  text: stripInvisibleChars(String(item.text))
    .trim()
    .slice(0, CHECKLIST_STEP_MAX_LENGTH),
  checked: Boolean(item.checked || item.completed || false),
});

const parseChecklistFromNotes = (
  notes: string | null | undefined,
  jobId?: string | null
): DispatchChecklistItem[] => {
  if (notes) {
    if (notes.startsWith('CHECKLIST:')) {
      try {
        const parsed = JSON.parse(notes.replace('CHECKLIST:', ''));
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
        }
      } catch {
        // Fall through
      }
    } else {
      try {
        const parsed = JSON.parse(notes);
        if (parsed) {
          if (Array.isArray(parsed.checklist) && parsed.checklist.length > 0) {
            return parsed.checklist.filter(isValidChecklistItem).map(mapChecklistItem);
          }
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
          }
        }
      } catch {
        // Fall through
      }
    }
  }

  // Fallback to localStorage cache for this job
  if (jobId) {
    try {
      const cached = localStorage.getItem(`checklist_job_${jobId}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter(isValidChecklistItem).map(mapChecklistItem);
        }
      }
    } catch {
      // Fall through
    }
  }

  return [];
};

export interface JobPhoto {
  id?: string;
  url: string;
  name?: string;
}

export interface JobComment {
  id?: string;
  text: string;
  author?: string;
  createdAt?: string;
}

export interface JobMediaGalleryProps {
  photos?: JobPhoto[];
  onPhotoClick?: (url: string) => void;
  isLoading?: boolean;
}

/**
 * Media Gallery / Photo Viewer Component
 * Renders technician job site photos with safe fallbacks and empty state messaging
 */
export const JobMediaGallery: React.FC<JobMediaGalleryProps> = ({
  photos = [],
  onPhotoClick,
  isLoading = false,
}) => {
  const safePhotos = Array.isArray(photos) ? photos : [];

  return (
    <Box className={styles.dashboardDetailsSection}>
      <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
        Technician Photos {safePhotos.length > 0 ? `(${safePhotos.length})` : ''}
      </Typography>

      {isLoading ? (
        <Box className={styles.dashboardLoadingBox}>
          <CircularProgress size={24} />
        </Box>
      ) : safePhotos.length === 0 ? (
        <Box className={styles.emptyStateNotice}>
          📷 No technician photos uploaded yet for this job.
        </Box>
      ) : (
        <Box className={styles.photosGrid}>
          {safePhotos?.map((photo, index) => (
            <Box
              key={photo?.id || index}
              onClick={() => photo?.url && onPhotoClick?.(photo.url)}
              className={`${styles.photoThumbnail} ${
                photo?.url ? styles.photoThumbnailClickable : ''
              }`}
            >
              {photo?.url ? (
                <img
                  src={photo.url}
                  alt={photo.name || `Job photo ${index + 1}`}
                  className={styles.techFeedbackPhoto}
                />
              ) : (
                <Box className={styles.photoNoUrl}>
                  No URL
                </Box>
              )}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

export interface JobCommentsFeedProps {
  comments?: JobComment[];
  isLoading?: boolean;
}

/**
 * Comments / Activity Feed Component
 * Displays technician notes, site logs, and updates with timestamps and author attribution
 */
export const JobCommentsFeed: React.FC<JobCommentsFeedProps> = ({
  comments = [],
  isLoading = false,
}) => {
  const safeComments = Array.isArray(comments) ? comments : [];

  return (
    <Box className={styles.dashboardDetailsSection}>
      <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
        Technician Notes & Activity Feed {safeComments.length > 0 ? `(${safeComments.length})` : ''}
      </Typography>

      {isLoading ? (
        <Box className={styles.dashboardLoadingBox}>
          <CircularProgress size={24} />
        </Box>
      ) : safeComments.length === 0 ? (
        <Box className={styles.emptyStateNotice}>
          💬 No technician comments or notes logged yet.
        </Box>
      ) : (
        <Box className={styles.commentsFeedList}>
          {safeComments?.map((c, index) => (
            <Box key={c?.id || index} className={styles.commentFeedItem}>
              <Box className={styles.commentFeedHeader}>
                <Typography className={styles.commentFeedAuthor}>
                  {c?.author || 'Technician'}
                </Typography>
                {c?.createdAt && (
                  <Typography className={styles.commentFeedTime}>
                    {(() => {
                      try {
                        const d = new Date(c.createdAt);
                        return isNaN(d.getTime())
                          ? c.createdAt
                          : d.toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            });
                      } catch {
                        return c.createdAt;
                      }
                    })()}
                  </Typography>
                )}
              </Box>
              <Typography className={styles.commentFeedBody}>
                {c?.text || ''}
              </Typography>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};

export interface DispatcherWorkChecklistModuleProps {
  items?: DispatchChecklistItem[];
  onManageClick: () => void;
  isLoading?: boolean;
}

/**
 * Dispatcher Work Checklist Module Component
 * Displays high-density step-by-step task checklist with completion progress and editor launcher
 */
export const DispatcherWorkChecklistModule: React.FC<
  DispatcherWorkChecklistModuleProps
> = ({ items = [], onManageClick, isLoading = false }) => {
  const safeItems = Array.isArray(items) ? items : [];
  const completedCount = safeItems.filter((i) => i?.checked).length;
  const isAllComplete = safeItems.length > 0 && completedCount === safeItems.length;

  return (
    <Box className={styles.dashboardDetailsSection}>
      <Box className={styles.checklistHeaderRow}>
        <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
          Job Checklist
        </Typography>
        <Chip
          label={`${completedCount}/${safeItems.length || 0} completed`}
          size="small"
          color={isAllComplete ? 'success' : 'primary'}
          variant="outlined"
        />
      </Box>
      <Typography
        variant="caption"
        className={styles.checklistDescription}
      >
        Define and inspect the work tasks the technician must complete on site.
      </Typography>

      {isLoading ? (
        <Box className={styles.dashboardLoadingBox}>
          <CircularProgress size={24} />
        </Box>
      ) : safeItems.length === 0 ? (
        <Box className={styles.emptyStateNotice}>
          📋 No checklist tasks defined yet. Add tasks to guide the technician on site.
        </Box>
      ) : (
        <Box className={styles.checklistItemsList}>
          {safeItems?.map((item, idx) => (
            <Box
              key={item?.id || idx}
              className={`${styles.checklistItemRow} ${
                item?.checked ? styles.checklistItemChecked : ''
              }`}
            >
              <Box
                className={`${styles.checklistStepBadge} ${
                  item?.checked ? styles.checklistStepBadgeChecked : ''
                }`}
              >
                {item?.checked ? '✓' : idx + 1}
              </Box>
              <Typography
                variant="body2"
                className={`${styles.checklistItemText} ${
                  item?.checked ? styles.checklistItemTextChecked : ''
                }`}
              >
                {item?.text || ''}
              </Typography>
            </Box>
          ))}
        </Box>
      )}

      <Button
        id="manage-checklist-btn"
        variant="outlined"
        fullWidth
        size="small"
        onClick={onManageClick}
        className={styles.dashboardPrimaryButton}
      >
        📋 Manage Job Checklist
      </Button>
    </Box>
  );
};

/**
 * Job Checklist Editor Modal Component
 */
export const JobChecklistEditor: React.FC<JobChecklistEditorProps> = ({
  open,
  onClose,
  jobId,
  jobNotes,
  items: controlledItems,
  onItemsChange,
  onSave,
  updateScheduledJob,
  onNotification,
}) => {
  const [draftItems, setDraftItems] = useState<DispatchChecklistItem[]>(() => {
    if (controlledItems !== undefined) return controlledItems;
    if (jobNotes) return parseChecklistFromNotes(jobNotes, jobId);
    return [];
  });
  const [newItemText, setNewItemText] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Sync modal-local draft items ONLY when modal opens or target job changes.
  // Keeps unsaved edits isolated from background refreshes and the right panel until Save.
  useEffect(() => {
    if (open) {
      const initial =
        controlledItems !== undefined
          ? controlledItems
          : jobNotes
          ? parseChecklistFromNotes(jobNotes, jobId)
          : [];
      setDraftItems(initial.filter(isValidChecklistItem).map(mapChecklistItem));
      setNewItemText('');
      setInputError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, jobId]);

  const handleNewItemChange = (rawValue: string) => {
    const cleaned = stripInvisibleChars(rawValue);
    if (cleaned.length > CHECKLIST_STEP_MAX_LENGTH) {
      setNewItemText(cleaned.slice(0, CHECKLIST_STEP_MAX_LENGTH));
      setInputError(
        `Maximum ${CHECKLIST_STEP_MAX_LENGTH} characters allowed (extra characters were truncated).`
      );
      return;
    }

    setNewItemText(cleaned);
    if (inputError && cleaned.trim().length > 0) {
      setInputError(null);
    }
  };

  const handleAddItem = useCallback(
    (e?: React.MouseEvent | React.KeyboardEvent) => {
      if (e) {
        e.preventDefault();
      }
      const validation = validateChecklistStep(newItemText);
      if (!validation.valid) {
        setInputError(
          validation.error || 'Step description cannot be empty or whitespace only.'
        );
        return;
      }
      setInputError(null);

      const newItem: DispatchChecklistItem = {
        id: `step-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        text: validation.text,
        checked: false,
      };

      const updated = [...draftItems, newItem];
      setDraftItems(updated);
      setNewItemText('');

      if (onItemsChange) {
        onItemsChange(updated);
      }
    },
    [newItemText, draftItems, onItemsChange]
  );

  const handleRemoveItem = useCallback(
    (id: string, e?: React.MouseEvent) => {
      if (e) {
        e.preventDefault();
      }
      const updated = draftItems.filter((item) => item.id !== id);
      setDraftItems(updated);
      if (onItemsChange) {
        onItemsChange(updated);
      }
    },
    [draftItems, onItemsChange]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAddItem(e);
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const sanitizedItems = draftItems
      .filter(isValidChecklistItem)
      .map(mapChecklistItem);

    try {
      setIsSaving(true);
      if (onSave) {
        await onSave(sanitizedItems);
      } else if (jobId && updateScheduledJob) {
        const payload = JSON.stringify(sanitizedItems);
        await updateScheduledJob(jobId, {
          notes: `CHECKLIST:${payload}`,
        });

        try {
          localStorage.setItem(`checklist_job_${jobId}`, payload);
        } catch {
          // Ignore storage restrictions
        }

        if (onNotification) {
          onNotification(
            '✅ Checklist saved! Technician will see the updated steps immediately.',
            'success'
          );
        }
        onClose();
      } else if (jobId) {
        await updateChecklist(jobId, sanitizedItems);
        if (onNotification) {
          onNotification(
            '✅ Checklist saved! Technician will see the updated steps immediately.',
            'success'
          );
        }
        onClose();
      } else {
        onClose();
      }
    } catch (err) {
      console.error('Failed to save checklist:', err);
      if (onNotification) {
        onNotification('Failed to save checklist. Please try again.', 'error');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const isAddDisabled =
    stripInvisibleChars(newItemText).trim().length === 0 || isSaving;

  return (
    <Modal
      open={open}
      onClose={() => !isSaving && onClose()}
      aria-labelledby="checklist-modal-title"
      className={modalStyles.modalOverlay}
    >
      <Box
        component="form"
        onSubmit={handleFormSubmit}
        className={modalStyles.modalBox}
      >
        <Box className={modalStyles.modalHeader}>
          <Typography
            id="checklist-modal-title"
            variant="h6"
            className={modalStyles.modalTitle}
          >
            📋 Job Checklist Editor
          </Typography>
          <Chip
            label="Task Editor"
            size="small"
            color="success"
            className={modalStyles.taskEditorBadge}
          />
        </Box>

        <Box className={modalStyles.modalBody}>
          <Typography variant="subtitle2" className={modalStyles.sectionLabel}>
            1. DEFINE STEP-BY-STEP TASK CHECKLIST
          </Typography>

          <Box className={modalStyles.itemsList}>
            {draftItems.length === 0 ? (
              <Box className={modalStyles.emptyState}>
                <Typography variant="body2" className={modalStyles.emptyStateText}>
                  No steps defined yet. Add your first step below.
                </Typography>
              </Box>
            ) : (
              draftItems.map((item, idx) => (
                <Box key={item.id} className={modalStyles.checklistItem}>
                  <Box className={modalStyles.stepBadge}>{idx + 1}</Box>
                  <Typography variant="body2" className={modalStyles.itemText}>
                    {item.text}
                  </Typography>
                  <IconButton
                    type="button"
                    size="small"
                    onClick={(e) => handleRemoveItem(item.id, e)}
                    disabled={isSaving}
                    className={modalStyles.removeButton}
                    aria-label={`Remove step ${idx + 1}: ${item.text}`}
                  >
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </Box>
              ))
            )}
          </Box>

          <Box className={modalStyles.addItemRow}>
            <TextField
              id="new-checklist-item-input"
              className={modalStyles.addItemInput}
              fullWidth
              size="small"
              placeholder="e.g. Inspect HVAC compressor & verify coolant pressure"
              value={newItemText}
              onChange={(e) => handleNewItemChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isSaving}
              autoComplete="off"
              error={!!inputError}
              slotProps={{
                htmlInput: {
                  maxLength: CHECKLIST_STEP_MAX_LENGTH,
                },
              }}
            />
            <Button
              id="add-checklist-item-btn"
              type="button"
              variant="contained"
              onClick={(e) => handleAddItem(e)}
              disabled={isAddDisabled}
              className={modalStyles.addButton}
            >
              + Add Step
            </Button>
          </Box>

          <Box className={modalStyles.inputMetaRow}>
            {inputError && (
              <Typography variant="caption" className={modalStyles.inputErrorMessage} role="alert">
                {inputError}
              </Typography>
            )}
            <Typography
              variant="caption"
              className={`${modalStyles.charCounter} ${
                newItemText.length >= CHECKLIST_STEP_MAX_LENGTH
                  ? modalStyles.charCounterLimit
                  : ''
              }`}
            >
              {newItemText.length}/{CHECKLIST_STEP_MAX_LENGTH}
            </Typography>
          </Box>

          {draftItems.length > 0 && (
            <Typography variant="caption" className={modalStyles.stepCounter}>
              {draftItems.length} step{draftItems.length !== 1 ? 's' : ''} configured
            </Typography>
          )}
        </Box>

        <Box className={modalStyles.modalFooter}>
          <Button
            type="button"
            variant="outlined"
            startIcon={<CancelIcon />}
            onClick={onClose}
            disabled={isSaving}
            className={modalStyles.cancelButton}
          >
            Cancel
          </Button>
          <Button
            id="save-checklist-btn"
            variant="contained"
            type="submit"
            startIcon={
              isSaving ? <CircularProgress size={16} color="inherit" /> : <SaveIcon />
            }
            disabled={isSaving}
            className={modalStyles.saveButton}
          >
            {isSaving ? 'Saving...' : 'Save Changes'}
          </Button>
        </Box>
      </Box>
    </Modal>
  );
};

type ProfileUser = {
  username?: string;
  signInDetails?: {
    loginId?: string;
  };
  attributes?: Record<string, string | undefined>;
};

/**
 * Principal Dispatch Command Center Dashboard Component
 */
export const DispatchCenter: React.FC = () => {
  const [searchParams] = useSearchParams();
  const urlJobId = searchParams.get('jobId') || searchParams.get('highlight');
  const urlDate = searchParams.get('date');

  const { user } = useAuthenticator((context) => [context.user]);
  const profileUser = user as ProfileUser | undefined;

  // Ã¢â€â‚¬Ã¢â€â‚¬ Layout & Selection State Architecture Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [userRightPanelOpen, setUserRightPanelOpen] = useState<boolean | undefined>(
    undefined
  );
  // Shared selection state tracker for the active service request / job item
  const [userSelectedRequestId, setUserSelectedRequestId] = useState<
    string | null | undefined
  >(undefined);

  const [showNotification, setShowNotification] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState('');
  const [notificationType, setNotificationType] = useState<
    'success' | 'error' | 'warning'
  >('success');
  const [notificationKey, setNotificationKey] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [userSelectedDate, setUserSelectedDate] = useState<string | undefined>(
    undefined
  );
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);

  // Synchronize state resets when URL parameters change
  const [prevUrlState, setPrevUrlState] = useState({ urlJobId, urlDate });
  if (prevUrlState.urlJobId !== urlJobId || prevUrlState.urlDate !== urlDate) {
    setPrevUrlState({ urlJobId, urlDate });
    setUserSelectedRequestId(undefined);
    setUserRightPanelOpen(undefined);
    setUserSelectedDate(undefined);
  }

  // Ã¢â€â‚¬Ã¢â€â‚¬ Dispatcher Checklist Modal state Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const [checklistModalOpen, setChecklistModalOpen] = useState(false);
  const [checklistModalJobId, setChecklistModalJobId] = useState<string | null>(null);
  const [checklistDraftItems, setChecklistDraftItems] = useState<
    DispatchChecklistItem[]
  >([]);

  // Ã¢â€â‚¬Ã¢â€â‚¬ Create Technician Modal state Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const [createTechModalOpen, setCreateTechModalOpen] = useState(false);

  // Ã¢â€â‚¬Ã¢â€â‚¬ Delete Service Request Modal state Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [jobIdToDelete, setJobIdToDelete] = useState<string | null>(null);

  // Schedule mismatch confirmation state when assigning an unassigned job
  const [pendingScheduleDrop, setPendingScheduleDrop] = useState<{
    request: ServiceRequest;
    existingJob?: Schema['ScheduledJob']['type'];
    techId: string;
    originalDate: string;
    originalStartHour: number;
    originalRequestTime: string;
    dropDate: string;
    dropStartHour: number;
    dropRequestTime: string;
    duration: number;
    origIsPast: boolean;
    dropIsPast: boolean;
  } | null>(null);

  const adminDisplayName =
    profileUser?.attributes?.name ||
    profileUser?.attributes?.given_name ||
    (profileUser?.signInDetails?.loginId
      ? profileUser.signInDetails.loginId.split('@')[0]
      : '') ||
    profileUser?.username ||
    'ContractorHub Dispatch';

  const { role } = useUserRole();

  // Real-time data streams
  const {
    serviceRequests,
    loading: srLoading,
    error: srError,
    refetch: refetchServiceRequests,
    updateServiceRequest,
    deleteServiceRequest,
  } = useServiceRequests();
  const {
    technicians,
    loading: techLoading,
    error: techError,
    createTechnician,
  } = useTechnicians();
  const {
    scheduledJobs,
    refetch: refetchScheduledJobs,
    createScheduledJob,
    updateScheduledJob,
    deleteScheduledJob,
    transitionJobStatus,
  } = useScheduledJobs();
  const { clients, loading: clLoading } = useClients();

  const resyncDispatchData = useCallback(async (): Promise<boolean> => {
    const results = await Promise.allSettled([
      refetchScheduledJobs(),
      refetchServiceRequests(),
    ]);
    return results.every((r) => r.status === 'fulfilled' && r.value !== null);
  }, [refetchScheduledJobs, refetchServiceRequests]);

  // URL Deep-linking resolution
  const targetRequestFromUrl = useMemo(() => {
    if (!urlJobId) return null;
    return serviceRequests.find((r) => r.id === urlJobId) || null;
  }, [urlJobId, serviceRequests]);

  const targetScheduledJobFromUrl = useMemo(() => {
    if (!urlJobId) return null;
    return (
      scheduledJobs.find(
        (j) => j.serviceRequestId === urlJobId || j.id === urlJobId
      ) || null
    );
  }, [urlJobId, scheduledJobs]);

  const urlResolvedRequestId = useMemo(() => {
    if (!urlJobId) return null;
    return (
      targetRequestFromUrl?.id ||
      targetScheduledJobFromUrl?.serviceRequestId ||
      urlJobId
    );
  }, [urlJobId, targetRequestFromUrl, targetScheduledJobFromUrl]);

  // Derived active state: user selections take precedence, falling back to URL / data-derived values
  const selectedRequest =
    userSelectedRequestId !== undefined
      ? userSelectedRequestId
      : urlJobId
      ? urlResolvedRequestId
      : null;

  const rightPanelOpen =
    userRightPanelOpen !== undefined
      ? userRightPanelOpen
      : Boolean(
          urlJobId &&
            (targetRequestFromUrl ||
              targetScheduledJobFromUrl ||
              urlResolvedRequestId)
        );

  const selectedDate =
    userSelectedDate !== undefined
      ? userSelectedDate
      : urlDate ||
        targetScheduledJobFromUrl?.scheduledDate ||
        (targetRequestFromUrl as { scheduledDate?: string | null } | null)?.scheduledDate ||
        getTodayString();

  const setSelectedRequest = useCallback(
    (val: string | null | ((prev: string | null) => string | null)) => {
      if (typeof val === 'function') {
        setUserSelectedRequestId((prev) =>
          val(prev !== undefined ? prev : urlJobId ? urlResolvedRequestId : null)
        );
      } else {
        setUserSelectedRequestId(val);
      }
    },
    [urlJobId, urlResolvedRequestId]
  );

  const setRightPanelOpen = useCallback(
    (val: boolean | ((prev: boolean) => boolean)) => {
      if (typeof val === 'function') {
        setUserRightPanelOpen((prev) =>
          val(
            prev !== undefined
              ? prev
              : Boolean(
                  urlJobId &&
                    (targetRequestFromUrl ||
                      targetScheduledJobFromUrl ||
                      urlResolvedRequestId)
                )
          )
        );
      } else {
        setUserRightPanelOpen(val);
      }
    },
    [urlJobId, targetRequestFromUrl, targetScheduledJobFromUrl, urlResolvedRequestId]
  );

  const setSelectedDate = (val: string | ((prev: string) => string)) => {
    if (typeof val === 'function') {
      setUserSelectedDate((prev) =>
        val(
          prev !== undefined
            ? prev
            : urlDate ||
                targetScheduledJobFromUrl?.scheduledDate ||
                (targetRequestFromUrl as { scheduledDate?: string | null } | null)?.scheduledDate ||
                getTodayString()
        )
      );
    } else {
      setUserSelectedDate(val);
    }
  };

  /**
   * UNIFIED SELECTION HANDLER
   * Updates the shared selection state and ensures the right-side details panel opens
   */
  const handleJobSelect = useCallback(
    (jobId?: string | null) => {
      if (!jobId) return;
      try {
        sessionStorage.setItem('previousView', 'ADMIN');
      } catch {
        // Ignore storage restrictions
      }
      setSelectedRequest(jobId);
      setRightPanelOpen(true);
    },
    [setSelectedRequest, setRightPanelOpen]
  );

  const minCalendarDate = getCalendarMinDateString(3);

  const handleDateChange = (newDate: string) => {
    const target = newDate || getTodayString();
    if (!isDateWithinCalendarRange(target, 3)) {
      showNotification_(
        `Calendar history is limited to 3 months back (${minCalendarDate}).`,
        'warning'
      );
      setSelectedDate(minCalendarDate);
      return;
    }
    setSelectedDate(target);
  };

  const handleStepDate = (offsetDays: number) => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const next = new Date(y, (m || 1) - 1, (d || 1) + offsetDays);
    const yyyy = next.getFullYear();
    const mm = String(next.getMonth() + 1).padStart(2, '0');
    const dd = String(next.getDate()).padStart(2, '0');
    handleDateChange(`${yyyy}-${mm}-${dd}`);
  };

  const handleCreateTechnician = async (techData: CreateTechnicianData) => {
    try {
      const created = await createTechnician(techData);
      showNotification_(
        `Technician "${created.name}" created successfully!`,
        'success'
      );
    } catch (err) {
      console.error('Failed to create technician:', err);
      const msg = err instanceof Error ? err.message : 'Failed to create technician';
      showNotification_(msg, 'error');
      throw err;
    }
  };

  // Filter scheduled jobs by selectedDate and attach serviceType & client metadata
  const filteredJobs = useMemo(() => {
    return scheduledJobs
      .filter((job) => {
        const jobDate = job.scheduledDate || getTodayString();
        return jobDate === selectedDate;
      })
      .map((job) => {
        const req = serviceRequests.find((r) => r.id === job.serviceRequestId);
        const serviceType =
          req?.service ||
          (job as unknown as { serviceType?: string; service?: string }).serviceType ||
          (job as unknown as { service?: string }).service ||
          '';
        const clientName =
          req?.client ||
          (job as unknown as { clientName?: string; client?: string }).clientName ||
          (job as unknown as { client?: string }).client ||
          'Unknown';
        const resolvedStatus =
          (req?.status as string) === 'Cancelled'
            ? 'Cancelled'
            : job.status || req?.status || 'Scheduled';
        const resolvedJobNumber =
          (job as { jobNumber?: string | null }).jobNumber ||
          (req as { jobNumber?: string | null } | undefined)?.jobNumber ||
          undefined;
        return {
          ...job,
          ...(resolvedJobNumber ? { jobNumber: resolvedJobNumber } : {}),
          status: resolvedStatus,
          serviceType,
          service_name: serviceType,
          clientName,
        };
      });
  }, [scheduledJobs, selectedDate, serviceRequests]);

  // Filter service requests to show only unassigned jobs in the queue
  const pendingRequests = useMemo(() => {
    return serviceRequests.filter(
      (req) => req.status === 'Unassigned' || (!req.status && !req.assignedTechnicianId)
    );
  }, [serviceRequests]);

  /**
   * ALIGNED DATA FETCHING & FILTERING MECHANISM
   * Handles both assigned and unassigned records identically via unique ID mapping
   */
  const selectedServiceReq = useMemo(() => {
    if (!selectedRequest) return null;
    // 1. Direct match on ServiceRequest ID (unassigned queue items or direct ID lookup)
    const directMatch = serviceRequests.find((r) => r.id === selectedRequest);
    if (directMatch) return directMatch;

    // 2. Lookup via ScheduledJob (resolves when scheduledJob ID or serviceRequestId was passed)
    const matchedJob = scheduledJobs.find(
      (j) => j.id === selectedRequest || j.serviceRequestId === selectedRequest
    );
    if (matchedJob) {
      const existingReq = serviceRequests.find(
        (r) => r.id === matchedJob.serviceRequestId
      );
      if (existingReq) return existingReq;

      // Fallback synthesis from matched ScheduledJob data so the right-side inspection panel always displays
      const synthesizedReq: ServiceRequest = {
        id: matchedJob.serviceRequestId || matchedJob.id || selectedRequest,
        jobNumber: matchedJob.jobNumber ?? null,
        client:
          (matchedJob as any).clientName ||
          (matchedJob as any).client ||
          'Client',
        service:
          (matchedJob as any).serviceType ||
          (matchedJob as any).service ||
          (matchedJob as any).service_name ||
          'Scheduled Service',
        location:
          (matchedJob as any).location ||
          (matchedJob as any).address ||
          'On Site',
        requestTime:
          (matchedJob as any).requestTime ||
          `${matchedJob.startHour || 9}:00`,
        estimatedDuration:
          (matchedJob as any).estimatedDuration ||
          `${matchedJob.duration || 1} hr`,
        priority: ((matchedJob as any).priority as any) || 'medium',
        type: ((matchedJob as any).type as any) || 'Scheduled',
        status: (matchedJob.status as any) || 'Assigned',
        notes: matchedJob.notes || '',
        assignedTechnicianId: matchedJob.techId || null,
      };
      return synthesizedReq;
    }

    return null;
  }, [selectedRequest, serviceRequests, scheduledJobs]);

  // Edit states for service request
  const [editService, setEditService] = useState('');
  const [editPriority, setEditPriority] = useState<'high' | 'medium' | 'low'>('low');
  const [editLocation, setEditLocation] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editType, setEditType] = useState<'Emergency' | 'WebRequest' | 'Scheduled'>(
    'Scheduled'
  );
  const [editTechnicianId, setEditTechnicianId] = useState<string>('');
  const [editStatus, setEditStatus] = useState<string>('Unassigned');
  const [editErrors, setEditErrors] = useState<{ service?: string; location?: string }>({});
  const [syncedServiceReqKey, setSyncedServiceReqKey] = useState<string | null>(
    null
  );
  const [syncedEntityId, setSyncedEntityId] = useState<string | null>(null);
  const [syncedBaseline, setSyncedBaseline] = useState<JobSnapshot | null>(null);
  const [hasRemoteUpdateBanner, setHasRemoteUpdateBanner] = useState(false);

  // Status FSM, confirmation modal, and optimistic conflict states
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [pendingTargetStatus, setPendingTargetStatus] =
    useState<CanonicalJobStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [lastFailedStatusAction, setLastFailedStatusAction] = useState<{
    targetStatus: CanonicalJobStatus;
    reason?: string;
  } | null>(null);
  const [confirmModalAction, setConfirmModalAction] =
    useState<AllowedStatusAction | null>(null);
  const [conflictModalState, setConflictModalState] = useState<{
    open: boolean;
    latestJob: JobSnapshot | null;
    message: string;
  }>({
    open: false,
    latestJob: null,
    message: '',
  });

  // Linked scheduled job for checklist manager and inspection details
  const rightPanelJob = useMemo(() => {
    if (!selectedServiceReq && !selectedRequest) return null;
    const targetId = selectedServiceReq?.id || selectedRequest;
    return (
      scheduledJobs.find(
        (j) =>
          j.id === selectedRequest ||
          j.serviceRequestId === selectedRequest ||
          j.id === targetId ||
          j.serviceRequestId === targetId ||
          (selectedServiceReq &&
            (j.serviceRequestId === selectedServiceReq.id ||
              j.id === selectedServiceReq.id))
      ) || null
    );
  }, [selectedServiceReq, selectedRequest, scheduledJobs]);

  const isEditFormDirty = Boolean(
    syncedBaseline &&
      selectedServiceReq &&
      syncedEntityId === selectedServiceReq.id &&
      (editService !== (syncedBaseline.service || '') ||
        editPriority !== (syncedBaseline.priority || 'low') ||
        editLocation !== (syncedBaseline.location || '') ||
        editNotes !== (syncedBaseline.notes || '') ||
        editType !== (syncedBaseline.type || 'Scheduled') ||
        editTechnicianId !== String(syncedBaseline.techId || '') ||
        normalizeJobStatus(editStatus) !== normalizeJobStatus(syncedBaseline.status || 'Unassigned'))
  );

  const selectedServiceReqKey = selectedServiceReq
    ? JSON.stringify([
        selectedServiceReq.id,
        selectedServiceReq.service,
        selectedServiceReq.priority,
        selectedServiceReq.location,
        selectedServiceReq.notes,
        selectedServiceReq.type,
        selectedServiceReq.status,
        selectedServiceReq.assignedTechnicianId,
        (selectedServiceReq as unknown as { version?: number }).version ?? 1,
        selectedServiceReq.updatedAt,
        rightPanelJob?.techId,
        rightPanelJob?.status,
        (rightPanelJob as unknown as { version?: number } | null)?.version ?? 1,
        rightPanelJob?.updatedAt,
      ])
    : null;

  // Synchronize edit states with selected service request (protecting unsaved local edits)
  if (selectedServiceReq && selectedServiceReqKey !== syncedServiceReqKey) {
    const isSwitchingWorkOrder = syncedEntityId !== selectedServiceReq.id;
    const rawEffectiveStatus =
      (selectedServiceReq.status as string) === 'Cancelled'
        ? 'Cancelled'
        : rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
    const effectiveSelectStatus = toServiceRequestStatus(
      normalizeJobStatus(rawEffectiveStatus)
    );
    const nextSnapshot: JobSnapshot = {
      id: rightPanelJob?.id || selectedServiceReq.id!,
      serviceRequestId: selectedServiceReq.id!,
      service: selectedServiceReq.service || '',
      priority: selectedServiceReq.priority || 'low',
      location: selectedServiceReq.location || '',
      notes: selectedServiceReq.notes || '',
      type: selectedServiceReq.type || 'Scheduled',
      status: rawEffectiveStatus,
      techId: rightPanelJob?.techId ?? selectedServiceReq.assignedTechnicianId ?? null,
      assignedTechnicianId: selectedServiceReq.assignedTechnicianId ?? rightPanelJob?.techId ?? null,
      scheduledDate: rightPanelJob?.scheduledDate ?? null,
      startHour: rightPanelJob?.startHour ?? null,
      version:
        (rightPanelJob as unknown as { version?: number } | null)?.version ??
        (selectedServiceReq as unknown as { version?: number }).version ??
        1,
      updatedAt: rightPanelJob?.updatedAt || selectedServiceReq.updatedAt || null,
    };

    if (isSwitchingWorkOrder || !isEditFormDirty) {
      setSyncedServiceReqKey(selectedServiceReqKey);
      setSyncedEntityId(selectedServiceReq.id || null);
      setSyncedBaseline(nextSnapshot);
      setEditService(selectedServiceReq.service || '');
      setEditPriority(selectedServiceReq.priority || 'low');
      setEditLocation(selectedServiceReq.location || '');
      setEditNotes(selectedServiceReq.notes || '');
      setEditType(selectedServiceReq.type || 'Scheduled');
      setEditTechnicianId(nextSnapshot.techId || '');
      setEditStatus(effectiveSelectStatus);
      setEditErrors({});
      setStatusError(null);
      setHasRemoteUpdateBanner(false);
    } else {
      // Preserve unsaved form edits and alert dispatcher of concurrent remote change
      setSyncedServiceReqKey(selectedServiceReqKey);
      setHasRemoteUpdateBanner(true);
    }
  } else if (!selectedServiceReq && syncedServiceReqKey) {
    setSyncedServiceReqKey(null);
    setSyncedEntityId(null);
    setSyncedBaseline(null);
    setHasRemoteUpdateBanner(false);
    setEditErrors({});
  }

  // Parse notes and local caches to get technician comments and photos
  const techFeedback = useMemo(() => {
    const job = rightPanelJob || selectedServiceReq;
    if (!job) return null;

    let comment = '';
    let photos: Array<{ id: string; url: string; name: string }> = [];

    if (job.notes) {
      if (job.notes.startsWith('CHECKLIST:')) {
        // Plain checklist prefix, comments/photos might be in localStorage
      } else {
        try {
          const parsed = JSON.parse(job.notes);
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.comment === 'string') comment = parsed.comment;
            if (Array.isArray(parsed.photos)) photos = parsed.photos;
            else if (Array.isArray(parsed.technicianPhotos)) photos = parsed.technicianPhotos;
          }
        } catch {
          // If not valid JSON, treat raw notes as a technician comment
          if (!job.notes.startsWith('CHECKLIST:')) {
            comment = job.notes;
          }
        }
      }
    }

    // Check localStorage fallback if empty
    const jId = job.id || (job as any).serviceRequestId;
    if (!comment && jId) {
      try {
        const cachedComment = localStorage.getItem(`comment_job_${jId}`);
        if (cachedComment) comment = cachedComment;
      } catch {
        // Ignore storage access issues
      }
    }
    if ((!photos || photos.length === 0) && jId) {
      try {
        const cachedPhotos = localStorage.getItem(`photos_job_${jId}`);
        if (cachedPhotos) {
          const parsed = JSON.parse(cachedPhotos);
          if (Array.isArray(parsed)) photos = parsed;
        }
      } catch {
        // Ignore storage access issues
      }
    }

    if (!comment && photos.length === 0) {
      return null;
    }

    return { comment, photos };
  }, [rightPanelJob, selectedServiceReq]);

  // Selected job related relations state (photos, comments feed, checklist items)
  const [selectedJobRelations, setSelectedJobRelations] = useState<{
    technicianPhotos: JobPhoto[];
    comments: JobComment[];
    checklistItems: DispatchChecklistItem[];
  } | null>(null);
  const [isLoadingRelations, setIsLoadingRelations] = useState<boolean>(false);

  // Trigger data fetching for selected job relations whenever selection changes
  useEffect(() => {
    if (!selectedRequest) {
      setSelectedJobRelations(null);
      return;
    }

    let isMounted = true;
    setIsLoadingRelations(true);

    const fetchRelations = async () => {
      try {
        const jobWithRelations = await scheduledJobAPI.getJobWithRelations(selectedRequest);
        if (isMounted) {
          setSelectedJobRelations({
            technicianPhotos: jobWithRelations?.technicianPhotos || [],
            comments: jobWithRelations?.comments || [],
            checklistItems: jobWithRelations?.checklistItems || [],
          });
          setIsLoadingRelations(false);
        }
      } catch (err) {
        console.error('Error fetching job relations for right panel:', err);
        if (isMounted) {
          const fallbackPopulated = populateJobRelations(
            rightPanelJob || selectedServiceReq,
            selectedServiceReq
          );
          setSelectedJobRelations({
            technicianPhotos: fallbackPopulated?.technicianPhotos || [],
            comments: fallbackPopulated?.comments || [],
            checklistItems: fallbackPopulated?.checklistItems || [],
          });
          setIsLoadingRelations(false);
        }
      }
    };

    fetchRelations();

    return () => {
      isMounted = false;
    };
  }, [selectedRequest, scheduledJobs, serviceRequests, rightPanelJob, selectedServiceReq]);

  // Get selected client details
  const selectedClient = useMemo(() => {
    if (!selectedServiceReq) return null;
    return clients.find((c) => c.name === selectedServiceReq.client) || null;
  }, [selectedServiceReq, clients]);

  const getTechnicianName = (techId: string): string => {
    return technicians.find((t) => t.id === techId)?.name || 'Unknown';
  };

  const getTechnicianColor = (techId: string): string => {
    return technicians.find((t) => t.id === techId)?.color || '#9e9e9e';
  };

  const getAvatarInitials = (name: string): string => {
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase();
  };

  const getPriorityColor = (priority: string | null | undefined) => {
    switch (priority) {
      case 'high':
        return '#f44336';
      case 'medium':
        return '#ff9800';
      case 'low':
        return '#4caf50';
      default:
        return '#9e9e9e';
    }
  };

  const handleSave = async () => {
    if (!selectedServiceReq) {
      showNotification_('No work order selected', 'error');
      return;
    }

    const serviceError = validateRequiredText(editService, 'Service description', 3);
    const locationError = validateRequiredText(editLocation, 'Location', 2);

    if (serviceError || locationError) {
      setEditErrors({ service: serviceError, location: locationError });
      showNotification_(
        serviceError || locationError || 'Please complete all required work order fields.',
        'error'
      );
      return;
    }

    setEditErrors({});
    const trimmedService = editService.trim();
    const trimmedLocation = editLocation.trim();
    const trimmedNotes = editNotes.trim();

    const confirmedServerStatus =
      (selectedServiceReq.status as string) === 'Cancelled'
        ? 'Cancelled'
        : rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
    const confirmedSelectStatus = toServiceRequestStatus(
      normalizeJobStatus(confirmedServerStatus)
    );

    // Validate status transition via shared FSM before hitting the API
    if (normalizeJobStatus(editStatus) !== normalizeJobStatus(confirmedServerStatus)) {
      const transitionCheck = validateStatusTransition(
        confirmedServerStatus,
        editStatus,
        {
          role: role ?? 'Admin',
          confirmed: editStatus === 'Unassigned',
          authorizedToReopen: true,
        }
      );
      if (!transitionCheck.valid) {
        if (transitionCheck.code === 'CONFIRMATION_REQUIRED' || transitionCheck.code === 'REASON_REQUIRED') {
          const matchingAction = getAllowedStatusActions(confirmedServerStatus, role ?? 'Admin', {
            includeUnassign: true,
          }).find((a) => a.targetStatus === normalizeJobStatus(editStatus));
          if (matchingAction) {
            setConfirmModalAction(matchingAction);
            return;
          }
        }
        setEditStatus(confirmedSelectStatus);
        showNotification_(
          transitionCheck.error || 'Invalid status transition.',
          'error'
        );
        return;
      }
    }

    try {
      setIsSaving(true);
      const associated = scheduledJobs.find(
        (job) =>
          job.serviceRequestId === selectedServiceReq.id ||
          job.id === selectedServiceReq.id ||
          job.id === selectedRequest ||
          job.serviceRequestId === selectedRequest
      );
      const effectiveTechIdToSave =
        editStatus === 'Unassigned' ? '' : editTechnicianId.trim();

      if (
        !effectiveTechIdToSave &&
        (editStatus === 'Assigned' ||
          editStatus === 'InProgress' ||
          editStatus === 'Completed')
      ) {
        showNotification_(
          'Please select an assigned technician or set status to Unassigned.',
          'error'
        );
        return;
      }

      if (!associated && effectiveTechIdToSave) {
        const resolved = resolveRequestSchedule(
          selectedServiceReq,
          null,
          selectedDate
        );
        if (isPastDateTime(resolved.effectiveOriginalDate, resolved.originalRequestTime)) {
          showNotification_(
            'Invalid time slot: Cannot schedule a job on a past date or time.',
            'warning'
          );
          return;
        }
        const conflict = findTechnicianConflict({
          techId: effectiveTechIdToSave,
          scheduledDate: resolved.effectiveOriginalDate,
          startHour: resolved.originalStartHour,
          duration: resolved.duration,
          excludeServiceRequestId: selectedServiceReq.id,
          scheduledJobs,
        });
        if (conflict.hasConflict && conflict.conflictingJob) {
          const techName = getTechnicianName(effectiveTechIdToSave);
          showNotification_(
            `Scheduling conflict: ${techName} is already booked (${conflict.formattedSlot || ''}) on ${resolved.effectiveOriginalDate}.`,
            'warning'
          );
          return;
        }
      } else if (
        associated &&
        effectiveTechIdToSave &&
        effectiveTechIdToSave !== associated.techId
      ) {
        const targetDate = associated.scheduledDate || selectedDate;
        const targetHour = associated.startHour ?? parseStartHour(selectedServiceReq.requestTime);
        const targetDur = associated.duration ?? parseDurationHours(selectedServiceReq.estimatedDuration);
        const conflict = findTechnicianConflict({
          techId: effectiveTechIdToSave,
          scheduledDate: targetDate,
          startHour: targetHour,
          duration: targetDur,
          excludeJobId: associated.id,
          excludeServiceRequestId: selectedServiceReq.id,
          scheduledJobs,
        });
        if (conflict.hasConflict && conflict.conflictingJob) {
          const techName = getTechnicianName(effectiveTechIdToSave);
          showNotification_(
            `Scheduling conflict: ${techName} is already booked (${conflict.formattedSlot || ''}) on ${targetDate}.`,
            'warning'
          );
          return;
        }
      }

      const prevServiceReqSnapshot: Partial<Schema['ServiceRequest']['type']> = {
        service: selectedServiceReq.service,
        priority: selectedServiceReq.priority,
        location: selectedServiceReq.location,
        notes: selectedServiceReq.notes,
        type: selectedServiceReq.type,
        status: selectedServiceReq.status,
        assignedTechnicianId: selectedServiceReq.assignedTechnicianId,
      };

      let expectedVersion = syncedBaseline?.version ?? undefined;
      let expectedUpdatedAt = syncedBaseline?.updatedAt ?? undefined;
      const statusChanged =
        normalizeJobStatus(editStatus) !== normalizeJobStatus(confirmedServerStatus);

      // If status changed, perform atomic FSM transition first across ScheduledJob & ServiceRequest
      if (statusChanged && editStatus !== 'Unassigned' && (associated || !effectiveTechIdToSave)) {
        const transitionRes = await transitionJobStatus(
          associated?.id || selectedServiceReq.id!,
          {
            targetStatus: normalizeJobStatus(editStatus),
            expectedVersion,
            expectedUpdatedAt,
            role: role ?? 'Admin',
            confirmed: true,
            authorizedToReopen: true,
          }
        );
        expectedVersion = transitionRes.merged.version ?? undefined;
        expectedUpdatedAt = transitionRes.merged.updatedAt ?? undefined;
      }

      const reqExistsInSr = serviceRequests.some(
        (r) => r.id === selectedServiceReq.id
      );
      let didUpdateServiceRequest = false;
      if (reqExistsInSr) {
        await updateServiceRequest(
          selectedServiceReq.id!,
          {
            service: trimmedService,
            priority: editPriority,
            location: trimmedLocation,
            notes: trimmedNotes,
            type: editType,
            ...(editStatus === 'Unassigned'
              ? { status: 'Unassigned', assignedTechnicianId: null }
              : !statusChanged
              ? {
                  status: confirmedSelectStatus as Schema['ServiceRequest']['type']['status'],
                  assignedTechnicianId:
                    effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || null,
                }
              : {
                  status: editStatus as Schema['ServiceRequest']['type']['status'],
                  assignedTechnicianId:
                    effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || null,
                }),
          },
          {
            expectedVersion: associated || statusChanged ? undefined : expectedVersion,
            expectedUpdatedAt: associated || statusChanged ? undefined : expectedUpdatedAt,
            role: role ?? 'Admin',
            confirmed: true,
            skipFsmValidation: true,
          }
        );
        didUpdateServiceRequest = true;
      }

      if (associated) {
        if (editStatus === 'Unassigned') {
          try {
            const linkedSchedJobs = scheduledJobs.filter(
              (j) =>
                j.id === associated.id ||
                (selectedServiceReq.id && j.serviceRequestId === selectedServiceReq.id)
            );
            for (const lj of linkedSchedJobs) {
              if (lj.id) {
                await deleteScheduledJob(lj.id);
              }
            }
          } catch (deleteJobError) {
            let rolledBack = false;
            if (didUpdateServiceRequest) {
              try {
                await updateServiceRequest(
                  selectedServiceReq.id!,
                  prevServiceReqSnapshot,
                  {
                    role: role ?? 'Admin',
                    confirmed: true,
                    skipFsmValidation: true,
                  }
                );
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to restore ServiceRequest after deleteScheduledJob failure:',
                  rollbackError
                );
              }
            }
            await resyncDispatchData();
            setEditStatus(confirmedSelectStatus);
            const deleteErrMsg =
              deleteJobError instanceof Error
                ? deleteJobError.message
                : 'Failed to delete scheduled job';
            showNotification_(
              rolledBack
                ? `Unassign failed at deleteScheduledJob (${deleteErrMsg}). ServiceRequest changes were rolled back.`
                : `Unassign failed at deleteScheduledJob (${deleteErrMsg}). Authoritative state was resynced.`,
              'error'
            );
            return;
          }
        } else {
          let finalScheduledNotes = trimmedNotes;
          if (associated.notes && !trimmedNotes.startsWith('CHECKLIST:')) {
            try {
              const assocParsed = associated.notes.startsWith('CHECKLIST:')
                ? { checklist: JSON.parse(associated.notes.replace('CHECKLIST:', '')) }
                : JSON.parse(associated.notes);
              if (
                assocParsed &&
                typeof assocParsed === 'object' &&
                !Array.isArray(assocParsed) &&
                (Array.isArray(assocParsed.checklist) || Array.isArray(assocParsed.checklistItems))
              ) {
                finalScheduledNotes = JSON.stringify({
                  ...assocParsed,
                  ...(trimmedNotes ? { initialNotes: trimmedNotes } : {}),
                });
              }
            } catch {
              // Keep trimmedNotes if associated.notes is plain text
            }
          }

          try {
            await updateScheduledJob(
              associated.id!,
              {
                ...(effectiveTechIdToSave ? { techId: effectiveTechIdToSave } : {}),
                notes: finalScheduledNotes,
              },
              {
                expectedVersion: statusChanged ? undefined : expectedVersion,
                expectedUpdatedAt: statusChanged ? undefined : expectedUpdatedAt,
                role: role ?? 'Admin',
                confirmed: true,
                skipFsmValidation: true,
              }
            );
          } catch (updateJobError) {
            let rolledBack = false;
            if (didUpdateServiceRequest) {
              try {
                await updateServiceRequest(
                  selectedServiceReq.id!,
                  prevServiceReqSnapshot,
                  {
                    role: role ?? 'Admin',
                    confirmed: true,
                    skipFsmValidation: true,
                  }
                );
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to restore ServiceRequest after updateScheduledJob failure:',
                  rollbackError
                );
              }
            }
            await resyncDispatchData();
            setEditStatus(confirmedSelectStatus);
            if (isOptimisticLockConflictError(updateJobError)) {
              setConflictModalState({
                open: true,
                latestJob: updateJobError.latestJob ?? null,
                message:
                  'This job was updated remotely while you were editing. Your unsaved changes have been preserved.',
              });
            } else {
              const updateErrMsg =
                updateJobError instanceof Error
                  ? updateJobError.message
                  : 'Failed to update scheduled job';
              showNotification_(
                rolledBack
                  ? `Save failed at updateScheduledJob (${updateErrMsg}). ServiceRequest changes were rolled back.`
                  : `Save failed at updateScheduledJob (${updateErrMsg}). Authoritative state was resynced.`,
                'error'
              );
            }
            return;
          }
        }
      } else if (effectiveTechIdToSave && editStatus !== 'Unassigned' && editStatus !== 'Cancelled') {
        const resolved = resolveRequestSchedule(
          selectedServiceReq,
          null,
          selectedDate
        );
        const targetTech = technicians.find((t) => t.id === effectiveTechIdToSave);
        const targetTechSub =
          (targetTech as { cognitoSub?: string | null } | undefined)?.cognitoSub ||
          undefined;
        const reqJobNumber =
          (selectedServiceReq as { jobNumber?: string | null }).jobNumber || undefined;
        await createScheduledJob({
          techId: effectiveTechIdToSave,
          serviceRequestId: selectedServiceReq.id!,
          startHour: resolved.originalStartHour,
          duration: resolved.duration,
          status: 'Scheduled',
          scheduledDate: resolved.effectiveOriginalDate,
          ...(reqJobNumber ? { jobNumber: reqJobNumber } : {}),
          ...(targetTechSub ? { technicianOwner: targetTechSub } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
        });
      }

      try {
        const client =
          clients.find(
            (c) =>
              c.name === selectedServiceReq.client ||
              c.id === selectedServiceReq.client
          ) || (await resolveClientForJob(selectedServiceReq.client, clients));
        const dynamicClientEmail = client?.email?.trim();
        if (dynamicClientEmail && client) {
          const effectiveTechId =
            editStatus === 'Unassigned'
              ? null
              : effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || associated?.techId;
          const techName = effectiveTechId
            ? getTechnicianName(effectiveTechId)
            : undefined;
          const resolvedScheduledDate =
            associated?.scheduledDate ||
            (selectedServiceReq as { scheduledDate?: string | null }).scheduledDate ||
            undefined;
          sendJobUpdatedNotification({
            clientName: client.name,
            clientEmail: dynamicClientEmail,
            job: {
              id: selectedServiceReq.id,
              service: editService,
              client: client.name,
              location: editLocation,
              type: editType,
              priority: editPriority,
              status: editStatus,
              scheduledDate: resolvedScheduledDate,
              requestTime: selectedServiceReq.requestTime,
              estimatedDuration: selectedServiceReq.estimatedDuration,
              assignedTechnicianName: techName,
              notes: editNotes,
            },
            changesSummary: `Status updated to ${editStatus}, Service: ${editService}`,
            cachedClients: clients,
            senderName: adminDisplayName,
          }).catch((err) =>
            console.error('[DispatchCenter] Failed to send update email:', err)
          );
        }

        const effectiveTechId =
          editStatus === 'Unassigned'
            ? null
            : effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || associated?.techId;
        if (effectiveTechId) {
          const tech =
            technicians.find((t) => t.id === effectiveTechId) ||
            (await resolveTechnicianForJob(effectiveTechId, technicians));
          const dynamicTechEmail = tech?.email?.trim();
          if (dynamicTechEmail && tech) {
            const resolvedScheduledDate =
              associated?.scheduledDate ||
              (selectedServiceReq as { scheduledDate?: string | null }).scheduledDate ||
              undefined;
            sendTechnicianJobUpdateNotification({
              technicianName: tech.name,
              technicianEmail: dynamicTechEmail,
              technicianId: effectiveTechId,
              job: {
                id: selectedServiceReq.id,
                service: editService,
                client: client?.name || selectedServiceReq.client,
                location: editLocation,
                type: editType,
                priority: editPriority,
                status: editStatus,
                scheduledDate: resolvedScheduledDate,
                requestTime: selectedServiceReq.requestTime,
                estimatedDuration: selectedServiceReq.estimatedDuration,
                notes: editNotes,
              },
              changesSummary: `Status updated to ${editStatus}, Service: ${editService}`,
              cachedTechnicians: technicians,
              senderName: adminDisplayName,
            }).catch((err) =>
              console.error('[DispatchCenter] Failed to send technician update email:', err)
            );
          }
        }
      } catch (notifyErr) {
        console.error('[DispatchCenter] Error preparing update email:', notifyErr);
      }

      setSyncedServiceReqKey(null);
      setHasRemoteUpdateBanner(false);
      showNotification_('Work order saved successfully!', 'success');
    } catch (error) {
      if (isOptimisticLockConflictError(error)) {
        await resyncDispatchData();
        setConflictModalState({
          open: true,
          latestJob: error.latestJob ?? null,
          message:
            'This job was updated remotely while you were editing. Your unsaved changes have been preserved.',
        });
      } else {
        await resyncDispatchData();
        setEditStatus(confirmedSelectStatus);
        const errorMessage =
          error instanceof Error ? error.message : 'Failed to save work order';
        showNotification_(`Save failed at updateServiceRequest (${errorMessage}). State was resynced.`, 'error');
      }
      console.error('Save error:', error);
    } finally {
      setIsSaving(false);
    }
  };

  // Dedicated guarded status transition handler for DispatchCenter quick actions & confirm modal
  const executeDispatcherStatusTransition = async (
    targetStatus: CanonicalJobStatus,
    reason?: string
  ) => {
    if (!selectedServiceReq || isUpdatingStatus) return;
    const targetId = rightPanelJob?.id || selectedServiceReq.id;
    if (!targetId) return;

    setIsUpdatingStatus(true);
    setPendingTargetStatus(targetStatus);
    setStatusError(null);

    try {
      const linkedJobsForUnassign =
        targetStatus === 'Unassigned'
          ? scheduledJobs.filter(
              (j) =>
                j.id === targetId ||
                j.id === selectedServiceReq.id ||
                j.serviceRequestId === selectedServiceReq.id
            )
          : [];

      const result = await transitionJobStatus(targetId, {
        targetStatus,
        expectedVersion: syncedBaseline?.version ?? undefined,
        expectedUpdatedAt: syncedBaseline?.updatedAt ?? undefined,
        reason,
        role: role ?? 'Admin',
        confirmed: true,
        authorizedToReopen: true,
      });

      if (targetStatus === 'Unassigned') {
        for (const lj of linkedJobsForUnassign) {
          if (lj.id) {
            await deleteScheduledJob(lj.id);
          }
        }
      }

      const nextStatus =
        targetStatus === 'Unassigned'
          ? 'Unassigned'
          : result.merged.status || targetStatus;
      setEditStatus(toServiceRequestStatus(normalizeJobStatus(nextStatus)));
      if (targetStatus === 'Unassigned') {
        setEditTechnicianId('');
      }
      setSyncedBaseline({
        ...result.merged,
        ...(targetStatus === 'Unassigned'
          ? { status: 'Unassigned', techId: null, assignedTechnicianId: null }
          : {}),
      });
      setSyncedServiceReqKey(null);
      setConfirmModalAction(null);
      setLastFailedStatusAction(null);
      setHasRemoteUpdateBanner(false);
      await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);
      showNotification_(
        targetStatus === 'Unassigned'
          ? 'Job unassigned and returned to Service Queue.'
          : `Status updated to ${getStatusDisplayLabel(nextStatus)}.`,
        'success'
      );
    } catch (err) {
      if (isOptimisticLockConflictError(err)) {
        setConfirmModalAction(null);
        setConflictModalState({
          open: true,
          latestJob: err.latestJob ?? null,
          message:
            'This job was updated by another user while you were changing status. Reload latest before trying again.',
        });
      } else {
        const msg =
          err instanceof Error ? err.message : 'Status update failed. Please retry.';
        setStatusError(msg);
        setLastFailedStatusAction({ targetStatus, reason });
        showNotification_(msg, 'error');
      }
    } finally {
      setIsUpdatingStatus(false);
      setPendingTargetStatus(null);
    }
  };

  const handleSelectDispatcherStatusAction = (action: AllowedStatusAction) => {
    if (isUpdatingStatus) return;
    setStatusError(null);
    if (action.requiresConfirmation) {
      setConfirmModalAction(action);
      return;
    }
    void executeDispatcherStatusTransition(action.targetStatus);
  };

  const handleReloadLatestFromConflict = async (preserveDraftNotes = true) => {
    const draftNotes = preserveDraftNotes ? editNotes : '';
    setConflictModalState({ open: false, latestJob: null, message: '' });
    setHasRemoteUpdateBanner(false);
    setSyncedServiceReqKey(null);
    setSyncedEntityId(null);
    await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);
    if (preserveDraftNotes && draftNotes) {
      setEditNotes(draftNotes);
    }
    showNotification_('Reloaded latest work order state.', 'success');
  };

  const handleDeleteClick = (id?: string) => {
    const targetId = id || selectedServiceReq?.id;
    if (!targetId) {
      showNotification_('No work order selected to delete', 'error');
      return;
    }
    setJobIdToDelete(targetId);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    const targetId = jobIdToDelete || selectedServiceReq?.id;
    if (!targetId) {
      setIsDeleteModalOpen(false);
      setJobIdToDelete(null);
      return;
    }

    try {
      setIsSaving(true);
      const targetReq =
        serviceRequests.find((r) => r.id === targetId) || selectedServiceReq;
      const linkedJobs = scheduledJobs.filter(
        (job) => job.serviceRequestId === targetId || job.id === targetId
      );
      const primaryAssociated = linkedJobs[0];
      const linkedJobSnapshots = linkedJobs
        .filter((job): job is typeof job & { id: string } => Boolean(job.id))
        .map((job) => ({
          id: job.id,
          techId: job.techId,
          serviceRequestId: job.serviceRequestId,
          startHour: job.startHour ?? 8,
          duration: job.duration ?? 2,
          status: (
            job.status === 'InProgress' ||
            job.status === 'Completed' ||
            job.status === 'Cancelled'
              ? job.status
              : 'Scheduled'
          ) as 'Scheduled' | 'InProgress' | 'Completed' | 'Cancelled',
          notes: job.notes ?? undefined,
          scheduledDate: job.scheduledDate ?? undefined,
        }));

      const deletedJobSnapshots: typeof linkedJobSnapshots = [];
      for (const jobSnap of linkedJobSnapshots) {
        try {
          await deleteScheduledJob(jobSnap.id);
          deletedJobSnapshots.push(jobSnap);
        } catch (jobDeleteError) {
          let rolledBackCount = 0;
          for (const deletedSnap of deletedJobSnapshots) {
            try {
              await createScheduledJob({
                techId: deletedSnap.techId,
                serviceRequestId: deletedSnap.serviceRequestId,
                startHour: deletedSnap.startHour,
                duration: deletedSnap.duration,
                status: deletedSnap.status,
                ...(deletedSnap.notes ? { notes: deletedSnap.notes } : {}),
                ...(deletedSnap.scheduledDate
                  ? { scheduledDate: deletedSnap.scheduledDate }
                  : {}),
              });
              rolledBackCount += 1;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to restore deleted ScheduledJob during rollback:',
                rollbackError
              );
            }
          }
          await resyncDispatchData();
          const errMsg =
            jobDeleteError instanceof Error
              ? jobDeleteError.message
              : 'Failed to delete linked scheduled job';
          showNotification_(
            deletedJobSnapshots.length > 0 && rolledBackCount === deletedJobSnapshots.length
              ? `Delete stopped at deleteScheduledJob (${errMsg}). Previously deleted slots were rolled back; work order was not deleted.`
              : `Delete stopped at deleteScheduledJob (${errMsg}). Authoritative state was resynced; work order was not deleted.`,
            'error'
          );
          return;
        }
      }

      if (serviceRequests.some((r) => r.id === targetId)) {
        try {
          await deleteServiceRequest(targetId);
        } catch (srDeleteError) {
          let rolledBackCount = 0;
          for (const deletedSnap of deletedJobSnapshots) {
            try {
              await createScheduledJob({
                techId: deletedSnap.techId,
                serviceRequestId: deletedSnap.serviceRequestId,
                startHour: deletedSnap.startHour,
                duration: deletedSnap.duration,
                status: deletedSnap.status,
                ...(deletedSnap.notes ? { notes: deletedSnap.notes } : {}),
                ...(deletedSnap.scheduledDate
                  ? { scheduledDate: deletedSnap.scheduledDate }
                  : {}),
              });
              rolledBackCount += 1;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to restore ScheduledJob after deleteServiceRequest failure:',
                rollbackError
              );
            }
          }
          await resyncDispatchData();
          const errMsg =
            srDeleteError instanceof Error
              ? srDeleteError.message
              : 'Failed to delete service request';
          showNotification_(
            deletedJobSnapshots.length === 0
              ? `Delete failed at deleteServiceRequest (${errMsg}). Authoritative state was resynced.`
              : rolledBackCount === deletedJobSnapshots.length
              ? `Delete failed at deleteServiceRequest (${errMsg}). Deleted scheduled job(s) were rolled back.`
              : `Delete failed at deleteServiceRequest (${errMsg}) and scheduled job rollback was incomplete. Authoritative state was resynced.`,
            'error'
          );
          return;
        }
      }

      try {
        const client =
          clients.find(
            (c) => c.name === targetReq?.client || c.id === targetReq?.client
          ) ||
          (targetReq?.client
            ? await resolveClientForJob(targetReq.client, clients)
            : null);
        const dynamicEmail = client?.email?.trim();
        if (dynamicEmail && targetReq && client) {
          sendJobDeletedNotification({
            clientName: client.name,
            clientEmail: dynamicEmail,
            job: {
              id: targetId,
              service: targetReq.service,
              client: client.name,
              location: targetReq.location,
              scheduledDate: primaryAssociated?.scheduledDate,
              status: 'Cancelled',
              notes: targetReq.notes,
            },
            reason: 'Removed from dispatch calendar & service queue',
            cachedClients: clients,
            senderName: adminDisplayName,
          }).catch((err) =>
            console.error('[DispatchCenter] Failed to send delete email:', err)
          );
        }
      } catch (notifyErr) {
        console.error('[DispatchCenter] Error preparing delete email:', notifyErr);
      }

      setSelectedRequest(null);
      setRightPanelOpen(false);
      setIsDeleteModalOpen(false);
      setJobIdToDelete(null);
      showNotification_('Work order deleted successfully.', 'success');
    } catch (error) {
      await resyncDispatchData();
      const errorMsg =
        error instanceof Error ? error.message : 'Delete operation failed';
      showNotification_(`Failed to delete (${errorMsg}). Authoritative state was resynced.`, 'error');
      console.error('Delete error:', error);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancelDelete = () => {
    if (isSaving) return;
    setIsDeleteModalOpen(false);
    setJobIdToDelete(null);
  };

  const showNotification_ = (
    message: string,
    type: 'success' | 'error' | 'warning' = 'success'
  ) => {
    console.log(`[DispatchCenter] showNotification_: [${type}] "${message}"`);
    setNotificationMessage(message);
    setNotificationType(type);
    setNotificationKey((prev) => prev + 1);
    setShowNotification(true);
  };

  const openChecklistModal = (
    jobId: string,
    jobNotes?: string | null,
    currentItems?: DispatchChecklistItem[]
  ) => {
    const initialItems = Array.isArray(currentItems)
      ? currentItems.filter(isValidChecklistItem).map(mapChecklistItem)
      : parseChecklistFromNotes(jobNotes, jobId);
    setChecklistDraftItems(initialItems);
    setChecklistModalJobId(jobId);
    setChecklistModalOpen(true);
  };

  const handleChecklistSave = async (savedItems?: DispatchChecklistItem[]) => {
    if (!checklistModalJobId) return;
    const rawItems = Array.isArray(savedItems) ? savedItems : checklistDraftItems;
    const items = rawItems
      .filter(isValidChecklistItem)
      .map(mapChecklistItem);
    try {
      const currentJob = scheduledJobs.find(
        (j) => j.id === checklistModalJobId || j.serviceRequestId === checklistModalJobId
      );
      const currentReq = serviceRequests.find(
        (r) => r.id === checklistModalJobId || r.id === currentJob?.serviceRequestId
      );

      let updatedNotes = `CHECKLIST:${JSON.stringify(items)}`;
      const sourceNotes = currentJob?.notes || currentReq?.notes;
      if (sourceNotes) {
        try {
          const parsed = JSON.parse(sourceNotes);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            updatedNotes = JSON.stringify({
              ...parsed,
              checklist: items,
              checklistItems: items,
            });
          }
        } catch {
          // Keep CHECKLIST: format
        }
      }

      let didUpdateJobNotes = false;
      const prevJobNotes = currentJob?.notes ?? null;
      if (currentJob?.id) {
        await updateScheduledJob(currentJob.id, {
          notes: updatedNotes,
        });
        didUpdateJobNotes = true;
      }
      if (currentReq?.id) {
        try {
          await updateServiceRequest(currentReq.id, {
            notes: updatedNotes,
          });
        } catch (reqChecklistError) {
          let rolledBack = false;
          if (didUpdateJobNotes && currentJob?.id) {
            try {
              await updateScheduledJob(
                currentJob.id,
                { notes: prevJobNotes },
                {
                  role: role ?? 'Admin',
                  confirmed: true,
                  skipFsmValidation: true,
                }
              );
              rolledBack = true;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to roll back ScheduledJob notes after checklist ServiceRequest failure:',
                rollbackError
              );
            }
          }
          await resyncDispatchData();
          const errMsg =
            reqChecklistError instanceof Error
              ? reqChecklistError.message
              : 'Failed to update service request notes';
          showNotification_(
            rolledBack
              ? `Checklist save failed at updateServiceRequest (${errMsg}). ScheduledJob notes were rolled back.`
              : `Checklist save failed at updateServiceRequest (${errMsg}). Authoritative state was resynced.`,
            'error'
          );
          return;
        }
      }
      if (!currentJob?.id && !currentReq?.id) {
        try {
          await updateScheduledJob(checklistModalJobId, {
            notes: updatedNotes,
          });
        } catch {
          await updateServiceRequest(checklistModalJobId, {
            notes: updatedNotes,
          });
        }
      }

      try {
        const idsToCache = Array.from(
          new Set(
            [checklistModalJobId, currentJob?.id, currentReq?.id].filter(Boolean) as string[]
          )
        );
        for (const idKey of idsToCache) {
          localStorage.setItem(`checklist_job_${idKey}`, JSON.stringify(items));
        }
      } catch {
        // Ignore storage restrictions
      }

      // Commit updated checklist to the right panel only after Save succeeds
      setSelectedJobRelations((prev) => ({
        technicianPhotos: prev?.technicianPhotos || [],
        comments: prev?.comments || [],
        checklistItems: items,
      }));
      setChecklistDraftItems(items);

      showNotification_(
        '✅ Checklist saved! Technician will see the updated steps immediately.',
        'success'
      );
      setChecklistModalOpen(false);
    } catch (err) {
      console.error('Failed to save checklist:', err);
      showNotification_('Failed to save checklist. Please try again.', 'error');
    }
  };

  // Ã¢â€â‚¬Ã¢â€â‚¬ Drag & Drop Handlers with Intact Schema Transfer Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬
  const handleDragStart = (
    event: React.DragEvent<HTMLDivElement>,
    type: 'request' | 'job',
    id: string
  ) => {
    setIsDragging(true);
    const payload = JSON.stringify({ type, id });
    event.dataTransfer.setData('application/json', payload);
    event.dataTransfer.setData('text/plain', payload);
    event.dataTransfer.effectAllowed = 'move';
    console.log('[DispatchCenter] handleDragStart:', { type, id });
  };

  const handleDragEnd = () => {
    setIsDragging(false);
    console.log('[DispatchCenter] handleDragEnd');
  };

  const executeRequestAssignment = async ({
    request,
    existingJob,
    techId,
    targetDate,
    targetStartHour,
    targetRequestTime,
    jobDuration,
    switchCalendarToDate = false,
    pastCheckByTimeString = false,
  }: {
    request: ServiceRequest;
    existingJob?: Schema['ScheduledJob']['type'];
    techId: string;
    targetDate: string;
    targetStartHour: number;
    targetRequestTime: string;
    jobDuration: number;
    switchCalendarToDate?: boolean;
    pastCheckByTimeString?: boolean;
  }) => {
    const requestId = request.id!;
    const isPastSlot = pastCheckByTimeString
      ? isPastDateTime(targetDate, targetRequestTime)
      : isPastDateTime(targetDate, targetStartHour);

    if (isPastSlot) {
      console.warn('[DispatchCenter] Assignment rejected: Past date/time slot', {
        targetDate,
        targetStartHour,
        targetRequestTime,
      });
      showNotification_(
        'Invalid time slot: Cannot schedule or move a job to a past date or time.',
        'warning'
      );
      return;
    }

    const conflictResult = findTechnicianConflict({
      techId,
      scheduledDate: targetDate,
      startHour: targetStartHour,
      duration: jobDuration,
      excludeJobId: existingJob?.id,
      excludeServiceRequestId: requestId,
      scheduledJobs,
    });

    if (conflictResult.hasConflict && conflictResult.conflictingJob) {
      const conflictingJob = conflictResult.conflictingJob;
      const techName = getTechnicianName(techId);
      const conflictingReq = serviceRequests.find(
        (r) =>
          r.id === conflictingJob.serviceRequestId ||
          r.id === conflictingJob.id
      );
      const conflictJobLabel = conflictingReq?.service
        ? `"${conflictingReq.service}"`
        : formatJobNumber(conflictingJob, scheduledJobs);

      const conflictSlot =
        conflictResult.formattedSlot ||
        formatTimeSlot(
          conflictingJob.startHour ?? 8,
          (conflictingJob.startHour ?? 8) + (conflictingJob.duration ?? 2)
        );

      console.warn(
        '[DispatchCenter] Assignment rejected due to conflict with job:',
        conflictingJob.id
      );
      showNotification_(
        `Scheduling conflict: ${techName} is already booked for ${conflictJobLabel} (${conflictSlot}) on ${targetDate}.`,
        'warning'
      );
      return;
    }

    const prevExistingJobSnapshot = existingJob?.id
      ? {
          id: existingJob.id,
          techId: existingJob.techId,
          startHour: existingJob.startHour,
          duration: existingJob.duration,
          scheduledDate: existingJob.scheduledDate ?? undefined,
          notes: existingJob.notes ?? undefined,
        }
      : null;

    let createdJobId: string | null = null;
    if (existingJob) {
      try {
        await updateScheduledJob(existingJob.id!, {
          techId,
          startHour: targetStartHour,
          duration: jobDuration,
          scheduledDate: targetDate,
          ...(!existingJob.jobNumber && request.jobNumber
            ? { jobNumber: request.jobNumber }
            : {}),
          ...(!existingJob.notes && request.notes ? { notes: request.notes } : {}),
        });
      } catch (jobUpdateError) {
        await resyncDispatchData();
        const errMsg =
          jobUpdateError instanceof Error
            ? jobUpdateError.message
            : 'Failed to update scheduled job';
        showNotification_(
          `Assign failed at updateScheduledJob (${errMsg}). Authoritative state was resynced.`,
          'error'
        );
        return;
      }
    } else {
      // Structural transfer: create ScheduledJob first so it can be compensated if ServiceRequest update fails
      try {
        const targetTech = technicians.find((t) => t.id === techId);
        const targetTechSub =
          (targetTech as { cognitoSub?: string | null } | undefined)?.cognitoSub ||
          undefined;
        const reqJobNumber =
          (request as { jobNumber?: string | null }).jobNumber || undefined;
        const createdJob = await createScheduledJob({
          techId,
          serviceRequestId: requestId,
          startHour: targetStartHour,
          duration: jobDuration,
          status: 'Scheduled',
          scheduledDate: targetDate,
          ...(reqJobNumber ? { jobNumber: reqJobNumber } : {}),
          ...(targetTechSub ? { technicianOwner: targetTechSub } : {}),
          ...(request.notes ? { notes: request.notes } : {}),
        });
        createdJobId = createdJob?.id ?? null;
      } catch (jobCreateError) {
        await resyncDispatchData();
        const errMsg =
          jobCreateError instanceof Error
            ? jobCreateError.message
            : 'Failed to create scheduled job';
        showNotification_(
          `Assign failed at createScheduledJob (${errMsg}). Authoritative state was resynced.`,
          'error'
        );
        return;
      }
    }

    try {
      await updateServiceRequest(requestId, {
        status: 'Assigned',
        assignedTechnicianId: techId,
        scheduledDate: targetDate,
        requestTime: targetRequestTime,
      });
    } catch (reqUpdateError) {
      let rolledBack = false;
      if (createdJobId) {
        try {
          await deleteScheduledJob(createdJobId);
          rolledBack = true;
        } catch (rollbackError) {
          console.error(
            '[DispatchCenter] Failed to delete created ScheduledJob during assign rollback:',
            rollbackError
          );
        }
      } else if (prevExistingJobSnapshot) {
        try {
          await updateScheduledJob(
            prevExistingJobSnapshot.id,
            {
              techId: prevExistingJobSnapshot.techId,
              startHour: prevExistingJobSnapshot.startHour,
              duration: prevExistingJobSnapshot.duration,
              scheduledDate: prevExistingJobSnapshot.scheduledDate,
              notes: prevExistingJobSnapshot.notes,
            },
            {
              role: role ?? 'Admin',
              confirmed: true,
              skipFsmValidation: true,
            }
          );
          rolledBack = true;
        } catch (rollbackError) {
          console.error(
            '[DispatchCenter] Failed to restore existing ScheduledJob during assign rollback:',
            rollbackError
          );
        }
      }

      await resyncDispatchData();
      const errMsg =
        reqUpdateError instanceof Error
          ? reqUpdateError.message
          : 'Failed to update service request';
      showNotification_(
        rolledBack
          ? `Assign failed at updateServiceRequest (${errMsg}). ScheduledJob change was rolled back.`
          : `Assign failed at updateServiceRequest (${errMsg}) and rollback failed. Authoritative state was resynced.`,
        'error'
      );
      return;
    }

    if (switchCalendarToDate && targetDate !== selectedDate) {
      setSelectedDate(targetDate);
    }

    // Automatically preserve active selection on the assigned job
    handleJobSelect(requestId);

    try {
      const client =
        clients.find(
          (c) => c.name === request.client || c.id === request.client
        ) || (await resolveClientForJob(request.client, clients));
      const dynamicEmail = client?.email?.trim();
      if (dynamicEmail && client) {
        sendJobUpdatedNotification({
          clientName: client.name,
          clientEmail: dynamicEmail,
          job: {
            id: request.id,
            service: request.service,
            client: client.name,
            location: request.location,
            type: request.type,
            priority: request.priority,
            status: 'Assigned',
            scheduledDate: targetDate,
            requestTime: targetRequestTime,
            estimatedDuration: request.estimatedDuration || `${jobDuration} hours`,
            assignedTechnicianName: getTechnicianName(techId),
            notes: request.notes,
          },
          changesSummary: `Assigned to ${getTechnicianName(
            techId
          )} for ${targetDate} at ${targetRequestTime}`,
          cachedClients: clients,
          senderName: adminDisplayName,
        }).catch((err) =>
          console.error('[DispatchCenter] Failed to send drop schedule email:', err)
        );
      }
    } catch (notifyErr) {
      console.error('[DispatchCenter] Error preparing drop schedule email:', notifyErr);
    }

    try {
      const tech =
        technicians.find((t) => t.id === techId) ||
        (await resolveTechnicianForJob(techId, technicians));
      const dynamicTechEmail = tech?.email?.trim();
      if (dynamicTechEmail && tech) {
        sendTechnicianJobAssignmentNotification({
          technicianName: tech.name,
          technicianEmail: dynamicTechEmail,
          technicianId: techId,
          job: {
            id: request.id,
            service: request.service,
            client: request.client,
            location: request.location,
            type: request.type,
            priority: request.priority,
            status: 'Assigned',
            scheduledDate: targetDate,
            requestTime: targetRequestTime,
            estimatedDuration: request.estimatedDuration || `${jobDuration} hours`,
            notes: request.notes,
          },
          cachedTechnicians: technicians,
          senderName: adminDisplayName,
        }).catch((err) =>
          console.error('[DispatchCenter] Failed to send technician assignment email:', err)
        );
      }
    } catch (techNotifyErr) {
      console.error('[DispatchCenter] Error preparing technician assignment email:', techNotifyErr);
    }

    showNotification_(
      `Job ${requestId} assigned to ${getTechnicianName(techId)} (${formatDisplayDate(targetDate)} · ${targetRequestTime})`,
      'success'
    );
  };

  const handleDrop = async (
    event: React.DragEvent<HTMLDivElement>,
    techId: string,
    startHour: number
  ) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);

    let raw = event.dataTransfer.getData('application/json');
    if (!raw) {
      raw = event.dataTransfer.getData('text/plain');
    }
    console.log('[DispatchCenter] handleDrop invoked:', {
      techId,
      startHour,
      selectedDate,
      rawPayload: raw,
    });

    let data: { type?: string; id?: string } = {};
    try {
      data = JSON.parse(raw || '{}');
    } catch (parseErr) {
      console.error('[DispatchCenter] JSON parse error in handleDrop:', parseErr);
      return;
    }

    if (!data.id) {
      console.warn('[DispatchCenter] handleDrop aborted: payload missing id', data);
      return;
    }

    try {
      if (data.type === 'request') {
        const requestItem = serviceRequests.find((r) => r.id === data.id);
        if (!requestItem) {
          console.error('[DispatchCenter] Request not found for ID:', data.id);
          showNotification_('Request not found', 'error');
          return;
        }
        const existingJobItem = scheduledJobs.find(
          (j) => j.serviceRequestId === data.id
        );
        const resolved = resolveRequestSchedule(
          requestItem,
          existingJobItem,
          selectedDate,
          startHour
        );

        if (resolved.hasScheduleMismatch) {
          const origIsPast = isPastDateTime(
            resolved.effectiveOriginalDate,
            resolved.originalRequestTime
          );
          const dropIsPast = isPastDateTime(selectedDate, startHour);
          if (origIsPast && dropIsPast) {
            showNotification_(
              'Invalid time slot: Cannot schedule or move a job to a past date or time.',
              'warning'
            );
            return;
          }

          setPendingScheduleDrop({
            request: requestItem,
            existingJob: existingJobItem,
            techId,
            originalDate: resolved.effectiveOriginalDate,
            originalStartHour: resolved.originalStartHour,
            originalRequestTime: resolved.originalRequestTime,
            dropDate: selectedDate,
            dropStartHour: startHour,
            dropRequestTime: formatHourToString(startHour),
            duration: resolved.duration,
            origIsPast,
            dropIsPast,
          });
          return;
        }

        await executeRequestAssignment({
          request: requestItem,
          existingJob: existingJobItem,
          techId,
          targetDate: resolved.effectiveOriginalDate,
          targetStartHour: resolved.originalStartHour,
          targetRequestTime: resolved.originalRequestTime,
          jobDuration: resolved.duration,
          switchCalendarToDate: Boolean(resolved.originalDate),
          pastCheckByTimeString: Boolean(resolved.originalDate),
        });
        return;
      }

      if (data.type === 'job') {
        if (isPastDateTime(selectedDate, startHour)) {
          console.warn('[DispatchCenter] Drop rejected: Past date/time slot', {
            selectedDate,
            startHour,
          });
          showNotification_(
            'Invalid time slot: Cannot schedule or move a job to a past date or time.',
            'warning'
          );
          return;
        }

        const job = scheduledJobs.find(
          (j) => j.id === data.id || j.serviceRequestId === data.id
        );
        if (!job) {
          console.error('[DispatchCenter] Job not found for ID:', data.id);
          showNotification_('Job not found', 'error');
          return;
        }
        if (isTerminalJobStatus(job.status)) {
          showNotification_(
            `Cannot reschedule a ${getStatusDisplayLabel(job.status)} job unless reopened first.`,
            'warning'
          );
          return;
        }

        const jobDuration = job.duration || 2;
        const conflictResult = findTechnicianConflict({
          techId,
          scheduledDate: selectedDate,
          startHour,
          duration: jobDuration,
          excludeJobId: job.id || data.id,
          excludeServiceRequestId: job.serviceRequestId || data.id,
          scheduledJobs,
        });

        if (conflictResult.hasConflict && conflictResult.conflictingJob) {
          const conflictingJob = conflictResult.conflictingJob;
          const techName = getTechnicianName(techId);
          const conflictingReq = serviceRequests.find(
            (r) =>
              r.id === conflictingJob.serviceRequestId ||
              r.id === conflictingJob.id
          );
          const conflictJobLabel = conflictingReq?.service
            ? `"${conflictingReq.service}"`
            : formatJobNumber(conflictingJob, scheduledJobs);

          const conflictSlot =
            conflictResult.formattedSlot ||
            formatTimeSlot(
              conflictingJob.startHour ?? 8,
              (conflictingJob.startHour ?? 8) + (conflictingJob.duration ?? 2)
            );

          console.warn(
            '[DispatchCenter] Drop rejected due to conflict with job:',
            conflictingJob.id
          );
          showNotification_(
            `Scheduling conflict: ${techName} is already booked for ${conflictJobLabel} (${conflictSlot}) on ${selectedDate}.`,
            'warning'
          );
          return;
        }

        const targetScheduledJobId = job.id || data.id;
        const prevJobSnapshot = {
          id: targetScheduledJobId,
          techId: job.techId,
          startHour: job.startHour,
          scheduledDate: job.scheduledDate ?? undefined,
        };

        try {
          await updateScheduledJob(targetScheduledJobId, {
            techId,
            startHour,
            scheduledDate: selectedDate,
          });
        } catch (jobUpdateError) {
          await resyncDispatchData();
          const errMsg =
            jobUpdateError instanceof Error
              ? jobUpdateError.message
              : 'Failed to update scheduled job';
          showNotification_(
            `Reassign failed at updateScheduledJob (${errMsg}). Authoritative state was resynced.`,
            'error'
          );
          return;
        }

        const relatedReq = serviceRequests.find(
          (r) => r.id === job.serviceRequestId
        );
        const syncedRequestTime = resolveRequestTimeForGridHour(
          relatedReq?.requestTime,
          startHour
        );

        if (job.serviceRequestId) {
          try {
            await updateServiceRequest(job.serviceRequestId, {
              status: 'Assigned',
              assignedTechnicianId: techId,
              scheduledDate: selectedDate,
              requestTime: syncedRequestTime,
            });
          } catch (reqUpdateError) {
            let rolledBack = false;
            try {
              await updateScheduledJob(
                prevJobSnapshot.id,
                {
                  techId: prevJobSnapshot.techId,
                  startHour: prevJobSnapshot.startHour,
                  scheduledDate: prevJobSnapshot.scheduledDate,
                },
                {
                  role: role ?? 'Admin',
                  confirmed: true,
                  skipFsmValidation: true,
                }
              );
              rolledBack = true;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to restore ScheduledJob during reassign rollback:',
                rollbackError
              );
            }

            await resyncDispatchData();
            const errMsg =
              reqUpdateError instanceof Error
                ? reqUpdateError.message
                : 'Failed to update service request';
            showNotification_(
              rolledBack
                ? `Reassign failed at updateServiceRequest (${errMsg}). ScheduledJob was rolled back.`
                : `Reassign failed at updateServiceRequest (${errMsg}) and rollback failed. Authoritative state was resynced.`,
              'error'
            );
            return;
          }
        }

        // Automatically preserve active selection on reassignment
        handleJobSelect(job.serviceRequestId || job.id);

        const clientName = relatedReq?.client || '';

        try {
          const client =
            clients.find(
              (c) => c.name === clientName || c.id === clientName
            ) || (await resolveClientForJob(clientName, clients));
          const dynamicEmail = client?.email?.trim();
          if (dynamicEmail && client) {
            sendJobUpdatedNotification({
              clientName: client.name,
              clientEmail: dynamicEmail,
              job: {
                id: job.serviceRequestId || job.id,
                service: relatedReq?.service || 'Scheduled Job',
                client: client.name,
                location: relatedReq?.location,
                status: 'Assigned',
                scheduledDate: selectedDate,
                requestTime: syncedRequestTime,
                assignedTechnicianName: getTechnicianName(techId),
                notes: job.notes || relatedReq?.notes,
              },
              changesSummary: `Reassigned to ${getTechnicianName(
                techId
              )} for ${selectedDate} at ${syncedRequestTime}`,
              cachedClients: clients,
              senderName: adminDisplayName,
            }).catch((err) =>
              console.error('[DispatchCenter] Failed to send drop reassign email:', err)
            );
          }
        } catch (notifyErr) {
          console.error('[DispatchCenter] Error preparing drop reassign email:', notifyErr);
        }

        try {
          const tech =
            technicians.find((t) => t.id === techId) ||
            (await resolveTechnicianForJob(techId, technicians));
          const dynamicTechEmail = tech?.email?.trim();
          if (dynamicTechEmail && tech) {
            const isReassigned = job.techId !== techId;
            if (isReassigned) {
              sendTechnicianJobAssignmentNotification({
                technicianName: tech.name,
                technicianEmail: dynamicTechEmail,
                technicianId: techId,
                job: {
                  id: job.serviceRequestId || job.id,
                  service: relatedReq?.service || 'Scheduled Job',
                  client: clientName,
                  location: relatedReq?.location,
                  status: 'Assigned',
                  scheduledDate: selectedDate,
                  requestTime: syncedRequestTime,
                  estimatedDuration: relatedReq?.estimatedDuration || `${job.duration || 2} hours`,
                  notes: job.notes || relatedReq?.notes,
                },
                cachedTechnicians: technicians,
                senderName: adminDisplayName,
              }).catch((err) =>
                console.error('[DispatchCenter] Failed to send technician reassignment email:', err)
              );
            } else {
              sendTechnicianJobUpdateNotification({
                technicianName: tech.name,
                technicianEmail: dynamicTechEmail,
                technicianId: techId,
                job: {
                  id: job.serviceRequestId || job.id,
                  service: relatedReq?.service || 'Scheduled Job',
                  client: clientName,
                  location: relatedReq?.location,
                  status: 'Assigned',
                  scheduledDate: selectedDate,
                  requestTime: syncedRequestTime,
                  estimatedDuration: relatedReq?.estimatedDuration || `${job.duration || 2} hours`,
                  notes: job.notes || relatedReq?.notes,
                },
                changesSummary: `Rescheduled to ${selectedDate} at ${syncedRequestTime}`,
                cachedTechnicians: technicians,
                senderName: adminDisplayName,
              }).catch((err) =>
                console.error('[DispatchCenter] Failed to send technician reschedule email:', err)
              );
            }
          }
        } catch (techNotifyErr) {
          console.error('[DispatchCenter] Error preparing technician drop update email:', techNotifyErr);
        }

        showNotification_(
          `Job reassigned to ${getTechnicianName(techId)}`,
          'success'
        );
      }
    } catch (error) {
      await resyncDispatchData();
      const errorMsg =
        error instanceof Error ? error.message : 'Drop operation failed';
      showNotification_(`${errorMsg}. Authoritative state was resynced.`, 'error');
      console.error('Drop error:', error);
    } finally {
      setIsDragging(false);
    }
  };

  return (
    <AppLayout
      hideSubHeader
      activePage="dashboard"
      fullWidth
      noScroll
    >
      <Box
        className={styles.dashboardRoot}
      >
      {/* â”€â”€ Left Panel - Service Queue (320px) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */}
      <Box
        onDragOver={(event) => {
          event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          setIsDragging(false);
          let raw = event.dataTransfer.getData('application/json');
          if (!raw) raw = event.dataTransfer.getData('text/plain');
          let data: { type?: string; id?: string } = {};
          try {
            data = JSON.parse(raw || '{}');
          } catch {
            return;
          }
          if (data.type !== 'job' || !data.id) return;
          const job = scheduledJobs.find(
            (j) => j.id === data.id || j.serviceRequestId === data.id
          );
          if (!job) return;
          const check = validateStatusTransition(job.status, 'Unassigned', {
            role: role ?? 'Admin',
            confirmed: true,
          });
          if (!check.valid) {
            showNotification_(
              check.error || 'Only scheduled jobs can be unassigned back to the queue.',
              'warning'
            );
            return;
          }
          handleJobSelect(job.serviceRequestId || job.id);
          const unassignAction = getAllowedStatusActions(job.status, role ?? 'Admin', {
            includeUnassign: true,
          }).find((a) => a.targetStatus === 'Unassigned');
          if (unassignAction) {
            setConfirmModalAction(unassignAction);
          }
        }}
        className={`${styles.dashboardSidePanel} ${styles.dashboardLeftPanel} ${
          leftPanelOpen
            ? styles.dashboardLeftPanelOpen
            : styles.dashboardLeftPanelClosed
        }`}
      >
        {leftPanelOpen && (
          <>
            <Box className={styles.dashboardPanelHeader}>
              <Box className={styles.dashboardPanelHeadingWrap}>
                <Typography variant="h6" className={styles.dashboardTitle}>
                  Service Queue
                </Typography>
              </Box>
              <Box className={styles.dashboardPanelPendingRequestWrap}>
                <Typography variant="caption" className={styles.dashboardCaption}>
                  {srLoading
                    ? 'Loading...'
                    : `${pendingRequests.length} pending requests`}
                </Typography>
              </Box>  
              <TextField
                type="date"
                label="Schedule Date"
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                onClick={(e) => {
                  try {
                    (e.target as HTMLInputElement).showPicker();
                  } catch {
                    // Fallback
                  }
                }}
                className={`${styles.dashboardField} ${styles.dashboardCompactField}`}
                fullWidth
                size="small"
                slotProps={{
                  inputLabel: { shrink: true },
                  htmlInput: { min: minCalendarDate },
                }}
              />
              {selectedDate < getTodayString() && (
                <Alert severity="info" sx={{ mt: 1, fontSize: '0.75rem', py: 0.5 }}>
                  Viewing historical schedule ({selectedDate}). Past dates up to 3 months back are viewable; scheduling new jobs onto past time slots is disabled.
                </Alert>
              )}
              {srError && (
                <Alert severity="error" className={styles.dashboardAlertError}>
                  {srError}
                </Alert>
              )}
            </Box>

            <Box className={styles.dashboardQueueList}>
              {srLoading ? (
                <Box className={styles.dashboardLoadingBox}>
                  <CircularProgress size={40} />
                </Box>
              ) : pendingRequests.length === 0 ? (
                <Typography variant="body2" className={styles.dashboardEmptyText}>
                  No pending requests
                </Typography>
              ) : (
                pendingRequests.map((request) => (
                  <Card
                    key={request.id}
                    draggable
                    onDragStart={(event) =>
                      handleDragStart(event, 'request', request.id!)
                    }
                    onDragEnd={handleDragEnd}
                    onClick={() => handleJobSelect(request.id!)}
                    className={`${styles.dashboardRequestCard} ${
                      selectedRequest === request.id
                        ? styles.dashboardRequestCardSelected
                        : styles.dashboardRequestCardIdle
                    } ${urlJobId === request.id ? styles.dashboardCardHighlighted : ''}`}
                  >
                    <CardContent className={styles.dashboardCardContent}>
                      <Box
                        className={`${styles.dashboardRowBetween} ${styles.dashboardRequestHeader}`}
                      >
                        <Typography
                          variant="subtitle2"
                          className={styles.dashboardRequestId}
                        >
                          {formatJobNumber(request, scheduledJobs)}
                        </Typography>
                        <Chip
                          label={request.type}
                          size="small"
                          icon={
                            request.type === 'Emergency' ? (
                              <PriorityHighIcon />
                            ) : undefined
                          }
                          className={`${styles.dashboardRequestTypeChip} ${
                            request.type === 'Emergency'
                              ? styles.dashboardEmergencyChip
                              : styles.dashboardStandardChip
                          }`}
                        />
                      </Box>

                      <Typography
                        variant="body2"
                        className={styles.dashboardRequestClient}
                      >
                        {request.client}
                      </Typography>

                      <Typography
                        variant="body2"
                        className={styles.dashboardRequestService}
                      >
                        {request.service}
                      </Typography>

                      <Box className={styles.dashboardIconTextRow}>
                        <LocationOnIcon className={styles.dashboardRequestIcon} />
                        <Typography
                          variant="caption"
                          className={styles.dashboardRequestMeta}
                        >
                          {request.location}
                        </Typography>
                      </Box>

                      <Box
                        className={`${styles.dashboardRowBetween} ${styles.dashboardRequestFooter}`}
                      >
                        <Box className={styles.dashboardIconTextRow}>
                          <AccessTimeIcon className={styles.dashboardRequestIcon} />
                          <Typography
                            variant="caption"
                            className={styles.dashboardRequestMeta}
                          >
                            {(request as { scheduledDate?: string | null }).scheduledDate
                              ? `${formatDisplayDate(
                                  (request as { scheduledDate?: string | null }).scheduledDate
                                )} · ${request.requestTime}`
                              : request.requestTime}
                          </Typography>
                        </Box>
                        <Chip
                          label={request.estimatedDuration}
                          size="small"
                          className={styles.dashboardDurationChip}
                        />
                      </Box>

                      <Box
                        className={styles.dashboardPriorityBar}
                        sx={{
                          backgroundColor: getPriorityColor(request.priority),
                        }}
                      />
                    </CardContent>
                  </Card>
                ))
              )}
            </Box>
          </>
        )}
      </Box>

      {/* Ã¢â€â‚¬Ã¢â€â‚¬ Center Panel - Scheduling Matrix (Flexible) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */}
      <Box className={styles.dashboardCenterPanel}>
        <Box className={styles.dashboardCenterHeader}>

          <Box
            className={`${styles.dashboardRowBetween} ${styles.dashboardCenterTitleRow}`}
          >
            <Typography variant="h5" className={styles.dashboardCenterTitle}>
              Dispatch Command Center
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              <IconButton
                size="small"
                aria-label="Previous day"
                onClick={() => handleStepDate(-1)}
                disabled={selectedDate <= minCalendarDate}
                title={
                  selectedDate <= minCalendarDate
                    ? `Earliest available date (${minCalendarDate})`
                    : 'Previous day'
                }
                sx={{ border: '1px solid #e2e8f0', width: 28, height: 28 }}
              >
                <ChevronLeftIcon fontSize="small" />
              </IconButton>
              <Chip
                label={new Date(selectedDate + 'T00:00:00').toLocaleDateString(
                  undefined,
                  {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  }
                )}
                color="primary"
                variant="outlined"
                size="small"
                className={styles.dashboardDateChip}
              />
              <IconButton
                size="small"
                aria-label="Next day"
                onClick={() => handleStepDate(1)}
                title="Next day"
                sx={{ border: '1px solid #e2e8f0', width: 28, height: 28 }}
              >
                <ChevronRightIcon fontSize="small" />
              </IconButton>
              {selectedDate !== getTodayString() && (
                <Button
                  size="small"
                  variant="outlined"
                  onClick={() => handleDateChange(getTodayString())}
                  sx={{
                    minWidth: 'auto',
                    px: 1,
                    py: 0.25,
                    height: 28,
                    fontSize: '0.72rem',
                    fontWeight: 600,
                    textTransform: 'none',
                  }}
                >
                  Today
                </Button>
              )}
            </Box>
          </Box>
          <Typography variant="body2" className={styles.dashboardSubtitle}>
            Drag and drop service requests to schedule technicians
          </Typography>
        </Box>

        <Box className={styles.dashboardGridScroll}>
          <Box className={styles.dashboardGridInner}>
            <Box className={styles.dashboardTimeHeaderRow}>
              <Box className={styles.dashboardTechSpacer} />
              {hours.map((hour) => (
                <Box key={hour} className={styles.dashboardTimeHeaderCell}>
                  {hour === 12
                    ? '12:00 PM'
                    : hour > 12
                    ? `${hour - 12}:00 PM`
                    : `${hour}:00 AM`}
                </Box>
              ))}
            </Box>

            {techLoading ? (
              <Box
                className={`${styles.dashboardLoadingBox} ${styles.dashboardLoadingBoxLarge}`}
              >
                <CircularProgress size={40} />
              </Box>
            ) : techError ? (
              <Alert
                severity="error"
                className={styles.dashboardErrorAlertSpaced}
              >
                Failed to load technicians: {techError}
              </Alert>
            ) : technicians.length === 0 ? (
              <Box className={styles.dashboardEmptyTechState}>
                <PersonAddIcon className={styles.dashboardEmptyTechIcon} />
                <Typography
                  variant="h6"
                  className={styles.dashboardEmptyTechTitle}
                >
                  No Technicians on Duty
                </Typography>
                <Typography
                  variant="body2"
                  className={styles.dashboardEmptyTechCopy}
                >
                  You don't have any technicians available for dispatch. Add staff
                  to your system to start scheduling jobs.
                </Typography>
                <Button
                  id="dashboard-empty-add-tech-btn"
                  variant="contained"
                  startIcon={<PersonAddIcon />}
                  className={`${styles.dashboardPrimaryButton} ${styles.dashboardAddTechButton}`}
                  onClick={() => setCreateTechModalOpen(true)}
                >
                  Add Technicians
                </Button>
              </Box>
            ) : (
              technicians.map((tech) => (
                <Box key={tech.id} className={styles.dashboardTechRow}>
                  <Box className={styles.dashboardTechInfo}>
                    <Avatar
                      className={styles.dashboardTechAvatar}
                      sx={{ backgroundColor: tech.color || '#9e9e9e' }}
                    >
                      {tech.avatar || getAvatarInitials(tech.name || 'U')}
                    </Avatar>
                    <Box>
                      <Typography
                        variant="body2"
                        className={styles.dashboardTechName}
                      >
                        {tech.name}
                      </Typography>
                      <Typography
                        variant="caption"
                        className={styles.dashboardTechSpecialty}
                      >
                        {tech.specialty}
                      </Typography>
                    </Box>
                  </Box>

                  <Box className={styles.dashboardTimeSlots}>
                    {hours.map((hour) => {
                      const isPast = isPastDateTime(selectedDate, hour);
                      return (
                        <Box
                          key={hour}
                          onDragOver={(event) => {
                            event.preventDefault();
                          }}
                          onDrop={(event) => {
                            console.log('[DispatchCenter] onDrop on slot:', {
                              hour,
                              techId: tech.id,
                              isPast,
                            });
                            handleDrop(event, tech.id!, hour);
                          }}
                          className={`${styles.dashboardTimeSlot} ${
                            isPast ? styles.dashboardTimeSlotPast : ''
                          }`}
                        />
                      );
                    })}

                    {/* Middle lane scheduled job chips mapping block */}
                    {filteredJobs
                      .filter((job) => job.techId === tech.id)
                      .map((job) => {
                        const canonicalId = getCanonicalJobId(job, scheduledJobs);
                        const jobIdentifier = canonicalId || job.serviceRequestId || job.id || '';
                        const isSelected =
                          selectedRequest === jobIdentifier ||
                          selectedRequest === canonicalId ||
                          selectedRequest === job.id ||
                          selectedRequest === job.serviceRequestId;
                        const isHighlighted =
                          urlJobId === jobIdentifier ||
                          urlJobId === canonicalId ||
                          urlJobId === job.id ||
                          urlJobId === job.serviceRequestId;

                        const isCancelledChip =
                          normalizeJobStatus(job.status) === 'Cancelled';
                        const chipStatusLabel = getStatusDisplayLabel(job.status);

                        return (
                          <Box
                            key={job.id}
                            draggable={!isTerminalJobStatus(job.status)}
                            onDragStart={(event) =>
                              handleDragStart(event, 'job', job.id!)
                            }
                            onDragEnd={handleDragEnd}
                            onDragOver={(event) => {
                              event.preventDefault();
                            }}
                            onDrop={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              const rect = event.currentTarget.getBoundingClientRect();
                              const offsetX = event.clientX - rect.left;
                              const chipDur = job.duration || 2;
                              const hourOffset = Math.floor(
                                (offsetX / Math.max(rect.width, 1)) * chipDur
                              );
                              const droppedHour =
                                job.startHour +
                                Math.max(0, Math.min(hourOffset, chipDur - 1));
                              console.log(
                                '[DispatchCenter] onDrop on existing scheduled job chip:',
                                {
                                  targetJobId: job.id,
                                  techId: tech.id,
                                  droppedHour,
                                }
                              );
                              handleDrop(event, tech.id!, droppedHour);
                            }}
                            onClick={() => handleJobSelect(canonicalId || job.serviceRequestId || job.id)}
                            className={`${styles.dashboardScheduledJob} ${
                              isDragging
                                ? styles.dashboardScheduledJobGrabbing
                                : styles.dashboardScheduledJobGrab
                            } ${
                              isSelected || isHighlighted
                                ? styles.dashboardScheduledJobActive
                                : ''
                            }`}
                            sx={{
                              left: `${
                                ((job.startHour - 7) / hours.length) * 100
                              }%`,
                              width: `${(job.duration / hours.length) * 100}%`,
                              backgroundColor: isCancelledChip
                                ? '#64748b'
                                : tech.color || getTechnicianColor(tech.id!),
                              opacity: isCancelledChip ? 0.72 : 1,
                              textDecoration: isCancelledChip ? 'line-through' : 'none',
                            }}
                            title={`${formatJobNumber(job, scheduledJobs)} [${chipStatusLabel}] — ${
                              (job.serviceType || job.service_name)
                                ? `${job.serviceType || job.service_name} | `
                                : ''
                            }${job.clientName || 'Unknown'}`}
                          >
                            <Typography
                              variant="caption"
                              className={styles.dashboardJobId}
                            >
                              {formatJobNumber(job, scheduledJobs)}
                              {normalizeJobStatus(job.status) !== 'Scheduled'
                                ? ` · ${chipStatusLabel}`
                                : ''}
                            </Typography>
                            {(job.serviceType || job.service_name) && (
                              <Typography
                                variant="caption"
                                className={styles.dashboardJobService}
                              >
                                {job.serviceType || job.service_name}
                              </Typography>
                            )}
                            <Typography
                              variant="caption"
                              className={styles.dashboardJobClient}
                            >
                              {job.clientName ||
                                serviceRequests.find(
                                  (r) => r.id === job.serviceRequestId
                                )?.client ||
                                'Unknown'}
                            </Typography>
                          </Box>
                        );
                      })}
                  </Box>
                </Box>
              ))
            )}
          </Box>
        </Box>

        <Box className={styles.dashboardGuide}>
          <Typography variant="body2" className={styles.dashboardGuideTitle}>
            💡 Quick Guide
          </Typography>
          <Typography variant="caption" className={styles.dashboardGuideCopy}>
            • Click on service requests in the left queue to view details
            <br />
            • Drag requests from the queue to technician time slots to schedule
            <br />
            • Click scheduled jobs in the center to view details
            <br />• Drag existing jobs to reschedule or reassign technicians
          </Typography>
        </Box>
      </Box>

      {/* Ã¢â€â‚¬Ã¢â€â‚¬ Right Panel - Work Order Details (400px) Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬Ã¢â€â‚¬ */}
      <Box
        className={`${styles.dashboardSidePanel} ${styles.dashboardRightPanel} ${
          rightPanelOpen
            ? styles.dashboardRightPanelOpen
            : styles.dashboardRightPanelClosed
        }`}
      >
        {rightPanelOpen && (
          <Box
            key={selectedServiceReq?.id || selectedRequest || 'no-selection'}
            className={styles.dashboardRightPanelInner}
          >
            {/* Header */}
            <Box
              className={styles.dashboardPanelHeader}
            >
              <Box
                className={`${styles.dashboardRowBetween} ${styles.dashboardRequestHeader}`}
              >
                <Typography variant="h6" className={styles.dashboardTitle}>
                  Work Order Details
                </Typography>
                <IconButton
                  size="small"
                  onClick={() => setRightPanelOpen(false)}
                  className={styles.dashboardCloseButton}
                  aria-label="Close details panel"
                >
                  <CloseIcon fontSize="small" />
                </IconButton>
              </Box>
              <Typography variant="caption" className={styles.dashboardCaption}>
                {formatJobNumber(selectedServiceReq || rightPanelJob || selectedRequest, scheduledJobs) || 'No request selected'}
              </Typography>
            </Box>

            {/* Details Content */}
            <Box
              className={styles.dashboardDetailsContent}
            >
              {clLoading ? (
                <Box className={styles.dashboardLoadingBox}>
                  <CircularProgress size={40} />
                </Box>
              ) : !selectedServiceReq ? (
                <Typography variant="body2" className={styles.dashboardEmptyText}>
                  Select a service request to view details
                </Typography>
              ) : (
                <>
                  <Box className={styles.dashboardDetailsSection}>
                    <Typography
                      variant="subtitle2"
                      className={styles.dashboardSectionTitle}
                    >
                      Work Order Settings
                    </Typography>

                    <Box className={styles.dashboardFormStack}>
                      <TextField
                        label="Service Description"
                        required
                        value={editService}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditService(val);
                          if (editErrors.service) {
                            setEditErrors((prev) => ({
                              ...prev,
                              service: validateRequiredText(val, 'Service description', 3),
                            }));
                          }
                        }}
                        onBlur={() =>
                          setEditErrors((prev) => ({
                            ...prev,
                            service: validateRequiredText(editService, 'Service description', 3),
                          }))
                        }
                        error={Boolean(editErrors.service)}
                        helperText={editErrors.service}
                        fullWidth
                        size="small"
                        disabled={isSaving}
                        className={styles.dashboardCompactField}
                      />

                      <TextField
                        label="Location"
                        required
                        value={editLocation}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditLocation(val);
                          if (editErrors.location) {
                            setEditErrors((prev) => ({
                              ...prev,
                              location: validateRequiredText(val, 'Location', 2),
                            }));
                          }
                        }}
                        onBlur={() =>
                          setEditErrors((prev) => ({
                            ...prev,
                            location: validateRequiredText(editLocation, 'Location', 2),
                          }))
                        }
                        error={Boolean(editErrors.location)}
                        helperText={editErrors.location}
                        fullWidth
                        size="small"
                        disabled={isSaving}
                        className={styles.dashboardCompactField}
                      />

                      <Box className={styles.dashboardFormRow}>
                        <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Assigned Technician
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editTechnicianId}
                          label="Assigned Technician"
                          input={<OutlinedInput label="Assigned Technician" notched />}
                          onChange={(e) => {
                            const nextTech = e.target.value as string;
                            setEditTechnicianId(nextTech);
                            if (!nextTech && normalizeJobStatus(editStatus) === 'Scheduled') {
                              setEditStatus('Unassigned');
                            } else if (nextTech && editStatus === 'Unassigned') {
                              setEditStatus('Assigned');
                            }
                          }}
                          disabled={
                            isSaving ||
                            isUpdatingStatus ||
                            isTerminalJobStatus(
                              rightPanelJob?.status ||
                                selectedServiceReq.status ||
                                'Unassigned'
                            )
                          }
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          <MenuItem value="">Unassigned (Queue)</MenuItem>
                          {technicians.map((tech) => (
                            <MenuItem key={tech.id || ''} value={tech.id || ''}>
                              {tech.name} ({tech.specialty || 'General'})
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>

                      <FormControl fullWidth size="small">
                          <InputLabel
                            shrink
                            className={styles.dashboardCompactLabel}
                            sx={compactSelectLabelSx}
                          >
                            Priority
                          </InputLabel>
                          <Select
                            displayEmpty
                            value={editPriority}
                            label="Priority"
                            input={<OutlinedInput label="Priority" notched />}
                            onChange={(e) => setEditPriority(e.target.value as any)}
                            disabled={isSaving}
                            className={styles.dashboardCompactSelect}
                            sx={compactSelectSx}
                          >
                            <MenuItem value="low">Low</MenuItem>
                            <MenuItem value="medium">Medium</MenuItem>
                            <MenuItem value="high">High</MenuItem>
                          </Select>
                        </FormControl>

                        <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Assigned Technician
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editTechnicianId}
                          label="Assigned Technician"
                          input={<OutlinedInput label="Assigned Technician" notched />}
                          onChange={(e) => {
                            const nextTech = e.target.value as string;
                            setEditTechnicianId(nextTech);
                            if (!nextTech && normalizeJobStatus(editStatus) === 'Scheduled') {
                              setEditStatus('Unassigned');
                            } else if (nextTech && editStatus === 'Unassigned') {
                              setEditStatus('Assigned');
                            }
                          }}
                          disabled={
                            isSaving ||
                            isUpdatingStatus ||
                            isTerminalJobStatus(
                              rightPanelJob?.status ||
                                selectedServiceReq.status ||
                                'Unassigned'
                            )
                          }
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          <MenuItem value="">Unassigned (Queue)</MenuItem>
                          {technicians.map((tech) => (
                            <MenuItem key={tech.id || ''} value={tech.id || ''}>
                              {tech.name} ({tech.specialty || 'General'})
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>

                      <FormControl fullWidth size="small">
                          <InputLabel
                            shrink
                            className={styles.dashboardCompactLabel}
                            sx={compactSelectLabelSx}
                          >
                            Request Type
                          </InputLabel>
                          <Select
                            displayEmpty
                            value={editType}
                            label="Request Type"
                            input={<OutlinedInput label="Request Type" notched />}
                            onChange={(e) => setEditType(e.target.value as any)}
                            disabled={isSaving}
                            className={styles.dashboardCompactSelect}
                            sx={compactSelectSx}
                          >
                            <MenuItem value="Emergency">Emergency</MenuItem>
                            <MenuItem value="WebRequest">Web Request</MenuItem>
                            <MenuItem value="Scheduled">Scheduled</MenuItem>
                          </Select>
                        </FormControl>
                      </Box>

                      {hasRemoteUpdateBanner && (
                        <Alert
                          severity="warning"
                          sx={{ mb: 1.5 }}
                          action={
                            <Button
                              color="inherit"
                              size="small"
                              onClick={() =>
                                setConflictModalState({
                                  open: true,
                                  latestJob: {
                                    id: rightPanelJob?.id || selectedServiceReq.id!,
                                    status:
                                      rightPanelJob?.status || selectedServiceReq.status,
                                    notes: selectedServiceReq.notes,
                                    service: selectedServiceReq.service,
                                    location: selectedServiceReq.location,
                                    updatedAt:
                                      rightPanelJob?.updatedAt ||
                                      selectedServiceReq.updatedAt,
                                  },
                                  message:
                                    'This work order was updated remotely while you have unsaved edits.',
                                })
                              }
                            >
                              Review Changes
                            </Button>
                          }
                        >
                          Updated remotely while editing — unsaved changes preserved.
                        </Alert>
                      )}

                      <JobStatusControls
                        confirmedStatus={
                          rightPanelJob?.status || selectedServiceReq.status || 'Unassigned'
                        }
                        role={role ?? 'Admin'}
                        isUpdating={isUpdatingStatus || isSaving}
                        pendingTargetStatus={pendingTargetStatus}
                        errorMessage={statusError}
                        onRetry={
                          lastFailedStatusAction
                            ? () =>
                                void executeDispatcherStatusTransition(
                                  lastFailedStatusAction.targetStatus,
                                  lastFailedStatusAction.reason
                                )
                            : undefined
                        }
                        onDismissError={() => setStatusError(null)}
                        onSelectTransition={handleSelectDispatcherStatusAction}
                        includeUnassign={Boolean(rightPanelJob)}
                        compact
                      />

                      <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Assigned Technician
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editTechnicianId}
                          label="Assigned Technician"
                          input={<OutlinedInput label="Assigned Technician" notched />}
                          onChange={(e) => {
                            const nextTech = e.target.value as string;
                            setEditTechnicianId(nextTech);
                            if (!nextTech && normalizeJobStatus(editStatus) === 'Scheduled') {
                              setEditStatus('Unassigned');
                            } else if (nextTech && editStatus === 'Unassigned') {
                              setEditStatus('Assigned');
                            }
                          }}
                          disabled={
                            isSaving ||
                            isUpdatingStatus ||
                            isTerminalJobStatus(
                              rightPanelJob?.status ||
                                selectedServiceReq.status ||
                                'Unassigned'
                            )
                          }
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          <MenuItem value="">Unassigned (Queue)</MenuItem>
                          {technicians.map((tech) => (
                            <MenuItem key={tech.id || ''} value={tech.id || ''}>
                              {tech.name} ({tech.specialty || 'General'})
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>

                      <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Status
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editStatus}
                          label="Status"
                          input={<OutlinedInput label="Status" notched />}
                          onChange={(e) => {
                            const nextVal = e.target.value as string;
                            const confirmedStatus =
                              rightPanelJob?.status ||
                              selectedServiceReq.status ||
                              'Unassigned';
                            const check = validateStatusTransition(
                              confirmedStatus,
                              nextVal,
                              {
                                role: role ?? 'Admin',
                                confirmed: false,
                                authorizedToReopen: true,
                                allowSameStatus: true,
                              }
                            );
                            if (
                              !check.valid &&
                              (check.code === 'CONFIRMATION_REQUIRED' ||
                                check.code === 'REASON_REQUIRED')
                            ) {
                              const action = getAllowedStatusActions(
                                confirmedStatus,
                                role ?? 'Admin',
                                { includeUnassign: true }
                              ).find((a) => a.targetStatus === normalizeJobStatus(nextVal));
                              if (action) {
                                setConfirmModalAction(action);
                                return;
                              }
                            }
                            setEditStatus(nextVal);
                          }}
                          disabled={isSaving || isUpdatingStatus}
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          {(['Unassigned', 'Assigned', 'InProgress', 'Completed', 'Cancelled', 'Reopened'] as const).map(
                            (opt) => {
                              const confirmedStatus =
                                rightPanelJob?.status ||
                                selectedServiceReq.status ||
                                'Unassigned';
                              const isCurrent =
                                normalizeJobStatus(opt) === normalizeJobStatus(confirmedStatus);
                              const check = validateStatusTransition(
                                confirmedStatus,
                                opt,
                                {
                                  role: role ?? 'Admin',
                                  reason: 'preview',
                                  confirmed: true,
                                  authorizedToReopen: true,
                                  allowSameStatus: true,
                                }
                              );
                              return (
                                <MenuItem
                                  key={opt}
                                  value={opt}
                                  disabled={!isCurrent && !check.valid}
                                >
                                  {getStatusDisplayLabel(opt)}
                                  {role === 'Admin' && opt === 'InProgress' && !isCurrent && check.valid
                                    ? ' (Override)'
                                    : !isCurrent && !check.valid
                                    ? ' (Unavailable)'
                                    : ''}
                                </MenuItem>
                              );
                            }
                          )}
                        </Select>
                      </FormControl>

                      <TextField
                        label="Internal Notes"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        fullWidth
                        multiline
                        rows={2}
                        size="small"
                        disabled={isSaving}
                        className={styles.dashboardCompactField}
                      />
                    </Box>
                  </Box>

                  <Divider className={styles.dashboardDividerLg} />

                  {selectedClient ? (
                    <>
                      <Box className={styles.dashboardContactSection}>
                        <Typography
                          variant="subtitle2"
                          className={styles.dashboardSectionTitle}
                        >
                          Contact Information
                        </Typography>
                        <Box className={styles.dashboardContactRow}>
                          <Avatar className={styles.dashboardClientAvatar}>
                            {getAvatarInitials(selectedClient.name || 'C')}
                          </Avatar>
                          <Box>
                            <Typography
                              variant="body1"
                              className={styles.dashboardClientName}
                            >
                              {selectedClient.name}
                            </Typography>
                            <Chip
                              label="Client"
                              size="small"
                              className={styles.dashboardClientChip}
                            />
                          </Box>
                        </Box>
                        <Divider className={styles.dashboardContactDivider} />
                        <Box className={styles.dashboardContactRow}>
                          <PhoneIcon className={styles.dashboardContactIcon} />
                          <Typography
                            variant="body2"
                            className={styles.dashboardContactText}
                          >
                            {selectedClient.phone || 'N/A'}
                          </Typography>
                        </Box>
                        <Box
                          className={`${styles.dashboardContactRow} ${styles.dashboardContactRowStart}`}
                        >
                          <LocationOnIcon
                            className={`${styles.dashboardContactIcon} ${styles.dashboardContactIconStart}`}
                          />
                          <Typography
                            variant="body2"
                            className={`${styles.dashboardContactText} ${styles.dashboardContactTextFlex}`}
                          >
                            {selectedClient.address || 'N/A'}
                          </Typography>
                        </Box>
                      </Box>

                      <Box className={styles.dashboardContactSection}>
                        <Typography
                          variant="subtitle2"
                          className={styles.dashboardSectionTitle}
                        >
                          Account Status
                        </Typography>
                        <Card
                          className={
                            selectedClient.outstandingBalance
                              ? styles.dashboardBalanceCardDue
                              : styles.dashboardBalanceCardClear
                          }
                        >
                          <CardContent className={styles.dashboardBalanceContent}>
                            <Box className={styles.dashboardRowBetween}>
                              <Box className={styles.dashboardContactRow}>
                                <AttachMoneyIcon
                                  className={`${styles.dashboardBalanceIcon} ${
                                    selectedClient.outstandingBalance
                                      ? styles.dashboardBalanceIconDue
                                      : styles.dashboardBalanceIconClear
                                  }`}
                                />
                                <Typography
                                  variant="body2"
                                  className={styles.dashboardBalanceLabel}
                                >
                                  Outstanding Balance
                                </Typography>
                              </Box>
                              <Typography
                                variant="h6"
                                className={`${styles.dashboardBalanceValue} ${
                                  selectedClient.outstandingBalance
                                    ? styles.dashboardBalanceValueDue
                                    : styles.dashboardBalanceValueClear
                                }`}
                              >
                                ${selectedClient.outstandingBalance || 0}
                              </Typography>
                            </Box>
                          </CardContent>
                        </Card>
                      </Box>

                      {selectedClient.preferenceNotes && (
                        <Box className={styles.dashboardPreferenceSection}>
                          <Typography
                            variant="subtitle2"
                            className={styles.dashboardSectionTitle}
                          >
                            Customer Preferences
                          </Typography>
                          <Card className={styles.dashboardPreferenceCard}>
                            <CardContent className={styles.dashboardBalanceContent}>
                              <Typography
                                variant="body2"
                                className={styles.dashboardPreferenceCopy}
                              >
                                {selectedClient.preferenceNotes}
                              </Typography>
                            </CardContent>
                          </Card>
                        </Box>
                      )}

                      <Divider className={styles.dashboardDividerLg} />
                    </>
                  ) : (
                    <Box className={styles.dashboardWarningBox}>
                      <Alert
                        severity="warning"
                        className={styles.dashboardWarningAlert}
                      >
                        No associated client profile found for "
                        {selectedServiceReq.client}".
                      </Alert>
                    </Box>
                  )}

                  {(() => {
                    const activeChecklistItems =
                      selectedJobRelations !== null
                        ? selectedJobRelations.checklistItems
                        : rightPanelJob?.notes || selectedServiceReq?.notes
                        ? parseChecklistFromNotes(
                            rightPanelJob?.notes || selectedServiceReq?.notes,
                            rightPanelJob?.id || selectedServiceReq?.id
                          )
                        : [];

                    const activeComments: JobComment[] = [
                      ...(selectedJobRelations?.comments || []),
                    ];
                    if (
                      techFeedback?.comment &&
                      !activeComments.some((c) => c.text === techFeedback.comment)
                    ) {
                      activeComments.unshift({
                        id: 'tech-note-1',
                        text: techFeedback.comment,
                        author: 'Technician',
                        createdAt: '',
                      });
                    }

                    const activePhotos: JobPhoto[] = [
                      ...(selectedJobRelations?.technicianPhotos || []),
                    ];
                    if (techFeedback?.photos && techFeedback.photos.length > 0) {
                      techFeedback.photos.forEach((p) => {
                        if (!activePhotos.some((existing) => existing.url === p.url)) {
                          activePhotos.push(p);
                        }
                      });
                    }

                    return (
                      <>
                        <DispatcherWorkChecklistModule
                          items={activeChecklistItems}
                          isLoading={isLoadingRelations}
                          onManageClick={() =>
                            openChecklistModal(
                              rightPanelJob?.id || selectedServiceReq?.id || selectedRequest || '',
                              rightPanelJob?.notes || selectedServiceReq?.notes,
                              activeChecklistItems
                            )
                          }
                        />

                        <Divider className={styles.dashboardDividerLg} />

                        <JobCommentsFeed
                          comments={activeComments}
                          isLoading={isLoadingRelations}
                        />

                        <JobMediaGallery
                          photos={activePhotos}
                          isLoading={isLoadingRelations}
                          onPhotoClick={(url) => setPreviewImageUrl(url)}
                        />

                        <Divider className={styles.dashboardDividerLg} />
                      </>
                    );
                  })()}

                  <Box className={styles.dashboardRoutePreview}>
                    <Typography
                      variant="subtitle2"
                      className={styles.dashboardSectionTitle}
                    >
                      Route Preview
                    </Typography>
                    <Box className={styles.dashboardMapPreview}>
                      <Typography
                        variant="body2"
                        className={styles.dashboardMapCopy}
                      >
                        Map Preview
                      </Typography>
                    </Box>
                  </Box>

                  <Box className={styles.dashboardActions}>
                    <Button
                      variant="contained"
                      onClick={handleSave}
                      disabled={isSaving}
                      startIcon={
                        isSaving ? (
                          <CircularProgress size={16} color="inherit" />
                        ) : (
                          <SaveIcon />
                        )
                      }
                      fullWidth
                      className={styles.dashboardPrimaryButton}
                    >
                      {isSaving ? 'Saving...' : 'Save Work Order'}
                    </Button>

                    <Button
                      id="delete-work-order-btn"
                      variant="outlined"
                      color="error"
                      onClick={() => handleDeleteClick()}
                      disabled={isSaving}
                      startIcon={<DeleteIcon />}
                      fullWidth
                      className={`${styles.dashboardPrimaryButton} ${styles.dashboardDangerButton}`}
                    >
                      Delete Work Order
                    </Button>
                  </Box>
                </>
              )}
            </Box>
          </Box>
        )}
      </Box>

      {/* Left Panel Toggle Button */}
      <IconButton
        onClick={() => setLeftPanelOpen(!leftPanelOpen)}
        className={`${styles.dashboardToggle} ${styles.dashboardToggleLeft} ${
          leftPanelOpen
            ? styles.dashboardToggleLeftOpen
            : styles.dashboardToggleLeftClosed
        }`}
      >
        {leftPanelOpen ? (
          <ChevronLeftIcon className={styles.dashboardToggleIcon} />
        ) : (
          <ChevronRightIcon className={styles.dashboardToggleIcon} />
        )}
      </IconButton>

      {/* Right Panel Toggle Button */}
      <IconButton
        onClick={() => setRightPanelOpen(!rightPanelOpen)}
        className={`${styles.dashboardToggle} ${styles.dashboardToggleRight} ${
          rightPanelOpen
            ? styles.dashboardToggleRightOpen
            : styles.dashboardToggleRightClosed
        }`}
      >
        {rightPanelOpen ? (
          <ChevronRightIcon className={styles.dashboardToggleIcon} />
        ) : (
          <ChevronLeftIcon className={styles.dashboardToggleIcon} />
        )}
      </IconButton>

      {/* Notification Toast */}
      <Snackbar
        key={notificationKey}
        open={showNotification}
        autoHideDuration={4000}
        onClose={(_event, reason) => {
          if (reason === 'clickaway') return;
          setShowNotification(false);
        }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        sx={{ zIndex: 9999 }}
      >
        <Alert
          onClose={() => setShowNotification(false)}
          severity={notificationType}
          variant="filled"
          className={styles.dashboardToastAlert}
          sx={{
            minWidth: '320px',
            boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
            fontWeight: 600,
          }}
        >
          {notificationMessage}
        </Alert>
      </Snackbar>

      {/* Dispatcher Checklist Editor Modal */}
      <JobChecklistEditor
        open={checklistModalOpen}
        onClose={() => setChecklistModalOpen(false)}
        jobId={checklistModalJobId}
        items={checklistDraftItems}
        onSave={handleChecklistSave}
        updateScheduledJob={updateScheduledJob}
        onNotification={showNotification_}
      />

      {/* Create Technician Modal */}
      <CreateTechnicianModal
        isOpen={createTechModalOpen}
        onClose={() => setCreateTechModalOpen(false)}
        existingTechnicians={technicians}
        onSubmit={handleCreateTechnician}
      />

      {/* Delete Service Request Confirmation Modal */}
      <DeleteServiceRequestModal
        isOpen={isDeleteModalOpen}
        onClose={handleCancelDelete}
        onConfirm={handleConfirmDelete}
        jobId={jobIdToDelete}
        isDeleting={isSaving}
      />

      {/* FSM Status Transition Confirmation Modal */}
      <JobStatusConfirmModal
        open={Boolean(confirmModalAction)}
        onClose={() => !isUpdatingStatus && setConfirmModalAction(null)}
        onConfirm={(reason) =>
          confirmModalAction
            ? executeDispatcherStatusTransition(confirmModalAction.targetStatus, reason)
            : undefined
        }
        currentStatus={
          rightPanelJob?.status || selectedServiceReq?.status || 'Unassigned'
        }
        targetStatus={confirmModalAction?.targetStatus ?? null}
        jobLabel={
          selectedServiceReq
            ? `${formatJobNumber(selectedServiceReq, scheduledJobs)} — ${selectedServiceReq.service}`
            : undefined
        }
        requireReason={confirmModalAction?.requiresReason ?? false}
        reasonPrompt={confirmModalAction?.reasonPrompt}
        isSubmitting={isUpdatingStatus}
        errorMessage={statusError}
      />

      {/* Optimistic Lock 409 Conflict Modal */}
      <JobConflictModal
        open={conflictModalState.open}
        onClose={() =>
          setConflictModalState((prev) => ({ ...prev, open: false }))
        }
        onReloadLatest={handleReloadLatestFromConflict}
        title="Work Order Conflict Detected"
        message={conflictModalState.message}
        latestJob={conflictModalState.latestJob}
        hasUnsavedNotes={Boolean(editNotes.trim())}
        unsavedNotesPreview={editNotes.trim()}
        diffs={buildConflictFieldDiffs(
          {
            status: editStatus,
            service: editService,
            location: editLocation,
            notes: editNotes,
          },
          conflictModalState.latestJob,
          getTechnicianName
        )}
      />

      {/* Schedule Confirmation Modal when dropped slot differs from client-requested schedule */}
      <Dialog
        open={Boolean(pendingScheduleDrop)}
        onClose={() => !isSaving && setPendingScheduleDrop(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ fontWeight: 700, fontSize: '1.05rem' }}>
          Confirm Job Schedule
        </DialogTitle>
        <DialogContent dividers>
          {pendingScheduleDrop && (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
              <Typography variant="body2">
                Assigning{' '}
                <strong>{getTechnicianName(pendingScheduleDrop.techId)}</strong> to{' '}
                <strong>{pendingScheduleDrop.request.service}</strong> (
                {pendingScheduleDrop.duration}{' '}
                {pendingScheduleDrop.duration === 1 ? 'hour' : 'hours'}).
              </Typography>
              <Alert severity="info" sx={{ fontSize: '0.82rem' }}>
                <strong>Requested Schedule:</strong>{' '}
                {formatDisplayDate(pendingScheduleDrop.originalDate)} at{' '}
                {pendingScheduleDrop.originalRequestTime}
                <br />
                <strong>Dropped Grid Slot:</strong>{' '}
                {formatDisplayDate(pendingScheduleDrop.dropDate)} at{' '}
                {pendingScheduleDrop.dropRequestTime}
              </Alert>
              {pendingScheduleDrop.origIsPast && (
                <Alert severity="warning" sx={{ fontSize: '0.8rem' }}>
                  The original requested date/time has already passed. Please reschedule to the dropped slot or cancel.
                </Alert>
              )}
              {pendingScheduleDrop.dropIsPast && (
                <Alert severity="warning" sx={{ fontSize: '0.8rem' }}>
                  The dropped grid slot is in the past and cannot be scheduled.
                </Alert>
              )}
            </Box>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2.5, py: 1.5, gap: 1, flexWrap: 'wrap' }}>
          <Button
            onClick={() => setPendingScheduleDrop(null)}
            color="inherit"
            size="small"
            disabled={isSaving}
          >
            Cancel
          </Button>
          {pendingScheduleDrop && (
            <>
              <Button
                variant="outlined"
                size="small"
                disabled={isSaving || pendingScheduleDrop.dropIsPast}
                onClick={async () => {
                  const pending = pendingScheduleDrop;
                  setPendingScheduleDrop(null);
                  await executeRequestAssignment({
                    request: pending.request,
                    existingJob: pending.existingJob,
                    techId: pending.techId,
                    targetDate: pending.dropDate,
                    targetStartHour: pending.dropStartHour,
                    targetRequestTime: pending.dropRequestTime,
                    jobDuration: pending.duration,
                    switchCalendarToDate: false,
                    pastCheckByTimeString: false,
                  });
                }}
              >
                Reschedule to Dropped Slot
              </Button>
              <Button
                variant="contained"
                size="small"
                disabled={isSaving || pendingScheduleDrop.origIsPast}
                onClick={async () => {
                  const pending = pendingScheduleDrop;
                  setPendingScheduleDrop(null);
                  await executeRequestAssignment({
                    request: pending.request,
                    existingJob: pending.existingJob,
                    techId: pending.techId,
                    targetDate: pending.originalDate,
                    targetStartHour: pending.originalStartHour,
                    targetRequestTime: pending.originalRequestTime,
                    jobDuration: pending.duration,
                    switchCalendarToDate: true,
                    pastCheckByTimeString: true,
                  });
                }}
              >
                Keep Original Schedule
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>

      {/* Image Preview Modal */}
      {previewImageUrl && (
        <Dialog
          open={!!previewImageUrl}
          onClose={() => setPreviewImageUrl(null)}
          maxWidth="md"
          sx={{
            '& .MuiPaper-root': {
              backgroundColor: 'transparent',
              boxShadow: 'none',
              overflow: 'hidden',
            },
          }}
        >
          <Box
            sx={{
              position: 'relative',
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
            }}
          >
            <img
              src={previewImageUrl}
              alt="Enlarged job preview"
              className={styles.previewImage}
            />
            <IconButton
              onClick={() => setPreviewImageUrl(null)}
              sx={{
                position: 'absolute',
                top: 8,
                right: 8,
                color: '#fff',
                backgroundColor: 'rgba(0,0,0,0.5)',
                '&:hover': {
                  backgroundColor: 'rgba(0,0,0,0.7)',
                },
              }}
            >
              <CloseIcon />
            </IconButton>
          </Box>
        </Dialog>
      )}
      </Box>
    </AppLayout>
  );
};

export default DispatchCenter;
