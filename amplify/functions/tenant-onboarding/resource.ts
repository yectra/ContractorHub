import { defineFunction } from '@aws-amplify/backend';
import { Function as LambdaFunction, Runtime, Code } from 'aws-cdk-lib/aws-lambda';

/**
 * Tenant Onboarding & User Invitation Lambda (`bootstrapOrganization` & `inviteOrganizationUser`).
 *
 * Deployed in the `data` resource group so it receives direct DynamoDB table references
 * and Cognito User Pool ID without creating circular stack dependencies.
 */
export const tenantOnboarding = defineFunction(
  (scope) =>
    new LambdaFunction(scope, 'tenant-onboarding-lambda', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      environment: {
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
      },
      code: Code.fromInline(`
const crypto = require('node:crypto');
const {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
  DeleteItemCommand,
  QueryCommand,
  ScanCommand,
} = require('@aws-sdk/client-dynamodb');
const {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  AdminCreateUserCommand,
  AdminAddUserToGroupCommand,
  AdminUpdateUserAttributesCommand,
  ListUsersCommand,
} = require('@aws-sdk/client-cognito-identity-provider');

const ddb = new DynamoDBClient({});
const cognito = new CognitoIdentityProviderClient({});

const DEFAULT_DISPATCHER_PERMS = [
  'dispatch:view',
  'dispatch:edit',
  'dispatch:create',
  'crm:view',
  'crm:edit',
  'crm:finance',
  'users:manage',
  'users:permissions',
  'notifications:send',
];

const DEFAULT_TECH_PERMS = ['dispatch:view', 'crm:view', 'notifications:receive'];

function toAttr(val) {
  if (val === null || val === undefined) return { NULL: true };
  if (typeof val === 'string') return { S: val };
  if (typeof val === 'number') return { N: String(val) };
  if (typeof val === 'boolean') return { BOOL: val };
  if (Array.isArray(val)) return { L: val.map(toAttr) };
  return { S: String(val) };
}

function marshall(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = toAttr(v);
  }
  return out;
}

function fromAttr(item) {
  if (!item) return null;
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if (v.S !== undefined) out[k] = v.S;
    else if (v.N !== undefined) out[k] = Number(v.N);
    else if (v.BOOL !== undefined) out[k] = v.BOOL;
    else if (v.NULL) out[k] = null;
    else if (v.L) out[k] = v.L.map((x) => (x.S !== undefined ? x.S : x.N !== undefined ? Number(x.N) : null));
  }
  return out;
}

function slugify(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'organization';
}

function getInitials(name) {
  const parts = String(name || '').trim().split(/\\s+/).filter(Boolean);
  if (parts.length === 0) return 'T';
  if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function pickColor(name) {
  const palette = ['#2563eb', '#0d9488', '#16a34a', '#7c3aed', '#d97706', '#0891b2'];
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return palette[Math.abs(hash) % palette.length];
}

function hasOrgId(profile) {
  return Boolean(profile && typeof profile.organizationId === 'string' && profile.organizationId.trim());
}

async function findProfileBySub(tableName, sub) {
  if (!tableName || !sub) return null;
  let fallback = null;
  // 1. Strongly consistent primary-key read (bootstrapOrganization writes id = callerSub)
  try {
    const direct = await ddb.send(new GetItemCommand({
      TableName: tableName,
      Key: { id: { S: sub } },
      ConsistentRead: true,
    }));
    if (direct.Item) {
      const parsed = fromAttr(direct.Item);
      if (hasOrgId(parsed)) return parsed;
      fallback = parsed;
    }
  } catch {
    // Fallback to GSI query
  }
  try {
    const q = await ddb.send(new QueryCommand({
      TableName: tableName,
      IndexName: 'userProfilesByCognitoSub',
      KeyConditionExpression: 'cognitoSub = :sub',
      ExpressionAttributeValues: { ':sub': { S: sub } },
      Limit: 10,
    }));
    for (const item of q.Items || []) {
      const parsed = fromAttr(item);
      if (hasOrgId(parsed)) return parsed;
      if (!fallback) fallback = parsed;
    }
  } catch {
    // Fallback to paginated scan
  }
  let exclusiveStartKey;
  do {
    const s = await ddb.send(new ScanCommand({
      TableName: tableName,
      FilterExpression: 'cognitoSub = :sub',
      ExpressionAttributeValues: { ':sub': { S: sub } },
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    for (const item of s.Items || []) {
      const parsed = fromAttr(item);
      if (hasOrgId(parsed)) return parsed;
      if (!fallback) fallback = parsed;
    }
    exclusiveStartKey = s.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return fallback;
}

async function findProfilesByEmail(tableName, email) {
  if (!tableName || !email) return [];
  const cleanEmail = String(email).trim().toLowerCase();
  const byId = new Map();
  try {
    let exclusiveStartKey;
    do {
      const q = await ddb.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'userProfilesByEmail',
        KeyConditionExpression: 'email = :email',
        ExpressionAttributeValues: { ':email': { S: cleanEmail } },
        ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
      }));
      for (const item of q.Items || []) {
        const parsed = fromAttr(item);
        if (parsed && parsed.id) byId.set(parsed.id, parsed);
      }
      exclusiveStartKey = q.LastEvaluatedKey;
    } while (exclusiveStartKey);
  } catch {
    // Fallback to paginated scan
  }
  let exclusiveStartKey;
  do {
    const s = await ddb.send(new ScanCommand({
      TableName: tableName,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    for (const item of s.Items || []) {
      const parsed = fromAttr(item);
      const itemEmail = parsed && typeof parsed.email === 'string' ? parsed.email.trim().toLowerCase() : '';
      if (itemEmail === cleanEmail && parsed.id && !byId.has(parsed.id)) {
        byId.set(parsed.id, parsed);
      }
    }
    exclusiveStartKey = s.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return Array.from(byId.values());
}

async function findProfileByEmail(tableName, email) {
  const matches = await findProfilesByEmail(tableName, email);
  return matches.find(hasOrgId) || matches[0] || null;
}

async function isCognitoSubActive(userPoolId, sub) {
  const cleanSub = typeof sub === 'string' ? sub.trim() : '';
  if (!userPoolId || !cleanSub) return false;
  try {
    const escapedSub = cleanSub.replace(/["\\\\]/g, '');
    const res = await cognito.send(new ListUsersCommand({
      UserPoolId: userPoolId,
      Filter: 'sub = "' + escapedSub + '"',
      Limit: 1,
    }));
    return Array.isArray(res.Users) && res.Users.length > 0;
  } catch (err) {
    // Fail closed on transient/permission errors so we never detach a live user
    console.error('[TenantOnboarding] ListUsers sub check failed:', err && err.message ? err.message : err);
    return true;
  }
}

async function deleteStaleProfile(tableName, profileId, contextMeta) {
  if (!tableName || !profileId || typeof DeleteItemCommand !== 'function') return;
  try {
    await ddb.send(new DeleteItemCommand({
      TableName: tableName,
      Key: { id: { S: profileId } },
    }));
    console.info('[TenantOnboarding] Deleted orphaned UserProfile for removed Cognito user.', contextMeta);
  } catch (err) {
    console.warn('[TenantOnboarding] Failed to delete stale UserProfile:', err && err.message ? err.message : err);
  }
}

async function findSameOrgTechnicianByEmailOrSub(techTable, orgId, cleanEmail, staleSub) {
  if (!techTable || !orgId) return null;
  let exclusiveStartKey;
  do {
    const res = await ddb.send(new QueryCommand({
      TableName: techTable,
      IndexName: 'techniciansByOrganizationId',
      KeyConditionExpression: 'organizationId = :org',
      ExpressionAttributeValues: { ':org': { S: orgId } },
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    for (const raw of res.Items || []) {
      const t = fromAttr(raw);
      if (!t || !t.id) continue;
      const tEmail = typeof t.email === 'string' ? t.email.trim().toLowerCase() : '';
      const tSub = typeof t.cognitoSub === 'string' ? t.cognitoSub.trim() : '';
      if ((staleSub && tSub === staleSub) || (cleanEmail && tEmail === cleanEmail)) {
        return t;
      }
    }
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);
  return null;
}

async function resolveCallerEmail(userPoolId, identity) {
  const claimEmail = identity && identity.claims && identity.claims.email;
  if (typeof claimEmail === 'string' && claimEmail.trim()) {
    return claimEmail.trim().toLowerCase();
  }
  const username = (identity && (identity.username || identity.sub)) || '';
  if (!userPoolId || !username) return '';
  try {
    const userRes = await cognito.send(new AdminGetUserCommand({
      UserPoolId: userPoolId,
      Username: username,
    }));
    const emailAttr = (userRes.UserAttributes || []).find((a) => a.Name === 'email');
    return emailAttr && emailAttr.Value ? emailAttr.Value.trim().toLowerCase() : '';
  } catch (err) {
    console.warn('[TenantOnboarding] AdminGetUser email lookup failed:', err && err.message ? err.message : err);
    return '';
  }
}

function extractIdentityGroups(identity) {
  if (!identity) return [];
  const raw = Array.isArray(identity.groups)
    ? identity.groups
    : identity.claims && identity.claims['cognito:groups'];
  if (Array.isArray(raw)) {
    return raw.map((g) => String(g).trim()).filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((g) => String(g).trim()).filter(Boolean);
        }
      } catch {
        // Fall through to delimiter split
      }
    }
    return trimmed.split(/[\\s,]+/).map((g) => g.trim()).filter(Boolean);
  }
  return [];
}

async function handleBootstrapOrganization(event) {
  const orgTable = process.env.ORGANIZATION_TABLE;
  const profileTable = process.env.USER_PROFILE_TABLE;
  const userPoolId = process.env.USER_POOL_ID;
  const args = event.arguments || {};
  const identity = event.identity || {};
  const callerSub = identity.sub;

  if (!callerSub) {
    return { success: false, error: 'Authentication required.' };
  }

  const businessName = String(args.businessName || '').trim();
  if (businessName.length < 2) {
    return { success: false, error: 'Business name must be at least 2 characters.' };
  }

  const callerEmail = await resolveCallerEmail(userPoolId, identity);
  if (!callerEmail) {
    return { success: false, error: 'Could not resolve verified email for your account.' };
  }

  const existingBySub = await findProfileBySub(profileTable, callerSub);
  if (existingBySub && hasOrgId(existingBySub)) {
    return {
      success: false,
      error: 'Your account already belongs to an organization.',
      organizationId: existingBySub.organizationId,
    };
  }

  const emailMatches = await findProfilesByEmail(profileTable, callerEmail);
  let reusableUnboundProfile = null;
  const staleProfileIds = [];
  for (const candidate of emailMatches) {
    if (!candidate || candidate.id === callerSub) continue;
    const candidateSub = typeof candidate.cognitoSub === 'string' ? candidate.cognitoSub.trim() : '';
    if (!candidateSub) {
      if (hasOrgId(candidate)) {
        return {
          success: false,
          error: 'Your account already belongs to an organization.',
          organizationId: candidate.organizationId,
        };
      }
      if (!reusableUnboundProfile) reusableUnboundProfile = candidate;
      continue;
    }
    if (candidateSub === callerSub) {
      if (hasOrgId(candidate)) {
        return {
          success: false,
          error: 'Your account already belongs to an organization.',
          organizationId: candidate.organizationId,
        };
      }
      if (!reusableUnboundProfile) reusableUnboundProfile = candidate;
      continue;
    }
    // Different cognitoSub owns this email record; verify whether that old Cognito user still exists
    const stillActive = await isCognitoSubActive(userPoolId, candidateSub);
    if (stillActive) {
      if (hasOrgId(candidate)) {
        return {
          success: false,
          error: 'An active account with this email already belongs to an organization.',
        };
      }
      continue;
    }
    staleProfileIds.push({ id: candidate.id, oldSub: candidateSub, oldOrgId: candidate.organizationId || null });
  }

  const existingProfile = existingBySub || reusableUnboundProfile;

  const nowIso = new Date().toISOString();
  const orgId = crypto.randomUUID();
  const orgAdminGroup = \`org:\${orgId}:admin\`;
  const orgTechGroup = \`org:\${orgId}:tech\`;
  const ownerName = String(args.ownerName || '').trim() || callerEmail.split('@')[0] || 'Admin';
  const phone = args.phone ? String(args.phone).trim() : undefined;

  try {
    await ddb.send(new PutItemCommand({
      TableName: orgTable,
      Item: marshall({
        id: orgId,
        __typename: 'Organization',
        name: businessName,
        slug: \`\${slugify(businessName)}-\${orgId.slice(0, 6)}\`,
        ownerSub: callerSub,
        orgAdminGroup,
        orgTechGroup,
        status: 'Active',
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
      ConditionExpression: 'attribute_not_exists(id)',
    }));
  } catch (orgWriteErr) {
    const msg = orgWriteErr && orgWriteErr.message ? orgWriteErr.message : String(orgWriteErr);
    console.error('[TenantOnboarding] Failed to write Organization record:', msg);
    throw new Error(\`Failed to create organization record: \${msg}\`);
  }

  const profileId = existingProfile ? existingProfile.id : callerSub;
  try {
    if (existingProfile) {
      const updateSets = [
        'organizationId = :org',
        'orgAdminGroup = :ag',
        'orgTechGroup = :tg',
        'cognitoSub = :sub',
        'email = :em',
        '#nm = :nm',
        '#r = :role',
        '#st = :st',
        '#ua = :ua',
        'permissions = if_not_exists(permissions, :perms)',
      ];
      const exprNames = { '#nm': 'name', '#r': 'role', '#st': 'status', '#ua': 'updatedAt' };
      const exprValues = {
        ':org': { S: orgId },
        ':ag': { S: orgAdminGroup },
        ':tg': { S: orgTechGroup },
        ':sub': { S: callerSub },
        ':em': { S: callerEmail },
        ':nm': { S: ownerName },
        ':role': { S: 'Admin' },
        ':st': { S: 'Active' },
        ':ua': { S: nowIso },
        ':perms': toAttr(DEFAULT_DISPATCHER_PERMS),
      };
      if (phone) {
        updateSets.push('phone = :ph');
        exprValues[':ph'] = { S: phone };
      }
      await ddb.send(new UpdateItemCommand({
        TableName: profileTable,
        Key: { id: { S: profileId } },
        UpdateExpression: \`SET \${updateSets.join(', ')}\`,
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: exprValues,
      }));
    } else {
      await ddb.send(new PutItemCommand({
        TableName: profileTable,
        Item: marshall({
          id: profileId,
          __typename: 'UserProfile',
          organizationId: orgId,
          orgAdminGroup,
          orgTechGroup,
          cognitoSub: callerSub,
          email: callerEmail,
          name: ownerName,
          ...(phone ? { phone } : {}),
          role: 'Admin',
          status: 'Active',
          permissions: DEFAULT_DISPATCHER_PERMS,
          createdAt: nowIso,
          updatedAt: nowIso,
        }),
      }));
    }
  } catch (profileWriteErr) {
    const msg = profileWriteErr && profileWriteErr.message ? profileWriteErr.message : String(profileWriteErr);
    console.error('[TenantOnboarding] Failed to persist UserProfile for organization:', { orgId, profileId, error: msg });
    if (typeof DeleteItemCommand === 'function' && orgTable) {
      try {
        await ddb.send(new DeleteItemCommand({
          TableName: orgTable,
          Key: { id: { S: orgId } },
        }));
      } catch (rollbackErr) {
        console.warn('[TenantOnboarding] Failed to roll back orphaned Organization:', rollbackErr && rollbackErr.message);
      }
    }
    throw new Error(\`Failed to persist your admin UserProfile: \${msg}\`);
  }

  console.info('[TenantOnboarding] Bootstrapped organization and UserProfile.', {
    organizationId: orgId,
    userProfileId: profileId,
    callerSub,
    email: callerEmail,
  });

  // Clean up orphaned UserProfile rows left behind after prior Cognito deletions
  for (const stale of staleProfileIds) {
    if (stale.id && stale.id !== profileId) {
      await deleteStaleProfile(profileTable, stale.id, {
        reason: 'bootstrap_re_registration',
        staleProfileId: stale.id,
        oldSub: stale.oldSub,
        oldOrgId: stale.oldOrgId,
        newSub: callerSub,
        newOrgId: orgId,
      });
    }
  }

  if (userPoolId) {
    const cognitoUsername = identity.username || callerEmail;
    try {
      await cognito.send(new AdminAddUserToGroupCommand({
        UserPoolId: userPoolId,
        Username: cognitoUsername,
        GroupName: 'Admin',
      }));
      await cognito.send(new AdminUpdateUserAttributesCommand({
        UserPoolId: userPoolId,
        Username: cognitoUsername,
        UserAttributes: [{ Name: 'custom:role', Value: 'Admin' }],
      }));
    } catch (cognitoErr) {
      console.warn('[TenantOnboarding] Cognito Admin group sync warning:', cognitoErr && cognitoErr.message);
    }
  }

  return {
    success: true,
    organizationId: orgId,
    organizationName: businessName,
    orgAdminGroup,
    orgTechGroup,
    userProfileId: profileId,
    error: null,
  };
}

async function handleInviteOrganizationUser(event) {
  const profileTable = process.env.USER_PROFILE_TABLE;
  const techTable = process.env.TECHNICIAN_TABLE;
  const userPoolId = process.env.USER_POOL_ID;
  const args = event.arguments || {};
  const identity = event.identity || {};
  const callerSub = identity.sub;
  const callerGroups = extractIdentityGroups(identity);

  if (!callerSub) {
    return { success: false, error: 'Authentication required.' };
  }

  // Verify caller is an active Admin/Dispatcher of their organization (by sub, then unbound email fallback)
  let callerProfile = await findProfileBySub(profileTable, callerSub);
  if (!callerProfile) {
    const callerEmail = await resolveCallerEmail(userPoolId, identity);
    if (callerEmail) {
      const callerEmailMatches = await findProfilesByEmail(profileTable, callerEmail);
      callerProfile = callerEmailMatches.find((p) => {
        const pSub = typeof p.cognitoSub === 'string' ? p.cognitoSub.trim() : '';
        return !pSub || pSub === callerSub;
      }) || null;
      if (callerProfile && callerProfile.id && !callerProfile.cognitoSub) {
        try {
          await ddb.send(new UpdateItemCommand({
            TableName: profileTable,
            Key: { id: { S: callerProfile.id } },
            UpdateExpression: 'SET cognitoSub = :sub, updatedAt = :ua',
            ExpressionAttributeValues: {
              ':sub': { S: callerSub },
              ':ua': { S: new Date().toISOString() },
            },
          }));
          callerProfile.cognitoSub = callerSub;
        } catch {
          // Non-blocking self-heal
        }
      }
    }
  }
  if (!callerProfile || !callerProfile.organizationId || callerProfile.status === 'Inactive') {
    return {
      success: false,
      error: 'Caller is not associated with an active organization. Refresh your session or complete organization onboarding first.',
    };
  }

  const callerOrgId = callerProfile.organizationId;
  const expectedAdminGroup = \`org:\${callerOrgId}:admin\`;
  const hasAdminRole = callerProfile.role === 'Admin' || callerProfile.role === 'Dispatcher';
  const hasAdminClaim = callerGroups.includes(expectedAdminGroup);
  if (!hasAdminRole) {
    return { success: false, error: 'Only organization Admins/Dispatchers can invite users.' };
  }
  if (!hasAdminClaim) {
    return {
      success: false,
      error: 'Your session token does not yet include your organization admin claim. Please refresh the page or sign out and back in.',
    };
  }

  const cleanEmail = String(args.email || '').trim().toLowerCase();
  const cleanName = String(args.name || '').trim();
  const cleanPhone = args.phone && String(args.phone).trim() ? String(args.phone).trim() : undefined;
  const requestedRole = String(args.role || 'Technician').trim();
  const targetRole =
    requestedRole === 'Admin' || requestedRole === 'Dispatcher' ? requestedRole : 'Technician';
  const specialty = args.specialty ? String(args.specialty).trim() : 'General';
  const permissions = Array.isArray(args.permissions) && args.permissions.length > 0
    ? args.permissions.map((p) => String(p))
    : targetRole === 'Technician'
    ? DEFAULT_TECH_PERMS
    : DEFAULT_DISPATCHER_PERMS;

  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(cleanEmail)) {
    return { success: false, error: 'A valid email address is required.' };
  }
  if (cleanName.length < 2) {
    return { success: false, error: 'Full name must be at least 2 characters.' };
  }

  // Prevent stealing active users from another org, while allowing re-invite when old Cognito sub was deleted
  const emailMatches = await findProfilesByEmail(profileTable, cleanEmail);
  const staleProfilesToClean = [];
  let reusableUnboundSameOrg = null;
  let staleSameOrgTechId = null;
  let staleSameOrgSub = null;

  for (const candidate of emailMatches) {
    const candidateSub = typeof candidate.cognitoSub === 'string' ? candidate.cognitoSub.trim() : '';
    const candidateOrgId = typeof candidate.organizationId === 'string' ? candidate.organizationId.trim() : '';
    if (!candidateSub) {
      if (candidateOrgId && candidateOrgId !== callerOrgId) {
        return {
          success: false,
          error: 'A user with this email already belongs to another organization.',
        };
      }
      if (candidateOrgId === callerOrgId) {
        return {
          success: false,
          error: 'A user with this email already exists in your organization.',
        };
      }
      if (!reusableUnboundSameOrg) reusableUnboundSameOrg = candidate;
      continue;
    }

    const stillActive = await isCognitoSubActive(userPoolId, candidateSub);
    if (stillActive) {
      if (candidateOrgId && candidateOrgId !== callerOrgId) {
        return {
          success: false,
          error: 'A user with this email already belongs to another organization.',
        };
      }
      if (candidateOrgId === callerOrgId) {
        return {
          success: false,
          error: 'A user with this email already exists in your organization.',
        };
      }
      continue;
    }

    staleProfilesToClean.push({
      id: candidate.id,
      oldSub: candidateSub,
      oldOrgId: candidateOrgId || null,
    });
    if (candidateOrgId === callerOrgId) {
      staleSameOrgSub = candidateSub;
      if (candidate.technicianId) staleSameOrgTechId = candidate.technicianId;
    }
  }

  let targetSub = '';
  let cognitoUsername = cleanEmail;
  let temporaryPasswordSent = false;

  if (userPoolId) {
    try {
      const existingCognito = await cognito.send(new AdminGetUserCommand({
        UserPoolId: userPoolId,
        Username: cleanEmail,
      }));
      const subAttr = (existingCognito.UserAttributes || []).find((a) => a.Name === 'sub');
      targetSub = (subAttr && subAttr.Value) || existingCognito.Username || cleanEmail;
      cognitoUsername = existingCognito.Username || cleanEmail;
    } catch (getErr) {
      if (getErr && getErr.name !== 'UserNotFoundException') {
        throw getErr;
      }
      const createdCognito = await cognito.send(new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: cleanEmail,
        DesiredDeliveryMediums: ['EMAIL'],
        UserAttributes: [
          { Name: 'email', Value: cleanEmail },
          { Name: 'email_verified', Value: 'true' },
          { Name: 'name', Value: cleanName },
          { Name: 'custom:role', Value: targetRole },
        ],
      }));
      const subAttr = (createdCognito.User && createdCognito.User.Attributes || []).find((a) => a.Name === 'sub');
      targetSub = (subAttr && subAttr.Value) || (createdCognito.User && createdCognito.User.Username) || cleanEmail;
      cognitoUsername = (createdCognito.User && createdCognito.User.Username) || cleanEmail;
      temporaryPasswordSent = true;
    }

    await cognito.send(new AdminAddUserToGroupCommand({
      UserPoolId: userPoolId,
      Username: cognitoUsername,
      GroupName: targetRole,
    }));
  } else {
    targetSub = crypto.randomUUID();
  }

  const nowIso = new Date().toISOString();
  const orgAdminGroup = \`org:\${callerOrgId}:admin\`;
  const orgTechGroup = \`org:\${callerOrgId}:tech\`;

  let technicianId = null;
  if (targetRole === 'Technician' && techTable) {
    let existingTech = null;
    if (staleSameOrgTechId) {
      const directTech = await ddb.send(new GetItemCommand({
        TableName: techTable,
        Key: { id: { S: staleSameOrgTechId } },
      }));
      if (directTech.Item) existingTech = fromAttr(directTech.Item);
    }
    if (!existingTech) {
      existingTech = await findSameOrgTechnicianByEmailOrSub(techTable, callerOrgId, cleanEmail, staleSameOrgSub);
    }
    if (existingTech && existingTech.id && existingTech.organizationId === callerOrgId) {
      // Re-bind existing same-org Technician record to the new Cognito sub so past jobs stay linked
      technicianId = existingTech.id;
      await ddb.send(new UpdateItemCommand({
        TableName: techTable,
        Key: { id: { S: technicianId } },
        UpdateExpression: 'SET cognitoSub = :sub, #nm = :nm, email = :em, specialty = :sp, isAvailable = :av, updatedAt = :ua',
        ExpressionAttributeNames: { '#nm': 'name' },
        ExpressionAttributeValues: {
          ':sub': { S: targetSub },
          ':nm': { S: cleanName },
          ':em': { S: cleanEmail },
          ':sp': { S: specialty },
          ':av': { BOOL: true },
          ':ua': { S: nowIso },
        },
      }));
    } else {
      technicianId = crypto.randomUUID();
      await ddb.send(new PutItemCommand({
        TableName: techTable,
        Item: marshall({
          id: technicianId,
          __typename: 'Technician',
          organizationId: callerOrgId,
          orgAdminGroup,
          orgTechGroup,
          cognitoSub: targetSub,
          name: cleanName,
          email: cleanEmail,
          ...(cleanPhone ? { phone: cleanPhone } : {}),
          specialty,
          avatar: getInitials(cleanName),
          color: pickColor(cleanName),
          isAvailable: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        }),
      }));
    }
  }

  const profileId = reusableUnboundSameOrg ? reusableUnboundSameOrg.id : (targetSub || crypto.randomUUID());
  await ddb.send(new PutItemCommand({
    TableName: profileTable,
    Item: marshall({
      id: profileId,
      __typename: 'UserProfile',
      organizationId: callerOrgId,
      orgAdminGroup,
      orgTechGroup,
      cognitoSub: targetSub,
      email: cleanEmail,
      name: cleanName,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      role: targetRole,
      status: 'Active',
      ...(targetRole === 'Technician' ? { specialty } : {}),
      permissions,
      ...(technicianId ? { technicianId } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    }),
  }));

  for (const stale of staleProfilesToClean) {
    if (stale.id && stale.id !== profileId) {
      await deleteStaleProfile(profileTable, stale.id, {
        reason: 'invite_re_registration',
        staleProfileId: stale.id,
        oldSub: stale.oldSub,
        oldOrgId: stale.oldOrgId,
        newSub: targetSub,
        newOrgId: callerOrgId,
      });
    }
  }

  return {
    success: true,
    organizationId: callerOrgId,
    userProfileId: profileId,
    technicianId,
    cognitoSub: targetSub,
    temporaryPasswordSent,
    error: null,
  };
}

exports.handler = async (event) => {
  const fieldName = (event && event.info && event.info.fieldName) || (event && event.fieldName);
  try {
    if (fieldName === 'bootstrapOrganization') {
      return await handleBootstrapOrganization(event);
    }
    if (fieldName === 'inviteOrganizationUser') {
      return await handleInviteOrganizationUser(event);
    }
    return { success: false, error: \`Unsupported operation: \${fieldName}\` };
  } catch (err) {
    console.error('[TenantOnboarding] Error:', err);
    return {
      success: false,
      error: err && err.message ? err.message : 'Tenant onboarding failed.',
    };
  }
};
`),
    }),
  {
    resourceGroupName: 'data',
  }
);
