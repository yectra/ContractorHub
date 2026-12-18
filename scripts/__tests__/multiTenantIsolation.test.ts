/**
 * Automated Phase 3 Multi-Tenant Isolation Verification Tests
 *
 * Extracts and executes the inline Lambda handlers from:
 * - `amplify/functions/pre-token-generation/resource.ts`
 * - `amplify/functions/tenant-onboarding/resource.ts`
 * - `amplify/functions/job-lifecycle/resource.ts`
 * using mocked AWS SDK v3 clients to verify tenant isolation, role scoping,
 * inactive account blocking, and privilege escalation guards offline.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';

function loadInlineLambda(
  resourceRelativePath: string,
  mockModules: Record<string, unknown>,
  envOverrides: Record<string, string> = {}
): { handler: (event: any, context?: any) => Promise<any> } {
  const absPath = path.resolve(process.cwd(), resourceRelativePath);
  const src = fs.readFileSync(absPath, 'utf8');
  const match = src.match(/code:\s*Code\.fromInline\(`([\s\S]*?)`\),/);
  assert(match && match[1], `Could not extract inline code from ${resourceRelativePath}`);

  // Unescape template literal escapes used inside the TypeScript file
  const code = match[1]
    .replace(/\\`/g, '`')
    .replace(/\\\$\{/g, '${')
    .replace(/\\\\/g, '\\');

  const exportsObj: Record<string, any> = {};
  const moduleObj = { exports: exportsObj };
  const sandbox = {
    exports: exportsObj,
    module: moduleObj,
    require: (id: string) => {
      if (id === 'node:crypto' || id === 'crypto') return crypto;
      if (id in mockModules) return mockModules[id];
      throw new Error(`Unexpected require("${id}") in inline Lambda ${resourceRelativePath}`);
    },
    process: {
      env: {
        AWS_REGION: 'us-east-1',
        AWS_LAMBDA_FUNCTION_NAME: 'amplify-contractorsaas-test-sandbox-123456-pretoken',
        ...envOverrides,
      },
    },
    console,
    Date,
    Buffer,
  };

  vm.runInNewContext(code, sandbox, { filename: resourceRelativePath });
  return moduleObj.exports as { handler: (event: any, context?: any) => Promise<any> };
}

async function runTests() {
  console.log('--- Running Phase 3 Multi-Tenant Lambda Isolation Tests ---');

  // =========================================================================
  // 1. Pre-Token Generation Lambda
  // =========================================================================
  {
    const profiles = [
      {
        id: 'prof-admin-a',
        cognitoSub: { S: 'sub-admin-a' },
        email: { S: 'admin@orga.com' },
        organizationId: { S: 'org-a' },
        role: { S: 'Admin' },
        status: { S: 'Active' },
      },
      {
        id: 'prof-tech-a',
        cognitoSub: { S: 'sub-tech-a' },
        email: { S: 'tech@orga.com' },
        organizationId: { S: 'org-a' },
        role: { S: 'Technician' },
        status: { S: 'Active' },
      },
      {
        id: 'prof-inactive',
        cognitoSub: { S: 'sub-inactive' },
        email: { S: 'inactive@orga.com' },
        organizationId: { S: 'org-a' },
        role: { S: 'Dispatcher' },
        status: { S: 'Inactive' },
      },
    ];

    class FakeCommand {
      input: any;
      constructor(input: any) {
        this.input = input;
      }
    }
    class GetItemCommand extends FakeCommand {}
    class ListTablesCommand extends FakeCommand {}
    class ListTagsOfResourceCommand extends FakeCommand {}
    class QueryCommand extends FakeCommand {}
    class ScanCommand extends FakeCommand {}
    class DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof ListTablesCommand) {
          return { TableNames: ['UserProfile-abc123-NONE'] };
        }
        if (cmd instanceof GetItemCommand) {
          const id = cmd.input.Key?.id?.S;
          const found = profiles.find((p) => p.id === id || p.cognitoSub.S === id);
          return { Item: found };
        }
        if (cmd instanceof QueryCommand) {
          const sub = cmd.input.ExpressionAttributeValues?.[':sub']?.S;
          const email = cmd.input.ExpressionAttributeValues?.[':email']?.S;
          const found = profiles.find(
            (p) => (sub && p.cognitoSub.S === sub) || (email && p.email.S === email)
          );
          return { Items: found ? [found] : [] };
        }
        return { Items: [] };
      }
    }

    const preToken = loadInlineLambda('amplify/functions/pre-token-generation/resource.ts', {
      '@aws-sdk/client-dynamodb': {
        DynamoDBClient,
        GetItemCommand,
        ListTablesCommand,
        ListTagsOfResourceCommand,
        QueryCommand,
        ScanCommand,
      },
    });

    // 1a. Active Admin gets org:<id>:admin + organizationId claims
    const adminRes = await preToken.handler(
      {
        userName: 'sub-admin-a',
        request: { userAttributes: { sub: 'sub-admin-a', email: 'admin@orga.com' } },
      },
      { invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:test' }
    );
    assert.deepStrictEqual(
      Array.from(adminRes.response.claimsOverrideDetails.groupOverrideDetails.groupsToOverride),
      ['Admin', 'org:org-a:admin']
    );
    assert.strictEqual(adminRes.response.claimsOverrideDetails.claimsToAddOrOverride.organizationId, 'org-a');
    assert.strictEqual(adminRes.response.claimsOverrideDetails.claimsToAddOrOverride.needsOnboarding, 'false');

    // 1b. Active Technician gets org:<id>:tech
    const techRes = await preToken.handler({
      userName: 'sub-tech-a',
      request: { userAttributes: { sub: 'sub-tech-a', email: 'tech@orga.com' } },
    });
    assert.deepStrictEqual(
      Array.from(techRes.response.claimsOverrideDetails.groupOverrideDetails.groupsToOverride),
      ['Technician', 'org:org-a:tech']
    );

    // 1c. Un-onboarded user gets empty groups & needsOnboarding='true'
    const newRes = await preToken.handler({
      userName: 'sub-new-user',
      request: { userAttributes: { sub: 'sub-new-user', email: 'new@orgb.com' } },
    });
    assert.deepStrictEqual(
      Array.from(newRes.response.claimsOverrideDetails.groupOverrideDetails.groupsToOverride),
      []
    );
    assert.strictEqual(newRes.response.claimsOverrideDetails.claimsToAddOrOverride.needsOnboarding, 'true');

    // 1d. Inactive user is blocked
    await assert.rejects(
      () =>
        preToken.handler({
          userName: 'sub-inactive',
          request: { userAttributes: { sub: 'sub-inactive', email: 'inactive@orga.com' } },
        }),
      /deactivated/i
    );

    // 1e. Cognito V2_0 places groupOverrideDetails directly under claimsAndScopeOverrideDetails
    // and preserves existing non-org Cognito groups while removing stale org:* groups
    const adminV2Res = await preToken.handler(
      {
        version: '2',
        triggerSource: 'TokenGeneration_RefreshTokens',
        userName: 'sub-admin-a',
        request: {
          userAttributes: { sub: 'sub-admin-a', email: 'admin@orga.com' },
          groupConfiguration: {
            groupsToOverride: ['Dispatcher', 'org:stale-org:admin'],
          },
        },
      },
      { invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:test' }
    );
    const v2Details = adminV2Res.response.claimsAndScopeOverrideDetails;
    assert.deepStrictEqual(
      Array.from(v2Details.groupOverrideDetails.groupsToOverride),
      ['Dispatcher', 'Admin', 'org:org-a:admin']
    );
    assert.strictEqual((v2Details.accessTokenGeneration as any).groupOverrideDetails, undefined);
    assert.strictEqual((v2Details.idTokenGeneration as any).groupOverrideDetails, undefined);
    assert.strictEqual(v2Details.accessTokenGeneration.claimsToAddOrOverride.organizationId, 'org-a');
    assert.strictEqual(v2Details.idTokenGeneration.claimsToAddOrOverride.organizationId, 'org-a');

    // 1f. AUTH_STACK_NAME disambiguates UserProfile tables across multiple sandboxes in the same account
    class MultiTableDynamoDBClient extends DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof ListTablesCommand) {
          return { TableNames: ['UserProfile-wrongstack-NONE', 'UserProfile-rightstack-NONE'] };
        }
        if (cmd instanceof ListTagsOfResourceCommand) {
          const stackName = cmd.input.ResourceArn.includes('rightstack')
            ? 'amplify-contractorsaas-Karuna-sandbox-4da4af12f8-data7552DF31-XYZ'
            : 'amplify-contractorsaas-OtherDev-sandbox-9999999999-data-ABC';
          return { Tags: [{ Key: 'aws:cloudformation:stack-name', Value: stackName }] };
        }
        if (cmd instanceof GetItemCommand || cmd instanceof QueryCommand) {
          assert.strictEqual(cmd.input.TableName, 'UserProfile-rightstack-NONE');
        }
        return super.send(cmd);
      }
    }
    const multiTablePreToken = loadInlineLambda(
      'amplify/functions/pre-token-generation/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient: MultiTableDynamoDBClient,
          GetItemCommand,
          ListTablesCommand,
          ListTagsOfResourceCommand,
          QueryCommand,
          ScanCommand,
        },
      },
      {
        AUTH_STACK_NAME: 'amplify-contractorsaas-Karuna-sandbox-4da4af12f8-authA98743C5-XYZ',
        AWS_LAMBDA_FUNCTION_NAME: 'truncated-cfn-fn-name',
      }
    );
    const multiV2 = await multiTablePreToken.handler(
      {
        version: '2',
        userName: 'sub-admin-a',
        request: { userAttributes: { sub: 'sub-admin-a', email: 'admin@orga.com' } },
      },
      { invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:truncated-cfn-fn-name' }
    );
    assert.deepStrictEqual(
      Array.from(
        multiV2.response.claimsAndScopeOverrideDetails.groupOverrideDetails.groupsToOverride
      ),
      ['Admin', 'org:org-a:admin']
    );

    // 1g. SSM parameter resolves the exact UserProfile table even when DynamoDB tables lack stack tags
    class NoTagMultiTableDdb extends DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof ListTablesCommand) {
          return { TableNames: ['UserProfile-stale111-NONE', 'UserProfile-active222-NONE'] };
        }
        if (cmd instanceof ListTagsOfResourceCommand) {
          return { Tags: [] };
        }
        if (cmd instanceof GetItemCommand || cmd instanceof QueryCommand) {
          assert.strictEqual(cmd.input.TableName, 'UserProfile-active222-NONE');
        }
        return super.send(cmd);
      }
    }
    class GetParameterCommand extends FakeCommand {}
    class SSMClient {
      async send(cmd: any) {
        if (cmd instanceof GetParameterCommand) {
          if (cmd.input.Name === '/amplify/contractor-saas/us-east-1_ActivePool/user-profile-table') {
            return { Parameter: { Value: 'UserProfile-active222-NONE' } };
          }
          if (cmd.input.Name === '/amplify/contractor-saas/us-east-1_ActivePool/organization-table') {
            return { Parameter: { Value: 'Organization-active222-NONE' } };
          }
        }
        throw new Error('ParameterNotFound');
      }
    }
    const ssmPreToken = loadInlineLambda(
      'amplify/functions/pre-token-generation/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient: NoTagMultiTableDdb,
          GetItemCommand,
          ListTablesCommand,
          ListTagsOfResourceCommand,
          QueryCommand,
          ScanCommand,
        },
        '@aws-sdk/client-ssm': {
          SSMClient,
          GetParameterCommand,
        },
      }
    );
    const ssmRes = await ssmPreToken.handler({
      version: '2',
      userPoolId: 'us-east-1_ActivePool',
      triggerSource: 'TokenGeneration_RefreshTokens',
      userName: 'sub-admin-a',
      request: { userAttributes: { sub: 'sub-admin-a', email: 'admin@orga.com' } },
    });
    assert.deepStrictEqual(
      Array.from(ssmRes.response.claimsAndScopeOverrideDetails.groupOverrideDetails.groupsToOverride),
      ['Admin', 'org:org-a:admin']
    );

    // 1h. Case-insensitive email scan fallback & preferring profile with organizationId over stale record
    class DupProfileDdb extends DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof GetItemCommand) {
          return {
            Item: {
              id: { S: 'sub-dup-user' },
              email: { S: 'cifexam509@keyoils.com' },
              status: { S: 'Active' },
            },
          };
        }
        if (cmd instanceof QueryCommand) {
          return { Items: [] };
        }
        if (cmd instanceof ScanCommand) {
          return {
            Items: [
              {
                id: { S: 'legacy-email-row' },
                email: { S: 'CifExam509@KeyOils.com' },
                organizationId: { S: 'org-keyoils' },
                role: { S: 'Admin' },
                status: { S: 'Active' },
              },
            ],
          };
        }
        return super.send(cmd);
      }
    }
    const dupPreToken = loadInlineLambda(
      'amplify/functions/pre-token-generation/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient: DupProfileDdb,
          GetItemCommand,
          ListTablesCommand,
          ListTagsOfResourceCommand,
          QueryCommand,
          ScanCommand,
        },
      },
      { USER_PROFILE_TABLE: 'UserProfile-test' }
    );
    const dupRes = await dupPreToken.handler({
      version: '2',
      userName: 'sub-dup-user',
      request: { userAttributes: { sub: 'sub-dup-user', email: 'cifexam509@keyoils.com' } },
    });
    assert.deepStrictEqual(
      Array.from(dupRes.response.claimsAndScopeOverrideDetails.groupOverrideDetails.groupsToOverride),
      ['Admin', 'org:org-keyoils:admin']
    );

    console.log('✓ Pre-Token Generation V1/V2 claim injection, SSM + AUTH_STACK_NAME disambiguation, onboarding, and inactive block passed');
  }

  // =========================================================================
  // 2. Job-Lifecycle Cross-Tenant & Technician Ownership Enforcement
  // =========================================================================
  {
    const jobsTable: Record<string, any> = {
      'job-a1': {
        id: { S: 'job-a1' },
        organizationId: { S: 'org-a' },
        serviceRequestId: { S: 'sr-a1' },
        techId: { S: 'tech-a1' },
        technicianOwner: { S: 'sub-tech-a1' },
        status: { S: 'Scheduled' },
        version: { N: '1' },
        updatedAt: { S: '2026-12-18T00:00:00.000Z' },
      },
    };
    const srTable: Record<string, any> = {
      'sr-a1': {
        id: { S: 'sr-a1' },
        organizationId: { S: 'org-a' },
        assignedTechnicianId: { S: 'tech-a1' },
        assignedTechnicianOwner: { S: 'sub-tech-a1' },
        status: { S: 'Assigned' },
        version: { N: '1' },
        updatedAt: { S: '2026-12-18T00:00:00.000Z' },
      },
    };

    class FakeCmd {
      input: any;
      constructor(input: any) {
        this.input = input;
      }
    }
    class GetItemCommand extends FakeCmd {}
    class UpdateItemCommand extends FakeCmd {}
    class ScanCommand extends FakeCmd {}
    class DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof GetItemCommand) {
          const table = cmd.input.TableName === 'ScheduledJob' ? jobsTable : srTable;
          return { Item: table[cmd.input.Key.id.S] };
        }
        if (cmd instanceof ScanCommand) {
          return { Items: [] };
        }
        if (cmd instanceof UpdateItemCommand) {
          return {};
        }
        return {};
      }
    }

    const lifecycle = loadInlineLambda(
      'amplify/functions/job-lifecycle/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient,
          GetItemCommand,
          UpdateItemCommand,
          ScanCommand,
        },
      },
      {
        SCHEDULED_JOB_TABLE: 'ScheduledJob',
        SERVICE_REQUEST_TABLE: 'ServiceRequest',
      }
    );

    // 2a. Cross-org Admin (org-b) trying to mutate org-a job -> 403 FORBIDDEN
    const crossOrgRes = await lifecycle.handler({
      info: { fieldName: 'transitionJobStatus' },
      identity: { sub: 'sub-admin-b', groups: ['Admin', 'org:org-b:admin'] },
      arguments: { jobId: 'job-a1', targetStatus: 'InProgress', expectedVersion: 1 },
    });
    assert.strictEqual(crossOrgRes.success, false);
    assert.strictEqual(crossOrgRes.statusCode, 403);
    assert.strictEqual(crossOrgRes.code, 'FORBIDDEN');

    // 2b. Same-org other technician (sub-tech-a2) trying to mutate sub-tech-a1's job -> 403 FORBIDDEN
    const otherTechRes = await lifecycle.handler({
      info: { fieldName: 'transitionJobStatus' },
      identity: { sub: 'sub-tech-a2', groups: ['Technician', 'org:org-a:tech'] },
      arguments: {
        jobId: 'job-a1',
        targetStatus: 'InProgress',
        expectedVersion: 1,
        userRole: 'Admin', // Privilege escalation attempt must be ignored
      },
    });
    assert.strictEqual(otherTechRes.success, false);
    assert.strictEqual(otherTechRes.statusCode, 403);

    // 2c. Assigned technician (sub-tech-a1) attempting Admin-only Cancel -> 422 UNAUTHORIZED_TRANSITION (even with userRole: 'Admin')
    const techEscalateCancel = await lifecycle.handler({
      info: { fieldName: 'transitionJobStatus' },
      identity: { sub: 'sub-tech-a1', groups: ['Technician', 'org:org-a:tech'] },
      arguments: {
        jobId: 'job-a1',
        targetStatus: 'Cancelled',
        reason: 'Customer cancelled',
        expectedVersion: 1,
        userRole: 'Admin',
      },
    });
    assert.strictEqual(techEscalateCancel.success, false);
    assert.strictEqual(techEscalateCancel.code, 'UNAUTHORIZED_TRANSITION');

    // 2d. Assigned technician (sub-tech-a1) starting their own job -> 200 OK
    const techStartOk = await lifecycle.handler({
      info: { fieldName: 'transitionJobStatus' },
      identity: { sub: 'sub-tech-a1', groups: ['Technician', 'org:org-a:tech'] },
      arguments: { jobId: 'job-a1', targetStatus: 'InProgress', expectedVersion: 1 },
    });
    assert.strictEqual(techStartOk.success, true);
    assert.strictEqual(techStartOk.statusCode, 200);

    // 2e. Same-org Admin updating org-a job -> 200 OK
    const adminOk = await lifecycle.handler({
      info: { fieldName: 'updateJobWithLock' },
      identity: { sub: 'sub-admin-a', groups: ['Admin', 'org:org-a:admin'] },
      arguments: { jobId: 'job-a1', patchJson: JSON.stringify({ notes: 'Updated' }), expectedVersion: 1 },
    });
    assert.strictEqual(adminOk.success, true);
    assert.strictEqual(adminOk.statusCode, 200);

    console.log('✓ job-lifecycle cross-tenant, technician ownership, and privilege-escalation guards passed');
  }

  // =========================================================================
  // 3. Tenant Onboarding Lambda (bootstrapOrganization & inviteOrganizationUser)
  // =========================================================================
  {
    const orgStore: Record<string, any> = {};
    const profileStore: Record<string, any> = {};
    const techStore: Record<string, any> = {};
    const cognitoUsers: Record<string, { sub: string; groups: string[] }> = {};

    class FakeCmd {
      input: any;
      constructor(input: any) {
        this.input = input;
      }
    }
    class GetItemCommand extends FakeCmd {}
    class PutItemCommand extends FakeCmd {}
    class UpdateItemCommand extends FakeCmd {}
    class DeleteItemCommand extends FakeCmd {}
    class QueryCommand extends FakeCmd {}
    class ScanCommand extends FakeCmd {}
    class DynamoDBClient {
      async send(cmd: any) {
        if (cmd instanceof GetItemCommand) {
          return { Item: profileStore[cmd.input.Key.id.S] };
        }
        if (cmd instanceof PutItemCommand) {
          const id = cmd.input.Item.id.S;
          if (cmd.input.TableName === 'Organization') orgStore[id] = cmd.input.Item;
          if (cmd.input.TableName === 'UserProfile') profileStore[id] = cmd.input.Item;
          if (cmd.input.TableName === 'Technician') techStore[id] = cmd.input.Item;
          return {};
        }
        if (cmd instanceof QueryCommand || cmd instanceof ScanCommand) {
          const sub = cmd.input.ExpressionAttributeValues?.[':sub']?.S;
          const email = cmd.input.ExpressionAttributeValues?.[':email']?.S;
          const found = Object.values(profileStore).find(
            (p: any) => (sub && p.cognitoSub?.S === sub) || (email && p.email?.S === email)
          );
          return { Items: found ? [found] : [] };
        }
        return {};
      }
    }

    class AdminGetUserCommand extends FakeCmd {}
    class AdminCreateUserCommand extends FakeCmd {}
    class AdminAddUserToGroupCommand extends FakeCmd {}
    class AdminUpdateUserAttributesCommand extends FakeCmd {}
    class CognitoIdentityProviderClient {
      async send(cmd: any) {
        if (cmd instanceof AdminGetUserCommand) {
          const user = cognitoUsers[cmd.input.Username];
          if (!user) {
            const err: any = new Error('User not found');
            err.name = 'UserNotFoundException';
            throw err;
          }
          return { Username: cmd.input.Username, UserAttributes: [{ Name: 'sub', Value: user.sub }] };
        }
        if (cmd instanceof AdminCreateUserCommand) {
          const sub = `sub-${Object.keys(cognitoUsers).length + 10}`;
          cognitoUsers[cmd.input.Username] = { sub, groups: [] };
          return { User: { Username: cmd.input.Username, Attributes: [{ Name: 'sub', Value: sub }] } };
        }
        if (cmd instanceof AdminAddUserToGroupCommand) {
          const u = cognitoUsers[cmd.input.Username];
          if (u) u.groups.push(cmd.input.GroupName);
          return {};
        }
        return {};
      }
    }

    const onboarding = loadInlineLambda(
      'amplify/functions/tenant-onboarding/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient,
          GetItemCommand,
          PutItemCommand,
          UpdateItemCommand,
          DeleteItemCommand,
          QueryCommand,
          ScanCommand,
        },
        '@aws-sdk/client-cognito-identity-provider': {
          CognitoIdentityProviderClient,
          AdminGetUserCommand,
          AdminCreateUserCommand,
          AdminAddUserToGroupCommand,
          AdminUpdateUserAttributesCommand,
        },
      },
      {
        ORGANIZATION_TABLE: 'Organization',
        USER_PROFILE_TABLE: 'UserProfile',
        TECHNICIAN_TABLE: 'Technician',
        USER_POOL_ID: 'us-east-1_TestPool',
      }
    );

    // 3a. Bootstrap Company B for a brand-new user
    const bootRes = await onboarding.handler({
      info: { fieldName: 'bootstrapOrganization' },
      identity: {
        sub: 'sub-owner-b',
        username: 'owner@companyb.com',
        claims: { email: 'owner@companyb.com' },
      },
      arguments: { businessName: 'Company B HVAC', ownerName: 'Brenda Boss' },
    });
    assert.strictEqual(bootRes.success, true);
    assert(bootRes.organizationId);
    const orgBId = bootRes.organizationId;

    // 3b. Re-bootstrapping same user must fail cleanly
    const dupBoot = await onboarding.handler({
      info: { fieldName: 'bootstrapOrganization' },
      identity: { sub: 'sub-owner-b', claims: { email: 'owner@companyb.com' } },
      arguments: { businessName: 'Duplicate Org' },
    });
    assert.strictEqual(dupBoot.success, false);

    // 3c. Admin of Company B invites Technician -> creates Cognito user + Technician + UserProfile
    const inviteTech = await onboarding.handler({
      info: { fieldName: 'inviteOrganizationUser' },
      identity: {
        sub: 'sub-owner-b',
        groups: ['Admin', `org:${orgBId}:admin`],
      },
      arguments: {
        email: 'tech1@companyb.com',
        name: 'Tech B1',
        role: 'Technician',
        specialty: 'HVAC',
      },
    });
    assert.strictEqual(inviteTech.success, true);
    assert.strictEqual(inviteTech.organizationId, orgBId);
    assert(inviteTech.technicianId);
    assert(inviteTech.cognitoSub);
    assert.strictEqual(inviteTech.temporaryPasswordSent, true);

    // 3d. Technician cannot invite another user
    const techInviteAttempt = await onboarding.handler({
      info: { fieldName: 'inviteOrganizationUser' },
      identity: {
        sub: inviteTech.cognitoSub,
        groups: ['Technician', `org:${orgBId}:tech`],
      },
      arguments: {
        email: 'rogue@companyb.com',
        name: 'Rogue',
        role: 'Dispatcher',
      },
    });
    assert.strictEqual(techInviteAttempt.success, false);
    assert.match(techInviteAttempt.error, /Only organization Admins/i);

    // 3e. Invite accepts groups delivered via identity.claims['cognito:groups']
    const inviteViaClaims = await onboarding.handler({
      info: { fieldName: 'inviteOrganizationUser' },
      identity: {
        sub: 'sub-owner-b',
        claims: { 'cognito:groups': `Admin org:${orgBId}:admin` },
      },
      arguments: {
        email: 'disp2@companyb.com',
        name: 'Dispatcher B2',
        role: 'Dispatcher',
      },
    });
    assert.strictEqual(inviteViaClaims.success, true);

    // 3f. bootstrapOrganization surfaces DynamoDB write failures clearly instead of swallowing them
    class FailingPutDdbClient {
      async send(cmd: any) {
        if (cmd?.input?.TableName === 'Organization') {
          throw new Error('DynamoDB PutItem throttled');
        }
        return { Item: undefined, Items: [] };
      }
    }
    const failingOnboarding = loadInlineLambda(
      'amplify/functions/tenant-onboarding/resource.ts',
      {
        '@aws-sdk/client-dynamodb': {
          DynamoDBClient: FailingPutDdbClient,
          GetItemCommand: class { input: any; constructor(i: any) { this.input = i; } },
          PutItemCommand: class { input: any; constructor(i: any) { this.input = i; } },
          UpdateItemCommand: class { input: any; constructor(i: any) { this.input = i; } },
          DeleteItemCommand: class { input: any; constructor(i: any) { this.input = i; } },
          QueryCommand: class { input: any; constructor(i: any) { this.input = i; } },
          ScanCommand: class { input: any; constructor(i: any) { this.input = i; } },
        },
        '@aws-sdk/util-dynamodb': {
          marshall: (o: any) => o,
          unmarshall: (o: any) => o,
        },
        '@aws-sdk/client-cognito-identity-provider': {
          CognitoIdentityProviderClient: class { async send() { return {}; } },
          AdminGetUserCommand: class {},
          AdminCreateUserCommand: class {},
          AdminAddUserToGroupCommand: class {},
          AdminUpdateUserAttributesCommand: class {},
        },
      },
      {
        ORGANIZATION_TABLE: 'Organization',
        USER_PROFILE_TABLE: 'UserProfile',
        TECHNICIAN_TABLE: 'Technician',
        USER_POOL_ID: 'us-east-1_TestPool',
      }
    );
    const failRes = await failingOnboarding.handler({
      info: { fieldName: 'bootstrapOrganization' },
      identity: { sub: 'sub-new-err', claims: { email: 'err@companyc.com' } },
      arguments: { businessName: 'Company C' },
    });
    assert.strictEqual(failRes.success, false);
    assert.match(failRes.error, /DynamoDB PutItem throttled/i);

    console.log('✓ tenant-onboarding bootstrap, invite provisioning, DDB error surfacing, and RBAC checks passed');
  }

  console.log('--- ALL PHASE 3 MULTI-TENANT ISOLATION TESTS PASSED SUCCESSFULLY ---');
}

runTests().catch((err) => {
  console.error('Multi-tenant isolation test failed:', err);
  process.exit(1);
});
