/**
 * Pure Job Lifecycle, Concurrent Change Detection, and Atomic Rollback Helpers.
 *
 * Shared between UI hooks/components (FieldExecution, DispatchCenter)
 * and Node unit/integration tests.
 */
import {
  getStatusDisplayLabel,
  normalizeJobStatus,
  type JobSnapshot,
} from './jobStateMachine.ts';

export interface ConcurrentChangeReport {
  hasChanges: boolean;
  wasCancelled: boolean;
  wasReassigned: boolean;
  wasRescheduled: boolean;
  wasDeleted: boolean;
  summaryMessages: string[];
  changedFields: string[];
}

export interface ConflictFieldDiff {
  field: string;
  label: string;
  localValue: string;
  serverValue: string;
}

/**
 * Compares a previously observed server snapshot against a newly fetched server snapshot
 * (e.g. on window focus or real-time update) to detect concurrent dispatcher edits.
 */
export function detectConcurrentJobChanges(
  baseline: JobSnapshot | null | undefined,
  latest: JobSnapshot | null | undefined,
  technicianNameResolver?: (techId: string) => string
): ConcurrentChangeReport {
  if (!baseline) {
    return {
      hasChanges: false,
      wasCancelled: false,
      wasReassigned: false,
      wasRescheduled: false,
      wasDeleted: false,
      summaryMessages: [],
      changedFields: [],
    };
  }

  if (!latest) {
    return {
      hasChanges: true,
      wasCancelled: false,
      wasReassigned: false,
      wasRescheduled: false,
      wasDeleted: true,
      summaryMessages: ['This job was removed or unassigned from the schedule by a dispatcher.'],
      changedFields: ['deleted'],
    };
  }

  const changedFields: string[] = [];
  const summaryMessages: string[] = [];

  const prevStatus = normalizeJobStatus(baseline.status);
  const nextStatus = normalizeJobStatus(latest.status);
  const statusChanged = prevStatus !== nextStatus;
  const wasCancelled = statusChanged && nextStatus === 'Cancelled';

  if (statusChanged) {
    changedFields.push('status');
    if (wasCancelled) {
      summaryMessages.push('This job was cancelled by a dispatcher while you had it open.');
    } else {
      summaryMessages.push(
        `Job status changed remotely from ${getStatusDisplayLabel(prevStatus)} to ${getStatusDisplayLabel(nextStatus)}.`
      );
    }
  }

  const prevTech = baseline.techId ?? baseline.assignedTechnicianId ?? '';
  const nextTech = latest.techId ?? latest.assignedTechnicianId ?? '';
  const wasReassigned = Boolean(prevTech !== nextTech && (prevTech || nextTech));
  if (wasReassigned) {
    changedFields.push('techId');
    const resolvedTechName =
      nextTech && technicianNameResolver ? technicianNameResolver(String(nextTech)) : String(nextTech || 'Unassigned');
    summaryMessages.push(
      nextTech
        ? `This job was reassigned to ${resolvedTechName} while you had it open.`
        : 'This job was unassigned by a dispatcher while you had it open.'
    );
  }

  const dateChanged = (baseline.scheduledDate ?? '') !== (latest.scheduledDate ?? '');
  const hourChanged = (baseline.startHour ?? null) !== (latest.startHour ?? null);
  const wasRescheduled = dateChanged || hourChanged;
  if (wasRescheduled) {
    changedFields.push('schedule');
    const dateLabel = latest.scheduledDate || 'unscheduled date';
    const hourLabel =
      latest.startHour !== null && latest.startHour !== undefined
        ? `${latest.startHour}:00`
        : 'unscheduled time';
    summaryMessages.push(`Job schedule was updated to ${dateLabel} at ${hourLabel}.`);
  }

  if ((baseline.notes ?? '') !== (latest.notes ?? '')) {
    changedFields.push('notes');
  }

  if ((baseline.service ?? '') !== (latest.service ?? '')) {
    changedFields.push('service');
  }

  if ((baseline.location ?? '') !== (latest.location ?? '')) {
    changedFields.push('location');
  }

  const versionChanged =
    (baseline.version ?? null) !== (latest.version ?? null) ||
    (baseline.updatedAt ?? '') !== (latest.updatedAt ?? '');

  return {
    hasChanges: changedFields.length > 0 || versionChanged,
    wasCancelled,
    wasReassigned,
    wasRescheduled,
    wasDeleted: false,
    summaryMessages,
    changedFields,
  };
}

/**
 * Builds structured field diffs for the "Review Changes" conflict resolution view.
 */
export function buildConflictFieldDiffs(
  localDraft: Record<string, unknown>,
  serverLatest: JobSnapshot | null | undefined,
  technicianNameResolver?: (techId: string) => string
): ConflictFieldDiff[] {
  if (!serverLatest) return [];

  const diffs: ConflictFieldDiff[] = [];

  if (localDraft.status !== undefined) {
    const localLabel = getStatusDisplayLabel(String(localDraft.status));
    const serverLabel = getStatusDisplayLabel(serverLatest.status);
    if (localLabel !== serverLabel) {
      diffs.push({
        field: 'status',
        label: 'Status',
        localValue: localLabel,
        serverValue: serverLabel,
      });
    }
  }

  const localTech = localDraft.techId ?? localDraft.assignedTechnicianId;
  const serverTech = serverLatest.techId ?? serverLatest.assignedTechnicianId;
  if (localTech !== undefined && String(localTech || '') !== String(serverTech || '')) {
    const formatTech = (id: unknown) => {
      const str = String(id || '').trim();
      if (!str) return 'Unassigned';
      return technicianNameResolver ? technicianNameResolver(str) : str;
    };
    diffs.push({
      field: 'techId',
      label: 'Assigned Technician',
      localValue: formatTech(localTech),
      serverValue: formatTech(serverTech),
    });
  }

  if (
    localDraft.scheduledDate !== undefined &&
    String(localDraft.scheduledDate || '') !== String(serverLatest.scheduledDate || '')
  ) {
    diffs.push({
      field: 'scheduledDate',
      label: 'Scheduled Date',
      localValue: String(localDraft.scheduledDate || 'Not set'),
      serverValue: String(serverLatest.scheduledDate || 'Not set'),
    });
  }

  if (
    localDraft.startHour !== undefined &&
    Number(localDraft.startHour) !== Number(serverLatest.startHour)
  ) {
    diffs.push({
      field: 'startHour',
      label: 'Start Time',
      localValue: `${localDraft.startHour}:00`,
      serverValue:
        serverLatest.startHour !== undefined && serverLatest.startHour !== null
          ? `${serverLatest.startHour}:00`
          : 'Not set',
    });
  }

  if (
    localDraft.service !== undefined &&
    String(localDraft.service || '').trim() !== String(serverLatest.service || '').trim()
  ) {
    diffs.push({
      field: 'service',
      label: 'Service Description',
      localValue: String(localDraft.service || ''),
      serverValue: String(serverLatest.service || ''),
    });
  }

  if (
    localDraft.location !== undefined &&
    String(localDraft.location || '').trim() !== String(serverLatest.location || '').trim()
  ) {
    diffs.push({
      field: 'location',
      label: 'Location',
      localValue: String(localDraft.location || ''),
      serverValue: String(serverLatest.location || ''),
    });
  }

  const localNotes = localDraft.notes ?? localDraft.comment;
  if (localNotes !== undefined && String(localNotes || '').trim() !== String(serverLatest.notes || '').trim()) {
    const localStr = String(localNotes || '').trim();
    const serverStr = String(serverLatest.notes || '').trim();
    if (localStr) {
      diffs.push({
        field: 'notes',
        label: 'Unsaved Notes / Draft',
        localValue: localStr,
        serverValue: serverStr || '(none)',
      });
    }
  }

  return diffs;
}

export interface AtomicStatusState {
  confirmedStatus: string;
  displayStatus: string;
  isUpdating: boolean;
  error: string | null;
  lastFailedTarget: string | null;
}

/**
 * Pure atomic status mutation executor with optimistic preview + strict rollback
 * and single-flight double-click race protection.
 */
export async function executeAtomicStatusMutation<TResult extends { status?: string | null }>(
  getState: () => AtomicStatusState,
  setState: (updater: (prev: AtomicStatusState) => AtomicStatusState) => void,
  targetStatus: string,
  mutateFn: () => Promise<TResult>,
  options?: { optimistic?: boolean }
): Promise<{ ok: boolean; data?: TResult; error?: unknown; ignoredDueToInFlight?: boolean }> {
  const current = getState();
  if (current.isUpdating) {
    return { ok: false, ignoredDueToInFlight: true };
  }

  const previousConfirmed = current.confirmedStatus;

  setState((prev) => ({
    ...prev,
    displayStatus: options?.optimistic ? targetStatus : prev.confirmedStatus,
    isUpdating: true,
    error: null,
    lastFailedTarget: null,
  }));

  try {
    const result = await mutateFn();
    const nextConfirmed = result?.status || targetStatus;
    setState(() => ({
      confirmedStatus: nextConfirmed,
      displayStatus: nextConfirmed,
      isUpdating: false,
      error: null,
      lastFailedTarget: null,
    }));
    return { ok: true, data: result };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Status update failed. Please try again.';
    setState(() => ({
      confirmedStatus: previousConfirmed,
      displayStatus: previousConfirmed,
      isUpdating: false,
      error: message,
      lastFailedTarget: targetStatus,
    }));
    return { ok: false, error: err };
  }
}
