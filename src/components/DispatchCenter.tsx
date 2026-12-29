import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Snackbar,
  Typography,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthenticator } from '@aws-amplify/ui-react';
import type { Schema } from '../../amplify/data/resource';

import {
  useServiceRequests,
  useTechnicians,
  useScheduledJobs,
  useClients,
} from '../hooks/useDispatchData';
import {
  useDispatchScheduling,
  type ConflictModalState,
  type PendingScheduleDropState,
  type SelectedJobRelationsState,
} from '../hooks/useDispatchScheduling';
import { scheduledJobAPI, populateJobRelations } from '../services/api';
import CreateTechnicianModal, {
  type CreateTechnicianData,
} from './admin/modals/CreateTechnicianModal';
import DeleteServiceRequestModal from './modals/DeleteServiceRequestModal';
import AppLayout from './layout/AppLayout';
import { ServiceQueuePanel } from './dispatch/ServiceQueuePanel';
import {
  DispatchTimelinePanel,
  type EnrichedScheduledJob,
} from './dispatch/DispatchTimelinePanel';
import { WorkOrderDetailsPanel } from './dispatch/WorkOrderDetailsPanel';
import {
  JobChecklistEditor,
  type DispatchChecklistItem,
  type JobChecklistEditorProps,
  type JobPhoto,
} from './dispatch/JobChecklistEditorModal';
import {
  isValidChecklistItem,
  mapChecklistItem,
  parseChecklistFromNotes,
} from '../utils/checklistHelpers';
import styles from '../styles/UI/Dashboard.module.scss';
import { formatJobNumber } from '../utils/formatters';
import {
  formatDisplayDate,
  getTodayString,
  getCalendarMinDateString,
  isDateWithinCalendarRange,
} from '../utils/jobHelpers';
import { useUserRole } from '../hooks/useUserRole';
import {
  normalizeJobStatus,
  toServiceRequestStatus,
  type AllowedStatusAction,
  type CanonicalJobStatus,
  type JobSnapshot,
} from '../utils/jobStateMachine';
import { buildConflictFieldDiffs } from '../utils/jobLifecycleHelpers';
import JobStatusConfirmModal from './common/JobStatusConfirmModal';
import JobConflictModal from './common/JobConflictModal';

export type { DispatchChecklistItem, JobChecklistEditorProps };
export { JobChecklistEditor };

type ServiceRequest = Schema['ServiceRequest']['type'];

// Hours for the schedule grid (7 AM to 7 PM inclusive - 13 hourly slots)
const hours = Array.from({ length: 13 }, (_, i) => i + 7);

type ProfileUser = {
  username?: string;
  signInDetails?: {
    loginId?: string;
  };
  attributes?: Record<string, string | undefined>;
};

type ExtendedScheduledJob = Schema['ScheduledJob']['type'] & {
  clientName?: string;
  client?: string;
  serviceType?: string;
  service?: string;
  service_name?: string;
  location?: string;
  address?: string;
  requestTime?: string;
  estimatedDuration?: string;
  priority?: 'high' | 'medium' | 'low';
  type?: 'Emergency' | 'WebRequest' | 'Scheduled';
  version?: number;
};

/**
 * Principal Dispatch Command Center Dashboard Component
 */
export const DispatchCenter: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const urlJobId = searchParams.get('jobId') || searchParams.get('highlight');
  const urlDate = searchParams.get('date');

  const { user } = useAuthenticator((context) => [context.user]);
  const profileUser = user as ProfileUser | undefined;

  // Layout & Selection State
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [userRightPanelOpen, setUserRightPanelOpen] = useState<boolean | undefined>(undefined);
  const [userSelectedRequestId, setUserSelectedRequestId] = useState<string | null | undefined>(
    undefined
  );

  const [showNotification, setShowNotification] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState('');
  const [notificationType, setNotificationType] = useState<'success' | 'error' | 'warning'>(
    'success'
  );
  const [notificationKey, setNotificationKey] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [userSelectedDate, setUserSelectedDate] = useState<string | undefined>(undefined);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [pendingScheduleDrop, setPendingScheduleDrop] =
    useState<PendingScheduleDropState | null>(null);

  // Synchronize state resets when URL parameters change
  const [prevUrlState, setPrevUrlState] = useState({ urlJobId, urlDate });
  if (prevUrlState.urlJobId !== urlJobId || prevUrlState.urlDate !== urlDate) {
    setPrevUrlState({ urlJobId, urlDate });
    setUserSelectedRequestId(undefined);
    setUserRightPanelOpen(undefined);
    setUserSelectedDate(undefined);
  }

  // Modal states
  const [checklistModalOpen, setChecklistModalOpen] = useState(false);
  const [checklistModalJobId, setChecklistModalJobId] = useState<string | null>(null);
  const [checklistDraftItems, setChecklistDraftItems] = useState<DispatchChecklistItem[]>([]);
  const [createTechModalOpen, setCreateTechModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [jobIdToDelete, setJobIdToDelete] = useState<string | null>(null);

  const adminDisplayName =
    profileUser?.attributes?.name ||
    profileUser?.attributes?.given_name ||
    (profileUser?.signInDetails?.loginId ? profileUser.signInDetails.loginId.split('@')[0] : '') ||
    profileUser?.username ||
    'ContractorHub Dispatch';

  const { role } = useUserRole();

  // Real-time data streams
  const {
    serviceRequests,
    loading: srLoading,
    error: srError,
    refetch: refetchServiceRequests,
    updateServiceRequest,
    deleteServiceRequest,
  } = useServiceRequests();
  const {
    technicians,
    loading: techLoading,
    error: techError,
    refetch: refetchTechnicians,
    createTechnician,
  } = useTechnicians();
  const {
    scheduledJobs,
    refetch: refetchScheduledJobs,
    createScheduledJob,
    updateScheduledJob,
    deleteScheduledJob,
    transitionJobStatus,
  } = useScheduledJobs();
  const { clients, loading: clLoading } = useClients();

  const resyncDispatchData = useCallback(async (): Promise<void> => {
    await Promise.allSettled([refetchScheduledJobs(), refetchServiceRequests()]);
  }, [refetchScheduledJobs, refetchServiceRequests]);

  // URL Deep-linking resolution
  const targetRequestFromUrl = useMemo(() => {
    if (!urlJobId) return null;
    return serviceRequests.find((r) => r.id === urlJobId) || null;
  }, [urlJobId, serviceRequests]);

  const targetScheduledJobFromUrl = useMemo(() => {
    if (!urlJobId) return null;
    return (
      scheduledJobs.find((j) => j.serviceRequestId === urlJobId || j.id === urlJobId) || null
    );
  }, [urlJobId, scheduledJobs]);

  const urlResolvedRequestId = useMemo(() => {
    if (!urlJobId) return null;
    return targetRequestFromUrl?.id || targetScheduledJobFromUrl?.serviceRequestId || urlJobId;
  }, [urlJobId, targetRequestFromUrl, targetScheduledJobFromUrl]);

  const selectedRequest =
    userSelectedRequestId !== undefined
      ? userSelectedRequestId
      : urlJobId
      ? urlResolvedRequestId
      : null;

  const rightPanelOpen =
    userRightPanelOpen !== undefined
      ? userRightPanelOpen
      : Boolean(
          urlJobId &&
            (targetRequestFromUrl || targetScheduledJobFromUrl || urlResolvedRequestId)
        );

  const selectedDate =
    userSelectedDate !== undefined
      ? userSelectedDate
      : urlDate ||
        targetScheduledJobFromUrl?.scheduledDate ||
        (targetRequestFromUrl as { scheduledDate?: string | null } | null)?.scheduledDate ||
        getTodayString();

  const setSelectedRequest = useCallback(
    (val: string | null | ((prev: string | null) => string | null)) => {
      if (typeof val === 'function') {
        setUserSelectedRequestId((prev) =>
          val(prev !== undefined ? prev : urlJobId ? urlResolvedRequestId : null)
        );
      } else {
        setUserSelectedRequestId(val);
      }
    },
    [urlJobId, urlResolvedRequestId]
  );

  const setRightPanelOpen = useCallback(
    (val: boolean | ((prev: boolean) => boolean)) => {
      if (typeof val === 'function') {
        setUserRightPanelOpen((prev) =>
          val(
            prev !== undefined
              ? prev
              : Boolean(
                  urlJobId &&
                    (targetRequestFromUrl || targetScheduledJobFromUrl || urlResolvedRequestId)
                )
          )
        );
      } else {
        setUserRightPanelOpen(val);
      }
    },
    [urlJobId, targetRequestFromUrl, targetScheduledJobFromUrl, urlResolvedRequestId]
  );

  const setSelectedDate = useCallback(
    (val: string | ((prev: string) => string)) => {
      if (typeof val === 'function') {
        setUserSelectedDate((prev) =>
          val(
            prev !== undefined
              ? prev
              : urlDate ||
                  targetScheduledJobFromUrl?.scheduledDate ||
                  (targetRequestFromUrl as { scheduledDate?: string | null } | null)
                    ?.scheduledDate ||
                  getTodayString()
          )
        );
      } else {
        setUserSelectedDate(val);
      }
    },
    [urlDate, targetScheduledJobFromUrl, targetRequestFromUrl]
  );

  const showNotification_ = useCallback(
    (message: string, type: 'success' | 'error' | 'warning' = 'success') => {
      setNotificationMessage(message);
      setNotificationType(type);
      setNotificationKey((prev) => prev + 1);
      setShowNotification(true);
    },
    []
  );

  const handleJobSelect = useCallback(
    (jobId?: string | null) => {
      if (!jobId) return;
      try {
        sessionStorage.setItem('previousView', 'ADMIN');
      } catch {
        // Ignore storage restrictions
      }
      setSelectedRequest(jobId);
      setRightPanelOpen(true);
    },
    [setSelectedRequest, setRightPanelOpen]
  );

  const minCalendarDate = getCalendarMinDateString(3);

  const handleDateChange = (newDate: string) => {
    const target = newDate || getTodayString();
    if (!isDateWithinCalendarRange(target, 3)) {
      showNotification_(
        `Calendar history is limited to 3 months back (${minCalendarDate}).`,
        'warning'
      );
      setSelectedDate(minCalendarDate);
      return;
    }
    setSelectedDate(target);
  };

  const handleStepDate = (offsetDays: number) => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const next = new Date(y, (m || 1) - 1, (d || 1) + offsetDays);
    const yyyy = next.getFullYear();
    const mm = String(next.getMonth() + 1).padStart(2, '0');
    const dd = String(next.getDate()).padStart(2, '0');
    handleDateChange(`${yyyy}-${mm}-${dd}`);
  };

  const handleCreateTechnician = async (techData: CreateTechnicianData) => {
    try {
      const created = await createTechnician(techData);
      showNotification_(
        `Technician "${created?.name || techData.name}" created successfully!`,
        'success'
      );
    } catch (err) {
      console.error('Failed to create technician:', err);
      const msg = err instanceof Error ? err.message : 'Failed to create technician';
      showNotification_(msg, 'error');
      throw err;
    }
  };

  const filteredJobs = useMemo<EnrichedScheduledJob[]>(() => {
    return scheduledJobs
      .filter((job) => {
        const jobDate = job.scheduledDate || getTodayString();
        return jobDate === selectedDate;
      })
      .map((job) => {
        const extJob = job as ExtendedScheduledJob;
        const req = serviceRequests.find((r) => r.id === job.serviceRequestId);
        const serviceType = req?.service || extJob.serviceType || extJob.service || '';
        const clientName = req?.client || extJob.clientName || extJob.client || 'Unknown';
        const resolvedStatus =
          (req?.status as string) === 'Cancelled'
            ? 'Cancelled'
            : job.status || req?.status || 'Scheduled';
        const resolvedJobNumber =
          extJob.jobNumber ||
          (req as { jobNumber?: string | null } | undefined)?.jobNumber ||
          undefined;
        return {
          ...job,
          ...(resolvedJobNumber ? { jobNumber: resolvedJobNumber } : {}),
          status: resolvedStatus,
          serviceType,
          service_name: serviceType,
          clientName,
        };
      });
  }, [scheduledJobs, selectedDate, serviceRequests]);

  const pendingRequests = useMemo(() => {
    return serviceRequests.filter(
      (req) => req.status === 'Unassigned' || (!req.status && !req.assignedTechnicianId)
    );
  }, [serviceRequests]);

  const selectedServiceReq = useMemo(() => {
    if (!selectedRequest) return null;
    const directMatch = serviceRequests.find((r) => r.id === selectedRequest);
    if (directMatch) return directMatch;

    const matchedJob = scheduledJobs.find(
      (j) => j.id === selectedRequest || j.serviceRequestId === selectedRequest
    ) as ExtendedScheduledJob | undefined;
    if (matchedJob) {
      const existingReq = serviceRequests.find((r) => r.id === matchedJob.serviceRequestId);
      if (existingReq) return existingReq;

      const synthesizedReq: ServiceRequest = {
        id: matchedJob.serviceRequestId || matchedJob.id || selectedRequest,
        jobNumber: matchedJob.jobNumber ?? null,
        client: matchedJob.clientName || matchedJob.client || 'Client',
        service:
          matchedJob.serviceType ||
          matchedJob.service ||
          matchedJob.service_name ||
          'Scheduled Service',
        location: matchedJob.location || matchedJob.address || 'On Site',
        requestTime: matchedJob.requestTime || `${matchedJob.startHour || 9}:00`,
        estimatedDuration: matchedJob.estimatedDuration || `${matchedJob.duration || 1} hr`,
        priority: matchedJob.priority || 'medium',
        type: matchedJob.type || 'Scheduled',
        status: (matchedJob.status as ServiceRequest['status']) || 'Assigned',
        notes: matchedJob.notes || '',
        assignedTechnicianId: matchedJob.techId || null,
      };
      return synthesizedReq;
    }

    return null;
  }, [selectedRequest, serviceRequests, scheduledJobs]);

  // Edit states for right panel
  const [editService, setEditService] = useState('');
  const [editPriority, setEditPriority] = useState<'high' | 'medium' | 'low'>('low');
  const [editLocation, setEditLocation] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editType, setEditType] = useState<'Emergency' | 'WebRequest' | 'Scheduled'>('Scheduled');
  const [editTechnicianId, setEditTechnicianId] = useState<string>('');
  const [editStatus, setEditStatus] = useState<string>('Unassigned');
  const [editErrors, setEditErrors] = useState<{ service?: string; location?: string }>({});
  const [syncedServiceReqKey, setSyncedServiceReqKey] = useState<string | null>(null);
  const [syncedEntityId, setSyncedEntityId] = useState<string | null>(null);
  const [syncedBaseline, setSyncedBaseline] = useState<JobSnapshot | null>(null);
  const [hasRemoteUpdateBanner, setHasRemoteUpdateBanner] = useState(false);

  // Status FSM, confirmation modal, and optimistic conflict states
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [pendingTargetStatus, setPendingTargetStatus] = useState<CanonicalJobStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [lastFailedStatusAction, setLastFailedStatusAction] = useState<{
    targetStatus: CanonicalJobStatus;
    reason?: string;
  } | null>(null);
  const [confirmModalAction, setConfirmModalAction] = useState<AllowedStatusAction | null>(null);
  const [conflictModalState, setConflictModalState] = useState<ConflictModalState>({
    open: false,
    latestJob: null,
    message: '',
  });

  const rightPanelJob = useMemo(() => {
    if (!selectedServiceReq && !selectedRequest) return null;
    const targetId = selectedServiceReq?.id || selectedRequest;
    return (
      scheduledJobs.find(
        (j) =>
          j.id === selectedRequest ||
          j.serviceRequestId === selectedRequest ||
          j.id === targetId ||
          j.serviceRequestId === targetId ||
          (selectedServiceReq &&
            (j.serviceRequestId === selectedServiceReq.id || j.id === selectedServiceReq.id))
      ) || null
    );
  }, [selectedServiceReq, selectedRequest, scheduledJobs]);

  const isEditFormDirty = Boolean(
    syncedBaseline &&
      selectedServiceReq &&
      syncedEntityId === selectedServiceReq.id &&
      (editService !== (syncedBaseline.service || '') ||
        editPriority !== (syncedBaseline.priority || 'low') ||
        editLocation !== (syncedBaseline.location || '') ||
        editNotes !== (syncedBaseline.notes || '') ||
        editType !== (syncedBaseline.type || 'Scheduled') ||
        editTechnicianId !== String(syncedBaseline.techId || '') ||
        normalizeJobStatus(editStatus) !== normalizeJobStatus(syncedBaseline.status || 'Unassigned'))
  );

  const selectedServiceReqKey = selectedServiceReq
    ? JSON.stringify([
        selectedServiceReq.id,
        selectedServiceReq.service,
        selectedServiceReq.priority,
        selectedServiceReq.location,
        selectedServiceReq.notes,
        selectedServiceReq.type,
        selectedServiceReq.status,
        selectedServiceReq.assignedTechnicianId,
        (selectedServiceReq as { version?: number }).version ?? 1,
        selectedServiceReq.updatedAt,
        rightPanelJob?.techId,
        rightPanelJob?.status,
        (rightPanelJob as { version?: number } | null)?.version ?? 1,
        rightPanelJob?.updatedAt,
      ])
    : null;

  if (selectedServiceReq && selectedServiceReqKey !== syncedServiceReqKey) {
    const isSwitchingWorkOrder = syncedEntityId !== selectedServiceReq.id;
    const rawEffectiveStatus =
      (selectedServiceReq.status as string) === 'Cancelled'
        ? 'Cancelled'
        : rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
    const effectiveSelectStatus = toServiceRequestStatus(normalizeJobStatus(rawEffectiveStatus));
    const nextSnapshot: JobSnapshot = {
      id: rightPanelJob?.id || selectedServiceReq.id!,
      serviceRequestId: selectedServiceReq.id!,
      service: selectedServiceReq.service || '',
      priority: selectedServiceReq.priority || 'low',
      location: selectedServiceReq.location || '',
      notes: selectedServiceReq.notes || '',
      type: selectedServiceReq.type || 'Scheduled',
      status: rawEffectiveStatus,
      techId: rightPanelJob?.techId ?? selectedServiceReq.assignedTechnicianId ?? null,
      assignedTechnicianId: selectedServiceReq.assignedTechnicianId ?? rightPanelJob?.techId ?? null,
      scheduledDate: rightPanelJob?.scheduledDate ?? null,
      startHour: rightPanelJob?.startHour ?? null,
      version:
        (rightPanelJob as { version?: number } | null)?.version ??
        (selectedServiceReq as { version?: number }).version ??
        1,
      updatedAt: rightPanelJob?.updatedAt || selectedServiceReq.updatedAt || null,
    };

    if (isSwitchingWorkOrder || !isEditFormDirty) {
      setSyncedServiceReqKey(selectedServiceReqKey);
      setSyncedEntityId(selectedServiceReq.id || null);
      setSyncedBaseline(nextSnapshot);
      setEditService(selectedServiceReq.service || '');
      setEditPriority(selectedServiceReq.priority || 'low');
      setEditLocation(selectedServiceReq.location || '');
      setEditNotes(selectedServiceReq.notes || '');
      setEditType(selectedServiceReq.type || 'Scheduled');
      setEditTechnicianId(nextSnapshot.techId || '');
      setEditStatus(effectiveSelectStatus);
      setEditErrors({});
      setStatusError(null);
      setHasRemoteUpdateBanner(false);
    } else {
      setSyncedServiceReqKey(selectedServiceReqKey);
      setHasRemoteUpdateBanner(true);
    }
  } else if (!selectedServiceReq && syncedServiceReqKey) {
    setSyncedServiceReqKey(null);
    setSyncedEntityId(null);
    setSyncedBaseline(null);
    setHasRemoteUpdateBanner(false);
    setEditErrors({});
    setEditTechnicianId('');
  }

  const techFeedback = useMemo(() => {
    const job = rightPanelJob || selectedServiceReq;
    if (!job) return null;

    let comment = '';
    let photos: JobPhoto[] = [];

    if (job.notes && !job.notes.startsWith('CHECKLIST:')) {
      try {
        const parsed: unknown = JSON.parse(job.notes);
        if (parsed && typeof parsed === 'object') {
          const obj = parsed as {
            comment?: unknown;
            photos?: unknown;
            technicianPhotos?: unknown;
          };
          if (typeof obj.comment === 'string') comment = obj.comment;
          if (Array.isArray(obj.photos)) photos = obj.photos as JobPhoto[];
          else if (Array.isArray(obj.technicianPhotos))
            photos = obj.technicianPhotos as JobPhoto[];
        }
      } catch {
        comment = job.notes;
      }
    }

    const jId = job.id || (job as { serviceRequestId?: string }).serviceRequestId;
    if (!comment && jId) {
      try {
        const cachedComment = localStorage.getItem(`comment_job_${jId}`);
        if (cachedComment) comment = cachedComment;
      } catch {
        // Ignore storage access issues
      }
    }
    if (photos.length === 0 && jId) {
      try {
        const cachedPhotos = localStorage.getItem(`photos_job_${jId}`);
        if (cachedPhotos) {
          const parsed: unknown = JSON.parse(cachedPhotos);
          if (Array.isArray(parsed)) photos = parsed as JobPhoto[];
        }
      } catch {
        // Ignore storage access issues
      }
    }

    if (!comment && photos.length === 0) return null;
    return { comment, photos };
  }, [rightPanelJob, selectedServiceReq]);

  const [selectedJobRelations, setSelectedJobRelations] = useState<SelectedJobRelationsState | null>(
    null
  );
  const [loadedRelationsKey, setLoadedRelationsKey] = useState<string | null>(null);
  const isLoadingRelations = Boolean(selectedRequest && loadedRelationsKey !== selectedRequest);

  useEffect(() => {
    if (!selectedRequest) return;

    let isMounted = true;
    const fetchRelations = async () => {
      try {
        const jobWithRelations = await scheduledJobAPI.getJobWithRelations(selectedRequest);
        if (isMounted) {
          setSelectedJobRelations({
            technicianPhotos: jobWithRelations?.technicianPhotos || [],
            comments: jobWithRelations?.comments || [],
            checklistItems: jobWithRelations?.checklistItems || [],
          });
          setLoadedRelationsKey(selectedRequest);
        }
      } catch (err) {
        console.error('Error fetching job relations for right panel:', err);
        if (isMounted) {
          const fallbackPopulated = populateJobRelations(
            rightPanelJob || selectedServiceReq,
            selectedServiceReq
          );
          setSelectedJobRelations({
            technicianPhotos: fallbackPopulated?.technicianPhotos || [],
            comments: fallbackPopulated?.comments || [],
            checklistItems: fallbackPopulated?.checklistItems || [],
          });
          setLoadedRelationsKey(selectedRequest);
        }
      }
    };

    void fetchRelations();

    return () => {
      isMounted = false;
    };
  }, [selectedRequest, scheduledJobs, serviceRequests, rightPanelJob, selectedServiceReq]);

  const selectedClient = useMemo(() => {
    if (!selectedServiceReq) return null;
    return clients.find((c) => c.name === selectedServiceReq.client) || null;
  }, [selectedServiceReq, clients]);

  const getTechnicianName = useCallback(
    (techId?: string | null): string => {
      if (!techId) return 'Unknown';
      return technicians.find((t) => t.id === techId)?.name || 'Unknown';
    },
    [technicians]
  );

  const getTechnicianColor = useCallback(
    (techId: string): string => {
      return technicians.find((t) => t.id === techId)?.color || '#9e9e9e';
    },
    [technicians]
  );

  const getAvatarInitials = useCallback((name: string): string => {
    return name
      .split(' ')
      .map((n) => n[0])
      .join('')
      .toUpperCase();
  }, []);

  const getPriorityColor = useCallback((priority: string | null | undefined) => {
    switch (priority) {
      case 'high':
        return '#f44336';
      case 'medium':
        return '#ff9800';
      case 'low':
        return '#4caf50';
      default:
        return '#9e9e9e';
    }
  }, []);

  const openChecklistModal = useCallback(
    (jobId: string, jobNotes?: string | null, currentItems?: DispatchChecklistItem[]) => {
      const initialItems = Array.isArray(currentItems)
        ? currentItems.filter(isValidChecklistItem).map(mapChecklistItem)
        : parseChecklistFromNotes(jobNotes, jobId);
      setChecklistDraftItems(initialItems);
      setChecklistModalJobId(jobId);
      setChecklistModalOpen(true);
    },
    []
  );

  const handleReloadLatestFromConflict = async (preserveDraftNotes = true) => {
    const draftNotes = preserveDraftNotes ? editNotes : '';
    setConflictModalState({ open: false, latestJob: null, message: '' });
    setHasRemoteUpdateBanner(false);
    setSyncedServiceReqKey(null);
    setSyncedEntityId(null);
    await Promise.all([refetchScheduledJobs(), refetchServiceRequests()]);
    if (preserveDraftNotes && draftNotes) {
      setEditNotes(draftNotes);
    }
    showNotification_('Reloaded latest work order state.', 'success');
  };

  const handleDeleteClick = useCallback(
    (id?: string) => {
      const targetId = id || selectedServiceReq?.id;
      if (!targetId) {
        showNotification_('No work order selected to delete', 'error');
        return;
      }
      setJobIdToDelete(targetId);
      setIsDeleteModalOpen(true);
    },
    [selectedServiceReq, showNotification_]
  );

  const handleCancelDelete = () => {
    if (isSaving) return;
    setIsDeleteModalOpen(false);
    setJobIdToDelete(null);
  };

  const handleDragStart = useCallback(
    (event: React.DragEvent<HTMLDivElement>, type: 'request' | 'job', id: string) => {
      setIsDragging(true);
      const payload = JSON.stringify({ type, id });
      event.dataTransfer.setData('application/json', payload);
      event.dataTransfer.setData('text/plain', payload);
      event.dataTransfer.effectAllowed = 'move';
    },
    []
  );

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
  }, []);

  const {
    handleSave,
    executeDispatcherStatusTransition,
    handleSelectDispatcherStatusAction,
    handleConfirmDelete,
    handleChecklistSave,
    executeRequestAssignment,
    handleDrop,
  } = useDispatchScheduling({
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
  });

  return (
    <AppLayout hideSubHeader activePage="dashboard" fullWidth noScroll>
      <Box className={styles.dashboardRoot}>
        <ServiceQueuePanel
          leftPanelOpen={leftPanelOpen}
          selectedDate={selectedDate}
          minCalendarDate={minCalendarDate}
          srLoading={srLoading}
          srError={srError}
          pendingRequests={pendingRequests}
          scheduledJobs={scheduledJobs}
          selectedRequest={selectedRequest}
          urlJobId={urlJobId}
          onDateChange={handleDateChange}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onJobSelect={handleJobSelect}
          onRetryServiceRequests={() => void refetchServiceRequests({ isRetry: true })}
          onNavigateToCrm={() => navigate('/crm')}
          getPriorityColor={getPriorityColor}
        />

        <DispatchTimelinePanel
          selectedDate={selectedDate}
          minCalendarDate={minCalendarDate}
          hours={hours}
          techLoading={techLoading}
          techError={techError}
          technicians={technicians}
          filteredJobs={filteredJobs}
          scheduledJobs={scheduledJobs}
          serviceRequests={serviceRequests}
          selectedRequest={selectedRequest}
          urlJobId={urlJobId}
          isDragging={isDragging}
          onStepDate={handleStepDate}
          onDateChange={handleDateChange}
          onOpenCreateTechModal={() => setCreateTechModalOpen(true)}
          onRetryTechnicians={() => void refetchTechnicians({ isRetry: true })}
          onNavigateToCrm={() => navigate('/crm')}
          onDrop={handleDrop}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onJobSelect={handleJobSelect}
          getAvatarInitials={getAvatarInitials}
          getTechnicianColor={getTechnicianColor}
        />

        <WorkOrderDetailsPanel
          rightPanelOpen={rightPanelOpen}
          setRightPanelOpen={setRightPanelOpen}
          clLoading={clLoading}
          selectedRequest={selectedRequest}
          selectedServiceReq={selectedServiceReq}
          rightPanelJob={rightPanelJob}
          selectedClient={selectedClient}
          scheduledJobs={scheduledJobs}
          technicians={technicians}
          role={role}
          isSaving={isSaving}
          isUpdatingStatus={isUpdatingStatus}
          pendingTargetStatus={pendingTargetStatus}
          statusError={statusError}
          setStatusError={setStatusError}
          lastFailedStatusAction={lastFailedStatusAction}
          hasRemoteUpdateBanner={hasRemoteUpdateBanner}
          editService={editService}
          setEditService={setEditService}
          editLocation={editLocation}
          setEditLocation={setEditLocation}
          editPriority={editPriority}
          setEditPriority={setEditPriority}
          editType={editType}
          setEditType={setEditType}
          editTechnicianId={editTechnicianId}
          setEditTechnicianId={setEditTechnicianId}
          editStatus={editStatus}
          setEditStatus={setEditStatus}
          editNotes={editNotes}
          setEditNotes={setEditNotes}
          editErrors={editErrors}
          setEditErrors={setEditErrors}
          selectedJobRelations={selectedRequest ? selectedJobRelations : null}
          isLoadingRelations={isLoadingRelations}
          techFeedback={techFeedback}
          getAvatarInitials={getAvatarInitials}
          onSave={handleSave}
          onDeleteClick={handleDeleteClick}
          onExecuteStatusTransition={executeDispatcherStatusTransition}
          onSelectStatusAction={handleSelectDispatcherStatusAction}
          onSetConfirmModalAction={setConfirmModalAction}
          onSetConflictModalState={setConflictModalState}
          onOpenChecklistModal={openChecklistModal}
          onPreviewImage={(url) => setPreviewImageUrl(url)}
        />

        {/* Left Panel Toggle Button */}
        <IconButton
          onClick={() => setLeftPanelOpen(!leftPanelOpen)}
          className={`${styles.dashboardToggle} ${styles.dashboardToggleLeft} ${
            leftPanelOpen ? styles.dashboardToggleLeftOpen : styles.dashboardToggleLeftClosed
          }`}
        >
          {leftPanelOpen ? (
            <ChevronLeftIcon className={styles.dashboardToggleIcon} />
          ) : (
            <ChevronRightIcon className={styles.dashboardToggleIcon} />
          )}
        </IconButton>

        {/* Right Panel Toggle Button */}
        <IconButton
          onClick={() => setRightPanelOpen(!rightPanelOpen)}
          className={`${styles.dashboardToggle} ${styles.dashboardToggleRight} ${
            rightPanelOpen ? styles.dashboardToggleRightOpen : styles.dashboardToggleRightClosed
          }`}
        >
          {rightPanelOpen ? (
            <ChevronRightIcon className={styles.dashboardToggleIcon} />
          ) : (
            <ChevronLeftIcon className={styles.dashboardToggleIcon} />
          )}
        </IconButton>

        {/* Notification Toast */}
        <Snackbar
          key={notificationKey}
          open={showNotification}
          autoHideDuration={4000}
          onClose={(_event, reason) => {
            if (reason === 'clickaway') return;
            setShowNotification(false);
          }}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
          sx={{ zIndex: 9999 }}
        >
          <Alert
            onClose={() => setShowNotification(false)}
            severity={notificationType}
            variant="filled"
            className={styles.dashboardToastAlert}
            sx={{
              minWidth: '320px',
              boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
              fontWeight: 600,
            }}
          >
            {notificationMessage}
          </Alert>
        </Snackbar>

        {/* Dispatcher Checklist Editor Modal */}
        <JobChecklistEditor
          key={`${checklistModalJobId || 'none'}-${checklistModalOpen}`}
          open={checklistModalOpen}
          onClose={() => setChecklistModalOpen(false)}
          jobId={checklistModalJobId}
          items={checklistDraftItems}
          onSave={handleChecklistSave}
          updateScheduledJob={updateScheduledJob}
          onNotification={showNotification_}
        />

        {/* Create Technician Modal */}
        <CreateTechnicianModal
          isOpen={createTechModalOpen}
          onClose={() => setCreateTechModalOpen(false)}
          existingTechnicians={technicians}
          onSubmit={handleCreateTechnician}
        />

        {/* Delete Service Request Confirmation Modal */}
        <DeleteServiceRequestModal
          isOpen={isDeleteModalOpen}
          onClose={handleCancelDelete}
          onConfirm={handleConfirmDelete}
          jobId={jobIdToDelete}
          isDeleting={isSaving}
        />

        {/* FSM Status Transition Confirmation Modal */}
        <JobStatusConfirmModal
          open={Boolean(confirmModalAction)}
          onClose={() => !isUpdatingStatus && setConfirmModalAction(null)}
          onConfirm={(reason) =>
            confirmModalAction
              ? executeDispatcherStatusTransition(confirmModalAction.targetStatus, reason)
              : undefined
          }
          currentStatus={rightPanelJob?.status || selectedServiceReq?.status || 'Unassigned'}
          targetStatus={confirmModalAction?.targetStatus ?? null}
          jobLabel={
            selectedServiceReq
              ? `${formatJobNumber(selectedServiceReq, scheduledJobs)} — ${selectedServiceReq.service}`
              : undefined
          }
          requireReason={confirmModalAction?.requiresReason ?? false}
          reasonPrompt={confirmModalAction?.reasonPrompt}
          isSubmitting={isUpdatingStatus}
          errorMessage={statusError}
        />

        {/* Optimistic Lock 409 Conflict Modal */}
        <JobConflictModal
          open={conflictModalState.open}
          onClose={() => setConflictModalState((prev) => ({ ...prev, open: false }))}
          onReloadLatest={handleReloadLatestFromConflict}
          title="Work Order Conflict Detected"
          message={conflictModalState.message}
          latestJob={conflictModalState.latestJob}
          hasUnsavedNotes={Boolean(editNotes.trim())}
          unsavedNotesPreview={editNotes.trim()}
          diffs={buildConflictFieldDiffs(
            {
              status: editStatus,
              service: editService,
              location: editLocation,
              notes: editNotes,
            },
            conflictModalState.latestJob,
            getTechnicianName
          )}
        />

        {/* Schedule Confirmation Modal when dropped slot differs from client-requested schedule */}
        <Dialog
          open={Boolean(pendingScheduleDrop)}
          onClose={() => !isSaving && setPendingScheduleDrop(null)}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle sx={{ fontWeight: 700, fontSize: '1.05rem' }}>
            Confirm Job Schedule
          </DialogTitle>
          <DialogContent dividers>
            {pendingScheduleDrop && (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
                <Typography variant="body2">
                  Assigning <strong>{getTechnicianName(pendingScheduleDrop.techId)}</strong> to{' '}
                  <strong>{pendingScheduleDrop.request.service}</strong> (
                  {pendingScheduleDrop.duration}{' '}
                  {pendingScheduleDrop.duration === 1 ? 'hour' : 'hours'}).
                </Typography>
                <Alert severity="info" sx={{ fontSize: '0.82rem' }}>
                  <strong>Requested Schedule:</strong>{' '}
                  {formatDisplayDate(pendingScheduleDrop.originalDate)} at{' '}
                  {pendingScheduleDrop.originalRequestTime}
                  <br />
                  <strong>Dropped Grid Slot:</strong>{' '}
                  {formatDisplayDate(pendingScheduleDrop.dropDate)} at{' '}
                  {pendingScheduleDrop.dropRequestTime}
                </Alert>
                {pendingScheduleDrop.origIsPast && (
                  <Alert severity="warning" sx={{ fontSize: '0.8rem' }}>
                    The original requested date/time has already passed. Please reschedule to the
                    dropped slot or cancel.
                  </Alert>
                )}
                {pendingScheduleDrop.dropIsPast && (
                  <Alert severity="warning" sx={{ fontSize: '0.8rem' }}>
                    The dropped grid slot is in the past and cannot be scheduled.
                  </Alert>
                )}
              </Box>
            )}
          </DialogContent>
          <DialogActions sx={{ px: 2.5, py: 1.5, gap: 1, flexWrap: 'wrap' }}>
            <Button
              onClick={() => setPendingScheduleDrop(null)}
              color="inherit"
              size="small"
              disabled={isSaving}
            >
              Cancel
            </Button>
            {pendingScheduleDrop && (
              <>
                <Button
                  variant="outlined"
                  size="small"
                  disabled={isSaving || pendingScheduleDrop.dropIsPast}
                  onClick={async () => {
                    const pending = pendingScheduleDrop;
                    setPendingScheduleDrop(null);
                    await executeRequestAssignment({
                      request: pending.request,
                      existingJob: pending.existingJob,
                      techId: pending.techId,
                      targetDate: pending.dropDate,
                      targetStartHour: pending.dropStartHour,
                      targetRequestTime: pending.dropRequestTime,
                      jobDuration: pending.duration,
                      switchCalendarToDate: false,
                      pastCheckByTimeString: false,
                    });
                  }}
                >
                  Reschedule to Dropped Slot
                </Button>
                <Button
                  variant="contained"
                  size="small"
                  disabled={isSaving || pendingScheduleDrop.origIsPast}
                  onClick={async () => {
                    const pending = pendingScheduleDrop;
                    setPendingScheduleDrop(null);
                    await executeRequestAssignment({
                      request: pending.request,
                      existingJob: pending.existingJob,
                      techId: pending.techId,
                      targetDate: pending.originalDate,
                      targetStartHour: pending.originalStartHour,
                      targetRequestTime: pending.originalRequestTime,
                      jobDuration: pending.duration,
                      switchCalendarToDate: true,
                      pastCheckByTimeString: true,
                    });
                  }}
                >
                  Keep Original Schedule
                </Button>
              </>
            )}
          </DialogActions>
        </Dialog>

        {/* Image Preview Modal */}
        {previewImageUrl && (
          <Dialog
            open={!!previewImageUrl}
            onClose={() => setPreviewImageUrl(null)}
            maxWidth="md"
            sx={{
              '& .MuiPaper-root': {
                backgroundColor: 'transparent',
                boxShadow: 'none',
                overflow: 'hidden',
              },
            }}
          >
            <Box
              sx={{
                position: 'relative',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
              }}
            >
              <img
                src={previewImageUrl}
                alt="Enlarged job preview"
                className={styles.previewImage}
              />
              <IconButton
                onClick={() => setPreviewImageUrl(null)}
                sx={{
                  position: 'absolute',
                  top: 8,
                  right: 8,
                  color: '#fff',
                  backgroundColor: 'rgba(0,0,0,0.5)',
                  '&:hover': {
                    backgroundColor: 'rgba(0,0,0,0.7)',
                  },
                }}
              >
                <CloseIcon />
              </IconButton>
            </Box>
          </Dialog>
        )}
      </Box>
    </AppLayout>
  );
};

export default DispatchCenter;
