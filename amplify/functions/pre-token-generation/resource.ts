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
    console.warn('[PreToken] Falling back to first UserProfile candidate table:', {
      selected: candidates[0],
      candidateCount: candidates.length,
      stackPrefix,
    });
    cachedUserProfileTable = candidates[0];
  } else {
    console.error('[PreToken] No UserProfile DynamoDB table found in account/region.');
  }
  return cachedUserProfileTable;
}

async function findUserProfile(tableName, sub, email) {
  if (!tableName) return null;

  // 1. Strongly consistent primary-key lookup (bootstrapOrganization & inviteOrganizationUser use id=sub)
  if (sub) {
    try {
      const direct = await ddb.send(new GetItemCommand({
        TableName: tableName,
        Key: { id: { S: sub } },
        ConsistentRead: true,
      }));
      if (direct.Item) {
        return fromAttr(direct.Item);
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

  // Paginated scan fallback without Limit (DynamoDB Limit applies before FilterExpression)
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

  let exclusiveStartKey;
  do {
    const scanRes = await ddb.send(new ScanCommand({
      TableName: tableName,
      FilterExpression: filterParts.join(' OR '),
      ExpressionAttributeValues: exprVals,
      ...(exclusiveStartKey ? { ExclusiveStartKey: exclusiveStartKey } : {}),
    }));
    if (scanRes.Items && scanRes.Items.length > 0) {
      return fromAttr(scanRes.Items[0]);
    }
    exclusiveStartKey = scanRes.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return null;
}

function buildTokenOverrideResponse(event, claimsToAddOrOverride, groupsToOverride) {
  const versionNum = Number(event && event.version ? event.version : '1');
  if (versionNum >= 2) {
    // V2_0 populates both Access Token (AppSync GraphQL auth) and ID Token claims
    return {
      claimsAndScopeOverrideDetails: {
        idTokenGeneration: {
          claimsToAddOrOverride,
          groupOverrideDetails: {
            groupsToOverride,
          },
        },
        accessTokenGeneration: {
          claimsToAddOrOverride,
          groupOverrideDetails: {
            groupsToOverride,
          },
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
  const email = typeof attrs.email === 'string' ? attrs.email.trim().toLowerCase() : '';

  let tableName = null;
  let profile = null;
  try {
    tableName = await resolveUserProfileTableName(context);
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
    console.warn('[PreToken] UserProfile missing or lacks organizationId; issuing onboarding-only claims.', {
      sub: sub || null,
      email: email || null,
      tableName: tableName || null,
      profileFound: Boolean(profile),
      triggerSource: event && event.triggerSource ? event.triggerSource : null,
      version: event && event.version ? event.version : '1',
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

  const rawRole = String(profile.role || 'Technician').trim();
  const isDispatcherOrAdmin = rawRole === 'Admin' || rawRole === 'Dispatcher';
  const baseGroup = rawRole === 'Admin' ? 'Admin' : rawRole === 'Dispatcher' ? 'Dispatcher' : 'Technician';
  const tenantGroup = isDispatcherOrAdmin
    ? \`org:\${orgId}:admin\`
    : \`org:\${orgId}:tech\`;

  event.response = buildTokenOverrideResponse(
    event,
    {
      organizationId: orgId,
      'custom:organizationId': orgId,
      orgRole: baseGroup,
      orgStatus: String(profile.status || 'Active'),
      needsOnboarding: 'false',
    },
    [baseGroup, tenantGroup]
  );

  return event;
};
`),
    }),
  {
    resourceGroupName: 'auth',
  }
);
