import React from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Typography,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import PersonAddIcon from '@mui/icons-material/PersonAdd';
import type { Schema } from '../../../amplify/data/resource';
import { formatJobNumber, getCanonicalJobId } from '../../utils/formatters';
import { getTodayString, isPastDateTime } from '../../utils/jobHelpers';
import {
  getStatusDisplayLabel,
  isTerminalJobStatus,
  normalizeJobStatus,
} from '../../utils/jobStateMachine';
import styles from '../../styles/UI/Dashboard.module.scss';

type ServiceRequestRecord = Schema['ServiceRequest']['type'];
type ScheduledJobRecord = Schema['ScheduledJob']['type'];
type TechnicianRecord = Schema['Technician']['type'];

export type EnrichedScheduledJob = Omit<ScheduledJobRecord, 'status'> & {
  status?: string | null;
  serviceType?: string;
  service_name?: string;
  clientName?: string;
};

export interface DispatchTimelinePanelProps {
  selectedDate: string;
  minCalendarDate: string;
  hours: number[];
  techLoading: boolean;
  techError: string | null;
  technicians: TechnicianRecord[];
  filteredJobs: EnrichedScheduledJob[];
  scheduledJobs: ScheduledJobRecord[];
  serviceRequests: ServiceRequestRecord[];
  selectedRequest: string | null;
  urlJobId: string | null;
  isDragging: boolean;
  onStepDate: (delta: number) => void;
  onDateChange: (date: string) => void;
  onOpenCreateTechModal: () => void;
  onDrop: (
    event: React.DragEvent<HTMLDivElement>,
    techId: string,
    startHour: number
  ) => void;
  onDragStart: (
    event: React.DragEvent<HTMLDivElement>,
    type: 'request' | 'job',
    id: string
  ) => void;
  onDragEnd: () => void;
  onJobSelect: (reqId: string) => void;
  getAvatarInitials: (name: string) => string;
  getTechnicianColor: (techId: string) => string;
}

export const DispatchTimelinePanel: React.FC<DispatchTimelinePanelProps> = ({
  selectedDate,
  minCalendarDate,
  hours,
  techLoading,
  techError,
  technicians,
  filteredJobs,
  scheduledJobs,
  serviceRequests,
  selectedRequest,
  urlJobId,
  isDragging,
  onStepDate,
  onDateChange,
  onOpenCreateTechModal,
  onDrop,
  onDragStart,
  onDragEnd,
  onJobSelect,
  getAvatarInitials,
  getTechnicianColor,
}) => {
  return (
    <Box className={styles.dashboardCenterPanel}>
      <Box className={styles.dashboardCenterHeader}>
        <Box className={`${styles.dashboardRowBetween} ${styles.dashboardCenterTitleRow}`}>
          <Typography variant="h5" className={styles.dashboardCenterTitle}>
            Dispatch Command Center
          </Typography>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
            <IconButton
              size="small"
              aria-label="Previous day"
              onClick={() => onStepDate(-1)}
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
              label={new Date(selectedDate + 'T00:00:00').toLocaleDateString(undefined, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
              color="primary"
              variant="outlined"
              size="small"
              className={styles.dashboardDateChip}
            />
            <IconButton
              size="small"
              aria-label="Next day"
              onClick={() => onStepDate(1)}
              title="Next day"
              sx={{ border: '1px solid #e2e8f0', width: 28, height: 28 }}
            >
              <ChevronRightIcon fontSize="small" />
            </IconButton>
            {selectedDate !== getTodayString() && (
              <Button
                size="small"
                variant="outlined"
                onClick={() => onDateChange(getTodayString())}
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
            <Box className={`${styles.dashboardLoadingBox} ${styles.dashboardLoadingBoxLarge}`}>
              <CircularProgress size={40} />
            </Box>
          ) : techError ? (
            <Alert severity="error" className={styles.dashboardErrorAlertSpaced}>
              Failed to load technicians: {techError}
            </Alert>
          ) : technicians.length === 0 ? (
            <Box className={styles.dashboardEmptyTechState}>
              <PersonAddIcon className={styles.dashboardEmptyTechIcon} />
              <Typography variant="h6" className={styles.dashboardEmptyTechTitle}>
                No Technicians on Duty
              </Typography>
              <Typography variant="body2" className={styles.dashboardEmptyTechCopy}>
                You don't have any technicians available for dispatch. Add staff to your system to
                start scheduling jobs.
              </Typography>
              <Button
                id="dashboard-empty-add-tech-btn"
                variant="contained"
                startIcon={<PersonAddIcon />}
                className={`${styles.dashboardPrimaryButton} ${styles.dashboardAddTechButton}`}
                onClick={onOpenCreateTechModal}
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
                    <Typography variant="body2" className={styles.dashboardTechName}>
                      {tech.name}
                    </Typography>
                    <Typography variant="caption" className={styles.dashboardTechSpecialty}>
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
                          onDrop(event, tech.id!, hour);
                        }}
                        className={`${styles.dashboardTimeSlot} ${
                          isPast ? styles.dashboardTimeSlotPast : ''
                        }`}
                      />
                    );
                  })}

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

                      const isCancelledChip = normalizeJobStatus(job.status) === 'Cancelled';
                      const chipStatusLabel = getStatusDisplayLabel(job.status);

                      return (
                        <Box
                          key={job.id}
                          draggable={!isTerminalJobStatus(job.status)}
                          onDragStart={(event) => onDragStart(event, 'job', job.id!)}
                          onDragEnd={onDragEnd}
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
                              job.startHour + Math.max(0, Math.min(hourOffset, chipDur - 1));
                            onDrop(event, tech.id!, droppedHour);
                          }}
                          onClick={() =>
                            onJobSelect(canonicalId || job.serviceRequestId || job.id!)
                          }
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
                            left: `${((job.startHour - 7) / hours.length) * 100}%`,
                            width: `${(job.duration / hours.length) * 100}%`,
                            backgroundColor: isCancelledChip
                              ? '#64748b'
                              : tech.color || getTechnicianColor(tech.id!),
                            opacity: isCancelledChip ? 0.72 : 1,
                            textDecoration: isCancelledChip ? 'line-through' : 'none',
                          }}
                          title={`${formatJobNumber(job, scheduledJobs)} [${chipStatusLabel}] — ${
                            job.serviceType || job.service_name
                              ? `${job.serviceType || job.service_name} | `
                              : ''
                          }${job.clientName || 'Unknown'}`}
                        >
                          <Typography variant="caption" className={styles.dashboardJobId}>
                            {formatJobNumber(job, scheduledJobs)}
                            {normalizeJobStatus(job.status) !== 'Scheduled'
                              ? ` · ${chipStatusLabel}`
                              : ''}
                          </Typography>
                          {(job.serviceType || job.service_name) && (
                            <Typography variant="caption" className={styles.dashboardJobService}>
                              {job.serviceType || job.service_name}
                            </Typography>
                          )}
                          <Typography variant="caption" className={styles.dashboardJobClient}>
                            {job.clientName ||
                              serviceRequests.find((r) => r.id === job.serviceRequestId)?.client ||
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
  );
};
