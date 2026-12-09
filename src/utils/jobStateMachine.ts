/**
 * Shared Finite State Machine (FSM), Transition Matrix, and Concurrency Error Types
 * for Job Status & Lifecycle Management.
 *
 * Used by both frontend UI guards (FieldExecution, DispatchCenter, JobModal)
 * and backend/API validation (jobController, Lambda handler, api.ts).
 */

export type CanonicalJobStatus =
  | 'Unassigned'
  | 'Scheduled'
  | 'InProgress'
  | 'Completed'
  | 'Cancelled'
  | 'Reopened';

export type ScheduledJobStatus =
  | 'Scheduled'
  | 'InProgress'
  | 'Completed'
  | 'Cancelled'
  | 'Reopened';

export type ServiceRequestStatus =
  | 'Unassigned'
  | 'Assigned'
  | 'InProgress'
  | 'Completed'
  | 'Cancelled'
  | 'Reopened';

export type ActorRole = 'Admin' | 'Technician' | null | undefined;

export interface StatusTransitionRule {
  from: CanonicalJobStatus;
  to: CanonicalJobStatus;
  actionLabel: string;
  buttonLabel: string;
  requiresConfirmation: boolean;
  requiresReason: boolean;
  reasonPrompt?: string;
  allowedRoles: Array<'Admin' | 'Technician'>;
  requiresExplicitAuthorization?: boolean;
  description: string;
}

/**
 * Centralized State Transition Matrix (Finite State Machine)
 *
 * - Unassigned -> Scheduled | Cancelled
 * - Scheduled  -> InProgress | Cancelled | Unassigned (Admin unassign before start)
 * - InProgress -> Completed | Cancelled
 * - Completed  -> Reopened (Admin / explicit authorization + confirmation + reason)
 * - Cancelled  -> Reopened (Admin / explicit authorization + confirmation + reason)
 * - Reopened   -> InProgress | Scheduled | Cancelled
 */
export const JOB_STATUS_TRANSITIONS: Record<CanonicalJobStatus, CanonicalJobStatus[]> = {
  Unassigned: ['Scheduled', 'Cancelled'],
  Scheduled: ['InProgress', 'Cancelled', 'Unassigned'],
  InProgress: ['Completed', 'Cancelled'],
  Completed: ['Reopened'],
  Cancelled: ['Reopened'],
  Reopened: ['InProgress', 'Scheduled', 'Cancelled'],
};

export const TERMINAL_JOB_STATUSES: ReadonlySet<CanonicalJobStatus> = new Set<CanonicalJobStatus>([
  'Completed',
  'Cancelled',
]);

export const DESTRUCTIVE_OR_TERMINAL_TARGETS: ReadonlySet<CanonicalJobStatus> =
  new Set<CanonicalJobStatus>(['Completed', 'Cancelled', 'Reopened']);

export const TRANSITION_RULES: StatusTransitionRule[] = [
  {
    from: 'Unassigned',
    to: 'Scheduled',
    actionLabel: 'Assign & Schedule',
    buttonLabel: 'Assign Job',
    requiresConfirmation: false,
    requiresReason: false,
    allowedRoles: ['Admin'],
    description: 'Assign a technician and schedule the job on the dispatch board.',
  },
  {
    from: 'Unassigned',
    to: 'Cancelled',
    actionLabel: 'Cancel Job',
    buttonLabel: 'Cancel Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide a reason for cancelling this service request',
    allowedRoles: ['Admin'],
    description: 'Cancel an unassigned work order before scheduling.',
  },
  {
    from: 'Scheduled',
    to: 'InProgress',
    actionLabel: 'Start Job',
    buttonLabel: 'Start Job',
    requiresConfirmation: false,
    requiresReason: false,
    allowedRoles: ['Admin', 'Technician'],
    description: 'Begin on-site execution for this scheduled job.',
  },
  {
    from: 'Scheduled',
    to: 'Cancelled',
    actionLabel: 'Cancel Job',
    buttonLabel: 'Cancel Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide a reason for cancelling this scheduled job',
    allowedRoles: ['Admin'],
    description: 'Cancel a scheduled job before completion (Dispatcher/Admin only).',
  },
  {
    from: 'Scheduled',
    to: 'Unassigned',
    actionLabel: 'Return to Queue',
    buttonLabel: 'Unassign',
    requiresConfirmation: true,
    requiresReason: false,
    reasonPrompt: 'Optional reason for returning this job to the unassigned queue',
    allowedRoles: ['Admin'],
    description: 'Unassign technician and return job to the service queue.',
  },
  {
    from: 'InProgress',
    to: 'Completed',
    actionLabel: 'Complete Job',
    buttonLabel: 'Complete Job & Invoice',
    requiresConfirmation: true,
    requiresReason: false,
    reasonPrompt: 'Optional completion summary or closing notes',
    allowedRoles: ['Admin', 'Technician'],
    description: 'Mark active work as completed and lock execution records.',
  },
  {
    from: 'InProgress',
    to: 'Cancelled',
    actionLabel: 'Cancel Job',
    buttonLabel: 'Cancel Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide a reason for cancelling an in-progress job',
    allowedRoles: ['Admin'],
    description: 'Abort and cancel an in-progress job (Dispatcher/Admin only).',
  },
  {
    from: 'Completed',
    to: 'Reopened',
    actionLabel: 'Reopen Job',
    buttonLabel: 'Reopen Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide an authorization reason for reopening this completed job',
    allowedRoles: ['Admin'],
    requiresExplicitAuthorization: true,
    description: 'Reopen a completed job with explicit dispatcher/admin authorization.',
  },
  {
    from: 'Cancelled',
    to: 'Reopened',
    actionLabel: 'Reopen Job',
    buttonLabel: 'Reopen Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide an authorization reason for reopening this cancelled job',
    allowedRoles: ['Admin'],
    requiresExplicitAuthorization: true,
    description: 'Reopen a cancelled job with explicit dispatcher/admin authorization.',
  },
  {
    from: 'Reopened',
    to: 'InProgress',
    actionLabel: 'Resume / Start Job',
    buttonLabel: 'Start Reopened Job',
    requiresConfirmation: false,
    requiresReason: false,
    allowedRoles: ['Admin', 'Technician'],
    description: 'Start or resume field execution on a reopened job.',
  },
  {
    from: 'Reopened',
    to: 'Scheduled',
    actionLabel: 'Return to Scheduled',
    buttonLabel: 'Mark Scheduled',
    requiresConfirmation: false,
    requiresReason: false,
    allowedRoles: ['Admin'],
    description: 'Place a reopened job back into Scheduled status.',
  },
  {
    from: 'Reopened',
    to: 'Cancelled',
    actionLabel: 'Cancel Job',
    buttonLabel: 'Cancel Job',
    requiresConfirmation: true,
    requiresReason: true,
    reasonPrompt: 'Provide a reason for cancelling this reopened job',
    allowedRoles: ['Admin'],
    description: 'Cancel a reopened job (Dispatcher/Admin only).',
  },
];

/**
 * Normalizes both ServiceRequest statuses ("Assigned") and ScheduledJob statuses ("Scheduled")
 * into canonical FSM states.
 */
export function normalizeJobStatus(status?: string | null): CanonicalJobStatus {
  if (!status) return 'Scheduled';
  const cleaned = status.trim();
  switch (cleaned) {
    case 'Unassigned':
      return 'Unassigned';
    case 'Assigned':
    case 'Scheduled':
      return 'Scheduled';
    case 'InProgress':
    case 'In Progress':
      return 'InProgress';
    case 'Completed':
      return 'Completed';
    case 'Cancelled':
    case 'Canceled':
      return 'Cancelled';
    case 'Reopened':
      return 'Reopened';
    default:
      return 'Scheduled';
  }
}

export function toScheduledJobStatus(status: CanonicalJobStatus): ScheduledJobStatus {
  switch (status) {
    case 'InProgress':
      return 'InProgress';
    case 'Completed':
      return 'Completed';
    case 'Cancelled':
      return 'Cancelled';
    case 'Reopened':
      return 'Reopened';
    case 'Unassigned':
    case 'Scheduled':
    default:
      return 'Scheduled';
  }
}

export function toServiceRequestStatus(status: CanonicalJobStatus): ServiceRequestStatus {
  switch (status) {
    case 'Unassigned':
      return 'Unassigned';
    case 'Scheduled':
      return 'Assigned';
    case 'InProgress':
      return 'InProgress';
    case 'Completed':
      return 'Completed';
    case 'Cancelled':
      return 'Cancelled';
    case 'Reopened':
      return 'Reopened';
    default:
      return 'Assigned';
  }
}

export function isTerminalJobStatus(status?: string | null): boolean {
  return TERMINAL_JOB_STATUSES.has(normalizeJobStatus(status));
}

export function getStatusDisplayLabel(status?: string | null): string {
  const canonical = normalizeJobStatus(status);
  switch (canonical) {
    case 'Unassigned':
      return 'Unassigned';
    case 'Scheduled':
      return status === 'Assigned' ? 'Assigned' : 'Scheduled';
    case 'InProgress':
      return 'In Progress';
    case 'Completed':
      return 'Completed';
    case 'Cancelled':
      return 'Cancelled';
    case 'Reopened':
      return 'Reopened';
  }
}

export function getTransitionRule(
  fromStatus?: string | null,
  toStatus?: string | null
): StatusTransitionRule | undefined {
  const from = normalizeJobStatus(fromStatus);
  const to = normalizeJobStatus(toStatus);
  return TRANSITION_RULES.find((rule) => rule.from === from && rule.to === to);
}

export interface TransitionValidationOptions {
  role?: ActorRole;
  reason?: string | null;
  confirmed?: boolean;
  authorizedToReopen?: boolean;
  authorizedToCancel?: boolean;
  allowSameStatus?: boolean;
}

export interface TransitionValidationResult {
  valid: boolean;
  from: CanonicalJobStatus;
  to: CanonicalJobStatus;
  statusCode?: 409 | 422;
  code?:
    | 'INVALID_STATUS_TRANSITION'
    | 'TERMINAL_STATUS_LOCKED'
    | 'UNAUTHORIZED_TRANSITION'
    | 'CONFIRMATION_REQUIRED'
    | 'REASON_REQUIRED';
  error?: string;
  rule?: StatusTransitionRule;
}

/**
 * Validates a status transition against the FSM transition matrix, role authorization,
 * confirmation requirements, and mandatory reasons.
 */
export function validateStatusTransition(
  currentStatus: string | null | undefined,
  targetStatus: string | null | undefined,
  options: TransitionValidationOptions = {}
): TransitionValidationResult {
  const from = normalizeJobStatus(currentStatus);
  const to = normalizeJobStatus(targetStatus);

  if (from === to) {
    if (options.allowSameStatus) {
      return { valid: true, from, to };
    }
    return {
      valid: false,
      from,
      to,
      statusCode: 422,
      code: 'INVALID_STATUS_TRANSITION',
      error: `Job is already in '${getStatusDisplayLabel(from)}' status.`,
    };
  }

  const allowedTargets = JOB_STATUS_TRANSITIONS[from] || [];
  const rule = getTransitionRule(from, to);

  if (!allowedTargets.includes(to) || !rule) {
    const allowedLabels = allowedTargets.map((s) => getStatusDisplayLabel(s)).join(', ') || 'None';
    const isTerminal = isTerminalJobStatus(from);
    return {
      valid: false,
      from,
      to,
      statusCode: isTerminal ? 409 : 422,
      code: isTerminal ? 'TERMINAL_STATUS_LOCKED' : 'INVALID_STATUS_TRANSITION',
      error: `Invalid status transition from '${getStatusDisplayLabel(from)}' to '${getStatusDisplayLabel(to)}'. Allowed next statuses: ${allowedLabels}.`,
    };
  }

  // Role & authorization check
  const effectiveRole = options.role ?? undefined;
  const isAdminDispatcherStartOverride =
    effectiveRole === 'Admin' && to === 'InProgress';

  if (rule.requiresExplicitAuthorization) {
    const isAuthorized =
      effectiveRole === 'Admin' || options.authorizedToReopen === true;
    if (!isAuthorized) {
      return {
        valid: false,
        from,
        to,
        statusCode: 422,
        code: 'UNAUTHORIZED_TRANSITION',
        error: `Reopening a '${getStatusDisplayLabel(from)}' job requires Dispatcher/Admin authorization.`,
        rule,
      };
    }
  } else if (effectiveRole && !rule.allowedRoles.includes(effectiveRole)) {
    const explicitCancelOverride =
      to === 'Cancelled' && options.authorizedToCancel === true;
    if (!explicitCancelOverride) {
      return {
        valid: false,
        from,
        to,
        statusCode: 422,
        code: 'UNAUTHORIZED_TRANSITION',
        error: `Role '${effectiveRole}' is not authorized to transition a job from '${getStatusDisplayLabel(from)}' to '${getStatusDisplayLabel(to)}'.`,
        rule,
      };
    }
  }

  // Confirmation requirement for terminal/destructive/reopen actions or Admin Start Override
  if ((rule.requiresConfirmation || isAdminDispatcherStartOverride) && options.confirmed === false) {
    return {
      valid: false,
      from,
      to,
      statusCode: 422,
      code: 'CONFIRMATION_REQUIRED',
      error: `Explicit confirmation is required before transitioning a job to '${getStatusDisplayLabel(to)}'.`,
      rule,
    };
  }

  // Reason requirement for Cancelled / Reopened
  if (rule.requiresReason) {
    const trimmedReason = (options.reason ?? '').trim();
    if (!trimmedReason) {
      return {
        valid: false,
        from,
        to,
        statusCode: 422,
        code: 'REASON_REQUIRED',
        error: `A reason is required when transitioning a job to '${getStatusDisplayLabel(to)}'.`,
        rule,
      };
    }
  }

  return {
    valid: true,
    from,
    to,
    rule,
  };
}

export interface AllowedStatusAction {
  targetStatus: CanonicalJobStatus;
  actionLabel: string;
  buttonLabel: string;
  requiresConfirmation: boolean;
  requiresReason: boolean;
  reasonPrompt?: string;
  description: string;
  authorized: boolean;
  isOverride?: boolean;
  disabledReason?: string;
}

/**
 * Returns the UI-safe list of next actions for a given current status and user role.
 */
export function getAllowedStatusActions(
  currentStatus: string | null | undefined,
  role?: ActorRole,
  options?: { includeUnassign?: boolean; includeUnauthorized?: boolean }
): AllowedStatusAction[] {
  const from = normalizeJobStatus(currentStatus);
  const allowedTargets = JOB_STATUS_TRANSITIONS[from] || [];
  const includeUnauthorized = options?.includeUnauthorized ?? false;

  const actions: AllowedStatusAction[] = [];
  for (const target of allowedTargets) {
    if (target === 'Unassigned' && !options?.includeUnassign) {
      continue;
    }
    const rule = getTransitionRule(from, target);
    if (!rule) continue;

    const roleAllowed = !role || rule.allowedRoles.includes(role);
    const authorized = roleAllowed && (!rule.requiresExplicitAuthorization || role === 'Admin');

    if (!authorized && !includeUnauthorized) {
      continue;
    }

    const isDispatcherStartOverride = role === 'Admin' && target === 'InProgress';

    actions.push({
      targetStatus: target,
      actionLabel: isDispatcherStartOverride
        ? 'Override: Start Job'
        : rule.actionLabel,
      buttonLabel: isDispatcherStartOverride
        ? 'Override: Start Job'
        : rule.buttonLabel,
      requiresConfirmation:
        rule.requiresConfirmation || isDispatcherStartOverride,
      requiresReason: rule.requiresReason,
      reasonPrompt: isDispatcherStartOverride
        ? 'Optional reason for starting this job from Dispatch instead of the technician'
        : rule.reasonPrompt,
      description: isDispatcherStartOverride
        ? 'Explicit dispatcher override to mark this job In Progress on behalf of the technician.'
        : rule.description,
      authorized,
      isOverride: isDispatcherStartOverride,
      disabledReason: authorized
        ? undefined
        : target === 'Cancelled'
        ? 'Job cancellation is managed by Dispatch'
        : 'Requires Dispatcher/Admin authorization',
    });
  }
  return actions;
}

/**
 * Structured API error classes for FSM rejections, optimistic lock conflicts, and server failures.
 */
export type JobErrorCode =
  | 'INVALID_STATUS_TRANSITION'
  | 'TERMINAL_STATUS_LOCKED'
  | 'UNAUTHORIZED_TRANSITION'
  | 'CONFIRMATION_REQUIRED'
  | 'REASON_REQUIRED'
  | 'VERSION_CONFLICT'
  | 'NOT_FOUND'
  | 'NETWORK_ERROR'
  | 'SERVER_ERROR';

export interface JobSnapshot {
  id: string;
  serviceRequestId?: string | null;
  techId?: string | null;
  assignedTechnicianId?: string | null;
  status?: string | null;
  scheduledDate?: string | null;
  startHour?: number | null;
  duration?: number | null;
  notes?: string | null;
  statusReason?: string | null;
  version?: number | null;
  updatedAt?: string | null;
  [key: string]: unknown;
}

export class JobApiError extends Error {
  readonly statusCode: number;
  readonly code: JobErrorCode;
  readonly latestJob?: JobSnapshot | null;

  constructor(
    message: string,
    statusCode: number,
    code: JobErrorCode,
    latestJob?: JobSnapshot | null
  ) {
    super(message);
    this.name = 'JobApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.latestJob = latestJob;
  }
}

export class InvalidTransitionError extends JobApiError {
  readonly fromStatus: CanonicalJobStatus;
  readonly toStatus: CanonicalJobStatus;

  constructor(
    message: string,
    fromStatus: CanonicalJobStatus,
    toStatus: CanonicalJobStatus,
    statusCode: 409 | 422 = 422,
    code: JobErrorCode = 'INVALID_STATUS_TRANSITION'
  ) {
    super(message, statusCode, code);
    this.name = 'InvalidTransitionError';
    this.fromStatus = fromStatus;
    this.toStatus = toStatus;
  }
}

export class OptimisticLockConflictError extends JobApiError {
  readonly expectedVersion?: number | null;
  readonly actualVersion?: number | null;
  readonly expectedUpdatedAt?: string | null;
  readonly actualUpdatedAt?: string | null;

  constructor(
    message: string,
    latestJob: JobSnapshot | null,
    meta?: {
      expectedVersion?: number | null;
      actualVersion?: number | null;
      expectedUpdatedAt?: string | null;
      actualUpdatedAt?: string | null;
    }
  ) {
    super(message, 409, 'VERSION_CONFLICT', latestJob);
    this.name = 'OptimisticLockConflictError';
    this.expectedVersion = meta?.expectedVersion;
    this.actualVersion = meta?.actualVersion;
    this.expectedUpdatedAt = meta?.expectedUpdatedAt;
    this.actualUpdatedAt = meta?.actualUpdatedAt;
  }
}

export function isOptimisticLockConflictError(
  err: unknown
): err is OptimisticLockConflictError {
  if (err instanceof OptimisticLockConflictError) return true;
  if (
    typeof err === 'object' &&
    err !== null &&
    ((err as JobApiError).statusCode === 409 &&
      (err as JobApiError).code === 'VERSION_CONFLICT')
  ) {
    return true;
  }
  return false;
}
