import { defineFunction } from '@aws-amplify/backend';
import { Function as LambdaFunction, Runtime, Code } from 'aws-cdk-lib/aws-lambda';

/**
 * Cognito Pre-Token Generation Lambda trigger.
 *
 * Uses CDK inline code (avoiding Windows EPERM bundling issues) and resolves the
 * UserProfile DynamoDB table dynamically at runtime so the `auth` stack never
 * takes a cyclic CloudFormation dependency on the `data` stack.
 *
 * Behavior:
 * - Looks up UserProfile by `cognitoSub` (via `userProfilesByCognitoSub` GSI)
 *   with an `email` fallback (`userProfilesByEmail` GSI).
 * - Blocks token issuance if `UserProfile.status === 'Inactive'`.
 * - Injects `organizationId`, `orgRole`, `orgStatus` claims and scoped group
 *   claims (`org:<organizationId>:admin` or `org:<organizationId>:tech`) into
 *   `groupOverrideDetails.groupsToOverride` (propagated to both ID & Access tokens).
 * - Users without an organization receive `groupsToOverride: []` and
 *   `needsOnboarding: 'true'` so they can complete business onboarding safely.
 */
export const preTokenGeneration = defineFunction(
  (scope) =>
    new LambdaFunction(scope, 'pre-token-generation-lambda', {
      runtime: Runtime.NODEJS_20_X,
      handler: 'index.handler',
      environment: {
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
      },
      code: Code.fromInline(`
const {
  DynamoDBClient,
  GetItemCommand,
  ListTablesCommand,
  ListTagsOfResourceCommand,
  QueryCommand,
  ScanCommand,
} = require('@aws-sdk/client-dynamodb');

let ssmClient = null;
let GetParameterCommand = null;
try {
  const ssmPkg = require('@aws-sdk/client-ssm');
  if (ssmPkg && ssmPkg.SSMClient && ssmPkg.GetParameterCommand) {
    ssmClient = new ssmPkg.SSMClient({});
    GetParameterCommand = ssmPkg.GetParameterCommand;
  }
} catch {
  // @aws-sdk/client-ssm not present in minimal test sandboxes
}

const ddb = new DynamoDBClient({});
const tableCache = new Map();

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

function hasOrgId(profile) {
  return Boolean(profile && typeof profile.organizationId === 'string' && profile.organizationId.trim());
}

function extractAmplifyStackPrefix() {
  const authStackName = process.env.AUTH_STACK_NAME || '';
  if (authStackName) {
    // Nested auth stack names start with "<rootStackName>-auth<hash>..."
    const authIdx = authStackName.lastIndexOf('-auth');
    if (authIdx > 0) {
      return authStackName.slice(0, authIdx);
    }
  }
  const fnName = process.env.AWS_LAMBDA_FUNCTION_NAME || '';
  const match = fnName.match(/^(amplify-[a-zA-Z0-9-]+-[a-z0-9]{6,12})-/);
  return match ? match[1] : null;
}

async function resolveTableName({ envVar, tablePrefix, ssmSuffix, userPoolId, lambdaContext }) {
  if (process.env[envVar]) {
    return { tableName: process.env[envVar], source: 'env' };
  }

  const cacheKey = \`\${tablePrefix}:\${userPoolId || 'default'}\`;
  if (tableCache.has(cacheKey)) {
    return { tableName: tableCache.get(cacheKey), source: 'cache' };
  }

  // 1. Prefer deterministic SSM parameter published by the data stack for this userPoolId
  if (ssmClient && GetParameterCommand && userPoolId && ssmSuffix) {
    try {
      const paramRes = await ssmClient.send(new GetParameterCommand({
        Name: \`/amplify/contractor-saas/\${userPoolId}/\${ssmSuffix}\`,
      }));
      const ssmTable = paramRes && paramRes.Parameter && paramRes.Parameter.Value;
      if (typeof ssmTable === 'string' && ssmTable.trim()) {
        const resolved = ssmTable.trim();
        tableCache.set(cacheKey, resolved);
        return { tableName: resolved, source: 'ssm' };
      }
    } catch (ssmErr) {
      console.warn(\`[PreToken] SSM lookup fallback for \${tablePrefix}:\`, ssmErr && ssmErr.message ? ssmErr.message : ssmErr);
    }
  }

  // 2. Fallback: ListTables + CloudFormation stack tag disambiguation
  const tableRegex = new RegExp(\`^\${tablePrefix}-[A-Za-z0-9_-]+$\`);
  const candidates = [];
  let exclusiveStartTableName;
  do {
    const res = await ddb.send(new ListTablesCommand({ ExclusiveStartTableName: exclusiveStartTableName }));
    for (const t of res.TableNames || []) {
      if (tableRegex.test(t)) {
        candidates.push(t);
      }
    }
    exclusiveStartTableName = res.LastEvaluatedTableName;
  } while (exclusiveStartTableName);

  if (candidates.length === 1) {
    tableCache.set(cacheKey, candidates[0]);
    return { tableName: candidates[0], source: 'list-single' };
  }

  const stackPrefix = extractAmplifyStackPrefix();
  const region = process.env.AWS_REGION || 'us-east-1';
  if (candidates.length > 1 && stackPrefix) {
    const fnArn = (lambdaContext && lambdaContext.invokedFunctionArn) || process.env.AWS_LAMBDA_FUNCTION_ARN || '';
    const arnParts = fnArn.split(':');
    const partition = arnParts[1] || 'aws';
    const accountId = arnParts.length >= 5 && /^\\d{12}$/.test(arnParts[4]) ? arnParts[4] : null;
    for (const tableName of candidates) {
      try {
        if (!accountId) break;
        const arn = \`arn:\${partition}:dynamodb:\${region}:\${accountId}:table/\${tableName}\`;
        const tagsRes = await ddb.send(new ListTagsOfResourceCommand({ ResourceArn: arn }));
        const stackTag = (tagsRes.Tags || []).find((tag) => tag.Key === 'aws:cloudformation:stack-name');
        if (stackTag && typeof stackTag.Value === 'string' && stackTag.Value.startsWith(stackPrefix)) {
          tableCache.set(cacheKey, tableName);
          return { tableName, source: 'list-tag' };
        }
      } catch {
        // Ignore tag lookup failures and continue checking
      }
    }
  }

  if (candidates.length > 0) {
    console.warn(\`[PreToken] Multiple \${tablePrefix} tables without SSM/tag match; falling back to first candidate.\`, {
      selected: candidates[0],
      candidates,
      stackPrefix,
    });
    return { tableName: candidates[0], source: 'list-fallback' };
  }

  if (tablePrefix === 'UserProfile') {
    console.error('[PreToken] No UserProfile DynamoDB table found in account/region.');
  }
  return { tableName: null, source: 'none' };
}

function isMatchingSubOrUnbound(profile, sub) {
  if (!profile) return false;
  const itemSub = typeof profile.cognitoSub === 'string' ? profile.cognitoSub.trim() : '';
  const itemId = typeof profile.id === 'string' ? profile.id.trim() : '';
  if (sub && (itemSub === sub || itemId === sub)) return true;
  // Allow email fallback only for unbound legacy/pre-seeded profiles with no cognitoSub
  if (!itemSub) return true;
  return false;
}

function pickBestProfile(items, currentFallback, sub) {
  let fallback = currentFallback || null;
  let skippedStale = 0;
  for (const raw of items || []) {
    const parsed = fromAttr(raw);
    if (!parsed) continue;
    if (sub && !isMatchingSubOrUnbound(parsed, sub)) {
      skippedStale += 1;
      console.warn('[PreToken] Ignoring stale/mismatched UserProfile for email; cognitoSub differs from caller sub.', {
        profileId: parsed.id || null,
        storedSub: parsed.cognitoSub || null,
        callerSub: sub,
        organizationId: hasOrgId(parsed) ? parsed.organizationId.trim() : null,
      });
      continue;
    }
    const isExactSub = Boolean(
      sub && (
        (typeof parsed.cognitoSub === 'string' && parsed.cognitoSub.trim() === sub) ||
        (typeof parsed.id === 'string' && parsed.id.trim() === sub)
      )
    );
    if (hasOrgId(parsed) && isExactSub) return { matched: parsed, fallback, skippedStale };
    if (hasOrgId(parsed) && !fallback) {
      fallback = parsed;
    } else if (!fallback) {
      fallback = parsed;
    }
  }
  return { matched: null, fallback, skippedStale };
}

async function findUserProfile(tableName, sub, rawEmail) {
  if (!tableName) return null;

  const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
  const trimmedRawEmail = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  let fallback = null;

  // 1. Strongly consistent primary-key lookup (bootstrapOrganization & inviteOrganizationUser use id=sub)
  if (sub) {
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
    } catch (err) {
      console.warn('[PreToken] GetItem by id fallback:', err && err.message ? err.message : err);
    }

    try {
      const bySub = await ddb.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'userProfilesByCognitoSub',
        KeyConditionExpression: 'cognitoSub = :sub',
        ExpressionAttributeValues: { ':sub': { S: sub } },
        Limit: 10,
      }));
      const picked = pickBestProfile(bySub.Items, fallback, sub);
      if (picked.matched) return picked.matched;
      fallback = picked.fallback;
    } catch (err) {
      console.warn('[PreToken] userProfilesByCognitoSub query fallback:', err && err.message ? err.message : err);
    }
  }

  const emailCandidates = Array.from(new Set([email, trimmedRawEmail].filter(Boolean)));
  for (const emailVal of emailCandidates) {
    try {
      let exclusiveStartKey;
      do {
        const byEmail = await ddb.send(new QueryCommand({
          TableName: tableName,
          IndexName: 'userProfilesByEmail',
          KeyConditionExpression: 'email = :email',
          ExpressionAttributeValues: { ':email': { S: emailVal } },
          ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
        }));
        const picked = pickBestProfile(byEmail.Items, fallback, sub);
        if (picked.matched) return picked.matched;
        fallback = picked.fallback;
        exclusiveStartKey = byEmail.LastEvaluatedKey;
      } while (exclusiveStartKey);
    } catch (err) {
      console.warn('[PreToken] userProfilesByEmail query fallback:', err && err.message ? err.message : err);
    }
  }

  // Paginated scan fallback with case-insensitive email comparison in JS
  if (!sub && !email) return fallback;

  let exclusiveStartKey;
  do {
    const scanRes = await ddb.send(new ScanCommand({
      TableName: tableName,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    const matches = (scanRes.Items || []).filter((item) => {
      const parsed = fromAttr(item);
      if (!parsed) return false;
      const itemSub = typeof parsed.cognitoSub === 'string' ? parsed.cognitoSub.trim() : '';
      const itemId = typeof parsed.id === 'string' ? parsed.id.trim() : '';
      const itemEmail = typeof parsed.email === 'string' ? parsed.email.trim().toLowerCase() : '';
      const subMatches = Boolean(sub && (itemSub === sub || itemId === sub));
      const emailUnboundMatches = Boolean(email && itemEmail === email && !itemSub);
      return subMatches || emailUnboundMatches;
    });
    const picked = pickBestProfile(matches, fallback, sub);
    if (picked.matched) return picked.matched;
    fallback = picked.fallback;
    exclusiveStartKey = scanRes.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return fallback;
}

function parseEventVersion(event) {
  const raw = event && event.version ? String(event.version).trim() : '1';
  const cleaned = raw.replace(/^v/i, '').split('_')[0];
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : 1;
}

function buildTokenOverrideResponse(event, claimsToAddOrOverride, groupsToOverride) {
  if (parseEventVersion(event) >= 2) {
    // Cognito V2_0 expects groupOverrideDetails directly under claimsAndScopeOverrideDetails
    // alongside idTokenGeneration and accessTokenGeneration.
    return {
      claimsAndScopeOverrideDetails: {
        idTokenGeneration: {
          claimsToAddOrOverride,
        },
        accessTokenGeneration: {
          claimsToAddOrOverride,
        },
        groupOverrideDetails: {
          groupsToOverride,
        },
      },
    };
  }
  return {
    claimsOverrideDetails: {
      claimsToAddOrOverride,
      groupOverrideDetails: {
        groupsToOverride,
      },
    },
  };
}

exports.handler = async (event, context) => {
  const attrs = (event.request && event.request.userAttributes) || {};
  const sub = attrs.sub || event.userName || '';
  const rawEmail = typeof attrs.email === 'string' ? attrs.email : '';
  const email = rawEmail.trim().toLowerCase();
  const userPoolId = (event && event.userPoolId) || process.env.USER_POOL_ID || '';
  const triggerSource = (event && event.triggerSource) || null;
  const version = (event && event.version) ? String(event.version) : '1';

  let tableName = null;
  let tableSource = 'none';
  let profile = null;
  let organization = null;
  try {
    const resolved = await resolveTableName({
      envVar: 'USER_PROFILE_TABLE',
      tablePrefix: 'UserProfile',
      ssmSuffix: 'user-profile-table',
      userPoolId,
      lambdaContext: context,
    });
    tableName = resolved.tableName;
    tableSource = resolved.source;
    profile = await findUserProfile(tableName, sub, rawEmail);

    if (profile && hasOrgId(profile) && (process.env.ORGANIZATION_TABLE || (ssmClient && userPoolId))) {
      try {
        const orgResolved = await resolveTableName({
          envVar: 'ORGANIZATION_TABLE',
          tablePrefix: 'Organization',
          ssmSuffix: 'organization-table',
          userPoolId,
          lambdaContext: context,
        });
        if (orgResolved.tableName) {
          const orgRes = await ddb.send(new GetItemCommand({
            TableName: orgResolved.tableName,
            Key: { id: { S: profile.organizationId.trim() } },
          }));
          if (orgRes.Item) {
            organization = fromAttr(orgRes.Item);
          }
        }
      } catch (orgErr) {
        console.warn('[PreToken] Optional Organization lookup skipped:', orgErr && orgErr.message ? orgErr.message : orgErr);
      }
    }
  } catch (err) {
    console.error('[PreToken] Failed to query UserProfile:', err);
  }

  if (profile && profile.status === 'Inactive') {
    console.warn('[PreToken] Blocking inactive user profile.', {
      sub: sub || null,
      email: email || null,
      organizationId: hasOrgId(profile) ? profile.organizationId.trim() : null,
      triggerSource,
      version,
    });
    throw new Error('Your account has been deactivated. Contact your organization administrator.');
  }

  const orgId = hasOrgId(profile) ? profile.organizationId.trim() : null;

  if (!profile || !orgId) {
    const reason = !profile ? 'UserProfile not found' : 'UserProfile missing organizationId';
    console.warn(\`[PreToken] \${reason}; issuing onboarding-only claims.\`, {
      sub: sub || null,
      email: email || null,
      profileFound: Boolean(profile),
      profileId: profile && profile.id ? profile.id : null,
      tableName: tableName || null,
      tableSource,
      triggerSource,
      version,
    });
    // User is authenticated but has not joined or created an organization yet.
    // Clear groups so AppSync rejects all tenant model access until onboarding completes.
    event.response = buildTokenOverrideResponse(
      event,
      {
        needsOnboarding: 'true',
        orgStatus: profile && profile.status ? String(profile.status) : 'Pending',
      },
      []
    );
    return event;
  }

  const normalizedRole = String(profile.role || 'Technician').trim().toLowerCase();
  const isAdmin = normalizedRole === 'admin';
  const isDispatcher = normalizedRole === 'dispatcher';
  const isDispatcherOrAdmin = isAdmin || isDispatcher;
  const baseGroup = isAdmin ? 'Admin' : isDispatcher ? 'Dispatcher' : 'Technician';
  const tenantGroup = isDispatcherOrAdmin
    ? \`org:\${orgId}:admin\`
    : \`org:\${orgId}:tech\`;

  // Preserve non-tenant Cognito user pool groups while replacing stale org:* claims
  const existingGroups = Array.isArray(
    event &&
    event.request &&
    event.request.groupConfiguration &&
    event.request.groupConfiguration.groupsToOverride
  )
    ? event.request.groupConfiguration.groupsToOverride
        .map((g) => (typeof g === 'string' ? g.trim() : ''))
        .filter((g) => g && !/^org:[^:]+:(admin|tech)$/.test(g))
    : [];
  const groupsToOverride = Array.from(new Set([...existingGroups, baseGroup, tenantGroup]));
  const orgStatus = organization && organization.status
    ? String(organization.status)
    : String(profile.status || 'Active');

  console.info('[PreToken] Applied tenant claims and groups.', {
    sub: sub || null,
    organizationId: orgId,
    orgRole: baseGroup,
    orgStatus,
    groupsToOverride,
    tableName,
    tableSource,
    triggerSource,
    version,
  });

  event.response = buildTokenOverrideResponse(
    event,
    {
      organizationId: orgId,
      'custom:organizationId': orgId,
      orgRole: baseGroup,
      orgStatus,
      needsOnboarding: 'false',
    },
    groupsToOverride
  );

  return event;
};
`),
    }),
  {
    resourceGroupName: 'auth',
  }
);
