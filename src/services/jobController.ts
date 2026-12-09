/**
 * Backend Job Lifecycle & Optimistic Concurrency Controller
 *
 * Enforces:
 * 1. Finite State Machine (FSM) transition validation (rejecting with 409 / 422)
 * 2. Optimistic Concurrency Control via `version` and `updatedAt` checks (rejecting with 409 + latestJob)
 * 3. Atomic updates across ScheduledJob and linked ServiceRequest records
 */
import {
  InvalidTransitionError,
  JobApiError,
  OptimisticLockConflictError,
  isTerminalJobStatus,
  normalizeJobStatus,
  toScheduledJobStatus,
  toServiceRequestStatus,
  validateStatusTransition,
  type ActorRole,
  type JobSnapshot,
} from '../utils/jobStateMachine.ts';

export interface JobPersistenceAdapter {
  getScheduledJobByIdOrSrId(id: string): Promise<JobSnapshot | null>;
  getServiceRequestById(id: string): Promise<JobSnapshot | null>;
  saveScheduledJob(
    id: string,
    updated: JobSnapshot,
    expectedVersion?: number | null,
    expectedUpdatedAt?: string | null
  ): Promise<JobSnapshot>;
  saveServiceRequest(
    id: string,
    updated: JobSnapshot,
    expectedVersion?: number | null,
    expectedUpdatedAt?: string | null
  ): Promise<JobSnapshot>;
}

export interface TransitionJobStatusRequest {
  jobId: string;
  targetStatus: string;
  expectedVersion?: number | null;
  expectedUpdatedAt?: string | null;
  reason?: string | null;
  role?: ActorRole;
  confirmed?: boolean;
  authorizedToReopen?: boolean;
  authorizedToCancel?: boolean;
  notes?: string;
}

export interface UpdateJobDetailsRequest {
  jobId: string;
  patch: Record<string, unknown>;
  expectedVersion?: number | null;
  expectedUpdatedAt?: string | null;
  reason?: string | null;
  role?: ActorRole;
  confirmed?: boolean;
  authorizedToReopen?: boolean;
}

export interface ControllerHttpResponse<T = unknown> {
  statusCode: number;
  body: T;
}

function buildMergedSnapshot(
  job: JobSnapshot | null,
  sr: JobSnapshot | null
): JobSnapshot | null {
  if (!job && !sr) return null;
  if (job && !sr) return { ...job, version: job.version ?? 1 };
  if (!job && sr) return { ...sr, version: sr.version ?? 1 };
  return {
    ...sr!,
    ...job!,
    id: job!.id,
    serviceRequestId: job!.serviceRequestId || sr!.id,
    techId: job!.techId ?? sr!.assignedTechnicianId ?? null,
    assignedTechnicianId: sr!.assignedTechnicianId ?? job!.techId ?? null,
    status: job!.status || sr!.status,
    version: job!.version ?? sr!.version ?? 1,
    updatedAt: job!.updatedAt || sr!.updatedAt || null,
  };
}

function checkOptimisticLock(
  current: JobSnapshot,
  expectedVersion?: number | null,
  expectedUpdatedAt?: string | null,
  latestMerged?: JobSnapshot | null
): void {
  const actualVersion = current.version ?? 1;
  if (
    expectedVersion !== undefined &&
    expectedVersion !== null &&
    actualVersion !== expectedVersion
  ) {
    throw new OptimisticLockConflictError(
      `Conflict: Job '${current.id}' was modified by another user (expected version ${expectedVersion}, current version ${actualVersion}).`,
      latestMerged || current,
      {
        expectedVersion,
        actualVersion,
        expectedUpdatedAt,
        actualUpdatedAt: current.updatedAt ?? null,
      }
    );
  }

  if (
    expectedUpdatedAt &&
    current.updatedAt &&
    current.updatedAt !== expectedUpdatedAt
  ) {
    throw new OptimisticLockConflictError(
      `Conflict: Job '${current.id}' was modified by another user (stale updatedAt timestamp).`,
      latestMerged || current,
      {
        expectedVersion,
        actualVersion,
        expectedUpdatedAt,
        actualUpdatedAt: current.updatedAt,
      }
    );
  }
}

export async function transitionJobStatus(
  adapter: JobPersistenceAdapter,
  req: TransitionJobStatusRequest
): Promise<{
  job: JobSnapshot | null;
  serviceRequest: JobSnapshot | null;
  merged: JobSnapshot;
}> {
  if (!req.jobId) {
    throw new JobApiError('Job ID is required.', 422, 'NOT_FOUND');
  }

  const existingJob = await adapter.getScheduledJobByIdOrSrId(req.jobId);
  const srLookupId = existingJob?.serviceRequestId || req.jobId;
  const existingSr = await adapter.getServiceRequestById(srLookupId);

  const primary = existingJob || existingSr;
  if (!primary) {
    throw new JobApiError(`Job '${req.jobId}' was not found.`, 404, 'NOT_FOUND');
  }

  const latestMerged = buildMergedSnapshot(existingJob, existingSr)!;

  // 1. Optimistic Concurrency Control check BEFORE mutating
  checkOptimisticLock(
    primary,
    req.expectedVersion,
    req.expectedUpdatedAt,
    latestMerged
  );

  // 2. Finite State Machine (FSM) transition validation
  const currentStatus = primary.status || 'Scheduled';
  const validation = validateStatusTransition(currentStatus, req.targetStatus, {
    role: req.role,
    reason: req.reason,
    confirmed: req.confirmed,
    authorizedToReopen: req.authorizedToReopen,
    authorizedToCancel: req.authorizedToCancel,
    allowSameStatus: false,
  });

  if (!validation.valid) {
    throw new InvalidTransitionError(
      validation.error || 'Invalid status transition.',
      validation.from,
      validation.to,
      validation.statusCode || 422,
      validation.code || 'INVALID_STATUS_TRANSITION'
    );
  }

  const nowIso = new Date().toISOString();
  const nextJobVersion = (existingJob?.version ?? 1) + 1;
  const nextSrVersion = (existingSr?.version ?? 1) + 1;

  let savedJob: JobSnapshot | null = null;
  let savedSr: JobSnapshot | null = null;

  if (existingJob) {
    const jobUpdate: JobSnapshot = {
      ...existingJob,
      status: toScheduledJobStatus(validation.to),
      statusReason: req.reason?.trim() || existingJob.statusReason || null,
      notes: req.notes !== undefined ? req.notes : existingJob.notes,
      version: nextJobVersion,
      updatedAt: nowIso,
    };
    savedJob = await adapter.saveScheduledJob(
      existingJob.id,
      jobUpdate,
      req.expectedVersion,
      req.expectedUpdatedAt
    );
  }

  if (existingSr) {
    const srTargetStatus = toServiceRequestStatus(validation.to);
    const srUpdate: JobSnapshot = {
      ...existingSr,
      status: srTargetStatus,
      statusReason: req.reason?.trim() || existingSr.statusReason || null,
      assignedTechnicianId:
        srTargetStatus === 'Unassigned' ? null : existingSr.assignedTechnicianId,
      version: nextSrVersion,
      updatedAt: nowIso,
    };
    savedSr = await adapter.saveServiceRequest(
      existingSr.id,
      srUpdate,
      existingJob ? undefined : req.expectedVersion,
      existingJob ? undefined : req.expectedUpdatedAt
    );
  }

  const merged = buildMergedSnapshot(savedJob, savedSr)!;
  return {
    job: savedJob,
    serviceRequest: savedSr,
    merged,
  };
}

export async function updateJobDetailsWithLock(
  adapter: JobPersistenceAdapter,
  req: UpdateJobDetailsRequest
): Promise<{
  job: JobSnapshot | null;
  serviceRequest: JobSnapshot | null;
  merged: JobSnapshot;
}> {
  if (!req.jobId) {
    throw new JobApiError('Job ID is required.', 422, 'NOT_FOUND');
  }

  const existingJob = await adapter.getScheduledJobByIdOrSrId(req.jobId);
  const srLookupId = existingJob?.serviceRequestId || req.jobId;
  const existingSr = await adapter.getServiceRequestById(srLookupId);

  const primary = existingJob || existingSr;
  if (!primary) {
    throw new JobApiError(`Job '${req.jobId}' was not found.`, 404, 'NOT_FOUND');
  }

  const latestMerged = buildMergedSnapshot(existingJob, existingSr)!;

  // 1. Optimistic Concurrency Control check
  checkOptimisticLock(
    primary,
    req.expectedVersion,
    req.expectedUpdatedAt,
    latestMerged
  );

  const patch = req.patch || {};
  const requestedStatus =
    typeof patch.status === 'string' ? patch.status : undefined;

  // 2. If status is changing, validate via FSM; if terminal & not reopening, block mutations
  if (requestedStatus !== undefined) {
    const validation = validateStatusTransition(primary.status, requestedStatus, {
      role: req.role,
      reason: req.reason ?? (typeof patch.statusReason === 'string' ? patch.statusReason : undefined),
      confirmed: req.confirmed,
      authorizedToReopen: req.authorizedToReopen,
      allowSameStatus: true,
    });
    if (!validation.valid) {
      throw new InvalidTransitionError(
        validation.error || 'Invalid status transition.',
        validation.from,
        validation.to,
        validation.statusCode || 422,
        validation.code || 'INVALID_STATUS_TRANSITION'
      );
    }
  } else if (isTerminalJobStatus(primary.status)) {
    throw new InvalidTransitionError(
      `Cannot edit a '${normalizeJobStatus(primary.status)}' job without reopening it first.`,
      normalizeJobStatus(primary.status),
      normalizeJobStatus(primary.status),
      409,
      'TERMINAL_STATUS_LOCKED'
    );
  }

  const nowIso = new Date().toISOString();
  const nextJobVersion = (existingJob?.version ?? 1) + 1;
  const nextSrVersion = (existingSr?.version ?? 1) + 1;

  let savedJob: JobSnapshot | null = null;
  let savedSr: JobSnapshot | null = null;

  if (existingJob) {
    const nextJobStatus =
      requestedStatus !== undefined
        ? toScheduledJobStatus(normalizeJobStatus(requestedStatus))
        : existingJob.status;

    const jobPatch: Record<string, unknown> = {
      ...(patch.techId !== undefined ? { techId: patch.techId } : {}),
      ...(patch.assignedTechnicianId !== undefined && patch.techId === undefined
        ? { techId: patch.assignedTechnicianId }
        : {}),
      ...(patch.startHour !== undefined ? { startHour: patch.startHour } : {}),
      ...(patch.duration !== undefined ? { duration: patch.duration } : {}),
      ...(patch.scheduledDate !== undefined ? { scheduledDate: patch.scheduledDate } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(req.reason !== undefined ? { statusReason: req.reason } : {}),
      status: nextJobStatus,
      version: nextJobVersion,
      updatedAt: nowIso,
    };

    savedJob = await adapter.saveScheduledJob(
      existingJob.id,
      { ...existingJob, ...jobPatch },
      req.expectedVersion,
      req.expectedUpdatedAt
    );
  }

  if (existingSr) {
    const nextSrStatus =
      requestedStatus !== undefined
        ? toServiceRequestStatus(normalizeJobStatus(requestedStatus))
        : existingSr.status;

    const srPatch: Record<string, unknown> = {
      ...(patch.service !== undefined ? { service: patch.service } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.location !== undefined ? { location: patch.location } : {}),
      ...(patch.type !== undefined ? { type: patch.type } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.assignedTechnicianId !== undefined
        ? { assignedTechnicianId: patch.assignedTechnicianId }
        : patch.techId !== undefined
        ? { assignedTechnicianId: patch.techId }
        : {}),
      ...(req.reason !== undefined ? { statusReason: req.reason } : {}),
      status: nextSrStatus,
      version: nextSrVersion,
      updatedAt: nowIso,
    };

    savedSr = await adapter.saveServiceRequest(
      existingSr.id,
      { ...existingSr, ...srPatch },
      existingJob ? undefined : req.expectedVersion,
      existingJob ? undefined : req.expectedUpdatedAt
    );
  }

  const merged = buildMergedSnapshot(savedJob, savedSr)!;
  return {
    job: savedJob,
    serviceRequest: savedSr,
    merged,
  };
}

/**
 * HTTP-style endpoint handler wrapping controller actions with standardized 200/409/422 responses.
 */
export async function handleJobStatusPatchEndpoint(
  adapter: JobPersistenceAdapter,
  req: TransitionJobStatusRequest
): Promise<ControllerHttpResponse> {
  try {
    const result = await transitionJobStatus(adapter, req);
    return {
      statusCode: 200,
      body: {
        success: true,
        job: result.merged,
        scheduledJob: result.job,
        serviceRequest: result.serviceRequest,
      },
    };
  } catch (err) {
    if (err instanceof JobApiError) {
      return {
        statusCode: err.statusCode,
        body: {
          success: false,
          code: err.code,
          error: err.message,
          latestJob: err.latestJob ?? null,
        },
      };
    }
    return {
      statusCode: 500,
      body: {
        success: false,
        code: 'SERVER_ERROR',
        error: err instanceof Error ? err.message : 'Internal server error',
      },
    };
  }
}

export async function handleJobDetailsPatchEndpoint(
  adapter: JobPersistenceAdapter,
  req: UpdateJobDetailsRequest
): Promise<ControllerHttpResponse> {
  try {
    const result = await updateJobDetailsWithLock(adapter, req);
    return {
      statusCode: 200,
      body: {
        success: true,
        job: result.merged,
        scheduledJob: result.job,
        serviceRequest: result.serviceRequest,
      },
    };
  } catch (err) {
    if (err instanceof JobApiError) {
      return {
        statusCode: err.statusCode,
        body: {
          success: false,
          code: err.code,
          error: err.message,
          latestJob: err.latestJob ?? null,
        },
      };
    }
    return {
      statusCode: 500,
      body: {
        success: false,
        code: 'SERVER_ERROR',
        error: err instanceof Error ? err.message : 'Internal server error',
      },
    };
  }
}

/**
 * In-memory repository adapter for backend controller tests and atomic simulations.
 */
export class InMemoryJobRepository implements JobPersistenceAdapter {
  private scheduledJobs = new Map<string, JobSnapshot>();
  private serviceRequests = new Map<string, JobSnapshot>();

  constructor(initial?: {
    scheduledJobs?: JobSnapshot[];
    serviceRequests?: JobSnapshot[];
  }) {
    for (const j of initial?.scheduledJobs || []) {
      this.scheduledJobs.set(j.id, { ...j, version: j.version ?? 1 });
    }
    for (const r of initial?.serviceRequests || []) {
      this.serviceRequests.set(r.id, { ...r, version: r.version ?? 1 });
    }
  }

  async getScheduledJobByIdOrSrId(id: string): Promise<JobSnapshot | null> {
    const direct = this.scheduledJobs.get(id);
    if (direct) return { ...direct };
    for (const job of this.scheduledJobs.values()) {
      if (job.serviceRequestId === id) {
        return { ...job };
      }
    }
    return null;
  }

  async getServiceRequestById(id: string): Promise<JobSnapshot | null> {
    const direct = this.serviceRequests.get(id);
    return direct ? { ...direct } : null;
  }

  async saveScheduledJob(
    id: string,
    updated: JobSnapshot,
    expectedVersion?: number | null,
    expectedUpdatedAt?: string | null
  ): Promise<JobSnapshot> {
    const current = this.scheduledJobs.get(id);
    if (!current) {
      throw new JobApiError(`ScheduledJob '${id}' not found`, 404, 'NOT_FOUND');
    }
    if (
      expectedVersion !== undefined &&
      expectedVersion !== null &&
      (current.version ?? 1) !== expectedVersion
    ) {
      throw new OptimisticLockConflictError(
        `Concurrent modification on ScheduledJob '${id}'`,
        { ...current },
        { expectedVersion, actualVersion: current.version ?? 1 }
      );
    }
    if (
      expectedUpdatedAt &&
      current.updatedAt &&
      current.updatedAt !== expectedUpdatedAt
    ) {
      throw new OptimisticLockConflictError(
        `Stale updatedAt on ScheduledJob '${id}'`,
        { ...current },
        { expectedUpdatedAt, actualUpdatedAt: current.updatedAt }
      );
    }
    const copy = { ...updated };
    this.scheduledJobs.set(id, copy);
    return { ...copy };
  }

  async saveServiceRequest(
    id: string,
    updated: JobSnapshot,
    expectedVersion?: number | null,
    expectedUpdatedAt?: string | null
  ): Promise<JobSnapshot> {
    const current = this.serviceRequests.get(id);
    if (!current) {
      throw new JobApiError(`ServiceRequest '${id}' not found`, 404, 'NOT_FOUND');
    }
    if (
      expectedVersion !== undefined &&
      expectedVersion !== null &&
      (current.version ?? 1) !== expectedVersion
    ) {
      throw new OptimisticLockConflictError(
        `Concurrent modification on ServiceRequest '${id}'`,
        { ...current },
        { expectedVersion, actualVersion: current.version ?? 1 }
      );
    }
    if (
      expectedUpdatedAt &&
      current.updatedAt &&
      current.updatedAt !== expectedUpdatedAt
    ) {
      throw new OptimisticLockConflictError(
        `Stale updatedAt on ServiceRequest '${id}'`,
        { ...current },
        { expectedUpdatedAt, actualUpdatedAt: current.updatedAt }
      );
    }
    const copy = { ...updated };
    this.serviceRequests.set(id, copy);
    return { ...copy };
  }
}
