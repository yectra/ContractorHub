import React, { useState, useCallback } from 'react';
import {
  Box,
  Typography,
  TextField,
  Button,
  IconButton,
  Modal,
  CircularProgress,
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import SaveIcon from '@mui/icons-material/Save';
import CancelIcon from '@mui/icons-material/Cancel';
import { updateChecklist } from '../../services/api';
import {
  isValidChecklistItem,
  mapChecklistItem,
  parseChecklistFromNotes,
  type ChecklistItem,
} from '../../utils/checklistHelpers';
import {
  CHECKLIST_STEP_MAX_LENGTH,
  stripInvisibleChars,
  validateChecklistStep,
} from '../../utils/validation';
import styles from '../../styles/UI/Dashboard.module.scss';
import modalStyles from '../../styles/UI/DispatchCenter.module.scss';

export type DispatchChecklistItem = ChecklistItem;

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
          {safePhotos.map((photo, index) => (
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
                <Box className={styles.photoNoUrl}>No URL</Box>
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
          {safeComments.map((c, index) => (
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
              <Typography className={styles.commentFeedBody}>{c?.text || ''}</Typography>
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

export const DispatcherWorkChecklistModule: React.FC<DispatcherWorkChecklistModuleProps> = ({
  items = [],
  onManageClick,
  isLoading = false,
}) => {
  const safeItems = Array.isArray(items) ? items : [];
  const completedCount = safeItems.filter((item) => item?.checked).length;

  return (
    <Box className={styles.checklistModuleContainer}>
      <Box className={styles.checklistHeaderRow}>
        <Typography variant="subtitle2" className={styles.checklistTitle}>
          Job Checklist
        </Typography>
        <Typography variant="caption" className={styles.checklistCountBadge}>
          {completedCount}/{safeItems.length} Done
        </Typography>
      </Box>

      <Typography variant="caption" className={styles.checklistDescription}>
        Define step-by-step site protocols and tasks for the technician to complete.
      </Typography>

      {isLoading ? (
        <Box className={styles.dashboardLoadingBox}>
          <CircularProgress size={20} />
        </Box>
      ) : safeItems.length === 0 ? (
        <Box className={styles.emptyStateNotice}>
          📋 No checklist tasks defined yet. Add tasks to guide the technician on site.
        </Box>
      ) : (
        <Box className={styles.checklistItemsList}>
          {safeItems.map((item, index) => (
            <Box
              key={item?.id || index}
              className={`${styles.checklistItemRow} ${
                item?.checked ? styles.checklistItemChecked : ''
              }`}
            >
              <Box
                className={`${styles.checklistStepBadge} ${
                  item?.checked ? styles.checklistStepBadgeChecked : ''
                }`}
              >
                {item?.checked ? '✓' : index + 1}
              </Box>
              <Typography
                variant="caption"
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
        size="small"
        fullWidth
        onClick={onManageClick}
        className={styles.manageChecklistBtn}
      >
        📋 Manage Job Checklist
      </Button>
    </Box>
  );
};

export const JobChecklistEditor: React.FC<JobChecklistEditorProps> = ({
  open,
  onClose,
  jobId,
  jobNotes,
  items,
  onItemsChange,
  onSave,
  updateScheduledJob,
  onNotification,
}) => {
  const [newItemText, setNewItemText] = useState<string>('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const [draftItems, setDraftItems] = useState<DispatchChecklistItem[]>(() => {
    if (Array.isArray(items) && items.length > 0) {
      return items.filter(isValidChecklistItem).map(mapChecklistItem);
    }
    if (jobNotes) return parseChecklistFromNotes(jobNotes, jobId);
    return [];
  });

  const handleNewItemChange = (value: string) => {
    const cleaned = stripInvisibleChars(value);
    if (cleaned.length > CHECKLIST_STEP_MAX_LENGTH) {
      setNewItemText(cleaned.slice(0, CHECKLIST_STEP_MAX_LENGTH));
      setInputError(
        `Maximum ${CHECKLIST_STEP_MAX_LENGTH} characters allowed (extra characters were truncated).`
      );
      return;
    }
    setNewItemText(cleaned);
    if (inputError) {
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
        setInputError(validation.error || 'Please enter a valid checklist step.');
        return;
      }

      setInputError(null);

      const newItem: DispatchChecklistItem = {
        id: `step-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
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

    const sanitizedItems = draftItems.filter(isValidChecklistItem).map(mapChecklistItem);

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

  const isAddDisabled = stripInvisibleChars(newItemText).trim().length === 0 || isSaving;

  return (
    <Modal
      open={open}
      onClose={() => !isSaving && onClose()}
      aria-labelledby="checklist-modal-title"
      className={modalStyles.modalOverlay}
    >
      <Box component="form" onSubmit={handleFormSubmit} className={modalStyles.modalBox}>
        <Box className={modalStyles.modalHeader}>
          <Typography id="checklist-modal-title" variant="h6" className={modalStyles.modalTitle}>
            📋 Job Checklist Editor
          </Typography>
          <Box className={modalStyles.taskEditorBadge}>Task Editor</Box>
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
                newItemText.length >= CHECKLIST_STEP_MAX_LENGTH ? modalStyles.charCounterLimit : ''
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
            startIcon={isSaving ? <CircularProgress size={16} color="inherit" /> : <SaveIcon />}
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
