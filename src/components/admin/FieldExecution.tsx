import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useServiceRequests,
  useScheduledJobs,
  useTechnicians,
  useClients,
} from '../../hooks/useDispatchData';
import { useUserRole } from '../../hooks/useUserRole';
import styles from '../../styles/UI/FieldExecution.module.scss';
import { formatJobNumber } from '../../utils/formatters';
import { formatDisplayDate, formatTimeSlot } from '../../utils/jobHelpers';
import {
  fetchJobDetails,
  uploadJobPhoto,
  deleteJobPhoto,
  addJobComment,
  updateChecklist,
} from '../../services/api';
import type { TechnicianComment } from '../../services/api';
import {
  DEFAULT_CHECKLIST_STEPS,
  resolveChecklistForJob,
  type ChecklistItem,
} from '../../utils/checklistHelpers';
import {
  buildOutputFileName,
  clearQueuedUploads,
  createQueueUploadId,
  getQueuedUploads,
  isQuotaExceededError,
  putQueuedUpload,
  removeQueuedUpload,
  replaceQueuedUploads,
  resolvePhotoOutputFormat,
  type QueuedUpload,
} from '../../utils/offlinePhotoQueue';
import {
  getStatusDisplayLabel,
  isOptimisticLockConflictError,
  isTerminalJobStatus,
  normalizeJobStatus,
  type AllowedStatusAction,
  type CanonicalJobStatus,
  type JobSnapshot,
} from '../../utils/jobStateMachine';
import {
  buildConflictFieldDiffs,
  detectConcurrentJobChanges,
} from '../../utils/jobLifecycleHelpers';
import JobStatusConfirmModal from '../common/JobStatusConfirmModal';
import JobConflictModal from '../common/JobConflictModal';
import JobStatusControls from '../common/JobStatusControls';
import ClientPaymentAction from '../common/ClientPaymentAction';

// Zero-dependency SVG Icons matching CRM design system
const PhoneIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
);

const MapIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
    <line x1="8" y1="2" x2="8" y2="18" />
    <line x1="16" y1="6" x2="16" y2="22" />
  </svg>
);

const CameraIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
    <circle cx="12" cy="13" r="4" />
  </svg>
);

const BackIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="19" y1="12" x2="5" y2="12" />
    <polyline points="12 19 5 12 12 5" />
  </svg>
);

const CheckIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const CloudIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" />
  </svg>
);

const TrashIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const SaveIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
    <polyline points="17 21 17 13 7 13 7 21" />
    <polyline points="7 3 7 8 15 8" />
  </svg>
);

interface UploadedPhoto {
  id: string;
  url: string;
  name: string;
}

const MAX_PHOTO_SIZE_BYTES = 25 * 1024 * 1024;
const PHOTO_FORMAT_WARNING =
  'Unsupported image format. Use JPEG, PNG, or WebP files; only files up to 25MB are allowed.';
const SUPPORTED_PHOTO_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const isSupportedPhotoFormat = (file: File): boolean => {
  const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  const expectedType = SUPPORTED_PHOTO_TYPES[extension];
  return Boolean(expectedType) && (!file.type || file.type.toLowerCase() === expectedType);
};

const readCachedArray = <T,>(key: string, fallback: T[]): T[] => {
  const cached = localStorage.getItem(key);
  if (!cached) return fallback;

  try {
    const parsed = JSON.parse(cached);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const getCommentForJob = (jobId: string, notes?: string | null): string => {
  const cached = localStorage.getItem(`comment_job_${jobId}`);
  if (cached !== null) return cached;

  if (notes) {
    if (notes.startsWith('CHECKLIST:')) {
      return '';
    }
    try {
      const parsed = JSON.parse(notes);
      if (parsed && typeof parsed.comment === 'string') {
        return parsed.comment;
      }
    } catch {
      // Ignored
    }
  }

  return '';
};

export default function FieldExecution() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryJobId =
    searchParams.get('jobId') ||
    searchParams.get('srId') ||
    searchParams.get('id') ||
    '';
  const querySrId = searchParams.get('srId') || '';

  // Connectivity state
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);
  const [successAlert, setSuccessAlert] = useState<string | null>(null);
  const [concurrentWarning, setConcurrentWarning] = useState<{
    severity: 'error' | 'warning';
    message: string;
  } | null>(null);

  // Auth role & session identity
  const { role, groups, userEmail, userSub, organizationId, isLoading: roleLoading } = useUserRole();

  // Load backend hooks
  const { serviceRequests, refetch: refetchServiceRequests } = useServiceRequests();
  const {
    scheduledJobs,
    loading: jobsLoading,
    refetch: refetchScheduledJobs,
    transitionJobStatus,
  } = useScheduledJobs();
  const { technicians, loading: techLoading } = useTechnicians();
  const { clients } = useClients();

  const isAdminOrDispatcher = useMemo(
    () =>
      role === 'Admin' ||
      groups.some((g) => {
        const lower = g.trim().toLowerCase();
        return lower === 'admin' || lower === 'dispatcher' || lower === 'dispatch';
      }),
    [role, groups]
  );

  const resolvedTechnician = useMemo(() => {
    if (isAdminOrDispatcher) return null;
    const normalizedEmail = userEmail?.trim().toLowerCase() || '';
    return (
      technicians.find((t) => {
        const techOrgId = (t as { organizationId?: string | null }).organizationId;
        if (organizationId && techOrgId && techOrgId !== organizationId) return false;
        const cognitoSub = (t as { cognitoSub?: string | null }).cognitoSub;
        if (userSub && (t.id === userSub || cognitoSub === userSub)) return true;
        if (normalizedEmail && t.email && t.email.trim().toLowerCase() === normalizedEmail) {
          return true;
        }
        return false;
      }) || null
    );
  }, [isAdminOrDispatcher, technicians, userEmail, userSub, organizationId]);

  const isTechnicianUnresolved =
    !isAdminOrDispatcher && !roleLoading && !techLoading && !resolvedTechnician;

  // Navigation context
  const previousView = sessionStorage.getItem('previousView') || 'ADMIN';
  const [sessionJobId] = useState(
    () =>
      queryJobId ||
      sessionStorage.getItem('selectedJobId') ||
      sessionStorage.getItem('selectedSrId') ||
      ''
  );
  const [sessionSrId] = useState(
    () =>
      querySrId ||
      sessionStorage.getItem('selectedSrId') ||
      ''
  );

  // Selected job state
  const [selectedJobId, setSelectedJobId] = useState<string>(sessionJobId);

  // Loading and mutation states
  const [isLoadingJobDetails, setIsLoadingJobDetails] = useState<boolean>(false);
  const [isUpdatingChecklist, setIsUpdatingChecklist] = useState<boolean>(false);

  // Checklist state
  const [checklist, setChecklist] = useState<ChecklistItem[]>(DEFAULT_CHECKLIST_STEPS);

  // Comment state (current input and activity feed)
  const [comment, setComment] = useState<string>('');
  const [commentsFeed, setCommentsFeed] = useState<TechnicianComment[]>([]);
  const [isSavingComment, setIsSavingComment] = useState<boolean>(false);
  const isCommentDirtyRef = useRef<boolean>(false);

  // Photo state
  const [uploadQueue, setUploadQueue] = useState<QueuedUpload[]>([]);
  const [uploadedPhotos, setUploadedPhotos] = useState<UploadedPhoto[]>([]);
  const [isUploading, setIsUploading] = useState<boolean>(false);

  // Status FSM, atomic mutation, and optimistic locking states
  const [confirmedSnapshot, setConfirmedSnapshot] = useState<JobSnapshot | null>(null);
  const baselineSnapshotRef = useRef<JobSnapshot | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState<boolean>(false);
  const [pendingTargetStatus, setPendingTargetStatus] =
    useState<CanonicalJobStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [lastFailedTransition, setLastFailedTransition] = useState<{
    targetStatus: CanonicalJobStatus;
    reason?: string;
    confirmed?: boolean;
  } | null>(null);
  const inFlightStatusRef = useRef<boolean>(false);

  // Confirmation modal state for destructive/terminal transitions (Complete, Cancel, Reopen)
  const [confirmModalAction, setConfirmModalAction] =
    useState<AllowedStatusAction | null>(null);

  // Conflict modal state on 409 Conflict
  const [conflictState, setConflictState] = useState<{
    open: boolean;
    latestJob: JobSnapshot | null;
    attemptedStatus?: CanonicalJobStatus | null;
    message: string;
  }>({
    open: false,
    latestJob: null,
    attemptedStatus: null,
    message: '',
  });

  // Listen to connectivity changes
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setErrorAlert(null);
      setSuccessAlert('Connectivity restored. Syncing offline changes...');
      setTimeout(() => setSuccessAlert(null), 3000);
    };

    const handleOffline = () => {
      setIsOnline(false);
      setSuccessAlert(null);
      setErrorAlert('Offline Mode: Changes will be saved locally.');
      setTimeout(() => setErrorAlert(null), 3000);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Filter scheduled jobs scoped to signed-in technician & organization (unless Admin/Dispatcher)
  const activeJobs = useMemo(() => {
    const scopedJobs = isAdminOrDispatcher
      ? organizationId
        ? scheduledJobs.filter((job) => {
            const jobOrgId = (job as { organizationId?: string | null }).organizationId;
            return !jobOrgId || jobOrgId === organizationId;
          })
        : scheduledJobs
      : resolvedTechnician?.id || userSub
      ? scheduledJobs.filter((job) => {
          const jobOrgId = (job as { organizationId?: string | null }).organizationId;
          if (organizationId && jobOrgId && jobOrgId !== organizationId) return false;
          const techOwner = (job as { technicianOwner?: string | null }).technicianOwner;
          if (userSub && techOwner === userSub) return true;
          const request = serviceRequests.find((r) => r.id === job.serviceRequestId);
          const reqOwner = (request as { assignedTechnicianOwner?: string | null } | undefined)
            ?.assignedTechnicianOwner;
          if (userSub && reqOwner === userSub) return true;
          return Boolean(
            resolvedTechnician?.id &&
              (job.techId === resolvedTechnician.id ||
                (!job.techId && request?.assignedTechnicianId === resolvedTechnician.id))
          );
        })
      : [];

    return scopedJobs.map((job) => {
      const request = serviceRequests.find((r) => r.id === job.serviceRequestId);
      const resolvedStatus =
        (request?.status as string) === 'Cancelled'
          ? 'Cancelled'
          : job.status || request?.status || 'Scheduled';
      const assignedTech = technicians.find(
        (t) => t.id === (job.techId || request?.assignedTechnicianId)
      );
      const linkedClient = clients.find(
        (c) => request?.client && (c.name === request.client || c.id === request.client)
      );
      const requestContactPhone =
        (request as { clientPhone?: string | null; phone?: string | null } | undefined)?.clientPhone ||
        (request as { phone?: string | null } | undefined)?.phone ||
        '';
      const rawPhone = linkedClient?.phone || requestContactPhone || '';
      const resolvedPhone = rawPhone.trim() ? rawPhone.trim() : null;
      const persistedJobNumber =
        (request as { jobNumber?: string | null } | undefined)?.jobNumber ||
        (job as { jobNumber?: string | null }).jobNumber ||
        null;

      return {
        ...job,
        ...(persistedJobNumber ? { jobNumber: persistedJobNumber } : {}),
        status: resolvedStatus,
        clientName: request?.client || 'Unknown Client',
        serviceName: request?.service || 'General Service',
        address: request?.location || 'Unknown Address',
        phone: resolvedPhone,
        serviceRequestNotes: request?.notes || null,
        assignedTechnicianName: assignedTech?.name || job.techId || 'Assigned Technician',
      };
    });
  }, [scheduledJobs, serviceRequests, technicians, clients, isAdminOrDispatcher, resolvedTechnician]);

  const requestedTargetId = selectedJobId || sessionJobId || sessionSrId || queryJobId;
  const isUnauthorizedJobAccess = useMemo(() => {
    if (isAdminOrDispatcher || roleLoading || techLoading || jobsLoading) return false;
    if (isTechnicianUnresolved || !requestedTargetId) return false;
    const existsInAll = scheduledJobs.some(
      (j) => j.id === requestedTargetId || j.serviceRequestId === requestedTargetId
    );
    const existsInScoped = activeJobs.some(
      (j) => j.id === requestedTargetId || j.serviceRequestId === requestedTargetId
    );
    return existsInAll && !existsInScoped;
  }, [
    isAdminOrDispatcher,
    roleLoading,
    techLoading,
    jobsLoading,
    isTechnicianUnresolved,
    requestedTargetId,
    scheduledJobs,
    activeJobs,
  ]);

  // Prefer session-passed job if it matches an active job (matching by id or serviceRequestId); otherwise first available job
  const sessionPreferredJob = useMemo(() => {
    if (isTechnicianUnresolved || isUnauthorizedJobAccess) return null;
    const target = selectedJobId || sessionJobId || sessionSrId || queryJobId;
    if (!target) return null;
    return (
      activeJobs.find(
        (j) => j.id === target || j.serviceRequestId === target
      ) || null
    );
  }, [
    isTechnicianUnresolved,
    isUnauthorizedJobAccess,
    selectedJobId,
    sessionJobId,
    sessionSrId,
    queryJobId,
    activeJobs,
  ]);

  const effectiveSelectedJobId =
    isTechnicianUnresolved || isUnauthorizedJobAccess
      ? ''
      : sessionPreferredJob?.id ||
        selectedJobId ||
        sessionJobId ||
        queryJobId ||
        activeJobs[0]?.id ||
        '';

  useEffect(() => {
    if (activeJobs.length > 0 && sessionJobId) {
      sessionStorage.removeItem('selectedJobId');
      sessionStorage.removeItem('selectedSrId');
    }
  }, [activeJobs.length, sessionJobId]);

  // Find currently selected job details (matching by id or serviceRequestId)
  const selectedJob = useMemo(() => {
    return (
      activeJobs.find(
        (j) =>
          j.id === effectiveSelectedJobId ||
          j.serviceRequestId === effectiveSelectedJobId
      ) || null
    );
  }, [activeJobs, effectiveSelectedJobId]);

  const confirmedStatus =
    confirmedSnapshot?.id === selectedJob?.id
      ? confirmedSnapshot?.status || selectedJob?.status || 'Scheduled'
      : selectedJob?.status || 'Scheduled';
  const normalizedConfirmedStatus = normalizeJobStatus(confirmedStatus);
  const isJobLocked = isTerminalJobStatus(normalizedConfirmedStatus);

  const [prevEffectiveJobId, setPrevEffectiveJobId] = useState<string>(effectiveSelectedJobId);
  if (effectiveSelectedJobId !== prevEffectiveJobId) {
    setPrevEffectiveJobId(effectiveSelectedJobId);
    setConcurrentWarning(null);
    setStatusError(null);
    setLastFailedTransition(null);
    setConflictState({ open: false, latestJob: null, attemptedStatus: null, message: '' });
    setConfirmedSnapshot(null);
  }

  // Reset refs when switching selected job
  useEffect(() => {
    isCommentDirtyRef.current = false;
    baselineSnapshotRef.current = null;
  }, [effectiveSelectedJobId]);

  // Helper to apply fetched server snapshot and warn immediately on cancellation / reassignment
  const applyServerSnapshot = useCallback(
    (latest: JobSnapshot | null) => {
      if (!latest) return;
      const prevBaseline = baselineSnapshotRef.current;
      if (prevBaseline && prevBaseline.id === latest.id) {
        const report = detectConcurrentJobChanges(prevBaseline, latest);
        if (report.wasCancelled) {
          setConcurrentWarning({
            severity: 'error',
            message:
              'Heads up: This job was cancelled by a dispatcher while you had it open.',
          });
        } else if (report.wasReassigned) {
          setConcurrentWarning({
            severity: 'warning',
            message:
              report.summaryMessages.find((m) => m.includes('reassigned') || m.includes('unassigned')) ||
              'This job was reassigned while you had it open.',
          });
        } else if (report.wasRescheduled) {
          setConcurrentWarning({
            severity: 'warning',
            message:
              report.summaryMessages.find((m) => m.includes('schedule')) ||
              'Job schedule was updated by a dispatcher.',
          });
        }
      }
      baselineSnapshotRef.current = latest;
      setConfirmedSnapshot(latest);
    },
    []
  );

  // Detect live subscription changes to the active job
  const selectedJobVersion =
    (selectedJob as unknown as { version?: number } | null)?.version ?? 1;
  useEffect(() => {
    if (!selectedJob?.id) return;
    const latestFromList: JobSnapshot = {
      id: selectedJob.id,
      serviceRequestId: selectedJob.serviceRequestId,
      techId: selectedJob.techId,
      status: selectedJob.status,
      scheduledDate: selectedJob.scheduledDate,
      startHour: selectedJob.startHour,
      duration: selectedJob.duration,
      notes: selectedJob.notes,
      version: selectedJobVersion,
      updatedAt: selectedJob.updatedAt ?? null,
    };
    const timer = setTimeout(() => {
      applyServerSnapshot(latestFromList);
    }, 0);
    return () => clearTimeout(timer);
  }, [selectedJob, selectedJobVersion, applyServerSnapshot]);

  // Load checklist, comments, and photos when job selection changes via fetchJobDetails API with cache fallback
  useEffect(() => {
    if (!effectiveSelectedJobId) return;

    let isSubscribed = true;

    // Fast-path: immediate cache/notes load to prevent flicker
    const cachedChecklist = resolveChecklistForJob({
      jobId: effectiveSelectedJobId,
      notes: selectedJob?.notes,
      secondaryNotes: selectedJob?.serviceRequestNotes,
      serviceRequestId: selectedJob?.serviceRequestId,
    });
    const cachedComment = getCommentForJob(effectiveSelectedJobId, selectedJob?.notes);
    const cachedPhotos = readCachedArray<UploadedPhoto>(`photos_job_${effectiveSelectedJobId}`, []);
    const cachedFeed = readCachedArray<TechnicianComment>(`comments_job_${effectiveSelectedJobId}`, []);

    setChecklist(cachedChecklist);
    if (!isCommentDirtyRef.current) {
      setComment(cachedComment);
    }
    setUploadedPhotos(cachedPhotos);
    setUploadQueue([]);
    getQueuedUploads(effectiveSelectedJobId)
      .then((queued) => {
        if (isSubscribed) {
          setUploadQueue(queued);
        }
      })
      .catch((err) => {
        console.warn('Failed to load offline photo queue from IndexedDB:', err);
      });
    setCommentsFeed(
      cachedFeed.length > 0
        ? cachedFeed
        : cachedComment
          ? [
            {
              id: `c-init-${effectiveSelectedJobId}`,
              text: cachedComment,
              author: 'Technician',
              createdAt: new Date().toISOString(),
            },
          ]
          : []
    );

    // Fetch persisted data via API service
    const loadDetails = async () => {
      setIsLoadingJobDetails(true);
      try {
        const payload = await fetchJobDetails(effectiveSelectedJobId);
        if (isSubscribed && payload) {
          applyServerSnapshot(payload);
          if (Array.isArray(payload.checklist) && payload.checklist.length > 0) {
            setChecklist(payload.checklist);
          }
          if (Array.isArray(payload.photos) && payload.photos.length > 0) {
            setUploadedPhotos(payload.photos);
          }
          if (Array.isArray(payload.comments) && payload.comments.length > 0) {
            setCommentsFeed(payload.comments);
          }
        }
      } catch (err) {
        console.warn('Could not fetch persisted job details via API:', err);
      } finally {
        if (isSubscribed) {
          setIsLoadingJobDetails(false);
        }
      }
    };

    loadDetails();

    return () => {
      isSubscribed = false;
    };
  }, [
    effectiveSelectedJobId,
    selectedJob?.notes,
    selectedJob?.serviceRequestNotes,
    selectedJob?.serviceRequestId,
    applyServerSnapshot,
  ]);

  // Focus & visibility syncing: refresh job state immediately when technician returns to tab
  const syncActiveJobOnFocus = useCallback(async () => {
    if (!effectiveSelectedJobId) return;
    try {
      await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);
      const latest = await fetchJobDetails(effectiveSelectedJobId);
      if (latest) {
        applyServerSnapshot(latest);
        if (Array.isArray(latest.checklist) && latest.checklist.length > 0) {
          setChecklist(latest.checklist);
        }
        if (Array.isArray(latest.comments) && latest.comments.length > 0) {
          setCommentsFeed(latest.comments);
        }
      } else if (baselineSnapshotRef.current) {
        const report = detectConcurrentJobChanges(baselineSnapshotRef.current, null);
        if (report.wasDeleted) {
          setConcurrentWarning({
            severity: 'error',
            message: report.summaryMessages[0],
          });
        }
      }
    } catch (err) {
      console.warn('[FieldExecution] Focus sync failed:', err);
    }
  }, [effectiveSelectedJobId, refetchScheduledJobs, refetchServiceRequests, applyServerSnapshot]);

  useEffect(() => {
    const handleFocus = () => {
      void syncActiveJobOnFocus();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncActiveJobOnFocus();
      }
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [syncActiveJobOnFocus]);

  const handleToggleStep = async (stepId: string) => {
    if (!effectiveSelectedJobId) return;
    if (isJobLocked) {
      setErrorAlert(
        `Checklist is locked because this job is ${getStatusDisplayLabel(normalizedConfirmedStatus)}.`
      );
      return;
    }

    const previousChecklist = checklist;
    const updated = checklist.map((step) =>
      step.id === stepId ? { ...step, checked: !step.checked } : step
    );
    setChecklist(updated);

    try {
      setIsUpdatingChecklist(true);
      await updateChecklist(effectiveSelectedJobId, updated, {
        expectedVersion: confirmedSnapshot?.version ?? undefined,
        expectedUpdatedAt: confirmedSnapshot?.updatedAt ?? undefined,
      });
    } catch (err) {
      console.error('Failed to sync checklist update to backend:', err);
      if (isOptimisticLockConflictError(err)) {
        setChecklist(previousChecklist);
        setConflictState({
          open: true,
          latestJob: err.latestJob ?? null,
          attemptedStatus: null,
          message:
            'This job was updated by a dispatcher while you were editing the checklist. Reload the latest state to continue.',
        });
      } else {
        setErrorAlert(
          err instanceof Error
            ? err.message
            : 'Failed to sync checklist with server. Changes saved locally.'
        );
      }
    } finally {
      setIsUpdatingChecklist(false);
    }
  };

  const progressPercentage = useMemo(() => {
    if (checklist.length === 0) return 0;
    const completedCount = checklist.filter((item) => item.checked).length;
    return Math.round((completedCount / checklist.length) * 100);
  }, [checklist]);

  const isChecklistComplete = useMemo(() => {
    return checklist.length > 0 && checklist.every((item) => item.checked);
  }, [checklist]);

  // Image compression helper using HTML5 canvas
  // Client-side image compression preserving PNG/WebP/JPEG format and matching actual output MIME
  const compressImageFile = (
    file: File
  ): Promise<{ blob: Blob; fileName: string; mimeType: string }> => {
    const { mimeType: targetMimeType } = resolvePhotoOutputFormat(file);

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onerror = () => reject(new Error(PHOTO_FORMAT_WARNING));
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          const max_size = 1200;

          if (width > height) {
            if (width > max_size) {
              height *= max_size / width;
              width = max_size;
            }
          } else {
            if (height > max_size) {
              width *= max_size / height;
              height = max_size;
            }
          }

          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas context unavailable'));
            return;
          }

          ctx.drawImage(img, 0, 0, width, height);
          const quality = targetMimeType === 'image/png' ? undefined : 0.7;
          canvas.toBlob(
            (blob) => {
              if (blob) {
                const actualMimeType = (blob.type || targetMimeType).toLowerCase();
                const fileName = buildOutputFileName(file.name, actualMimeType);
                resolve({ blob, fileName, mimeType: actualMimeType });
              } else {
                reject(new Error('Blob generation failed'));
              }
            },
            targetMimeType,
            quality
          );
        };
        img.src = event.target?.result as string;
      };
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  };

  // Core file upload selection handler
  const handlePhotoSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    if (file.size > MAX_PHOTO_SIZE_BYTES) {
      setErrorAlert('Image must be 25MB or smaller. Only files up to 25MB are allowed.');
      setSuccessAlert(null);
      event.target.value = '';
      return;
    }

    if (!isSupportedPhotoFormat(file)) {
      setErrorAlert(PHOTO_FORMAT_WARNING);
      setSuccessAlert(null);
      event.target.value = '';
      return;
    }

    setErrorAlert(null);
    setSuccessAlert(null);
    if (!effectiveSelectedJobId) {
      event.target.value = '';
      return;
    }

    setIsUploading(true);

    try {
      const { blob: compressedBlob, fileName, mimeType } = await compressImageFile(file);

      if (!isOnline) {
        const base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = () => reject(reader.error ?? new Error('Failed to read compressed photo.'));
          reader.readAsDataURL(compressedBlob);
        });

        const newQueueItem: QueuedUpload = {
          id: createQueueUploadId(),
          jobId: effectiveSelectedJobId,
          name: fileName,
          mimeType,
          blob: compressedBlob,
          dataUrl: base64Data,
          createdAt: new Date().toISOString(),
        };

        await putQueuedUpload(newQueueItem);
        setUploadQueue((prev) => [...prev, newQueueItem]);
        setErrorAlert('Offline: Photo upload queued. Will resume when online.');
        setTimeout(() => setErrorAlert(null), 4000);
      } else {
        const uploadFile = new File([compressedBlob], fileName, { type: mimeType });
        const newPhoto = await uploadJobPhoto(effectiveSelectedJobId, uploadFile);
        setUploadedPhotos((prev) => [...prev, newPhoto]);
        setSuccessAlert('Photo uploaded and persisted successfully!');
        setTimeout(() => setSuccessAlert(null), 3000);
      }
    } catch (err) {
      console.error(err);
      if (isQuotaExceededError(err)) {
        setErrorAlert(
          'Offline photo queue storage quota exceeded. Please remove some queued photos or free device storage.'
        );
      } else if (err instanceof Error && err.message === PHOTO_FORMAT_WARNING) {
        setErrorAlert(PHOTO_FORMAT_WARNING);
      } else if (err instanceof Error && /IndexedDB|offline photo queue/i.test(err.message)) {
        setErrorAlert(
          'Unable to save photo to offline storage. Please check browser storage permissions and try again.'
        );
      } else {
        setErrorAlert('Failed to process image upload.');
      }
    } finally {
      setIsUploading(false);
      event.target.value = '';
    }
  };

  // Auto-process upload queue when connectivity returns
  useEffect(() => {
    if (!isOnline || uploadQueue.length === 0 || !effectiveSelectedJobId) return;

    const processQueue = async () => {
      setIsUploading(true);
      setSuccessAlert(`Syncing ${uploadQueue.length} queued photos...`);

      const failedUploads: QueuedUpload[] = [];
      const successfulPhotos: UploadedPhoto[] = [];

      for (const item of uploadQueue) {
        try {
          const payload = item.blob
            ? new File([item.blob], item.name, { type: item.mimeType || item.blob.type })
            : { name: item.name, dataUrl: item.dataUrl };
          const uploaded = await uploadJobPhoto(effectiveSelectedJobId, payload);
          successfulPhotos.push(uploaded);
        } catch (err) {
          console.error(`Failed to upload queued item ${item.name}:`, err);
          failedUploads.push(item);
        }
      }

      if (successfulPhotos.length > 0) {
        setUploadedPhotos((prev) => [...prev, ...successfulPhotos]);
      }

      setUploadQueue(failedUploads);
      try {
        if (failedUploads.length > 0) {
          await replaceQueuedUploads(effectiveSelectedJobId, failedUploads);
          setErrorAlert('Some queued photo uploads failed to sync.');
        } else {
          await clearQueuedUploads(effectiveSelectedJobId);
          setSuccessAlert('All offline photo uploads synced successfully!');
          setTimeout(() => setSuccessAlert(null), 3000);
        }
      } catch (storageErr) {
        console.error('Failed to update offline photo queue in IndexedDB:', storageErr);
        setErrorAlert(
          isQuotaExceededError(storageErr)
            ? 'Offline photo queue storage quota exceeded while updating queue.'
            : 'Synced photos, but failed to update offline queue storage.'
        );
      }
      setIsUploading(false);
    };

    processQueue();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnline, effectiveSelectedJobId]);

  const handleDeleteUploadedPhoto = async (photo: UploadedPhoto) => {
    if (!effectiveSelectedJobId) return;

    setUploadedPhotos((prev) => prev.filter((p) => p.id !== photo.id));

    try {
      await deleteJobPhoto(effectiveSelectedJobId, photo.id);
      setSuccessAlert('Photo deleted successfully.');
      setTimeout(() => setSuccessAlert(null), 3000);
    } catch (err) {
      console.error('Failed to delete photo from storage:', err);
      setErrorAlert('Failed to delete photo from storage.');
    }
  };

  const handleDeleteQueuedPhoto = async (item: QueuedUpload) => {
    if (!effectiveSelectedJobId) return;

    setUploadQueue((prev) => prev.filter((q) => q.id !== item.id));
    try {
      await removeQueuedUpload(item.id);
      setSuccessAlert('Queued photo removed.');
      setTimeout(() => setSuccessAlert(null), 3000);
    } catch (err) {
      console.error('Failed to remove queued photo from IndexedDB:', err);
      setErrorAlert('Failed to remove queued photo from offline storage.');
    }
  };

  const handleSaveComment = async () => {
    if (!effectiveSelectedJobId || !comment.trim()) return;
    if (isJobLocked) {
      setErrorAlert(
        `Notes are locked because this job is ${getStatusDisplayLabel(normalizedConfirmedStatus)}.`
      );
      return;
    }

    setIsSavingComment(true);
    setErrorAlert(null);
    try {
      const newComment = await addJobComment(effectiveSelectedJobId, {
        text: comment.trim(),
        author: 'Technician',
        expectedVersion: confirmedSnapshot?.version ?? undefined,
        expectedUpdatedAt: confirmedSnapshot?.updatedAt ?? undefined,
      });

      setCommentsFeed((prev) => [...prev, newComment]);
      setComment('');
      isCommentDirtyRef.current = false;
      try {
        localStorage.removeItem(`comment_job_${effectiveSelectedJobId}`);
      } catch {
        // ignore
      }
      setSuccessAlert('Technician notes submitted and saved successfully!');
      setTimeout(() => setSuccessAlert(null), 3000);
      void syncActiveJobOnFocus();
    } catch (err) {
      console.error('Failed to save comment:', err);
      if (isOptimisticLockConflictError(err)) {
        setConflictState({
          open: true,
          latestJob: err.latestJob ?? null,
          attemptedStatus: null,
          message:
            'This job was updated by a dispatcher while you were saving notes. Your draft note has been preserved.',
        });
      } else {
        setErrorAlert(
          err instanceof Error
            ? err.message
            : 'Failed to save notes to server. Notes are saved locally.'
        );
      }
    } finally {
      setIsSavingComment(false);
    }
  };

  // Atomic, FSM-guarded status transition handler with optimistic locking & rollback
  const executeStatusTransition = async (
    targetStatus: CanonicalJobStatus,
    options?: { reason?: string; confirmed?: boolean }
  ) => {
    if (!effectiveSelectedJobId || !selectedJob) return;
    if (inFlightStatusRef.current) return;

    if (targetStatus === 'Completed' && !isChecklistComplete) {
      setStatusError('Complete all checklist items before completing this job.');
      return;
    }

    inFlightStatusRef.current = true;
    setIsUpdatingStatus(true);
    setPendingTargetStatus(targetStatus);
    setStatusError(null);
    setErrorAlert(null);

    try {
      const result = await transitionJobStatus(effectiveSelectedJobId, {
        targetStatus,
        expectedVersion:
          confirmedSnapshot?.version ??
          (selectedJob as unknown as { version?: number }).version ??
          1,
        expectedUpdatedAt:
          confirmedSnapshot?.updatedAt ?? selectedJob.updatedAt ?? undefined,
        reason: options?.reason,
        role: role ?? 'Technician',
        confirmed: options?.confirmed ?? true,
        authorizedToReopen: role === 'Admin',
      });

      const updatedMerged = result.merged;
      baselineSnapshotRef.current = updatedMerged;
      setConfirmedSnapshot(updatedMerged);
      setLastFailedTransition(null);
      setConfirmModalAction(null);

      if (targetStatus === 'Completed') {
        localStorage.removeItem(`checklist_job_${effectiveSelectedJobId}`);
        if (selectedJob.serviceRequestId) {
          localStorage.removeItem(`checklist_job_${selectedJob.serviceRequestId}`);
        }
        clearQueuedUploads(effectiveSelectedJobId).catch((storageErr) => {
          console.warn('Failed to clear offline photo queue on completion:', storageErr);
        });
        localStorage.removeItem(`comment_job_${effectiveSelectedJobId}`);
        setSuccessAlert('JOB COMPLETED & INVOICE SENT! Status set to Completed.');
      } else {
        setSuccessAlert(
          `Job status updated to ${getStatusDisplayLabel(updatedMerged.status)}.`
        );
      }
      setTimeout(() => setSuccessAlert(null), 5000);
      await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);
    } catch (err) {
      console.error('Status transition failed:', err);
      if (isOptimisticLockConflictError(err)) {
        setConfirmModalAction(null);
        setConflictState({
          open: true,
          latestJob: err.latestJob ?? null,
          attemptedStatus: targetStatus,
          message:
            'This job was updated by a dispatcher while you were editing. Your unsaved notes have been preserved.',
        });
      } else {
        const message =
          err instanceof Error
            ? err.message
            : 'Status update failed due to a network or server error. Please retry.';
        setStatusError(message);
        setErrorAlert(message);
        setLastFailedTransition({
          targetStatus,
          reason: options?.reason,
          confirmed: options?.confirmed,
        });
      }
    } finally {
      inFlightStatusRef.current = false;
      setIsUpdatingStatus(false);
      setPendingTargetStatus(null);
    }
  };

  const handleSelectStatusAction = (action: AllowedStatusAction) => {
    if (isUpdatingStatus || inFlightStatusRef.current) return;
    setStatusError(null);
    if (action.requiresConfirmation) {
      setConfirmModalAction(action);
      return;
    }
    void executeStatusTransition(action.targetStatus, { confirmed: true });
  };

  const handleConfirmModalSubmit = async (reason: string) => {
    if (!confirmModalAction) return;
    await executeStatusTransition(confirmModalAction.targetStatus, {
      reason,
      confirmed: true,
    });
  };

  const handleRetryFailedTransition = () => {
    if (!lastFailedTransition || isUpdatingStatus) return;
    void executeStatusTransition(lastFailedTransition.targetStatus, {
      reason: lastFailedTransition.reason,
      confirmed: lastFailedTransition.confirmed,
    });
  };

  const handleReloadLatestFromConflict = async (preserveDraftNotes = true) => {
    const draftNote = preserveDraftNotes ? comment : '';
    setConflictState({ open: false, latestJob: null, attemptedStatus: null, message: '' });
    setStatusError(null);
    await syncActiveJobOnFocus();
    if (preserveDraftNotes && draftNote) {
      setComment(draftNote);
      isCommentDirtyRef.current = true;
    }
    setSuccessAlert('Reloaded latest job state from server.');
    setTimeout(() => setSuccessAlert(null), 3000);
  };

  // Handle back navigation
  const handleBackNavigation = () => {
    if (previousView === 'TECH_DASHBOARD') {
      navigate('/tech-dashboard');
    } else {
      navigate(-1);
    }
  };

  const jobIdString = selectedJob
    ? `${formatJobNumber(selectedJob)} - ${selectedJob.clientName}`
    : 'No Active Job';

  return (
    <div className={styles.container}>
      {/* Top Banner for Offline Warning */}
      {!isOnline && (
        <div className={styles.offlineBanner}>
          <CloudIcon />
          <span>Offline Mode — Changes saved locally and will auto-sync when online.</span>
        </div>
      )}

      {/* Header Bar: White, bordered, shadowless header matching CRM layout style */}
      <header className={styles.header}>
        <div className={styles.headerRow}>
          <div className={styles.headerLeft}>
            <button
              onClick={handleBackNavigation}
              className={styles.backButton}
              aria-label="Back to dashboard"
            >
              <BackIcon />
            </button>

            <div className={styles.headerTitleWrapper}>
              <span className={styles.headerSubtitle}>Field Execution</span>
              <h1 className={styles.headerTitle}>{jobIdString}</h1>
            </div>
          </div>

          <div className={styles.headerRight}>
            {/* Job Selector Dropdown */}
            {activeJobs.length > 0 && (
              <select
                value={effectiveSelectedJobId}
                onChange={(e) => setSelectedJobId(e.target.value)}
                className={styles.jobSelect}
                aria-label="Select active job"
              >
                {activeJobs.map((j) => (
                  <option key={j.id || ''} value={j.id || ''}>
                    {formatJobNumber(j)} - {j.clientName}
                  </option>
                ))}
              </select>
            )}

            {/* Connectivity Status Pill */}
            <span className={isOnline ? styles.pillOnline : styles.pillOffline}>
              <CloudIcon />
              {isOnline ? 'ONLINE' : 'OFFLINE'}
            </span>

            {/* Confirmed Server Status Pill */}
            {selectedJob && (
              <span
                data-testid="header-job-status-badge"
                className={
                  normalizedConfirmedStatus === 'Completed'
                    ? styles.pillCompleted
                    : normalizedConfirmedStatus === 'InProgress'
                      ? styles.pillInProgress
                      : normalizedConfirmedStatus === 'Cancelled'
                        ? styles.pillOffline
                        : styles.pillScheduled
                }
              >
                {getStatusDisplayLabel(normalizedConfirmedStatus).toUpperCase()}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Concurrent Dispatcher Change Banner (Focus / Live Sync) */}
      {concurrentWarning && (
        <div
          role="alert"
          className={
            concurrentWarning.severity === 'error'
              ? styles.alertError
              : styles.alertError
          }
          style={{
            backgroundColor: concurrentWarning.severity === 'error' ? '#fef2f2' : '#fffbeb',
            borderColor: concurrentWarning.severity === 'error' ? '#fecaca' : '#fde68a',
            color: concurrentWarning.severity === 'error' ? '#b91c1c' : '#92400e',
          }}
        >
          <span>{concurrentWarning.message}</span>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => void handleReloadLatestFromConflict(true)}
              style={{ fontSize: '0.75rem', fontWeight: 700, textDecoration: 'underline' }}
            >
              Refresh State
            </button>
            <button onClick={() => setConcurrentWarning(null)}>×</button>
          </div>
        </div>
      )}

      {/* Terminal Job Read-Only Lock Notice */}
      {selectedJob && isJobLocked && (
        <div className={styles.alertSuccess} style={{ backgroundColor: '#f1f5f9', borderColor: '#cbd5e1', color: '#334155' }}>
          <span>
            This job is <strong>{getStatusDisplayLabel(normalizedConfirmedStatus)}</strong> and locked from further field edits.
            {role === 'Admin' ? ' As an Admin, you can Reopen it from Quick Actions.' : ''}
          </span>
        </div>
      )}

      {/* Alert Notices */}
      {errorAlert && (
        <div className={styles.alertError} role="alert">
          <span>{errorAlert}</span>
          <button onClick={() => setErrorAlert(null)}>×</button>
        </div>
      )}

      {successAlert && (
        <div className={styles.alertSuccess}>
          <span>{successAlert}</span>
          <button onClick={() => setSuccessAlert(null)}>×</button>
        </div>
      )}

      {/* Main Content Area */}
      {isTechnicianUnresolved ? (
        <div className={styles.noRecordsContainer}>
          <CloudIcon />
          <h2>Technician Profile Not Linked</h2>
          <p>
            Your signed-in account ({userEmail || 'unknown user'}) is not linked to an active technician record. Contact an administrator to link your profile.
          </p>
          <button
            onClick={handleBackNavigation}
            className={styles.buttonPrimary}
          >
            Back to Schedule
          </button>
        </div>
      ) : isUnauthorizedJobAccess ? (
        <div className={styles.noRecordsContainer}>
          <CloudIcon />
          <h2>Access Restricted</h2>
          <p>
            This work order is not assigned to your technician account. You can only view and execute jobs assigned to you.
          </p>
          <button
            onClick={() => {
              setSelectedJobId('');
              navigate('/tech-dashboard');
            }}
            className={styles.buttonPrimary}
          >
            View My Assigned Jobs
          </button>
        </div>
      ) : !selectedJob ? (
        <div className={styles.noRecordsContainer}>
          <CloudIcon />
          <h2>No Active Job Selected</h2>
          <p>
            {isAdminOrDispatcher
              ? 'To start executing work, schedule a job on the Dispatch timeline and make sure you select it from the dropdown above.'
              : 'No jobs are currently assigned to your technician account.'}
          </p>
          <button
            onClick={() => navigate(isAdminOrDispatcher ? '/admin' : '/tech-dashboard')}
            className={styles.buttonPrimary}
          >
            {isAdminOrDispatcher ? 'Go to Dispatch Board' : 'Back to Schedule'}
          </button>
        </div>
      ) : (
        <div className={styles.contentArea}>
          {/* LEFT-SIDE WORKSPACE LAYOUT (Approx. 70% width) */}
          <div className={styles.mainSection}>
            {/* UPPER SECTION: Active Task Summary Card styled identically to CRM's FINANCIAL SUMMARY PANEL */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Active Task Summary</span>
                <span className={styles.sectionSubtitle}>Live field execution status</span>
              </div>

              <div className={styles.metricGrid}>
                {/* Metric Card 1: Service Name */}
                <div className={styles.metricCard}>
                  <div className={styles.metricLabel}>Active Task / Scope</div>
                  <div className={styles.metricValue} title={selectedJob.serviceName}>
                    {selectedJob.serviceName}
                  </div>
                  <div className={styles.metricFooter}>Primary Work Order</div>
                </div>

                {/* Metric Card 2: Completion Progress */}
                <div className={styles.metricCard}>
                  <div className={styles.metricLabel}>Checklist Completion</div>
                  <div
                    className={
                      progressPercentage === 100
                        ? styles.metricValueGreen
                        : styles.metricValueOrange
                    }
                  >
                    {progressPercentage}%
                  </div>
                  <div className={styles.metricFooter}>
                    {checklist.filter((i) => i.checked).length} of {checklist.length} Steps Done
                  </div>
                </div>

                {/* Metric Card 3: Execution Status */}
                <div className={styles.metricCard}>
                  <div className={styles.metricLabel}>Execution Status</div>
                  <div style={{ marginTop: '4px' }}>
                    <span
                      className={
                        normalizedConfirmedStatus === 'Completed'
                          ? styles.pillCompleted
                          : normalizedConfirmedStatus === 'InProgress'
                            ? styles.pillInProgress
                            : normalizedConfirmedStatus === 'Cancelled'
                              ? styles.pillOffline
                              : styles.pillScheduled
                      }
                    >
                      {isLoadingJobDetails
                        ? 'SYNCING...'
                        : isUpdatingStatus
                          ? `${getStatusDisplayLabel(normalizedConfirmedStatus).toUpperCase()} (UPDATING...)`
                          : getStatusDisplayLabel(normalizedConfirmedStatus).toUpperCase()}
                    </span>
                  </div>
                  <div className={styles.metricFooter}>Real-time Dispatch Sync</div>
                </div>
              </div>
            </div>

            {/* MAIN BODY AREA: WORK CHECKLIST modeled exactly after CRM's JOB HISTORY TABLE */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Work Checklist</span>
                <span className={styles.pillProgress}>
                  {isUpdatingChecklist ? 'Syncing...' : `${progressPercentage}% Completed`}
                </span>
              </div>

              {/* Live Progress Bar */}
              <div className={styles.progressBarContainer}>
                <div
                  className={`${styles.progressBarFill} ${progressPercentage === 100 ? styles.complete : ''
                    }`}
                  style={{ width: `${progressPercentage}%` }}
                />
              </div>

              {/* High-density grid checklist table */}
              <div className={styles.checklistTableWrapper}>
                <div className={styles.checklistHeader}>
                  <div className={styles.checklistHeaderCol1}>Status</div>
                  <div className={styles.checklistHeaderCol2}>Standard Operating Procedure / Step</div>
                  <div className={styles.checklistHeaderCol3}>Verification</div>
                </div>

                {checklist.map((step, idx) => (
                  <div
                    key={step.id}
                    onClick={() => handleToggleStep(step.id)}
                    className={`${styles.checklistItem} ${step.checked ? styles.checked : ''}`}
                  >
                    {/* Gray circular checkbox / Green checked circle */}
                    <div
                      className={`${styles.checkboxCircle} ${step.checked ? styles.checked : ''}`}
                    >
                      {step.checked && <CheckIcon />}
                    </div>

                    <div
                      className={`${styles.checklistText} ${step.checked ? styles.checked : ''}`}
                    >
                      <span className={styles.checklistStepNumber}>{idx + 1}.</span>
                      {step.text}
                    </div>

                    <div className={styles.checklistStatusCol}>
                      {step.checked ? (
                        <span className={styles.pillCompleted}>DONE</span>
                      ) : (
                        <span className={styles.pillPending}>PENDING</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Photo Attachments & S3 Upload Card */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Job Site Photos</span>
                <span className={styles.pillCount}>
                  {uploadedPhotos.length + uploadQueue.length} Photos
                </span>
              </div>

              {/* Photo Capture CTA Button */}
              <label
                className={`${styles.photoUploadLabel} ${isUploading || isJobLocked ? styles.disabled : ''
                  }`}
              >
                <CameraIcon />
                {isUploading ? (
                  <>
                    <span className={styles.spinnerSmall} /> PROCESSING & UPLOADING...
                  </>
                ) : isJobLocked ? (
                  'PHOTO UPLOAD LOCKED'
                ) : (
                  'CAPTURE & UPLOAD JOB PHOTO'
                )}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                  capture="environment"
                  disabled={isUploading || isJobLocked}
                  onChange={handlePhotoSelect}
                  style={{ display: 'none' }}
                />
              </label>

              {/* Photos Grid */}
              {uploadQueue.length > 0 || uploadedPhotos.length > 0 ? (
                <div className={styles.photoGrid}>
                  {/* Queued Photos */}
                  {uploadQueue.map((item) => (
                    <div
                      key={item.id}
                      className={`${styles.photoCard} ${styles.queued}`}
                    >
                      <img
                        src={item.dataUrl}
                        alt="Queued photo"
                        className={`${styles.photoImg} ${styles.queued}`}
                      />
                      <button
                        onClick={() => handleDeleteQueuedPhoto(item)}
                        title="Remove offline photo"
                        className={styles.photoDeleteBtn}
                      >
                        <TrashIcon />
                      </button>
                      <div className={styles.photoQueuedBadge}>
                        QUEUED (OFFLINE)
                      </div>
                    </div>
                  ))}

                  {/* Uploaded Photos */}
                  {uploadedPhotos.map((photo) => (
                    <div key={photo.id} className={styles.photoCard}>
                      <img
                        src={photo.url}
                        alt={photo.name}
                        className={styles.photoImg}
                      />
                      <button
                        onClick={() => handleDeleteUploadedPhoto(photo)}
                        title="Delete photo"
                        className={styles.photoDeleteBtn}
                      >
                        <TrashIcon />
                      </button>
                      <div className={styles.photoCheckBadge}>
                        <CheckIcon />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.emptyPhotosNotice}>
                  No photos uploaded yet for this service job. Click above to attach inspection photos.
                </div>
              )}
            </div>

            {/* Technician Notes Card */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Technician Notes / Execution Log</span>
                <span className={styles.sectionSubtitle}>Stored with job history</span>
              </div>

              {/* Activity / Comments Feed */}
              {commentsFeed.length > 0 ? (
                <div className={styles.commentsFeedList}>
                  {commentsFeed.map((c, idx) => (
                    <div key={c.id || idx} className={styles.commentFeedItem}>
                      <div className={styles.commentFeedHeader}>
                        <span className={styles.commentFeedAuthor}>{c.author || 'Technician'}</span>
                        <span className={styles.commentFeedTime}>
                          {c.createdAt
                            ? new Date(c.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                              month: 'short',
                              day: 'numeric',
                            })
                            : 'Just now'}
                        </span>
                      </div>
                      <div className={styles.commentFeedBody}>{c.text}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.emptyCommentsNotice}>
                  💬 No technician notes or comments logged yet. Enter observations below.
                </div>
              )}

              <textarea
                value={comment}
                onChange={(e) => {
                  isCommentDirtyRef.current = true;
                  setComment(e.target.value);
                  localStorage.setItem(`comment_job_${effectiveSelectedJobId}`, e.target.value);
                }}
                disabled={isJobLocked}
                placeholder={
                  isJobLocked
                    ? 'Job is locked. Reopen job to add new technician notes.'
                    : 'Enter field observation notes, materials used, or remarks regarding this job...'
                }
                className={styles.formTextArea}
              />

              <button
                onClick={handleSaveComment}
                disabled={isSavingComment || !comment.trim() || isJobLocked}
                className={styles.buttonPrimary}
              >
                {isSavingComment ? (
                  <>
                    <span className={styles.spinnerSmall} /> SAVING NOTES...
                  </>
                ) : (
                  <>
                    <SaveIcon /> SUBMIT & SAVE NOTES
                  </>
                )}
              </button>
            </div>
          </div>

          {/* RIGHT-SIDE SIDEBAR CONTAINER (Approx. 30% width) */}
          <div className={styles.sidebarSection}>
            {/* Customer & Job Site Info Card: Replicating CRM's CLIENT PROFILE CARD */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Customer & Job Site Info</span>
              </div>

              <div className={styles.profileDetail}>
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Client Name</span>
                  <span className={`${styles.detailValue} ${styles.large}`}>
                    {selectedJob.clientName}
                  </span>
                </div>

                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Service Address</span>
                  <span className={`${styles.detailValue} ${styles.muted}`}>
                    {selectedJob.address}
                  </span>
                </div>

                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Contact Phone</span>
                  <span className={styles.detailValue}>
                    {selectedJob.phone ? (
                      <a href={`tel:${selectedJob.phone}`} className={styles.phoneLink}>
                        <PhoneIcon />
                        {selectedJob.phone}
                      </a>
                    ) : (
                      <span className={styles.detailValueMuted}>No phone listed</span>
                    )}
                  </span>
                </div>

                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Site Navigation / GPS</span>
                  <span className={styles.detailValue}>
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                        selectedJob.address
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.mapLink}
                    >
                      <MapIcon />
                      View on Google Maps
                    </a>
                  </span>
                </div>

                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Assigned Technician (Read-Only)</span>
                  <span className={`${styles.detailValue} ${styles.muted}`}>
                    {selectedJob.assignedTechnicianName}
                  </span>
                </div>

                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Scheduled Slot (Managed by Dispatch)</span>
                  <span className={`${styles.detailValue} ${styles.muted}`}>
                    {formatDisplayDate(selectedJob.scheduledDate)} ·{' '}
                    {formatTimeSlot(
                      selectedJob.startHour ?? 8,
                      (selectedJob.startHour ?? 8) + (selectedJob.duration ?? 2)
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick-Action Panel: Vertical Outline Buttons */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Quick Actions</span>
              </div>

              <div className={styles.quickActionsList}>
                {selectedJob.phone ? (
                  <a
                    href={`tel:${selectedJob.phone}`}
                    className={styles.buttonOutline}
                  >
                    <PhoneIcon />
                    Call Client
                  </a>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    className={styles.buttonOutline}
                  >
                    <PhoneIcon />
                    Call Client
                  </button>
                )}

                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                    selectedJob.address
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.buttonOutline}
                >
                  <MapIcon />
                  Open Map Route
                </a>

                {/* FSM-Guarded Status Actions & Atomic Rollback Controls */}
                <JobStatusControls
                  confirmedStatus={confirmedStatus}
                  role={role ?? 'Technician'}
                  isUpdating={isUpdatingStatus}
                  pendingTargetStatus={pendingTargetStatus}
                  errorMessage={statusError}
                  onRetry={lastFailedTransition ? handleRetryFailedTransition : undefined}
                  onDismissError={() => setStatusError(null)}
                  onSelectTransition={handleSelectStatusAction}
                  completeBlockedReason={
                    !isChecklistComplete
                      ? 'Complete all checklist steps before finishing this job'
                      : null
                  }
                />
              </div>
            </div>

            {isAdminOrDispatcher && (() => {
              const rawSched = scheduledJobs.find((j) => j.id === selectedJob.id);
              const rawSr = serviceRequests.find(
                (r) => r.id === selectedJob.serviceRequestId || r.id === selectedJob.id
              );
              const matchedClient = clients.find(
                (c) =>
                  c.name &&
                  selectedJob.clientName &&
                  c.name.trim().toLowerCase() === selectedJob.clientName.trim().toLowerCase()
              );
              const paymentStatus =
                rawSched?.clientPaymentStatus ?? rawSr?.clientPaymentStatus;
              if (normalizedConfirmedStatus !== 'Completed' && !paymentStatus) {
                return null;
              }
              return (
                <div className={styles.card}>
                  <ClientPaymentAction
                    jobId={rawSched?.id || rawSr?.id || selectedJob.id || ''}
                    jobLabel={jobIdString}
                    jobStatus={normalizedConfirmedStatus}
                    clientName={selectedJob.clientName}
                    clientEmail={matchedClient?.email}
                    defaultAmountCents={
                      rawSched?.clientPaymentAmountCents ?? rawSr?.clientPaymentAmountCents
                    }
                    defaultCurrency={
                      rawSched?.clientPaymentCurrency ?? rawSr?.clientPaymentCurrency
                    }
                    paymentStatus={paymentStatus}
                    paymentLinkUrl={
                      rawSched?.stripePaymentLinkUrl ?? rawSr?.stripePaymentLinkUrl
                    }
                    paidAt={rawSched?.clientPaidAt ?? rawSr?.clientPaidAt}
                    isAdmin={isAdminOrDispatcher}
                    onSent={async () => {
                      await Promise.allSettled([refetchScheduledJobs(), refetchServiceRequests()]);
                    }}
                  />
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Confirmation Modal for Complete / Cancel / Reopen */}
      <JobStatusConfirmModal
        open={Boolean(confirmModalAction)}
        onClose={() => !isUpdatingStatus && setConfirmModalAction(null)}
        onConfirm={handleConfirmModalSubmit}
        currentStatus={confirmedStatus}
        targetStatus={confirmModalAction?.targetStatus ?? null}
        jobLabel={jobIdString}
        requireReason={confirmModalAction?.requiresReason ?? false}
        reasonPrompt={confirmModalAction?.reasonPrompt}
        isSubmitting={isUpdatingStatus}
        errorMessage={statusError}
      />

      {/* Optimistic Lock 409 Conflict Resolution Modal */}
      <JobConflictModal
        open={conflictState.open}
        onClose={() =>
          setConflictState((prev) => ({ ...prev, open: false }))
        }
        onReloadLatest={handleReloadLatestFromConflict}
        message={conflictState.message}
        latestJob={conflictState.latestJob}
        hasUnsavedNotes={Boolean(comment.trim())}
        unsavedNotesPreview={comment.trim()}
        diffs={buildConflictFieldDiffs(
          {
            status: conflictState.attemptedStatus ?? confirmedStatus,
            comment: comment.trim() || undefined,
          },
          conflictState.latestJob
        )}
      />
    </div>
  );
}
