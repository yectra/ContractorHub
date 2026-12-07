/**
 * Backend Job Lifecycle Lambda Handler (TypeScript Controller Reference)
 *
 * Enforces:
 * - Explicit Finite State Machine (FSM) status transitions (409 / 422 on invalid jump)
 * - Optimistic Concurrency Control (`version` / `updatedAt` check, 409 Conflict + latestJob)
 * - Supports both AppSync GraphQL mutations and API Gateway REST PATCH /jobs/:id endpoints
 */
import {
  handleJobDetailsPatchEndpoint,
  handleJobStatusPatchEndpoint,
  type JobPersistenceAdapter,
} from '../../../src/services/jobController';
import type { ActorRole } from '../../../src/utils/jobStateMachine';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'OPTIONS,PATCH,PUT,POST',
};

export interface LifecycleEvent {
  fieldName?: string;
  info?: { fieldName?: string };
  arguments?: Record<string, unknown>;
  identity?: {
    groups?: string[];
    claims?: Record<string, unknown>;
  };
  rawPath?: string;
  path?: string;
  requestContext?: { http?: { method?: string } };
  httpMethod?: string;
  body?: string | Record<string, unknown>;
  headers?: Record<string, string>;
}

function resolveActorRole(event: LifecycleEvent): ActorRole {
  const groups = event.identity?.groups || [];
  const lowerGroups = groups.map((g) => g.toLowerCase());
  if (lowerGroups.includes('admin') || lowerGroups.includes('dispatcher')) {
    return 'Admin';
  }
  if (lowerGroups.includes('technician') || lowerGroups.includes('tech')) {
    return 'Technician';
  }
  const argRole = event.arguments?.userRole;
  if (argRole === 'Admin' || argRole === 'Technician') {
    return argRole;
  }
  return undefined;
}

export function createJobLifecycleHandler(adapter: JobPersistenceAdapter) {
  return async (event: LifecycleEvent) => {
    const method = event?.requestContext?.http?.method || event?.httpMethod;
    if (method === 'OPTIONS') {
      return { statusCode: 204, headers: CORS_HEADERS, body: '' };
    }

    // 1. AppSync GraphQL Custom Mutation Handler
    if (event && event.arguments) {
      const fieldName = event.info?.fieldName || event.fieldName;
      const args = event.arguments;
      const role = resolveActorRole(event);

      if (fieldName === 'transitionJobStatus') {
        const res = await handleJobStatusPatchEndpoint(adapter, {
          jobId: String(args.jobId || ''),
          targetStatus: String(args.targetStatus || ''),
          expectedVersion:
            typeof args.expectedVersion === 'number' ? args.expectedVersion : null,
          expectedUpdatedAt:
            typeof args.expectedUpdatedAt === 'string'
              ? args.expectedUpdatedAt
              : null,
          reason: typeof args.reason === 'string' ? args.reason : null,
          role,
          confirmed: args.confirmed === undefined ? true : Boolean(args.confirmed),
          authorizedToReopen: role === 'Admin',
        });

        const payload = res.body as Record<string, unknown>;
        return {
          success: res.statusCode === 200,
          statusCode: res.statusCode,
          code: (payload.code as string) || null,
          error: (payload.error as string) || null,
          jobJson: payload.job ? JSON.stringify(payload.job) : null,
          latestJobJson: payload.latestJob
            ? JSON.stringify(payload.latestJob)
            : null,
        };
      }

      if (fieldName === 'updateJobWithLock') {
        const patch =
          typeof args.patchJson === 'string'
            ? (JSON.parse(args.patchJson) as Record<string, unknown>)
            : {};

        const res = await handleJobDetailsPatchEndpoint(adapter, {
          jobId: String(args.jobId || ''),
          patch,
          expectedVersion:
            typeof args.expectedVersion === 'number' ? args.expectedVersion : null,
          expectedUpdatedAt:
            typeof args.expectedUpdatedAt === 'string'
              ? args.expectedUpdatedAt
              : null,
          reason: typeof patch.statusReason === 'string' ? patch.statusReason : null,
          role,
          confirmed: Boolean(patch.confirmed ?? true),
          authorizedToReopen: role === 'Admin',
        });

        const payload = res.body as Record<string, unknown>;
        return {
          success: res.statusCode === 200,
          statusCode: res.statusCode,
          code: (payload.code as string) || null,
          error: (payload.error as string) || null,
          jobJson: payload.job ? JSON.stringify(payload.job) : null,
          latestJobJson: payload.latestJob
            ? JSON.stringify(payload.latestJob)
            : null,
        };
      }
    }

    // 2. HTTP / API Gateway PATCH /jobs/:id/status or PATCH /jobs/:id
    const path = event?.rawPath || event?.path || '';
    const parsedBody =
      typeof event?.body === 'string'
        ? (JSON.parse(event.body || '{}') as Record<string, unknown>)
        : ((event?.body || {}) as Record<string, unknown>);

    const role =
      parsedBody.role === 'Admin' || parsedBody.role === 'Technician'
        ? parsedBody.role
        : resolveActorRole(event);

    if (path.endsWith('/status') && (method === 'PATCH' || method === 'PUT')) {
      const segments = path.split('/').filter(Boolean);
      const jobId =
        String(parsedBody.jobId || '') ||
        (segments.length >= 2 ? segments[segments.length - 2] : '');

      const res = await handleJobStatusPatchEndpoint(adapter, {
        jobId,
        targetStatus: String(parsedBody.targetStatus || parsedBody.status || ''),
        expectedVersion:
          typeof parsedBody.expectedVersion === 'number'
            ? parsedBody.expectedVersion
            : typeof parsedBody.version === 'number'
            ? parsedBody.version
            : null,
        expectedUpdatedAt:
          typeof parsedBody.expectedUpdatedAt === 'string'
            ? parsedBody.expectedUpdatedAt
            : typeof parsedBody.updatedAt === 'string'
            ? parsedBody.updatedAt
            : null,
        reason: typeof parsedBody.reason === 'string' ? parsedBody.reason : null,
        role,
        confirmed:
          parsedBody.confirmed === undefined ? true : Boolean(parsedBody.confirmed),
        authorizedToReopen: role === 'Admin',
      });

      return {
        statusCode: res.statusCode,
        headers: CORS_HEADERS,
        body: JSON.stringify(res.body),
      };
    }

    if (path.includes('/jobs/') && (method === 'PATCH' || method === 'PUT')) {
      const segments = path.split('/').filter(Boolean);
      const jobId =
        String(parsedBody.jobId || '') ||
        (segments.length >= 1 ? segments[segments.length - 1] : '');

      const res = await handleJobDetailsPatchEndpoint(adapter, {
        jobId,
        patch: parsedBody,
        expectedVersion:
          typeof parsedBody.expectedVersion === 'number'
            ? parsedBody.expectedVersion
            : typeof parsedBody.version === 'number'
            ? parsedBody.version
            : null,
        expectedUpdatedAt:
          typeof parsedBody.expectedUpdatedAt === 'string'
            ? parsedBody.expectedUpdatedAt
            : typeof parsedBody.updatedAt === 'string'
            ? parsedBody.updatedAt
            : null,
        reason: typeof parsedBody.reason === 'string' ? parsedBody.reason : null,
        role,
        confirmed:
          parsedBody.confirmed === undefined ? true : Boolean(parsedBody.confirmed),
        authorizedToReopen: role === 'Admin',
      });

      return {
        statusCode: res.statusCode,
        headers: CORS_HEADERS,
        body: JSON.stringify(res.body),
      };
    }

    return {
      statusCode: 404,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: 'Route not found' }),
    };
  };
}
