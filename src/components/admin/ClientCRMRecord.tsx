import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from "react-router-dom";
import { useAuthenticator } from '@aws-amplify/ui-react';
import { useClients, useServiceRequests, useTechnicians, useScheduledJobs } from '../../hooks/useDispatchData';
import {
  parseStartHour,
  parseDurationHours,
  getTodayString,
  mapServiceStatusToJobStatus,
  formatDisplayDate,
  isPastDateTime,
  findTechnicianConflict,
  resolveRequestTimeForGridHour,
} from '../../utils/jobHelpers';
import { formatJobNumber, generateUniqueJobNumber } from '../../utils/formatters';
import {
  validateRequiredText,
  validateEmail,
  validatePhone,
  normalizeDuplicateText,
  validateNumericField,
  validateGpsCoordinates,
  validateZipCode,
  validateEstimatedDuration,
} from '../../utils/validation';
import type { Schema } from '../../../amplify/data/resource';
import styles from '../../styles/UI/ClientRecord.module.scss';
import AppLayout from '../layout/AppLayout';
import { IconButton, Tooltip } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import PaymentIcon from '@mui/icons-material/Payment';
import ClientModal, { type ClientFormData } from './modals/ClientModal';
import JobModal, { type JobFormData } from './modals/JobModal';
import ClientPaymentAction from '../common/ClientPaymentAction';
import DeleteConfirmModal from './modals/DeleteConfirmModal';
import DeleteClientModal from './modals/DeleteClientModal';
import {
  sendJobCreatedNotification,
  sendJobUpdatedNotification,
  sendJobDeletedNotification,
  resolveClientForJob,
  sendTechnicianJobAssignmentNotification,
  sendTechnicianJobUpdateNotification,
  resolveTechnicianForJob,
} from '../../services/mailService';


type Client = Schema['Client']['type'];
type ServiceRequest = Schema['ServiceRequest']['type'];

// Inline SVG Icons

const PhoneIcon: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
);

const MapIcon: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
    <line x1="8" y1="2" x2="8" y2="18" />
    <line x1="16" y1="6" x2="16" y2="22" />
  </svg>
);

const EditIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const TrashIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const PlusIcon: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const SearchIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

const UsersIcon: React.FC = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
);

const DispatchIcon: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="3" width="7" height="9" rx="1" />
    <rect x="14" y="3" width="7" height="5" rx="1" />
    <rect x="14" y="12" width="7" height="9" rx="1" />
    <rect x="3" y="16" width="7" height="5" rx="1" />
  </svg>
);

export default function ClientCRMRecord(): React.JSX.Element {
  const { user } = useAuthenticator((context) => [context.user]);
  const adminDisplayName =
    (user as any)?.attributes?.name ||
    (user as any)?.attributes?.given_name ||
    ((user as any)?.signInDetails?.loginId ? (user as any).signInDetails.loginId.split('@')[0] : '') ||
    (user as any)?.username ||
    'ContractorHub Dispatch';

  const { clients, updateClient, createClient, deleteClient, loading: loadingClients } = useClients();
  const { serviceRequests, createServiceRequest, updateServiceRequest, deleteServiceRequest, loading: loadingRequests } = useServiceRequests();
  const { scheduledJobs, createScheduledJob, updateScheduledJob, deleteScheduledJob } = useScheduledJobs();
  const { technicians } = useTechnicians();

  // State
  const [selectedClientId, setSelectedClientId] = useState<string>('');
  const [isMobile, setIsMobile] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Modals state
  const [showEditModal, setShowEditModal] = useState<boolean>(false);
  const [showNewJobModal, setShowNewJobModal] = useState<boolean>(false);
  const [showNewClientModal, setShowNewClientModal] = useState<boolean>(false);
  const [showEditJobModal, setShowEditJobModal] = useState<boolean>(false);
  const [selectedJob, setSelectedJob] = useState<ServiceRequest | null>(null);
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState<boolean>(false);
  const [jobToDelete, setJobToDelete] = useState<ServiceRequest | null>(null);
  const [showDeleteClientModal, setShowDeleteClientModal] = useState<boolean>(false);

  const navigate = useNavigate();
  
  // Alerts
  const [successAlert, setSuccessAlert] = useState<{ message: string; jobId?: string; date?: string } | null>(null);
  const [errorAlert, setErrorAlert] = useState<string | null>(null);

  const handleNavigateToDashboard = (jobId: string, scheduledDate?: string | null) => {
    const params = new URLSearchParams();
    params.set('jobId', jobId);
    if (scheduledDate) {
      params.set('date', scheduledDate);
    }
    navigate(`/admin?${params.toString()}`);
  };

  // Handle responsive layout checks
  useEffect(() => {
    const handleResize = (): void => {
      setIsMobile(window.innerWidth < 960);
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const effectiveSelectedClientId = selectedClientId || clients[0]?.id || '';

  // Find currently selected client details
  const selectedClient = useMemo<Client | null>(() => {
    return clients.find((c: Client) => c.id === effectiveSelectedClientId) || null;
  }, [clients, effectiveSelectedClientId]);

  // Parse GPS coordinates helper
  const parsedGPS = useMemo<string>(() => {
    if (!selectedClient) return '37.7749, -122.4194';
    const match = selectedClient.notes?.match(/GPS:\s*([-\d.]+),\s*([-\d.]+)/);
    return match ? `${match[1]}, ${match[2]}` : '37.7749, -122.4194';
  }, [selectedClient]);

  // Filter jobs (service requests) associated with the selected client
  const clientJobs = useMemo<ServiceRequest[]>(() => {
    if (!selectedClient) return [];
    return serviceRequests.filter(
      (job: ServiceRequest) =>
        job.client === selectedClient.name || job.client === selectedClient.id
    );
  }, [serviceRequests, selectedClient]);

  // Apply search query and status filters
  const filteredJobs = useMemo<ServiceRequest[]>(() => {
    return clientJobs.filter((job: ServiceRequest) => {
      const jobIdStr = job.id || '';
      const tech = technicians.find((t) => t.id === job.assignedTechnicianId);
      const techName = tech ? tech.name.toLowerCase() : '';
      const query = searchQuery.toLowerCase();

      const matchSearch =
        jobIdStr.toLowerCase().includes(query) ||
        formatJobNumber(job).toLowerCase().includes(query) ||
        job.service.toLowerCase().includes(query) ||
        (job.notes || '').toLowerCase().includes(query) ||
        techName.includes(query);

      const matchStatus =
        statusFilter === 'ALL' ||
        (statusFilter === 'COMPLETED' && job.status === 'Completed') ||
        (statusFilter === 'IN_PROGRESS' && job.status === 'InProgress') ||
        (statusFilter === 'ASSIGNED' && job.status === 'Assigned') ||
        (statusFilter === 'UNASSIGNED' && (job.status === 'Unassigned' || !job.status)) ||
        (statusFilter === 'ACTIVE' && (job.status === 'InProgress' || job.status === 'Assigned' || job.status === 'Unassigned'));

      return matchSearch && matchStatus;
    });
  }, [clientJobs, searchQuery, statusFilter, technicians]);


  // Financial Metrics calculations
  const totalOutstanding = useMemo<number>(() => {
    if (!selectedClient) return 0;
    return parseFloat(selectedClient.outstandingBalance || '0.00');
  }, [selectedClient]);

  const outstandingInvoicesCount = useMemo<number>(() => {
    // Count active and completed requests that may have outstanding invoices
    if (totalOutstanding > 0) {
      const unpaidCount = clientJobs.filter((j: ServiceRequest) => j.status !== 'Completed').length;
      return unpaidCount > 0 ? unpaidCount : 1;
    }
    return 0;
  }, [clientJobs, totalOutstanding]);

  const paymentStatus = useMemo<'PAID' | 'OVERDUE' | 'PENDING' | 'GOOD'>(() => {
    if (!selectedClient) return 'GOOD';
    const balance = parseFloat(selectedClient.outstandingBalance || '0.00');
    if (balance <= 0) return 'PAID';
    if (balance > 300) return 'OVERDUE';
    return 'PENDING';
  }, [selectedClient]);

  const validateClientFormSubmission = (formData: ClientFormData): string | undefined => {
    return (
      validateRequiredText(formData.name, 'Client name', 2) ||
      validateEmail(formData.email, { required: false }) ||
      validatePhone(formData.phone, { required: false, minDigits: 7, maxDigits: 15 }) ||
      validateZipCode(formData.zipCode) ||
      validateGpsCoordinates(formData.gps) ||
      validateNumericField(formData.outstandingBalance, {
        fieldLabel: 'Outstanding balance',
        required: false,
        allowZero: true,
      })
    );
  };

  // Handle Edit Profile Save
  const handleEditProfileSubmit = async (formData: ClientFormData): Promise<void> => {
    if (!selectedClient || !selectedClient.id) return;

    const normalizedName = normalizeDuplicateText(formData.name);
    if (clients.some((client) => client.id !== selectedClient.id && normalizeDuplicateText(client.name) === normalizedName)) {
      const message = 'A client with this name already exists.';
      setErrorAlert(message);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(message);
    }

    const validationError = validateClientFormSubmission(formData);
    if (validationError) {
      setErrorAlert(validationError);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(validationError);
    }

    try {
      const gpsLine = `GPS: ${formData.gps}`;
      const finalNotes = formData.notes.trim() ? `${formData.notes.trim()}\n${gpsLine}` : gpsLine;

      await updateClient(selectedClient.id, {
        name: formData.name.trim(),
        phone: formData.phone.trim(),
        email: formData.email.trim(),
        address: formData.address.trim(),
        city: formData.city.trim(),
        state: formData.state.trim(),
        zipCode: formData.zipCode.trim(),
        outstandingBalance: formData.outstandingBalance,
        preferenceNotes: formData.preferenceNotes,
        notes: finalNotes,
      });

      setSuccessAlert({ message: 'Client profile updated successfully!' });
      setShowEditModal(false);
      setTimeout(() => setSuccessAlert(null), 4000);
    } catch (err: unknown) {
      console.error('Error updating client profile:', err);
      setErrorAlert('Failed to update client profile.');
      setTimeout(() => setErrorAlert(null), 4000);
      throw err;
    }
  };

  // Handle Create Client
  const handleCreateClientSubmit = async (formData: ClientFormData): Promise<void> => {
    const normalizedName = normalizeDuplicateText(formData.name);
    if (clients.some((client) => normalizeDuplicateText(client.name) === normalizedName)) {
      const message = 'A client with this name already exists.';
      setErrorAlert(message);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(message);
    }

    const validationError = validateClientFormSubmission(formData);
    if (validationError) {
      setErrorAlert(validationError);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(validationError);
    }

    try {
      const gpsLine = `GPS: ${formData.gps}`;
      const finalNotes = formData.preferenceNotes.trim() 
        ? `${formData.preferenceNotes.trim()}\n${gpsLine}` 
        : gpsLine;

      const created = await createClient({
        name: formData.name.trim(),
        phone: formData.phone.trim(),
        email: formData.email.trim(),
        address: formData.address.trim(),
        city: formData.city.trim(),
        state: formData.state.trim(),
        zipCode: formData.zipCode.trim(),
        outstandingBalance: formData.outstandingBalance,
        preferenceNotes: formData.preferenceNotes,
        notes: finalNotes,
      });

      if (created) {
        setSelectedClientId(created.id || '');
      }
      setSuccessAlert({ message: `Client "${formData.name}" created successfully!` });
      setShowNewClientModal(false);
      setTimeout(() => setSuccessAlert(null), 4000);
    } catch (err: unknown) {
      console.error('Error creating client:', err);
      const message =
        err instanceof Error && err.message ? err.message : 'Failed to create client.';
      setErrorAlert(message);
      setTimeout(() => setErrorAlert(null), 5000);
      throw err;
    }
  };

  // Handle Delete Client Confirm
  const handleDeleteClientConfirm = async (): Promise<void> => {
    if (!selectedClient || !selectedClient.id) return;
    const clientName = selectedClient.name;
    const deletedId = selectedClient.id;

    try {
      await deleteClient(deletedId);

      // Select next client in list if available
      const remainingClients = clients.filter((c) => c.id !== deletedId);
      if (remainingClients.length > 0) {
        setSelectedClientId(remainingClients[0].id || '');
      } else {
        setSelectedClientId('');
      }

      setSuccessAlert({ message: `Client "${clientName}" deleted successfully!` });
      setShowDeleteClientModal(false);
      setTimeout(() => setSuccessAlert(null), 4000);
    } catch (err: unknown) {
      console.error('Error deleting client:', err);
      setErrorAlert(`Failed to delete client "${clientName}".`);
      setTimeout(() => setErrorAlert(null), 4000);
      throw err;
    }
  };

  const validateJobFormSubmission = (formData: JobFormData): string | undefined => {
    const serviceError = validateRequiredText(formData.service, 'Service description', 3);
    if (serviceError) return serviceError;

    const durationError = validateEstimatedDuration(formData.estimatedDuration);
    if (durationError) return durationError;

    if (formData.status !== 'Unassigned' && formData.status !== 'Cancelled' && !formData.assignedTechnicianId?.trim()) {
      return 'Please assign a technician when status is not Unassigned.';
    }

    return undefined;
  };

  // Handle Quick Create Job
  const handleCreateJobSubmit = async (formData: JobFormData): Promise<void> => {
    if (!selectedClient) return;

    const fieldValidationError = validateJobFormSubmission(formData);
    if (fieldValidationError) {
      setErrorAlert(fieldValidationError);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(fieldValidationError);
    }

    try {
      const scheduledDate = formData.scheduledDate || getTodayString();

      // Enforce past date/time validation
      if (isPastDateTime(scheduledDate, formData.requestTime)) {
        setErrorAlert(`Cannot schedule a job for a past date or time (${scheduledDate} ${formData.requestTime || ''}).`);
        setTimeout(() => setErrorAlert(null), 5000);
        return;
      }

      const isAssigned = !!formData.assignedTechnicianId && formData.status !== 'Unassigned';

      // Enforce technician overlap / double-booking validation
      if (isAssigned) {
        const startHour = parseStartHour(formData.requestTime);
        const duration = parseDurationHours(formData.estimatedDuration);
        const conflict = findTechnicianConflict({
          techId: formData.assignedTechnicianId,
          scheduledDate,
          startHour,
          duration,
          scheduledJobs,
        });

        if (conflict.hasConflict && !formData.confirmConflictOverride) {
          const techName = technicians.find((t) => t.id === formData.assignedTechnicianId)?.name || 'Technician';
          setErrorAlert(`Scheduling conflict: ${techName} already has an overlapping job during ${conflict.formattedSlot} on ${scheduledDate}. Please confirm override or choose another time slot.`);
          setTimeout(() => setErrorAlert(null), 5000);
          return;
        }
      }

      const clientAddress = [
        selectedClient.address,
        selectedClient.city,
        selectedClient.state,
        selectedClient.zipCode
      ].filter(Boolean).join(', ');

      const createStatus =
        formData.status === 'Cancelled' || formData.status === 'Reopened'
          ? 'Assigned'
          : formData.status;
      const generatedJobNumber = generateUniqueJobNumber();

      const created = await createServiceRequest({
        jobNumber: generatedJobNumber,
        client: selectedClient.name,
        service: formData.service,
        location: clientAddress || 'No site address specified',
        type: formData.type,
        priority: formData.priority,
        status: createStatus,
        assignedTechnicianId: formData.assignedTechnicianId || undefined,
        scheduledDate,
        requestTime: formData.requestTime || '08:00 AM',
        estimatedDuration: formData.estimatedDuration || '2 hours',
        notes: formData.notes,
      });

      // If assigned to a technician, also create the ScheduledJob so it immediately reflects in the Calendar timeline
      if (created?.id && isAssigned) {
        const startHour = parseStartHour(formData.requestTime);
        const duration = parseDurationHours(formData.estimatedDuration);
        const jobStatus = mapServiceStatusToJobStatus(formData.status);

        await createScheduledJob({
          techId: formData.assignedTechnicianId,
          serviceRequestId: created.id,
          jobNumber: created.jobNumber || generatedJobNumber,
          startHour,
          duration,
          status: jobStatus,
          scheduledDate,
          notes: formData.notes,
        });
      }

      // Non-blocking automated client email notification via AWS SES
      try {
        const client = selectedClient;
        const dynamicEmail = client?.email?.trim();
        if (dynamicEmail && client) {
          const assignedTech = technicians.find((t) => t.id === formData.assignedTechnicianId);
          sendJobCreatedNotification({
            clientName: client.name,
            clientEmail: dynamicEmail,
            job: {
              id: created?.id,
              service: formData.service,
              client: client.name,
              location: clientAddress || client.address || 'Client Address',
              type: formData.type,
              priority: formData.priority,
              status: formData.status,
              scheduledDate,
              requestTime: formData.requestTime || '08:00 AM',
              estimatedDuration: formData.estimatedDuration || '2 hours',
              assignedTechnicianName: assignedTech?.name,
              notes: formData.notes,
            },
            cachedClients: clients,
            senderName: adminDisplayName,
          }).catch((err) => console.error('[ClientCRMRecord] Failed to send job created email notification:', err));
        } else {
          console.warn(`[ClientCRMRecord] Client "${selectedClient?.name}" has no email configured in database record. Skipping notification email.`);
        }
      } catch (notifyErr) {
        console.error('[ClientCRMRecord] Error preparing job created email notification:', notifyErr);
      }

      // Automated technician assignment email notification via AWS SES
      if (isAssigned && formData.assignedTechnicianId) {
        try {
          const tech =
            technicians.find((t) => t.id === formData.assignedTechnicianId) ||
            (await resolveTechnicianForJob(formData.assignedTechnicianId, technicians));
          const dynamicTechEmail = tech?.email?.trim();
          if (dynamicTechEmail && tech) {
            sendTechnicianJobAssignmentNotification({
              technicianName: tech.name,
              technicianEmail: dynamicTechEmail,
              technicianId: formData.assignedTechnicianId,
              job: {
                id: created?.id,
                service: formData.service,
                client: selectedClient.name,
                location: clientAddress || selectedClient.address || 'Client Address',
                type: formData.type,
                priority: formData.priority,
                status: formData.status,
                scheduledDate: scheduledDate,
                requestTime: formData.requestTime || '08:00 AM',
                estimatedDuration: formData.estimatedDuration || '2 hours',
                notes: formData.notes,
              },
              cachedTechnicians: technicians,
              senderName: adminDisplayName,
            }).catch((err) =>
              console.error('[ClientCRMRecord] Failed to send technician assignment email:', err)
            );
          }
        } catch (techNotifyErr) {
          console.error('[ClientCRMRecord] Error preparing technician assignment email:', techNotifyErr);
        }
      }

      const idStr = created?.id ? ` (${created.id})` : '';
      const destMsg = isAssigned ? 'technician schedule & dispatch board' : 'dispatch service queue';
      setSuccessAlert({
        message: `New job${idStr} created in ${destMsg} successfully!`,
        jobId: created?.id,
        date: scheduledDate,
      });
      setShowNewJobModal(false);
      setTimeout(() => setSuccessAlert(null), 6000);
    } catch (err: unknown) {
      console.error('Error creating new job:', err);
      setErrorAlert('Failed to create new job.');
      setTimeout(() => setErrorAlert(null), 4000);
      throw err;
    }
  };

  // Handle Edit Job Click
  const handleEditJobClick = (job: ServiceRequest): void => {
    setSelectedJob(job);
    setShowEditJobModal(true);
  };

  // Handle Edit Job Submit
  const handleEditJobSubmit = async (formData: JobFormData): Promise<void> => {
    if (!selectedJob || !selectedJob.id) return;

    const fieldValidationError = validateJobFormSubmission(formData);
    if (fieldValidationError) {
      setErrorAlert(fieldValidationError);
      setTimeout(() => setErrorAlert(null), 5000);
      throw new Error(fieldValidationError);
    }

    try {
      const existingSchedJob = scheduledJobs.find((j) => j.serviceRequestId === selectedJob.id);
      const isAssigned = !!formData.assignedTechnicianId && formData.status !== 'Unassigned';
      const scheduledDate =
        formData.scheduledDate ||
        existingSchedJob?.scheduledDate ||
        (selectedJob as { scheduledDate?: string | null }).scheduledDate ||
        getTodayString();

      // Enforce past date/time validation
      if (isPastDateTime(scheduledDate, formData.requestTime)) {
        setErrorAlert(`Cannot schedule a job for a past date or time (${scheduledDate} ${formData.requestTime || ''}).`);
        setTimeout(() => setErrorAlert(null), 5000);
        return;
      }

      // Enforce technician overlap / double-booking validation
      if (isAssigned) {
        const startHour = parseStartHour(formData.requestTime);
        const duration = parseDurationHours(formData.estimatedDuration);
        const conflict = findTechnicianConflict({
          techId: formData.assignedTechnicianId,
          scheduledDate,
          startHour,
          duration,
          excludeJobId: selectedJob.id,
          excludeServiceRequestId: selectedJob.id,
          scheduledJobs,
        });

        if (conflict.hasConflict && !formData.confirmConflictOverride) {
          const techName = technicians.find((t) => t.id === formData.assignedTechnicianId)?.name || 'Technician';
          setErrorAlert(`Scheduling conflict: ${techName} already has an overlapping job during ${conflict.formattedSlot} on ${scheduledDate}. Please confirm override or choose another time slot.`);
          setTimeout(() => setErrorAlert(null), 5000);
          return;
        }
      }

      await updateServiceRequest(
        selectedJob.id,
        {
          service: formData.service,
          type: formData.type,
          priority: formData.priority,
          status: formData.status,
          assignedTechnicianId: isAssigned ? formData.assignedTechnicianId : null,
          scheduledDate,
          requestTime: formData.requestTime,
          estimatedDuration: formData.estimatedDuration,
          notes: formData.notes,
        },
        {
          expectedVersion: (selectedJob as unknown as { version?: number }).version ?? undefined,
          expectedUpdatedAt: selectedJob.updatedAt ?? undefined,
          reason: formData.statusReason,
          confirmed:
            formData.status === 'Unassigned'
              ? true
              : (formData.confirmStatusTransition ?? true),
          role: 'Admin',
        }
      );

      // Synchronize ScheduledJob on the Calendar
      if (isAssigned) {
        const startHour = parseStartHour(formData.requestTime);
        const duration = parseDurationHours(formData.estimatedDuration);
        const jobStatus =
          formData.status === 'Reopened'
            ? 'Reopened'
            : mapServiceStatusToJobStatus(formData.status);

        if (existingSchedJob?.id) {
          await updateScheduledJob(
            existingSchedJob.id,
            {
              techId: formData.assignedTechnicianId,
              startHour,
              duration,
              scheduledDate,
              status: jobStatus,
              notes: formData.notes,
            },
            {
              expectedVersion:
                (existingSchedJob as unknown as { version?: number }).version ?? undefined,
              expectedUpdatedAt: existingSchedJob.updatedAt ?? undefined,
              reason: formData.statusReason,
              confirmed: formData.confirmStatusTransition ?? true,
              role: 'Admin',
            }
          );
        } else {
          await createScheduledJob({
            techId: formData.assignedTechnicianId,
            serviceRequestId: selectedJob.id,
            startHour,
            duration,
            scheduledDate,
            status: jobStatus === 'Reopened' ? 'Scheduled' : jobStatus,
            notes: formData.notes,
          });
        }
      } else if (formData.status === 'Unassigned') {
        // If changed to Unassigned, remove all linked ScheduledJob records so it moves cleanly to the Service Queue
        const linkedSchedJobs = scheduledJobs.filter(
          (j) => j.serviceRequestId === selectedJob.id && j.id
        );
        for (const schedJob of linkedSchedJobs) {
          await deleteScheduledJob(schedJob.id!);
        }
      }

      // Non-blocking automated client email notification via AWS SES
      try {
        const client = selectedClient || await resolveClientForJob(selectedJob.client, clients);
        const dynamicEmail = client?.email?.trim();
        if (dynamicEmail && client) {
          const assignedTech = technicians.find((t) => t.id === formData.assignedTechnicianId);
          sendJobUpdatedNotification({
            clientName: client.name,
            clientEmail: dynamicEmail,
            job: {
              id: selectedJob.id,
              service: formData.service,
              client: client.name,
              location: selectedJob.location,
              type: formData.type,
              priority: formData.priority,
              status: formData.status,
              scheduledDate,
              requestTime: formData.requestTime,
              estimatedDuration: formData.estimatedDuration,
              assignedTechnicianName: assignedTech?.name,
              notes: formData.notes,
            },
            changesSummary: `Status: ${formData.status}, Service: ${formData.service}`,
            cachedClients: clients,
            senderName: adminDisplayName,
          }).catch((err) => console.error('[ClientCRMRecord] Failed to send job updated email notification:', err));
        } else {
          console.warn(`[ClientCRMRecord] Client for job #${selectedJob.id} has no email configured in database. Skipping notification email.`);
        }
      } catch (notifyErr) {
        console.error('[ClientCRMRecord] Error preparing job updated email notification:', notifyErr);
      }

      // Automated technician update/reassignment email notification via AWS SES
      if (isAssigned && formData.assignedTechnicianId) {
        try {
          const tech =
            technicians.find((t) => t.id === formData.assignedTechnicianId) ||
            (await resolveTechnicianForJob(formData.assignedTechnicianId, technicians));
          const dynamicTechEmail = tech?.email?.trim();
          if (dynamicTechEmail && tech) {
            const isReassigned = selectedJob.assignedTechnicianId !== formData.assignedTechnicianId;
            if (isReassigned) {
              sendTechnicianJobAssignmentNotification({
                technicianName: tech.name,
                technicianEmail: dynamicTechEmail,
                technicianId: formData.assignedTechnicianId,
                job: {
                  id: selectedJob.id,
                  service: formData.service,
                  client: selectedClient?.name || selectedJob.client,
                  location: selectedJob.location,
                  type: formData.type,
                  priority: formData.priority,
                  status: formData.status,
                  scheduledDate: scheduledDate,
                  requestTime: formData.requestTime,
                  estimatedDuration: formData.estimatedDuration,
                  notes: formData.notes,
                },
                cachedTechnicians: technicians,
                senderName: adminDisplayName,
              }).catch((err) =>
                console.error('[ClientCRMRecord] Failed to send technician assignment email:', err)
              );
            } else {
              sendTechnicianJobUpdateNotification({
                technicianName: tech.name,
                technicianEmail: dynamicTechEmail,
                technicianId: formData.assignedTechnicianId,
                job: {
                  id: selectedJob.id,
                  service: formData.service,
                  client: selectedClient?.name || selectedJob.client,
                  location: selectedJob.location,
                  status: formData.status,
                  scheduledDate: scheduledDate,
                  requestTime: formData.requestTime,
                  estimatedDuration: formData.estimatedDuration,
                  notes: formData.notes,
                },
                changesSummary: `Status: ${formData.status}, Service: ${formData.service}`,
                cachedTechnicians: technicians,
                senderName: adminDisplayName,
              }).catch((err) =>
                console.error('[ClientCRMRecord] Failed to send technician update email:', err)
              );
            }
          }
        } catch (techNotifyErr) {
          console.error('[ClientCRMRecord] Error preparing technician update email:', techNotifyErr);
        }
      }

      setSuccessAlert({
        message: `Job #${formatJobNumber(selectedJob)} updated successfully!`,
        jobId: selectedJob.id,
        date: scheduledDate,
      });
      setShowEditJobModal(false);
      setTimeout(() => setSuccessAlert(null), 6000);
    } catch (err: unknown) {
      console.error('Error updating job:', err);
      const message =
        err instanceof Error && err.message ? err.message : 'Failed to update job.';
      setErrorAlert(message);
      setTimeout(() => setErrorAlert(null), 5000);
      throw err;
    }
  };

  // Handle Delete Job Click
  const handleDeleteJobClick = (job: ServiceRequest): void => {
    setJobToDelete(job);
    setShowDeleteConfirmModal(true);
  };

  // Handle Delete Job Confirm
  const handleDeleteJobConfirm = async (): Promise<void> => {
    if (!jobToDelete || !jobToDelete.id) return;
    const jobId = jobToDelete.id;
    try {
      // Delete any associated ScheduledJob first
      const existingSchedJob = scheduledJobs.find((j) => j.serviceRequestId === jobId);
      if (existingSchedJob?.id) {
        await deleteScheduledJob(existingSchedJob.id);
      }

      await deleteServiceRequest(jobId);

      // Non-blocking automated client email notification via AWS SES
      try {
        const client = selectedClient || (jobToDelete.client ? await resolveClientForJob(jobToDelete.client, clients) : null);
        const dynamicEmail = client?.email?.trim();
        if (dynamicEmail && client) {
          sendJobDeletedNotification({
            clientName: client.name,
            clientEmail: dynamicEmail,
            job: {
              id: jobId,
              service: jobToDelete.service,
              client: client.name,
              location: jobToDelete.location,
              scheduledDate: existingSchedJob?.scheduledDate,
              status: 'Cancelled',
              notes: jobToDelete.notes,
            },
            reason: 'Removed from dispatch calendar & service queue',
            cachedClients: clients,
            senderName: adminDisplayName,
          }).catch((err) => console.error('[ClientCRMRecord] Failed to send job deleted email notification:', err));
        } else {
          console.warn(`[ClientCRMRecord] Client for deleted job #${jobId} has no email configured in database. Skipping notification email.`);
        }
      } catch (notifyErr) {
        console.error('[ClientCRMRecord] Error preparing job deleted email notification:', notifyErr);
      }

      setSuccessAlert({
        message: `Job #${jobId} deleted successfully from dispatch queue & calendar!`,
      });
      setShowDeleteConfirmModal(false);
      setJobToDelete(null);
      setTimeout(() => setSuccessAlert(null), 4000);
    } catch (err: unknown) {
      console.error('Error deleting job:', err);
      setErrorAlert(`Failed to delete job #${jobId}.`);
      setTimeout(() => setErrorAlert(null), 4000);
      throw err;
    }
  };

  // Generate a mock job amount for visual consistency with real invoicing systems
  const getJobAmount = (jobId: string, serviceName: string): string => {
    // Generate a stable pseudorandom amount based on job details
    let sum = 0;
    const combined = jobId + serviceName;
    for (let i = 0; i < combined.length; i++) {
      sum += combined.charCodeAt(i);
    }
    return `$${((sum % 450) + 75).toFixed(2)}`;
  };

  return (
    <AppLayout
      title="Client CRM Dashboard"
      subtitle="Customer Accounts & Historical Work Orders"
      activePage="crm"
      showBackButton
      backTo="/admin"
      leftControls={
        !loadingClients && clients.length > 0 ? (
          <select
            value={effectiveSelectedClientId}
            onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSelectedClientId(e.target.value)}
            className={styles.clientSelect}
            aria-label="Select Client"
          >
            {clients.map((c: Client, index: number) => (
              <option key={c.id || index} value={c.id || ''}>
                {c.name}
              </option>
            ))}
          </select>
        ) : null
      }
      primaryAction={
        <button 
          type="button"
          onClick={() => setShowNewClientModal(true)} 
          className={styles.newClientBtn}
        >
          <PlusIcon />
          <span>{!isMobile && 'NEW CLIENT'}</span>
        </button>
      }
    >
      <div className={styles.container}>

      {/* Alert Banners */}
      {successAlert && (
        <div className={styles.alertSuccess}>
          <div className={styles.alertSuccessContent}>
            <span>{successAlert.message}</span>
            {successAlert.jobId && (
              <button
                type="button"
                className={styles.alertActionBtn}
                onClick={() => handleNavigateToDashboard(successAlert.jobId!, successAlert.date)}
              >
                View in Dashboard &rarr;
              </button>
            )}
          </div>
          <button className={styles.alertCloseBtn} onClick={() => setSuccessAlert(null)}>&times;</button>
        </div>
      )}
      {errorAlert && (
        <div className={styles.alertError}>
          <span>{errorAlert}</span>
          <button className={styles.alertCloseBtn} onClick={() => setErrorAlert(null)}>&times;</button>
        </div>
      )}

      {/* Main CRM Workspace */}
      {loadingClients ? (
        <div className={styles.workspaceLoading}>
          Loading CRM records...
        </div>
      ) : clients.length === 0 ? (
        <div className={styles.noRecordsContainer}>
          <UsersIcon />
          <h2>No CRM Records Found</h2>
          <p>
            There are currently no clients registered in the system. Get started by adding your first client record.
          </p>
          <button
            onClick={() => setShowNewClientModal(true)}
            className={`${styles.buttonPrimary} ${styles.auto}`}
          >
            <PlusIcon /> Add First Client
          </button>
        </div>
      ) : !selectedClient ? (
        <div className={styles.workspaceLoading}>
          Please select a client from the dropdown menu.
        </div>
      ) : (
        <div className={styles.contentArea}>
          {/* Main Panel Area: Metrics & Job History */}
          <div className={styles.mainSection}>
            {/* Financial Summary metrics panel */}
          <div className={`${styles.card} ${styles.mainPanelCard}`}>
              <div className={styles.sectionTitle}>
                <span>Financial Summary Panel</span>
                {/* <span className={styles.sectionSubtitle}>Live billing data</span> */}
              </div>
              <div className={styles.metricGrid}>
              <div className={`${styles.metricCard} ${styles.statsCard} ${styles.outstandingInvoicesCard}`}>
                <div className={styles.cardContent}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>Outstanding Invoices</div>
                    <ReceiptLongIcon className={styles.cardIcon} />
                  </div>
                  <div className={styles.cardValue}>{outstandingInvoicesCount}</div>
                  <div className={styles.cardDescription}>Unpaid Work Orders</div>
                </div>
              </div>

              <div className={`${styles.metricCard} ${styles.statsCard} ${totalOutstanding > 0 ? styles.balanceOverdueCard : styles.balanceGoodCard}`}>
                <div className={styles.cardContent}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>Overdue Balance</div>
                    <AccountBalanceWalletIcon className={styles.cardIcon} />
                  </div>
                  <div className={styles.cardValue}>${totalOutstanding.toFixed(2)}</div>
                  <div className={styles.cardDescription}>Billing Balance</div>
                </div>
              </div>

              <div className={`${styles.metricCard} ${styles.statsCard} ${styles.standingCard}`}>
                <div className={styles.cardContent}>
                  <div className={styles.cardHeader}>
                    <div className={styles.cardTitle}>Payment Status</div>
                    <PaymentIcon className={styles.cardIcon} />
                  </div>
                  <div className={styles.cardValue}>
                    {paymentStatus === 'PAID' ? 'PAID' : paymentStatus === 'OVERDUE' ? 'OVERDUE' : `PENDING (${outstandingInvoicesCount})`}
                  </div>
                  <div className={styles.cardDescription}>Account Standing</div>
                </div>
              </div>
            </div>
          </div>

          {/* Job History Table */}
          <div className={`${styles.card} ${styles.mainPanelCard}`}>
              <div className={styles.sectionTitle}>
                <span>Job History Table</span>
                <span className={styles.pillCount}>{clientJobs.length} Jobs Total</span>
              </div>
 
              {/* Search & filters bar */}
              <div className={styles.tableControls}>
                <div className={styles.searchInputWrapper}>
                  <div className={styles.searchIconPos}>
                    <SearchIcon />
                  </div>
                  <input
                    type="text"
                    placeholder="Search by job ID, service, technician, or notes..."
                    value={searchQuery}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                    className={styles.searchInput}
                  />
                </div>
 
                <select
                  value={statusFilter}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setStatusFilter(e.target.value)}
                  className={styles.filterSelect}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="ACTIVE">Active (In Queue/Assigned/In Progress)</option>
                  <option value="ASSIGNED">Assigned Only</option>
                  <option value="IN_PROGRESS">In Progress Only</option>
                  <option value="UNASSIGNED">Unassigned Only</option>
                  <option value="COMPLETED">Completed Only</option>
                </select>
              </div>
 
              {/* Table wrapper */}
              <div className={styles.tableWrapper}>
                {loadingRequests ? (
                  <div className={styles.textCenterMuted12}>
                    Syncing job details...
                  </div>
                ) : filteredJobs.length === 0 ? (
                  <div className={styles.textCenterMuted12Wide}>
                    No matching jobs found for this search/filter selection.
                  </div>
                ) : (
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className={styles.th}>Job Number</th>
                        <th className={styles.th}>Created Date</th>
                        <th className={styles.th}>Scheduled Date</th>
                        <th className={styles.th}>Service Type / Desc</th>
                        <th className={styles.th}>Technician</th>
                        <th className={styles.th}>Priority</th>
                        <th className={styles.th}>Status</th>
                        <th className={styles.th}>Payment</th>
                        <th className={styles.th}>Total Amount</th>
                        <th className={styles.th}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredJobs.map((job: ServiceRequest, index: number) => {
                        const isCompleted = job.status === 'Completed';
                        const isCancelled = (job.status as string) === 'Cancelled';
                        const isReopened = (job.status as string) === 'Reopened';
                        const isInProgress = job.status === 'InProgress';
                        const isAssigned = job.status === 'Assigned';
                        const sched = scheduledJobs.find((j) => j.serviceRequestId === job.id);
                        const rawScheduledDate =
                          sched?.scheduledDate ||
                          (job as { scheduledDate?: string; scheduledAt?: string }).scheduledDate ||
                          (job as { scheduledDate?: string; scheduledAt?: string }).scheduledAt;
                        const displayRequestTime =
                          sched && sched.startHour !== undefined && sched.startHour !== null
                            ? resolveRequestTimeForGridHour(job.requestTime, sched.startHour)
                            : job.requestTime;
                        const createdDateFormatted = formatDisplayDate(job.createdAt, 'Recent');
                        const scheduledDateFormatted = formatDisplayDate(rawScheduledDate, 'Not Scheduled');
                        const hasScheduledDate = Boolean(rawScheduledDate);
                        
                        const tech = technicians.find((t) => t.id === job.assignedTechnicianId);
                        const priority = (job.priority || 'low').toLowerCase();

                        return (
                          <tr 
                            key={job.id || index} 
                            className={styles.trHover}
                          >
                            <td className={`${styles.td} ${styles.jobNumber}`}>
                              <button
                                type="button"
                                className={styles.jobNumberBtn}
                                onClick={() => {
                                  handleNavigateToDashboard(job.id || '', rawScheduledDate);
                                }}
                                title="Open in Dispatch Dashboard"
                              >
                                {formatJobNumber(job)}
                              </button>
                            </td>
                            {/* Created Date Column */}
                            <td className={styles.td}>
                              <div className={styles.dateTimeCell}>
                                <span className={styles.datePrimary}>{createdDateFormatted}</span>
                              </div>
                            </td>
                            {/* Scheduled Date Column */}
                            <td className={styles.td}>
                              {hasScheduledDate ? (
                                <div className={styles.dateTimeCell}>
                                  <span className={styles.datePrimary}>{scheduledDateFormatted}</span>
                                  {displayRequestTime && <span className={styles.dateTimeSub}>{displayRequestTime}</span>}
                                </div>
                              ) : (
                                <span className={styles.pillNotScheduled}>Not Scheduled</span>
                              )}
                            </td>
                            <td className={`${styles.td} ${styles.service}`}>{job.service}</td>
                            <td className={styles.td}>
                              {tech ? (
                                <div className={styles.techAssigneeBadge}>
                                  <div 
                                    className={styles.techAvatarSmall} 
                                    style={{ backgroundColor: tech.color || '#2563eb' }}
                                  >
                                    {tech.avatar || (tech.name ? tech.name.substring(0, 2).toUpperCase() : 'T')}
                                  </div>
                                  <span>{tech.name}</span>
                                </div>
                              ) : (
                                <span className={styles.pillUnassigned}>Unassigned</span>
                              )}
                            </td>
                            <td className={styles.td}>
                              <span className={
                                priority === 'high' ? styles.pillPriorityHigh :
                                priority === 'medium' ? styles.pillPriorityMedium :
                                styles.pillPriorityLow
                              }>
                                {priority.toUpperCase()}
                              </span>
                            </td>
                            <td className={styles.td}>
                              {isCompleted ? (
                                <span className={styles.pillCompleted}>COMPLETED</span>
                              ) : isCancelled ? (
                                <span className={styles.pillPriorityHigh}>CANCELLED</span>
                              ) : isReopened ? (
                                <span className={styles.pillPriorityMedium}>REOPENED</span>
                              ) : isInProgress ? (
                                <span className={styles.pillActive}>IN PROGRESS</span>
                              ) : isAssigned ? (
                                <span className={styles.pillActive}>ASSIGNED</span>
                              ) : (
                                <span className={styles.pillUnassigned}>UNASSIGNED</span>
                              )}
                            </td>
                            <td className={styles.td}>
                              <ClientPaymentAction
                                jobId={sched?.id || job.id || ''}
                                jobLabel={formatJobNumber(job)}
                                jobStatus={sched?.status || job.status}
                                clientName={selectedClient?.name || job.client}
                                clientEmail={selectedClient?.email}
                                defaultAmountCents={
                                  sched?.clientPaymentAmountCents ?? job.clientPaymentAmountCents
                                }
                                defaultCurrency={
                                  sched?.clientPaymentCurrency ?? job.clientPaymentCurrency
                                }
                                paymentStatus={
                                  sched?.clientPaymentStatus ?? job.clientPaymentStatus
                                }
                                paymentLinkUrl={
                                  sched?.stripePaymentLinkUrl ?? job.stripePaymentLinkUrl
                                }
                                paidAt={sched?.clientPaidAt ?? job.clientPaidAt}
                                isAdmin
                                compact
                              />
                            </td>
                            <td className={`${styles.td} ${styles.amount}`}>
                              {getJobAmount(job.id || '', job.service)}
                            </td>
                            <td className={styles.td}>
                              <div className={styles.actionButtons}>
                                <Tooltip title="View in Dispatch Dashboard" arrow>
                                  <IconButton
                                    size="small"
                                    onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                      e.stopPropagation();
                                      handleNavigateToDashboard(job.id || '', rawScheduledDate);
                                    }}
                                    className={styles.actionBtnDispatch}
                                  >
                                    <DispatchIcon />
                                  </IconButton>
                                </Tooltip>
                                <Tooltip title="Edit Job" arrow>
                                  <IconButton
                                    size="small"
                                    onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                      e.stopPropagation();
                                      handleEditJobClick(job);
                                    }}
                                    className={styles.actionBtnEdit}
                                  >
                                    <EditIcon />
                                  </IconButton>
                                </Tooltip>
                                <Tooltip title="Delete Job" arrow>
                                  <IconButton
                                    size="small"
                                    onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
                                      e.stopPropagation();
                                      handleDeleteJobClick(job);
                                    }}
                                    className={styles.actionBtnDelete}
                                  >
                                    <DeleteIcon fontSize="small" />
                                  </IconButton>
                                </Tooltip>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
 
          {/* Sidebar Area: Profile Information & Quick Actions */}
          <div className={styles.sidebarSection}>
            {/* Client Profile Card */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Client Profile Card</span>
                <div className={styles.flexGap8}>
                  <button
                    onClick={() => setShowEditModal(true)}
                    className={styles.editProfileBtn}
                    title="Edit Profile"
                  >
                    <EditIcon />
                  </button>
                  <button
                    onClick={() => setShowDeleteClientModal(true)}
                    className={styles.deleteProfileBtn}
                    title="Delete Client"
                  >
                    <TrashIcon />
                  </button>
                </div>
              </div>
 
              <div className={styles.profileDetail}>
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Client Name</span>
                  <span className={`${styles.detailValue} ${styles.large}`}>
                    {selectedClient.name}
                  </span>
                </div>
 
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Phone Number</span>
                  <span className={styles.detailValue}>
                    {selectedClient.phone ? (
                      <a href={`tel:${selectedClient.phone}`} className={styles.phoneLink}>
                        <PhoneIcon />
                        {selectedClient.phone}
                      </a>
                    ) : (
                      <span className={styles.noValueListed}>No phone listed</span>
                    )}
                  </span>
                </div>
 
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Email Address</span>
                  <span className={styles.detailValue}>
                    {selectedClient.email ? (
                      <a href={`mailto:${selectedClient.email}`} className={styles.emailLink}>
                        {selectedClient.email}
                      </a>
                    ) : (
                      <span className={styles.noValueListed}>No email listed</span>
                    )}
                  </span>
                </div>
 
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>Billing & Site Address</span>
                  <span className={`${styles.detailValue} ${styles.muted}`}>
                    {[
                      selectedClient.address,
                      selectedClient.city,
                      selectedClient.state,
                      selectedClient.zipCode
                    ].filter(Boolean).join(', ') || 'No address specified'}
                  </span>
                </div>
 
                <div className={styles.detailItem}>
                  <span className={styles.detailLabel}>GPS Coordinates</span>
                  <span className={styles.detailValue}>
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(parsedGPS)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={styles.mapLink}
                    >
                      <MapIcon />
                      {parsedGPS}
                    </a>
                  </span>
                </div>
 
                {selectedClient.preferenceNotes && (
                  <div className={styles.detailItem}>
                    <span className={styles.detailLabel}>Preference Notes</span>
                    <div className={styles.preferenceNotesContainer}>
                      {selectedClient.preferenceNotes}
                    </div>
                  </div>
                )}
 
                <div className={styles.flexGap10}>
                  <button
                    onClick={() => setShowEditModal(true)}
                    className={`${styles.buttonOutline} ${styles.marginTop4}`}
                  >
                    <EditIcon /> EDIT PROFILE
                  </button>
                  <button
                    onClick={() => setShowDeleteClientModal(true)}
                    className={`${styles.buttonDangerOutline} ${styles.marginTop4}`}
                  >
                    <TrashIcon /> DELETE
                  </button>
                </div>
              </div>
            </div>
 
            {/* Quick Actions Sidebar Card */}
            <div className={styles.card}>
              <div className={styles.sectionTitle}>
                <span>Quick-Actions Menu</span>
              </div>
              <div className={styles.flexColumnGap8}>
                <p className={styles.pMuted}>
                  Instantly dispatch or schedule service requests for this client using the pre-populated template below.
                </p>
                <button
                  onClick={() => setShowNewJobModal(true)}
                  className={styles.buttonPrimary}
                >
                  <PlusIcon /> QUICK-CREATE NEW JOB
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Extracted modular modals */}
      <ClientModal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        client={selectedClient}
        existingClients={clients}
        onSubmit={handleEditProfileSubmit}
      />
      <ClientModal
        isOpen={showNewClientModal}
        onClose={() => setShowNewClientModal(false)}
        client={null}
        existingClients={clients}
        onSubmit={handleCreateClientSubmit}
      />

      <DeleteClientModal
        isOpen={showDeleteClientModal}
        onClose={() => setShowDeleteClientModal(false)}
        clientId={selectedClient?.id || ''}
        clientName={selectedClient?.name || ''}
        onConfirm={handleDeleteClientConfirm}
      />

      <JobModal
        isOpen={showNewJobModal}
        onClose={() => setShowNewJobModal(false)}
        clientName={selectedClient?.name || ''}
        clientAddress={[
          selectedClient?.address,
          selectedClient?.city,
          selectedClient?.state,
          selectedClient?.zipCode
        ].filter(Boolean).join(', ') || 'No site address specified'}
        job={null}
        initialScheduledDate={getTodayString()}
        technicians={technicians}
        scheduledJobs={scheduledJobs}
        serviceRequests={serviceRequests}
        onSubmit={handleCreateJobSubmit}
      />

      <JobModal
        isOpen={showEditJobModal}
        onClose={() => setShowEditJobModal(false)}
        clientName={selectedClient?.name || ''}
        clientAddress={[
          selectedClient?.address,
          selectedClient?.city,
          selectedClient?.state,
          selectedClient?.zipCode
        ].filter(Boolean).join(', ') || 'No site address specified'}
        job={selectedJob}
        initialScheduledDate={
          selectedJob
            ? scheduledJobs.find((j) => j.serviceRequestId === selectedJob.id)?.scheduledDate ||
              (selectedJob as { scheduledDate?: string | null }).scheduledDate ||
              getTodayString()
            : getTodayString()
        }
        technicians={technicians}
        scheduledJobs={scheduledJobs}
        serviceRequests={serviceRequests}
        onSubmit={handleEditJobSubmit}
      />

      <DeleteConfirmModal
        isOpen={showDeleteConfirmModal}
        onClose={() => setShowDeleteConfirmModal(false)}
        jobId={jobToDelete?.id || 'N/A'}
        jobService={jobToDelete?.service || ''}
        onConfirm={handleDeleteJobConfirm}
      />
      </div>
    </AppLayout>
  );
}
