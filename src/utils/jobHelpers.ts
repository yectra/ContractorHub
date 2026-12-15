/**
 * Job & Scheduling Helper Utilities
 * Provides consistent date, hour, duration parsing and status mappings
 * between Client CRM records and the Dispatch Dashboard timeline.
 */
import { CHECKLIST_STEP_MAX_LENGTH, stripInvisibleChars } from './validation.ts';

/**
 * Returns today's date formatted as YYYY-MM-DD
 */
export function getTodayString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Parses a request time string (e.g., "08:00 AM", "10:30 AM", "01:00 PM")
 * into a timeline start hour (integer between 7 and 18 for standard 7am-7pm schedule grid).
 */
export function parseStartHour(requestTime?: string): number {
  if (!requestTime) return 8; // Default 8 AM

  const clean = requestTime.trim().toUpperCase();

  // Handle explicit known dropdown values
  if (clean.includes('07:') || clean === '7:00 AM' || clean === '07:00 AM') return 7;
  if (clean.includes('08:') || clean === '8:00 AM' || clean === '08:00 AM') return 8;
  if (clean.includes('09:') || clean === '9:00 AM' || clean === '09:00 AM') return 9;
  if (clean.includes('10:') || clean === '10:00 AM' || clean === '10:30 AM') return 10;
  if (clean.includes('11:') || clean === '11:00 AM' || clean === '11:30 AM') return 11;
  if (clean.includes('12:') || clean === '12:00 PM' || clean === '12:30 PM') return 12;
  if (clean.includes('01:') || clean === '1:00 PM' || clean === '01:00 PM') return 13;
  if (clean.includes('02:') || clean === '2:00 PM' || clean === '02:00 PM') return 14;
  if (clean.includes('03:') || clean === '3:00 PM' || clean === '03:00 PM') return 15;
  if (clean.includes('04:') || clean === '4:00 PM' || clean === '04:00 PM') return 16;
  if (clean.includes('05:') || clean === '5:00 PM' || clean === '05:00 PM') return 17;
  if (clean.includes('06:') || clean === '6:00 PM' || clean === '06:00 PM') return 18;

  // General 12-hour or 24-hour time regex parser
  const match12 = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (match12) {
    let hour = parseInt(match12[1], 10);
    const meridian = match12[3]?.toUpperCase();

    if (meridian === 'PM' && hour < 12) {
      hour += 12;
    } else if (meridian === 'AM' && hour === 12) {
      hour = 0;
    }

    // Clamp within 7 to 18 grid bounds
    return Math.max(7, Math.min(18, hour));
  }

  return 8;
}

/**
 * Parses an estimated duration string (e.g., "1 hour", "2 hours", "3 hours", "Full Day")
 * into a timeline duration number (in hours).
 */
export function parseDurationHours(durationStr?: string): number {
  if (!durationStr) return 2; // Default 2 hours

  const clean = durationStr.trim().toLowerCase();

  if (clean.includes('full day') || clean.includes('all day') || clean.includes('8 hour')) {
    return 8;
  }

  const match = clean.match(/^(\d+)/);
  if (match) {
    const hours = parseInt(match[1], 10);
    return Math.max(1, Math.min(10, hours));
  }

  return 2;
}

/**
 * Maps a ServiceRequest execution status to a ScheduledJob status enum
 */
export function mapServiceStatusToJobStatus(
  status?: string
): 'Scheduled' | 'InProgress' | 'Completed' | 'Cancelled' {
  switch (status) {
    case 'InProgress':
      return 'InProgress';
    case 'Completed':
      return 'Completed';
    case 'Cancelled':
      return 'Cancelled';
    case 'Assigned':
    default:
      return 'Scheduled';
  }
}

/**
 * Formats an ISO date string, Date object, or YYYY-MM-DD date string
 * into a clean, human-readable format (e.g. "Oct 05, 2026").
 * Returns fallback if date is missing or invalid.
 */
export function formatDisplayDate(
  dateInput?: string | number | Date | null,
  fallback = 'Not Scheduled'
): string {
  if (!dateInput) return fallback;

  try {
    const str = String(dateInput).trim();
    if (!str || str.toLowerCase() === 'undefined' || str.toLowerCase() === 'null') {
      return fallback;
    }

    // If it's a YYYY-MM-DD date string without time, append T00:00:00 to prevent timezone offsets from shifting the day
    const date =
      str.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(str)
        ? new Date(`${str}T00:00:00`)
        : new Date(str);

    if (isNaN(date.getTime())) return fallback;

    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    });
  } catch {
    return fallback;
  }
}

/**
 * Parses a request time string (e.g. "08:00 AM", "10:30 AM", "01:00 PM")
 * into total minutes from midnight (0 to 1439).
 */
export function parseTimeToMinutes(requestTime?: string): number {
  if (!requestTime) return 8 * 60; // Default 8:00 AM

  const clean = requestTime.trim().toUpperCase();
  const match = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (match) {
    let hour = parseInt(match[1], 10);
    const minute = match[2] ? parseInt(match[2], 10) : 0;
    const meridian = match[3]?.toUpperCase();

    if (meridian === 'PM' && hour < 12) {
      hour += 12;
    } else if (meridian === 'AM' && hour === 12) {
      hour = 0;
    }
    return hour * 60 + minute;
  }

  return parseStartHour(requestTime) * 60;
}

/**
 * Formats a decimal or integer hour into 12-hour format string (e.g. 8 -> "08:00 AM", 13.5 -> "01:30 PM").
 */
export function formatHourToString(hour: number): string {
  const wholeHour = Math.floor(hour);
  const minutes = Math.round((hour - wholeHour) * 60);
  const minuteStr = String(minutes).padStart(2, '0');

  const period = wholeHour >= 12 ? 'PM' : 'AM';
  let displayHour = wholeHour % 12;
  if (displayHour === 0) displayHour = 12;

  const hourStr = String(displayHour).padStart(2, '0');
  return `${hourStr}:${minuteStr} ${period}`;
}

/**
 * Formats start and end hours into a clean time slot string (e.g. "08:00 AM - 10:00 AM").
 */
export function formatTimeSlot(startHour: number, endHour: number): string {
  return `${formatHourToString(startHour)} - ${formatHourToString(endHour)}`;
}

/**
 * Checks if a scheduled date and time is in the past relative to the current local date/time.
 * @param dateStr Date formatted as YYYY-MM-DD
 * @param timeOrHour Either an hour number (e.g. 8, 14) or a time string (e.g. "08:00 AM", "01:00 PM")
 */
export function isPastDateTime(dateStr?: string, timeOrHour?: string | number): boolean {
  if (!dateStr) return false;
  const todayStr = getTodayString();
  if (dateStr < todayStr) return true;
  if (dateStr > todayStr) return false;

  const now = new Date();
  if (typeof timeOrHour === 'number') {
    return timeOrHour < now.getHours();
  }
  if (typeof timeOrHour === 'string' && timeOrHour.trim()) {
    const jobMinutes = parseTimeToMinutes(timeOrHour);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    return jobMinutes < nowMinutes;
  }
  return false;
}

export interface OverlapCheckParams {
  targetStart: number;
  targetDuration?: number | null;
  existingStart: number;
  existingDuration?: number | null;
}

/**
 * Evaluates whether two scheduling intervals overlap [targetStart, targetEnd] and [existingStart, existingEnd].
 * Handles zero-duration / point-in-time jobs safely.
 */
export function checkIntervalOverlap({
  targetStart,
  targetDuration = 2,
  existingStart,
  existingDuration = 2,
}: OverlapCheckParams): boolean {
  const safeTargetStart = targetStart;
  const safeTargetDuration = Math.max(0, targetDuration ?? 1);
  const safeTargetEnd = safeTargetDuration === 0 ? safeTargetStart : safeTargetStart + safeTargetDuration;

  const safeExistingStart = existingStart;
  const safeExistingDuration = Math.max(0, existingDuration ?? 1);
  const safeExistingEnd = safeExistingDuration === 0 ? safeExistingStart : safeExistingStart + safeExistingDuration;

  if (safeTargetDuration === 0 && safeExistingDuration === 0) {
    return safeTargetStart === safeExistingStart;
  }
  if (safeTargetDuration === 0) {
    return safeTargetStart >= safeExistingStart && safeTargetStart < safeExistingEnd;
  }
  if (safeExistingDuration === 0) {
    return safeExistingStart >= safeTargetStart && safeExistingStart < safeTargetEnd;
  }
  return safeTargetStart < safeExistingEnd && safeTargetEnd > safeExistingStart;
}

export interface ScheduledJobLike {
  id?: string | null;
  techId?: string | null;
  serviceRequestId?: string | null;
  scheduledDate?: string | null;
  startHour?: number | null;
  duration?: number | null;
  status?: string | null;
  notes?: string | null;
}

export interface ConflictCheckInput {
  techId: string;
  scheduledDate: string;
  startHour: number;
  duration?: number | null;
  excludeJobId?: string | null;
  excludeServiceRequestId?: string | null;
  scheduledJobs: ScheduledJobLike[];
}

export interface ConflictResult {
  hasConflict: boolean;
  conflictingJob?: ScheduledJobLike;
  conflictingStart?: number;
  conflictingEnd?: number;
  formattedSlot?: string;
}

/**
 * Scans scheduled jobs for a specific technician on a given date to identify any overlapping booking.
 */
export function findTechnicianConflict(input: ConflictCheckInput): ConflictResult {
  if (!input.techId || !input.scheduledDate) {
    return { hasConflict: false };
  }

  const conflictingJob = input.scheduledJobs.find((job) => {
    if (!job.techId || String(job.techId) !== String(input.techId)) return false;

    const jobDate = job.scheduledDate || getTodayString();
    if (jobDate !== input.scheduledDate) return false;

    if (job.status === 'Cancelled') return false;

    // Self-exclusion checks
    if (input.excludeJobId) {
      if (job.id === input.excludeJobId || job.serviceRequestId === input.excludeJobId) return false;
    }
    if (input.excludeServiceRequestId) {
      if (job.serviceRequestId === input.excludeServiceRequestId || job.id === input.excludeServiceRequestId) return false;
    }

    const existingStart = job.startHour ?? 8;
    const existingDuration = job.duration ?? 2;

    return checkIntervalOverlap({
      targetStart: input.startHour,
      targetDuration: input.duration,
      existingStart,
      existingDuration,
    });
  });

  if (conflictingJob) {
    const start = conflictingJob.startHour ?? 8;
    const duration = conflictingJob.duration ?? 2;
    const end = start + Math.max(0, duration);
    return {
      hasConflict: true,
      conflictingJob,
      conflictingStart: start,
      conflictingEnd: end,
      formattedSlot: formatTimeSlot(start, end),
    };
  }

  return { hasConflict: false };
}

/**
 * Returns the minimum selectable calendar date (YYYY-MM-DD) going `monthsBack` months
 * into the past from the reference date (defaults to today), clamping day-of-month
 * safely for shorter target months (e.g., May 31 -> Feb 28/29).
 */
export function getCalendarMinDateString(
  monthsBack = 3,
  referenceDate: Date = new Date()
): string {
  const year = referenceDate.getFullYear();
  const month = referenceDate.getMonth();
  const day = referenceDate.getDate();

  const targetMonthStart = new Date(year, month - monthsBack, 1);
  const targetYear = targetMonthStart.getFullYear();
  const targetMonth = targetMonthStart.getMonth();
  const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(day, daysInTargetMonth);

  const yyyy = targetYear;
  const mm = String(targetMonth + 1).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Checks whether a YYYY-MM-DD date string is within the allowed calendar range
 * (from `monthsBack` months ago through any future date).
 */
export function isDateWithinCalendarRange(
  dateStr: string,
  monthsBack = 3,
  referenceDate: Date = new Date()
): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const minDate = getCalendarMinDateString(monthsBack, referenceDate);
  return dateStr >= minDate;
}

export interface NormalizedChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface RequestScheduleResolution {
  originalDate: string | null;
  effectiveOriginalDate: string;
  originalRequestTime: string;
  originalStartHour: number;
  duration: number;
  estimatedDuration: string;
  hasScheduleMismatch: boolean;
}

/**
 * Resolves a ServiceRequest's canonical schedule fields (date, time, startHour, duration)
 * and detects whether a target drop slot differs from the originally requested schedule.
 */
export function resolveRequestSchedule(
  request: {
    scheduledDate?: string | null;
    requestTime?: string | null;
    estimatedDuration?: string | null;
  },
  existingJob?: {
    scheduledDate?: string | null;
    startHour?: number | null;
    duration?: number | null;
  } | null,
  dropDate?: string,
  dropStartHour?: number
): RequestScheduleResolution {
  const rawOriginalDate =
    (typeof request.scheduledDate === 'string' && request.scheduledDate.trim()) ||
    (typeof existingJob?.scheduledDate === 'string' && existingJob.scheduledDate.trim()) ||
    null;

  const trimmedRequestTime =
    typeof request.requestTime === 'string' ? request.requestTime.trim() : '';

  const originalStartHour =
    trimmedRequestTime
      ? parseStartHour(trimmedRequestTime)
      : existingJob?.startHour ?? 8;

  const originalRequestTime =
    trimmedRequestTime || formatHourToString(originalStartHour);

  const duration =
    existingJob?.duration && existingJob.duration > 0
      ? existingJob.duration
      : parseDurationHours(request.estimatedDuration ?? undefined);

  const estimatedDuration =
    (typeof request.estimatedDuration === 'string' && request.estimatedDuration.trim()) ||
    `${duration} ${duration === 1 ? 'hour' : 'hours'}`;

  const effectiveOriginalDate = rawOriginalDate || dropDate || getTodayString();

  const dateDiffers = Boolean(
    rawOriginalDate && dropDate && rawOriginalDate !== dropDate
  );
  const hourDiffers = Boolean(
    dropStartHour !== undefined &&
      (trimmedRequestTime || existingJob?.startHour != null) &&
      originalStartHour !== dropStartHour
  );

  return {
    originalDate: rawOriginalDate,
    effectiveOriginalDate,
    originalRequestTime,
    originalStartHour,
    duration,
    estimatedDuration,
    hasScheduleMismatch: dateDiffers || hourDiffers,
  };
}

/**
 * Resolves the `requestTime` string for a given grid `startHour`.
 * Preserves minute precision (e.g. "10:30 AM") when `existingRequestTime`
 * already belongs to the same grid hour; otherwise formats `targetStartHour`
 * cleanly in 12-hour format (e.g. "02:00 PM").
 */
export function resolveRequestTimeForGridHour(
  existingRequestTime: string | null | undefined,
  targetStartHour: number
): string {
  const trimmed = typeof existingRequestTime === 'string' ? existingRequestTime.trim() : '';
  if (trimmed && parseStartHour(trimmed) === targetStartHour) {
    return trimmed;
  }
  return formatHourToString(targetStartHour);
}

/**
 * Parses raw job/request notes (`CHECKLIST:[...]` or JSON object/array)
 * into a structured notes object without losing checklist, comments, or photos.
 */
export function parseNotesObject(notes?: string | null): Record<string, unknown> {
  if (!notes || typeof notes !== 'string') return {};
  const trimmed = notes.trim();
  if (!trimmed) return {};

  if (trimmed.startsWith('CHECKLIST:')) {
    try {
      const parsed = JSON.parse(trimmed.replace('CHECKLIST:', ''));
      if (Array.isArray(parsed)) {
        return { checklist: parsed, checklistItems: parsed };
      }
    } catch {
      return {};
    }
    return {};
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return { checklist: parsed, checklistItems: parsed };
    }
    if (parsed && typeof parsed === 'object') {
      return { ...(parsed as Record<string, unknown>) };
    }
  } catch {
    return { comment: trimmed };
  }

  return {};
}

/**
 * Extracts normalized checklist items from a job/request notes string.
 * Supports `CHECKLIST:[...]`, JSON `{ checklist / checklistItems: [...] }`, and JSON arrays `[...]`.
 */
export function extractChecklistFromNotes(notes?: string | null): NormalizedChecklistItem[] {
  const obj = parseNotesObject(notes);
  const raw = Array.isArray(obj.checklistItems)
    ? obj.checklistItems
    : Array.isArray(obj.checklist)
    ? obj.checklist
    : [];

  return raw
    .filter((item: unknown): item is Record<string, unknown> => {
      if (item == null || typeof item !== 'object') return false;
      const rec = item as Record<string, unknown>;
      const rawText = rec.text ?? rec.title ?? rec.name;
      return typeof rawText === 'string' && stripInvisibleChars(rawText).trim().length > 0;
    })
    .map((item, idx) => {
      const rawText = String(item.text ?? item.title ?? item.name ?? '');
      return {
        id: String(item.id || `step-${idx + 1}`),
        text: stripInvisibleChars(rawText)
          .trim()
          .slice(0, CHECKLIST_STEP_MAX_LENGTH),
        checked: Boolean(item.checked ?? item.completed ?? false),
      };
    });
}


