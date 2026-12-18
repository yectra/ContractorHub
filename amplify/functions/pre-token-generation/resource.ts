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
  ListTablesCommand,
  ListTagsOfResourceCommand,
  QueryCommand,
  ScanCommand,
} = require('@aws-sdk/client-dynamodb');

const ddb = new DynamoDBClient({});
let cachedUserProfileTable = process.env.USER_PROFILE_TABLE || null;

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

function extractAmplifyStackPrefix() {
  const fnName = process.env.AWS_LAMBDA_FUNCTION_NAME || '';
  const match = fnName.match(/^(amplify-[a-zA-Z0-9-]+-[a-z0-9]{6,12})-/);
  return match ? match[1] : null;
}

async function resolveUserProfileTableName(lambdaContext) {
  if (cachedUserProfileTable) return cachedUserProfileTable;

  const candidates = [];
  let exclusiveStartTableName;
  do {
    const res = await ddb.send(new ListTablesCommand({ ExclusiveStartTableName: exclusiveStartTableName }));
    for (const t of res.TableNames || []) {
      if (/^UserProfile-[A-Za-z0-9]+-NONE$/.test(t)) {
        candidates.push(t);
      }
    }
    exclusiveStartTableName = res.LastEvaluatedTableName;
  } while (exclusiveStartTableName);

  if (candidates.length === 1) {
    cachedUserProfileTable = candidates[0];
    return cachedUserProfileTable;
  }

  const stackPrefix = extractAmplifyStackPrefix();
  const region = process.env.AWS_REGION || 'us-east-1';
  if (candidates.length > 1 && stackPrefix) {
    const fnArn = (lambdaContext && lambdaContext.invokedFunctionArn) || process.env.AWS_LAMBDA_FUNCTION_ARN || '';
    const accountIdMatch = fnArn.match(/:(\\d{12}):/);
    for (const tableName of candidates) {
      try {
        if (!accountIdMatch) break;
        const arn = \`arn:aws:dynamodb:\${region}:\${accountIdMatch[1]}:table/\${tableName}\`;
        const tagsRes = await ddb.send(new ListTagsOfResourceCommand({ ResourceArn: arn }));
        const stackTag = (tagsRes.Tags || []).find((tag) => tag.Key === 'aws:cloudformation:stack-name');
        if (stackTag && typeof stackTag.Value === 'string' && stackTag.Value.startsWith(stackPrefix)) {
          cachedUserProfileTable = tableName;
          return cachedUserProfileTable;
        }
      } catch {
        // Ignore tag lookup failures and continue checking
      }
    }
  }

  if (candidates.length > 0) {
    cachedUserProfileTable = candidates[0];
  }
  return cachedUserProfileTable;
}

async function findUserProfile(tableName, sub, email) {
  if (!tableName) return null;

  if (sub) {
    try {
      const bySub = await ddb.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'userProfilesByCognitoSub',
        KeyConditionExpression: 'cognitoSub = :sub',
        ExpressionAttributeValues: { ':sub': { S: sub } },
        Limit: 1,
      }));
      if (bySub.Items && bySub.Items.length > 0) {
        return fromAttr(bySub.Items[0]);
      }
    } catch (err) {
      console.warn('[PreToken] userProfilesByCognitoSub query fallback:', err && err.message ? err.message : err);
    }
  }

  if (email) {
    try {
      const byEmail = await ddb.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'userProfilesByEmail',
        KeyConditionExpression: 'email = :email',
        ExpressionAttributeValues: { ':email': { S: email } },
        Limit: 1,
      }));
      if (byEmail.Items && byEmail.Items.length > 0) {
        return fromAttr(byEmail.Items[0]);
      }
    } catch (err) {
      console.warn('[PreToken] userProfilesByEmail query fallback:', err && err.message ? err.message : err);
    }
  }

  // Final bounded scan fallback if GSIs are not yet created
  const filterParts = [];
  const exprVals = {};
  if (sub) {
    filterParts.push('cognitoSub = :sub');
    exprVals[':sub'] = { S: sub };
  }
  if (email) {
    filterParts.push('email = :email');
    exprVals[':email'] = { S: email };
  }
  if (filterParts.length === 0) return null;

  const scanRes = await ddb.send(new ScanCommand({
    TableName: tableName,
    FilterExpression: filterParts.join(' OR '),
    ExpressionAttributeValues: exprVals,
    Limit: 5,
  }));
  return scanRes.Items && scanRes.Items.length > 0 ? fromAttr(scanRes.Items[0]) : null;
}

exports.handler = async (event, context) => {
  const attrs = (event.request && event.request.userAttributes) || {};
  const sub = attrs.sub || event.userName || '';
  const email = typeof attrs.email === 'string' ? attrs.email.trim().toLowerCase() : '';

  let profile = null;
  try {
    const tableName = await resolveUserProfileTableName(context);
    profile = await findUserProfile(tableName, sub, email);
  } catch (err) {
    console.error('[PreToken] Failed to query UserProfile:', err);
  }

  if (profile && profile.status === 'Inactive') {
    throw new Error('Your account has been deactivated. Contact your organization administrator.');
  }

  const orgId = profile && typeof profile.organizationId === 'string' && profile.organizationId.trim()
    ? profile.organizationId.trim()
    : null;

  if (!profile || !orgId) {
    // User is authenticated but has not joined or created an organization yet.
    // Clear groups so AppSync rejects all tenant model access until onboarding completes.
    event.response = {
      claimsOverrideDetails: {
        claimsToAddOrOverride: {
          needsOnboarding: 'true',
          orgStatus: profile && profile.status ? String(profile.status) : 'Pending',
        },
        groupOverrideDetails: {
          groupsToOverride: [],
        },
      },
    };
    return event;
  }

  const rawRole = String(profile.role || 'Technician').trim();
  const isDispatcherOrAdmin = rawRole === 'Admin' || rawRole === 'Dispatcher';
  const baseGroup = rawRole === 'Admin' ? 'Admin' : rawRole === 'Dispatcher' ? 'Dispatcher' : 'Technician';
  const tenantGroup = isDispatcherOrAdmin
    ? \`org:\${orgId}:admin\`
    : \`org:\${orgId}:tech\`;

  event.response = {
    claimsOverrideDetails: {
      claimsToAddOrOverride: {
        organizationId: orgId,
        'custom:organizationId': orgId,
        orgRole: baseGroup,
        orgStatus: String(profile.status || 'Active'),
        needsOnboarding: 'false',
      },
      groupOverrideDetails: {
        groupsToOverride: [baseGroup, tenantGroup],
      },
    },
  };

  return event;
};
`),
    }),
  {
    resourceGroupName: 'auth',
  }
);
