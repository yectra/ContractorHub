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
  PutItemCommand,
  UpdateItemCommand,
  QueryCommand,
  ScanCommand,
} = require('@aws-sdk/client-dynamodb');
const {
  CognitoIdentityProviderClient,
  AdminGetUserCommand,
  AdminCreateUserCommand,
  AdminAddUserToGroupCommand,
  AdminUpdateUserAttributesCommand,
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

async function findProfileBySub(tableName, sub) {
  if (!tableName || !sub) return null;
  try {
    const q = await ddb.send(new QueryCommand({
      TableName: tableName,
      IndexName: 'userProfilesByCognitoSub',
      KeyConditionExpression: 'cognitoSub = :sub',
      ExpressionAttributeValues: { ':sub': { S: sub } },
      Limit: 1,
    }));
    if (q.Items && q.Items.length > 0) return fromAttr(q.Items[0]);
  } catch {
    // Fallback to scan
  }
  const s = await ddb.send(new ScanCommand({
    TableName: tableName,
    FilterExpression: 'cognitoSub = :sub',
    ExpressionAttributeValues: { ':sub': { S: sub } },
    Limit: 1,
  }));
  return s.Items && s.Items.length > 0 ? fromAttr(s.Items[0]) : null;
}

async function findProfileByEmail(tableName, email) {
  if (!tableName || !email) return null;
  try {
    const q = await ddb.send(new QueryCommand({
      TableName: tableName,
      IndexName: 'userProfilesByEmail',
      KeyConditionExpression: 'email = :email',
      ExpressionAttributeValues: { ':email': { S: email } },
      Limit: 1,
    }));
    if (q.Items && q.Items.length > 0) return fromAttr(q.Items[0]);
  } catch {
    // Fallback to scan
  }
  const s = await ddb.send(new ScanCommand({
    TableName: tableName,
    FilterExpression: 'email = :email',
    ExpressionAttributeValues: { ':email': { S: email } },
    Limit: 1,
  }));
  return s.Items && s.Items.length > 0 ? fromAttr(s.Items[0]) : null;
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
  } catch {
    return '';
  }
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
  const existingProfile = existingBySub || (await findProfileByEmail(profileTable, callerEmail));
  if (existingProfile && existingProfile.organizationId) {
    return {
      success: false,
      error: 'Your account already belongs to an organization.',
      organizationId: existingProfile.organizationId,
    };
  }

  const nowIso = new Date().toISOString();
  const orgId = crypto.randomUUID();
  const orgAdminGroup = \`org:\${orgId}:admin\`;
  const orgTechGroup = \`org:\${orgId}:tech\`;
  const ownerName = String(args.ownerName || '').trim() || callerEmail.split('@')[0] || 'Admin';
  const phone = args.phone ? String(args.phone).trim() : undefined;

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

  const profileId = existingProfile ? existingProfile.id : callerSub;
  if (existingProfile) {
    await ddb.send(new UpdateItemCommand({
      TableName: profileTable,
      Key: { id: { S: profileId } },
      UpdateExpression: 'SET organizationId = :org, orgAdminGroup = :ag, orgTechGroup = :tg, cognitoSub = :sub, #r = :role, #st = :st, #ua = :ua',
      ExpressionAttributeNames: { '#r': 'role', '#st': 'status', '#ua': 'updatedAt' },
      ExpressionAttributeValues: {
        ':org': { S: orgId },
        ':ag': { S: orgAdminGroup },
        ':tg': { S: orgTechGroup },
        ':sub': { S: callerSub },
        ':role': { S: 'Admin' },
        ':st': { S: 'Active' },
        ':ua': { S: nowIso },
      },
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
  const callerGroups = Array.isArray(identity.groups) ? identity.groups : [];

  if (!callerSub) {
    return { success: false, error: 'Authentication required.' };
  }

  // Verify caller is an active Admin/Dispatcher of their organization
  const callerProfile = await findProfileBySub(profileTable, callerSub);
  if (!callerProfile || !callerProfile.organizationId || callerProfile.status === 'Inactive') {
    return { success: false, error: 'Caller is not associated with an active organization.' };
  }

  const callerOrgId = callerProfile.organizationId;
  const expectedAdminGroup = \`org:\${callerOrgId}:admin\`;
  const isAuthorizedAdmin =
    (callerProfile.role === 'Admin' || callerProfile.role === 'Dispatcher') &&
    callerGroups.includes(expectedAdminGroup);

  if (!isAuthorizedAdmin) {
    return { success: false, error: 'Only organization Admins/Dispatchers can invite users.' };
  }

  const cleanEmail = String(args.email || '').trim().toLowerCase();
  const cleanName = String(args.name || '').trim();
  const cleanPhone = args.phone ? String(args.phone).trim() : undefined;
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

  // Prevent stealing users from another organization
  const existingProfile = await findProfileByEmail(profileTable, cleanEmail);
  if (existingProfile && existingProfile.organizationId && existingProfile.organizationId !== callerOrgId) {
    return {
      success: false,
      error: 'A user with this email already belongs to another organization.',
    };
  }
  if (existingProfile && existingProfile.organizationId === callerOrgId) {
    return {
      success: false,
      error: 'A user with this email already exists in your organization.',
    };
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

  const profileId = existingProfile ? existingProfile.id : (targetSub || crypto.randomUUID());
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
