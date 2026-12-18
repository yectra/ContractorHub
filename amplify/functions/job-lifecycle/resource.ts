import { defineFunction } from '@aws-amplify/backend';
import { Function as LambdaFunction, Runtime, Code } from 'aws-cdk-lib/aws-lambda';

/**
 * Job-Lifecycle Lambda function resource.
 *
 * Uses CDK inline code provider (matching send-notification) to avoid Windows
 * EPERM bundling issues while running full FSM + DynamoDB optimistic concurrency
 * checks on Node.js 20.x runtime.
 */
export const jobLifecycle = defineFunction(
  (scope) =>
    new LambdaFunction(scope, 'job-lifecycle-lambda', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      environment: {
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
      },
      code: Code.fromInline(`
const { DynamoDBClient, GetItemCommand, UpdateItemCommand, ScanCommand } = require('@aws-sdk/client-dynamodb');

const ddb = new DynamoDBClient({});

const JOB_STATUS_TRANSITIONS = {
  Unassigned: ['Scheduled', 'Cancelled'],
  Scheduled: ['InProgress', 'Cancelled', 'Unassigned'],
  InProgress: ['Completed', 'Cancelled'],
  Completed: ['Reopened'],
  Cancelled: ['Reopened'],
  Reopened: ['InProgress', 'Scheduled', 'Cancelled'],
};

function normalizeJobStatus(status) {
  if (!status) return 'Scheduled';
  const s = String(status).trim();
  if (s === 'Assigned') return 'Scheduled';
  if (s === 'In Progress') return 'InProgress';
  if (s === 'Canceled') return 'Cancelled';
  return s;
}

function toScheduledJobStatus(c) {
  return c === 'Unassigned' ? 'Scheduled' : c;
}

function toServiceRequestStatus(c) {
  return c === 'Scheduled' ? 'Assigned' : c;
}

function fromAttr(item) {
  if (!item) return null;
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if (v.S !== undefined) out[k] = v.S;
    else if (v.N !== undefined) out[k] = Number(v.N);
    else if (v.BOOL !== undefined) out[k] = v.BOOL;
    else if (v.NULL) out[k] = null;
  }
  return out;
}

function validateTransition(currentStatus, targetStatus, opts) {
  const from = normalizeJobStatus(currentStatus);
  const to = normalizeJobStatus(targetStatus);
  if (from === to) {
    if (opts.allowSameStatus) return { valid: true, from, to };
    return { valid: false, statusCode: 422, code: 'INVALID_STATUS_TRANSITION', error: 'Job is already in ' + from + ' status.' };
  }
  const allowed = JOB_STATUS_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    const isTerminal = from === 'Completed' || from === 'Cancelled';
    return {
      valid: false,
      statusCode: isTerminal ? 409 : 422,
      code: isTerminal ? 'TERMINAL_STATUS_LOCKED' : 'INVALID_STATUS_TRANSITION',
      error: 'Invalid status transition from ' + from + ' to ' + to + '. Allowed: ' + (allowed.join(', ') || 'None'),
    };
  }
  if ((from === 'Completed' || from === 'Cancelled') && to === 'Reopened') {
    if (opts.role !== 'Admin' && !opts.authorizedToReopen) {
      return { valid: false, statusCode: 422, code: 'UNAUTHORIZED_TRANSITION', error: 'Reopening requires Dispatcher/Admin authorization.' };
    }
  }
  if (to === 'Cancelled' && opts.role === 'Technician' && !opts.authorizedToCancel) {
    return { valid: false, statusCode: 422, code: 'UNAUTHORIZED_TRANSITION', error: 'Job cancellation requires Dispatcher/Admin authorization.' };
  }
  if ((to === 'Unassigned' || to === 'Scheduled') && opts.role === 'Technician') {
    return { valid: false, statusCode: 422, code: 'UNAUTHORIZED_TRANSITION', error: 'Rescheduling or unassigning requires Dispatcher/Admin authorization.' };
  }
  if ((to === 'Cancelled' || to === 'Reopened') && !(opts.reason || '').trim()) {
    return { valid: false, statusCode: 422, code: 'REASON_REQUIRED', error: 'A reason is required when transitioning to ' + to + '.' };
  }
  if ((to === 'Completed' || to === 'Cancelled' || to === 'Reopened') && opts.confirmed === false) {
    return { valid: false, statusCode: 422, code: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation is required for ' + to + '.' };
  }
  return { valid: true, from, to };
}

async function getItemById(tableName, id) {
  if (!tableName || !id) return null;
  const res = await ddb.send(new GetItemCommand({ TableName: tableName, Key: { id: { S: id } } }));
  return fromAttr(res.Item);
}

async function findScheduledJob(tableName, id) {
  const direct = await getItemById(tableName, id);
  if (direct) return direct;
  if (!tableName) return null;
  const scan = await ddb.send(new ScanCommand({
    TableName: tableName,
    FilterExpression: 'serviceRequestId = :srId',
    ExpressionAttributeValues: { ':srId': { S: id } },
    Limit: 1,
  }));
  return scan.Items && scan.Items.length > 0 ? fromAttr(scan.Items[0]) : null;
}

function extractTenantContext(identity) {
  const groups = Array.isArray(identity && identity.groups) ? identity.groups : [];
  const claims = (identity && identity.claims) || {};
  const sub = (identity && identity.sub) || claims.sub || null;

  let orgIdFromGroup = null;
  let isOrgAdmin = false;
  let isOrgTech = false;

  for (const rawGroup of groups) {
    const g = String(rawGroup || '').trim();
    const adminMatch = g.match(/^org:([^:]+):admin$/);
    if (adminMatch) {
      orgIdFromGroup = adminMatch[1];
      isOrgAdmin = true;
    }
    const techMatch = g.match(/^org:([^:]+):tech$/);
    if (techMatch) {
      if (!orgIdFromGroup) orgIdFromGroup = techMatch[1];
      isOrgTech = true;
    }
  }

  const claimOrgId =
    (typeof claims.organizationId === 'string' && claims.organizationId.trim()) ||
    (typeof claims['custom:organizationId'] === 'string' && claims['custom:organizationId'].trim()) ||
    null;

  const organizationId = orgIdFromGroup || claimOrgId;
  // Never trust client-supplied args.userRole to escalate privileges
  const role = isOrgAdmin ? 'Admin' : isOrgTech ? 'Technician' : null;

  return { organizationId, role, sub, isOrgAdmin, isOrgTech };
}

exports.handler = async (event) => {
  const scheduledTable = process.env.SCHEDULED_JOB_TABLE;
  const srTable = process.env.SERVICE_REQUEST_TABLE;
  const args = event && event.arguments ? event.arguments : {};
  const fieldName = (event && event.info && event.info.fieldName) || (event && event.fieldName);
  const tenant = extractTenantContext(event && event.identity);
  const role = tenant.role || 'Technician';

  try {
    if (!tenant.organizationId || !tenant.role) {
      return {
        success: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        error: 'Missing organization claim. Please refresh your session.',
        jobJson: null,
        latestJobJson: null,
      };
    }

    const jobId = String(args.jobId || '');
    const existingJob = await findScheduledJob(scheduledTable, jobId);
    const existingSr = await getItemById(srTable, (existingJob && existingJob.serviceRequestId) || jobId);
    const primary = existingJob || existingSr;

    if (!primary) {
      return { success: false, statusCode: 404, code: 'NOT_FOUND', error: 'Job not found', jobJson: null, latestJobJson: null };
    }

    // Cross-tenant enforcement: reject if record belongs to another organization or lacks organizationId
    if (
      (existingJob && existingJob.organizationId !== tenant.organizationId) ||
      (existingSr && existingSr.organizationId !== tenant.organizationId)
    ) {
      return {
        success: false,
        statusCode: 403,
        code: 'FORBIDDEN',
        error: 'You are not authorized to access or modify jobs outside your organization.',
        jobJson: null,
        latestJobJson: null,
      };
    }

    // Technician-only ownership enforcement within the organization
    if (role === 'Technician') {
      const ownsJob =
        (existingJob && existingJob.technicianOwner && existingJob.technicianOwner === tenant.sub) ||
        (existingSr && existingSr.assignedTechnicianOwner && existingSr.assignedTechnicianOwner === tenant.sub);
      if (!ownsJob) {
        return {
          success: false,
          statusCode: 403,
          code: 'FORBIDDEN',
          error: 'Technicians may only update jobs assigned to them.',
          jobJson: null,
          latestJobJson: null,
        };
      }
    }

    const latestMerged = { ...(existingSr || {}), ...(existingJob || {}), version: (primary.version || 1) };

    const expectedVersion = args.expectedVersion;
    const expectedUpdatedAt = args.expectedUpdatedAt;
    const actualVersion = primary.version || 1;

    if ((expectedVersion !== undefined && expectedVersion !== null && actualVersion !== expectedVersion) ||
        (expectedUpdatedAt && primary.updatedAt && primary.updatedAt !== expectedUpdatedAt)) {
      return {
        success: false,
        statusCode: 409,
        code: 'VERSION_CONFLICT',
        error: 'This job was modified by another user. Please reload the latest state.',
        jobJson: null,
        latestJobJson: JSON.stringify(latestMerged),
      };
    }

    const isStatusMutation = fieldName === 'transitionJobStatus';
    const patch = isStatusMutation
      ? { status: args.targetStatus }
      : JSON.parse(args.patchJson || '{}');

    if (patch.status !== undefined) {
      const check = validateTransition(primary.status, patch.status, {
        role,
        reason: args.reason || patch.statusReason,
        confirmed: args.confirmed !== false && patch.confirmed !== false,
        allowSameStatus: !isStatusMutation,
      });
      if (!check.valid) {
        return {
          success: false,
          statusCode: check.statusCode,
          code: check.code,
          error: check.error,
          jobJson: null,
          latestJobJson: JSON.stringify(latestMerged),
        };
      }
    }

    const nowIso = new Date().toISOString();
    const nextVersion = actualVersion + 1;

    if (existingJob && scheduledTable) {
      const targetJobStatus = patch.status ? toScheduledJobStatus(normalizeJobStatus(patch.status)) : existingJob.status;
      const condExpr = existingJob.version !== undefined
        ? 'attribute_exists(id) AND #v = :expV'
        : 'attribute_exists(id)';
      const exprNames = { '#st': 'status', '#ua': 'updatedAt', '#v': 'version' };
      const exprVals = {
        ':st': { S: targetJobStatus },
        ':ua': { S: nowIso },
        ':nv': { N: String(nextVersion) },
      };
      if (existingJob.version !== undefined) {
        exprVals[':expV'] = { N: String(existingJob.version) };
      }

      const sets = ['#st = :st', '#ua = :ua', '#v = :nv'];
      if (args.reason || patch.statusReason) {
        exprNames['#sr'] = 'statusReason';
        exprVals[':sr'] = { S: String(args.reason || patch.statusReason) };
        sets.push('#sr = :sr');
      }
      if (patch.notes !== undefined) {
        exprNames['#nt'] = 'notes';
        exprVals[':nt'] = { S: String(patch.notes) };
        sets.push('#nt = :nt');
      }

      try {
        await ddb.send(new UpdateItemCommand({
          TableName: scheduledTable,
          Key: { id: { S: existingJob.id } },
          UpdateExpression: 'SET ' + sets.join(', '),
          ConditionExpression: condExpr,
          ExpressionAttributeNames: exprNames,
          ExpressionAttributeValues: exprVals,
        }));
      } catch (err) {
        if (err && err.name === 'ConditionalCheckFailedException') {
          const freshJob = await findScheduledJob(scheduledTable, existingJob.id);
          return {
            success: false,
            statusCode: 409,
            code: 'VERSION_CONFLICT',
            error: 'Concurrent update conflict detected while saving.',
            jobJson: null,
            latestJobJson: JSON.stringify(freshJob || latestMerged),
          };
        }
        throw err;
      }
    }

    if (existingSr && srTable) {
      const targetSrStatus = patch.status ? toServiceRequestStatus(normalizeJobStatus(patch.status)) : existingSr.status;
      await ddb.send(new UpdateItemCommand({
        TableName: srTable,
        Key: { id: { S: existingSr.id } },
        UpdateExpression: 'SET #st = :st, #ua = :ua, #v = :nv',
        ExpressionAttributeNames: { '#st': 'status', '#ua': 'updatedAt', '#v': 'version' },
        ExpressionAttributeValues: {
          ':st': { S: targetSrStatus },
          ':ua': { S: nowIso },
          ':nv': { N: String((existingSr.version || 1) + 1) },
        },
      }));
    }

    const updatedMerged = {
      ...latestMerged,
      ...patch,
      status: patch.status ? toScheduledJobStatus(normalizeJobStatus(patch.status)) : latestMerged.status,
      version: nextVersion,
      updatedAt: nowIso,
    };

    return {
      success: true,
      statusCode: 200,
      code: null,
      error: null,
      jobJson: JSON.stringify(updatedMerged),
      latestJobJson: null,
    };
  } catch (err) {
    return {
      success: false,
      statusCode: 500,
      code: 'SERVER_ERROR',
      error: err && err.message ? err.message : 'Internal server error',
      jobJson: null,
      latestJobJson: null,
    };
  }
};
`),
    }),
  {
    resourceGroupName: 'data',
  }
);
