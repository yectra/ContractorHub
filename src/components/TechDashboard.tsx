import { useState, useMemo } from 'react';
import {
  Alert,
  Box,
  Button,
  Typography,
  Chip,
  CircularProgress,
  Tooltip,
  Select,
  MenuItem,
  IconButton,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import TodayIcon from '@mui/icons-material/Today';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { useNavigate } from 'react-router-dom';
import { useServiceRequests, useScheduledJobs, useTechnicians } from '../hooks/useDispatchData';
import { useUserRole } from '../hooks/useUserRole';
import { parseDurationHours } from '../utils/jobHelpers';
import AppLayout from './layout/AppLayout';
import styles from '../styles/UI/TechDashboard.module.scss';
import { formatJobNumber } from '../utils/formatters';
import {
  getStatusDisplayLabel,
  normalizeJobStatus,
} from '../utils/jobStateMachine';

// ─── Constants ────────────────────────────────────────────────────────────────

/** Time columns: 7 AM → 7 PM (13 one-hour slots, matching Admin Dashboard) */
const HOUR_COLUMNS = Array.from({ length: 13 }, (_, i) => i + 7);
const GRID_START_HOUR = HOUR_COLUMNS[0];
const GRID_END_HOUR = GRID_START_HOUR + HOUR_COLUMNS.length;
const DEFAULT_DURATION_HOURS = 1;
const LANE_HEIGHT_PX = 48;

type ClampedGridInterval = {
  clampedStart: number;
  clampedEnd: number;
  isPartiallyOutOfGrid: boolean;
  isFullyOutOfGrid: boolean;
  isOutOfGridBounds: boolean;
};

/**
 * Compute the canonical [clampedStart, clampedEnd] interval within the visible
 * 7 AM - 7 PM grid (columns 7..19, spanning [7, 20]) so card geometry and
 * lane collision packing always use identical bounds.
 */
function getClampedGridInterval(startHour: number, durationHours: number): ClampedGridInterval {
  const safeDuration = Math.max(1, Math.round(durationHours));
  const rawEnd = startHour + safeDuration;
  const isFullyOutOfGrid = rawEnd <= GRID_START_HOUR || startHour >= GRID_END_HOUR;
  const isPartiallyOutOfGrid =
    !isFullyOutOfGrid && (startHour < GRID_START_HOUR || rawEnd > GRID_END_HOUR);
  const isOutOfGridBounds = isFullyOutOfGrid || isPartiallyOutOfGrid;

  if (rawEnd <= GRID_START_HOUR) {
    return {
      clampedStart: GRID_START_HOUR,
      clampedEnd: GRID_START_HOUR + 1,
      isPartiallyOutOfGrid: false,
      isFullyOutOfGrid: true,
      isOutOfGridBounds: true,
    };
  }

  if (startHour >= GRID_END_HOUR) {
    return {
      clampedStart: GRID_END_HOUR - 1,
      clampedEnd: GRID_END_HOUR,
      isPartiallyOutOfGrid: false,
      isFullyOutOfGrid: true,
      isOutOfGridBounds: true,
    };
  }

  const clampedStart = Math.max(GRID_START_HOUR, startHour);
  const clampedEnd = Math.max(clampedStart + 1, Math.min(GRID_END_HOUR, rawEnd));

  return {
    clampedStart,
    clampedEnd,
    isPartiallyOutOfGrid,
    isFullyOutOfGrid,
    isOutOfGridBounds,
  };
}

// ─── Date & Duration Utility Helpers ──────────────────────────────────────────

/** Return a local YYYY-MM-DD string for a given Date object */
function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Today as YYYY-MM-DD */
function todayStr(): string {
  return toDateStr(new Date());
}

/**
 * Resolve a scheduled job's duration in integer hours (defaulting safely to 1 hr
 * when missing or zero), matching DispatchCenter's duration resolution logic.
 */
function resolveJobDurationHours(
  job: {
    duration?: number | null;
    durationHours?: number | null;
    estimatedDuration?: string | null;
  },
  estimatedDurationStr?: string | null
): number {
  const numericDuration = job.duration ?? job.durationHours;
  if (typeof numericDuration === 'number' && Number.isFinite(numericDuration) && numericDuration > 0) {
    return Math.max(1, Math.round(numericDuration));
  }

  const rawEstimated = (estimatedDurationStr ?? job.estimatedDuration ?? '').trim();
  if (rawEstimated) {
    const numericPrefix = rawEstimated.match(/^(\d+)/);
    if (numericPrefix && parseInt(numericPrefix[1], 10) <= 0) {
      return DEFAULT_DURATION_HOURS;
    }
    return parseDurationHours(rawEstimated);
  }

  return DEFAULT_DURATION_HOURS;
}

/**
 * Given a cursor Date and viewMode, return the ordered array of YYYY-MM-DD
 * strings that should appear as row headers in the calendar.
 *
 * Week View  → 7 days starting from the Monday of the week containing cursor
 * Month View → all days in the calendar month of the cursor
 */
function buildCalendarDates(cursor: Date, viewMode: 'week' | 'month'): string[] {
  if (viewMode === 'week') {
    // Snap to the Monday of the cursor's week
    const monday = new Date(cursor);
    const dow = monday.getDay(); // 0=Sun … 6=Sat
    const diff = dow === 0 ? -6 : 1 - dow; // shift so Monday=0
    monday.setDate(monday.getDate() + diff);

    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(d.getDate() + i);
      return toDateStr(d);
    });
  } else {
    // All days in the cursor's calendar month
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return Array.from({ length: daysInMonth }, (_, i) => {
      const d = new Date(year, month, i + 1);
      return toDateStr(d);
    });
  }
}

/**
 * Build the human-readable center label string.
 *
 * Week View  -> "Jul 26 - Aug 1, 2026"
 * Month View -> "July 2026"
 */
function buildLabel(cursor: Date, viewMode: 'week' | 'month'): string {
  const toUtcCalendarDate = (date: Date) =>
    new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));

  if (viewMode === 'month') {
    return new Intl.DateTimeFormat(undefined, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(toUtcCalendarDate(cursor));
  }

  // Week view: compute Monday-Sunday span
  const monday = new Date(cursor);
  const dow = monday.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  monday.setDate(monday.getDate() + diff);

  const sunday = new Date(monday);
  sunday.setDate(sunday.getDate() + 6);

  const formatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const startLabel = formatter.format(toUtcCalendarDate(monday));
  const endLabel = formatter.format(toUtcCalendarDate(sunday));

  if (monday.getFullYear() !== sunday.getFullYear()) {
    return `${startLabel}, ${monday.getFullYear()} - ${endLabel}, ${sunday.getFullYear()}`;
  }
  return `${startLabel} - ${endLabel}, ${sunday.getFullYear()}`;
}

/** Format a YYYY-MM-DD string into "Mon, Jul 9" */
function formatDateLabel(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

/** Format an integer hour into "7:00 AM" / "1:00 PM" matching Admin Dashboard */
function formatHour(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  if (normalized === 0) return '12:00 AM';
  if (normalized === 12) return '12:00 PM';
  if (normalized > 12) return `${normalized - 12}:00 PM`;
  return `${normalized}:00 AM`;
}

/** Format a job's time range & duration label (e.g., "2:00 PM - 5:00 PM (3 hrs)") */
function formatTimeRange(startHour: number, durationHours: number): string {
  const safeDuration = Math.max(1, durationHours);
  const endHour = startHour + safeDuration;
  const unit = safeDuration === 1 ? 'hr' : 'hrs';
  return `${formatHour(startHour)} - ${formatHour(endHour)} (${safeDuration} ${unit})`;
}

// ─── ScheduledJobCard Sub-component (Desktop Matrix Tile) ──────────────────────

interface ScheduledJobCardProps {
  jobId: string;
  srId: string;
  jobNumber?: string | null;
  client: string;
  service: string;
  serviceType?: string;
  service_name?: string;
  status?: string | null;
  techColor?: string;
  startHour: number;
  durationHours: number;
  laneIndex: number;
  isStacked: boolean;
  onClick: () => void;
}

function ScheduledJobCard({
  jobId,
  srId,
  jobNumber,
  client,
  service,
  serviceType,
  service_name,
  status,
  techColor,
  startHour,
  durationHours,
  laneIndex,
  isStacked,
  onClick,
}: ScheduledJobCardProps) {
  const displayService = serviceType || service_name || service;
  const formattedJobNumber = formatJobNumber({
    id: jobId,
    serviceRequestId: srId,
    jobNumber,
  });
  const clientName = client || 'Unknown';
  const normalizedStatus = normalizeJobStatus(status);
  const statusDisplayLabel = getStatusDisplayLabel(normalizedStatus);
  const isCancelled = normalizedStatus === 'Cancelled';

  // Mirror DispatchCenter horizontal grid placement using canonical clamped interval:
  // left = ((clampedStart - 7) / hours.length) * 100%
  // width = ((clampedEnd - clampedStart) / hours.length) * 100%
  const { clampedStart, clampedEnd, isOutOfGridBounds } = getClampedGridInterval(
    startHour,
    durationHours
  );
  const startOffset = clampedStart - GRID_START_HOUR;
  const spanColumns = Math.max(1, clampedEnd - clampedStart);
  const leftPercent = (startOffset / HOUR_COLUMNS.length) * 100;
  const widthPercent = (spanColumns / HOUR_COLUMNS.length) * 100;
  const timeRangeLabel = formatTimeRange(startHour, durationHours);

  return (
    <Box
      className={`${styles.techScheduledJob} ${
        isStacked ? styles.techScheduledJobStacked : ''
      } ${isCancelled ? styles.techScheduledJobCancelled : ''}`}
      sx={{
        left: `${leftPercent}%`,
        width: `${widthPercent}%`,
        ...(isStacked ? { top: `${4 + laneIndex * LANE_HEIGHT_PX}px` } : {}),
        ...(isCancelled ? {} : { backgroundColor: techColor || '#2196f3' }),
      }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={`${formattedJobNumber} [${statusDisplayLabel}] — ${timeRangeLabel}${
        isOutOfGridBounds ? ' (Outside 7 AM–7 PM grid)' : ''
      } | ${displayService ? `${displayService} | ` : ''}${clientName}`}
    >
      <Typography variant="caption" className={styles.techJobId}>
        {formattedJobNumber}
        {normalizedStatus !== 'Scheduled' ? ` · ${statusDisplayLabel}` : ''}
        {isOutOfGridBounds ? ' · Out of hours' : ''}
      </Typography>
      {displayService && (
        <Typography variant="caption" className={styles.techJobService}>
          {displayService}
        </Typography>
      )}
      <Typography variant="caption" className={styles.techJobClient}>
        {clientName}
      </Typography>
    </Box>
  );
}

// ─── Types & Main Component ───────────────────────────────────────────────────

type ViewMode = 'week' | 'month';

type JobItemData = {
  jobId: string;
  srId: string;
  jobNumber: string | null;
  techId: string;
  client: string;
  service: string;
  serviceType: string;
  service_name: string;
  status: string;
  techColor: string;
  startHour: number;
  durationHours: number;
};

type PositionedJobItem = JobItemData & {
  laneIndex: number;
};

type DayTimelineLayout = {
  jobs: PositionedJobItem[];
  laneCount: number;
};

export default function TechDashboard() {
  const routerNavigate = useNavigate();

  const { role, groups, userEmail, userSub, isLoading: roleLoading } = useUserRole();
  const { serviceRequests, loading: srLoading } = useServiceRequests();
  const { scheduledJobs, loading: jobsLoading } = useScheduledJobs();
  const { technicians, loading: techLoading } = useTechnicians();

  const [accessError, setAccessError] = useState<string | null>(null);

  const isAdminOrDispatcher = useMemo(
    () =>
      role === 'Admin' ||
      groups.some((g) => {
        const lower = g.trim().toLowerCase();
        return lower === 'admin' || lower === 'dispatcher' || lower === 'dispatch';
      }),
    [role, groups]
  );

  // Resolve the signed-in user's technician record from the auth session
  const resolvedTechnician = useMemo(() => {
    if (isAdminOrDispatcher) return null;
    const normalizedEmail = userEmail?.trim().toLowerCase() || '';
    return (
      technicians.find((t) => {
        const cognitoSub = (t as { cognitoSub?: string | null }).cognitoSub;
        if (userSub && (t.id === userSub || cognitoSub === userSub)) return true;
        if (normalizedEmail && t.email && t.email.trim().toLowerCase() === normalizedEmail) {
          return true;
        }
        return false;
      }) || null
    );
  }, [isAdminOrDispatcher, technicians, userEmail, userSub]);

  const isTechnicianUnresolved =
    !isAdminOrDispatcher && !roleLoading && !techLoading && !resolvedTechnician;

  const scopedTechnicians = useMemo(() => {
    if (isAdminOrDispatcher) return technicians;
    return resolvedTechnician ? [resolvedTechnician] : [];
  }, [isAdminOrDispatcher, technicians, resolvedTechnician]);

  const scopedScheduledJobs = useMemo(() => {
    if (isAdminOrDispatcher) return scheduledJobs;
    if (!resolvedTechnician?.id) return [];
    return scheduledJobs.filter((job) => job.techId === resolvedTechnician.id);
  }, [isAdminOrDispatcher, scheduledJobs, resolvedTechnician]);

  // ── Navigation state ──────────────────────────────────────────────────────
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());
  const [viewMode, setViewMode] = useState<ViewMode>('week');

  // ── Step backward / forward ───────────────────────────────────────────────
  const navigate = (direction: 'prev' | 'next') => {
    setCurrentDate((prev) => {
      const d = new Date(prev);
      if (viewMode === 'week') {
        d.setDate(d.getDate() + (direction === 'next' ? 7 : -7));
      } else {
        const targetMonth = d.getMonth() + (direction === 'next' ? 1 : -1);
        d.setDate(1);
        d.setMonth(targetMonth);
      }
      return d;
    });
  };

  // ── Derived calendar dates (rows / list items) ────────────────────────────
  const calendarDates = useMemo(
    () => buildCalendarDates(currentDate, viewMode),
    [currentDate, viewMode]
  );

  // ── Center label ──────────────────────────────────────────────────────────
  const centerLabel = useMemo(
    () => buildLabel(currentDate, viewMode),
    [currentDate, viewMode]
  );

  // ── Today string (for row/card highlighting) ──────────────────────────────
  const today = todayStr();

  // ── Chronologically Grouped Jobs by Date (for mobile feed & matrix layout) ─
  const jobsByDate = useMemo(() => {
    const map: Record<string, JobItemData[]> = {};
    const dateSet = new Set<string>(calendarDates);
    calendarDates.forEach((date) => {
      map[date] = [];
    });

    const serviceRequestById = new Map<string, (typeof serviceRequests)[number]>();
    const serviceRequestByJobNumber = new Map<string, (typeof serviceRequests)[number]>();
    serviceRequests.forEach((sr) => {
      if (sr.id) {
        serviceRequestById.set(sr.id, sr);
      }
      const srJobNum = (sr as { jobNumber?: string | null }).jobNumber;
      if (srJobNum) {
        serviceRequestByJobNumber.set(srJobNum, sr);
      }
    });

    const technicianById = new Map<string, (typeof scopedTechnicians)[number]>();
    scopedTechnicians.forEach((t) => {
      if (t.id) {
        technicianById.set(t.id, t);
      }
    });

    scopedScheduledJobs.forEach((job) => {
      const date = job.scheduledDate;
      const hour = job.startHour;
      if (!date || hour == null) return;
      if (!dateSet.has(date)) return;

      const jobNum = (job as { jobNumber?: string | null }).jobNumber;
      const sr =
        (job.serviceRequestId ? serviceRequestById.get(job.serviceRequestId) : undefined) ??
        (jobNum ? serviceRequestByJobNumber.get(jobNum) : undefined);
      const tech = job.techId ? technicianById.get(job.techId) : undefined;
      const cardColor = tech?.color || '#2196f3';

      if (!map[date]) {
        map[date] = [];
      }

      const serviceName =
        sr?.service ||
        (job as unknown as { serviceType?: string; service?: string }).serviceType ||
        (job as unknown as { service?: string }).service ||
        'Service';

      const durationHours = resolveJobDurationHours(
        job as unknown as {
          duration?: number | null;
          durationHours?: number | null;
          estimatedDuration?: string | null;
        },
        sr?.estimatedDuration
      );

      const persistedJobNumber =
        (sr as { jobNumber?: string | null } | undefined)?.jobNumber ||
        (job as { jobNumber?: string | null }).jobNumber ||
        null;
      const resolvedStatus =
        (sr?.status as string) === 'Cancelled'
          ? 'Cancelled'
          : job.status || sr?.status || 'Scheduled';

      map[date].push({
        jobId: job.id || '',
        srId: job.serviceRequestId || job.id || '',
        jobNumber: persistedJobNumber,
        techId: job.techId || '',
        client: sr?.client || 'Unknown',
        service: serviceName,
        serviceType: serviceName,
        service_name: serviceName,
        status: resolvedStatus,
        techColor: cardColor,
        startHour: hour,
        durationHours,
      });
    });

    // Sort each day's jobs chronologically by startHour (then longer duration first)
    Object.keys(map).forEach((date) => {
      map[date].sort((a, b) => a.startHour - b.startHour || b.durationHours - a.durationHours);
    });

    return map;
  }, [scopedScheduledJobs, serviceRequests, scopedTechnicians, calendarDates]);

  // ── Desktop matrix lane assignment per date (prevents overlapping card collisions) ──
  const timelineLayoutsByDate = useMemo(() => {
    const layouts: Record<string, DayTimelineLayout> = {};

    Object.entries(jobsByDate).forEach(([date, jobs]) => {
      const laneEndHours: number[] = [];
      const positionedJobs: PositionedJobItem[] = jobs.map((job) => {
        const { clampedStart, clampedEnd } = getClampedGridInterval(
          job.startHour,
          job.durationHours
        );
        let assignedLane = laneEndHours.findIndex((endHour) => endHour <= clampedStart);
        if (assignedLane === -1) {
          assignedLane = laneEndHours.length;
          laneEndHours.push(clampedEnd);
        } else {
          laneEndHours[assignedLane] = clampedEnd;
        }
        return { ...job, laneIndex: assignedLane };
      });

      layouts[date] = {
        jobs: positionedJobs,
        laneCount: Math.max(1, laneEndHours.length),
      };
    });

    return layouts;
  }, [jobsByDate]);

  // ── Navigate to FieldExecution with context ───────────────────────────────
  const handleChipClick = (jobId: string, srId: string, techId?: string) => {
    if (!isAdminOrDispatcher) {
      if (!resolvedTechnician?.id || techId !== resolvedTechnician.id) {
        setAccessError('Access denied: You can only open jobs assigned to your technician account.');
        return;
      }
      const ownsJob = scopedScheduledJobs.some(
        (j) => (j.id === jobId || j.serviceRequestId === srId) && j.techId === resolvedTechnician.id
      );
      if (!ownsJob) {
        setAccessError('Access denied: This job is not assigned to your technician account.');
        return;
      }
    }
    setAccessError(null);
    sessionStorage.setItem('previousView', 'TECH_DASHBOARD');
    sessionStorage.setItem('selectedJobId', jobId);
    sessionStorage.setItem('selectedSrId', srId);
    routerNavigate(`/technician?jobId=${encodeURIComponent(jobId)}&srId=${encodeURIComponent(srId)}`);
  };

  const isLoading = srLoading || jobsLoading || roleLoading || techLoading;

  return (
    <AppLayout
      title="Technician Schedule"
      subtitle="Live Calendar & Assigned Job Execution"
      activePage="tech-dashboard"
      showBackButton={false}
      fullWidth
    >
      <Box
        className={styles.techDashboardRoot}
        sx={{
          flex: '1 1 auto',
          minHeight: 0,
          width: '100%',
          maxWidth: '100vw',
          p: { xs: 1, sm: 1.5 },
          boxSizing: 'border-box',
        }}
      >
        <Box className={styles.techDashboardPanel} sx={{ flex: '1 1 auto', minHeight: 0, width: '100%' }}>
          {/* ════════════════════════════════════════════════════════════════════
              CALENDAR SUB-HEADER (Title, Stats & Period Navigation Controls)
          ════════════════════════════════════════════════════════════════════ */}
          <Box className={styles.techDashboardHeader} sx={{ width: '100%' }}>
            {/* Calendar Controls & Navigation Row */}
            <Box
              className={styles.techDashboardNavRow}
              sx={{
                display: 'flex',
                flexDirection: { xs: 'column', md: 'row' },
                gap: { xs: 1.5, md: 1 },
                alignItems: { xs: 'stretch', md: 'center' },
                justifyContent: { xs: 'flex-start', md: 'space-between' },
                width: '100%',
                margin: '0 0 8px',
                padding: '0 0 8px',
              }}
            >
              {/* Title & Stats */}
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  flexWrap: 'wrap',
                }}
              >
                <Typography variant="h5" className={styles.techDashboardCenterTitle}>
                  Technician Calendar
                </Typography>
                <Chip
                  label={centerLabel}
                  color="primary"
                  variant="outlined"
                  size="small"
                  className={styles.techDashboardDateChip}
                />
                <Chip
                  label={`${scopedScheduledJobs.length} Jobs Scheduled`}
                  size="small"
                  className={styles.techDashboardJobsChip}
                />
              </Box>

              {/* Period Navigation Controls */}
              <Box
                className={styles.techDashboardControls}
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  flexWrap: { xs: 'wrap', sm: 'nowrap' },
                  justifyContent: { xs: 'space-between', md: 'flex-end' },
                  width: { xs: '100%', md: 'auto' },
                }}
              >
                <Tooltip title="Previous Period" arrow>
                  <IconButton
                    size="small"
                    onClick={() => navigate('prev')}
                    className={styles.techDashboardArrowBtn}
                    aria-label="Previous period"
                  >
                    <ChevronLeftIcon />
                  </IconButton>
                </Tooltip>

                <Box
                  className={styles.techDashboardPeriodPill}
                  sx={{
                    flex: { xs: 1, sm: 'initial' },
                    minWidth: { xs: 0, sm: 140 },
                    textAlign: 'center',
                  }}
                >
                  {centerLabel}
                </Box>

                <Tooltip title="Next Period" arrow>
                  <IconButton
                    size="small"
                    onClick={() => navigate('next')}
                    className={styles.techDashboardArrowBtn}
                    aria-label="Next period"
                  >
                    <ChevronRightIcon />
                  </IconButton>
                </Tooltip>

                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<TodayIcon className={styles.techDashboardNavIcon} />}
                  onClick={() => setCurrentDate(new Date())}
                  className={styles.techDashboardCompactButton}
                >
                  Today
                </Button>

                <Select
                  value={viewMode}
                  size="small"
                  onChange={(e) => setViewMode(e.target.value as ViewMode)}
                  className={styles.techDashboardViewSelect}
                >
                  <MenuItem value="week" sx={{ fontSize: '0.74rem', fontWeight: 600 }}>
                    Week View
                  </MenuItem>
                  <MenuItem value="month" sx={{ fontSize: '0.74rem', fontWeight: 600 }}>
                    Month View
                  </MenuItem>
                </Select>
              </Box>
            </Box>

            <Typography variant="body2" className={styles.techDashboardSubtitle}>
              Interactive multi-day chronological technician schedule & task overview
            </Typography>
          </Box>

          {/* ════════════════════════════════════════════════════════════════════
              MAIN CONTENT AREA: CONDITIONAL DESKTOP MATRIX / MOBILE FEED
          ════════════════════════════════════════════════════════════════════ */}
          {isLoading ? (
            <Box className={styles.techDashboardLoadingBox}>
              <CircularProgress size={40} />
              <Typography className={styles.techDashboardLoadingText}>
                Loading schedule data…
              </Typography>
            </Box>
          ) : isTechnicianUnresolved ? (
            <Box className={styles.techDashboardLoadingBox}>
              <Alert severity="warning">
                No technician profile is linked to your signed-in account ({userEmail || 'unknown user'}). Please contact an administrator to link your technician record.
              </Alert>
            </Box>
          ) : (
            <Box sx={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', width: '100%' }}>
              {accessError && (
                <Alert severity="error" onClose={() => setAccessError(null)}>
                  {accessError}
                </Alert>
              )}
              {/* ───────────────────────────────────────────────────────────────
                  1. DESKTOP & TABLET VIEW (lg:block / >= 1024px)
                  Horizontal timeline grid matrix with multi-hour spanning
              ─────────────────────────────────────────────────────────────── */}
              <Box
                className={styles.techDashboardDesktopView}
                sx={{
                  display: { xs: 'none', lg: 'block' },
                  width: '100%',
                }}
              >
                <Box className={styles.techDashboardGridScroll}>
                  <Box className={styles.techDashboardGridInner}>
                    {/* ── Time Header Row (Sticky Horizontal Hourly Headers) ── */}
                    <Box className={styles.techDashboardTimeHeaderRow}>
                      <Box className={styles.techDashboardSpacer}>
                        {viewMode === 'week' ? 'Week Day' : 'Day'}
                      </Box>
                      {HOUR_COLUMNS.map((hour) => (
                        <Box key={hour} className={styles.techDashboardTimeHeaderCell}>
                          {formatHour(hour)}
                        </Box>
                      ))}
                    </Box>

                    {/* ── Date Rows ── */}
                    {calendarDates.map((dateStr) => {
                      const isCurrentDay = dateStr === today;
                      const dayLayout = timelineLayoutsByDate[dateStr] || {
                        jobs: [],
                        laneCount: 1,
                      };
                      const isStacked = dayLayout.laneCount > 1;

                      return (
                        <Box
                          key={dateStr}
                          className={`${styles.techDashboardRow} ${
                            isCurrentDay ? styles.techDashboardRowToday : ''
                          }`}
                        >
                          {/* Row Date Label */}
                          <Box
                            className={`${styles.techDashboardRowLabel} ${
                              isCurrentDay ? styles.techDashboardRowLabelToday : ''
                            }`}
                          >
                            <Typography
                              className={`${styles.techDashboardDateText} ${
                                isCurrentDay ? styles.techDashboardDateTextToday : ''
                              }`}
                            >
                              {formatDateLabel(dateStr)}
                            </Typography>
                            {isCurrentDay && (
                              <span className={styles.techDashboardTodayBadge}>
                                Today
                              </span>
                            )}
                          </Box>

                          {/* Time Slots Background + Duration-Spanning Job Overlay */}
                          <Box
                            className={styles.techDashboardTimeSlots}
                            sx={
                              isStacked
                                ? { minHeight: `${dayLayout.laneCount * LANE_HEIGHT_PX + 4}px` }
                                : undefined
                            }
                          >
                            {HOUR_COLUMNS.map((hour) => (
                              <Box
                                key={hour}
                                className={`${styles.techDashboardTimeSlot} ${
                                  isCurrentDay ? styles.techDashboardTimeSlotToday : ''
                                }`}
                              />
                            ))}

                            {dayLayout.jobs.map((chip) => (
                              <ScheduledJobCard
                                key={chip.jobId}
                                jobId={chip.jobId}
                                srId={chip.srId}
                                jobNumber={chip.jobNumber}
                                client={chip.client}
                                service={chip.service}
                                serviceType={chip.serviceType}
                                service_name={chip.service_name}
                                status={chip.status}
                                techColor={chip.techColor}
                                startHour={chip.startHour}
                                durationHours={chip.durationHours}
                                laneIndex={chip.laneIndex}
                                isStacked={isStacked}
                                onClick={() => handleChipClick(chip.jobId, chip.srId, chip.techId)}
                              />
                            ))}
                          </Box>
                        </Box>
                      );
                    })}
                  </Box>
                </Box>
              </Box>

              {/* ───────────────────────────────────────────────────────────────
                  2. MOBILE & SMALL BREAKPOINT FEED (max-width: 1023px / lg:hidden)
                  Sleek, chronological vertical-scrolling feed list layout
              ─────────────────────────────────────────────────────────────── */}
              <Box
                className={styles.techDashboardMobileFeed}
                sx={{
                  display: { xs: 'flex', lg: 'none' },
                  flexDirection: 'column',
                  width: '100%',
                }}
              >
                {calendarDates.map((dateStr) => {
                  const isCurrentDay = dateStr === today;
                  const dayJobs = jobsByDate[dateStr] || [];

                  return (
                    <Box
                      key={dateStr}
                      className={`${styles.mobileDaySection} ${
                        isCurrentDay ? styles.mobileDaySectionToday : ''
                      }`}
                    >
                      {/* Full-width Daily Row Header Strip */}
                      <Box
                        className={`${styles.mobileDayHeader} ${
                          isCurrentDay ? styles.mobileDayHeaderToday : ''
                        }`}
                      >
                        <Box className={styles.mobileDayTitleGroup}>
                          <Typography className={styles.mobileDayText}>
                            {formatDateLabel(dateStr)}
                          </Typography>
                          {isCurrentDay && (
                            <span className={styles.techDashboardTodayBadge}>
                              Today
                            </span>
                          )}
                        </Box>
                        <Typography className={styles.mobileDayJobCount}>
                          {dayJobs.length} {dayJobs.length === 1 ? 'Job' : 'Jobs'}
                        </Typography>
                      </Box>

                      {/* Stacked Task Cards */}
                      <Box className={styles.mobileTasksList}>
                        {dayJobs.length === 0 ? (
                          <Box className={styles.mobileEmptyDay}>
                            <Typography className={styles.mobileEmptyText}>
                              No jobs scheduled for this date
                            </Typography>
                          </Box>
                        ) : (
                          dayJobs.map((job) => {
                            const normalizedMobileStatus = normalizeJobStatus(job.status);
                            const mobileStatusLabel = getStatusDisplayLabel(normalizedMobileStatus);
                            const isMobileCancelled = normalizedMobileStatus === 'Cancelled';
                            return (
                            <Box
                              key={job.jobId}
                              className={styles.mobileTaskCard}
                              sx={{
                                borderLeft: `4px solid ${isMobileCancelled ? '#64748b' : job.techColor || '#2196f3'}`,
                                opacity: isMobileCancelled ? 0.72 : 1,
                              }}
                              onClick={() => handleChipClick(job.jobId, job.srId, job.techId)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  handleChipClick(job.jobId, job.srId, job.techId);
                                }
                              }}
                            >
                              <Box className={styles.mobileTaskHeader}>
                                <Box className={styles.mobileTaskMainInfo}>
                                  <Typography className={styles.mobileTaskJobId}>
                                    {formatJobNumber({
                                      id: job.jobId,
                                      serviceRequestId: job.srId,
                                      jobNumber: job.jobNumber,
                                    })}
                                  </Typography>
                                  <Chip
                                    label={mobileStatusLabel}
                                    size="small"
                                    color={
                                      normalizedMobileStatus === 'Completed'
                                        ? 'success'
                                        : normalizedMobileStatus === 'InProgress'
                                        ? 'warning'
                                        : normalizedMobileStatus === 'Cancelled'
                                        ? 'error'
                                        : 'primary'
                                    }
                                    variant="outlined"
                                    sx={{ height: 20, fontSize: '0.64rem', fontWeight: 700 }}
                                  />
                                  {(job.serviceType || job.service) && (
                                    <span className={styles.mobileTaskServiceBadge}>
                                      {job.serviceType || job.service}
                                    </span>
                                  )}
                                  <Typography className={styles.mobileTaskClient}>
                                    • {job.client || 'Unknown Client'}
                                  </Typography>
                                </Box>
                                <Box className={styles.mobileTimePill}>
                                  ⏱️ {formatTimeRange(job.startHour, job.durationHours)}
                                  {getClampedGridInterval(job.startHour, job.durationHours).isOutOfGridBounds
                                    ? ' · Out of hours'
                                    : ''}
                                </Box>
                              </Box>
                              {(job.serviceType || job.service) && (
                                <Typography className={styles.mobileTaskService}>
                                  {job.serviceType || job.service}
                                </Typography>
                              )}
                            </Box>
                          );
                          })
                        )}
                      </Box>
                    </Box>
                  );
                })}
              </Box>

              {/* ───────────────────────────────────────────────────────────────
                  3. QUICK GUIDE FOOTER (Responsive collapsing text column)
              ─────────────────────────────────────────────────────────────── */}
              <Box
                sx={{
                  px: { xs: 1.5, lg: 2 },
                  pb: 2,
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              >
                <Box
                  className={styles.techDashboardGuide}
                  sx={{
                    display: 'flex',
                    flexDirection: { xs: 'column', sm: 'row' },
                    alignItems: { xs: 'flex-start', sm: 'center' },
                    gap: { xs: 1, sm: 2 },
                    width: '100%',
                    boxSizing: 'border-box',
                  }}
                >
                  <Typography className={styles.techDashboardGuideTitle}>
                    <InfoOutlinedIcon fontSize="small" /> Quick Guide
                  </Typography>
                  <Typography className={styles.techDashboardGuideCopy}>
                    • Tap any job card to open the technician execution checklist.
                  </Typography>
                  <Typography className={styles.techDashboardGuideCopy}>
                    • Highlighted card/row represents Today. Use top controls to navigate dates.
                  </Typography>
                  <Typography className={styles.techDashboardGuideCopy}>
                    • Switch between <strong>Week View</strong> and <strong>Month View</strong> using the selector.
                  </Typography>
                  {scopedScheduledJobs.length === 0 && (
                    <Typography className={styles.techDashboardGuideWarn}>
                      ⚠️ No jobs scheduled yet — assign requests from the Admin Dispatch Center onto the timeline.
                    </Typography>
                  )}
                </Box>
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    </AppLayout>
  );
}
