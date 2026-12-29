import { useCallback, useEffect, useState } from 'react';
import type { Schema } from '../../amplify/data/resource';
import {
  serviceRequestAPI,
  technicianAPI,
  scheduledJobAPI,
  clientAPI,
  organizationAPI,
  isAmplifyConfigured,
  schemaCapabilities,
} from '../services/api';
import { useUserRole } from './useUserRole';
import type { ActorRole } from '../utils/jobStateMachine';
import {
  sendJobCreatedNotification,
  sendJobUpdatedNotification,
  sendJobDeletedNotification,
  resolveClientForJob,
  sendTechnicianJobAssignmentNotification,
  sendTechnicianJobUpdateNotification,
  resolveTechnicianForJob,
} from '../services/mailService';

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err;
  }
  if (err && typeof err === 'object') {
    const record = err as {
      message?: unknown;
      errors?: Array<{ message?: unknown }>;
    };
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message;
    }
    if (Array.isArray(record.errors) && record.errors.length > 0) {
      const firstMsg = record.errors[0]?.message;
      if (typeof firstMsg === 'string' && firstMsg.trim()) {
        return firstMsg;
      }
    }
  }
  return fallback;
}

/**
 * Hook to fetch service requests with real-time updates
 */
export function useServiceRequests() {
  const { organizationId, userSub, role, isLoading: roleLoading } = useUserRole();
  const [serviceRequests, setServiceRequests] = useState<Schema['ServiceRequest']['type'][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async (options?: { isRetry?: boolean }) => {
    if (isAmplifyConfigured && !organizationId) {
      setServiceRequests([]);
      setError(null);
      setLoading(false);
      return [];
    }
    if (options?.isRetry) {
      setLoading(true);
      setError(null);
    }
    try {
      const fresh = await serviceRequestAPI.listServiceRequests({ organizationId, userSub, role });
      const normalized = Array.isArray(fresh) ? fresh : [];
      setServiceRequests(normalized);
      setError(null);
      setLoading(false);
      return normalized;
    } catch (err) {
      if (options?.isRetry) {
        const message = extractErrorMessage(err, 'Failed to fetch service requests');
        setError(message);
        setLoading(false);
      } else {
        console.warn('[useServiceRequests] Focus/manual refetch failed:', err);
      }
      return null;
    }
  }, [organizationId, userSub, role]);

  useEffect(() => {
    if (roleLoading) return;
    if (isAmplifyConfigured && !organizationId) {
      const resetTimer = setTimeout(() => {
        setServiceRequests([]);
        setError(null);
        setLoading(false);
      }, 0);
      return () => clearTimeout(resetTimer);
    }

    let isCancelled = false;
    const startTimer = setTimeout(() => {
      if (isCancelled) return;
      setLoading(true);
      setError(null);
    }, 0);
    const sub = serviceRequestAPI.observeServiceRequests(
      (data) => {
        if (isCancelled) return;
        setServiceRequests(Array.isArray(data) ? data : []);
        setError(null);
        setLoading(false);
      },
      (err) => {
        if (isCancelled) return;
        void (async () => {
          try {
            const fresh = await serviceRequestAPI.listServiceRequests({
              organizationId,
              userSub,
              role,
            });
            if (isCancelled) return;
            setServiceRequests(Array.isArray(fresh) ? fresh : []);
            setError(null);
            setLoading(false);
          } catch (listErr) {
            if (isCancelled) return;
            const message = extractErrorMessage(
              listErr ?? err,
              'Failed to fetch service requests'
            );
            setError(message);
            console.error(message);
            setLoading(false);
          }
        })();
      },
      { organizationId, userSub, role }
    );

    const handleFocus = () => {
      void refetch();
    };
    const handleSyncEvent = () => {
      void refetch();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refetch();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleFocus);
      window.addEventListener('job-lifecycle-sync', handleSyncEvent);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      isCancelled = true;
      clearTimeout(startTimer);
      sub.unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleFocus);
        window.removeEventListener('job-lifecycle-sync', handleSyncEvent);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [refetch, roleLoading, organizationId, userSub, role]);

  const deleteServiceRequest = async (
    id: string,
    options?: { clientEmail?: string; notifyClient?: boolean; reason?: string; senderName?: string; fromName?: string; adminName?: string }
  ) => {
    try {
      const targetReq = serviceRequests.find((r) => r.id === id);
      await serviceRequestAPI.deleteServiceRequest(id);
      setServiceRequests((prev) => prev.filter((req) => req.id !== id));

      if (options?.notifyClient && targetReq) {
        try {
          const clientEmail = options.clientEmail || (await resolveClientForJob(targetReq.client))?.email;
          if (clientEmail) {
            sendJobDeletedNotification({
              clientName: targetReq.client,
              clientEmail,
              job: {
                id: targetReq.id,
                service: targetReq.service,
                client: targetReq.client,
                location: targetReq.location,
                notes: targetReq.notes,
              },
              reason: options.reason || 'Cancelled from service queue',
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useServiceRequests] Auto-notification error on delete:', err));
          }
        } catch (notifyErr) {
          console.warn('[useServiceRequests] Failed to send delete notification:', notifyErr);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete service request';
      setError(message);
      throw err;
    }
  };

  const updateServiceRequest = async (
    id: string,
    data: Partial<Schema['ServiceRequest']['type']>,
    options?: {
      clientEmail?: string;
      notifyClient?: boolean;
      technicianEmail?: string;
      notifyTechnician?: boolean;
      changesSummary?: string;
      senderName?: string;
      fromName?: string;
      adminName?: string;
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      skipFsmValidation?: boolean;
    }
  ) => {
    try {
      const targetReq = serviceRequests.find((r) => r.id === id);
      const updated = await serviceRequestAPI.updateServiceRequest(id, data, {
        expectedVersion: options?.expectedVersion,
        expectedUpdatedAt: options?.expectedUpdatedAt,
        reason: options?.reason,
        role: options?.role,
        confirmed: options?.confirmed,
        skipFsmValidation: options?.skipFsmValidation,
      });
      setServiceRequests((prev) =>
        prev.map((req) => (req.id === id ? { ...req, ...updated } : req))
      );

      if (options?.notifyClient && updated) {
        try {
          const clientEmail = options.clientEmail || (await resolveClientForJob(updated.client))?.email;
          if (clientEmail) {
            sendJobUpdatedNotification({
              clientName: updated.client,
              clientEmail,
              job: {
                id: updated.id,
                service: updated.service,
                client: updated.client,
                location: updated.location,
                type: updated.type,
                priority: updated.priority,
                status: updated.status,
                requestTime: updated.requestTime,
                estimatedDuration: updated.estimatedDuration,
                notes: updated.notes,
              },
              changesSummary: options.changesSummary,
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useServiceRequests] Auto-notification error on update:', err));
          }
        } catch (notifyErr) {
          console.warn('[useServiceRequests] Failed to send update notification:', notifyErr);
        }
      }

      if (options?.notifyTechnician && updated && updated.assignedTechnicianId) {
        try {
          const tech = await resolveTechnicianForJob(updated.assignedTechnicianId);
          const techEmail = options.technicianEmail || tech?.email;
          if (techEmail) {
            const isNewAssignment = data.assignedTechnicianId && !targetReq?.assignedTechnicianId;
            if (isNewAssignment) {
              sendTechnicianJobAssignmentNotification({
                technicianName: tech?.name || 'Technician',
                technicianEmail: techEmail,
                technicianId: updated.assignedTechnicianId,
                job: {
                  id: updated.id,
                  service: updated.service,
                  client: updated.client,
                  location: updated.location,
                  type: updated.type,
                  priority: updated.priority,
                  status: updated.status,
                  requestTime: updated.requestTime,
                  estimatedDuration: updated.estimatedDuration,
                  notes: updated.notes,
                },
                senderName: options.senderName || options.fromName || options.adminName,
              }).catch((err) => console.error('[useServiceRequests] Auto-notification error on tech assignment:', err));
            } else {
              sendTechnicianJobUpdateNotification({
                technicianName: tech?.name || 'Technician',
                technicianEmail: techEmail,
                technicianId: updated.assignedTechnicianId,
                job: {
                  id: updated.id,
                  service: updated.service,
                  client: updated.client,
                  location: updated.location,
                  status: updated.status,
                  requestTime: updated.requestTime,
                  estimatedDuration: updated.estimatedDuration,
                  notes: updated.notes,
                },
                changesSummary: options.changesSummary || `Status updated to ${updated.status}`,
                senderName: options.senderName || options.fromName || options.adminName,
              }).catch((err) => console.error('[useServiceRequests] Auto-notification error on tech update:', err));
            }
          }
        } catch (notifyErr) {
          console.warn('[useServiceRequests] Failed to send tech notification:', notifyErr);
        }
      }

      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update service request';
      setError(message);
      throw err;
    }
  };

  const createServiceRequest = async (
    data: Partial<Schema['ServiceRequest']['type']>,
    options?: {
      clientEmail?: string;
      notifyClient?: boolean;
      technicianEmail?: string;
      notifyTechnician?: boolean;
      senderName?: string;
      fromName?: string;
      adminName?: string;
    }
  ) => {
    try {
      const created = await serviceRequestAPI.createServiceRequest(data);
      if (created) {
        setServiceRequests((prev) => [...prev.filter((r) => r.id !== created.id), created]);
      }

      if (options?.notifyClient && created) {
        try {
          const clientEmail = options.clientEmail || (await resolveClientForJob(created.client))?.email;
          if (clientEmail) {
            sendJobCreatedNotification({
              clientName: created.client,
              clientEmail,
              job: {
                id: created.id,
                service: created.service,
                client: created.client,
                location: created.location,
                type: created.type,
                priority: created.priority,
                status: created.status,
                requestTime: created.requestTime,
                estimatedDuration: created.estimatedDuration,
                notes: created.notes,
              },
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useServiceRequests] Auto-notification error on create:', err));
          }
        } catch (notifyErr) {
          console.warn('[useServiceRequests] Failed to send create notification:', notifyErr);
        }
      }

      if (options?.notifyTechnician && created && created.assignedTechnicianId) {
        try {
          const tech = await resolveTechnicianForJob(created.assignedTechnicianId);
          const techEmail = options.technicianEmail || tech?.email;
          if (techEmail) {
            sendTechnicianJobAssignmentNotification({
              technicianName: tech?.name || 'Technician',
              technicianEmail: techEmail,
              technicianId: created.assignedTechnicianId,
              job: {
                id: created.id,
                service: created.service,
                client: created.client,
                location: created.location,
                type: created.type,
                priority: created.priority,
                status: created.status,
                requestTime: created.requestTime,
                estimatedDuration: created.estimatedDuration,
                notes: created.notes,
              },
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useServiceRequests] Auto-notification error on tech assignment:', err));
          }
        } catch (notifyErr) {
          console.warn('[useServiceRequests] Failed to send tech assignment notification:', notifyErr);
        }
      }

      return created;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create service request';
      setError(message);
      throw err;
    }
  };

  return {
    serviceRequests,
    loading,
    error,
    refetch,
    deleteServiceRequest,
    updateServiceRequest,
    createServiceRequest,
  };
}

/**
 * Hook to fetch technicians
 */
export function useTechnicians() {
  const { organizationId, userSub, role, isLoading: roleLoading } = useUserRole();
  const [technicians, setTechnicians] = useState<Schema['Technician']['type'][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async (options?: { isRetry?: boolean }) => {
    if (isAmplifyConfigured && !organizationId) {
      setTechnicians([]);
      setError(null);
      setLoading(false);
      return [];
    }
    if (options?.isRetry) {
      setLoading(true);
      setError(null);
    }
    try {
      const fresh = await technicianAPI.listTechnicians({ organizationId, userSub, role });
      const normalized = Array.isArray(fresh) ? fresh : [];
      setTechnicians(normalized);
      setError(null);
      setLoading(false);
      return normalized;
    } catch (err) {
      if (options?.isRetry) {
        const message = extractErrorMessage(err, 'Failed to fetch technicians');
        setError(message);
        setLoading(false);
      } else {
        console.warn('[useTechnicians] Refetch failed:', err);
      }
      return null;
    }
  }, [organizationId, userSub, role]);

  useEffect(() => {
    if (roleLoading) return;
    if (isAmplifyConfigured && !organizationId) {
      const resetTimer = setTimeout(() => {
        setTechnicians([]);
        setError(null);
        setLoading(false);
      }, 0);
      return () => clearTimeout(resetTimer);
    }

    let isCancelled = false;
    const startTimer = setTimeout(() => {
      if (isCancelled) return;
      setLoading(true);
      setError(null);
    }, 0);
    const sub = technicianAPI.observeTechnicians(
      (data) => {
        if (isCancelled) return;
        setTechnicians(Array.isArray(data) ? data : []);
        setError(null);
        setLoading(false);
      },
      (err) => {
        if (isCancelled) return;
        void (async () => {
          try {
            const fresh = await technicianAPI.listTechnicians({
              organizationId,
              userSub,
              role,
            });
            if (isCancelled) return;
            setTechnicians(Array.isArray(fresh) ? fresh : []);
            setError(null);
            setLoading(false);
          } catch (listErr) {
            if (isCancelled) return;
            const message = extractErrorMessage(
              listErr ?? err,
              'Failed to fetch technicians'
            );
            setError(message);
            console.error(message);
            setLoading(false);
          }
        })();
      },
      { organizationId, userSub, role }
    );

    return () => {
      isCancelled = true;
      clearTimeout(startTimer);
      sub.unsubscribe();
    };
  }, [roleLoading, organizationId, userSub, role]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const createTechnician = async (data: any) => {
    try {
      let created: Schema['Technician']['type'] | null = null;
      if (isAmplifyConfigured && organizationId && schemaCapabilities.hasTenantOnboardingMutations) {
        const inviteRes = await organizationAPI.inviteOrganizationUser({
          email: String(data.email || '').trim().toLowerCase(),
          name: String(data.name || '').trim(),
          phone: data.phone ? String(data.phone).trim() : undefined,
          role: 'Technician',
          specialty: data.specialty || 'General',
        });
        if (!inviteRes?.success || !inviteRes.technicianId) {
          throw new Error(inviteRes?.error || 'Failed to invite technician into organization.');
        }
        if (data.color || data.isAvailable === false || data.avatar) {
          created = await technicianAPI.updateTechnician(inviteRes.technicianId, {
            ...(data.color ? { color: data.color } : {}),
            ...(data.avatar ? { avatar: data.avatar } : {}),
            ...(data.isAvailable !== undefined ? { isAvailable: Boolean(data.isAvailable) } : {}),
          });
        } else {
          created = await technicianAPI.getTechnician(inviteRes.technicianId);
        }
      } else {
        created = await technicianAPI.createTechnician(data);
      }
      if (created) {
        setTechnicians((prev) => [...prev.filter((t) => t.id !== created.id), created]);
      }
      return created;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create technician';
      setError(message);
      throw err;
    }
  };

  const deleteTechnician = async (id: string) => {
    try {
      await technicianAPI.deleteTechnician(id);
      setTechnicians((prev) => prev.filter((tech) => tech.id !== id));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete technician';
      setError(message);
      throw err;
    }
  };

  const updateTechnician = async (id: string, data: Partial<Schema['Technician']['type']>) => {
    try {
      const updated = await technicianAPI.updateTechnician(id, data);
      setTechnicians((prev) =>
        prev.map((tech) => (tech.id === id ? { ...tech, ...updated } : tech))
      );
      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update technician';
      setError(message);
      throw err;
    }
  };

  return {
    technicians,
    loading,
    error,
    refetch,
    createTechnician,
    deleteTechnician,
    updateTechnician,
  };
}

/**
 * Hook to fetch scheduled jobs
 */
export function useScheduledJobs() {
  const { organizationId, userSub, role, isLoading: roleLoading } = useUserRole();
  const [scheduledJobs, setScheduledJobs] = useState<Schema['ScheduledJob']['type'][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(async () => {
    if (isAmplifyConfigured && !organizationId) {
      setScheduledJobs([]);
      return [];
    }
    try {
      const fresh = await scheduledJobAPI.listScheduledJobs({ organizationId, userSub, role });
      if (Array.isArray(fresh)) {
        setScheduledJobs(fresh);
      }
      return fresh || [];
    } catch (err) {
      console.warn('[useScheduledJobs] Focus/manual refetch failed:', err);
      return null;
    }
  }, [organizationId, userSub, role]);

  useEffect(() => {
    if (roleLoading) return;
    if (isAmplifyConfigured && !organizationId) {
      const resetTimer = setTimeout(() => {
        setScheduledJobs([]);
        setLoading(false);
      }, 0);
      return () => clearTimeout(resetTimer);
    }

    const startTimer = setTimeout(() => {
      setLoading(true);
      setError(null);
    }, 0);
    const sub = scheduledJobAPI.observeScheduledJobs(
      (data) => {
        setScheduledJobs(data || []);
        setLoading(false);
      },
      (err) => {
        const message = err instanceof Error ? err.message : 'Failed to fetch scheduled jobs';
        setError(message);
        console.error(message);
        setLoading(false);
      },
      { organizationId, userSub, role }
    );

    const handleFocus = () => {
      void refetch();
    };
    const handleSyncEvent = () => {
      void refetch();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refetch();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleFocus);
      window.addEventListener('job-lifecycle-sync', handleSyncEvent);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearTimeout(startTimer);
      sub.unsubscribe();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleFocus);
        window.removeEventListener('job-lifecycle-sync', handleSyncEvent);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [refetch, roleLoading, organizationId, userSub, role]);

  const deleteScheduledJob = async (
    id: string,
    options?: { clientEmail?: string; notifyClient?: boolean; reason?: string; senderName?: string; fromName?: string; adminName?: string }
  ) => {
    try {
      const targetJob = scheduledJobs.find((j) => j.id === id);
      await scheduledJobAPI.deleteScheduledJob(id);
      setScheduledJobs((prev) => prev.filter((job) => job.id !== id));

      if (options?.notifyClient && targetJob) {
        try {
          const req = await serviceRequestAPI.getServiceRequest(targetJob.serviceRequestId);
          const clientEmail = options.clientEmail || (req ? (await resolveClientForJob(req.client))?.email : null);
          if (clientEmail && req) {
            sendJobDeletedNotification({
              clientName: req.client,
              clientEmail,
              job: {
                id: req.id,
                service: req.service,
                client: req.client,
                location: req.location,
                scheduledDate: targetJob.scheduledDate,
                status: 'Cancelled',
                notes: targetJob.notes || req.notes,
              },
              reason: options.reason || 'Removed from dispatch calendar',
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on delete:', err));
          }
        } catch (notifyErr) {
          console.warn('[useScheduledJobs] Failed to send delete notification:', notifyErr);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete scheduled job';
      setError(message);
      throw err;
    }
  };

  const updateScheduledJob = async (
    id: string,
    data: Partial<Schema['ScheduledJob']['type']>,
    options?: {
      clientEmail?: string;
      notifyClient?: boolean;
      technicianEmail?: string;
      notifyTechnician?: boolean;
      changesSummary?: string;
      senderName?: string;
      fromName?: string;
      adminName?: string;
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      skipFsmValidation?: boolean;
    }
  ) => {
    try {
      const prevJob = scheduledJobs.find((j) => j.id === id);
      const updated = await scheduledJobAPI.updateScheduledJob(id, data, {
        expectedVersion: options?.expectedVersion,
        expectedUpdatedAt: options?.expectedUpdatedAt,
        reason: options?.reason,
        role: options?.role,
        confirmed: options?.confirmed,
        skipFsmValidation: options?.skipFsmValidation,
      });
      setScheduledJobs((prev) =>
        prev.map((job) => (job.id === id ? { ...job, ...updated } : job))
      );

      if (options?.notifyClient && updated) {
        try {
          const req = await serviceRequestAPI.getServiceRequest(updated.serviceRequestId);
          const clientEmail = options.clientEmail || (req ? (await resolveClientForJob(req.client))?.email : null);
          if (clientEmail && req) {
            sendJobUpdatedNotification({
              clientName: req.client,
              clientEmail,
              job: {
                id: req.id,
                service: req.service,
                client: req.client,
                location: req.location,
                status: updated.status || req.status,
                scheduledDate: updated.scheduledDate,
                requestTime: `${updated.startHour}:00`,
                notes: updated.notes || req.notes,
              },
              changesSummary: options.changesSummary,
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on update:', err));
          }
        } catch (notifyErr) {
          console.warn('[useScheduledJobs] Failed to send update notification:', notifyErr);
        }
      }

      if (options?.notifyTechnician && updated) {
        try {
          const req = await serviceRequestAPI.getServiceRequest(updated.serviceRequestId);
          const targetTechId = updated.techId;
          const tech = await resolveTechnicianForJob(targetTechId);
          const techEmail = options.technicianEmail || tech?.email;
          if (techEmail) {
            const isReassigned = prevJob && prevJob.techId !== targetTechId;
            if (isReassigned) {
              sendTechnicianJobAssignmentNotification({
                technicianName: tech?.name || 'Technician',
                technicianEmail: techEmail,
                technicianId: targetTechId,
                job: {
                  id: req?.id || updated.serviceRequestId,
                  service: req?.service || 'Scheduled Service',
                  client: req?.client || 'Valued Client',
                  location: req?.location || 'Client Location',
                  status: updated.status || 'Scheduled',
                  scheduledDate: updated.scheduledDate,
                  requestTime: `${updated.startHour}:00`,
                  estimatedDuration: `${updated.duration || 2} hours`,
                  notes: updated.notes || req?.notes,
                },
                senderName: options.senderName || options.fromName || options.adminName,
              }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on technician reassignment:', err));
            } else {
              const summary =
                options.changesSummary ||
                `Status: ${updated.status || 'Scheduled'}, Scheduled: ${updated.scheduledDate || 'Standard'} at ${updated.startHour}:00`;
              sendTechnicianJobUpdateNotification({
                technicianName: tech?.name || 'Technician',
                technicianEmail: techEmail,
                technicianId: targetTechId,
                job: {
                  id: req?.id || updated.serviceRequestId,
                  service: req?.service || 'Scheduled Job',
                  client: req?.client || 'Valued Client',
                  location: req?.location || 'Client Location',
                  status: updated.status,
                  scheduledDate: updated.scheduledDate,
                  requestTime: `${updated.startHour}:00`,
                  estimatedDuration: `${updated.duration || 2} hours`,
                  notes: updated.notes || req?.notes,
                },
                changesSummary: summary,
                senderName: options.senderName || options.fromName || options.adminName,
              }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on technician update:', err));
            }
          }
        } catch (notifyErr) {
          console.warn('[useScheduledJobs] Failed to send technician notification on update:', notifyErr);
        }
      }

      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update scheduled job';
      setError(message);
      throw err;
    }
  };

  const createScheduledJob = async (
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
    },
    options?: {
      clientEmail?: string;
      notifyClient?: boolean;
      technicianEmail?: string;
      notifyTechnician?: boolean;
      senderName?: string;
      fromName?: string;
      adminName?: string;
    }
  ) => {
    try {
      const created = await scheduledJobAPI.createScheduledJob(data);
      if (created) {
        setScheduledJobs((prev) => [...prev.filter((j) => j.id !== created.id), created]);
      }

      if (options?.notifyClient && created) {
        try {
          const req = await serviceRequestAPI.getServiceRequest(created.serviceRequestId);
          const clientEmail = options.clientEmail || (req ? (await resolveClientForJob(req.client))?.email : null);
          if (clientEmail && req) {
            sendJobCreatedNotification({
              clientName: req.client,
              clientEmail,
              job: {
                id: req.id,
                service: req.service,
                client: req.client,
                location: req.location,
                status: created.status || 'Scheduled',
                scheduledDate: created.scheduledDate,
                requestTime: `${created.startHour}:00`,
                notes: created.notes || req.notes,
              },
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on create:', err));
          }
        } catch (notifyErr) {
          console.warn('[useScheduledJobs] Failed to send create notification:', notifyErr);
        }
      }

      if (options?.notifyTechnician && created && created.techId) {
        try {
          const req = await serviceRequestAPI.getServiceRequest(created.serviceRequestId);
          const tech = await resolveTechnicianForJob(created.techId);
          const techEmail = options.technicianEmail || tech?.email;
          if (techEmail) {
            sendTechnicianJobAssignmentNotification({
              technicianName: tech?.name || 'Technician',
              technicianEmail: techEmail,
              technicianId: created.techId,
              job: {
                id: req?.id || created.serviceRequestId,
                service: req?.service || 'Scheduled Service',
                client: req?.client || 'Valued Client',
                location: req?.location || 'Client Location',
                priority: req?.priority || 'medium',
                status: created.status || 'Scheduled',
                scheduledDate: created.scheduledDate,
                requestTime: `${created.startHour}:00`,
                estimatedDuration: `${created.duration || 2} hours`,
                notes: created.notes || req?.notes,
              },
              senderName: options.senderName || options.fromName || options.adminName,
            }).catch((err) => console.error('[useScheduledJobs] Auto-notification error on tech assignment:', err));
          }
        } catch (notifyErr) {
          console.warn('[useScheduledJobs] Failed to send tech assignment notification:', notifyErr);
        }
      }

      return created;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create scheduled job';
      setError(message);
      throw err;
    }
  };

  const transitionJobStatus = async (
    id: string,
    params: {
      targetStatus: string;
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      authorizedToReopen?: boolean;
      notes?: string;
    }
  ) => {
    try {
      const res = await scheduledJobAPI.transitionJobStatus(id, params);
      if (res.job) {
        setScheduledJobs((prev) =>
          prev.map((job) =>
            job.id === res.job!.id || job.serviceRequestId === id
              ? { ...job, ...(res.job as Partial<Schema['ScheduledJob']['type']>) }
              : job
          )
        );
      }
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to transition job status';
      setError(message);
      throw err;
    }
  };

  return {
    scheduledJobs,
    loading,
    error,
    refetch,
    deleteScheduledJob,
    updateScheduledJob,
    createScheduledJob,
    transitionJobStatus,
  };
}

/**
 * Hook to fetch clients
 */
export function useClients() {
  const { organizationId, userSub, role, isLoading: roleLoading } = useUserRole();
  const [clients, setClients] = useState<Schema['Client']['type'][]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (roleLoading) return;
    if (isAmplifyConfigured && !organizationId) {
      const resetTimer = setTimeout(() => {
        setClients([]);
        setLoading(false);
      }, 0);
      return () => clearTimeout(resetTimer);
    }

    const startTimer = setTimeout(() => {
      setLoading(true);
      setError(null);
    }, 0);
    const sub = clientAPI.observeClients(
      (data) => {
        setClients(data || []);
        setLoading(false);
      },
      (err) => {
        const message = err instanceof Error ? err.message : 'Failed to fetch clients';
        setError(message);
        console.error(message);
        setLoading(false);
      },
      { organizationId, userSub, role }
    );

    return () => {
      clearTimeout(startTimer);
      sub.unsubscribe();
    };
  }, [roleLoading, organizationId, userSub, role]);

  const deleteClient = async (id: string) => {
    try {
      await clientAPI.deleteClient(id);
      setClients((prev) => prev.filter((client) => client.id !== id));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete client';
      setError(message);
      throw err;
    }
  };

  const updateClient = async (id: string, data: Partial<Schema['Client']['type']>) => {
    try {
      const updated = await clientAPI.updateClient(id, data);
      setClients((prev) =>
        prev.map((client) => (client.id === id ? { ...client, ...updated } : client))
      );
      return updated;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update client';
      setError(message);
      throw err;
    }
  };

  const createClient = async (data: Partial<Schema['Client']['type']>) => {
    try {
      const created = await clientAPI.createClient(data);
      if (!created) {
        throw new Error('Failed to create client record.');
      }
      setClients((prev) => [...prev.filter((c) => c && c.id !== created.id), created]);
      return created;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create client';
      setError(message);
      throw err;
    }
  };

  return {
    clients,
    loading,
    error,
    deleteClient,
    updateClient,
    createClient,
  };
}
