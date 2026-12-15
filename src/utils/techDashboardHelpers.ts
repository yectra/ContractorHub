import { parseDurationHours } from './jobHelpers.ts';

/** Time columns: 7 AM -> 7 PM (13 one-hour slots, matching Admin Dashboard) */
export const HOUR_COLUMNS = Array.from({ length: 13 }, (_, i) => i + 7);
export const GRID_START_HOUR = HOUR_COLUMNS[0];
export const GRID_END_HOUR = GRID_START_HOUR + HOUR_COLUMNS.length;
export const DEFAULT_DURATION_HOURS = 1;

export type CalendarViewMode = 'week' | 'month';

export type ClampedGridInterval = {
  clampedStart: number;
  clampedEnd: number;
  isPartiallyOutOfGrid: boolean;
  isFullyOutOfGrid: boolean;
  isOutOfGridBounds: boolean;
};

/** Return a local YYYY-MM-DD string for a given Date object */
export function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Today as YYYY-MM-DD */
export function todayStr(): string {
  return toDateStr(new Date());
}

/**
 * Given a cursor Date and viewMode, return the ordered array of YYYY-MM-DD
 * strings that should appear as row headers in the calendar.
 *
 * Week View  -> 7 days starting from the Monday of the week containing cursor
 * Month View -> all days in the calendar month of the cursor
 */
export function buildCalendarDates(cursor: Date, viewMode: CalendarViewMode): string[] {
  if (viewMode === 'week') {
    const monday = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate());
    const dow = monday.getDay(); // 0=Sun ... 6=Sat
    const diff = dow === 0 ? -6 : 1 - dow;
    monday.setDate(monday.getDate() + diff);

    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      return toDateStr(d);
    });
  }

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return Array.from({ length: daysInMonth }, (_, i) => toDateStr(new Date(year, month, i + 1)));
}

/**
 * Resolve a scheduled job's duration in integer hours (defaulting safely to 1 hr
 * when missing or zero).
 */
export function resolveJobDurationHours(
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
 * Compute the canonical [clampedStart, clampedEnd] interval within the visible
 * 7 AM - 7 PM grid (columns 7..19, spanning [7, 20]) so card geometry and
 * lane collision packing always use identical bounds.
 */
export function getClampedGridInterval(
  startHour: number,
  durationHours: number
): ClampedGridInterval {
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

/** Format hour integer into concise AM/PM label (e.g., 7 -> "7:00 AM", 13 -> "1:00 PM") */
export function formatHour(hour: number): string {
  const normalized = ((Math.floor(hour) % 24) + 24) % 24;
  if (normalized === 0) return '12:00 AM';
  if (normalized === 12) return '12:00 PM';
  return normalized > 12 ? `${normalized - 12}:00 PM` : `${normalized}:00 AM`;
}

/** Format a job's time range & duration label (e.g., "2:00 PM - 5:00 PM (3 hrs)") */
export function formatTimeRange(startHour: number, durationHours: number): string {
  const safeDuration = Math.max(1, durationHours);
  const endHour = startHour + safeDuration;
  const unit = safeDuration === 1 ? 'hr' : 'hrs';
  return `${formatHour(startHour)} - ${formatHour(endHour)} (${safeDuration} ${unit})`;
}

/**
 * Assign non-overlapping horizontal lanes for a day's jobs using the canonical
 * clamped grid interval [clampedStart, clampedEnd].
 */
export function assignTimelineLanes<T extends { startHour: number; durationHours: number }>(
  jobs: T[]
): { jobs: Array<T & { laneIndex: number }>; laneCount: number } {
  const laneEndHours: number[] = [];
  const positionedJobs = jobs.map((job) => {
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

  return {
    jobs: positionedJobs,
    laneCount: Math.max(1, laneEndHours.length),
  };
}
