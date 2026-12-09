import assert from 'node:assert';
import {
  JOB_STATUS_TRANSITIONS,
  getAllowedStatusActions,
  validateStatusTransition,
  type JobSnapshot,
} from '../jobStateMachine.ts';
import {
  buildConflictFieldDiffs,
  detectConcurrentJobChanges,
  executeAtomicStatusMutation,
  type AtomicStatusState,
} from '../jobLifecycleHelpers.ts';
import {
  InMemoryJobRepository,
  handleJobDetailsPatchEndpoint,
  handleJobStatusPatchEndpoint,
} from '../../services/jobController.ts';

async function runTests() {
  console.log('--- Running Job Lifecycle Hardening Edge-Case Tests ---');

  // =========================================================================
  // ISSUE 1: Out-of-order status jumps & FSM guards
  // =========================================================================
  {
    // Verify centralized transition matrix
    assert.deepStrictEqual(JOB_STATUS_TRANSITIONS.Scheduled, [
      'InProgress',
      'Cancelled',
      'Unassigned',
    ]);
    assert.deepStrictEqual(JOB_STATUS_TRANSITIONS.InProgress, [
      'Completed',
      'Cancelled',
    ]);
    assert.deepStrictEqual(JOB_STATUS_TRANSITIONS.Completed, ['Reopened']);
    assert.deepStrictEqual(JOB_STATUS_TRANSITIONS.Cancelled, ['Reopened']);

    const repo = new InMemoryJobRepository({
      scheduledJobs: [
        {
          id: 'job-101',
          serviceRequestId: 'sr-101',
          techId: 'tech-1',
          status: 'Scheduled',
          notes: 'Initial dispatch notes',
          version: 1,
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ],
      serviceRequests: [
        {
          id: 'sr-101',
          client: 'Acme Corp',
          service: 'Main Water Line Leak',
          location: '123 Main St',
          status: 'Assigned',
          assignedTechnicianId: 'tech-1',
          version: 1,
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ],
    });

    // 1a. Out-of-order jump: Scheduled -> Completed must be rejected (422)
    const skipRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'Completed',
      expectedVersion: 1,
      role: 'Technician',
      confirmed: true,
    });
    assert.strictEqual(skipRes.statusCode, 422, 'Scheduled -> Completed should return 422');
    const skipBody = skipRes.body as { success: boolean; code: string; error: string };
    assert.strictEqual(skipBody.success, false);
    assert.strictEqual(skipBody.code, 'INVALID_STATUS_TRANSITION');
    assert.ok(skipBody.error.includes('Scheduled'));
    assert.ok(skipBody.error.includes('Completed'));

    // Verify DB record remained untouched at Scheduled v1
    const unchanged = await repo.getScheduledJobByIdOrSrId('job-101');
    assert.strictEqual(unchanged?.status, 'Scheduled');
    assert.strictEqual(unchanged?.version, 1);

    // 1b. Role-based UI guards for Scheduled state:
    //     - Technician sees Start Job, does NOT see Completed or Admin-only Cancel Job by default
    //     - Admin sees Cancel Job and explicit-override Start Job
    const scheduledTechActions = getAllowedStatusActions('Scheduled', 'Technician');
    assert.strictEqual(
      scheduledTechActions.some((a) => a.targetStatus === 'Completed'),
      false,
      'Completed button must not be offered when job is Scheduled'
    );
    assert.strictEqual(
      scheduledTechActions.some((a) => a.targetStatus === 'InProgress'),
      true,
      'Start Job must be offered when job is Scheduled'
    );
    assert.strictEqual(
      scheduledTechActions.some((a) => a.targetStatus === 'Cancelled'),
      false,
      'Cancel Job must be hidden from Technicians by default'
    );

    const scheduledAdminActions = getAllowedStatusActions('Scheduled', 'Admin');
    const adminCancelAction = scheduledAdminActions.find((a) => a.targetStatus === 'Cancelled');
    const adminStartAction = scheduledAdminActions.find((a) => a.targetStatus === 'InProgress');
    assert.strictEqual(adminCancelAction?.authorized, true, 'Admin can cancel Scheduled job');
    assert.strictEqual(adminStartAction?.isOverride, true, 'Admin Start Job is marked as an override');

    // 1b-role. Technician attempting Cancelled without authorization must be rejected (422)
    const techCancelRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'Cancelled',
      expectedVersion: 1,
      role: 'Technician',
      confirmed: true,
      reason: 'Customer did not answer door',
    });
    assert.strictEqual(techCancelRes.statusCode, 422);
    assert.strictEqual((techCancelRes.body as { code: string }).code, 'UNAUTHORIZED_TRANSITION');

    // 1c. Cancellation without reason must be rejected (422)
    const cancelNoReason = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'Cancelled',
      expectedVersion: 1,
      role: 'Admin',
      confirmed: true,
      reason: '   ',
    });
    assert.strictEqual(cancelNoReason.statusCode, 422);
    assert.strictEqual((cancelNoReason.body as { code: string }).code, 'REASON_REQUIRED');

    // 1d. Valid flow: Scheduled -> InProgress -> Completed
    const startRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'InProgress',
      expectedVersion: 1,
      role: 'Technician',
      confirmed: true,
    });
    assert.strictEqual(startRes.statusCode, 200);
    const startedJob = (startRes.body as { job: { status: string; version: number } }).job;
    assert.strictEqual(startedJob.status, 'InProgress');
    assert.strictEqual(startedJob.version, 2);

    const completeRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'Completed',
      expectedVersion: 2,
      role: 'Technician',
      confirmed: true,
      reason: 'Pipe replaced and pressure tested',
    });
    assert.strictEqual(completeRes.statusCode, 200);
    const completedJob = (completeRes.body as { job: { status: string; version: number } }).job;
    assert.strictEqual(completedJob.status, 'Completed');
    assert.strictEqual(completedJob.version, 3);

    // 1e. Mutating a Completed job directly (Completed -> InProgress or detail PATCH) must be rejected (409)
    const mutateCompleted = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'InProgress',
      expectedVersion: 3,
      role: 'Admin',
      confirmed: true,
    });
    assert.strictEqual(mutateCompleted.statusCode, 409);
    assert.strictEqual(
      (mutateCompleted.body as { code: string }).code,
      'TERMINAL_STATUS_LOCKED'
    );

    const patchCompleted = await handleJobDetailsPatchEndpoint(repo, {
      jobId: 'job-101',
      patch: { notes: 'Attempting silent edit on completed job' },
      expectedVersion: 3,
      role: 'Technician',
    });
    assert.strictEqual(patchCompleted.statusCode, 409);
    assert.strictEqual(
      (patchCompleted.body as { code: string }).code,
      'TERMINAL_STATUS_LOCKED'
    );

    // 1f. Restricted Reopen: Technician without authorization rejected (422), Admin with reason succeeds (200)
    const unauthReopen = validateStatusTransition('Completed', 'Reopened', {
      role: 'Technician',
      reason: 'Need to check again',
      confirmed: true,
    });
    assert.strictEqual(unauthReopen.valid, false);
    assert.strictEqual(unauthReopen.code, 'UNAUTHORIZED_TRANSITION');

    const techUiActionsOnCompletedHidden = getAllowedStatusActions('Completed', 'Technician');
    assert.strictEqual(techUiActionsOnCompletedHidden.length, 0);

    const techUiActionsOnCompletedAll = getAllowedStatusActions('Completed', 'Technician', {
      includeUnauthorized: true,
    });
    assert.strictEqual(techUiActionsOnCompletedAll[0]?.authorized, false);

    const adminReopenRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-101',
      targetStatus: 'Reopened',
      expectedVersion: 3,
      role: 'Admin',
      confirmed: true,
      reason: 'Customer reported secondary drip at shutoff valve',
      authorizedToReopen: true,
    });
    assert.strictEqual(adminReopenRes.statusCode, 200);
    const reopenedJob = (adminReopenRes.body as { job: { status: string; version: number } }).job;
    assert.strictEqual(reopenedJob.status, 'Reopened');
    assert.strictEqual(reopenedJob.version, 4);

    console.log('✓ Issue 1: Out-of-order jumps, terminal locks, and restricted reopen tests passed');
  }

  // =========================================================================
  // ISSUE 2: Simulated 500 failure rollback & double-click race prevention
  // =========================================================================
  {
    let state: AtomicStatusState = {
      confirmedStatus: 'Scheduled',
      displayStatus: 'Scheduled',
      isUpdating: false,
      error: null,
      lastFailedTarget: null,
    };

    const getState = () => state;
    const setState = (updater: (prev: AtomicStatusState) => AtomicStatusState) => {
      state = updater(state);
    };

    // 2a. Simulated 500 Internal Server Error with optimistic preview -> strict rollback
    let observedDisplayDuringFlight = '';
    const failResult = await executeAtomicStatusMutation(
      getState,
      setState,
      'InProgress',
      async () => {
        observedDisplayDuringFlight = state.displayStatus;
        assert.strictEqual(state.isUpdating, true, 'Controls must be locked while in-flight');
        throw new Error('HTTP 500: Internal Server Error');
      },
      { optimistic: true }
    );

    assert.strictEqual(observedDisplayDuringFlight, 'InProgress');
    assert.strictEqual(failResult.ok, false);
    assert.strictEqual(
      state.displayStatus,
      'Scheduled',
      'Display badge MUST roll back to previous confirmed state on 500 error'
    );
    assert.strictEqual(state.confirmedStatus, 'Scheduled');
    assert.strictEqual(state.isUpdating, false);
    assert.strictEqual(state.lastFailedTarget, 'InProgress');
    assert.ok(state.error?.includes('500'));

    // 2b. Double-click race prevention: second concurrent call must be ignored
    let backendCallCount = 0;
    let resolveInFlight!: (val: { status: string }) => void;
    const firstFlight = executeAtomicStatusMutation(
      getState,
      setState,
      'InProgress',
      () => {
        backendCallCount += 1;
        return new Promise<{ status: string }>((resolve) => {
          resolveInFlight = resolve;
        });
      }
    );

    const duplicateClick = await executeAtomicStatusMutation(
      getState,
      setState,
      'InProgress',
      async () => {
        backendCallCount += 1;
        return { status: 'InProgress' };
      }
    );

    assert.strictEqual(duplicateClick.ignoredDueToInFlight, true);
    assert.strictEqual(backendCallCount, 1, 'Double-click must not dispatch a second API request');

    resolveInFlight({ status: 'InProgress' });
    const firstResult = await firstFlight;
    assert.strictEqual(firstResult.ok, true);
    assert.strictEqual(state.confirmedStatus, 'InProgress');
    assert.strictEqual(state.displayStatus, 'InProgress');
    assert.strictEqual(state.error, null);

    console.log('✓ Issue 2: Simulated 500 failure rollback & double-click race guard tests passed');
  }

  // =========================================================================
  // ISSUE 3: Stale-version 409 conflict & concurrent dispatcher changes
  // =========================================================================
  {
    const initialUpdatedAt = '2026-12-07T09:00:00.000Z';
    const repo = new InMemoryJobRepository({
      scheduledJobs: [
        {
          id: 'job-202',
          serviceRequestId: 'sr-202',
          techId: 'tech-1',
          status: 'Scheduled',
          scheduledDate: '2026-12-07',
          startHour: 10,
          notes: 'Original job notes',
          version: 1,
          updatedAt: initialUpdatedAt,
        },
      ],
      serviceRequests: [
        {
          id: 'sr-202',
          client: 'Baker Industries',
          service: 'AC Compressor Making Noise',
          location: '456 Industrial Pkwy',
          status: 'Assigned',
          assignedTechnicianId: 'tech-1',
          notes: 'Original job notes',
          version: 1,
          updatedAt: initialUpdatedAt,
        },
      ],
    });

    // Technician opened job at v1 and has unsaved local notes
    const technicianStaleVersion = 1;
    const technicianUnsavedComment = 'Inspecting compressor bearings; need replacement relay';

    // Dispatcher concurrently reassigns the job to tech-2 and reschedules to 14:00 (v1 -> v2)
    const dispatcherPatch = await handleJobDetailsPatchEndpoint(repo, {
      jobId: 'job-202',
      patch: {
        techId: 'tech-2',
        assignedTechnicianId: 'tech-2',
        startHour: 14,
      },
      expectedVersion: 1,
      role: 'Admin',
    });
    assert.strictEqual(dispatcherPatch.statusCode, 200);
    const updatedByDispatcher = (dispatcherPatch.body as { job: Record<string, unknown> }).job;
    assert.strictEqual(updatedByDispatcher.version, 2);
    assert.strictEqual(updatedByDispatcher.techId, 'tech-2');

    // Technician now tries to Start Job using stale expectedVersion: 1 -> MUST return 409 Conflict
    const techConflictRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-202',
      targetStatus: 'InProgress',
      expectedVersion: technicianStaleVersion,
      role: 'Technician',
      confirmed: true,
    });
    assert.strictEqual(techConflictRes.statusCode, 409, 'Stale version must return HTTP 409 Conflict');
    const conflictBody = techConflictRes.body as {
      success: boolean;
      code: string;
      error: string;
      latestJob: JobSnapshot;
    };
    assert.strictEqual(conflictBody.success, false);
    assert.strictEqual(conflictBody.code, 'VERSION_CONFLICT');
    assert.ok(conflictBody.latestJob, '409 response must return latest server payload');
    assert.strictEqual(conflictBody.latestJob.version, 2);
    assert.strictEqual(conflictBody.latestJob.techId, 'tech-2');
    assert.strictEqual(conflictBody.latestJob.status, 'Scheduled');

    // Verify dispatcher's reassignment was NOT overwritten
    const serverRecord = await repo.getScheduledJobByIdOrSrId('job-202');
    assert.strictEqual(serverRecord?.techId, 'tech-2');
    assert.strictEqual(serverRecord?.status, 'Scheduled');
    assert.strictEqual(serverRecord?.version, 2);

    // Verify stale updatedAt timestamp check also returns 409 Conflict
    const staleTimestampRes = await handleJobDetailsPatchEndpoint(repo, {
      jobId: 'job-202',
      patch: { notes: technicianUnsavedComment },
      expectedUpdatedAt: initialUpdatedAt,
      role: 'Technician',
    });
    assert.strictEqual(staleTimestampRes.statusCode, 409);
    assert.strictEqual(
      (staleTimestampRes.body as { code: string }).code,
      'VERSION_CONFLICT'
    );

    // Verify Review Changes diff builder preserves technician's unsaved notes
    const diffs = buildConflictFieldDiffs(
      {
        status: 'InProgress',
        techId: 'tech-1',
        startHour: 10,
        comment: technicianUnsavedComment,
      },
      conflictBody.latestJob,
      (id) => (id === 'tech-1' ? 'David Miller' : 'Sarah Connor')
    );
    assert.ok(diffs.some((d) => d.field === 'techId' && d.serverValue === 'Sarah Connor'));
    assert.ok(diffs.some((d) => d.field === 'notes' && d.localValue === technicianUnsavedComment));

    // Verify focus-sync concurrent change detector warns on reassignment & cancellation
    const reassignReport = detectConcurrentJobChanges(
      {
        id: 'job-202',
        status: 'Scheduled',
        techId: 'tech-1',
        scheduledDate: '2026-12-07',
        startHour: 10,
        version: 1,
      },
      conflictBody.latestJob,
      (id) => (id === 'tech-2' ? 'Sarah Connor' : id)
    );
    assert.strictEqual(reassignReport.wasReassigned, true);
    assert.strictEqual(reassignReport.wasRescheduled, true);
    assert.ok(reassignReport.summaryMessages.some((m) => m.includes('Sarah Connor')));

    // Dispatcher cancels job -> focus-sync detector flags wasCancelled immediately
    const cancelRes = await handleJobStatusPatchEndpoint(repo, {
      jobId: 'job-202',
      targetStatus: 'Cancelled',
      expectedVersion: 2,
      role: 'Admin',
      confirmed: true,
      reason: 'Client postponed',
    });
    assert.strictEqual(cancelRes.statusCode, 200);
    const cancelledJob = (cancelRes.body as { job: JobSnapshot }).job;

    const cancelReport = detectConcurrentJobChanges(
      {
        id: 'job-202',
        status: 'Scheduled',
        techId: 'tech-2',
        version: 2,
      },
      cancelledJob
    );
    assert.strictEqual(cancelReport.wasCancelled, true);
    assert.ok(
      cancelReport.summaryMessages.some((m) => m.toLowerCase().includes('cancelled'))
    );

    console.log('✓ Issue 3: Stale-version 409 conflict, diff review, & focus-sync warning tests passed');
  }

  console.log('--- ALL JOB LIFECYCLE HARDENING TESTS PASSED SUCCESSFULLY ---');
}

runTests().catch((err) => {
  console.error('Test suite failed:', err);
  process.exit(1);
});
