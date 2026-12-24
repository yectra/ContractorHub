import React, { type Dispatch, type SetStateAction } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  OutlinedInput,
  Select,
  TextField,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import PhoneIcon from '@mui/icons-material/Phone';
import LocationOnIcon from '@mui/icons-material/LocationOn';
import AttachMoneyIcon from '@mui/icons-material/AttachMoney';
import SaveIcon from '@mui/icons-material/Save';
import DeleteIcon from '@mui/icons-material/Delete';
import type { Schema } from '../../../amplify/data/resource';
import { formatJobNumber } from '../../utils/formatters';
import { validateRequiredText } from '../../utils/validation';
import {
  getAllowedStatusActions,
  getStatusDisplayLabel,
  isTerminalJobStatus,
  normalizeJobStatus,
  validateStatusTransition,
  type ActorRole,
  type AllowedStatusAction,
  type CanonicalJobStatus,
} from '../../utils/jobStateMachine';
import JobStatusControls from '../common/JobStatusControls';
import ClientPaymentAction from '../common/ClientPaymentAction';
import { parseChecklistFromNotes } from '../../utils/checklistHelpers';
import {
  DispatcherWorkChecklistModule,
  JobCommentsFeed,
  JobMediaGallery,
  type DispatchChecklistItem,
  type JobComment,
  type JobPhoto,
} from './JobChecklistEditorModal';
import type { ConflictModalState, SelectedJobRelationsState } from '../../hooks/useDispatchScheduling';
import styles from '../../styles/UI/Dashboard.module.scss';

type ServiceRequestRecord = Schema['ServiceRequest']['type'];
type ScheduledJobRecord = Schema['ScheduledJob']['type'];
type TechnicianRecord = Schema['Technician']['type'];
type ClientRecord = Schema['Client']['type'];

const compactSelectLabelSx = {
  fontSize: '0.75rem',
  backgroundColor: '#ffffff',
  px: 0.5,
  borderRadius: '3px',
};

const compactSelectSx = {
  fontSize: '0.82rem',
  backgroundColor: '#ffffff',
  '& .MuiSelect-select': {
    py: '8px',
  },
};

export interface WorkOrderDetailsPanelProps {
  rightPanelOpen: boolean;
  setRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  clLoading: boolean;
  selectedRequest: string | null;
  selectedServiceReq: ServiceRequestRecord | null | undefined;
  rightPanelJob: ScheduledJobRecord | null | undefined;
  selectedClient: ClientRecord | null | undefined;
  scheduledJobs: ScheduledJobRecord[];
  technicians: TechnicianRecord[];
  role: ActorRole | null | undefined;
  isSaving: boolean;
  isUpdatingStatus: boolean;
  pendingTargetStatus: CanonicalJobStatus | null;
  statusError: string | null;
  setStatusError: Dispatch<SetStateAction<string | null>>;
  lastFailedStatusAction: { targetStatus: CanonicalJobStatus; reason?: string } | null;
  hasRemoteUpdateBanner: boolean;
  editService: string;
  setEditService: Dispatch<SetStateAction<string>>;
  editLocation: string;
  setEditLocation: Dispatch<SetStateAction<string>>;
  editPriority: 'high' | 'medium' | 'low';
  setEditPriority: Dispatch<SetStateAction<'high' | 'medium' | 'low'>>;
  editType: 'Emergency' | 'WebRequest' | 'Scheduled';
  setEditType: Dispatch<SetStateAction<'Emergency' | 'WebRequest' | 'Scheduled'>>;
  editTechnicianId: string;
  setEditTechnicianId: Dispatch<SetStateAction<string>>;
  editStatus: string;
  setEditStatus: Dispatch<SetStateAction<string>>;
  editNotes: string;
  setEditNotes: Dispatch<SetStateAction<string>>;
  editErrors: { service?: string; location?: string };
  setEditErrors: Dispatch<SetStateAction<{ service?: string; location?: string }>>;
  selectedJobRelations: SelectedJobRelationsState | null;
  isLoadingRelations: boolean;
  techFeedback: { comment?: string; photos?: JobPhoto[] } | null;
  getAvatarInitials: (name: string) => string;
  onSave: () => void;
  onDeleteClick: (id?: string) => void;
  onExecuteStatusTransition: (targetStatus: CanonicalJobStatus, reason?: string) => Promise<void>;
  onSelectStatusAction: (action: AllowedStatusAction) => void;
  onSetConfirmModalAction: Dispatch<SetStateAction<AllowedStatusAction | null>>;
  onSetConflictModalState: Dispatch<SetStateAction<ConflictModalState>>;
  onOpenChecklistModal: (
    jobId: string,
    jobNotes?: string | null,
    currentItems?: DispatchChecklistItem[]
  ) => void;
  onPreviewImage: (url: string) => void;
}

export const WorkOrderDetailsPanel: React.FC<WorkOrderDetailsPanelProps> = ({
  rightPanelOpen,
  setRightPanelOpen,
  clLoading,
  selectedRequest,
  selectedServiceReq,
  rightPanelJob,
  selectedClient,
  scheduledJobs,
  technicians,
  role,
  isSaving,
  isUpdatingStatus,
  pendingTargetStatus,
  statusError,
  setStatusError,
  lastFailedStatusAction,
  hasRemoteUpdateBanner,
  editService,
  setEditService,
  editLocation,
  setEditLocation,
  editPriority,
  setEditPriority,
  editType,
  setEditType,
  editTechnicianId,
  setEditTechnicianId,
  editStatus,
  setEditStatus,
  editNotes,
  setEditNotes,
  editErrors,
  setEditErrors,
  selectedJobRelations,
  isLoadingRelations,
  techFeedback,
  getAvatarInitials,
  onSave,
  onDeleteClick,
  onExecuteStatusTransition,
  onSelectStatusAction,
  onSetConfirmModalAction,
  onSetConflictModalState,
  onOpenChecklistModal,
  onPreviewImage,
}) => {
  return (
    <Box
      className={`${styles.dashboardSidePanel} ${styles.dashboardRightPanel} ${
        rightPanelOpen ? styles.dashboardRightPanelOpen : styles.dashboardRightPanelClosed
      }`}
    >
      {rightPanelOpen && (
        <Box
          key={selectedServiceReq?.id || selectedRequest || 'no-selection'}
          className={styles.dashboardRightPanelInner}
        >
          <Box className={styles.dashboardPanelHeader}>
            <Box className={`${styles.dashboardRowBetween} ${styles.dashboardRequestHeader}`}>
              <Typography variant="h6" className={styles.dashboardTitle}>
                Work Order Details
              </Typography>
              <IconButton
                size="small"
                onClick={() => setRightPanelOpen(false)}
                className={styles.dashboardCloseButton}
                aria-label="Close details panel"
              >
                <CloseIcon fontSize="small" />
              </IconButton>
            </Box>
            <Typography variant="caption" className={styles.dashboardCaption}>
              {formatJobNumber(selectedServiceReq || rightPanelJob || selectedRequest, scheduledJobs) ||
                'No request selected'}
            </Typography>
          </Box>

          <Box className={styles.dashboardDetailsContent}>
            {clLoading ? (
              <Box className={styles.dashboardLoadingBox}>
                <CircularProgress size={40} />
              </Box>
            ) : !selectedServiceReq ? (
              <Typography variant="body2" className={styles.dashboardEmptyText}>
                Select a service request to view details
              </Typography>
            ) : (
              <>
                <Box className={styles.dashboardDetailsSection}>
                  <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
                    Work Order Settings
                  </Typography>

                  <Box className={styles.dashboardFormStack}>
                    <TextField
                      label="Service Description"
                      required
                      value={editService}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditService(val);
                        if (editErrors.service) {
                          setEditErrors((prev) => ({
                            ...prev,
                            service: validateRequiredText(val, 'Service description', 3),
                          }));
                        }
                      }}
                      onBlur={() =>
                        setEditErrors((prev) => ({
                          ...prev,
                          service: validateRequiredText(editService, 'Service description', 3),
                        }))
                      }
                      error={Boolean(editErrors.service)}
                      helperText={editErrors.service}
                      fullWidth
                      size="small"
                      disabled={isSaving}
                      className={styles.dashboardCompactField}
                    />

                    <TextField
                      label="Location"
                      required
                      value={editLocation}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditLocation(val);
                        if (editErrors.location) {
                          setEditErrors((prev) => ({
                            ...prev,
                            location: validateRequiredText(val, 'Location', 2),
                          }));
                        }
                      }}
                      onBlur={() =>
                        setEditErrors((prev) => ({
                          ...prev,
                          location: validateRequiredText(editLocation, 'Location', 2),
                        }))
                      }
                      error={Boolean(editErrors.location)}
                      helperText={editErrors.location}
                      fullWidth
                      size="small"
                      disabled={isSaving}
                      className={styles.dashboardCompactField}
                    />

                    <Box className={styles.dashboardFormRow}>
                      <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Priority
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editPriority}
                          label="Priority"
                          input={<OutlinedInput label="Priority" notched />}
                          onChange={(e) =>
                            setEditPriority(e.target.value as 'high' | 'medium' | 'low')
                          }
                          disabled={isSaving}
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          <MenuItem value="low">Low</MenuItem>
                          <MenuItem value="medium">Medium</MenuItem>
                          <MenuItem value="high">High</MenuItem>
                        </Select>
                      </FormControl>

                      <FormControl fullWidth size="small">
                        <InputLabel
                          shrink
                          className={styles.dashboardCompactLabel}
                          sx={compactSelectLabelSx}
                        >
                          Request Type
                        </InputLabel>
                        <Select
                          displayEmpty
                          value={editType}
                          label="Request Type"
                          input={<OutlinedInput label="Request Type" notched />}
                          onChange={(e) =>
                            setEditType(
                              e.target.value as 'Emergency' | 'WebRequest' | 'Scheduled'
                            )
                          }
                          disabled={isSaving}
                          className={styles.dashboardCompactSelect}
                          sx={compactSelectSx}
                        >
                          <MenuItem value="Emergency">Emergency</MenuItem>
                          <MenuItem value="WebRequest">Web Request</MenuItem>
                          <MenuItem value="Scheduled">Scheduled</MenuItem>
                        </Select>
                      </FormControl>
                    </Box>

                    {hasRemoteUpdateBanner && (
                      <Alert
                        severity="warning"
                        sx={{ mb: 1.5 }}
                        action={
                          <Button
                            color="inherit"
                            size="small"
                            onClick={() =>
                              onSetConflictModalState({
                                open: true,
                                latestJob: {
                                  id: rightPanelJob?.id || selectedServiceReq.id!,
                                  status: rightPanelJob?.status || selectedServiceReq.status,
                                  notes: selectedServiceReq.notes,
                                  service: selectedServiceReq.service,
                                  location: selectedServiceReq.location,
                                  updatedAt:
                                    rightPanelJob?.updatedAt || selectedServiceReq.updatedAt,
                                },
                                message:
                                  'This work order was updated remotely while you have unsaved edits.',
                              })
                            }
                          >
                            Review Changes
                          </Button>
                        }
                      >
                        Updated remotely while editing — unsaved changes preserved.
                      </Alert>
                    )}

                    <JobStatusControls
                      confirmedStatus={
                        rightPanelJob?.status || selectedServiceReq.status || 'Unassigned'
                      }
                      role={role ?? 'Admin'}
                      isUpdating={isUpdatingStatus || isSaving}
                      pendingTargetStatus={pendingTargetStatus}
                      errorMessage={statusError}
                      onRetry={
                        lastFailedStatusAction
                          ? () =>
                              void onExecuteStatusTransition(
                                lastFailedStatusAction.targetStatus,
                                lastFailedStatusAction.reason
                              )
                          : undefined
                      }
                      onDismissError={() => setStatusError(null)}
                      onSelectTransition={onSelectStatusAction}
                      includeUnassign={Boolean(rightPanelJob)}
                      compact
                    />

                    <FormControl fullWidth size="small">
                      <InputLabel
                        shrink
                        className={styles.dashboardCompactLabel}
                        sx={compactSelectLabelSx}
                      >
                        Assigned Technician
                      </InputLabel>
                      <Select
                        displayEmpty
                        value={editTechnicianId}
                        label="Assigned Technician"
                        input={<OutlinedInput label="Assigned Technician" notched />}
                        onChange={(e) => {
                          const nextTech = e.target.value as string;
                          setEditTechnicianId(nextTech);
                          if (!nextTech && normalizeJobStatus(editStatus) === 'Scheduled') {
                            setEditStatus('Unassigned');
                          } else if (nextTech && editStatus === 'Unassigned') {
                            setEditStatus('Assigned');
                          }
                        }}
                        disabled={
                          isSaving ||
                          isUpdatingStatus ||
                          isTerminalJobStatus(
                            rightPanelJob?.status || selectedServiceReq.status || 'Unassigned'
                          )
                        }
                        className={styles.dashboardCompactSelect}
                        sx={compactSelectSx}
                      >
                        <MenuItem value="">Unassigned (Queue)</MenuItem>
                        {technicians.map((tech) => (
                          <MenuItem key={tech.id || ''} value={tech.id || ''}>
                            {tech.name} ({tech.specialty || 'General'})
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>

                    <FormControl fullWidth size="small">
                      <InputLabel
                        shrink
                        className={styles.dashboardCompactLabel}
                        sx={compactSelectLabelSx}
                      >
                        Status
                      </InputLabel>
                      <Select
                        displayEmpty
                        value={editStatus}
                        label="Status"
                        input={<OutlinedInput label="Status" notched />}
                        onChange={(e) => {
                          const nextVal = e.target.value as string;
                          const confirmedStatus =
                            rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
                          const check = validateStatusTransition(confirmedStatus, nextVal, {
                            role: role ?? 'Admin',
                            confirmed: false,
                            authorizedToReopen: true,
                            allowSameStatus: true,
                          });
                          if (
                            !check.valid &&
                            (check.code === 'CONFIRMATION_REQUIRED' ||
                              check.code === 'REASON_REQUIRED')
                          ) {
                            const action = getAllowedStatusActions(
                              confirmedStatus,
                              role ?? 'Admin',
                              { includeUnassign: true }
                            ).find((a) => a.targetStatus === normalizeJobStatus(nextVal));
                            if (action) {
                              onSetConfirmModalAction(action);
                              return;
                            }
                          }
                          setEditStatus(nextVal);
                        }}
                        disabled={isSaving || isUpdatingStatus}
                        className={styles.dashboardCompactSelect}
                        sx={compactSelectSx}
                      >
                        {(
                          [
                            'Unassigned',
                            'Assigned',
                            'InProgress',
                            'Completed',
                            'Cancelled',
                            'Reopened',
                          ] as const
                        ).map((opt) => {
                          const confirmedStatus =
                            rightPanelJob?.status || selectedServiceReq.status || 'Unassigned';
                          const isCurrent =
                            normalizeJobStatus(opt) === normalizeJobStatus(confirmedStatus);
                          const check = validateStatusTransition(confirmedStatus, opt, {
                            role: role ?? 'Admin',
                            reason: 'preview',
                            confirmed: true,
                            authorizedToReopen: true,
                            allowSameStatus: true,
                          });
                          return (
                            <MenuItem key={opt} value={opt} disabled={!isCurrent && !check.valid}>
                              {getStatusDisplayLabel(opt)}
                              {role === 'Admin' && opt === 'InProgress' && !isCurrent && check.valid
                                ? ' (Override)'
                                : !isCurrent && !check.valid
                                ? ' (Unavailable)'
                                : ''}
                            </MenuItem>
                          );
                        })}
                      </Select>
                    </FormControl>

                    <TextField
                      label="Internal Notes"
                      value={editNotes}
                      onChange={(e) => setEditNotes(e.target.value)}
                      fullWidth
                      multiline
                      rows={2}
                      size="small"
                      disabled={isSaving}
                      className={styles.dashboardCompactField}
                    />
                  </Box>
                </Box>

                <Divider className={styles.dashboardDividerLg} />

                {selectedClient ? (
                  <>
                    <Box className={styles.dashboardContactSection}>
                      <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
                        Contact Information
                      </Typography>
                      <Box className={styles.dashboardContactRow}>
                        <Avatar className={styles.dashboardClientAvatar}>
                          {getAvatarInitials(selectedClient.name || 'C')}
                        </Avatar>
                        <Box>
                          <Typography variant="body1" className={styles.dashboardClientName}>
                            {selectedClient.name}
                          </Typography>
                          <Chip label="Client" size="small" className={styles.dashboardClientChip} />
                        </Box>
                      </Box>
                      <Divider className={styles.dashboardContactDivider} />
                      <Box className={styles.dashboardContactRow}>
                        <PhoneIcon className={styles.dashboardContactIcon} />
                        <Typography variant="body2" className={styles.dashboardContactText}>
                          {selectedClient.phone || 'N/A'}
                        </Typography>
                      </Box>
                      <Box
                        className={`${styles.dashboardContactRow} ${styles.dashboardContactRowStart}`}
                      >
                        <LocationOnIcon
                          className={`${styles.dashboardContactIcon} ${styles.dashboardContactIconStart}`}
                        />
                        <Typography
                          variant="body2"
                          className={`${styles.dashboardContactText} ${styles.dashboardContactTextFlex}`}
                        >
                          {selectedClient.address || 'N/A'}
                        </Typography>
                      </Box>
                    </Box>

                    <Box className={styles.dashboardContactSection}>
                      <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
                        Account Status
                      </Typography>
                      <Card
                        className={
                          selectedClient.outstandingBalance
                            ? styles.dashboardBalanceCardDue
                            : styles.dashboardBalanceCardClear
                        }
                      >
                        <CardContent className={styles.dashboardBalanceContent}>
                          <Box className={styles.dashboardRowBetween}>
                            <Box className={styles.dashboardContactRow}>
                              <AttachMoneyIcon
                                className={`${styles.dashboardBalanceIcon} ${
                                  selectedClient.outstandingBalance
                                    ? styles.dashboardBalanceIconDue
                                    : styles.dashboardBalanceIconClear
                                }`}
                              />
                              <Typography variant="body2" className={styles.dashboardBalanceLabel}>
                                Outstanding Balance
                              </Typography>
                            </Box>
                            <Typography
                              variant="h6"
                              className={`${styles.dashboardBalanceValue} ${
                                selectedClient.outstandingBalance
                                  ? styles.dashboardBalanceValueDue
                                  : styles.dashboardBalanceValueClear
                              }`}
                            >
                              ${selectedClient.outstandingBalance || 0}
                            </Typography>
                          </Box>
                        </CardContent>
                      </Card>
                    </Box>

                    {selectedClient.preferenceNotes && (
                      <Box className={styles.dashboardPreferenceSection}>
                        <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
                          Customer Preferences
                        </Typography>
                        <Card className={styles.dashboardPreferenceCard}>
                          <CardContent className={styles.dashboardBalanceContent}>
                            <Typography variant="body2" className={styles.dashboardPreferenceCopy}>
                              {selectedClient.preferenceNotes}
                            </Typography>
                          </CardContent>
                        </Card>
                      </Box>
                    )}

                    <Divider className={styles.dashboardDividerLg} />
                  </>
                ) : (
                  <Box className={styles.dashboardWarningBox}>
                    <Alert severity="warning" className={styles.dashboardWarningAlert}>
                      No associated client profile found for "{selectedServiceReq.client}".
                    </Alert>
                  </Box>
                )}

                {(() => {
                  const activeChecklistItems =
                    selectedJobRelations !== null
                      ? selectedJobRelations.checklistItems
                      : rightPanelJob?.notes || selectedServiceReq?.notes
                      ? parseChecklistFromNotes(
                          rightPanelJob?.notes || selectedServiceReq?.notes,
                          rightPanelJob?.id || selectedServiceReq?.id
                        )
                      : [];

                  const activeComments: JobComment[] = [
                    ...(selectedJobRelations?.comments || []),
                  ];
                  if (
                    techFeedback?.comment &&
                    !activeComments.some((c) => c.text === techFeedback.comment)
                  ) {
                    activeComments.unshift({
                      id: 'tech-note-1',
                      text: techFeedback.comment,
                      author: 'Technician',
                      createdAt: '',
                    });
                  }

                  const activePhotos: JobPhoto[] = [
                    ...(selectedJobRelations?.technicianPhotos || []),
                  ];
                  if (techFeedback?.photos && techFeedback.photos.length > 0) {
                    techFeedback.photos.forEach((p) => {
                      if (!activePhotos.some((existing) => existing.url === p.url)) {
                        activePhotos.push(p);
                      }
                    });
                  }

                  return (
                    <>
                      <DispatcherWorkChecklistModule
                        items={activeChecklistItems}
                        isLoading={isLoadingRelations}
                        onManageClick={() =>
                          onOpenChecklistModal(
                            rightPanelJob?.id || selectedServiceReq?.id || selectedRequest || '',
                            rightPanelJob?.notes || selectedServiceReq?.notes,
                            activeChecklistItems
                          )
                        }
                      />

                      <Divider className={styles.dashboardDividerLg} />

                      <JobCommentsFeed comments={activeComments} isLoading={isLoadingRelations} />

                      <JobMediaGallery
                        photos={activePhotos}
                        isLoading={isLoadingRelations}
                        onPhotoClick={onPreviewImage}
                      />

                      <Divider className={styles.dashboardDividerLg} />
                    </>
                  );
                })()}

                {selectedServiceReq && (
                  <>
                    <ClientPaymentAction
                      jobId={rightPanelJob?.id || selectedServiceReq.id || ''}
                      jobLabel={
                        formatJobNumber(selectedServiceReq || rightPanelJob || selectedRequest, scheduledJobs) ||
                        selectedServiceReq.service
                      }
                      jobStatus={rightPanelJob?.status || selectedServiceReq.status}
                      clientName={selectedClient?.name || selectedServiceReq.client}
                      clientEmail={selectedClient?.email}
                      defaultAmountCents={
                        rightPanelJob?.clientPaymentAmountCents ??
                        selectedServiceReq.clientPaymentAmountCents
                      }
                      defaultCurrency={
                        rightPanelJob?.clientPaymentCurrency ??
                        selectedServiceReq.clientPaymentCurrency
                      }
                      paymentStatus={
                        rightPanelJob?.clientPaymentStatus ??
                        selectedServiceReq.clientPaymentStatus
                      }
                      paymentLinkUrl={
                        rightPanelJob?.stripePaymentLinkUrl ??
                        selectedServiceReq.stripePaymentLinkUrl
                      }
                      paidAt={
                        rightPanelJob?.clientPaidAt ??
                        selectedServiceReq.clientPaidAt
                      }
                      isAdmin={role === 'Admin'}
                    />
                    <Divider className={styles.dashboardDividerLg} />
                  </>
                )}

                <Box className={styles.dashboardRoutePreview}>
                  <Typography variant="subtitle2" className={styles.dashboardSectionTitle}>
                    Route Preview
                  </Typography>
                  <Box className={styles.dashboardMapPreview}>
                    <Typography variant="body2" className={styles.dashboardMapCopy}>
                      Map Preview
                    </Typography>
                  </Box>
                </Box>

                <Box className={styles.dashboardActions}>
                  <Button
                    variant="contained"
                    onClick={onSave}
                    disabled={isSaving}
                    startIcon={
                      isSaving ? <CircularProgress size={16} color="inherit" /> : <SaveIcon />
                    }
                    fullWidth
                    className={styles.dashboardPrimaryButton}
                  >
                    {isSaving ? 'Saving...' : 'Save Work Order'}
                  </Button>

                  <Button
                    id="delete-work-order-btn"
                    variant="outlined"
                    color="error"
                    onClick={() => onDeleteClick()}
                    disabled={isSaving}
                    startIcon={<DeleteIcon />}
                    fullWidth
                    className={`${styles.dashboardPrimaryButton} ${styles.dashboardDangerButton}`}
                  >
                    Delete Work Order
                  </Button>
                </Box>
              </>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
};
