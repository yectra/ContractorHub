import React, { useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
  Box,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Chip,
  Collapse,
} from '@mui/material';
import SyncProblemIcon from '@mui/icons-material/SyncProblem';
import RefreshIcon from '@mui/icons-material/Refresh';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import type { ConflictFieldDiff } from '../../utils/jobLifecycleHelpers';
import { getStatusDisplayLabel, type JobSnapshot } from '../../utils/jobStateMachine';

export interface JobConflictModalProps {
  open: boolean;
  onClose: () => void;
  onReloadLatest: (preserveDraftNotes?: boolean) => void;
  title?: string;
  message?: string;
  latestJob: JobSnapshot | null;
  diffs?: ConflictFieldDiff[];
  hasUnsavedNotes?: boolean;
  unsavedNotesPreview?: string;
}

export const JobConflictModal: React.FC<JobConflictModalProps> = ({
  open,
  onClose,
  onReloadLatest,
  title = 'Concurrent Update Detected',
  message = 'This job was updated by a dispatcher while you were editing. Your unsaved local notes and inputs have been preserved.',
  latestJob,
  diffs = [],
  hasUnsavedNotes = false,
  unsavedNotesPreview = '',
}) => {
  const [showDiffs, setShowDiffs] = useState(true);

  const serverStatusLabel = latestJob?.status
    ? getStatusDisplayLabel(latestJob.status)
    : 'Unknown';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="md"
      fullWidth
      aria-labelledby="job-conflict-dialog-title"
    >
      <DialogTitle
        id="job-conflict-dialog-title"
        sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 700, color: '#b45309' }}
      >
        <SyncProblemIcon color="warning" />
        <span>{title}</span>
      </DialogTitle>

      <DialogContent dividers>
        <Alert severity="warning" sx={{ mb: 2 }}>
          {message}
        </Alert>

        {latestJob && (
          <Box
            sx={{
              p: 1.5,
              borderRadius: 1.5,
              bgcolor: '#f8fafc',
              border: '1px solid #e2e8f0',
              mb: 2,
              display: 'flex',
              flexWrap: 'wrap',
              gap: 2,
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                Latest Server State
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5 }}>
                <Chip label={serverStatusLabel} size="small" color="primary" />
                {latestJob.version !== undefined && latestJob.version !== null && (
                  <Chip label={`Version v${latestJob.version}`} size="small" variant="outlined" />
                )}
              </Box>
            </Box>
            {latestJob.updatedAt && (
              <Typography variant="caption" color="text.secondary">
                Last updated: {new Date(latestJob.updatedAt).toLocaleString()}
              </Typography>
            )}
          </Box>
        )}

        {hasUnsavedNotes && unsavedNotesPreview && (
          <Alert severity="info" sx={{ mb: 2 }}>
            <strong>Preserved Unsaved Draft:</strong> {unsavedNotesPreview}
          </Alert>
        )}

        <Collapse in={showDiffs}>
          {diffs.length > 0 ? (
            <Box sx={{ mt: 1 }}>
              <Typography variant="subtitle2" sx={{ mb: 1, fontWeight: 700 }}>
                Comparison: Your Local Changes vs. Latest Server State
              </Typography>
              <Table size="small" sx={{ border: '1px solid #e2e8f0' }}>
                <TableHead>
                  <TableRow sx={{ bgcolor: '#f1f5f9' }}>
                    <TableCell sx={{ fontWeight: 700 }}>Field</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>Your Local Input</TableCell>
                    <TableCell sx={{ fontWeight: 700 }}>Latest Server Value</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {diffs.map((d) => (
                    <TableRow key={d.field}>
                      <TableCell sx={{ fontWeight: 600 }}>{d.label}</TableCell>
                      <TableCell sx={{ color: '#b45309' }}>{d.localValue || '—'}</TableCell>
                      <TableCell sx={{ color: '#047857', fontWeight: 600 }}>
                        {d.serverValue || '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Box>
          ) : (
            <Typography variant="body2" color="text.secondary">
              The server record version changed before your request completed. Reload the latest state before submitting again.
            </Typography>
          )}
        </Collapse>
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2, flexWrap: 'wrap', gap: 1 }}>
        <Button
          type="button"
          variant="text"
          startIcon={<CompareArrowsIcon />}
          onClick={() => setShowDiffs((prev) => !prev)}
        >
          {showDiffs ? 'Hide Review Changes' : 'Review Changes'}
        </Button>
        <Box sx={{ flex: 1 }} />
        <Button type="button" variant="outlined" onClick={onClose}>
          Keep Editing Locally
        </Button>
        <Button
          id="conflict-reload-latest-btn"
          type="button"
          variant="contained"
          color="primary"
          startIcon={<RefreshIcon />}
          onClick={() => onReloadLatest(true)}
        >
          Reload Latest
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default JobConflictModal;
