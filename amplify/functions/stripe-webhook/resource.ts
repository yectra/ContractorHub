import { defineFunction } from '@aws-amplify/backend';
import { Function as LambdaFunction, Runtime, Code } from 'aws-cdk-lib/aws-lambda';
import { Duration } from 'aws-cdk-lib';

/**
 * Unauthenticated Stripe webhook endpoint (exposed via Lambda Function URL).
 * Verifies stripe-signature against the raw body, deduplicates events in
 * StripeWebhookEvent, and updates client payment status on the job record.
 */
export const stripeWebhook = defineFunction(
  (scope) =>
    new LambdaFunction(scope, 'stripe-webhook-lambda', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      timeout: Duration.seconds(20),
      environment: {
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
      },
      code: Code.fromInline(`
const crypto = require('node:crypto');
const {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  UpdateItemCommand,
  ScanCommand,
} = require('@aws-sdk/client-dynamodb');
const { SSMClient, GetParametersCommand } = require('@aws-sdk/client-ssm');

const SSM_PLACEHOLDER = '<value will be resolved during runtime>';
const SIGNATURE_TOLERANCE_SECONDS = 300;
const HANDLED_EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
]);

const ddb = new DynamoDBClient({});
const ssm = new SSMClient({});
const secretCache = new Map();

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

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function getHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return '';
}

async function resolveSecret(name) {
  if (secretCache.has(name)) return secretCache.get(name);
  const direct = process.env[name];
  if (direct && direct !== SSM_PLACEHOLDER) {
    secretCache.set(name, direct);
    return direct;
  }
  const rawConfig = process.env.AMPLIFY_SSM_ENV_CONFIG;
  if (!rawConfig) return '';
  let config;
  try {
    config = JSON.parse(rawConfig);
  } catch {
    return '';
  }
  const entry = config && config[name];
  if (!entry) return '';
  const candidates = [entry.path, entry.sharedPath].filter(Boolean);
  if (candidates.length === 0) return '';
  const res = await ssm.send(new GetParametersCommand({
    Names: candidates,
    WithDecryption: true,
  }));
  const params = res.Parameters || [];
  const primary = params.find((p) => p.Name === entry.path && p.Value);
  const fallback = params.find((p) => p.Name === entry.sharedPath && p.Value);
  const value = (primary && primary.Value) || (fallback && fallback.Value) || '';
  if (value) secretCache.set(name, value);
  return value;
}

function verifyStripeSignature(rawBody, sigHeader, secret) {
  if (!sigHeader || !secret) return false;
  const parts = sigHeader.split(',');
  let timestamp = '';
  const signatures = [];
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key === 't') timestamp = val;
    else if (key === 'v1' && val) signatures.push(val);
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || signatures.length === 0) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > SIGNATURE_TOLERANCE_SECONDS) return false;

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(timestamp + '.' + rawBody, 'utf8')
    .digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');

  for (const sigHex of signatures) {
    try {
      const candidateBuf = Buffer.from(sigHex, 'hex');
      if (candidateBuf.length === expectedBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
        return true;
      }
    } catch {
      // Ignore malformed candidate signature
    }
  }
  return false;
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
  let lastKey;
  do {
    const scan = await ddb.send(new ScanCommand({
      TableName: tableName,
      FilterExpression: 'serviceRequestId = :srId',
      ExpressionAttributeValues: { ':srId': { S: id } },
      ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
    }));
    if (scan.Items && scan.Items.length > 0) return fromAttr(scan.Items[0]);
    lastKey = scan.LastEvaluatedKey;
  } while (lastKey);
  return null;
}

async function applyPaymentStatus(tableName, record, nextStatus, sessionId, paidAtIso) {
  if (!tableName || !record || !record.id) return;
  const nowIso = new Date().toISOString();
  const sets = [
    'clientPaymentStatus = :st',
    'stripeCheckoutSessionId = :cs',
    'updatedAt = :ua',
  ];
  const values = {
    ':st': { S: nextStatus },
    ':cs': { S: sessionId || '' },
    ':ua': { S: nowIso },
  };
  let condition = 'attribute_exists(id)';
  if (nextStatus === 'PAID') {
    sets.push('clientPaidAt = :pa');
    values[':pa'] = { S: paidAtIso };
  } else {
    // Do not regress an already PAID job to FAILED
    condition = 'attribute_exists(id) AND (attribute_not_exists(clientPaymentStatus) OR clientPaymentStatus <> :paidStatus)';
    values[':paidStatus'] = { S: 'PAID' };
  }
  try {
    await ddb.send(new UpdateItemCommand({
      TableName: tableName,
      Key: { id: { S: record.id } },
      UpdateExpression: 'SET ' + sets.join(', '),
      ConditionExpression: condition,
      ExpressionAttributeValues: values,
    }));
  } catch (err) {
    if (err && err.name === 'ConditionalCheckFailedException' && nextStatus === 'FAILED') {
      return;
    }
    throw err;
  }
}

exports.handler = async (event) => {
  const scheduledTable = process.env.SCHEDULED_JOB_TABLE;
  const srTable = process.env.SERVICE_REQUEST_TABLE;
  const webhookTable = process.env.WEBHOOK_EVENT_TABLE;

  const method = (event && event.requestContext && event.requestContext.http && event.requestContext.http.method)
    || (event && event.httpMethod)
    || 'POST';
  if (method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  const rawBody = event && event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : String((event && event.body) || '');

  const sigHeader = getHeader(event && event.headers, 'stripe-signature');
  let webhookSecret;
  try {
    webhookSecret = await resolveSecret('STRIPE_WEBHOOK_SECRET');
  } catch (err) {
    console.error('[stripeWebhook] Failed to load webhook secret:', err);
    return jsonResponse(500, { error: 'Webhook secret unavailable' });
  }

  if (!verifyStripeSignature(rawBody, sigHeader, webhookSecret)) {
    return jsonResponse(400, { error: 'Invalid stripe-signature header' });
  }

  let stripeEvent;
  try {
    stripeEvent = JSON.parse(rawBody);
  } catch {
    return jsonResponse(400, { error: 'Malformed JSON body' });
  }

  const eventId = stripeEvent && stripeEvent.id ? String(stripeEvent.id) : '';
  const eventType = stripeEvent && stripeEvent.type ? String(stripeEvent.type) : '';
  if (!eventId || !eventType) {
    return jsonResponse(400, { error: 'Missing event id or type' });
  }

  if (!HANDLED_EVENTS.has(eventType)) {
    return jsonResponse(200, { received: true, ignored: true, type: eventType });
  }

  const session = (stripeEvent.data && stripeEvent.data.object) || {};
  const metadata = session.metadata || {};
  const orgId = String(metadata.organizationId || '').trim();
  const jobId = String(metadata.jobId || '').trim();
  const scheduledJobIdMeta = String(metadata.scheduledJobId || '').trim();
  const serviceRequestIdMeta = String(metadata.serviceRequestId || '').trim();

  // Atomically claim eventId for idempotency
  const nowIso = new Date().toISOString();
  if (webhookTable) {
    try {
      const item = {
        eventId: { S: eventId },
        eventType: { S: eventType },
        status: { S: 'PROCESSED' },
        processedAt: { S: nowIso },
        __typename: { S: 'StripeWebhookEvent' },
      };
      if (orgId) {
        item.organizationId = { S: orgId };
        item.orgAdminGroup = { S: 'org:' + orgId + ':admin' };
      }
      if (jobId) item.jobId = { S: jobId };

      await ddb.send(new PutItemCommand({
        TableName: webhookTable,
        Item: item,
        ConditionExpression: 'attribute_not_exists(eventId)',
      }));
    } catch (err) {
      if (err && err.name === 'ConditionalCheckFailedException') {
        return jsonResponse(200, { received: true, duplicate: true, eventId });
      }
      console.error('[stripeWebhook] Idempotency write failed:', err);
      return jsonResponse(500, { error: 'Failed to record webhook event' });
    }
  }

  try {
    if (!orgId || !jobId) {
      return jsonResponse(200, { received: true, ignored: true, reason: 'missing_metadata' });
    }

    if (eventType === 'checkout.session.completed' && session.payment_status && session.payment_status !== 'paid') {
      return jsonResponse(200, { received: true, awaitingAsyncPayment: true, eventId });
    }

    const nextStatus = eventType === 'checkout.session.async_payment_failed' ? 'FAILED' : 'PAID';
    const existingJob = await findScheduledJob(scheduledTable, scheduledJobIdMeta || jobId);
    const existingSr = await getItemById(
      srTable,
      serviceRequestIdMeta || (existingJob && existingJob.serviceRequestId) || jobId
    );

    if (!existingJob && !existingSr) {
      console.warn('[stripeWebhook] Job not found for event:', { eventId, orgId, jobId });
      return jsonResponse(404, { error: 'Job record not found' });
    }

    if (
      (existingJob && existingJob.organizationId !== orgId) ||
      (existingSr && existingSr.organizationId !== orgId)
    ) {
      console.warn('[stripeWebhook] Organization mismatch for event:', { eventId, orgId, jobId });
      return jsonResponse(403, { error: 'Organization mismatch' });
    }

    const sessionId = session.id ? String(session.id) : '';
    const paidAtIso = new Date().toISOString();

    if (existingJob && scheduledTable) {
      await applyPaymentStatus(scheduledTable, existingJob, nextStatus, sessionId, paidAtIso);
    }
    if (existingSr && srTable) {
      await applyPaymentStatus(srTable, existingSr, nextStatus, sessionId, paidAtIso);
    }

    return jsonResponse(200, {
      received: true,
      eventId,
      jobId,
      clientPaymentStatus: nextStatus,
    });
  } catch (err) {
    console.error('[stripeWebhook] Processing error:', err);
    if (webhookTable) {
      try {
        await ddb.send(new DeleteItemCommand({
          TableName: webhookTable,
          Key: { eventId: { S: eventId } },
        }));
      } catch (cleanupErr) {
        console.warn('[stripeWebhook] Failed to release event lock:', cleanupErr);
      }
    }
    return jsonResponse(500, { error: 'Webhook processing failed' });
  }
};
`),
    }),
  {
    resourceGroupName: 'data',
  }
);
