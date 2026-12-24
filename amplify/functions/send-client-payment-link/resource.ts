import { defineFunction } from '@aws-amplify/backend';
import { Function as LambdaFunction, Runtime, Code } from 'aws-cdk-lib/aws-lambda';
import { Duration } from 'aws-cdk-lib';

/**
 * Admin/Dispatcher-only Lambda that creates a Stripe Payment Link for a completed
 * job and emails it to the client using the existing AWS SES sender pattern.
 */
export const sendClientPaymentLink = defineFunction(
  (scope) =>
    new LambdaFunction(scope, 'send-client-payment-link-lambda', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      timeout: Duration.seconds(30),
      environment: {
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
        FROM_EMAIL: process.env.FROM_EMAIL || 'kumar@yectra.com',
        FROM_NAME: process.env.FROM_NAME || 'ContractorHub Dispatch',
        SES_REGION: process.env.AWS_REGION || 'us-east-1',
      },
      code: Code.fromInline(`
const { DynamoDBClient, GetItemCommand, UpdateItemCommand, ScanCommand, QueryCommand } = require('@aws-sdk/client-dynamodb');
const { SESClient, SendEmailCommand } = require('@aws-sdk/client-ses');
const { SSMClient, GetParametersCommand } = require('@aws-sdk/client-ssm');

const VERIFIED_SYSTEM_FROM_EMAIL = 'kumar@yectra.com';
const SSM_PLACEHOLDER = '<value will be resolved during runtime>';
const EMAIL_REGEX = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;
const SES_REGION = process.env.SES_REGION || process.env.AWS_REGION || 'us-east-1';

const ddb = new DynamoDBClient({});
const ses = new SESClient({
  region: SES_REGION,
});
const ssm = new SSMClient({});
const secretCache = new Map();

function isValidEmail(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 254) return false;
  if (/[\\r\\n]/.test(trimmed)) return false;
  if (!EMAIL_REGEX.test(trimmed)) return false;
  const parts = trimmed.split('@');
  if (parts.length !== 2) return false;
  const local = parts[0];
  const domain = parts[1];
  if (!local || !domain || local.length > 64) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  return true;
}

function maskEmail(value) {
  if (typeof value !== 'string') return '(invalid)';
  const trimmed = value.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '(invalid)';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  if (!domain) return '(invalid)';
  return local.charAt(0) + '***@' + domain;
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

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderDisplayName(value) {
  return String(value || '')
    .replace(/["<>\\r\\n\\t]/g, '')
    .replace(/\\s{2,}/g, ' ')
    .trim()
    .slice(0, 100);
}

function resolveVerifiedSenderEmail() {
  const configured = (process.env.FROM_EMAIL || VERIFIED_SYSTEM_FROM_EMAIL).trim();
  const match = configured.match(/<([^>]+)>/);
  const extracted = (match ? match[1] : configured).trim().toLowerCase();
  // Always enforce the verified system sender address for SES Source
  return extracted === VERIFIED_SYSTEM_FROM_EMAIL ? VERIFIED_SYSTEM_FROM_EMAIL : VERIFIED_SYSTEM_FROM_EMAIL;
}

function formatSenderAddress(displayName) {
  const cleanVerifiedEmail = resolveVerifiedSenderEmail();
  const fallbackName = sanitizeHeaderDisplayName(process.env.FROM_NAME) || 'ContractorHub Dispatch';
  const sanitizedName = sanitizeHeaderDisplayName(displayName) || fallbackName;
  return {
    source: '"' + sanitizedName + '" <' + cleanVerifiedEmail + '>',
    displayName: sanitizedName,
  };
}

async function resolveOrganizationMeta(orgTable, orgId) {
  if (!orgTable || !orgId) return { name: '', replyToEmail: '' };
  try {
    const org = await getItemById(orgTable, orgId);
    if (!org) return { name: '', replyToEmail: '' };
    const name = typeof org.name === 'string' ? org.name.trim() : '';
    const rawReplyTo = [org.replyToEmail, org.contactEmail, org.email]
      .find((candidate) => typeof candidate === 'string' && isValidEmail(candidate));
    return {
      name,
      replyToEmail: rawReplyTo ? rawReplyTo.trim() : '',
    };
  } catch (err) {
    console.warn('[sendClientPaymentLink] Organization lookup warning:', err && err.message ? err.message : err);
    return { name: '', replyToEmail: '' };
  }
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

function extractTenantContext(identity) {
  const groups = Array.isArray(identity && identity.groups) ? identity.groups : [];
  const claims = (identity && identity.claims) || {};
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

  return {
    organizationId: orgIdFromGroup || claimOrgId,
    isOrgAdmin,
    isOrgTech,
  };
}

function formatMoney(amountCents, currency) {
  const code = String(currency || 'usd').toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(amountCents / 100);
  } catch {
    return code + ' ' + (amountCents / 100).toFixed(2);
  }
}

function isSafeRedirectUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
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

async function resolveClientEmail(clientTable, orgId, clientName, providedEmail) {
  const hasProvided = providedEmail !== undefined && providedEmail !== null && String(providedEmail).trim() !== '';
  if (hasProvided) {
    const direct = String(providedEmail).trim();
    if (!isValidEmail(direct)) {
      return { email: '', name: clientName || '', source: 'request_arg', invalidProvided: true };
    }
    return { email: direct, name: clientName || '', source: 'request_arg', invalidProvided: false };
  }
  if (!clientTable || !orgId || !clientName) {
    return { email: '', name: clientName || '', source: 'none', invalidProvided: false };
  }

  const targetLower = String(clientName).trim().toLowerCase();
  try {
    let lastKey;
    do {
      const res = await ddb.send(new QueryCommand({
        TableName: clientTable,
        IndexName: 'clientsByOrganizationId',
        KeyConditionExpression: 'organizationId = :orgId',
        ExpressionAttributeValues: { ':orgId': { S: orgId } },
        ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
      }));
      for (const raw of res.Items || []) {
        const c = fromAttr(raw);
        if (!c || !c.name) continue;
        if (String(c.name).trim().toLowerCase() === targetLower && c.email) {
          if (isValidEmail(c.email)) {
            return { email: c.email.trim(), name: c.name, source: 'client_record', invalidProvided: false };
          }
          return { email: '', name: c.name, source: 'client_record', invalidProvided: true };
        }
      }
      lastKey = res.LastEvaluatedKey;
    } while (lastKey);
  } catch (err) {
    console.warn('[sendClientPaymentLink] Client lookup warning:', err && err.message ? err.message : err);
  }
  return { email: '', name: clientName || '', source: 'none', invalidProvided: false };
}

async function createStripePaymentLink({ secretKey, amountCents, currency, jobTitle, jobSummary, organizationId, jobId, scheduledJobId, serviceRequestId, successUrl }) {
  const body = new URLSearchParams();
  body.set('line_items[0][price_data][currency]', currency);
  body.set('line_items[0][price_data][unit_amount]', String(amountCents));
  body.set('line_items[0][price_data][product_data][name]', jobTitle.slice(0, 120));
  if (jobSummary) {
    body.set('line_items[0][price_data][product_data][description]', jobSummary.slice(0, 300));
  }
  body.set('line_items[0][quantity]', '1');
  body.set('metadata[organizationId]', organizationId);
  body.set('metadata[jobId]', jobId);
  body.set('metadata[type]', 'client_payment');
  body.set('payment_intent_data[metadata][organizationId]', organizationId);
  body.set('payment_intent_data[metadata][jobId]', jobId);
  body.set('payment_intent_data[metadata][type]', 'client_payment');
  if (scheduledJobId) {
    body.set('metadata[scheduledJobId]', scheduledJobId);
    body.set('payment_intent_data[metadata][scheduledJobId]', scheduledJobId);
  }
  if (serviceRequestId) {
    body.set('metadata[serviceRequestId]', serviceRequestId);
    body.set('payment_intent_data[metadata][serviceRequestId]', serviceRequestId);
  }
  if (isSafeRedirectUrl(successUrl)) {
    body.set('after_completion[type]', 'redirect');
    body.set('after_completion[redirect][url]', successUrl);
  }

  const response = await fetch('https://api.stripe.com/v1/payment_links', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + secretKey,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const rawText = await response.text();
  let payload = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    console.error('[sendClientPaymentLink] Non-JSON Stripe response:', { status: response.status, body: rawText.slice(0, 500) });
    throw new Error('Stripe returned a non-JSON response (HTTP ' + response.status + ').');
  }
  if (!response.ok) {
    const errMsg = (payload && payload.error && payload.error.message) || ('Stripe API error (' + response.status + ')');
    throw new Error(errMsg);
  }
  if (!payload || !payload.id || !payload.url) {
    throw new Error('Stripe did not return a valid payment link URL.');
  }
  return payload;
}

async function updateJobPaymentRecord(tableName, id, fields) {
  if (!tableName || !id) return;
  await ddb.send(new UpdateItemCommand({
    TableName: tableName,
    Key: { id: { S: id } },
    UpdateExpression:
      'SET clientPaymentAmountCents = :amt, clientPaymentCurrency = :cur, clientPaymentStatus = :st, ' +
      'stripePaymentLinkId = :plId, stripePaymentLinkUrl = :plUrl, updatedAt = :ua',
    ConditionExpression: 'attribute_exists(id)',
    ExpressionAttributeValues: {
      ':amt': { N: String(fields.amountCents) },
      ':cur': { S: fields.currency },
      ':st': { S: 'LINK_SENT' },
      ':plId': { S: fields.paymentLinkId },
      ':plUrl': { S: fields.paymentLinkUrl },
      ':ua': { S: fields.updatedAt },
    },
  }));
}

function fail(statusCode, code, error, extra) {
  return {
    success: false,
    statusCode,
    code,
    error,
    paymentLinkId: (extra && extra.paymentLinkId) || null,
    paymentLinkUrl: (extra && extra.paymentLinkUrl) || null,
    clientPaymentStatus: null,
    clientPaymentAmountCents: null,
    clientPaymentCurrency: null,
    messageId: null,
    maskedRecipient: (extra && extra.maskedRecipient) || null,
    recipientSource: (extra && extra.recipientSource) || null,
    sesRegion: SES_REGION,
  };
}

exports.handler = async (event) => {
  const scheduledTable = process.env.SCHEDULED_JOB_TABLE;
  const srTable = process.env.SERVICE_REQUEST_TABLE;
  const clientTable = process.env.CLIENT_TABLE;
  const orgTable = process.env.ORGANIZATION_TABLE;
  const args = event && event.arguments ? event.arguments : {};
  const tenant = extractTenantContext(event && event.identity);

  if (!tenant.organizationId || !tenant.isOrgAdmin) {
    return fail(403, 'FORBIDDEN', 'Only organization Admins/Dispatchers can send payment links.');
  }

  const jobIdInput = String(args.jobId || '').trim();
  const amountCents = Number(args.amountCents);
  const currency = String(args.currency || 'usd').trim().toLowerCase();

  if (!jobIdInput) {
    return fail(400, 'INVALID_JOB_ID', 'Job ID is required.');
  }
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return fail(400, 'INVALID_AMOUNT', 'Payment amount must be a positive integer in cents.');
  }
  if (!/^[a-z]{3}$/.test(currency)) {
    return fail(400, 'INVALID_CURRENCY', 'Currency must be a 3-letter ISO code (e.g., usd).');
  }

  try {
    const existingJob = await findScheduledJob(scheduledTable, jobIdInput);
    const existingSr = await getItemById(srTable, (existingJob && existingJob.serviceRequestId) || jobIdInput);
    const primary = existingJob || existingSr;

    if (!primary) {
      return fail(404, 'NOT_FOUND', 'Job not found.');
    }

    if (
      (existingJob && existingJob.organizationId !== tenant.organizationId) ||
      (existingSr && existingSr.organizationId !== tenant.organizationId)
    ) {
      return fail(403, 'FORBIDDEN', 'You are not authorized to bill jobs outside your organization.');
    }

    const effectiveStatus = (existingJob && existingJob.status) || (existingSr && existingSr.status) || '';
    if (effectiveStatus !== 'Completed') {
      return fail(422, 'JOB_NOT_COMPLETED', 'Payment links can only be sent for completed jobs.');
    }

    const currentPaymentStatus = (existingJob && existingJob.clientPaymentStatus) || (existingSr && existingSr.clientPaymentStatus);
    if (currentPaymentStatus === 'PAID') {
      return fail(409, 'ALREADY_PAID', 'This job has already been paid.');
    }

    const clientName = String(args.clientName || (existingSr && existingSr.client) || '').trim() || 'Valued Client';
    const resolvedClient = await resolveClientEmail(clientTable, tenant.organizationId, clientName, args.clientEmail);
    if (!resolvedClient.email || !isValidEmail(resolvedClient.email)) {
      const canonicalForLog = (existingJob && existingJob.id) || (existingSr && existingSr.id) || jobIdInput;
      console.warn('[sendClientPaymentLink] Rejected invalid or missing client email', {
        jobId: canonicalForLog,
        recipientSource: resolvedClient.source,
        invalidProvided: resolvedClient.invalidProvided,
        sesRegion: SES_REGION,
      });
      const reasonMsg = resolvedClient.invalidProvided
        ? 'The provided client email address is invalid. Please correct it and try again.'
        : 'A valid client email address is required before creating a payment link.';
      return fail(400, 'INVALID_CLIENT_EMAIL', reasonMsg, {
        recipientSource: resolvedClient.source,
      });
    }
    const maskedRecipient = maskEmail(resolvedClient.email);

    let stripeSecretKey = '';
    try {
      stripeSecretKey = await resolveSecret('STRIPE_SECRET_KEY');
    } catch (secretErr) {
      console.error('[sendClientPaymentLink] Failed to resolve STRIPE_SECRET_KEY:', secretErr);
      return fail(500, 'STRIPE_SECRET_ERROR', 'Unable to load STRIPE_SECRET_KEY from secret store.');
    }
    if (!stripeSecretKey || stripeSecretKey === SSM_PLACEHOLDER) {
      return fail(500, 'STRIPE_NOT_CONFIGURED', 'STRIPE_SECRET_KEY secret is not configured.');
    }

    const canonicalJobId = (existingJob && existingJob.id) || (existingSr && existingSr.id) || jobIdInput;
    const jobRef = (existingSr && existingSr.jobNumber) || (existingJob && existingJob.jobNumber) || canonicalJobId;
    const serviceName = (existingSr && existingSr.service) || 'Completed Field Service';
    const serviceLocation = (existingSr && existingSr.location) || '';
    const jobTitle = serviceName + ' (' + jobRef + ')';
    const jobSummary = serviceLocation ? ('Service completed at ' + serviceLocation) : ('Completed work order ' + jobRef);

    const paymentLink = await createStripePaymentLink({
      secretKey: stripeSecretKey,
      amountCents,
      currency,
      jobTitle,
      jobSummary,
      organizationId: tenant.organizationId,
      jobId: canonicalJobId,
      scheduledJobId: existingJob && existingJob.id,
      serviceRequestId: existingSr && existingSr.id,
      successUrl: args.successUrl,
    });

    const formattedAmount = formatMoney(amountCents, currency);
    const subject = 'Payment Request: ' + serviceName + ' (' + jobRef + ') - ' + formattedAmount;
    const safeName = escapeHtml(resolvedClient.name || clientName);
    const safeService = escapeHtml(serviceName);
    const safeRef = escapeHtml(jobRef);
    const safeLoc = escapeHtml(serviceLocation);
    const safeUrl = escapeHtml(paymentLink.url);
    const safeAmount = escapeHtml(formattedAmount);

    const html =
      '<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Arial,sans-serif;color:#1e293b;">' +
      '<div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">' +
      '<div style="background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 55%,#2563eb 100%);padding:24px 28px;">' +
      '<h1 style="margin:0;color:#ffffff;font-size:20px;font-weight:800;">ContractorHub</h1>' +
      '<p style="margin:4px 0 0;color:#bfdbfe;font-size:13px;">Secure Service Invoice Payment</p>' +
      '</div>' +
      '<div style="padding:28px;">' +
      '<p style="margin:0 0 14px;font-size:15px;">Hello <strong>' + safeName + '</strong>,</p>' +
      '<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;">Your service job has been completed. Please use the secure Stripe payment link below to submit your payment.</p>' +
      '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px;margin:0 0 22px;font-size:14px;line-height:1.7;">' +
      '<div><strong>Job Reference:</strong> ' + safeRef + '</div>' +
      '<div><strong>Service:</strong> ' + safeService + '</div>' +
      (safeLoc ? '<div><strong>Location:</strong> ' + safeLoc + '</div>' : '') +
      '<div><strong>Amount Due:</strong> <span style="color:#0f172a;font-weight:700;">' + safeAmount + '</span></div>' +
      '</div>' +
      '<p style="margin:0 0 22px;text-align:center;">' +
      '<a href="' + safeUrl + '" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:8px;">Pay ' + safeAmount + ' Securely</a>' +
      '</p>' +
      '<p style="margin:0;font-size:12px;color:#64748b;word-break:break-all;">Direct link: <a href="' + safeUrl + '" style="color:#2563eb;">' + safeUrl + '</a></p>' +
      '</div>' +
      '<div style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:16px 28px;font-size:12px;color:#94a3b8;text-align:center;">Thank you for your business. Payments are securely processed by Stripe.</div>' +
      '</div></body></html>';

    const text = [
      'Hello ' + (resolvedClient.name || clientName) + ',',
      '',
      'Your service job is complete. Please pay securely via Stripe:',
      'Job Reference: ' + jobRef,
      'Service: ' + serviceName,
      ...(serviceLocation ? ['Location: ' + serviceLocation] : []),
      'Amount Due: ' + formattedAmount,
      '',
      'Pay Now: ' + paymentLink.url,
    ].join('\\n');

    const orgMeta = await resolveOrganizationMeta(orgTable, tenant.organizationId);
    const orgDisplayLabel = orgMeta.name ? (orgMeta.name + ' via ContractorHub') : '';
    const sender = formatSenderAddress(orgDisplayLabel);

    let sesResult;
    try {
      const emailParams = {
        Source: sender.source,
        Destination: { ToAddresses: [resolvedClient.email] },
        Message: {
          Subject: { Data: subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: html, Charset: 'UTF-8' },
            Text: { Data: text, Charset: 'UTF-8' },
          },
        },
      };
      if (orgMeta.replyToEmail) {
        emailParams.ReplyToAddresses = [orgMeta.replyToEmail];
      }
      sesResult = await ses.send(new SendEmailCommand(emailParams));
    } catch (sesErr) {
      const errName = (sesErr && sesErr.name) || 'SES_ERROR';
      const errMsg = (sesErr && sesErr.message) || 'AWS SES rejected the payment email.';
      console.error('[sendClientPaymentLink] SES send failed', {
        jobId: canonicalJobId,
        paymentLinkId: paymentLink.id,
        senderSource: sender.source,
        fromDisplayName: sender.displayName,
        maskedRecipient,
        recipientSource: resolvedClient.source,
        sesRegion: SES_REGION,
        errorName: errName,
      });
      const hint = errName === 'MessageRejected'
        ? ' Verify the sender and recipient identities if your SES account is in sandbox mode.'
        : '';
      return fail(502, errName, errMsg + hint, {
        paymentLinkId: paymentLink.id,
        paymentLinkUrl: paymentLink.url,
        maskedRecipient,
        recipientSource: resolvedClient.source,
      });
    }

    const messageId = sesResult && sesResult.MessageId ? String(sesResult.MessageId) : '';
    if (!messageId) {
      console.error('[sendClientPaymentLink] SES returned no MessageId', {
        jobId: canonicalJobId,
        paymentLinkId: paymentLink.id,
        senderSource: sender.source,
        fromDisplayName: sender.displayName,
        maskedRecipient,
        recipientSource: resolvedClient.source,
        sesRegion: SES_REGION,
      });
      return fail(502, 'SES_NO_MESSAGE_ID', 'AWS SES did not return a messageId; job was not marked LINK_SENT.', {
        paymentLinkId: paymentLink.id,
        paymentLinkUrl: paymentLink.url,
        maskedRecipient,
        recipientSource: resolvedClient.source,
      });
    }

    console.info('[sendClientPaymentLink] Email queued via SES', {
      senderSource: sender.source,
      fromDisplayName: sender.displayName,
      sesRegion: SES_REGION,
      maskedRecipient,
      recipientSource: resolvedClient.source,
      jobId: canonicalJobId,
      paymentLinkId: paymentLink.id,
      messageId,
      hasReplyTo: Boolean(orgMeta.replyToEmail),
    });

    const nowIso = new Date().toISOString();
    const updatePayload = {
      amountCents,
      currency,
      paymentLinkId: paymentLink.id,
      paymentLinkUrl: paymentLink.url,
      updatedAt: nowIso,
    };

    if (existingJob && scheduledTable) {
      await updateJobPaymentRecord(scheduledTable, existingJob.id, updatePayload);
    }
    if (existingSr && srTable) {
      await updateJobPaymentRecord(srTable, existingSr.id, updatePayload);
    }

    return {
      success: true,
      statusCode: 200,
      code: null,
      error: null,
      paymentLinkId: paymentLink.id,
      paymentLinkUrl: paymentLink.url,
      clientPaymentStatus: 'LINK_SENT',
      clientPaymentAmountCents: amountCents,
      clientPaymentCurrency: currency,
      messageId,
      maskedRecipient,
      recipientSource: resolvedClient.source,
      sesRegion: SES_REGION,
    };
  } catch (err) {
    console.error('[sendClientPaymentLink] Error:', err);
    return fail(500, 'SERVER_ERROR', err && err.message ? err.message : 'Failed to send payment link.');
  }
};
`),
    }),
  {
    resourceGroupName: 'data',
  }
);
