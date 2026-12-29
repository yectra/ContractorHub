import React from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Link,
  TextField,
  Typography,
} from '@mui/material';
import PriorityHighIcon from '@mui/icons-material/PriorityHigh';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import AccessTimeIcon from '@mui/icons-material/AccessTime';
import type { Schema } from '../../../amplify/data/resource';
import { formatJobNumber } from '../../utils/formatters';
import { getTodayString } from '../../utils/jobHelpers';
import styles from '../../styles/UI/Dashboard.module.scss';

type ServiceRequestRecord = Schema['ServiceRequest']['type'];
type ScheduledJobRecord = Schema['ScheduledJob']['type'];

export interface ServiceQueuePanelProps {
  leftPanelOpen: boolean;
  selectedDate: string;
  minCalendarDate: string;
  srLoading: boolean;
  srError: string | null;
  pendingRequests: ServiceRequestRecord[];
  scheduledJobs: ScheduledJobRecord[];
  selectedRequest: string | null;
  urlJobId: string | null;
  onDateChange: (date: string) => void;
  onDragStart: (
    event: React.DragEvent<HTMLDivElement>,
    type: 'request' | 'job',
    id: string
  ) => void;
  onDragEnd: () => void;
  onJobSelect: (reqId: string) => void;
  onRetryServiceRequests: () => void;
  onNavigateToCrm: () => void;
  getPriorityColor: (priority?: string | null) => string;
}

export const ServiceQueuePanel: React.FC<ServiceQueuePanelProps> = ({
  leftPanelOpen,
  selectedDate,
  minCalendarDate,
  srLoading,
  srError,
  pendingRequests,
  scheduledJobs,
  selectedRequest,
  urlJobId,
  onDateChange,
  onDragStart,
  onDragEnd,
  onJobSelect,
  onRetryServiceRequests,
  onNavigateToCrm,
  getPriorityColor,
}) => {
  return (
    <Box
      className={`${styles.dashboardSidePanel} ${styles.dashboardLeftPanel} ${
        leftPanelOpen ? styles.dashboardLeftPanelOpen : styles.dashboardLeftPanelClosed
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
                {srLoading ? 'Loading...' : `${pendingRequests.length} pending requests`}
              </Typography>
            </Box>
            <TextField
              type="date"
              label="Schedule Date"
              value={selectedDate}
              onChange={(e) => onDateChange(e.target.value)}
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
                Viewing historical schedule ({selectedDate}). Past dates up to 3 months back are
                viewable; scheduling new jobs onto past time slots is disabled.
              </Alert>
            )}
            {srError && (
              <Alert
                severity="error"
                className={styles.dashboardAlertError}
                action={
                  <Button color="inherit" size="small" onClick={onRetryServiceRequests}>
                    Retry
                  </Button>
                }
              >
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
              <Box className={styles.dashboardQueueEmptyState}>
                <Typography variant="body2" className={styles.dashboardEmptyText}>
                  No pending requests
                </Typography>
                {!srError && (
                  <Typography variant="caption" className={styles.dashboardQueueEmptyHint}>
                    <Link
                      component="button"
                      type="button"
                      variant="caption"
                      onClick={onNavigateToCrm}
                      className={styles.dashboardQueueEmptyLink}
                    >
                      Create a client and service request
                    </Link>{' '}
                    to populate your queue.
                  </Typography>
                )}
              </Box>
            ) : (
              pendingRequests.map((request) => (
                <Card
                  key={request.id}
                  draggable
                  onDragStart={(event) => onDragStart(event, 'request', request.id!)}
                  onDragEnd={onDragEnd}
                  onClick={() => onJobSelect(request.id!)}
                  className={`${styles.dashboardRequestCard} ${
                    selectedRequest === request.id
                      ? styles.dashboardRequestCardSelected
                      : styles.dashboardRequestCardIdle
                  } ${urlJobId === request.id ? styles.dashboardCardHighlighted : ''}`}
                >
                  <CardContent className={styles.dashboardCardContent}>
                    <Box className={`${styles.dashboardRowBetween} ${styles.dashboardRequestHeader}`}>
                      <Typography variant="subtitle2" className={styles.dashboardRequestId}>
                        {formatJobNumber(request, scheduledJobs)}
                      </Typography>
                      <Chip
                        label={request.type}
                        size="small"
                        icon={request.type === 'Emergency' ? <PriorityHighIcon /> : undefined}
                        className={`${styles.dashboardRequestTypeChip} ${
                          request.type === 'Emergency'
                            ? styles.dashboardEmergencyChip
                            : styles.dashboardStandardChip
                        }`}
                      />
                    </Box>

                    <Typography variant="body2" className={styles.dashboardRequestClient}>
                      {request.client}
                    </Typography>

                    <Typography variant="body2" className={styles.dashboardRequestService}>
                      {request.service}
                    </Typography>

                    <Box className={styles.dashboardIconTextRow}>
                      <LocationOnIcon className={styles.dashboardRequestIcon} />
                      <Typography variant="caption" className={styles.dashboardRequestMeta}>
                        {request.location}
                      </Typography>
                    </Box>

                    <Box className={`${styles.dashboardRowBetween} ${styles.dashboardRequestFooter}`}>
                      <Box className={styles.dashboardIconTextRow}>
                        <AccessTimeIcon className={styles.dashboardRequestIcon} />
                        <Typography variant="caption" className={styles.dashboardRequestMeta}>
                          {request.requestTime}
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
  );
};
