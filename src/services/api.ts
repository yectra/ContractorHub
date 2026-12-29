/* eslint-disable @typescript-eslint/no-explicit-any */
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../../amplify/data/resource';
import {
  outputs,
  isAmplifyDataConfigured,
  ensureAmplifyConfigured,
} from '../amplify-config';
import { formatJobNumber, generateUniqueJobNumber, getCanonicalJobId } from '../utils/formatters';
import {
  validateRequiredText,
  validateEmail,
  validatePhone,
  validateNumericField,
  validateEstimatedDuration,
  CHECKLIST_STEP_MAX_LENGTH,
  stripInvisibleChars,
} from '../utils/validation';
import {
  parseNotesObject,
  extractChecklistFromNotes,
  resolveRequestTimeForGridHour,
} from '../utils/jobHelpers';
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
} from '../utils/jobStateMachine';
import {
  transitionJobStatus as runTransitionController,
  updateJobDetailsWithLock as runUpdateWithLockController,
  type JobPersistenceAdapter,
} from './jobController';
export { parseNotesObject, extractChecklistFromNotes };

// Detect if Amplify is configured with a backend
export const isAmplifyConfigured = isAmplifyDataConfigured;

const introspectionModels = outputs?.data?.model_introspection?.models ?? {};
const introspectionEnums = outputs?.data?.model_introspection?.enums ?? {};
const introspectionMutations = outputs?.data?.model_introspection?.mutations ?? {};

export const schemaCapabilities = {
  scheduledJobHasVersion: Boolean(introspectionModels?.ScheduledJob?.fields?.version),
  serviceRequestHasVersion: Boolean(introspectionModels?.ServiceRequest?.fields?.version),
  serviceRequestSupportsCancelled: Boolean(
    Array.isArray(introspectionEnums?.ServiceRequestStatus?.values) &&
      introspectionEnums.ServiceRequestStatus.values.includes('Cancelled')
  ),
  serviceRequestSupportsReopened: Boolean(
    Array.isArray(introspectionEnums?.ServiceRequestStatus?.values) &&
      introspectionEnums.ServiceRequestStatus.values.includes('Reopened')
  ),
  scheduledJobSupportsReopened: Boolean(
    Array.isArray(introspectionEnums?.ScheduledJobStatus?.values) &&
      introspectionEnums.ScheduledJobStatus.values.includes('Reopened')
  ),
  hasLifecycleMutations: Boolean(
    introspectionMutations?.transitionJobStatus ||
      (outputs as any)?.data?.model_introspection?.nonModels?.TransitionJobStatusReturnType
  ),
  hasUserProfile: Boolean(introspectionModels?.UserProfile),
  hasOrganization: Boolean(introspectionModels?.Organization),
  hasTenantFields: Boolean(introspectionModels?.Client?.fields?.organizationId),
  hasTenantOnboardingMutations: Boolean(
    introspectionMutations?.bootstrapOrganization ||
      introspectionMutations?.inviteOrganizationUser
  ),
  userProfileHasCognitoSub: Boolean(introspectionModels?.UserProfile?.fields?.cognitoSub),
  hasJobChecklistItem: Boolean(introspectionModels?.JobChecklistItem),
  hasJobAttachment: Boolean(introspectionModels?.JobAttachment),
  hasJobComment: Boolean(introspectionModels?.JobComment),
  hasServiceHistory: Boolean(introspectionModels?.ServiceHistory),
  technicianHasDeviceFields: Boolean(introspectionModels?.Technician?.fields?.devicePushToken),
  clientHasGpsCoordinates: Boolean(introspectionModels?.Client?.fields?.gpsCoordinates),
  serviceRequestHasClientId: Boolean(introspectionModels?.ServiceRequest?.fields?.clientId),
  scheduledJobHasClientId: Boolean(introspectionModels?.ScheduledJob?.fields?.clientId),
  serviceRequestHasJobNumber: Boolean(introspectionModels?.ServiceRequest?.fields?.jobNumber),
  scheduledJobHasJobNumber: Boolean(introspectionModels?.ScheduledJob?.fields?.jobNumber),
  serviceRequestHasScheduledDate: Boolean(introspectionModels?.ServiceRequest?.fields?.scheduledDate),
  serviceRequestHasAssignedTechnicianOwner: Boolean(
    introspectionModels?.ServiceRequest?.fields?.assignedTechnicianOwner
  ),
  scheduledJobHasTechnicianOwner: Boolean(
    introspectionModels?.ScheduledJob?.fields?.technicianOwner
  ),
  serviceHistoryHasJobLinks: Boolean(introspectionModels?.ServiceHistory?.fields?.scheduledJobId),
  hasClientPaymentFields: Boolean(
    introspectionModels?.ScheduledJob?.fields?.clientPaymentStatus ||
      introspectionModels?.ServiceRequest?.fields?.clientPaymentStatus
  ),
  hasSendClientPaymentLinkMutation: Boolean(
    introspectionMutations?.sendClientPaymentLink
  ),
};

// Track client-side monotonic versions when backend schema hasn't deployed `version` yet
const fallbackVersionMap = new Map<string, { version: number; updatedAt: string | null }>();

function resolveEffectiveVersion(record: any): number {
  if (!record) return 1;
  if (typeof record.version === 'number') return record.version;
  const cached = fallbackVersionMap.get(record.id);
  if (cached && cached.updatedAt === (record.updatedAt ?? null)) {
    return cached.version;
  }
  if (cached && record.updatedAt && cached.updatedAt !== record.updatedAt) {
    const bumped = cached.version + 1;
    fallbackVersionMap.set(record.id, { version: bumped, updatedAt: record.updatedAt });
    return bumped;
  }
  return 1;
}

function recordVersionBump(id: string, version: number, updatedAt: string | null) {
  fallbackVersionMap.set(id, { version, updatedAt });
}

function broadcastJobSync(detail?: Record<string, unknown>) {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('job-lifecycle-sync', { detail }));
  }
}

export interface ActiveTenantContext {
  organizationId: string | null;
  userSub: string | null;
  role: ActorRole | null;
}

const activeTenantContext: ActiveTenantContext = {
  organizationId: null,
  userSub: null,
  role: null,
};

export function setActiveTenantContext(next: Partial<ActiveTenantContext>): void {
  if ('organizationId' in next) {
    activeTenantContext.organizationId =
      typeof next.organizationId === 'string' && next.organizationId.trim()
        ? next.organizationId.trim()
        : null;
  }
  if ('userSub' in next) {
    activeTenantContext.userSub =
      typeof next.userSub === 'string' && next.userSub.trim() ? next.userSub.trim() : null;
  }
  if ('role' in next) {
    activeTenantContext.role = next.role ?? null;
  }
}

export function clearActiveTenantContext(): void {
  activeTenantContext.organizationId = null;
  activeTenantContext.userSub = null;
  activeTenantContext.role = null;
}

export function getActiveTenantContext(): ActiveTenantContext {
  return { ...activeTenantContext };
}

function resolveTenantContext(override?: Partial<ActiveTenantContext>): ActiveTenantContext {
  return {
    organizationId:
      override?.organizationId !== undefined
        ? override.organizationId
        : activeTenantContext.organizationId,
    userSub: override?.userSub !== undefined ? override.userSub : activeTenantContext.userSub,
    role: override?.role !== undefined ? override.role : activeTenantContext.role,
  };
}

function tenantStorageKey(baseKey: string, orgIdOverride?: string | null): string {
  const orgId =
    orgIdOverride !== undefined ? orgIdOverride : activeTenantContext.organizationId;
  return orgId ? `org_${orgId}_${baseKey}` : baseKey;
}

function buildTenantGroupFields(orgId?: string | null): Record<string, string> {
  const resolvedOrgId = orgId ?? activeTenantContext.organizationId;
  if (!resolvedOrgId) return {};
  return {
    organizationId: resolvedOrgId,
    orgAdminGroup: `org:${resolvedOrgId}:admin`,
    orgTechGroup: `org:${resolvedOrgId}:tech`,
  };
}

function sanitizeOptionalContactFields<T extends Record<string, any>>(
  payload: T,
  mode: 'create' | 'update'
): T {
  const next: Record<string, any> = { ...payload };
  for (const field of ['email', 'phone'] as const) {
    if (field in next && typeof next[field] === 'string') {
      const trimmed = next[field].trim();
      if (!trimmed) {
        if (mode === 'create') {
          delete next[field];
        } else {
          next[field] = null;
        }
      } else {
        next[field] = trimmed;
      }
    }
  }
  return next as T;
}

function applyTenantFieldsForCreate<T extends Record<string, any>>(payload: T): T {
  const next: Record<string, any> = { ...payload };
  const tenantFields = buildTenantGroupFields(next.organizationId);
  if (schemaCapabilities.hasTenantFields) {
    if (!next.organizationId && tenantFields.organizationId) {
      next.organizationId = tenantFields.organizationId;
    }
    if (!next.orgAdminGroup && tenantFields.orgAdminGroup) {
      next.orgAdminGroup = tenantFields.orgAdminGroup;
    }
    if (!next.orgTechGroup && tenantFields.orgTechGroup) {
      next.orgTechGroup = tenantFields.orgTechGroup;
    }
    if (isAmplifyConfigured && !next.organizationId) {
      throw new Error(
        'Organization session is not active yet. Please refresh the page or complete organization setup.'
      );
    }
  } else {
    delete next.organizationId;
    delete next.orgAdminGroup;
    delete next.orgTechGroup;
  }
  return next as T;
}

function filterItemsByTenant<T extends { organizationId?: string | null }>(
  items: T[],
  tenant: ActiveTenantContext
): T[] {
  if (!tenant.organizationId) return items;
  return items.filter(
    (item) => !item.organizationId || item.organizationId === tenant.organizationId
  );
}

const SR_SCHEDULED_DATE_MAP_KEY = 'sr_scheduled_date_map';

function readStoredSrScheduledDateMap(): Record<string, string> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(tenantStorageKey(SR_SCHEDULED_DATE_MAP_KEY));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function getStoredSrScheduledDate(id?: string | null): string | undefined {
  if (!id) return undefined;
  const val = readStoredSrScheduledDateMap()[id];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function setStoredSrScheduledDate(id: string, scheduledDate?: string | null) {
  if (!id || typeof localStorage === 'undefined') return;
  try {
    const map = readStoredSrScheduledDateMap();
    const clean = typeof scheduledDate === 'string' ? scheduledDate.trim() : '';
    if (clean) {
      map[id] = clean;
    } else {
      delete map[id];
    }
    localStorage.setItem(tenantStorageKey(SR_SCHEDULED_DATE_MAP_KEY), JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

function deleteStoredSrScheduledDate(id: string) {
  if (!id || typeof localStorage === 'undefined') return;
  try {
    const map = readStoredSrScheduledDateMap();
    if (id in map) {
      delete map[id];
      localStorage.setItem(tenantStorageKey(SR_SCHEDULED_DATE_MAP_KEY), JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

function hydrateServiceRequestSchedule<T extends { id?: string | null; scheduledDate?: string | null }>(
  record: T
): T {
  if (!record || !record.id) return record;
  if (typeof record.scheduledDate === 'string' && record.scheduledDate.trim()) {
    return record;
  }
  const storedDate = getStoredSrScheduledDate(record.id);
  return storedDate ? { ...record, scheduledDate: storedDate } : record;
}

export { ensureAmplifyConfigured };

let cachedClient: ReturnType<typeof generateClient<Schema>> | null = null;

/**
 * Lazy getter for Amplify Data client: initializes only after Amplify is configured
 */
export function getClient(): ReturnType<typeof generateClient<Schema>> {
  if (!cachedClient) {
    ensureAmplifyConfigured();
    cachedClient = generateClient<Schema>();
  }
  return cachedClient;
}

/**
 * Backward-compatible client proxy so existing `client.models...` calls continue
 * working seamlessly without evaluating `generateClient()` at module load time.
 */
export const client = new Proxy({} as ReturnType<typeof generateClient<Schema>>, {
  get(_target, prop) {
    const instance = getClient();
    const val = (instance as any)[prop];
    if (typeof val === 'function') {
      return val.bind(instance);
    }
    return val;
  },
});

/**
 * LOCAL STORAGE MOCK DATABASE (DEMO MODE FALLBACK)
 */
const MOCK_SERVICE_REQUESTS = [
  {
    id: 'SR-1001',
    type: 'Emergency' as const,
    priority: 'high' as const,
    client: 'Acme Corp',
    service: 'Main Water Line Leak',
    location: '123 Main St, Metro City',
    requestTime: '08:00 AM',
    estimatedDuration: '2 hours',
    status: 'Unassigned' as const,
    notes: 'Shut off valve is on the street level.',
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'SR-1002',
    type: 'WebRequest' as const,
    priority: 'medium' as const,
    client: 'Baker Industries',
    service: 'AC Compressor Making Noise',
    location: '456 Industrial Pkwy',
    requestTime: '10:30 AM',
    estimatedDuration: '3 hours',
    status: 'Unassigned' as const,
    notes: 'Contact facility manager Bill on arrival.',
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'SR-1003',
    type: 'Scheduled' as const,
    priority: 'low' as const,
    client: 'Charlie Brown Residence',
    service: 'Electrical Outlet Install',
    location: '789 Pine Ave',
    requestTime: '01:00 PM',
    estimatedDuration: '1 hour',
    status: 'Unassigned' as const,
    notes: 'Client has friendly Golden Retriever.',
    version: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
];

const MOCK_TECHNICIANS = [
  {
    id: 'tech-1',
    name: 'David Miller',
    specialty: 'Plumbing' as const,
    email: 'david@saas.com',
    phone: '555-1212',
    avatar: 'DM',
    color: '#2196f3',
    isAvailable: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'tech-2',
    name: 'Sarah Connor',
    specialty: 'HVAC' as const,
    email: 'sarah@saas.com',
    phone: '555-3434',
    avatar: 'SC',
    color: '#4caf50',
    isAvailable: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'tech-3',
    name: 'Marcus Aurelius',
    specialty: 'Electrical' as const,
    email: 'marcus@saas.com',
    phone: '555-5656',
    avatar: 'MA',
    color: '#ff9800',
    isAvailable: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
];

const MOCK_CLIENTS = [
  {
    id: 'c-1',
    name: 'Acme Corp',
    email: 'billing@acme.com',
    phone: '555-0100',
    address: '123 Main St, Metro City',
    outstandingBalance: '150.00',
    notes: 'VIP Business client.',
    preferenceNotes: 'Needs invoices emailed immediately upon completion.',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'c-2',
    name: 'Baker Industries',
    email: 'facilities@baker.com',
    phone: '555-0200',
    address: '456 Industrial Pkwy',
    outstandingBalance: '450.00',
    notes: 'Industrial plant.',
    preferenceNotes: 'Hard hat and safety glasses required on site.',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  },
  {
    id: 'c-3',
    name: 'Charlie Brown Residence',
    email: 'charlie@gmail.com',
    phone: '555-0300',
    address: '789 Pine Ave',
    outstandingBalance: '0.00',
    notes: 'Residential client.',
    preferenceNotes: 'Please ring back doorbell first.',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
];

// LocalStorage helpers (automatically namespaced by active organizationId)
const getLocal = <T>(key: string, defaults: T): T => {
  const scopedKey = tenantStorageKey(key);
  const data = localStorage.getItem(scopedKey);
  if (!data) {
    localStorage.setItem(scopedKey, JSON.stringify(defaults));
    return defaults;
  }
  return JSON.parse(data);
};

const setLocal = <T>(key: string, val: T) => {
  localStorage.setItem(tenantStorageKey(key), JSON.stringify(val));
};

// Subscriber pub-sub for demo mode
type SubscriberCallback = (data: any) => void;
const pubsub: { [model: string]: SubscriberCallback[] } = {
  ServiceRequest: [],
  Technician: [],
  ScheduledJob: [],
  Client: [],
  UserProfile: [],
  ServiceHistory: [],
};

const notify = (model: string, data: any) => {
  if (pubsub[model]) {
    pubsub[model].forEach(cb => cb(data));
  }
};

// Cross-tab and window storage synchronization
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (!e.newValue) return;
    try {
      const parsed = JSON.parse(e.newValue);
      if (e.key === 'mock_service_requests') {
        notify('ServiceRequest', parsed);
      } else if (e.key === 'mock_scheduled_jobs') {
        notify('ScheduledJob', parsed);
      } else if (e.key === 'mock_technicians') {
        notify('Technician', parsed);
      } else if (e.key === 'mock_clients') {
        notify('Client', parsed);
      }
    } catch {
      // Ignore malformed storage updates
    }
  });
}

const subscribeMock = (model: string, callback: SubscriberCallback, initialData: any) => {
  pubsub[model].push(callback);
  // Send initial data immediately
  setTimeout(() => callback(initialData), 0);
  
  return {
    unsubscribe() {
      pubsub[model] = pubsub[model].filter(cb => cb !== callback);
    }
  };
};

/**
 * Populates and normalizes related relations (technicianPhotos, comments, checklistItems)
 * on a job or service request object, guaranteeing safe array access and falling back
 * to notes JSON parsing or browser localStorage caches.
 */
export function populateJobRelations(job: any, serviceRequest?: any): any {
  if (!job && !serviceRequest) return null;
  const base = job || serviceRequest;
  const secondary = job ? serviceRequest : null;

  // Initialize relations
  let technicianPhotos: any[] = Array.isArray(base.technicianPhotos)
    ? [...base.technicianPhotos]
    : Array.isArray(base.photos)
    ? [...base.photos]
    : [];

  let comments: any[] = Array.isArray(base.comments)
    ? [...base.comments]
    : [];

  let checklistItems: any[] = Array.isArray(base.checklistItems)
    ? [...base.checklistItems]
    : Array.isArray(base.checklist)
    ? [...base.checklist]
    : [];

  // 1. Check notes on both base and secondary objects
  const notesCandidates = [base.notes, secondary?.notes].filter(Boolean);
  for (const notesStr of notesCandidates) {
    if (typeof notesStr !== 'string') continue;
    if (notesStr.startsWith('CHECKLIST:')) {
      try {
        const parsed = JSON.parse(notesStr.replace('CHECKLIST:', ''));
        if (Array.isArray(parsed) && checklistItems.length === 0) {
          checklistItems = parsed;
        }
      } catch {
        // ignore
      }
    } else {
      try {
        const parsed = JSON.parse(notesStr);
        if (parsed && typeof parsed === 'object') {
          if (checklistItems.length === 0) {
            if (Array.isArray(parsed.checklistItems)) checklistItems = parsed.checklistItems;
            else if (Array.isArray(parsed.checklist)) checklistItems = parsed.checklist;
          }
          if (technicianPhotos.length === 0) {
            if (Array.isArray(parsed.technicianPhotos)) technicianPhotos = parsed.technicianPhotos;
            else if (Array.isArray(parsed.photos)) technicianPhotos = parsed.photos;
          }
          if (comments.length === 0) {
            if (Array.isArray(parsed.comments)) {
              comments = parsed.comments;
            } else if (typeof parsed.comment === 'string' && parsed.comment.trim()) {
              comments = [
                {
                  id: 'c-1',
                  text: parsed.comment.trim(),
                  author: 'Technician',
                  createdAt: base.updatedAt || new Date().toISOString(),
                },
              ];
            }
          }
        }
      } catch {
        // Plain text note fallback for comments
        if (!notesStr.startsWith('CHECKLIST:') && comments.length === 0 && notesStr.trim()) {
          comments = [
            {
              id: 'c-note',
              text: notesStr.trim(),
              author: 'Technician',
              createdAt: base.updatedAt || new Date().toISOString(),
            },
          ];
        }
      }
    }
  }

  // 2. Check localStorage caches for technician-uploaded data
  if (typeof window !== 'undefined') {
    const candidateIds = [
      base.id,
      base.serviceRequestId,
      secondary?.id,
      secondary?.serviceRequestId,
    ].filter(Boolean) as string[];

    for (const jId of candidateIds) {
      try {
        if (checklistItems.length === 0) {
          const cached = localStorage.getItem(tenantStorageKey(`checklist_job_${jId}`));
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) checklistItems = parsed;
          }
        }
        if (technicianPhotos.length === 0) {
          const cached = localStorage.getItem(tenantStorageKey(`photos_job_${jId}`));
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) technicianPhotos = parsed;
          }
        }
        if (comments.length === 0) {
          const cachedComments = localStorage.getItem(tenantStorageKey(`comments_job_${jId}`));
          if (cachedComments) {
            const parsed = JSON.parse(cachedComments);
            if (Array.isArray(parsed)) comments = parsed;
          } else {
            const cachedComment = localStorage.getItem(tenantStorageKey(`comment_job_${jId}`));
            if (cachedComment && cachedComment.trim()) {
              comments = [
                {
                  id: `c-${jId}`,
                  text: cachedComment.trim(),
                  author: 'Technician',
                  createdAt: new Date().toISOString(),
                },
              ];
            }
          }
        }
      } catch {
        // Ignore localStorage issues
      }
    }
  }

  // Normalize checklistItems
  checklistItems = checklistItems
    .filter(
      (item: any) =>
        item != null &&
        typeof (item?.text ?? item?.title ?? item?.name) === 'string' &&
        stripInvisibleChars(String(item?.text ?? item?.title ?? item?.name)).trim().length > 0
    )
    .map((item: any, idx: number) => ({
      id: String(item?.id || `step-${idx + 1}`),
      text: stripInvisibleChars(String(item?.text || item?.title || item?.name || ''))
        .trim()
        .slice(0, CHECKLIST_STEP_MAX_LENGTH),
      checked: Boolean(item?.checked ?? item?.completed ?? false),
    }));

  // Normalize technicianPhotos
  technicianPhotos = technicianPhotos.map((photo: any, idx: number) => {
    if (typeof photo === 'string') {
      return { id: `photo-${idx + 1}`, url: photo, name: `Photo ${idx + 1}` };
    }
    return {
      id: String(photo?.id || `photo-${idx + 1}`),
      url: String(photo?.url || photo?.src || ''),
      name: String(photo?.name || photo?.title || `Photo ${idx + 1}`),
    };
  });

  // Normalize comments
  comments = comments.map((c: any, idx: number) => {
    if (typeof c === 'string') {
      return {
        id: `c-${idx + 1}`,
        text: c,
        author: 'Technician',
        createdAt: new Date().toISOString(),
      };
    }
    return {
      id: String(c?.id || `c-${idx + 1}`),
      text: String(c?.text || c?.comment || c?.message || ''),
      author: String(c?.author || c?.userName || c?.techName || 'Technician'),
      createdAt: String(c?.createdAt || c?.timestamp || new Date().toISOString()),
    };
  });

  const canonicalId = getCanonicalJobId(base) || getCanonicalJobId(secondary) || base.id || '';
  const persistedJobNumber =
    (base as { jobNumber?: string | null })?.jobNumber ||
    (secondary as { jobNumber?: string | null })?.jobNumber ||
    undefined;
  const jobNumber = persistedJobNumber || formatJobNumber(base) || formatJobNumber(canonicalId);

  return {
    ...base,
    canonicalJobId: canonicalId,
    jobNumber,
    technicianPhotos,
    photos: technicianPhotos,
    comments,
    checklistItems,
    checklist: checklistItems,
  };
}

async function resolveTechnicianCognitoSub(techId?: string | null): Promise<string | undefined> {
  if (!techId || typeof techId !== 'string' || !techId.trim()) return undefined;
  try {
    const tech = await technicianAPI.getTechnician(techId.trim());
    const sub = (tech as { cognitoSub?: string | null } | null)?.cognitoSub;
    return typeof sub === 'string' && sub.trim() ? sub.trim() : undefined;
  } catch {
    return undefined;
  }
}

const excludedModelFields: Record<string, Set<string>> = {};

function extractUndefinedFields(err: unknown): string[] {
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
      ? err
      : '';
  const fields: string[] = [];
  const regex = /Field '([^']+)' in type '[^']+' is undefined/g;
  let match: RegExpExecArray | null = regex.exec(message);
  while (match) {
    if (match[1]) fields.push(match[1]);
    match = regex.exec(message);
  }
  return fields;
}

function getScalarModelFields(modelName: string): string[] {
  const models = introspectionModels as Record<
    string,
    { fields?: Record<string, { association?: unknown }> }
  >;
  const modelFields = models[modelName]?.fields;
  if (!modelFields) return ['id'];
  const excluded = excludedModelFields[modelName] || new Set<string>();
  const fields = Object.entries(modelFields)
    .filter(([name, def]) => !def?.association && !excluded.has(name))
    .map(([name]) => name);
  return fields.length > 0 ? fields : ['id'];
}

async function collectAllPages<T>(
  fetchPage: (
    nextToken?: string | null
  ) => Promise<{
    data?: T[] | null;
    nextToken?: string | null;
    errors?: Array<{ message?: string }>;
  }>
): Promise<T[]> {
  const all: T[] = [];
  let nextToken: string | null | undefined = undefined;
  do {
    const res = await fetchPage(nextToken);
    if (Array.isArray(res?.errors) && res.errors.length > 0 && (!Array.isArray(res?.data) || res.data.length === 0)) {
      const errMsg = res.errors.map((e) => e.message || 'GraphQL query failed').join(', ');
      throw new Error(errMsg);
    }
    if (Array.isArray(res?.data)) {
      all.push(...res.data);
    }
    nextToken = res?.nextToken ?? null;
  } while (nextToken);
  return all;
}

async function collectAllPagesWithSchemaFallback<T>(
  modelName: string,
  fetchPage: (
    nextToken?: string | null,
    selectionSet?: string[]
  ) => Promise<{
    data?: T[] | null;
    nextToken?: string | null;
    errors?: Array<{ message?: string }>;
  }>
): Promise<T[]> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const hasExclusions = Boolean(excludedModelFields[modelName]?.size);
    const selectionSet = hasExclusions ? getScalarModelFields(modelName) : undefined;
    try {
      return await collectAllPages((nextToken) => fetchPage(nextToken, selectionSet));
    } catch (err) {
      const undefinedFields = extractUndefinedFields(err);
      if (undefinedFields.length === 0) {
        throw err;
      }
      if (!excludedModelFields[modelName]) {
        excludedModelFields[modelName] = new Set<string>();
      }
      let addedNew = false;
      for (const field of undefinedFields) {
        if (!excludedModelFields[modelName].has(field)) {
          excludedModelFields[modelName].add(field);
          addedNew = true;
        }
      }
      if (!addedNew && hasExclusions) {
        throw err;
      }
    }
  }
  return collectAllPages((nextToken) => fetchPage(nextToken, getScalarModelFields(modelName)));
}

/**
 * SERVICE REQUEST OPERATIONS
 */
export const serviceRequestAPI = {
  async listServiceRequests(tenantOverride?: Partial<ActiveTenantContext>) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      let items: Schema['ServiceRequest']['type'][];
      if (
        tenant.organizationId &&
        tenant.role === 'Admin' &&
        typeof (client.models.ServiceRequest as any).listServiceRequestsByOrganizationId === 'function'
      ) {
        items = await collectAllPagesWithSchemaFallback('ServiceRequest', (nextToken, selectionSet) =>
          (client.models.ServiceRequest as any).listServiceRequestsByOrganizationId(
            { organizationId: tenant.organizationId },
            {
              ...(nextToken ? { nextToken } : {}),
              ...(selectionSet ? { selectionSet } : {}),
            }
          )
        );
      } else {
        const filter: Record<string, any> = {};
        if (tenant.organizationId) filter.organizationId = { eq: tenant.organizationId };
        if (tenant.role === 'Technician' && tenant.userSub) {
          filter.assignedTechnicianOwner = { eq: tenant.userSub };
        }
        items = await collectAllPagesWithSchemaFallback('ServiceRequest', (nextToken, selectionSet) =>
          client.models.ServiceRequest.list({
            ...(Object.keys(filter).length > 0 ? { filter } : {}),
            ...(nextToken ? { nextToken } : {}),
            ...(selectionSet ? { selectionSet } : {}),
          } as any)
        );
      }
      return filterItemsByTenant(items, tenant).map(hydrateServiceRequestSchedule);
    }
    return getLocal('mock_service_requests', MOCK_SERVICE_REQUESTS).map(
      hydrateServiceRequestSchedule
    );
  },

  observeServiceRequests(
    next: (data: Schema['ServiceRequest']['type'][]) => void,
    error?: (err: any) => void,
    tenantOverride?: Partial<ActiveTenantContext>
  ) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      const filter: Record<string, any> = {};
      if (tenant.organizationId) {
        filter.organizationId = { eq: tenant.organizationId };
      }
      if (tenant.role === 'Technician' && tenant.userSub) {
        filter.assignedTechnicianOwner = { eq: tenant.userSub };
      }
      const observeArg = Object.keys(filter).length > 0 ? ({ filter } as any) : undefined;
      return client.models.ServiceRequest.observeQuery(observeArg).subscribe({
        next: ({ items }) =>
          next(filterItemsByTenant(items || [], tenant).map(hydrateServiceRequestSchedule)),
        error: error || ((err) => console.error('Error in ServiceRequest subscription:', err)),
      });
    }
    const current = getLocal('mock_service_requests', MOCK_SERVICE_REQUESTS).map(
      hydrateServiceRequestSchedule
    );
    return subscribeMock('ServiceRequest', (items: Schema['ServiceRequest']['type'][]) => {
      next((items || []).map(hydrateServiceRequestSchedule));
    }, current);
  },

  async getServiceRequest(id: string) {
    let req: any;
    if (client) {
      const response = await client.models.ServiceRequest.get({ id });
      req = response.data;
    } else {
      const list = getLocal('mock_service_requests', MOCK_SERVICE_REQUESTS);
      req = list.find((r: any) => r.id === id) || null;
    }
    return req ? populateJobRelations(hydrateServiceRequestSchedule(req)) : null;
  },

  async createServiceRequest(data: any) {
    const validationError =
      validateRequiredText(data?.client, 'Client', 1) ||
      validateRequiredText(data?.service, 'Service description', 3) ||
      validateRequiredText(data?.location, 'Location', 2) ||
      (data?.estimatedDuration !== undefined
        ? validateEstimatedDuration(data.estimatedDuration)
        : undefined);
    if (validationError) {
      throw new Error(validationError);
    }

    const assignedJobNumber =
      typeof data?.jobNumber === 'string' && data.jobNumber.trim()
        ? data.jobNumber.trim()
        : generateUniqueJobNumber();
    const scheduledDate =
      typeof data?.scheduledDate === 'string' && data.scheduledDate.trim()
        ? data.scheduledDate.trim()
        : undefined;
    const normalizedTechId =
      typeof data?.assignedTechnicianId === 'string' && data.assignedTechnicianId.trim()
        ? data.assignedTechnicianId.trim()
        : undefined;

    if (client) {
      const resolvedAssignedOwner =
        data?.assignedTechnicianOwner ||
        (normalizedTechId ? await resolveTechnicianCognitoSub(normalizedTechId) : undefined);
      const createPayload = applyTenantFieldsForCreate({
        ...data,
        assignedTechnicianId: normalizedTechId,
        ...(resolvedAssignedOwner ? { assignedTechnicianOwner: resolvedAssignedOwner } : {}),
        jobNumber: assignedJobNumber,
      });
      if (!schemaCapabilities.serviceRequestHasVersion) {
        delete createPayload.version;
      }
      if (!schemaCapabilities.serviceRequestHasClientId) {
        delete createPayload.clientId;
      }
      if (!schemaCapabilities.serviceRequestHasJobNumber) {
        delete createPayload.jobNumber;
      }
      if (!schemaCapabilities.serviceRequestHasAssignedTechnicianOwner) {
        delete createPayload.assignedTechnicianOwner;
      }
      if (!schemaCapabilities.serviceRequestHasScheduledDate) {
        delete createPayload.scheduledDate;
      }
      const response = await client.models.ServiceRequest.create(createPayload);
      if (response.errors && response.errors.length > 0) {
        throw new Error(response.errors.map((e: any) => e.message).join(', '));
      }
      if (!response.data) {
        throw new Error('Failed to create service request in backend.');
      }
      if (response.data?.id) {
        recordVersionBump(response.data.id, 1, response.data.updatedAt ?? null);
        if (scheduledDate) {
          setStoredSrScheduledDate(response.data.id, scheduledDate);
        }
      }
      return response.data
        ? hydrateServiceRequestSchedule({
            ...response.data,
            ...(scheduledDate ? { scheduledDate } : {}),
          })
        : response.data;
    }
    const list = getLocal('mock_service_requests', MOCK_SERVICE_REQUESTS);
    const newReq = {
      id: `SR-${Math.floor(1000 + Math.random() * 9000)}`,
      jobNumber: assignedJobNumber,
      version: 1,
      ...data,
      ...(scheduledDate ? { scheduledDate } : {}),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (scheduledDate) {
      setStoredSrScheduledDate(newReq.id, scheduledDate);
    }
    const updated = [...list, newReq];
    setLocal('mock_service_requests', updated);
    notify('ServiceRequest', updated);
    return newReq;
  },

  async updateServiceRequest(
    id: string,
    data: any,
    lockOptions?: {
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      skipFsmValidation?: boolean;
    }
  ) {
    const validationError =
      (data?.client !== undefined ? validateRequiredText(data.client, 'Client', 1) : undefined) ||
      (data?.service !== undefined ? validateRequiredText(data.service, 'Service description', 3) : undefined) ||
      (data?.location !== undefined ? validateRequiredText(data.location, 'Location', 2) : undefined) ||
      (data?.estimatedDuration !== undefined
        ? validateEstimatedDuration(data.estimatedDuration)
        : undefined);
    if (validationError) {
      throw new Error(validationError);
    }

    const { expectedVersion, expectedUpdatedAt, reason, role, confirmed, skipFsmValidation } =
      lockOptions || {};

    if (client) {
      // Pre-fetch current server state for OCC & FSM validation
      let currentServer: any = null;
      try {
        const currentRes = await client.models.ServiceRequest.get({ id });
        currentServer = currentRes.data;
      } catch {
        // Proceed if get isn't available
      }

      if (currentServer) {
        const actualVersion = resolveEffectiveVersion(currentServer);
        if (
          expectedVersion !== undefined &&
          expectedVersion !== null &&
          actualVersion !== expectedVersion
        ) {
          throw new OptimisticLockConflictError(
            `Conflict: Work order '${id}' was modified remotely (expected v${expectedVersion}, current v${actualVersion}).`,
            { ...currentServer, version: actualVersion },
            {
              expectedVersion,
              actualVersion,
              expectedUpdatedAt,
              actualUpdatedAt: currentServer.updatedAt ?? null,
            }
          );
        }
        if (
          expectedUpdatedAt &&
          currentServer.updatedAt &&
          currentServer.updatedAt !== expectedUpdatedAt
        ) {
          throw new OptimisticLockConflictError(
            `Conflict: Work order '${id}' was modified remotely.`,
            { ...currentServer, version: actualVersion },
            {
              expectedVersion,
              actualVersion,
              expectedUpdatedAt,
              actualUpdatedAt: currentServer.updatedAt,
            }
          );
        }

        if (data?.status !== undefined && !skipFsmValidation) {
          const check = validateStatusTransition(currentServer.status, data.status, {
            role,
            reason,
            confirmed,
            authorizedToReopen: role === 'Admin',
            allowSameStatus: true,
          });
          if (!check.valid) {
            throw new InvalidTransitionError(
              check.error || 'Invalid status transition.',
              check.from,
              check.to,
              check.statusCode || 422,
              check.code || 'INVALID_STATUS_TRANSITION'
            );
          }
        }
      }

      const nextVersion = currentServer ? resolveEffectiveVersion(currentServer) + 1 : 1;
      const incomingScheduledDate =
        data?.scheduledDate !== undefined
          ? typeof data.scheduledDate === 'string' && data.scheduledDate.trim()
            ? data.scheduledDate.trim()
            : null
          : undefined;
      const incomingTechId =
        data?.assignedTechnicianId !== undefined
          ? typeof data.assignedTechnicianId === 'string' && data.assignedTechnicianId.trim()
            ? data.assignedTechnicianId.trim()
            : null
          : undefined;
      const updatePayload: any = {
        id,
        ...data,
        ...(incomingTechId !== undefined ? { assignedTechnicianId: incomingTechId } : {}),
      };
      if (schemaCapabilities.serviceRequestHasVersion) {
        updatePayload.version = nextVersion;
      } else {
        delete updatePayload.version;
        delete updatePayload.statusReason;
      }
      if (!schemaCapabilities.serviceRequestHasClientId) {
        delete updatePayload.clientId;
      }
      if (!schemaCapabilities.serviceRequestHasScheduledDate) {
        delete updatePayload.scheduledDate;
      }
      if (incomingTechId === null && schemaCapabilities.serviceRequestHasAssignedTechnicianOwner && updatePayload.assignedTechnicianOwner === undefined) {
        updatePayload.assignedTechnicianOwner = null;
      } else if (
        typeof incomingTechId === 'string' &&
        incomingTechId &&
        schemaCapabilities.serviceRequestHasAssignedTechnicianOwner &&
        !updatePayload.assignedTechnicianOwner
      ) {
        const resolvedOwner = await resolveTechnicianCognitoSub(incomingTechId);
        if (resolvedOwner) {
          updatePayload.assignedTechnicianOwner = resolvedOwner;
        }
      }
      if (!schemaCapabilities.serviceRequestHasAssignedTechnicianOwner) {
        delete updatePayload.assignedTechnicianOwner;
      }
      if (updatePayload.status === 'Cancelled' && !schemaCapabilities.serviceRequestSupportsCancelled) {
        delete updatePayload.status;
      }
      if (updatePayload.status === 'Reopened' && !schemaCapabilities.serviceRequestSupportsReopened) {
        updatePayload.status = 'Assigned';
      }

      const response = await client.models.ServiceRequest.update(updatePayload);
      if (response.errors && response.errors.length > 0) {
        throw new JobApiError(
          response.errors.map((e: any) => e.message).join(', '),
          500,
          'SERVER_ERROR'
        );
      }
      if (response.data) {
        recordVersionBump(id, nextVersion, response.data.updatedAt ?? null);
        if (incomingScheduledDate !== undefined) {
          setStoredSrScheduledDate(id, incomingScheduledDate);
        }
      }
      return response.data
        ? hydrateServiceRequestSchedule({
            ...response.data,
            ...(incomingTechId !== undefined ? { assignedTechnicianId: incomingTechId } : {}),
            ...(incomingScheduledDate !== undefined
              ? { scheduledDate: incomingScheduledDate }
              : {}),
            version: (response.data as any).version ?? nextVersion,
          })
        : response.data;
    }

    const list = getLocal<any[]>('mock_service_requests', MOCK_SERVICE_REQUESTS);
    const current = list.find((item) => item.id === id);
    if (current) {
      const actualVersion = current.version ?? 1;
      if (
        expectedVersion !== undefined &&
        expectedVersion !== null &&
        actualVersion !== expectedVersion
      ) {
        throw new OptimisticLockConflictError(
          `Conflict: Work order '${id}' was modified remotely.`,
          current,
          { expectedVersion, actualVersion }
        );
      }
      if (expectedUpdatedAt && current.updatedAt && current.updatedAt !== expectedUpdatedAt) {
        throw new OptimisticLockConflictError(
          `Conflict: Work order '${id}' was modified remotely.`,
          current,
          { expectedUpdatedAt, actualUpdatedAt: current.updatedAt }
        );
      }
      if (data?.status !== undefined && !skipFsmValidation) {
        const check = validateStatusTransition(current.status, data.status, {
          role,
          reason,
          confirmed,
          authorizedToReopen: role === 'Admin',
          allowSameStatus: true,
        });
        if (!check.valid) {
          throw new InvalidTransitionError(
            check.error || 'Invalid status transition.',
            check.from,
            check.to,
            check.statusCode || 422,
            check.code || 'INVALID_STATUS_TRANSITION'
          );
        }
      }
    }

    const normalizedMockData =
      data?.assignedTechnicianId !== undefined
        ? {
            ...data,
            assignedTechnicianId:
              typeof data.assignedTechnicianId === 'string' && data.assignedTechnicianId.trim()
                ? data.assignedTechnicianId.trim()
                : null,
          }
        : data;
    let updatedItem: any = null;
    const updated = list.map((item) => {
      if (item.id === id) {
        updatedItem = {
          ...item,
          ...normalizedMockData,
          version: (item.version ?? 1) + 1,
          updatedAt: new Date().toISOString(),
        };
        return updatedItem;
      }
      return item;
    });
    if (data?.scheduledDate !== undefined) {
      setStoredSrScheduledDate(id, data.scheduledDate);
    }
    setLocal('mock_service_requests', updated);
    notify('ServiceRequest', updated);
    return updatedItem ? hydrateServiceRequestSchedule(updatedItem) : updatedItem;
  },

  async deleteServiceRequest(id: string) {
    deleteStoredSrScheduledDate(id);
    if (client) {
      const response = await client.models.ServiceRequest.delete({ id });
      return response.data;
    }
    const list = getLocal('mock_service_requests', MOCK_SERVICE_REQUESTS);
    const itemToDelete = list.find(r => r.id === id);
    const updated = list.filter(item => item.id !== id);
    setLocal('mock_service_requests', updated);
    notify('ServiceRequest', updated);
    return itemToDelete || null;
  },
};

/**
 * TECHNICIAN OPERATIONS
 */
export const technicianAPI = {
  async listTechnicians(tenantOverride?: Partial<ActiveTenantContext>) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      let items: Schema['Technician']['type'][];
      if (
        tenant.organizationId &&
        typeof (client.models.Technician as any).listTechniciansByOrganizationId === 'function'
      ) {
        items = await collectAllPagesWithSchemaFallback('Technician', (nextToken, selectionSet) =>
          (client.models.Technician as any).listTechniciansByOrganizationId(
            { organizationId: tenant.organizationId },
            {
              ...(nextToken ? { nextToken } : {}),
              ...(selectionSet ? { selectionSet } : {}),
            }
          )
        );
      } else {
        const filter = tenant.organizationId
          ? ({ organizationId: { eq: tenant.organizationId } } as any)
          : undefined;
        items = await collectAllPagesWithSchemaFallback('Technician', (nextToken, selectionSet) =>
          client.models.Technician.list({
            ...(filter ? { filter } : {}),
            ...(nextToken ? { nextToken } : {}),
            ...(selectionSet ? { selectionSet } : {}),
          } as any)
        );
      }
      return filterItemsByTenant(items, tenant);
    }
    return getLocal('mock_technicians', MOCK_TECHNICIANS);
  },

  observeTechnicians(
    next: (data: Schema['Technician']['type'][]) => void,
    error?: (err: any) => void,
    tenantOverride?: Partial<ActiveTenantContext>
  ) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      const observeArg = tenant.organizationId
        ? ({ filter: { organizationId: { eq: tenant.organizationId } } } as any)
        : undefined;
      return client.models.Technician.observeQuery(observeArg).subscribe({
        next: ({ items }) => next(filterItemsByTenant(items || [], tenant)),
        error: error || ((err) => console.error('Error in Technician subscription:', err)),
      });
    }
    const current = getLocal('mock_technicians', MOCK_TECHNICIANS);
    return subscribeMock('Technician', next, current);
  },

  async getTechnician(id: string) {
    if (client) {
      const response = await client.models.Technician.get({ id });
      return response.data;
    }
    const list = getLocal('mock_technicians', MOCK_TECHNICIANS);
    return list.find(t => t.id === id) || null;
  },

  async createTechnician(data: any) {
    if (client) {
      const createPayload = sanitizeOptionalContactFields(
        applyTenantFieldsForCreate({ ...data }),
        'create'
      );
      if (!schemaCapabilities.technicianHasDeviceFields) {
        delete createPayload.devicePushToken;
        delete createPayload.deviceType;
        delete createPayload.deviceRegisteredAt;
      }
      const response = await client.models.Technician.create(createPayload);
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;     
    }
    const list = getLocal('mock_technicians', MOCK_TECHNICIANS);
    const newTech = {
      id: `tech-${Math.floor(100 + Math.random() * 900)}`,
      isAvailable: true,
      avatar: data.name ? data.name.split(' ').map((n: string) => n[0]).join('').toUpperCase() : 'T',
      color: `#${Math.floor(Math.random()*16777215).toString(16)}`,
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [...list, newTech];
    setLocal('mock_technicians', updated);
    notify('Technician', updated);
    return newTech;
  },

  async updateTechnician(id: string, data: any) {
    if (client) {     
      const updatePayload: any = { id, ...data };
      if (!schemaCapabilities.technicianHasDeviceFields) {
        delete updatePayload.devicePushToken;
        delete updatePayload.deviceType;
        delete updatePayload.deviceRegisteredAt;
      }
      const response = await client.models.Technician.update(updatePayload);
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;      
    }
    const list = getLocal('mock_technicians', MOCK_TECHNICIANS);
    let updatedItem: any = null;
    const updated = list.map(item => {
      if (item.id === id) {
        updatedItem = { ...item, ...data, updatedAt: new Date().toISOString() };
        return updatedItem;
      }
      return item;
    });
    setLocal('mock_technicians', updated);
    notify('Technician', updated);
    return updatedItem;
  },

  async deleteTechnician(id: string) {
    if (client) {     
      const response = await client.models.Technician.delete({ id });
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;    
    }
    const list = getLocal('mock_technicians', MOCK_TECHNICIANS);
    const itemToDelete = list.find(t => t.id === id);
    const updated = list.filter(item => item.id !== id);
    setLocal('mock_technicians', updated);
    notify('Technician', updated);
    return itemToDelete || null;
  },
};

/**
 * SCHEDULED JOB OPERATIONS
 */
export const scheduledJobAPI = {
  async listScheduledJobs(tenantOverride?: Partial<ActiveTenantContext>) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      let items: Schema['ScheduledJob']['type'][];
      if (
        tenant.organizationId &&
        tenant.role === 'Admin' &&
        typeof (client.models.ScheduledJob as any).listScheduledJobsByOrganizationId === 'function'
      ) {
        items = await collectAllPages((nextToken) =>
          (client.models.ScheduledJob as any).listScheduledJobsByOrganizationId(
            { organizationId: tenant.organizationId },
            nextToken ? { nextToken } : undefined
          )
        );
      } else {
        const filter: Record<string, any> = {};
        if (tenant.organizationId) filter.organizationId = { eq: tenant.organizationId };
        if (tenant.role === 'Technician' && tenant.userSub) {
          filter.technicianOwner = { eq: tenant.userSub };
        }
        items = await collectAllPages((nextToken) =>
          client.models.ScheduledJob.list({
            ...(Object.keys(filter).length > 0 ? { filter } : {}),
            ...(nextToken ? { nextToken } : {}),
          } as any)
        );
      }
      return filterItemsByTenant(items, tenant);
    }
    return getLocal<Schema['ScheduledJob']['type'][]>('mock_scheduled_jobs', []);
  },

  observeScheduledJobs(
    next: (data: Schema['ScheduledJob']['type'][]) => void,
    error?: (err: any) => void,
    tenantOverride?: Partial<ActiveTenantContext>
  ) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      const filter: Record<string, any> = {};
      if (tenant.organizationId) {
        filter.organizationId = { eq: tenant.organizationId };
      }
      if (tenant.role === 'Technician' && tenant.userSub) {
        filter.technicianOwner = { eq: tenant.userSub };
      }
      const observeArg = Object.keys(filter).length > 0 ? ({ filter } as any) : undefined;
      return client.models.ScheduledJob.observeQuery(observeArg).subscribe({
        next: ({ items }) => next(filterItemsByTenant(items || [], tenant)),
        error: error || ((err) => console.error('Error in ScheduledJob subscription:', err)),
      });
    }
    const current = getLocal<Schema['ScheduledJob']['type'][]>('mock_scheduled_jobs', []);
    return subscribeMock('ScheduledJob', next, current);
  },

  async getScheduledJob(id: string) {
    let job: any;
    if (client) {
      try {
        const response = await client.models.ScheduledJob.get({ id });
        job = response.data;
      } catch {
        // Might be a serviceRequestId
      }
      if (!job) {
        try {
          const listRes = await client.models.ScheduledJob.list({
            filter: { serviceRequestId: { eq: id } },
          });
          if (listRes.data && listRes.data.length > 0) {
            job = listRes.data[0];
          }
        } catch {
          // ignore
        }
      }
    } else {
      const list = getLocal<Schema['ScheduledJob']['type'][]>('mock_scheduled_jobs', []);
      job = list.find((j: any) => j.id === id || j.serviceRequestId === id) || null;
    }
    return job ? populateJobRelations(job) : null;
  },

  async getJobWithRelations(id: string) {
    let job: any = null;
    let serviceReq: any = null;

    if (client) {
      try {
        const response = await client.models.ScheduledJob.get({ id });
        job = response.data;
      } catch {
        // Might be a serviceRequestId
      }
      if (!job) {
        try {
          const listRes = await client.models.ScheduledJob.list({
            filter: { serviceRequestId: { eq: id } },
          });
          if (listRes.data && listRes.data.length > 0) {
            job = listRes.data[0];
          }
        } catch {
          // ignore
        }
      }
    } else {
      const list = getLocal<any[]>('mock_scheduled_jobs', []);
      job = list.find((j: any) => j.id === id || j.serviceRequestId === id) || null;
    }

    const sReqId = job?.serviceRequestId || id;
    if (client && sReqId) {
      try {
        const sRes = await client.models.ServiceRequest.get({ id: sReqId });
        serviceReq = sRes.data;
      } catch {
        // ignore
      }
    } else if (sReqId) {
      const sList = getLocal<any[]>('mock_service_requests', MOCK_SERVICE_REQUESTS);
      serviceReq = sList.find((r: any) => r.id === sReqId) || null;
    }

    return populateJobRelations(job || serviceReq, serviceReq);
  },

  async createScheduledJob(data: any) {
    const durationError = validateNumericField(data?.duration, {
      fieldLabel: 'Job duration',
      required: true,
      allowZero: false,
    });
    if (durationError) {
      throw new Error(durationError);
    }

    if (client) {
      const resolvedTechOwner =
        data?.technicianOwner ||
        (data?.techId ? await resolveTechnicianCognitoSub(data.techId) : undefined);
      const createPayload: any = applyTenantFieldsForCreate({
        ...data,
        ...(resolvedTechOwner ? { technicianOwner: resolvedTechOwner } : {}),
      });
      if (!schemaCapabilities.scheduledJobHasVersion) {
        delete createPayload.version;
      }
      if (!schemaCapabilities.scheduledJobHasClientId) {
        delete createPayload.clientId;
      }
      if (!schemaCapabilities.scheduledJobHasJobNumber) {
        delete createPayload.jobNumber;
      }
      if (!schemaCapabilities.scheduledJobHasTechnicianOwner) {
        delete createPayload.technicianOwner;
      }
      const response = await client.models.ScheduledJob.create(createPayload);
      if (response.errors && response.errors.length > 0) {
        throw new Error(response.errors.map((e: any) => e.message).join(', '));
      }
      if (!response.data) {
        throw new Error('Failed to create scheduled job in backend.');
      }
      if (response.data?.id) {
        recordVersionBump(response.data.id, 1, response.data.updatedAt ?? null);
      }
      return response.data;
    }
    const list = getLocal<Schema['ScheduledJob']['type'][]>('mock_scheduled_jobs', []);
    const newJob = {
      id: `job-${Math.floor(1000 + Math.random() * 9000)}`,
      status: 'Scheduled' as const,
      version: 1,
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [...list, newJob];
    setLocal('mock_scheduled_jobs', updated);
    notify('ScheduledJob', updated);
    return newJob;
  },

  async updateScheduledJob(
    id: string,
    data: any,
    lockOptions?: {
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      skipFsmValidation?: boolean;
    }
  ) {
    if (data?.duration !== undefined) {
      const durationError = validateNumericField(data.duration, {
        fieldLabel: 'Job duration',
        required: true,
        allowZero: false,
      });
      if (durationError) {
        throw new Error(durationError);
      }
    }

    const { expectedVersion, expectedUpdatedAt, reason, role, confirmed, skipFsmValidation } =
      lockOptions || {};

    if (client) {
      let currentServer: any = null;
      try {
        const currentRes = await client.models.ScheduledJob.get({ id });
        currentServer = currentRes.data;
      } catch {
        // Proceed if get fails
      }

      if (currentServer) {
        const actualVersion = resolveEffectiveVersion(currentServer);
        if (
          expectedVersion !== undefined &&
          expectedVersion !== null &&
          actualVersion !== expectedVersion
        ) {
          throw new OptimisticLockConflictError(
            `Conflict: Scheduled job '${id}' was modified remotely (expected v${expectedVersion}, current v${actualVersion}).`,
            { ...currentServer, version: actualVersion },
            {
              expectedVersion,
              actualVersion,
              expectedUpdatedAt,
              actualUpdatedAt: currentServer.updatedAt ?? null,
            }
          );
        }
        if (
          expectedUpdatedAt &&
          currentServer.updatedAt &&
          currentServer.updatedAt !== expectedUpdatedAt
        ) {
          throw new OptimisticLockConflictError(
            `Conflict: Scheduled job '${id}' was modified remotely.`,
            { ...currentServer, version: actualVersion },
            {
              expectedVersion,
              actualVersion,
              expectedUpdatedAt,
              actualUpdatedAt: currentServer.updatedAt,
            }
          );
        }

        if (data?.status !== undefined && !skipFsmValidation) {
          const check = validateStatusTransition(currentServer.status, data.status, {
            role,
            reason,
            confirmed,
            authorizedToReopen: role === 'Admin',
            allowSameStatus: true,
          });
          if (!check.valid) {
            throw new InvalidTransitionError(
              check.error || 'Invalid status transition.',
              check.from,
              check.to,
              check.statusCode || 422,
              check.code || 'INVALID_STATUS_TRANSITION'
            );
          }
        }
      }

      const nextVersion = currentServer ? resolveEffectiveVersion(currentServer) + 1 : 1;
      const updatePayload: any = { id, ...data };
      if (
        typeof data?.techId === 'string' &&
        data.techId.trim() &&
        schemaCapabilities.scheduledJobHasTechnicianOwner &&
        !updatePayload.technicianOwner
      ) {
        const resolvedTechOwner = await resolveTechnicianCognitoSub(data.techId);
        if (resolvedTechOwner) {
          updatePayload.technicianOwner = resolvedTechOwner;
        }
      }
      if (schemaCapabilities.scheduledJobHasVersion) {
        updatePayload.version = nextVersion;
      } else {
        delete updatePayload.version;
        delete updatePayload.statusReason;
      }
      if (!schemaCapabilities.scheduledJobHasClientId) {
        delete updatePayload.clientId;
      }
      if (updatePayload.status === 'Reopened' && !schemaCapabilities.scheduledJobSupportsReopened) {
        updatePayload.status = 'Scheduled';
      }

      const response = await client.models.ScheduledJob.update(updatePayload);
      if (response.errors && response.errors.length > 0) {
        throw new JobApiError(
          response.errors.map((e: any) => e.message).join(', '),
          500,
          'SERVER_ERROR'
        );
      }
      if (response.data) {
        recordVersionBump(id, nextVersion, response.data.updatedAt ?? null);
      }
      return response.data
        ? { ...response.data, version: (response.data as any).version ?? nextVersion }
        : response.data;
    }

    const list = getLocal<any[]>('mock_scheduled_jobs', []);
    const current = list.find((item) => item.id === id);
    if (current) {
      const actualVersion = current.version ?? 1;
      if (
        expectedVersion !== undefined &&
        expectedVersion !== null &&
        actualVersion !== expectedVersion
      ) {
        throw new OptimisticLockConflictError(
          `Conflict: Scheduled job '${id}' was modified remotely.`,
          current,
          { expectedVersion, actualVersion }
        );
      }
      if (expectedUpdatedAt && current.updatedAt && current.updatedAt !== expectedUpdatedAt) {
        throw new OptimisticLockConflictError(
          `Conflict: Scheduled job '${id}' was modified remotely.`,
          current,
          { expectedUpdatedAt, actualUpdatedAt: current.updatedAt }
        );
      }
      if (data?.status !== undefined && !skipFsmValidation) {
        const check = validateStatusTransition(current.status, data.status, {
          role,
          reason,
          confirmed,
          authorizedToReopen: role === 'Admin',
          allowSameStatus: true,
        });
        if (!check.valid) {
          throw new InvalidTransitionError(
            check.error || 'Invalid status transition.',
            check.from,
            check.to,
            check.statusCode || 422,
            check.code || 'INVALID_STATUS_TRANSITION'
          );
        }
      }
    }

    const normalizedMockData =
      data?.assignedTechnicianId !== undefined
        ? {
            ...data,
            assignedTechnicianId:
              typeof data.assignedTechnicianId === 'string' && data.assignedTechnicianId.trim()
                ? data.assignedTechnicianId.trim()
                : null,
          }
        : data;
    let updatedItem: any = null;
    const updated = list.map((item) => {
      if (item.id === id) {
        updatedItem = {
          ...item,
          ...normalizedMockData,
          version: (item.version ?? 1) + 1,
          updatedAt: new Date().toISOString(),
        };
        return updatedItem;
      }
      return item;
    });
    setLocal('mock_scheduled_jobs', updated);
    notify('ScheduledJob', updated);
    return updatedItem;
  },

  async deleteScheduledJob(id: string) {
    if (client) {
      const response = await client.models.ScheduledJob.delete({ id });
      return response.data;
    }
    const list = getLocal<Schema['ScheduledJob']['type'][]>('mock_scheduled_jobs', []);
    const itemToDelete = list.find(j => j.id === id);
    const updated = list.filter(item => item.id !== id);
    setLocal('mock_scheduled_jobs', updated);
    notify('ScheduledJob', updated);
    return itemToDelete || null;
  },

  async fetchJobDetails(id: string) {
    return fetchJobDetails(id);
  },

  async uploadJobPhoto(id: string, photoData: any) {
    return uploadJobPhoto(id, photoData);
  },

  async deleteJobPhoto(id: string, photoId: string) {
    return deleteJobPhoto(id, photoId);
  },

  async addJobComment(id: string, commentData: any) {
    return addJobComment(id, commentData);
  },

  async updateChecklist(id: string, checklistData: any) {
    return updateChecklist(id, checklistData);
  },

  async transitionJobStatus(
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
  ) {
    return transitionJobStatusApi(id, params);
  },

  async updateJobDetailsWithLock(
    id: string,
    patch: Record<string, unknown>,
    params?: {
      expectedVersion?: number | null;
      expectedUpdatedAt?: string | null;
      reason?: string | null;
      role?: ActorRole;
      confirmed?: boolean;
      authorizedToReopen?: boolean;
    }
  ) {
    return updateJobDetailsWithLockApi(id, patch, params);
  },
};

const localStorageJobRepo: JobPersistenceAdapter = {
  async getScheduledJobByIdOrSrId(id: string): Promise<JobSnapshot | null> {
    const list = getLocal<any[]>('mock_scheduled_jobs', []);
    return list.find((j) => j.id === id || j.serviceRequestId === id) || null;
  },
  async getServiceRequestById(id: string): Promise<JobSnapshot | null> {
    const list = getLocal<any[]>('mock_service_requests', MOCK_SERVICE_REQUESTS);
    return list.find((r) => r.id === id) || null;
  },
  async saveScheduledJob(id: string, updatedJob: JobSnapshot): Promise<JobSnapshot> {
    const list = getLocal<any[]>('mock_scheduled_jobs', []);
    const updated = list.map((j) => (j.id === id ? updatedJob : j));
    setLocal('mock_scheduled_jobs', updated);
    notify('ScheduledJob', updated);
    return updatedJob;
  },
  async saveServiceRequest(id: string, updatedSr: JobSnapshot): Promise<JobSnapshot> {
    const list = getLocal<any[]>('mock_service_requests', MOCK_SERVICE_REQUESTS);
    const updated = list.map((r) => (r.id === id ? updatedSr : r));
    setLocal('mock_service_requests', updated);
    notify('ServiceRequest', updated);
    return updatedSr;
  },
};

function parseMutationResultError(payload: any): never {
  const statusCode = payload?.statusCode ?? 500;
  const code = payload?.code || 'SERVER_ERROR';
  const message = payload?.error || 'Job update failed.';
  const latestJob = payload?.latestJobJson ? JSON.parse(payload.latestJobJson) : null;
  if (statusCode === 409 && code === 'VERSION_CONFLICT') {
    throw new OptimisticLockConflictError(message, latestJob);
  }
  if (statusCode === 409 || statusCode === 422) {
    throw new InvalidTransitionError(
      message,
      normalizeJobStatus(latestJob?.status),
      normalizeJobStatus(latestJob?.status),
      statusCode as 409 | 422,
      code
    );
  }
  throw new JobApiError(message, statusCode, code, latestJob);
}

/**
 * Guarded status transition endpoint wrapper:
 * - Enforces FSM transition matrix (409 / 422)
 * - Enforces Optimistic Concurrency Control (`expectedVersion` / `expectedUpdatedAt`, 409 + latestJob)
 * - Keeps ScheduledJob & ServiceRequest synchronized atomically
 */
export async function transitionJobStatusApi(
  jobId: string,
  params: {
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
): Promise<{
  job: JobSnapshot | null;
  serviceRequest: JobSnapshot | null;
  merged: JobSnapshot;
}> {
  if (isAmplifyConfigured && client) {
    // Use deployed AppSync Lambda mutation if present in amplify_outputs.json
    if (schemaCapabilities.hasLifecycleMutations && (client as any).mutations?.transitionJobStatus) {
      const res = await (client as any).mutations.transitionJobStatus({
        jobId,
        targetStatus: params.targetStatus,
        expectedVersion: params.expectedVersion ?? undefined,
        expectedUpdatedAt: params.expectedUpdatedAt ?? undefined,
        reason: params.reason ?? undefined,
        userRole: params.role ?? undefined,
        confirmed: params.confirmed ?? true,
      });
      const payload = res?.data;
      if (!payload || !payload.success) {
        parseMutationResultError(payload);
      }
      const merged = payload.jobJson ? JSON.parse(payload.jobJson) : {};
      broadcastJobSync({ jobId, status: merged.status });
      return { job: merged, serviceRequest: null, merged };
    }

    // Legacy AppSync fallback with strict pre-read OCC + FSM enforcement
    let existingJob: any = null;
    let existingSr: any = null;

    try {
      const jRes = await client.models.ScheduledJob.get({ id: jobId });
      existingJob = jRes.data;
    } catch {
      // ignore
    }
    if (!existingJob) {
      try {
        const listRes = await client.models.ScheduledJob.list({
          filter: { serviceRequestId: { eq: jobId } },
        });
        if (listRes.data && listRes.data.length > 0) {
          existingJob = listRes.data[0];
        }
      } catch {
        // ignore
      }
    }

    const srId = existingJob?.serviceRequestId || jobId;
    if (srId) {
      try {
        const sRes = await client.models.ServiceRequest.get({ id: srId });
        existingSr = sRes.data;
      } catch {
        // ignore
      }
    }

    const primary = existingJob || existingSr;
    if (!primary) {
      throw new JobApiError(`Job '${jobId}' was not found.`, 404, 'NOT_FOUND');
    }

    const actualVersion = resolveEffectiveVersion(primary);
    const latestMerged: JobSnapshot = {
      ...(existingSr || {}),
      ...(existingJob || {}),
      id: primary.id,
      serviceRequestId: existingJob?.serviceRequestId || existingSr?.id || null,
      techId: existingJob?.techId ?? existingSr?.assignedTechnicianId ?? null,
      assignedTechnicianId: existingSr?.assignedTechnicianId ?? existingJob?.techId ?? null,
      status: existingJob?.status || existingSr?.status,
      version: actualVersion,
      updatedAt: primary.updatedAt ?? null,
    };

    if (
      params.expectedVersion !== undefined &&
      params.expectedVersion !== null &&
      actualVersion !== params.expectedVersion
    ) {
      throw new OptimisticLockConflictError(
        `This job was updated by another user while you were viewing it (expected v${params.expectedVersion}, server v${actualVersion}).`,
        latestMerged,
        {
          expectedVersion: params.expectedVersion,
          actualVersion,
          expectedUpdatedAt: params.expectedUpdatedAt,
          actualUpdatedAt: primary.updatedAt ?? null,
        }
      );
    }

    if (
      params.expectedUpdatedAt &&
      primary.updatedAt &&
      primary.updatedAt !== params.expectedUpdatedAt
    ) {
      throw new OptimisticLockConflictError(
        'This job was updated by another user while you were viewing it.',
        latestMerged,
        {
          expectedVersion: params.expectedVersion,
          actualVersion,
          expectedUpdatedAt: params.expectedUpdatedAt,
          actualUpdatedAt: primary.updatedAt,
        }
      );
    }

    const validation = validateStatusTransition(primary.status, params.targetStatus, {
      role: params.role,
      reason: params.reason,
      confirmed: params.confirmed,
      authorizedToReopen: params.authorizedToReopen ?? params.role === 'Admin',
      authorizedToCancel: params.authorizedToCancel ?? params.role === 'Admin',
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

    let updatedJob: any = null;
    let updatedSr: any = null;
    const nextVersion = actualVersion + 1;

    if (existingJob) {
      const targetJobStatus = toScheduledJobStatus(validation.to);
      const safeJobStatus =
        targetJobStatus === 'Reopened' && !schemaCapabilities.scheduledJobSupportsReopened
          ? 'Scheduled'
          : targetJobStatus;

      const jobInput: any = {
        id: existingJob.id,
        status: safeJobStatus,
        ...(params.notes !== undefined ? { notes: params.notes } : {}),
      };
      if (schemaCapabilities.scheduledJobHasVersion) {
        jobInput.version = nextVersion;
        if (params.reason) jobInput.statusReason = params.reason.trim();
      }
      const jUpdateRes = await client.models.ScheduledJob.update(jobInput);
      if (jUpdateRes.errors && jUpdateRes.errors.length > 0) {
        throw new JobApiError(
          jUpdateRes.errors.map((e: any) => e.message).join(', '),
          500,
          'SERVER_ERROR'
        );
      }
      updatedJob = jUpdateRes.data
        ? { ...jUpdateRes.data, status: targetJobStatus, version: nextVersion }
        : { ...existingJob, status: targetJobStatus, version: nextVersion };
      recordVersionBump(existingJob.id, nextVersion, updatedJob.updatedAt ?? null);
    }

    if (existingSr) {
      const targetSrStatus = toServiceRequestStatus(validation.to);
      const srInput: any = {
        id: existingSr.id,
        ...(targetSrStatus === 'Unassigned' ? { assignedTechnicianId: null } : {}),
      };
      if (
        (targetSrStatus !== 'Cancelled' || schemaCapabilities.serviceRequestSupportsCancelled) &&
        (targetSrStatus !== 'Reopened' || schemaCapabilities.serviceRequestSupportsReopened)
      ) {
        srInput.status = targetSrStatus;
      } else if (targetSrStatus === 'Reopened') {
        srInput.status = 'Assigned';
      }
      if (schemaCapabilities.serviceRequestHasVersion) {
        srInput.version = nextVersion;
        if (params.reason) srInput.statusReason = params.reason.trim();
      }
      const sUpdateRes = await client.models.ServiceRequest.update(srInput);
      if (sUpdateRes.errors && sUpdateRes.errors.length > 0) {
        throw new JobApiError(
          sUpdateRes.errors.map((e: any) => e.message).join(', '),
          500,
          'SERVER_ERROR'
        );
      }
      updatedSr = sUpdateRes.data
        ? { ...sUpdateRes.data, version: nextVersion }
        : { ...existingSr, version: nextVersion };
      recordVersionBump(existingSr.id, nextVersion, updatedSr.updatedAt ?? null);
    }

    const merged: JobSnapshot = {
      ...(updatedSr ? hydrateServiceRequestSchedule(updatedSr) : {}),
      ...(updatedJob || {}),
      id: (updatedJob || updatedSr).id,
      serviceRequestId: updatedJob?.serviceRequestId || updatedSr?.id || null,
      techId:
        validation.to === 'Unassigned'
          ? null
          : updatedJob?.techId ?? updatedSr?.assignedTechnicianId ?? null,
      assignedTechnicianId:
        validation.to === 'Unassigned'
          ? null
          : updatedSr?.assignedTechnicianId ?? updatedJob?.techId ?? null,
      status:
        validation.to === 'Unassigned'
          ? 'Unassigned'
          : updatedJob?.status || updatedSr?.status,
      version: nextVersion,
      updatedAt: updatedJob?.updatedAt || updatedSr?.updatedAt || new Date().toISOString(),
    };

    broadcastJobSync({ jobId, status: merged.status });
    return { job: updatedJob, serviceRequest: updatedSr, merged };
  }

  const localRes = await runTransitionController(localStorageJobRepo, {
    jobId,
    targetStatus: params.targetStatus,
    expectedVersion: params.expectedVersion,
    expectedUpdatedAt: params.expectedUpdatedAt,
    reason: params.reason,
    role: params.role,
    confirmed: params.confirmed,
    authorizedToReopen: params.authorizedToReopen,
    authorizedToCancel: params.authorizedToCancel,
    notes: params.notes,
  });
  broadcastJobSync({ jobId, status: localRes.merged.status });
  return localRes;
}

/**
 * Guarded job detail update wrapper with Optimistic Concurrency Control.
 */
export async function updateJobDetailsWithLockApi(
  jobId: string,
  patch: Record<string, unknown>,
  params?: {
    expectedVersion?: number | null;
    expectedUpdatedAt?: string | null;
    reason?: string | null;
    role?: ActorRole;
    confirmed?: boolean;
    authorizedToReopen?: boolean;
  }
) {
  if (isAmplifyConfigured && client) {
    if (schemaCapabilities.hasLifecycleMutations && (client as any).mutations?.updateJobWithLock) {
      const res = await (client as any).mutations.updateJobWithLock({
        jobId,
        patchJson: JSON.stringify(patch),
        expectedVersion: params?.expectedVersion ?? undefined,
        expectedUpdatedAt: params?.expectedUpdatedAt ?? undefined,
        userRole: params?.role ?? undefined,
      });
      const payload = res?.data;
      if (!payload || !payload.success) {
        parseMutationResultError(payload);
      }
      const merged = payload.jobJson ? JSON.parse(payload.jobJson) : {};
      broadcastJobSync({ jobId, status: merged.status });
      return { job: merged, serviceRequest: null, merged };
    }

    const existingJob = await scheduledJobAPI.getScheduledJob(jobId);
    const srId = existingJob?.serviceRequestId || jobId;
    const existingSr = srId ? await serviceRequestAPI.getServiceRequest(srId) : null;
    const primary = existingJob || existingSr;
    if (!primary) {
      throw new JobApiError(`Job '${jobId}' not found.`, 404, 'NOT_FOUND');
    }

    if (typeof patch.status === 'string' && normalizeJobStatus(patch.status) !== normalizeJobStatus(primary.status)) {
      await transitionJobStatusApi(jobId, {
        targetStatus: patch.status,
        expectedVersion: params?.expectedVersion,
        expectedUpdatedAt: params?.expectedUpdatedAt,
        reason: params?.reason,
        role: params?.role,
        confirmed: params?.confirmed,
        authorizedToReopen: params?.authorizedToReopen,
      });
    }

    let updatedJob = existingJob;
    let updatedSr = existingSr;
    if (existingJob) {
      const jobPatch: Record<string, unknown> = {};
      if (patch.techId !== undefined) jobPatch.techId = patch.techId;
      if (patch.startHour !== undefined) jobPatch.startHour = patch.startHour;
      if (patch.duration !== undefined) jobPatch.duration = patch.duration;
      if (patch.scheduledDate !== undefined) jobPatch.scheduledDate = patch.scheduledDate;
      if (patch.notes !== undefined) jobPatch.notes = patch.notes;
      if (Object.keys(jobPatch).length > 0) {
        updatedJob = await scheduledJobAPI.updateScheduledJob(existingJob.id, jobPatch, {
          expectedVersion: typeof patch.status === 'string' ? undefined : params?.expectedVersion,
          expectedUpdatedAt: typeof patch.status === 'string' ? undefined : params?.expectedUpdatedAt,
          role: params?.role,
          skipFsmValidation: true,
        });
      }
    }
    if (existingSr) {
      const srPatch: Record<string, unknown> = {};
      if (patch.service !== undefined) srPatch.service = patch.service;
      if (patch.priority !== undefined) srPatch.priority = patch.priority;
      if (patch.location !== undefined) srPatch.location = patch.location;
      if (patch.type !== undefined) srPatch.type = patch.type;
      if (patch.notes !== undefined) srPatch.notes = patch.notes;
      if (patch.assignedTechnicianId !== undefined) srPatch.assignedTechnicianId = patch.assignedTechnicianId;
      if (patch.scheduledDate !== undefined) srPatch.scheduledDate = patch.scheduledDate;
      if (patch.requestTime !== undefined) {
        srPatch.requestTime = patch.requestTime;
      } else if (patch.startHour !== undefined) {
        srPatch.requestTime = resolveRequestTimeForGridHour(
          existingSr.requestTime,
          Number(patch.startHour)
        );
      }
      if (patch.estimatedDuration !== undefined) {
        srPatch.estimatedDuration = patch.estimatedDuration;
      } else if (patch.duration !== undefined) {
        const hrs = Number(patch.duration);
        srPatch.estimatedDuration = `${hrs} ${hrs === 1 ? 'hour' : 'hours'}`;
      }
      if (Object.keys(srPatch).length > 0) {
        updatedSr = await serviceRequestAPI.updateServiceRequest(existingSr.id, srPatch, {
          expectedVersion: existingJob ? undefined : params?.expectedVersion,
          expectedUpdatedAt: existingJob ? undefined : params?.expectedUpdatedAt,
          role: params?.role,
          skipFsmValidation: true,
        });
      }
    }

    const merged: JobSnapshot = {
      ...(updatedSr || {}),
      ...(updatedJob || {}),
      id: (updatedJob || updatedSr).id,
      version: updatedJob?.version ?? updatedSr?.version ?? 1,
      updatedAt: updatedJob?.updatedAt || updatedSr?.updatedAt || new Date().toISOString(),
    };
    broadcastJobSync({ jobId, status: merged.status });
    return { job: updatedJob, serviceRequest: updatedSr, merged };
  }

  const localRes = await runUpdateWithLockController(localStorageJobRepo, {
    jobId,
    patch,
    expectedVersion: params?.expectedVersion,
    expectedUpdatedAt: params?.expectedUpdatedAt,
    reason: params?.reason,
    role: params?.role,
    confirmed: params?.confirmed,
    authorizedToReopen: params?.authorizedToReopen,
  });
  broadcastJobSync({ jobId, status: localRes.merged.status });
  return localRes;
}

export interface TechnicianPhoto {
  id: string;
  url: string;
  name: string;
}

export interface TechnicianComment {
  id: string;
  text: string;
  author: string;
  createdAt: string;
}

export interface TechnicianChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}

export interface JobDetailsPayload {
  id: string;
  serviceRequestId?: string;
  canonicalJobId?: string;
  jobNumber?: string;
  client?: string;
  clientName?: string;
  service?: string;
  serviceName?: string;
  location?: string;
  address?: string;
  phone?: string;
  status?: string;
  startTime?: string;
  endTime?: string;
  technicianId?: string;
  notes?: string;
  technicianPhotos: TechnicianPhoto[];
  photos: TechnicianPhoto[];
  comments: TechnicianComment[];
  comment?: string;
  checklistItems: TechnicianChecklistItem[];
  checklist: TechnicianChecklistItem[];
  [key: string]: any;
}

/**
 * Fetches fully-populated job details including relations: photos, comments, and checklist.
 */
export async function fetchJobDetails(jobId: string): Promise<JobDetailsPayload | null> {
  if (!jobId) return null;
  const job = await scheduledJobAPI.getJobWithRelations(jobId);
  if (!job) return null;

  return {
    ...job,
    version: resolveEffectiveVersion(job),
    updatedAt: job.updatedAt ?? null,
    canonicalJobId: job.canonicalJobId || getCanonicalJobId(job),
    jobNumber: job.jobNumber || formatJobNumber(job),
    photos: job.technicianPhotos || job.photos || [],
    technicianPhotos: job.technicianPhotos || job.photos || [],
    comments: job.comments || [],
    checklist: job.checklistItems || job.checklist || [],
    checklistItems: job.checklistItems || job.checklist || [],
  };
}

/**
 * Uploads a technician photo for a job and persists it to Amplify/S3 and storage cache.
 */
export async function uploadJobPhoto(
  jobId: string,
  photoData: File | Blob | FormData | { name: string; url?: string; dataUrl?: string }
): Promise<TechnicianPhoto> {
  if (!jobId) throw new Error('Job ID is required to upload photo');

  let name = `photo_${Date.now()}.jpg`;
  let url = '';
  let blobToUpload: Blob | null = null;

  if (typeof FormData !== 'undefined' && photoData instanceof FormData) {
    const fileEntry: any = photoData.get('photo') || photoData.get('file');
    if (fileEntry && typeof fileEntry === 'object') {
      if (fileEntry.name) {
        name = fileEntry.name;
      }
      blobToUpload = fileEntry;
    }
  } else if (typeof File !== 'undefined' && photoData instanceof File) {
    name = photoData.name || name;
    blobToUpload = photoData;
  } else if (typeof Blob !== 'undefined' && photoData instanceof Blob) {
    blobToUpload = photoData;
  } else if (typeof photoData === 'object' && photoData !== null) {
    if ('name' in photoData && photoData.name) {
      name = photoData.name;
    }
    if ('url' in photoData && photoData.url) {
      url = photoData.url;
    } else if ('dataUrl' in photoData && photoData.dataUrl) {
      url = photoData.dataUrl;
    }
  }

  // AWS Amplify Storage upload if available
  if (client && (blobToUpload || url)) {
    try {
      const storageModule = await import('aws-amplify/storage');
      if (storageModule && typeof storageModule.uploadData === 'function') {
        const fileObj = blobToUpload || (await (await fetch(url)).blob());
        const cleanName = name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const orgPrefix = activeTenantContext.organizationId
          ? `orgs/${activeTenantContext.organizationId}/`
          : '';
        const uploadRes = await storageModule.uploadData({
          path: `${orgPrefix}jobs/${jobId}/${Date.now()}_${cleanName}`,
          data: fileObj,
          options: {
            contentType: 'image/jpeg',
          },
        }).result;

        url = uploadRes.path || `https://s3.mock-amplify-bucket.amazonaws.com/${uploadRes.path}`;
      }
    } catch {
      // Fallback
    }
  }

  // Fallback to Data URL if url still not set
  if (!url && blobToUpload) {
    url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blobToUpload as Blob);
    });
  }

  if (!url) {
    url = `https://images.unsplash.com/photo-1581092160607-ee22621dd758?auto=format&fit=crop&w=600&q=80`;
  }

  // Check terminal lock before uploading/attaching photo
  const currentJob = await scheduledJobAPI.getScheduledJob(jobId);
  if (currentJob && isTerminalJobStatus(currentJob.status)) {
    const normalized = normalizeJobStatus(currentJob.status);
    throw new InvalidTransitionError(
      `Cannot upload photos to a '${normalized}' job unless reopened first.`,
      normalized,
      normalized,
      409,
      'TERMINAL_STATUS_LOCKED'
    );
  }

  const newPhoto: TechnicianPhoto = {
    id: `photo-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    url,
    name,
  };

  const currentPhotos = getLocal<TechnicianPhoto[]>(`photos_job_${jobId}`, []);
  const updatedPhotos = [...currentPhotos, newPhoto];
  setLocal(`photos_job_${jobId}`, updatedPhotos);

  // Sync to ScheduledJob notes and first-class JobAttachment model (when deployed)
  try {
    const job = currentJob || (await scheduledJobAPI.getScheduledJob(jobId));
    if (job) {
      const notesObj = parseNotesObject(job.notes);
      notesObj.photos = updatedPhotos;
      notesObj.technicianPhotos = updatedPhotos;
      await scheduledJobAPI.updateScheduledJob(job.id, {
        notes: JSON.stringify(notesObj),
      });
      if (isAmplifyConfigured && client && schemaCapabilities.hasJobAttachment) {
        await (client.models as any).JobAttachment.create({
          scheduledJobId: job.id,
          serviceRequestId: job.serviceRequestId || undefined,
          name: newPhoto.name,
          url: newPhoto.url,
          contentType: 'image/jpeg',
        });
      }
    }
  } catch (err) {
    if (err instanceof JobApiError) throw err;
    console.warn('Could not sync photo to scheduled job notes:', err);
  }

  return newPhoto;
}

/**
 * Deletes a technician photo for a job and updates persistent state.
 */
export async function deleteJobPhoto(
  jobId: string,
  photoId: string
): Promise<{ success: boolean; photoId: string }> {
  if (!jobId) throw new Error('Job ID is required to delete photo');

  const currentJob = await scheduledJobAPI.getScheduledJob(jobId);
  if (currentJob && isTerminalJobStatus(currentJob.status)) {
    const normalized = normalizeJobStatus(currentJob.status);
    throw new InvalidTransitionError(
      `Cannot delete photos on a '${normalized}' job unless reopened first.`,
      normalized,
      normalized,
      409,
      'TERMINAL_STATUS_LOCKED'
    );
  }

  const currentPhotos = getLocal<TechnicianPhoto[]>(`photos_job_${jobId}`, []);
  const photoToDelete = currentPhotos.find((p) => p.id === photoId);
  const updatedPhotos = currentPhotos.filter((p) => p.id !== photoId);
  setLocal(`photos_job_${jobId}`, updatedPhotos);

  if (client && photoToDelete?.url) {
    try {
      const storageModule = await import('aws-amplify/storage');
      if (storageModule && typeof storageModule.remove === 'function') {
        let path = photoToDelete.url;
        if (path.startsWith('http')) {
          const match = path.match(/jobs\/.+/);
          if (match) path = match[0];
        }
        await storageModule.remove({ path });
      }
    } catch {
      // ignore
    }
  }

  try {
    const job = await scheduledJobAPI.getScheduledJob(jobId);
    if (job) {
      const notesObj = parseNotesObject(job.notes);
      notesObj.photos = updatedPhotos;
      notesObj.technicianPhotos = updatedPhotos;
      await scheduledJobAPI.updateScheduledJob(job.id, {
        notes: JSON.stringify(notesObj),
      });
    }
  } catch (err) {
    console.warn('Could not sync photo deletion to scheduled job:', err);
  }

  return { success: true, photoId };
}

/**
 * Adds a technician comment or activity log entry and persists to storage and backend.
 */
export async function addJobComment(
  jobId: string,
  commentData: string | { text: string; author?: string; expectedVersion?: number | null; expectedUpdatedAt?: string | null }
): Promise<TechnicianComment> {
  if (!jobId) throw new Error('Job ID is required to add comment');

  const rawText = typeof commentData === 'string' ? commentData : commentData.text;
  const text = (rawText || '').trim();
  if (!text) {
    throw new Error('Comment cannot be empty or whitespace only');
  }

  const author = typeof commentData === 'object' && commentData.author ? commentData.author : 'Technician';
  const expectedVersion = typeof commentData === 'object' ? commentData.expectedVersion : undefined;
  const expectedUpdatedAt = typeof commentData === 'object' ? commentData.expectedUpdatedAt : undefined;

  const existingJob = await scheduledJobAPI.getScheduledJob(jobId);
  if (existingJob && isTerminalJobStatus(existingJob.status)) {
    const normalized = normalizeJobStatus(existingJob.status);
    throw new InvalidTransitionError(
      `Cannot add notes to a '${normalized}' job unless reopened first.`,
      normalized,
      normalized,
      409,
      'TERMINAL_STATUS_LOCKED'
    );
  }

  const newComment: TechnicianComment = {
    id: `c-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    text,
    author,
    createdAt: new Date().toISOString(),
  };

  try {
    if (existingJob) {
      const notesObj = parseNotesObject(existingJob.notes);
      const existingComments = Array.isArray(notesObj.comments)
        ? notesObj.comments
        : getLocal<TechnicianComment[]>(`comments_job_${jobId}`, []);
      const updatedServerComments = [...existingComments, newComment];
      notesObj.comment = (text || '').trim();
      notesObj.comments = updatedServerComments;
      await scheduledJobAPI.updateScheduledJob(
        existingJob.id,
        { notes: JSON.stringify(notesObj) },
        { expectedVersion, expectedUpdatedAt, skipFsmValidation: true }
      );
      if (isAmplifyConfigured && client && schemaCapabilities.hasJobComment) {
        try {
          await (client.models as any).JobComment.create({
            scheduledJobId: existingJob.id,
            serviceRequestId: existingJob.serviceRequestId || undefined,
            text: newComment.text,
            author: newComment.author,
            authorRole: 'Technician',
          });
        } catch (commentModelErr) {
          console.warn('Could not write JobComment record (continuing with notes sync):', commentModelErr);
        }
      }
      setLocal(`comments_job_${jobId}`, updatedServerComments);
    } else {
      const currentComments = getLocal<TechnicianComment[]>(`comments_job_${jobId}`, []);
      setLocal(`comments_job_${jobId}`, [...currentComments, newComment]);
    }
  } catch (err) {
    if (err instanceof JobApiError) throw err;
    console.warn('Could not sync comment to scheduled job:', err);
  }

  try {
    localStorage.setItem(tenantStorageKey(`comment_job_${jobId}`), (text || '').trim());
  } catch {
    // ignore
  }

  return newComment;
}

/**
 * Updates technician checklist items for a job and persists to storage and backend.
 */
export async function updateChecklist(
  jobId: string,
  checklistData: Array<{ id: string; text: string; checked: boolean }>,
  lockOptions?: { expectedVersion?: number | null; expectedUpdatedAt?: string | null }
): Promise<TechnicianChecklistItem[]> {
  if (!jobId) throw new Error('Job ID is required to update checklist');

  const existingJob = await scheduledJobAPI.getScheduledJob(jobId);
  if (existingJob && isTerminalJobStatus(existingJob.status)) {
    const normalizedStatus = normalizeJobStatus(existingJob.status);
    throw new InvalidTransitionError(
      `Cannot update checklist on a '${normalizedStatus}' job unless reopened first.`,
      normalizedStatus,
      normalizedStatus,
      409,
      'TERMINAL_STATUS_LOCKED'
    );
  }

  const normalized: TechnicianChecklistItem[] = (checklistData || [])
    .filter(
      (item) =>
        item != null &&
        typeof item.text === 'string' &&
        stripInvisibleChars(item.text).trim().length > 0
    )
    .map((item, idx) => ({
      id: String(item.id || `step-${idx + 1}`),
      text: stripInvisibleChars(String(item.text))
        .trim()
        .slice(0, CHECKLIST_STEP_MAX_LENGTH),
      checked: Boolean(item.checked),
    }));

  try {
    if (existingJob) {
      const notesObj = parseNotesObject(existingJob.notes);
      notesObj.checklist = normalized;
      notesObj.checklistItems = normalized;
      await scheduledJobAPI.updateScheduledJob(
        existingJob.id,
        { notes: JSON.stringify(notesObj) },
        {
          expectedVersion: lockOptions?.expectedVersion,
          expectedUpdatedAt: lockOptions?.expectedUpdatedAt,
          skipFsmValidation: true,
        }
      );
      if (existingJob.serviceRequestId && existingJob.serviceRequestId !== jobId) {
        setLocal(`checklist_job_${existingJob.serviceRequestId}`, normalized);
      }
    }
    setLocal(`checklist_job_${jobId}`, normalized);
  } catch (err) {
    if (err instanceof JobApiError) throw err;
    setLocal(`checklist_job_${jobId}`, normalized);
    console.warn('Could not sync checklist to scheduled job:', err);
  }

  return normalized;
}

/**
 * CLIENT OPERATIONS
 */
export const clientAPI = {
  async listClients(tenantOverride?: Partial<ActiveTenantContext>) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      let items: Schema['Client']['type'][];
      if (
        tenant.organizationId &&
        typeof (client.models.Client as any).listClientsByOrganizationId === 'function'
      ) {
        items = await collectAllPages((nextToken) =>
          (client.models.Client as any).listClientsByOrganizationId(
            { organizationId: tenant.organizationId },
            nextToken ? { nextToken } : undefined
          )
        );
      } else {
        const filter = tenant.organizationId
          ? ({ organizationId: { eq: tenant.organizationId } } as any)
          : undefined;
        items = await collectAllPages((nextToken) =>
          client.models.Client.list({
            ...(filter ? { filter } : {}),
            ...(nextToken ? { nextToken } : {}),
          } as any)
        );
      }
      return filterItemsByTenant(items, tenant);
    }
    return getLocal('mock_clients', MOCK_CLIENTS);
  },

  observeClients(
    next: (data: Schema['Client']['type'][]) => void,
    error?: (err: any) => void,
    tenantOverride?: Partial<ActiveTenantContext>
  ) {
    const tenant = resolveTenantContext(tenantOverride);
    if (client) {
      const observeArg = tenant.organizationId
        ? ({ filter: { organizationId: { eq: tenant.organizationId } } } as any)
        : undefined;
      return client.models.Client.observeQuery(observeArg).subscribe({
        next: ({ items }) => next(filterItemsByTenant(items || [], tenant)),
        error: error || ((err) => console.error('Error in Client subscription:', err)),
      });
    }
    const current = getLocal('mock_clients', MOCK_CLIENTS);
    return subscribeMock('Client', next, current);
  },

  async getClient(id: string) {
    if (client) {
      const response = await client.models.Client.get({ id });
      return response.data;
    }
    const list = getLocal('mock_clients', MOCK_CLIENTS);
    return list.find(c => c.id === id) || null;
  },

  async createClient(data: any) {
    const validationError =
      validateRequiredText(data?.name, 'Client name', 2) ||
      validateEmail(data?.email, { required: false }) ||
      validatePhone(data?.phone, { required: false, minDigits: 7, maxDigits: 15 }) ||
      validateNumericField(data?.outstandingBalance, {
        fieldLabel: 'Outstanding balance',
        required: false,
        allowZero: true,
      });
    if (validationError) {
      throw new Error(validationError);
    }

    if (client) {
      const createPayload = sanitizeOptionalContactFields(
        applyTenantFieldsForCreate({ ...data }),
        'create'
      );
      if (!schemaCapabilities.clientHasGpsCoordinates) {
        delete createPayload.gpsCoordinates;
      }
      const response = await client.models.Client.create(createPayload);
      if (response.errors && response.errors.length > 0) {
        throw new Error(response.errors.map((e: any) => e.message).join(', '));
      }
      if (!response.data) {
        throw new Error('Failed to create client record. Please verify your organization permissions.');
      }
      return response.data;
    }
    const list = getLocal('mock_clients', MOCK_CLIENTS);
    const newClient = {
      id: `c-${Math.floor(100 + Math.random() * 900)}`,
      outstandingBalance: '0.00',
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [...list, newClient];
    setLocal('mock_clients', updated);
    notify('Client', updated);
    return newClient;
  },

  async updateClient(id: string, data: any) {
    const validationError =
      (data?.name !== undefined ? validateRequiredText(data.name, 'Client name', 2) : undefined) ||
      (data?.email !== undefined ? validateEmail(data.email, { required: false }) : undefined) ||
      (data?.phone !== undefined
        ? validatePhone(data.phone, { required: false, minDigits: 7, maxDigits: 15 })
        : undefined) ||
      (data?.outstandingBalance !== undefined
        ? validateNumericField(data.outstandingBalance, {
            fieldLabel: 'Outstanding balance',
            required: false,
            allowZero: true,
          })
        : undefined);
    if (validationError) {
      throw new Error(validationError);
    }

    if (client) {
      const updatePayload: any = sanitizeOptionalContactFields({ id, ...data }, 'update');
      if (!schemaCapabilities.clientHasGpsCoordinates) {
        delete updatePayload.gpsCoordinates;
      }
      const response = await client.models.Client.update(updatePayload);
      if (response.errors && response.errors.length > 0) {
        throw new Error(response.errors.map((e: any) => e.message).join(', '));
      }
      if (!response.data) {
        throw new Error('Failed to update client record.');
      }
      return response.data;
    }
    const list = getLocal('mock_clients', MOCK_CLIENTS);
    let updatedItem: any = null;
    const updated = list.map(item => {
      if (item.id === id) {
        updatedItem = { ...item, ...data, updatedAt: new Date().toISOString() };
        return updatedItem;
      }
      return item;
    });
    setLocal('mock_clients', updated);
    notify('Client', updated);
    return updatedItem;
  },

  async deleteClient(id: string) {
    if (client) {
      const response = await client.models.Client.delete({ id });
      if (response.errors && response.errors.length > 0) {
        throw new Error(response.errors.map((e: any) => e.message).join(', '));
      }
      return response.data;
    }
    const list = getLocal('mock_clients', MOCK_CLIENTS);
    const itemToDelete = list.find(c => c.id === id);
    const updated = list.filter(item => item.id !== id);
    setLocal('mock_clients', updated);
    notify('Client', updated);
    return itemToDelete || null;
  },
};

/**
 * USER PROFILE & ROLE OPERATIONS
 */
export const userProfileAPI = {
  async getOwnUserProfileBySub(cognitoSub: string): Promise<Schema['UserProfile']['type'] | null> {
    if (!isAmplifyConfigured || !client || !schemaCapabilities.hasUserProfile || !cognitoSub) {
      return null;
    }
    const pickBest = (items: Array<Schema['UserProfile']['type'] | null | undefined>) =>
      items.find((p) => Boolean(p?.organizationId?.trim())) ?? items[0] ?? null;

    try {
      const model = client.models.UserProfile as any;
      if (typeof model.listUserProfilesByCognitoSub === 'function') {
        const res = await model.listUserProfilesByCognitoSub({ cognitoSub });
        if (Array.isArray(res?.data) && res.data.length > 0) {
          return pickBest(res.data);
        }
      }
      const direct = await client.models.UserProfile.get({ id: cognitoSub });
      if (direct?.data) {
        return direct.data;
      }
      const fallback = await client.models.UserProfile.list({
        filter: { cognitoSub: { eq: cognitoSub } } as any,
      });
      return Array.isArray(fallback.data) && fallback.data.length > 0
        ? pickBest(fallback.data)
        : null;
    } catch {
      return null;
    }
  },

  async listUserProfiles(
    tenantOverride?: Partial<ActiveTenantContext>
  ): Promise<Schema['UserProfile']['type'][]> {
    const tenant = resolveTenantContext(tenantOverride);
    if (isAmplifyConfigured && client) {
      if (!schemaCapabilities.hasUserProfile) {
        throw new Error('UserProfile model is not deployed in the Amplify Data schema.');
      }
      let items: Schema['UserProfile']['type'][];
      if (
        tenant.organizationId &&
        typeof (client.models.UserProfile as any).listUserProfilesByOrganizationId === 'function'
      ) {
        items = await collectAllPages((nextToken) =>
          (client.models.UserProfile as any).listUserProfilesByOrganizationId(
            { organizationId: tenant.organizationId },
            nextToken ? { nextToken } : undefined
          )
        );
      } else {
        const filter = tenant.organizationId
          ? ({ organizationId: { eq: tenant.organizationId } } as any)
          : undefined;
        items = await collectAllPages((nextToken) =>
          client.models.UserProfile.list({
            ...(filter ? { filter } : {}),
            ...(nextToken ? { nextToken } : {}),
          } as any)
        );
      }
      return filterItemsByTenant(items, tenant);
    }
    return getLocal<Schema['UserProfile']['type'][]>('mock_user_profiles', []);
  },

  observeUserProfiles(
    next: (data: Schema['UserProfile']['type'][]) => void,
    error?: (err: unknown) => void,
    tenantOverride?: Partial<ActiveTenantContext>
  ) {
    const tenant = resolveTenantContext(tenantOverride);
    if (isAmplifyConfigured && client && schemaCapabilities.hasUserProfile) {
      const observeArg = tenant.organizationId
        ? ({ filter: { organizationId: { eq: tenant.organizationId } } } as any)
        : undefined;
      return client.models.UserProfile.observeQuery(observeArg).subscribe({
        next: ({ items }) => next(filterItemsByTenant(items || [], tenant)),
        error: error || ((err) => console.error('Error in UserProfile subscription:', err)),
      });
    }
    if (isAmplifyConfigured && client && !schemaCapabilities.hasUserProfile) {
      if (error) {
        error(new Error('UserProfile model is not deployed in the Amplify Data schema.'));
      }
      return { unsubscribe: () => {} };
    }
    const current = getLocal<Schema['UserProfile']['type'][]>('mock_user_profiles', []);
    return subscribeMock('UserProfile', next, current);
  },

  async createUserProfile(data: Partial<Schema['UserProfile']['type']> & { email: string; name: string }) {
    const emailError = validateEmail(data.email, { required: true });
    const nameError = validateRequiredText(data.name, 'Name', 2);
    if (emailError || nameError) {
      throw new Error(emailError || nameError);
    }
    if (isAmplifyConfigured && client) {
      if (!schemaCapabilities.hasUserProfile) {
        throw new Error('UserProfile model is not deployed in the Amplify Data schema.');
      }
      const createPayload = applyTenantFieldsForCreate(data as any);
      if (!schemaCapabilities.userProfileHasCognitoSub) {
        delete createPayload.cognitoSub;
      }
      const response = await client.models.UserProfile.create(createPayload as any);
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;
    }
    const list = getLocal<any[]>('mock_user_profiles', []);
    const created = {
      id: `usr-${Date.now()}`,
      status: 'Active',
      role: 'Technician',
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [...list, created];
    setLocal('mock_user_profiles', updated);
    notify('UserProfile', updated);
    return created;
  },

  async updateUserProfile(id: string, data: Partial<Schema['UserProfile']['type']>) {
    if (isAmplifyConfigured && client) {
      if (!schemaCapabilities.hasUserProfile) {
        throw new Error('UserProfile model is not deployed in the Amplify Data schema.');
      }
      const response = await client.models.UserProfile.update({ id, ...data } as any);
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;
    }
    const list = getLocal<any[]>('mock_user_profiles', []);
    let updatedItem: any = null;
    const updated = list.map((item) => {
      if (item.id === id) {
        updatedItem = { ...item, ...data, updatedAt: new Date().toISOString() };
        return updatedItem;
      }
      return item;
    });
    setLocal('mock_user_profiles', updated);
    notify('UserProfile', updated);
    return updatedItem;
  },

  async deleteUserProfile(id: string) {
    if (isAmplifyConfigured && client) {
      if (!schemaCapabilities.hasUserProfile) {
        throw new Error('UserProfile model is not deployed in the Amplify Data schema.');
      }
      const response = await client.models.UserProfile.delete({ id });
      if (response.errors && response.errors.length > 0) {
        const err: any = new Error(response.errors.map((e: any) => e.message).join(', '));
        err.errors = response.errors;
        throw err;
      }
      return response.data;
    }
    const list = getLocal<any[]>('mock_user_profiles', []);
    const existing = list.find((u) => u.id === id) || null;
    const updated = list.filter((u) => u.id !== id);
    setLocal('mock_user_profiles', updated);
    notify('UserProfile', updated);
    return existing;
  },
};

/**
 * SERVICE HISTORY OPERATIONS
 */
export const serviceHistoryAPI = {
  async listServiceHistory(
    clientId?: string,
    tenantOverride?: Partial<ActiveTenantContext>
  ): Promise<Schema['ServiceHistory']['type'][]> {
    const tenant = resolveTenantContext(tenantOverride);
    if (isAmplifyConfigured && client && schemaCapabilities.hasServiceHistory) {
      const filter: Record<string, any> = {};
      if (clientId) filter.clientId = { eq: clientId };
      if (tenant.organizationId) filter.organizationId = { eq: tenant.organizationId };
      if (tenant.role === 'Technician' && tenant.userSub) {
        filter.technicianOwner = { eq: tenant.userSub };
      }
      const response =
        Object.keys(filter).length > 0
          ? await client.models.ServiceHistory.list({ filter } as any)
          : await client.models.ServiceHistory.list();
      return filterItemsByTenant(response.data || [], tenant);
    }
    const list = getLocal<Schema['ServiceHistory']['type'][]>('mock_service_history', []);
    return clientId ? list.filter((entry) => entry.clientId === clientId) : list;
  },

  async createServiceHistory(
    data: Partial<Schema['ServiceHistory']['type']> & {
      clientId: string;
      technicianId: string;
      service: string;
    }
  ) {
    if (isAmplifyConfigured && client && schemaCapabilities.hasServiceHistory) {
      const resolvedTechOwner =
        data.technicianOwner || (await resolveTechnicianCognitoSub(data.technicianId));
      const createPayload: any = applyTenantFieldsForCreate({
        ...data,
        ...(resolvedTechOwner ? { technicianOwner: resolvedTechOwner } : {}),
      });
      if (!schemaCapabilities.serviceHistoryHasJobLinks) {
        delete createPayload.serviceRequestId;
        delete createPayload.scheduledJobId;
      }
      const response = await client.models.ServiceHistory.create(createPayload as any);
      return response.data;
    }
    const list = getLocal<any[]>('mock_service_history', []);
    const created = {
      id: `hist-${Date.now()}`,
      ...data,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const updated = [...list, created];
    setLocal('mock_service_history', updated);
    notify('ServiceHistory', updated);
    return created;
  },
};

/**
 * ORGANIZATION & TENANT ONBOARDING / INVITE OPERATIONS
 */
export const organizationAPI = {
  async getOrganization(id: string): Promise<Schema['Organization']['type'] | null> {
    if (!id || !isAmplifyConfigured || !client || !schemaCapabilities.hasOrganization) {
      return null;
    }
    try {
      const res = await (client.models as any).Organization.get({ id });
      return res?.data ?? null;
    } catch {
      return null;
    }
  },

  async bootstrapOrganization(input: {
    businessName: string;
    ownerName?: string;
    phone?: string;
  }): Promise<{
    success: boolean;
    organizationId?: string | null;
    organizationName?: string | null;
    orgAdminGroup?: string | null;
    orgTechGroup?: string | null;
    userProfileId?: string | null;
    error?: string | null;
  }> {
    if (!isAmplifyConfigured || !client) {
      throw new Error('Amplify backend is not configured.');
    }
    const mutations = (client as any).mutations;
    if (typeof mutations?.bootstrapOrganization === 'function') {
      const res = await mutations.bootstrapOrganization(input);
      if (res?.errors?.length) {
        throw new Error(res.errors.map((e: any) => e.message).join(', '));
      }
      return res?.data ?? { success: false, error: 'Empty response from bootstrapOrganization' };
    }
    const graphqlRes = await (client as any).graphql({
      query: /* GraphQL */ `
        mutation BootstrapOrganization($businessName: String!, $ownerName: String, $phone: String) {
          bootstrapOrganization(businessName: $businessName, ownerName: $ownerName, phone: $phone) {
            success
            organizationId
            organizationName
            orgAdminGroup
            orgTechGroup
            userProfileId
            error
          }
        }
      `,
      variables: input,
    });
    return (
      graphqlRes?.data?.bootstrapOrganization ?? {
        success: false,
        error: 'bootstrapOrganization mutation is not deployed yet.',
      }
    );
  },

  async inviteOrganizationUser(input: {
    email: string;
    name: string;
    phone?: string;
    role: 'Admin' | 'Dispatcher' | 'Technician';
    specialty?: string;
    permissions?: string[];
  }): Promise<{
    success: boolean;
    organizationId?: string | null;
    userProfileId?: string | null;
    technicianId?: string | null;
    cognitoSub?: string | null;
    temporaryPasswordSent?: boolean | null;
    error?: string | null;
  }> {
    if (!isAmplifyConfigured || !client) {
      throw new Error('Amplify backend is not configured.');
    }
    const mutations = (client as any).mutations;
    if (typeof mutations?.inviteOrganizationUser === 'function') {
      const res = await mutations.inviteOrganizationUser(input);
      if (res?.errors?.length) {
        throw new Error(res.errors.map((e: any) => e.message).join(', '));
      }
      return res?.data ?? { success: false, error: 'Empty response from inviteOrganizationUser' };
    }
    const graphqlRes = await (client as any).graphql({
      query: /* GraphQL */ `
        mutation InviteOrganizationUser(
          $email: String!
          $name: String!
          $phone: String
          $role: String!
          $specialty: String
          $permissions: [String]
        ) {
          inviteOrganizationUser(
            email: $email
            name: $name
            phone: $phone
            role: $role
            specialty: $specialty
            permissions: $permissions
          ) {
            success
            organizationId
            userProfileId
            technicianId
            cognitoSub
            temporaryPasswordSent
            error
          }
        }
      `,
      variables: input,
    });
    return (
      graphqlRes?.data?.inviteOrganizationUser ?? {
        success: false,
        error: 'inviteOrganizationUser mutation is not deployed yet.',
      }
    );
  },
};

export interface SendClientPaymentLinkInput {
  jobId: string;
  amountCents: number;
  currency?: string;
  clientEmail?: string;
  clientName?: string;
  successUrl?: string;
  cancelUrl?: string;
}

export interface SendClientPaymentLinkResult {
  success: boolean;
  statusCode: number;
  code?: string | null;
  error?: string | null;
  paymentLinkId?: string | null;
  paymentLinkUrl?: string | null;
  clientPaymentStatus?: string | null;
  clientPaymentAmountCents?: number | null;
  clientPaymentCurrency?: string | null;
  messageId?: string | null;
  maskedRecipient?: string | null;
  recipientSource?: string | null;
  sesRegion?: string | null;
}

function describeRawResponse(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function extractMutationFailure(err: unknown): SendClientPaymentLinkResult {
  const errObj = err as Record<string, any> | null | undefined;
  const response = errObj?.response ?? errObj?.underlyingError?.response;
  const statusCode =
    typeof response?.status === 'number'
      ? response.status
      : typeof errObj?.statusCode === 'number'
      ? errObj.statusCode
      : 500;
  const rawBody = response?.body ?? response?.data ?? errObj?.errors ?? errObj?.message ?? err;
  console.error('[paymentAPI] sendClientPaymentLink failed', {
    statusCode,
    rawResponse: describeRawResponse(rawBody).slice(0, 1000),
  });
  const firstGraphQlMsg = Array.isArray(errObj?.errors) ? errObj.errors[0]?.message : undefined;
  const message =
    firstGraphQlMsg ||
    (err instanceof Error ? err.message : describeRawResponse(rawBody).slice(0, 300));
  return {
    success: false,
    statusCode,
    code: statusCode === 502 ? 'BAD_GATEWAY' : 'REQUEST_ERROR',
    error: message || 'Failed to call sendClientPaymentLink.',
  };
}

export const paymentAPI = {
  async sendClientPaymentLink(
    input: SendClientPaymentLinkInput
  ): Promise<SendClientPaymentLinkResult> {
    if (!isAmplifyConfigured || !client) {
      return {
        success: false,
        statusCode: 503,
        code: 'BACKEND_UNAVAILABLE',
        error: 'Amplify backend is not configured.',
      };
    }

    try {
      const mutations = (client as any).mutations;
      if (typeof mutations?.sendClientPaymentLink === 'function') {
        const res = await mutations.sendClientPaymentLink(input);
        if (res?.errors?.length) {
          console.error('[paymentAPI] sendClientPaymentLink GraphQL errors', {
            rawResponse: describeRawResponse(res).slice(0, 1000),
          });
          return {
            success: false,
            statusCode: 500,
            code: 'GRAPHQL_ERROR',
            error: res.errors.map((e: any) => e.message).join(', '),
          };
        }
        if (res?.data) {
          broadcastJobSync({ jobId: input.jobId, source: 'sendClientPaymentLink' });
          return res.data as SendClientPaymentLinkResult;
        }
        console.warn('[paymentAPI] sendClientPaymentLink empty response', {
          rawResponse: describeRawResponse(res).slice(0, 1000),
        });
      }

      const graphqlRes = await (client as any).graphql({
        query: /* GraphQL */ `
          mutation SendClientPaymentLink(
            $jobId: String!
            $amountCents: Int!
            $currency: String
            $clientEmail: String
            $clientName: String
            $successUrl: String
            $cancelUrl: String
          ) {
            sendClientPaymentLink(
              jobId: $jobId
              amountCents: $amountCents
              currency: $currency
              clientEmail: $clientEmail
              clientName: $clientName
              successUrl: $successUrl
              cancelUrl: $cancelUrl
            ) {
              success
              statusCode
              code
              error
              paymentLinkId
              paymentLinkUrl
              clientPaymentStatus
              clientPaymentAmountCents
              clientPaymentCurrency
              messageId
              maskedRecipient
              recipientSource
              sesRegion
            }
          }
        `,
        variables: input,
      });

      if (graphqlRes?.errors?.length) {
        console.error('[paymentAPI] sendClientPaymentLink GraphQL errors', {
          rawResponse: describeRawResponse(graphqlRes).slice(0, 1000),
        });
        return {
          success: false,
          statusCode: 500,
          code: 'GRAPHQL_ERROR',
          error: graphqlRes.errors.map((e: any) => e.message).join(', '),
        };
      }

      const result = graphqlRes?.data?.sendClientPaymentLink as
        | SendClientPaymentLinkResult
        | undefined;
      if (result?.success) {
        broadcastJobSync({ jobId: input.jobId, source: 'sendClientPaymentLink' });
      }
      return (
        result ?? {
          success: false,
          statusCode: 501,
          code: 'NOT_DEPLOYED',
          error: 'sendClientPaymentLink mutation is not deployed yet.',
        }
      );
    } catch (err) {
      return extractMutationFailure(err);
    }
  },
};
