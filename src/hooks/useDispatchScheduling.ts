import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { Schema } from '../../amplify/data/resource';
import {
  getAllowedStatusActions,
  isOptimisticLockConflictError,
  isTerminalJobStatus,
  getStatusDisplayLabel,
  normalizeJobStatus,
  toServiceRequestStatus,
  validateStatusTransition,
  type ActorRole,
  type AllowedStatusAction,
  type CanonicalJobStatus,
  type JobSnapshot,
} from '../utils/jobStateMachine';
import {
  formatDisplayDate,
  formatHourToString,
  formatTimeSlot,
  parseDurationHours,
  parseStartHour,
  findTechnicianConflict,
  isPastDateTime,
  resolveRequestSchedule,
  resolveRequestTimeForGridHour,
} from '../utils/jobHelpers';
import { formatJobNumber } from '../utils/formatters';
import { validateRequiredText } from '../utils/validation';
import { sendDispatchNotification } from '../utils/dispatchNotifications';
import {
  isValidChecklistItem,
  mapChecklistItem,
  type ChecklistItem as DispatchChecklistItem,
} from '../utils/checklistHelpers';

type ServiceRequestRecord = Schema['ServiceRequest']['type'];
type ScheduledJobRecord = Schema['ScheduledJob']['type'];
type TechnicianRecord = Schema['Technician']['type'];
type ClientRecord = Schema['Client']['type'];

type MutationOptions = {
  expectedVersion?: number;
  expectedUpdatedAt?: string;
  role?: ActorRole;
  confirmed?: boolean;
  skipFsmValidation?: boolean;
};

type TransitionOptions = {
  targetStatus: CanonicalJobStatus;
  expectedVersion?: number;
  expectedUpdatedAt?: string;
  reason?: string;
  role?: ActorRole;
  confirmed?: boolean;
  authorizedToReopen?: boolean;
};

export interface SelectedJobRelationsState {
  technicianPhotos: Array<{ id: string; url: string; name?: string }>;
  comments: Array<{ id: string; text: string; author?: string; createdAt?: string }>;
  checklistItems: DispatchChecklistItem[];
}

export interface ConflictModalState {
  open: boolean;
  latestJob: JobSnapshot | null;
  message: string;
}

export interface PendingScheduleDropState {
  request: ServiceRequestRecord;
  existingJob?: ScheduledJobRecord;
  techId: string;
  originalDate: string;
  originalStartHour: number;
  originalRequestTime: string;
  dropDate: string;
  dropStartHour: number;
  dropRequestTime: string;
  duration: number;
  origIsPast: boolean;
  dropIsPast: boolean;
}

export interface ExecuteRequestAssignmentParams {
  request: ServiceRequestRecord;
  existingJob?: ScheduledJobRecord;
  techId: string;
  targetDate: string;
  targetStartHour: number;
  targetRequestTime: string;
  jobDuration: number;
  switchCalendarToDate?: boolean;
  pastCheckByTimeString?: boolean;
}

export interface UseDispatchSchedulingParams {
  role: ActorRole | null | undefined;
  adminDisplayName: string;
  selectedDate: string;
  serviceRequests: ServiceRequestRecord[];
  scheduledJobs: ScheduledJobRecord[];
  technicians: TechnicianRecord[];
  clients: ClientRecord[];
  selectedRequest: string | null;
  selectedServiceReq: ServiceRequestRecord | null | undefined;
  rightPanelJob: ScheduledJobRecord | null | undefined;
  syncedBaseline: JobSnapshot | null;
  editService: string;
  editPriority: 'high' | 'medium' | 'low';
  editLocation: string;
  editNotes: string;
  editType: 'Emergency' | 'WebRequest' | 'Scheduled';
  editTechnicianId: string;
  editStatus: string;
  isUpdatingStatus: boolean;
  jobIdToDelete: string | null;
  checklistModalJobId: string | null;
  checklistDraftItems: DispatchChecklistItem[];
  getTechnicianName: (techId?: string | null) => string;
  showNotification_: (message: string, type?: 'success' | 'error' | 'warning') => void;
  handleJobSelect: (reqId: string) => void;
  resyncDispatchData: () => Promise<void>;
  refetchScheduledJobs: () => Promise<unknown>;
  refetchServiceRequests: () => Promise<unknown>;
  updateServiceRequest: (
    id: string,
    patch: Partial<ServiceRequestRecord>,
    options?: MutationOptions
  ) => Promise<unknown>;
  deleteServiceRequest: (id: string) => Promise<unknown>;
  createScheduledJob: (
    data: {
      techId: string;
      serviceRequestId: string;
      startHour: number;
      duration: number;
      status?: 'Scheduled' | 'InProgress' | 'Completed' | 'Cancelled';
      notes?: string;
      scheduledDate?: string;
      jobNumber?: string;
      technicianOwner?: string;
    }
  ) => Promise<{ id?: string | null } | null | undefined>;
  updateScheduledJob: (
    id: string,
    patch: Partial<ScheduledJobRecord>,
    options?: MutationOptions
  ) => Promise<unknown>;
  deleteScheduledJob: (id: string) => Promise<unknown>;
  transitionJobStatus: (
    id: string,
    options: TransitionOptions
  ) => Promise<{ merged: JobSnapshot }>;
  setIsSaving: Dispatch<SetStateAction<boolean>>;
  setIsDragging: Dispatch<SetStateAction<boolean>>;
  setEditErrors: Dispatch<SetStateAction<{ service?: string; location?: string }>>;
  setEditStatus: Dispatch<SetStateAction<string>>;
  setSyncedBaseline: Dispatch<SetStateAction<JobSnapshot | null>>;
  setSyncedServiceReqKey: Dispatch<SetStateAction<string | null>>;
  setHasRemoteUpdateBanner: Dispatch<SetStateAction<boolean>>;
  setConfirmModalAction: Dispatch<SetStateAction<AllowedStatusAction | null>>;
  setConflictModalState: Dispatch<SetStateAction<ConflictModalState>>;
  setIsUpdatingStatus: Dispatch<SetStateAction<boolean>>;
  setPendingTargetStatus: Dispatch<SetStateAction<CanonicalJobStatus | null>>;
  setStatusError: Dispatch<SetStateAction<string | null>>;
  setLastFailedStatusAction: Dispatch<
    SetStateAction<{ targetStatus: CanonicalJobStatus; reason?: string } | null>
  >;
  setSelectedRequest: Dispatch<SetStateAction<string | null>>;
  setSelectedDate: (val: string | ((prev: string) => string)) => void;
  setRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  setIsDeleteModalOpen: Dispatch<SetStateAction<boolean>>;
  setJobIdToDelete: Dispatch<SetStateAction<string | null>>;
  setSelectedJobRelations: Dispatch<SetStateAction<SelectedJobRelationsState | null>>;
  setChecklistDraftItems: Dispatch<SetStateAction<DispatchChecklistItem[]>>;
  setChecklistModalOpen: Dispatch<SetStateAction<boolean>>;
  setPendingScheduleDrop: Dispatch<SetStateAction<PendingScheduleDropState | null>>;
}

export function useDispatchScheduling({
  role,
  adminDisplayName,
  selectedDate,
  serviceRequests,
  scheduledJobs,
  technicians,
  clients,
  selectedRequest,
  selectedServiceReq,
  rightPanelJob,
  syncedBaseline,
  editService,
  editPriority,
  editLocation,
  editNotes,
  editType,
  editTechnicianId,
  editStatus,
  isUpdatingStatus,
  jobIdToDelete,
  checklistModalJobId,
  checklistDraftItems,
  getTechnicianName,
  showNotification_,
  handleJobSelect,
  resyncDispatchData,
  refetchScheduledJobs,
  refetchServiceRequests,
  updateServiceRequest,
  deleteServiceRequest,
  createScheduledJob,
  updateScheduledJob,
  deleteScheduledJob,
  transitionJobStatus,
  setIsSaving,
  setIsDragging,
  setEditErrors,
  setEditStatus,
  setSyncedBaseline,
  setSyncedServiceReqKey,
  setHasRemoteUpdateBanner,
  setConfirmModalAction,
  setConflictModalState,
  setIsUpdatingStatus,
  setPendingTargetStatus,
  setStatusError,
  setLastFailedStatusAction,
  setSelectedRequest,
  setSelectedDate,
  setRightPanelOpen,
  setIsDeleteModalOpen,
  setJobIdToDelete,
  setSelectedJobRelations,
  setChecklistDraftItems,
  setChecklistModalOpen,
  setPendingScheduleDrop,
}: UseDispatchSchedulingParams) {
  const handleSave = useCallback(async () => {
    if (!selectedServiceReq) return;

    const serviceErr = validateRequiredText(editService, 'Service description', 2);
    const locationErr = validateRequiredText(editLocation, 'Location', 2);
    if (serviceErr || locationErr) {
      setEditErrors({ service: serviceErr, location: locationErr });
      showNotification_(serviceErr || locationErr || 'Please fix required fields before saving', 'error');
      return;
    }

    setEditErrors({});
    const trimmedService = editService.trim();
    const trimmedLocation = editLocation.trim();
    const trimmedNotes = editNotes.trim();

    const confirmedServerStatus =
      (selectedServiceReq.status as string) === 'Cancelled'
        ? 'Cancelled'
        : rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
    const confirmedSelectStatus = toServiceRequestStatus(
      normalizeJobStatus(confirmedServerStatus)
    );

    if (normalizeJobStatus(editStatus) !== normalizeJobStatus(confirmedServerStatus)) {
      const transitionCheck = validateStatusTransition(
        confirmedServerStatus,
        editStatus,
        {
          role: role ?? 'Admin',
          confirmed: editStatus === 'Unassigned',
          authorizedToReopen: true,
        }
      );
      if (!transitionCheck.valid) {
        if (
          transitionCheck.code === 'CONFIRMATION_REQUIRED' ||
          transitionCheck.code === 'REASON_REQUIRED'
        ) {
          const matchingAction = getAllowedStatusActions(confirmedServerStatus, role ?? 'Admin', {
            includeUnassign: true,
          }).find((a) => a.targetStatus === normalizeJobStatus(editStatus));
          if (matchingAction) {
            setConfirmModalAction(matchingAction);
            return;
          }
        }
        setEditStatus(confirmedSelectStatus);
        showNotification_(transitionCheck.error || 'Invalid status transition.', 'error');
        return;
      }
    }

    try {
      setIsSaving(true);
      const associated = scheduledJobs.find(
        (job) =>
          job.serviceRequestId === selectedServiceReq.id ||
          job.id === selectedServiceReq.id ||
          job.id === selectedRequest ||
          job.serviceRequestId === selectedRequest
      );
      const effectiveTechIdToSave =
        editStatus === 'Unassigned' ? '' : editTechnicianId.trim();

      if (
        !effectiveTechIdToSave &&
        (editStatus === 'Assigned' ||
          editStatus === 'InProgress' ||
          editStatus === 'Completed')
      ) {
        showNotification_(
          'Please select an assigned technician or set status to Unassigned.',
          'error'
        );
        return;
      }

      if (!associated && effectiveTechIdToSave) {
        const resolved = resolveRequestSchedule(selectedServiceReq, null, selectedDate);
        if (isPastDateTime(resolved.effectiveOriginalDate, resolved.originalRequestTime)) {
          showNotification_(
            'Invalid time slot: Cannot schedule a job on a past date or time.',
            'warning'
          );
          return;
        }
        const conflict = findTechnicianConflict({
          techId: effectiveTechIdToSave,
          scheduledDate: resolved.effectiveOriginalDate,
          startHour: resolved.originalStartHour,
          duration: resolved.duration,
          excludeServiceRequestId: selectedServiceReq.id,
          scheduledJobs,
        });
        if (conflict.hasConflict && conflict.conflictingJob) {
          const techName = getTechnicianName(effectiveTechIdToSave);
          showNotification_(
            `Scheduling conflict: ${techName} is already booked (${conflict.formattedSlot || ''}) on ${resolved.effectiveOriginalDate}.`,
            'warning'
          );
          return;
        }
      } else if (
        associated &&
        effectiveTechIdToSave &&
        effectiveTechIdToSave !== associated.techId
      ) {
        const targetDate = associated.scheduledDate || selectedDate;
        const targetHour =
          associated.startHour ?? parseStartHour(selectedServiceReq.requestTime);
        const targetDur =
          associated.duration ?? parseDurationHours(selectedServiceReq.estimatedDuration);
        const conflict = findTechnicianConflict({
          techId: effectiveTechIdToSave,
          scheduledDate: targetDate,
          startHour: targetHour,
          duration: targetDur,
          excludeJobId: associated.id,
          excludeServiceRequestId: selectedServiceReq.id,
          scheduledJobs,
        });
        if (conflict.hasConflict && conflict.conflictingJob) {
          const techName = getTechnicianName(effectiveTechIdToSave);
          showNotification_(
            `Scheduling conflict: ${techName} is already booked (${conflict.formattedSlot || ''}) on ${targetDate}.`,
            'warning'
          );
          return;
        }
      }

      const prevServiceReqSnapshot: Partial<ServiceRequestRecord> = {
        service: selectedServiceReq.service,
        priority: selectedServiceReq.priority,
        location: selectedServiceReq.location,
        notes: selectedServiceReq.notes,
        type: selectedServiceReq.type,
        status: selectedServiceReq.status,
        assignedTechnicianId: selectedServiceReq.assignedTechnicianId,
      };

      let expectedVersion = syncedBaseline?.version ?? undefined;
      let expectedUpdatedAt = syncedBaseline?.updatedAt ?? undefined;
      const statusChanged =
        normalizeJobStatus(editStatus) !== normalizeJobStatus(confirmedServerStatus);

      if (statusChanged && editStatus !== 'Unassigned' && (associated || !effectiveTechIdToSave)) {
        const transitionRes = await transitionJobStatus(
          associated?.id || selectedServiceReq.id!,
          {
            targetStatus: normalizeJobStatus(editStatus),
            expectedVersion,
            expectedUpdatedAt,
            role: role ?? 'Admin',
            confirmed: true,
            authorizedToReopen: true,
          }
        );
        expectedVersion = transitionRes.merged.version ?? undefined;
        expectedUpdatedAt = transitionRes.merged.updatedAt ?? undefined;
      }

      const reqExistsInSr = serviceRequests.some((r) => r.id === selectedServiceReq.id);
      let didUpdateServiceRequest = false;
      if (reqExistsInSr) {
        await updateServiceRequest(
          selectedServiceReq.id!,
          {
            service: trimmedService,
            priority: editPriority,
            location: trimmedLocation,
            notes: trimmedNotes,
            type: editType,
            ...(editStatus === 'Unassigned'
              ? { status: 'Unassigned', assignedTechnicianId: null }
              : !statusChanged
              ? {
                  status: confirmedSelectStatus as ServiceRequestRecord['status'],
                  assignedTechnicianId:
                    effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || null,
                }
              : {
                  status: editStatus as ServiceRequestRecord['status'],
                  assignedTechnicianId:
                    effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || null,
                }),
          },
          {
            expectedVersion: associated || statusChanged ? undefined : expectedVersion,
            expectedUpdatedAt: associated || statusChanged ? undefined : expectedUpdatedAt,
            role: role ?? 'Admin',
            confirmed: true,
            skipFsmValidation: true,
          }
        );
        didUpdateServiceRequest = true;
      }

      if (associated) {
        if (editStatus === 'Unassigned') {
          try {
            const linkedSchedJobs = scheduledJobs.filter(
              (j) =>
                j.id === associated.id ||
                (selectedServiceReq.id && j.serviceRequestId === selectedServiceReq.id)
            );
            for (const lj of linkedSchedJobs) {
              if (lj.id) {
                await deleteScheduledJob(lj.id);
              }
            }
          } catch (deleteJobError) {
            let rolledBack = false;
            if (didUpdateServiceRequest) {
              try {
                await updateServiceRequest(selectedServiceReq.id!, prevServiceReqSnapshot, {
                  role: role ?? 'Admin',
                  confirmed: true,
                  skipFsmValidation: true,
                });
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to restore ServiceRequest after deleteScheduledJob failure:',
                  rollbackError
                );
              }
            }
            await resyncDispatchData();
            setEditStatus(confirmedSelectStatus);
            const deleteErrMsg =
              deleteJobError instanceof Error
                ? deleteJobError.message
                : 'Failed to delete scheduled job';
            showNotification_(
              rolledBack
                ? `Unassign failed at deleteScheduledJob (${deleteErrMsg}). ServiceRequest changes were rolled back.`
                : `Unassign failed at deleteScheduledJob (${deleteErrMsg}). Authoritative state was resynced.`,
              'error'
            );
            return;
          }
        } else {
          let finalScheduledNotes = trimmedNotes;
          if (associated.notes && !trimmedNotes.startsWith('CHECKLIST:')) {
            try {
              const assocParsed: unknown = associated.notes.startsWith('CHECKLIST:')
                ? { checklist: JSON.parse(associated.notes.replace('CHECKLIST:', '')) }
                : JSON.parse(associated.notes);
              if (
                assocParsed &&
                typeof assocParsed === 'object' &&
                !Array.isArray(assocParsed) &&
                ('checklist' in assocParsed || 'checklistItems' in assocParsed)
              ) {
                finalScheduledNotes = JSON.stringify({
                  ...(assocParsed as Record<string, unknown>),
                  ...(trimmedNotes ? { initialNotes: trimmedNotes } : {}),
                });
              }
            } catch {
              // Keep trimmedNotes if associated.notes is plain text
            }
          }

          try {
            await updateScheduledJob(
              associated.id!,
              {
                ...(effectiveTechIdToSave ? { techId: effectiveTechIdToSave } : {}),
                notes: finalScheduledNotes,
              },
              {
                expectedVersion: statusChanged ? undefined : expectedVersion,
                expectedUpdatedAt: statusChanged ? undefined : expectedUpdatedAt,
                role: role ?? 'Admin',
                confirmed: true,
                skipFsmValidation: true,
              }
            );
          } catch (updateJobError) {
            let rolledBack = false;
            if (didUpdateServiceRequest) {
              try {
                await updateServiceRequest(selectedServiceReq.id!, prevServiceReqSnapshot, {
                  role: role ?? 'Admin',
                  confirmed: true,
                  skipFsmValidation: true,
                });
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to restore ServiceRequest after updateScheduledJob failure:',
                  rollbackError
                );
              }
            }
            await resyncDispatchData();
            setEditStatus(confirmedSelectStatus);
            if (isOptimisticLockConflictError(updateJobError)) {
              setConflictModalState({
                open: true,
                latestJob: updateJobError.latestJob ?? null,
                message:
                  'This job was updated remotely while you were editing. Your unsaved changes have been preserved.',
              });
            } else {
              const updateErrMsg =
                updateJobError instanceof Error
                  ? updateJobError.message
                  : 'Failed to update scheduled job';
              showNotification_(
                rolledBack
                  ? `Save failed at updateScheduledJob (${updateErrMsg}). ServiceRequest changes were rolled back.`
                  : `Save failed at updateScheduledJob (${updateErrMsg}). Authoritative state was resynced.`,
                'error'
              );
            }
            return;
          }
        }
      } else if (effectiveTechIdToSave && editStatus !== 'Unassigned' && editStatus !== 'Cancelled') {
        const resolved = resolveRequestSchedule(selectedServiceReq, null, selectedDate);
        const targetTech = technicians.find((t) => t.id === effectiveTechIdToSave);
        const targetTechSub =
          (targetTech as { cognitoSub?: string | null } | undefined)?.cognitoSub || undefined;
        const reqJobNumber =
          (selectedServiceReq as { jobNumber?: string | null }).jobNumber || undefined;
        await createScheduledJob({
          techId: effectiveTechIdToSave,
          serviceRequestId: selectedServiceReq.id!,
          startHour: resolved.originalStartHour,
          duration: resolved.duration,
          status: 'Scheduled',
          scheduledDate: resolved.effectiveOriginalDate,
          ...(reqJobNumber ? { jobNumber: reqJobNumber } : {}),
          ...(targetTechSub ? { technicianOwner: targetTechSub } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
        });
      }

      const effectiveTechId =
        editStatus === 'Unassigned'
          ? null
          : effectiveTechIdToSave || selectedServiceReq.assignedTechnicianId || associated?.techId;
      const techName = effectiveTechId ? getTechnicianName(effectiveTechId) : undefined;
      await sendDispatchNotification({
        action: 'status_update',
        clientLookupKey: selectedServiceReq.client,
        technicianId: effectiveTechId,
        clients,
        technicians,
        senderName: adminDisplayName,
        changesSummary: `Status updated to ${editStatus}, Service: ${editService}`,
        job: {
          id: selectedServiceReq.id || '',
          service: editService,
          client: selectedServiceReq.client,
          location: editLocation,
          type: editType,
          priority: editPriority,
          status: editStatus,
          scheduledDate: associated?.scheduledDate,
          requestTime: selectedServiceReq.requestTime,
          estimatedDuration: selectedServiceReq.estimatedDuration,
          assignedTechnicianName: techName,
          notes: editNotes,
        },
      });

      setSyncedServiceReqKey(null);
      setHasRemoteUpdateBanner(false);
      showNotification_('Work order saved successfully!', 'success');
    } catch (error: unknown) {
      console.error('Error saving work order:', error);
      if (isOptimisticLockConflictError(error)) {
        setConflictModalState({
          open: true,
          latestJob: error.latestJob ?? null,
          message:
            'This work order was modified remotely while you were editing. Your unsaved changes have been preserved.',
        });
      } else {
        showNotification_(
          error instanceof Error ? error.message : 'Failed to save work order',
          'error'
        );
      }
    } finally {
      setIsSaving(false);
    }
  }, [
    adminDisplayName,
    clients,
    createScheduledJob,
    deleteScheduledJob,
    editLocation,
    editNotes,
    editPriority,
    editService,
    editStatus,
    editTechnicianId,
    editType,
    getTechnicianName,
    resyncDispatchData,
    rightPanelJob,
    role,
    scheduledJobs,
    selectedDate,
    selectedRequest,
    selectedServiceReq,
    serviceRequests,
    setConflictModalState,
    setConfirmModalAction,
    setEditErrors,
    setEditStatus,
    setHasRemoteUpdateBanner,
    setIsSaving,
    setSyncedServiceReqKey,
    showNotification_,
    syncedBaseline,
    technicians,
    transitionJobStatus,
    updateScheduledJob,
    updateServiceRequest,
  ]);

  const executeDispatcherStatusTransition = useCallback(
    async (targetStatus: CanonicalJobStatus, reason?: string) => {
      if (!selectedServiceReq || isUpdatingStatus) return;
      const targetId = rightPanelJob?.id || selectedServiceReq.id;
      if (!targetId) return;

      setIsUpdatingStatus(true);
      setPendingTargetStatus(targetStatus);
      setStatusError(null);

      try {
        const result = await transitionJobStatus(targetId, {
          targetStatus,
          expectedVersion: syncedBaseline?.version ?? undefined,
          expectedUpdatedAt: syncedBaseline?.updatedAt ?? undefined,
          reason,
          role: role ?? 'Admin',
          confirmed: true,
          authorizedToReopen: true,
        });

        const nextStatus = result.merged.status || targetStatus;
        setEditStatus(toServiceRequestStatus(normalizeJobStatus(nextStatus)));
        setSyncedBaseline(result.merged);
        setConfirmModalAction(null);
        setLastFailedStatusAction(null);
        setHasRemoteUpdateBanner(false);
        await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);

        const effectiveTechId =
          targetStatus === 'Unassigned'
            ? null
            : selectedServiceReq.assignedTechnicianId || rightPanelJob?.techId;
        await sendDispatchNotification({
          action: 'status_update',
          clientLookupKey: selectedServiceReq.client,
          technicianId: effectiveTechId,
          clients,
          technicians,
          senderName: adminDisplayName,
          changesSummary: `Status updated to ${getStatusDisplayLabel(nextStatus)}${
            reason ? ` (${reason})` : ''
          }`,
          job: {
            id: selectedServiceReq.id || targetId,
            service: selectedServiceReq.service,
            client: selectedServiceReq.client,
            location: selectedServiceReq.location,
            type: selectedServiceReq.type,
            priority: selectedServiceReq.priority,
            status: nextStatus,
            scheduledDate: rightPanelJob?.scheduledDate,
            requestTime: selectedServiceReq.requestTime,
            estimatedDuration: selectedServiceReq.estimatedDuration,
            assignedTechnicianName: effectiveTechId
              ? getTechnicianName(effectiveTechId)
              : undefined,
            notes: selectedServiceReq.notes,
          },
        });

        showNotification_(`Status updated to ${getStatusDisplayLabel(nextStatus)}.`, 'success');
      } catch (err) {
        if (isOptimisticLockConflictError(err)) {
          setConfirmModalAction(null);
          setConflictModalState({
            open: true,
            latestJob: err.latestJob ?? null,
            message:
              'This job was updated by another user while you were changing status. Reload latest before trying again.',
          });
        } else {
          const msg =
            err instanceof Error ? err.message : 'Status update failed. Please retry.';
          setStatusError(msg);
          setLastFailedStatusAction({ targetStatus, reason });
          showNotification_(msg, 'error');
        }
      } finally {
        setIsUpdatingStatus(false);
        setPendingTargetStatus(null);
      }
    },
    [
      adminDisplayName,
      clients,
      getTechnicianName,
      isUpdatingStatus,
      refetchScheduledJobs,
      refetchServiceRequests,
      rightPanelJob,
      role,
      selectedServiceReq,
      setConflictModalState,
      setConfirmModalAction,
      setEditStatus,
      setHasRemoteUpdateBanner,
      setIsUpdatingStatus,
      setLastFailedStatusAction,
      setPendingTargetStatus,
      setStatusError,
      setSyncedBaseline,
      showNotification_,
      syncedBaseline,
      technicians,
      transitionJobStatus,
    ]
  );

  const handleSelectDispatcherStatusAction = useCallback(
    (action: AllowedStatusAction) => {
      if (isUpdatingStatus) return;
      setStatusError(null);
      if (action.requiresConfirmation) {
        setConfirmModalAction(action);
        return;
      }
      void executeDispatcherStatusTransition(action.targetStatus);
    },
    [executeDispatcherStatusTransition, isUpdatingStatus, setConfirmModalAction, setStatusError]
  );

  const handleConfirmDelete = useCallback(async () => {
    const targetId = jobIdToDelete || selectedServiceReq?.id;
    if (!targetId) {
      setIsDeleteModalOpen(false);
      setJobIdToDelete(null);
      return;
    }

    try {
      setIsSaving(true);
      const targetReq =
        serviceRequests.find((r) => r.id === targetId) || selectedServiceReq;
      const linkedJobs = scheduledJobs.filter(
        (job) => job.serviceRequestId === targetId || job.id === targetId
      );
      const primaryAssociated = linkedJobs[0];
      const linkedJobSnapshots = linkedJobs
        .filter((job): job is typeof job & { id: string } => Boolean(job.id))
        .map((job) => ({
          id: job.id,
          techId: job.techId,
          serviceRequestId: job.serviceRequestId,
          startHour: job.startHour ?? 8,
          duration: job.duration ?? 2,
          status: (
            job.status === 'InProgress' ||
            job.status === 'Completed' ||
            job.status === 'Cancelled'
              ? job.status
              : 'Scheduled'
          ) as 'Scheduled' | 'InProgress' | 'Completed' | 'Cancelled',
          notes: job.notes ?? undefined,
          scheduledDate: job.scheduledDate ?? undefined,
        }));

      const deletedJobSnapshots: typeof linkedJobSnapshots = [];
      for (const jobSnap of linkedJobSnapshots) {
        try {
          await deleteScheduledJob(jobSnap.id);
          deletedJobSnapshots.push(jobSnap);
        } catch (jobDeleteError) {
          let rolledBackCount = 0;
          for (const deletedSnap of deletedJobSnapshots) {
            try {
              await createScheduledJob({
                techId: deletedSnap.techId,
                serviceRequestId: deletedSnap.serviceRequestId,
                startHour: deletedSnap.startHour,
                duration: deletedSnap.duration,
                status: deletedSnap.status,
                ...(deletedSnap.notes ? { notes: deletedSnap.notes } : {}),
                ...(deletedSnap.scheduledDate
                  ? { scheduledDate: deletedSnap.scheduledDate }
                  : {}),
              });
              rolledBackCount += 1;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to restore deleted ScheduledJob during rollback:',
                rollbackError
              );
            }
          }
          await resyncDispatchData();
          const errMsg =
            jobDeleteError instanceof Error
              ? jobDeleteError.message
              : 'Failed to delete linked scheduled job';
          showNotification_(
            deletedJobSnapshots.length > 0 && rolledBackCount === deletedJobSnapshots.length
              ? `Delete stopped at deleteScheduledJob (${errMsg}). Previously deleted slots were rolled back; work order was not deleted.`
              : `Delete stopped at deleteScheduledJob (${errMsg}). Authoritative state was resynced; work order was not deleted.`,
            'error'
          );
          return;
        }
      }

      if (serviceRequests.some((r) => r.id === targetId)) {
        try {
          await deleteServiceRequest(targetId);
        } catch (srDeleteError) {
          let rolledBackCount = 0;
          for (const deletedSnap of deletedJobSnapshots) {
            try {
              await createScheduledJob({
                techId: deletedSnap.techId,
                serviceRequestId: deletedSnap.serviceRequestId,
                startHour: deletedSnap.startHour,
                duration: deletedSnap.duration,
                status: deletedSnap.status,
                ...(deletedSnap.notes ? { notes: deletedSnap.notes } : {}),
                ...(deletedSnap.scheduledDate
                  ? { scheduledDate: deletedSnap.scheduledDate }
                  : {}),
              });
              rolledBackCount += 1;
            } catch (rollbackError) {
              console.error(
                '[DispatchCenter] Failed to restore ScheduledJob after deleteServiceRequest failure:',
                rollbackError
              );
            }
          }
          await resyncDispatchData();
          const errMsg =
            srDeleteError instanceof Error
              ? srDeleteError.message
              : 'Failed to delete service request';
          showNotification_(
            deletedJobSnapshots.length === 0
              ? `Delete failed at deleteServiceRequest (${errMsg}). Authoritative state was resynced.`
              : rolledBackCount === deletedJobSnapshots.length
              ? `Delete failed at deleteServiceRequest (${errMsg}). Deleted scheduled job(s) were rolled back.`
              : `Delete failed at deleteServiceRequest (${errMsg}) and scheduled job rollback was incomplete. Authoritative state was resynced.`,
            'error'
          );
          return;
        }
      }

      if (targetReq) {
        await sendDispatchNotification({
          action: 'delete',
          clientLookupKey: targetReq.client,
          clients,
          technicians,
          senderName: adminDisplayName,
          deleteReason: 'Removed from dispatch calendar & service queue',
          notifyTechnician: false,
          job: {
            id: targetId,
            service: targetReq.service,
            client: targetReq.client,
            location: targetReq.location,
            scheduledDate: primaryAssociated?.scheduledDate,
            status: 'Cancelled',
            notes: targetReq.notes,
          },
        });
      }

      setSelectedRequest(null);
      setRightPanelOpen(false);
      setIsDeleteModalOpen(false);
      setJobIdToDelete(null);
      showNotification_('Work order deleted successfully.', 'success');
    } catch (err) {
      console.error('Error deleting service request:', err);
      showNotification_('Failed to delete work order', 'error');
    } finally {
      setIsSaving(false);
    }
  }, [
    adminDisplayName,
    clients,
    createScheduledJob,
    deleteScheduledJob,
    deleteServiceRequest,
    jobIdToDelete,
    resyncDispatchData,
    scheduledJobs,
    selectedServiceReq,
    serviceRequests,
    setIsDeleteModalOpen,
    setIsSaving,
    setJobIdToDelete,
    setRightPanelOpen,
    setSelectedRequest,
    showNotification_,
    technicians,
  ]);

  const handleChecklistSave = useCallback(
    async (savedItems?: DispatchChecklistItem[]) => {
      if (!checklistModalJobId) return;
      const rawItems = Array.isArray(savedItems) ? savedItems : checklistDraftItems;
      const items = rawItems.filter(isValidChecklistItem).map(mapChecklistItem);

      try {
        const currentJob = scheduledJobs.find(
          (j) => j.id === checklistModalJobId || j.serviceRequestId === checklistModalJobId
        );
        const currentReq = serviceRequests.find(
          (r) => r.id === checklistModalJobId || r.id === currentJob?.serviceRequestId
        );

        let updatedNotes = `CHECKLIST:${JSON.stringify(items)}`;
        const sourceNotes = currentJob?.notes || currentReq?.notes;
        if (sourceNotes) {
          try {
            const parsed: unknown = JSON.parse(sourceNotes);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              updatedNotes = JSON.stringify({
                ...(parsed as Record<string, unknown>),
                checklist: items,
                checklistItems: items,
              });
            }
          } catch {
            // Keep CHECKLIST: format
          }
        }

        let didUpdateJobNotes = false;
        const prevJobNotes = currentJob?.notes ?? null;
        if (currentJob?.id) {
          await updateScheduledJob(currentJob.id, { notes: updatedNotes });
          didUpdateJobNotes = true;
        }
        if (currentReq?.id) {
          try {
            await updateServiceRequest(currentReq.id, { notes: updatedNotes });
          } catch (reqChecklistError) {
            let rolledBack = false;
            if (didUpdateJobNotes && currentJob?.id) {
              try {
                await updateScheduledJob(
                  currentJob.id,
                  { notes: prevJobNotes },
                  {
                    role: role ?? 'Admin',
                    confirmed: true,
                    skipFsmValidation: true,
                  }
                );
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to roll back ScheduledJob notes after checklist ServiceRequest failure:',
                  rollbackError
                );
              }
            }
            await resyncDispatchData();
            const errMsg =
              reqChecklistError instanceof Error
                ? reqChecklistError.message
                : 'Failed to update service request notes';
            showNotification_(
              rolledBack
                ? `Checklist save failed at updateServiceRequest (${errMsg}). ScheduledJob notes were rolled back.`
                : `Checklist save failed at updateServiceRequest (${errMsg}). Authoritative state was resynced.`,
              'error'
            );
            return;
          }
        }
        if (!currentJob?.id && !currentReq?.id) {
          try {
            await updateScheduledJob(checklistModalJobId, { notes: updatedNotes });
          } catch {
            await updateServiceRequest(checklistModalJobId, { notes: updatedNotes });
          }
        }

        try {
          const idsToCache = Array.from(
            new Set(
              [checklistModalJobId, currentJob?.id, currentReq?.id].filter(Boolean) as string[]
            )
          );
          for (const idKey of idsToCache) {
            localStorage.setItem(`checklist_job_${idKey}`, JSON.stringify(items));
          }
        } catch {
          // Ignore storage restrictions
        }

        setSelectedJobRelations((prev) => ({
          technicianPhotos: prev?.technicianPhotos || [],
          comments: prev?.comments || [],
          checklistItems: items,
        }));
        setChecklistDraftItems(items);

        showNotification_(
          '✅ Checklist saved! Technician will see the updated steps immediately.',
          'success'
        );
        setChecklistModalOpen(false);
      } catch (err) {
        console.error('Failed to save checklist:', err);
        showNotification_('Failed to save checklist. Please try again.', 'error');
      }
    },
    [
      checklistDraftItems,
      checklistModalJobId,
      resyncDispatchData,
      role,
      scheduledJobs,
      serviceRequests,
      setChecklistDraftItems,
      setChecklistModalOpen,
      setSelectedJobRelations,
      showNotification_,
      updateScheduledJob,
      updateServiceRequest,
    ]
  );

  const executeRequestAssignment = useCallback(
    async ({
      request,
      existingJob,
      techId,
      targetDate,
      targetStartHour,
      targetRequestTime,
      jobDuration,
      switchCalendarToDate = false,
      pastCheckByTimeString = false,
    }: ExecuteRequestAssignmentParams) => {
      const requestId = request.id!;
      const isPastSlot = pastCheckByTimeString
        ? isPastDateTime(targetDate, targetRequestTime)
        : isPastDateTime(targetDate, targetStartHour);

      if (isPastSlot) {
        showNotification_(
          'Invalid time slot: Cannot schedule or move a job to a past date or time.',
          'warning'
        );
        return;
      }

      const conflictResult = findTechnicianConflict({
        techId,
        scheduledDate: targetDate,
        startHour: targetStartHour,
        duration: jobDuration,
        excludeJobId: existingJob?.id,
        excludeServiceRequestId: requestId,
        scheduledJobs,
      });

      if (conflictResult.hasConflict && conflictResult.conflictingJob) {
        const conflictingJob = conflictResult.conflictingJob;
        const techName = getTechnicianName(techId);
        const conflictingReq = serviceRequests.find(
          (r) => r.id === conflictingJob.serviceRequestId || r.id === conflictingJob.id
        );
        const conflictJobLabel = conflictingReq?.service
          ? `"${conflictingReq.service}"`
          : formatJobNumber(conflictingJob, scheduledJobs);

        const conflictSlot =
          conflictResult.formattedSlot ||
          formatTimeSlot(
            conflictingJob.startHour ?? 8,
            (conflictingJob.startHour ?? 8) + (conflictingJob.duration ?? 2)
          );

        showNotification_(
          `Scheduling conflict: ${techName} is already booked for ${conflictJobLabel} (${conflictSlot}) on ${targetDate}.`,
          'warning'
        );
        return;
      }

      const prevExistingJobSnapshot = existingJob?.id
        ? {
            id: existingJob.id,
            techId: existingJob.techId,
            startHour: existingJob.startHour,
            duration: existingJob.duration,
            scheduledDate: existingJob.scheduledDate ?? undefined,
            notes: existingJob.notes ?? undefined,
          }
        : null;

      let createdJobId: string | null = null;
      if (existingJob) {
        try {
          await updateScheduledJob(existingJob.id!, {
            techId,
            startHour: targetStartHour,
            duration: jobDuration,
            scheduledDate: targetDate,
            ...(!existingJob.jobNumber && request.jobNumber
              ? { jobNumber: request.jobNumber }
              : {}),
            ...(!existingJob.notes && request.notes ? { notes: request.notes } : {}),
          });
        } catch (jobUpdateError) {
          await resyncDispatchData();
          const errMsg =
            jobUpdateError instanceof Error
              ? jobUpdateError.message
              : 'Failed to update scheduled job';
          showNotification_(
            `Assign failed at updateScheduledJob (${errMsg}). Authoritative state was resynced.`,
            'error'
          );
          return;
        }
      } else {
        try {
          const targetTech = technicians.find((t) => t.id === techId);
          const targetTechSub =
            (targetTech as { cognitoSub?: string | null } | undefined)?.cognitoSub || undefined;
          const reqJobNumber = (request as { jobNumber?: string | null }).jobNumber || undefined;
          const createdJob = await createScheduledJob({
            techId,
            serviceRequestId: requestId,
            startHour: targetStartHour,
            duration: jobDuration,
            status: 'Scheduled',
            scheduledDate: targetDate,
            ...(reqJobNumber ? { jobNumber: reqJobNumber } : {}),
            ...(targetTechSub ? { technicianOwner: targetTechSub } : {}),
            ...(request.notes ? { notes: request.notes } : {}),
          });
          createdJobId = createdJob?.id ?? null;
        } catch (jobCreateError) {
          await resyncDispatchData();
          const errMsg =
            jobCreateError instanceof Error
              ? jobCreateError.message
              : 'Failed to create scheduled job';
          showNotification_(
            `Assign failed at createScheduledJob (${errMsg}). Authoritative state was resynced.`,
            'error'
          );
          return;
        }
      }

      try {
        await updateServiceRequest(requestId, {
          status: 'Assigned',
          assignedTechnicianId: techId,
          scheduledDate: targetDate,
          requestTime: targetRequestTime,
        });
      } catch (reqUpdateError) {
        let rolledBack = false;
        if (createdJobId) {
          try {
            await deleteScheduledJob(createdJobId);
            rolledBack = true;
          } catch (rollbackError) {
            console.error(
              '[DispatchCenter] Failed to delete created ScheduledJob during assign rollback:',
              rollbackError
            );
          }
        } else if (prevExistingJobSnapshot) {
          try {
            await updateScheduledJob(
              prevExistingJobSnapshot.id,
              {
                techId: prevExistingJobSnapshot.techId,
                startHour: prevExistingJobSnapshot.startHour,
                duration: prevExistingJobSnapshot.duration,
                scheduledDate: prevExistingJobSnapshot.scheduledDate,
                notes: prevExistingJobSnapshot.notes,
              },
              {
                role: role ?? 'Admin',
                confirmed: true,
                skipFsmValidation: true,
              }
            );
            rolledBack = true;
          } catch (rollbackError) {
            console.error(
              '[DispatchCenter] Failed to restore existing ScheduledJob during assign rollback:',
              rollbackError
            );
          }
        }

        await resyncDispatchData();
        const errMsg =
          reqUpdateError instanceof Error
            ? reqUpdateError.message
            : 'Failed to update service request';
        showNotification_(
          rolledBack
            ? `Assign failed at updateServiceRequest (${errMsg}). ScheduledJob change was rolled back.`
            : `Assign failed at updateServiceRequest (${errMsg}) and rollback failed. Authoritative state was resynced.`,
          'error'
        );
        return;
      }

      if (switchCalendarToDate && targetDate !== selectedDate) {
        setSelectedDate(targetDate);
      }

      handleJobSelect(requestId);

      await sendDispatchNotification({
        action: 'assign',
        clientLookupKey: request.client,
        technicianId: techId,
        clients,
        technicians,
        senderName: adminDisplayName,
        changesSummary: `Assigned to ${getTechnicianName(
          techId
        )} for ${targetDate} at ${targetRequestTime}`,
        job: {
          id: requestId,
          service: request.service,
          client: request.client,
          location: request.location,
          type: request.type,
          priority: request.priority,
          status: 'Assigned',
          scheduledDate: targetDate,
          requestTime: targetRequestTime,
          estimatedDuration: request.estimatedDuration || `${jobDuration} hours`,
          assignedTechnicianName: getTechnicianName(techId),
          notes: request.notes,
        },
      });

      showNotification_(
        `Job ${requestId} assigned to ${getTechnicianName(techId)} (${formatDisplayDate(
          targetDate
        )} · ${targetRequestTime})`,
        'success'
      );
    },
    [
      adminDisplayName,
      clients,
      createScheduledJob,
      deleteScheduledJob,
      getTechnicianName,
      handleJobSelect,
      resyncDispatchData,
      role,
      scheduledJobs,
      selectedDate,
      serviceRequests,
      setSelectedDate,
      showNotification_,
      technicians,
      updateScheduledJob,
      updateServiceRequest,
    ]
  );

  const handleDrop = useCallback(
    async (
      event: React.DragEvent<HTMLDivElement>,
      techId: string,
      startHour: number
    ) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragging(false);

      let raw = event.dataTransfer.getData('application/json');
      if (!raw) {
        raw = event.dataTransfer.getData('text/plain');
      }

      let data: { type?: string; id?: string } = {};
      try {
        data = JSON.parse(raw || '{}') as { type?: string; id?: string };
      } catch (parseErr) {
        console.error('[DispatchCenter] JSON parse error in handleDrop:', parseErr);
        return;
      }

      if (!data.id) {
        console.warn('[DispatchCenter] handleDrop aborted: payload missing id', data);
        return;
      }

      try {
        if (data.type === 'request') {
          const requestItem = serviceRequests.find((r) => r.id === data.id);
          if (!requestItem) {
            showNotification_('Request not found', 'error');
            return;
          }
          const existingJobItem = scheduledJobs.find((j) => j.serviceRequestId === data.id);
          const resolved = resolveRequestSchedule(
            requestItem,
            existingJobItem,
            selectedDate,
            startHour
          );

          if (resolved.hasScheduleMismatch) {
            const origIsPast = isPastDateTime(
              resolved.effectiveOriginalDate,
              resolved.originalRequestTime
            );
            const dropIsPast = isPastDateTime(selectedDate, startHour);
            if (origIsPast && dropIsPast) {
              showNotification_(
                'Invalid time slot: Cannot schedule or move a job to a past date or time.',
                'warning'
              );
              return;
            }

            setPendingScheduleDrop({
              request: requestItem,
              existingJob: existingJobItem,
              techId,
              originalDate: resolved.effectiveOriginalDate,
              originalStartHour: resolved.originalStartHour,
              originalRequestTime: resolved.originalRequestTime,
              dropDate: selectedDate,
              dropStartHour: startHour,
              dropRequestTime: formatHourToString(startHour),
              duration: resolved.duration,
              origIsPast,
              dropIsPast,
            });
            return;
          }

          await executeRequestAssignment({
            request: requestItem,
            existingJob: existingJobItem,
            techId,
            targetDate: resolved.effectiveOriginalDate,
            targetStartHour: resolved.originalStartHour,
            targetRequestTime: resolved.originalRequestTime,
            jobDuration: resolved.duration,
            switchCalendarToDate: Boolean(resolved.originalDate),
            pastCheckByTimeString: Boolean(resolved.originalDate),
          });
          return;
        }

        if (data.type === 'job') {
          if (isPastDateTime(selectedDate, startHour)) {
            showNotification_(
              'Invalid time slot: Cannot schedule or move a job to a past date or time.',
              'warning'
            );
            return;
          }

          const job = scheduledJobs.find(
            (j) => j.id === data.id || j.serviceRequestId === data.id
          );
          if (!job) {
            showNotification_('Job not found', 'error');
            return;
          }
          if (isTerminalJobStatus(job.status)) {
            showNotification_(
              `Cannot reschedule a ${getStatusDisplayLabel(job.status)} job unless reopened first.`,
              'warning'
            );
            return;
          }

          const jobDuration = job.duration || 2;
          const conflictResult = findTechnicianConflict({
            techId,
            scheduledDate: selectedDate,
            startHour,
            duration: jobDuration,
            excludeJobId: job.id || data.id,
            excludeServiceRequestId: job.serviceRequestId || data.id,
            scheduledJobs,
          });

          if (conflictResult.hasConflict && conflictResult.conflictingJob) {
            const conflictingJob = conflictResult.conflictingJob;
            const techName = getTechnicianName(techId);
            const conflictingReq = serviceRequests.find(
              (r) => r.id === conflictingJob.serviceRequestId || r.id === conflictingJob.id
            );
            const conflictJobLabel = conflictingReq?.service
              ? `"${conflictingReq.service}"`
              : formatJobNumber(conflictingJob, scheduledJobs);

            const conflictSlot =
              conflictResult.formattedSlot ||
              formatTimeSlot(
                conflictingJob.startHour ?? 8,
                (conflictingJob.startHour ?? 8) + (conflictingJob.duration ?? 2)
              );

            showNotification_(
              `Scheduling conflict: ${techName} is already booked for ${conflictJobLabel} (${conflictSlot}) on ${selectedDate}.`,
              'warning'
            );
            return;
          }

          const targetScheduledJobId = job.id || data.id;
          const prevJobSnapshot = {
            id: targetScheduledJobId,
            techId: job.techId,
            startHour: job.startHour,
            scheduledDate: job.scheduledDate ?? undefined,
          };

          try {
            await updateScheduledJob(targetScheduledJobId, {
              techId,
              startHour,
              scheduledDate: selectedDate,
            });
          } catch (jobUpdateError) {
            await resyncDispatchData();
            const errMsg =
              jobUpdateError instanceof Error
                ? jobUpdateError.message
                : 'Failed to update scheduled job';
            showNotification_(
              `Reassign failed at updateScheduledJob (${errMsg}). Authoritative state was resynced.`,
              'error'
            );
            return;
          }

          const relatedReq = serviceRequests.find((r) => r.id === job.serviceRequestId);
          const syncedRequestTime = resolveRequestTimeForGridHour(
            relatedReq?.requestTime,
            startHour
          );

          if (job.serviceRequestId) {
            try {
              await updateServiceRequest(job.serviceRequestId, {
                status: 'Assigned',
                assignedTechnicianId: techId,
                scheduledDate: selectedDate,
                requestTime: syncedRequestTime,
              });
            } catch (reqUpdateError) {
              let rolledBack = false;
              try {
                await updateScheduledJob(
                  prevJobSnapshot.id,
                  {
                    techId: prevJobSnapshot.techId,
                    startHour: prevJobSnapshot.startHour,
                    scheduledDate: prevJobSnapshot.scheduledDate,
                  },
                  {
                    role: role ?? 'Admin',
                    confirmed: true,
                    skipFsmValidation: true,
                  }
                );
                rolledBack = true;
              } catch (rollbackError) {
                console.error(
                  '[DispatchCenter] Failed to restore ScheduledJob during reassign rollback:',
                  rollbackError
                );
              }

              await resyncDispatchData();
              const errMsg =
                reqUpdateError instanceof Error
                  ? reqUpdateError.message
                  : 'Failed to update service request';
              showNotification_(
                rolledBack
                  ? `Reassign failed at updateServiceRequest (${errMsg}). ScheduledJob was rolled back.`
                  : `Reassign failed at updateServiceRequest (${errMsg}) and rollback failed. Authoritative state was resynced.`,
                'error'
              );
              return;
            }
          }

          handleJobSelect(job.serviceRequestId || job.id!);

          const clientName = relatedReq?.client || '';
          const isReassigned = job.techId !== techId;

          await sendDispatchNotification({
            action: isReassigned ? 'reassign' : 'reschedule',
            clientLookupKey: clientName,
            technicianId: techId,
            clients,
            technicians,
            senderName: adminDisplayName,
            changesSummary: isReassigned
              ? `Reassigned to ${getTechnicianName(techId)} for ${selectedDate} at ${syncedRequestTime}`
              : `Rescheduled to ${selectedDate} at ${syncedRequestTime}`,
            job: {
              id: job.serviceRequestId || job.id || '',
              service: relatedReq?.service || 'Scheduled Job',
              client: clientName,
              location: relatedReq?.location,
              status: 'Assigned',
              scheduledDate: selectedDate,
              requestTime: syncedRequestTime,
              estimatedDuration: relatedReq?.estimatedDuration || `${job.duration || 2} hours`,
              assignedTechnicianName: getTechnicianName(techId),
              notes: job.notes || relatedReq?.notes,
            },
          });

          showNotification_(`Job reassigned to ${getTechnicianName(techId)}`, 'success');
        }
      } catch (error) {
        console.error('[DispatchCenter] Unexpected error in handleDrop:', error);
        await resyncDispatchData();
        showNotification_(
          'Failed to schedule job. Authoritative state was resynced.',
          'error'
        );
      }
    },
    [
      adminDisplayName,
      clients,
      executeRequestAssignment,
      getTechnicianName,
      handleJobSelect,
      resyncDispatchData,
      role,
      scheduledJobs,
      selectedDate,
      serviceRequests,
      setIsDragging,
      setPendingScheduleDrop,
      showNotification_,
      technicians,
      updateScheduledJob,
      updateServiceRequest,
    ]
  );

  return {
    handleSave,
    executeDispatcherStatusTransition,
    handleSelectDispatcherStatusAction,
    handleConfirmDelete,
    handleChecklistSave,
    executeRequestAssignment,
    handleDrop,
  };
}
