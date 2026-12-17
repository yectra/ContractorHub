import type { Schema } from '../../amplify/data/resource';
import {
  resolveClientForJob,
  resolveTechnicianForJob,
  sendJobDeletedNotification,
  sendJobUpdatedNotification,
  sendTechnicianJobAssignmentNotification,
  sendTechnicianJobUpdateNotification,
} from '../services/mailService';

export type DispatchNotificationAction =
  | 'assign'
  | 'reassign'
  | 'reschedule'
  | 'status_update'
  | 'delete';

export interface DispatchNotificationJobPayload {
  id: string;
  service: string;
  client?: string | null;
  location?: string | null;
  type?: string | null;
  priority?: string | null;
  status?: string | null;
  scheduledDate?: string | null;
  requestTime?: string | null;
  estimatedDuration?: string | null;
  assignedTechnicianName?: string | null;
  notes?: string | null;
}

export interface SendDispatchNotificationParams {
  action: DispatchNotificationAction;
  clientLookupKey?: string | null;
  technicianId?: string | null;
  clients: Schema['Client']['type'][];
  technicians: Schema['Technician']['type'][];
  senderName: string;
  job: DispatchNotificationJobPayload;
  changesSummary?: string;
  deleteReason?: string;
  notifyClient?: boolean;
  notifyTechnician?: boolean;
}

async function resolveClientRecord(
  lookupKey: string | null | undefined,
  clients: Schema['Client']['type'][]
): Promise<Schema['Client']['type'] | null> {
  if (!lookupKey) return null;
  const cached = clients.find((c) => c.name === lookupKey || c.id === lookupKey);
  if (cached) return cached;
  return resolveClientForJob(lookupKey, clients);
}

async function resolveTechnicianRecord(
  techId: string | null | undefined,
  technicians: Schema['Technician']['type'][]
): Promise<Schema['Technician']['type'] | null> {
  if (!techId) return null;
  const cached = technicians.find((t) => t.id === techId);
  if (cached) return cached;
  return resolveTechnicianForJob(techId, technicians);
}

/**
 * Resolves client and technician recipients, builds consistent job payloads,
 * and dispatches non-blocking email notifications for dispatch events.
 */
export async function sendDispatchNotification({
  action,
  clientLookupKey,
  technicianId,
  clients,
  technicians,
  senderName,
  job,
  changesSummary,
  deleteReason,
  notifyClient = true,
  notifyTechnician = action !== 'delete',
}: SendDispatchNotificationParams): Promise<void> {
  const clientKey = clientLookupKey ?? job.client ?? null;
  let resolvedClientName = job.client || '';

  if (notifyClient) {
    try {
      const client = await resolveClientRecord(clientKey, clients);
      if (client?.name) {
        resolvedClientName = client.name;
      }
      const clientEmail = client?.email?.trim();
      if (client && clientEmail) {
        const clientJobPayload = {
          ...job,
          client: client.name,
        };

        if (action === 'delete') {
          sendJobDeletedNotification({
            clientName: client.name,
            clientEmail,
            job: {
              id: clientJobPayload.id,
              service: clientJobPayload.service,
              client: client.name,
              location: clientJobPayload.location,
              scheduledDate: clientJobPayload.scheduledDate,
              status: 'Cancelled',
              notes: clientJobPayload.notes,
            },
            reason: deleteReason || 'Removed from dispatch calendar & service queue',
            cachedClients: clients,
            senderName,
          }).catch((err: unknown) =>
            console.error(`[DispatchCenter] Failed to send ${action} client email:`, err)
          );
        } else {
          sendJobUpdatedNotification({
            clientName: client.name,
            clientEmail,
            job: {
              id: clientJobPayload.id,
              service: clientJobPayload.service,
              client: client.name,
              location: clientJobPayload.location,
              type: clientJobPayload.type,
              priority: clientJobPayload.priority,
              status: clientJobPayload.status,
              scheduledDate: clientJobPayload.scheduledDate,
              requestTime: clientJobPayload.requestTime,
              estimatedDuration: clientJobPayload.estimatedDuration,
              assignedTechnicianName: clientJobPayload.assignedTechnicianName,
              notes: clientJobPayload.notes,
            },
            changesSummary: changesSummary || `Status updated to ${clientJobPayload.status ?? 'Updated'}`,
            cachedClients: clients,
            senderName,
          }).catch((err: unknown) =>
            console.error(`[DispatchCenter] Failed to send ${action} client email:`, err)
          );
        }
      }
    } catch (notifyErr: unknown) {
      console.error(`[DispatchCenter] Error preparing ${action} client email:`, notifyErr);
    }
  }

  if (notifyTechnician && technicianId) {
    try {
      const tech = await resolveTechnicianRecord(technicianId, technicians);
      const techEmail = tech?.email?.trim();
      if (tech && techEmail) {
        const techJobPayload = {
          id: job.id,
          service: job.service,
          client: resolvedClientName || job.client || '',
          location: job.location,
          type: job.type,
          priority: job.priority,
          status: job.status,
          scheduledDate: job.scheduledDate,
          requestTime: job.requestTime,
          estimatedDuration: job.estimatedDuration,
          notes: job.notes,
        };

        if (action === 'assign' || action === 'reassign') {
          sendTechnicianJobAssignmentNotification({
            technicianName: tech.name,
            technicianEmail: techEmail,
            technicianId,
            job: techJobPayload,
            cachedTechnicians: technicians,
            senderName,
          }).catch((err: unknown) =>
            console.error(`[DispatchCenter] Failed to send ${action} technician email:`, err)
          );
        } else {
          sendTechnicianJobUpdateNotification({
            technicianName: tech.name,
            technicianEmail: techEmail,
            technicianId,
            job: techJobPayload,
            changesSummary: changesSummary || `Status updated to ${job.status ?? 'Updated'}`,
            cachedTechnicians: technicians,
            senderName,
          }).catch((err: unknown) =>
            console.error(`[DispatchCenter] Failed to send ${action} technician email:`, err)
          );
        }
      }
    } catch (techNotifyErr: unknown) {
      console.error(`[DispatchCenter] Error preparing ${action} technician email:`, techNotifyErr);
    }
  }
}
