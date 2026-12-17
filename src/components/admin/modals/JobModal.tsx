import React, { useState, useEffect, useMemo } from 'react';
import Modal from './Modal';
import styles from '../../../styles/UI/JobModal.module.scss';
import type { Schema } from '../../../../amplify/data/resource';
import {
  getTodayString,
  isPastDateTime,
  parseStartHour,
  parseDurationHours,
  findTechnicianConflict,
  type ScheduledJobLike,
} from '../../../utils/jobHelpers';
import {
  validateRequiredText,
  validateEstimatedDuration,
} from '../../../utils/validation';
import {
  DESTRUCTIVE_OR_TERMINAL_TARGETS,
  getStatusDisplayLabel,
  normalizeJobStatus,
  validateStatusTransition,
} from '../../../utils/jobStateMachine';

type ServiceRequest = Schema['ServiceRequest']['type'];
type Technician = Schema['Technician']['type'];
type ScheduledJob = Schema['ScheduledJob']['type'];

export type JobModalStatus =
  | 'Unassigned'
  | 'Assigned'
  | 'InProgress'
  | 'Completed'
  | 'Cancelled'
  | 'Reopened';

export interface JobFormData {
  service: string;
  type: 'Scheduled' | 'Emergency' | 'WebRequest';
  priority: 'low' | 'medium' | 'high';
  status: JobModalStatus;
  assignedTechnicianId: string;
  scheduledDate: string;
  requestTime: string;
  estimatedDuration: string;
  notes: string;
  statusReason?: string;
  confirmStatusTransition?: boolean;
  confirmConflictOverride?: boolean;
}

interface JobModalProps {
  isOpen: boolean;
  onClose: () => void;
  clientName: string;
  clientAddress: string;
  job: ServiceRequest | null; // null for add job, job object for edit job
  initialScheduledDate?: string;
  technicians?: Technician[];
  scheduledJobs?: ScheduledJob[] | ScheduledJobLike[];
  serviceRequests?: ServiceRequest[];
  onSubmit: (jobData: JobFormData) => Promise<void>;
}

const TIME_SLOTS = [
  { value: '08:00 AM', label: '08:00 AM (Morning)' },
  { value: '09:00 AM', label: '09:00 AM' },
  { value: '10:30 AM', label: '10:30 AM' },
  { value: '01:00 PM', label: '01:00 PM (Afternoon)' },
  { value: '03:00 PM', label: '03:00 PM' },
  { value: '05:00 PM', label: '05:00 PM (Evening)' },
];

const getDefaultTimeSlot = (dateStr: string): string => {
  const today = getTodayString();
  if (dateStr > today) return '08:00 AM';
  const available = TIME_SLOTS.find((s) => !isPastDateTime(dateStr, s.value));
  return available ? available.value : '08:00 AM';
};

const CancelIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="15" y1="9" x2="9" y2="15" />
    <line x1="9" y1="9" x2="15" y2="15" />
  </svg>
);

const CheckIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const WarningIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const AlertCircleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <line x1="12" y1="16" x2="12.01" y2="16" />
  </svg>
);

const SpinnerIcon = () => (
  <svg className={styles.spinnerIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="2" x2="12" y2="6" />
    <line x1="12" y1="18" x2="12" y2="22" />
    <line x1="4.93" y1="4.93" x2="7.76" y2="7.76" />
    <line x1="16.24" y1="16.24" x2="19.07" y2="19.07" />
    <line x1="2" y1="12" x2="6" y2="12" />
    <line x1="18" y1="12" x2="22" y2="12" />
    <line x1="4.93" y1="19.07" x2="7.76" y2="16.24" />
    <line x1="16.24" y1="7.76" x2="19.07" y2="4.93" />
  </svg>
);

const INITIAL_FORM_DATA: JobFormData = {
  service: '',
  type: 'Scheduled',
  priority: 'low',
  status: 'Unassigned',
  assignedTechnicianId: '',
  scheduledDate: getTodayString(),
  requestTime: '08:00 AM',
  estimatedDuration: '2 hours',
  notes: '',
  statusReason: '',
  confirmStatusTransition: false,
  confirmConflictOverride: false,
};

export default function JobModal({
  isOpen,
  onClose,
  clientName,
  clientAddress,
  job,
  initialScheduledDate,
  technicians = [],
  scheduledJobs = [],
  serviceRequests = [],
  onSubmit,
}: JobModalProps) {
  const [formData, setFormData] = useState<JobFormData>(INITIAL_FORM_DATA);
  const [errors, setErrors] = useState<{
    service?: string;
    scheduledDate?: string;
    requestTime?: string;
    estimatedDuration?: string;
    assignedTechnicianId?: string;
  }>({});
  const [touched, setTouched] = useState<{
    service?: boolean;
    scheduledDate?: boolean;
    requestTime?: boolean;
    estimatedDuration?: boolean;
    assignedTechnicianId?: boolean;
    statusReason?: boolean;
  }>({});
  const [confirmConflictOverride, setConfirmConflictOverride] = useState(false);
  const [confirmStatusTransition, setConfirmStatusTransition] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setErrors({});
      setTouched({});
      setSubmitting(false);
      setConfirmConflictOverride(false);
      setConfirmStatusTransition(false);

      const targetDate =
        initialScheduledDate ||
        (job as { scheduledDate?: string | null } | null)?.scheduledDate ||
        getTodayString();

      if (job) {
        setFormData({
          service: job.service || '',
          type: (job.type as 'Scheduled' | 'Emergency' | 'WebRequest') || 'Scheduled',
          priority: (job.priority as 'high' | 'medium' | 'low') || 'low',
          status: (job.status as JobModalStatus) || 'Unassigned',
          assignedTechnicianId: job.assignedTechnicianId || '',
          scheduledDate: targetDate,
          requestTime: job.requestTime || getDefaultTimeSlot(targetDate),
          estimatedDuration: job.estimatedDuration || '2 hours',
          notes: job.notes || '',
          statusReason: '',
          confirmStatusTransition: false,
          confirmConflictOverride: false,
        });
      } else {
        setFormData({
          ...INITIAL_FORM_DATA,
          scheduledDate: targetDate,
          requestTime: getDefaultTimeSlot(targetDate),
        });
      }
    }
  }, [job, isOpen, initialScheduledDate]);

  const validateService = (value: string): string | undefined => {
    return validateRequiredText(value, 'Service description', 3);
  };

  const validateTechnicianForStatus = (
    techId: string,
    status: JobFormData['status']
  ): string | undefined => {
    if (status !== 'Unassigned' && status !== 'Cancelled' && !techId.trim()) {
      return 'Please assign a technician when status is not Unassigned.';
    }
    return undefined;
  };

  const isStatusChanging = Boolean(
    job && normalizeJobStatus(formData.status) !== normalizeJobStatus(job.status)
  );
  const needsStatusConfirmation = Boolean(
    isStatusChanging &&
      DESTRUCTIVE_OR_TERMINAL_TARGETS.has(normalizeJobStatus(formData.status))
  );
  const requiresReasonForStatus = Boolean(
    isStatusChanging &&
      (normalizeJobStatus(formData.status) === 'Cancelled' ||
        normalizeJobStatus(formData.status) === 'Reopened')
  );

  // Past date/time validation against current active local time
  const pastDateTimeError = useMemo(() => {
    if (!formData.scheduledDate) {
      return 'Scheduled date is required.';
    }
    const today = getTodayString();
    if (formData.scheduledDate < today) {
      return 'Cannot schedule a job on a past date. Please select today or a future date.';
    }
    if (formData.scheduledDate === today && isPastDateTime(formData.scheduledDate, formData.requestTime)) {
      return `Cannot schedule a job in the past (${formData.requestTime} has already passed today).`;
    }
    return undefined;
  }, [formData.scheduledDate, formData.requestTime]);

  // Overlap and double-booking conflict detection for the assigned technician
  const conflictInfo = useMemo(() => {
    if (!formData.assignedTechnicianId || formData.status === 'Unassigned' || !formData.scheduledDate) {
      return { hasConflict: false };
    }

    const startHour = parseStartHour(formData.requestTime);
    const duration = parseDurationHours(formData.estimatedDuration);

    const result = findTechnicianConflict({
      techId: formData.assignedTechnicianId,
      scheduledDate: formData.scheduledDate,
      startHour,
      duration,
      excludeJobId: job?.id,
      excludeServiceRequestId: job?.id,
      scheduledJobs: scheduledJobs as ScheduledJobLike[],
    });

    if (result.hasConflict && result.conflictingJob) {
      const techObj = technicians.find((t) => t.id === formData.assignedTechnicianId);
      const techName = techObj?.name || 'Assigned technician';
      const conflictingReq = serviceRequests.find(
        (r) =>
          r.id === result.conflictingJob?.serviceRequestId ||
          r.id === result.conflictingJob?.id
      );
      const conflictTitle = conflictingReq?.service
        ? `"${conflictingReq.service}"`
        : `Job #${result.conflictingJob.serviceRequestId || result.conflictingJob.id || ''}`;

      return {
        hasConflict: true,
        techName,
        conflictTitle,
        formattedSlot: result.formattedSlot,
        message: `${techName} is already booked for ${conflictTitle} (${result.formattedSlot}) on ${formData.scheduledDate}.`,
      };
    }

    return { hasConflict: false };
  }, [
    formData.assignedTechnicianId,
    formData.status,
    formData.scheduledDate,
    formData.requestTime,
    formData.estimatedDuration,
    job?.id,
    scheduledJobs,
    technicians,
    serviceRequests,
  ]);

  const handleChange = (field: keyof JobFormData, value: string) => {
    // Reset override confirmation whenever technician, date, time, or duration changes
    if (
      field === 'assignedTechnicianId' ||
      field === 'scheduledDate' ||
      field === 'requestTime' ||
      field === 'estimatedDuration'
    ) {
      setConfirmConflictOverride(false);
    }

    if (field === 'status') {
      setConfirmStatusTransition(false);
    }

    let nextTech =
      field === 'assignedTechnicianId' ? value : formData.assignedTechnicianId;
    let nextStatus =
      field === 'status' ? (value as JobFormData['status']) : formData.status;

    if (field === 'assignedTechnicianId' && value && formData.status === 'Unassigned') {
      nextStatus = 'Assigned';
    } else if (
      field === 'assignedTechnicianId' &&
      !value &&
      normalizeJobStatus(formData.status) === 'Scheduled'
    ) {
      nextStatus = 'Unassigned';
    } else if (field === 'status' && value === 'Unassigned') {
      nextTech = '';
    }

    setFormData((prev) => ({
      ...prev,
      [field]: value,
      assignedTechnicianId: nextTech,
      status: nextStatus,
    }));

    if (field === 'service' && touched.service) {
      setErrors((prev) => ({ ...prev, service: validateService(value) }));
    }
    if (field === 'estimatedDuration' && touched.estimatedDuration) {
      setErrors((prev) => ({
        ...prev,
        estimatedDuration: validateEstimatedDuration(value),
      }));
    }
    if ((field === 'assignedTechnicianId' || field === 'status') && touched.assignedTechnicianId) {
      setErrors((prev) => ({
        ...prev,
        assignedTechnicianId: validateTechnicianForStatus(nextTech, nextStatus),
      }));
    }
  };

  const handleBlur = (field: keyof JobFormData) => {
    if (field === 'service') {
      setTouched((prev) => ({ ...prev, service: true }));
      setErrors((prev) => ({ ...prev, service: validateService(formData.service) }));
    } else if (field === 'estimatedDuration') {
      setTouched((prev) => ({ ...prev, estimatedDuration: true }));
      setErrors((prev) => ({
        ...prev,
        estimatedDuration: validateEstimatedDuration(formData.estimatedDuration),
      }));
    } else if (field === 'assignedTechnicianId' || field === 'status') {
      setTouched((prev) => ({ ...prev, assignedTechnicianId: true }));
      setErrors((prev) => ({
        ...prev,
        assignedTechnicianId: validateTechnicianForStatus(
          formData.assignedTechnicianId,
          formData.status
        ),
      }));
    }
  };

  const handleClose = () => {
    if (submitting) return;
    setFormData(INITIAL_FORM_DATA);
    setErrors({});
    setTouched({});
    setConfirmConflictOverride(false);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const serviceError = validateService(formData.service);
    const durationError = validateEstimatedDuration(formData.estimatedDuration);
    const technicianError = validateTechnicianForStatus(
      formData.assignedTechnicianId,
      formData.status
    );
    const requestTimeError = !formData.requestTime?.trim()
      ? 'Requested time slot is required.'
      : undefined;

    setTouched({
      service: true,
      scheduledDate: true,
      requestTime: true,
      estimatedDuration: true,
      assignedTechnicianId: true,
    });
    setErrors({
      service: serviceError,
      estimatedDuration: durationError,
      assignedTechnicianId: technicianError,
      requestTime: requestTimeError,
    });

    if (serviceError || durationError || technicianError || requestTimeError) {
      return;
    }

    // Block submission if date/time is in the past
    if (pastDateTimeError) {
      return;
    }

    // Block submission if there is an unconfirmed double-booking conflict
    if (conflictInfo.hasConflict && !confirmConflictOverride) {
      return;
    }

    // Block submission if destructive/terminal status transition lacks confirmation or required reason
    if (needsStatusConfirmation) {
      if (!confirmStatusTransition) {
        return;
      }
      if (requiresReasonForStatus && !(formData.statusReason ?? '').trim()) {
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit({
        ...formData,
        service: formData.service.trim(),
        notes: formData.notes.trim(),
        statusReason: formData.statusReason?.trim(),
        confirmStatusTransition: needsStatusConfirmation ? confirmStatusTransition : true,
        confirmConflictOverride,
      });
      // Reset state on successful submission
      setFormData(INITIAL_FORM_DATA);
      setErrors({});
      setTouched({});
      setConfirmConflictOverride(false);
    } catch (err) {
      console.error('Error in JobModal submit:', err);
      // Keep modal open so user can rectify and retry
    } finally {
      setSubmitting(false);
    }
  };

  const title = job ? 'Edit Job Details' : 'Quick-Create New Job';
  const isSubmitBlocked =
    submitting ||
    !!pastDateTimeError ||
    (conflictInfo.hasConflict && !confirmConflictOverride) ||
    (needsStatusConfirmation &&
      (!confirmStatusTransition ||
        (requiresReasonForStatus && !(formData.statusReason ?? '').trim())));

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title={title}>
      <form onSubmit={handleSubmit} noValidate>
        {/* Pre-populated Client details */}
        <div className={styles.flexGap10}>
          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel}>Client Name (Pre-populated)</label>
            <input
              type="text"
              disabled
              value={clientName || 'N/A'}
              className={styles.formInputDisabled}
            />
          </div>

          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel}>Site Address (Pre-populated)</label>
            <input
              type="text"
              disabled
              value={clientAddress || 'No site address specified'}
              className={styles.formInputDisabled}
            />
          </div>
        </div>

        {/* Service Type / Description */}
        <div className={styles.formGroup}>
          <label className={styles.formLabel} htmlFor="job-service-input">
            Service Type / Description <span className={styles.requiredStar}>*</span>
          </label>
          <input
            id="job-service-input"
            type="text"
            required
            placeholder="e.g. AC Compressor Diagnostic, Main Drain Line Clog"
            value={formData.service}
            onChange={(e) => handleChange('service', e.target.value)}
            onBlur={() => handleBlur('service')}
            className={`${styles.formInput} ${errors.service ? styles.inputError : ''}`}
            disabled={submitting}
            autoFocus
          />
          {errors.service && <span className={styles.errorMessage}>{errors.service}</span>}
        </div>

        {/* Order Type & Priority Level */}
        <div className={styles.flexGap10}>
          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-type-select">
              Order Type
            </label>
            <select
              id="job-type-select"
              value={formData.type}
              onChange={(e) => handleChange('type', e.target.value as 'Scheduled' | 'Emergency' | 'WebRequest')}
              className={styles.formSelect}
              disabled={submitting}
            >
              <option value="Scheduled">Scheduled</option>
              <option value="Emergency">Emergency</option>
              <option value="WebRequest">Web Request</option>
            </select>
          </div>

          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-priority-select">
              Priority Level
            </label>
            <select
              id="job-priority-select"
              value={formData.priority}
              onChange={(e) => handleChange('priority', e.target.value as 'low' | 'medium' | 'high')}
              className={styles.formSelect}
              disabled={submitting}
            >
              <option value="low">Low Priority</option>
              <option value="medium">Medium Priority</option>
              <option value="high">High Priority</option>
            </select>
          </div>
        </div>

        {/* Technician Assignee & Status */}
        <div className={styles.flexGap10}>
          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-technician-select">
              Assigned Technician
            </label>
            <select
              id="job-technician-select"
              value={formData.assignedTechnicianId}
              onChange={(e) => handleChange('assignedTechnicianId', e.target.value)}
              onBlur={() => handleBlur('assignedTechnicianId')}
              className={`${styles.formSelect} ${errors.assignedTechnicianId ? styles.inputError : ''}`}
              disabled={submitting}
            >
              <option value="">Unassigned (Queue)</option>
              {technicians.map((tech) => (
                <option key={tech.id || ''} value={tech.id || ''}>
                  {tech.name} ({tech.specialty || 'General'})
                </option>
              ))}
            </select>
            {errors.assignedTechnicianId && (
              <span className={styles.errorMessage}>{errors.assignedTechnicianId}</span>
            )}
          </div>

          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-status-select">
              Execution Status
            </label>
            <select
              id="job-status-select"
              value={formData.status}
              onChange={(e) => handleChange('status', e.target.value as JobModalStatus)}
              onBlur={() => handleBlur('status')}
              className={styles.formSelect}
              disabled={submitting}
            >
              {(job
                ? (['Unassigned', 'Assigned', 'InProgress', 'Completed', 'Cancelled', 'Reopened'] as const)
                : (['Unassigned', 'Assigned'] as const)
              ).map((opt) => {
                if (!job) {
                  return (
                    <option key={opt} value={opt}>
                      {getStatusDisplayLabel(opt)}
                    </option>
                  );
                }
                const isCurrent =
                  normalizeJobStatus(opt) === normalizeJobStatus(job.status);
                const check = validateStatusTransition(job.status, opt, {
                  role: 'Admin',
                  reason: 'preview',
                  confirmed: true,
                  authorizedToReopen: true,
                  allowSameStatus: true,
                });
                return (
                  <option
                    key={opt}
                    value={opt}
                    disabled={!isCurrent && !check.valid}
                  >
                    {getStatusDisplayLabel(opt)}
                    {!isCurrent && !check.valid ? ' (Invalid transition)' : ''}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        {/* Schedule Date, Time Slot & Estimated Duration */}
        <div className={styles.flexGap10}>
          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-date-input">
              Scheduled Date
            </label>
            <input
              id="job-date-input"
              type="date"
              min={getTodayString()}
              value={formData.scheduledDate}
              onChange={(e) => handleChange('scheduledDate', e.target.value)}
              className={`${styles.formInput} ${pastDateTimeError && formData.scheduledDate < getTodayString() ? styles.inputError : ''}`}
              disabled={submitting}
            />
          </div>

          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-time-select">
              Requested Time Slot
            </label>
            <select
              id="job-time-select"
              value={formData.requestTime}
              onChange={(e) => handleChange('requestTime', e.target.value)}
              className={`${styles.formSelect} ${(pastDateTimeError && formData.scheduledDate === getTodayString()) || errors.requestTime ? styles.inputError : ''}`}
              disabled={submitting}
            >
              {(() => {
                const slotOptions = TIME_SLOTS.some((s) => s.value === formData.requestTime)
                  ? TIME_SLOTS
                  : formData.requestTime
                  ? [{ value: formData.requestTime, label: formData.requestTime }, ...TIME_SLOTS]
                  : TIME_SLOTS;
                return slotOptions.map((slot) => {
                  const isPast =
                    formData.scheduledDate === getTodayString() &&
                    isPastDateTime(formData.scheduledDate, slot.value);
                  return (
                    <option key={slot.value} value={slot.value} disabled={isPast}>
                      {slot.label} {isPast ? '(Past Time)' : ''}
                    </option>
                  );
                });
              })()}
            </select>
            {errors.requestTime && (
              <span className={styles.errorMessage}>{errors.requestTime}</span>
            )}
          </div>

          <div className={styles.formGroupFlex1}>
            <label className={styles.formLabel} htmlFor="job-duration-select">
              Estimated Duration
            </label>
            <select
              id="job-duration-select"
              value={formData.estimatedDuration}
              onChange={(e) => handleChange('estimatedDuration', e.target.value)}
              onBlur={() => handleBlur('estimatedDuration')}
              className={`${styles.formSelect} ${errors.estimatedDuration ? styles.inputError : ''}`}
              disabled={submitting}
            >
              <option value="1 hour">1 hour</option>
              <option value="2 hours">2 hours</option>
              <option value="3 hours">3 hours</option>
              <option value="4 hours">4 hours</option>
              <option value="Full Day">Full Day</option>
            </select>
            {errors.estimatedDuration && (
              <span className={styles.errorMessage}>{errors.estimatedDuration}</span>
            )}
          </div>
        </div>

        {/* Past Date/Time Validation Message */}
        {pastDateTimeError && (
          <div className={styles.pastWarningBox} role="alert">
            <AlertCircleIcon />
            <span>{pastDateTimeError}</span>
          </div>
        )}

        {/* Technician Overlap / Double-Booking Conflict Alert & Confirmation */}
        {conflictInfo.hasConflict && (
          <div className={styles.conflictWarningBox} role="alert">
            <div className={styles.conflictWarningHeader}>
              <WarningIcon />
              <span>Technician Double-Booking Conflict Detected</span>
            </div>
            <p className={styles.conflictWarningMessage}>{conflictInfo.message}</p>
            <div className={styles.conflictOverrideRow}>
              <label className={styles.conflictOverrideLabel}>
                <input
                  type="checkbox"
                  id="confirm-conflict-override"
                  className={styles.conflictOverrideCheckbox}
                  checked={confirmConflictOverride}
                  onChange={(e) => setConfirmConflictOverride(e.target.checked)}
                  disabled={submitting}
                />
                Confirm intentional double-booking override for this technician
              </label>
            </div>
          </div>
        )}

        {/* Confirmation & Reason for Terminal / Destructive / Reopen Status Transitions */}
        {needsStatusConfirmation && (
          <div className={styles.conflictWarningBox} role="alert">
            <div className={styles.conflictWarningHeader}>
              <WarningIcon />
              <span>
                Confirm Status Change to {getStatusDisplayLabel(formData.status)}
              </span>
            </div>
            <div className={styles.formGroup} style={{ marginTop: 8, marginBottom: 8 }}>
              <label className={styles.formLabel} htmlFor="job-status-reason-input">
                {requiresReasonForStatus ? 'Reason (Required) *' : 'Completion Notes (Optional)'}
              </label>
              <input
                id="job-status-reason-input"
                type="text"
                value={formData.statusReason || ''}
                onChange={(e) => handleChange('statusReason', e.target.value)}
                placeholder={
                  requiresReasonForStatus
                    ? `Provide a reason for changing status to ${getStatusDisplayLabel(formData.status)}`
                    : 'Optional completion notes'
                }
                className={styles.formInput}
                disabled={submitting}
              />
            </div>
            <div className={styles.conflictOverrideRow}>
              <label className={styles.conflictOverrideLabel}>
                <input
                  type="checkbox"
                  id="confirm-status-transition-checkbox"
                  className={styles.conflictOverrideCheckbox}
                  checked={confirmStatusTransition}
                  onChange={(e) => setConfirmStatusTransition(e.target.checked)}
                  disabled={submitting}
                />
                Confirm transitioning this job from {getStatusDisplayLabel(job?.status)} to{' '}
                {getStatusDisplayLabel(formData.status)}
              </label>
            </div>
          </div>
        )}

        {/* Job Notes / Special Instructions */}
        <div className={styles.formGroup}>
          <label className={styles.formLabel} htmlFor="job-notes-input">
            Job Notes / Special Instructions
          </label>
          <textarea
            id="job-notes-input"
            value={formData.notes}
            onChange={(e) => handleChange('notes', e.target.value)}
            placeholder="Check in at front desk, gate code is #1234, watch for pets, shut-off valve location..."
            className={styles.formTextArea}
            disabled={submitting}
          />
        </div>

        {/* Action Buttons */}
        <div className={`${styles.flexGap10} ${styles.marginTop16}`}>
          <button
            type="button"
            onClick={handleClose}
            className={styles.buttonOutlineLarge}
            disabled={submitting}
          >
            <CancelIcon /> Cancel
          </button>
          <button
            id="job-modal-submit-btn"
            type="submit"
            className={styles.buttonPrimaryLarge}
            disabled={isSubmitBlocked}
            title={
              pastDateTimeError
                ? pastDateTimeError
                : conflictInfo.hasConflict && !confirmConflictOverride
                ? 'Please resolve the scheduling conflict or confirm the double-booking override.'
                : undefined
            }
          >
            {submitting ? (
              <>
                <SpinnerIcon /> {job ? 'Saving Changes...' : 'Creating Job...'}
              </>
            ) : conflictInfo.hasConflict && !confirmConflictOverride ? (
              <>
                <WarningIcon /> Override Required to Save
              </>
            ) : (
              <>
                <CheckIcon /> {job ? 'Save Changes' : 'Create New Job'}
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
