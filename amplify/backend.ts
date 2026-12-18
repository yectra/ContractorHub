import { defineBackend } from '@aws-amplify/backend';
import { Stack } from 'aws-cdk-lib';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { Function as LambdaFunction } from 'aws-cdk-lib/aws-lambda';
import { CfnParameter as SsmCfnParameter } from 'aws-cdk-lib/aws-ssm';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { sendNotification } from './functions/send-notification/resource';
import { jobLifecycle } from './functions/job-lifecycle/resource';
import { preTokenGeneration } from './functions/pre-token-generation/resource';
import { tenantOnboarding } from './functions/tenant-onboarding/resource';

export const backend = defineBackend({
  auth,
  data,
  sendNotification,
  jobLifecycle,
  preTokenGeneration,
  tenantOnboarding,
});

// Explicit IAM permissions policy allowing ses:SendEmail and ses:SendRawEmail
backend.sendNotification.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      'ses:SendEmail',
      'ses:SendRawEmail',
      'ses:SendTemplatedEmail',
      'ses:SendBulkTemplatedEmail',
    ],
    resources: ['*'],
  })
);

// Grant jobLifecycle Lambda read/write access to ScheduledJob and ServiceRequest DynamoDB tables
const scheduledJobTable = backend.data.resources.tables['ScheduledJob'];
const serviceRequestTable = backend.data.resources.tables['ServiceRequest'];
if (scheduledJobTable && serviceRequestTable) {
  scheduledJobTable.grantReadWriteData(backend.jobLifecycle.resources.lambda);
  serviceRequestTable.grantReadWriteData(backend.jobLifecycle.resources.lambda);
  const lifecycleFn = backend.jobLifecycle.resources.lambda as LambdaFunction;
  if (typeof lifecycleFn.addEnvironment === 'function') {
    lifecycleFn.addEnvironment('SCHEDULED_JOB_TABLE', scheduledJobTable.tableName);
    lifecycleFn.addEnvironment('SERVICE_REQUEST_TABLE', serviceRequestTable.tableName);
  }
}

// Grant preTokenGeneration read-only access to UserProfile/Organization tables and SSM
// table pointers without creating a cross-stack CloudFormation dependency between `auth` and `data`.
backend.preTokenGeneration.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      'dynamodb:ListTables',
      'dynamodb:ListTagsOfResource',
      'dynamodb:DescribeTable',
      'dynamodb:Query',
      'dynamodb:Scan',
      'dynamodb:GetItem',
    ],
    resources: ['*'],
  })
);
backend.preTokenGeneration.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: ['ssm:GetParameter'],
    resources: ['arn:aws:ssm:*:*:parameter/amplify/contractor-saas/*'],
  })
);

// Upgrade Cognito Pre-Token Generation to V2_0 so org:<id>:admin / org:<id>:tech claims
// are injected into BOTH the ID Token and Access Token (required by AppSync).
const cfnUserPool = backend.auth.resources.cfnResources.cfnUserPool;
cfnUserPool.userPoolTier = 'ESSENTIALS';
cfnUserPool.addPropertyDeletionOverride('LambdaConfig.PreTokenGeneration');
cfnUserPool.addPropertyOverride('LambdaConfig.PreTokenGenerationConfig', {
  LambdaArn: backend.preTokenGeneration.resources.lambda.functionArn,
  LambdaVersion: 'V2_0',
});

// Pass auth nested stack name so preTokenGeneration disambiguates tables in multi-sandbox regions.
const preTokenFn = backend.preTokenGeneration.resources.lambda as LambdaFunction;
if (typeof preTokenFn.addEnvironment === 'function') {
  preTokenFn.addEnvironment('AUTH_STACK_NAME', Stack.of(backend.auth.resources.userPool).stackName);
}

// Grant tenantOnboarding Lambda access to Organization, UserProfile, Technician tables & Cognito User Pool
const organizationTable = backend.data.resources.tables['Organization'];
const userProfileTable = backend.data.resources.tables['UserProfile'];
const technicianTable = backend.data.resources.tables['Technician'];
const onboardingFn = backend.tenantOnboarding.resources.lambda as LambdaFunction;

if (organizationTable && userProfileTable && technicianTable) {
  organizationTable.grantReadWriteData(onboardingFn);
  userProfileTable.grantReadWriteData(onboardingFn);
  technicianTable.grantReadWriteData(onboardingFn);
  if (typeof onboardingFn.addEnvironment === 'function') {
    onboardingFn.addEnvironment('ORGANIZATION_TABLE', organizationTable.tableName);
    onboardingFn.addEnvironment('USER_PROFILE_TABLE', userProfileTable.tableName);
    onboardingFn.addEnvironment('TECHNICIAN_TABLE', technicianTable.tableName);
    onboardingFn.addEnvironment('USER_POOL_ID', backend.auth.resources.userPool.userPoolId);
  }

  // Publish table names in SSM inside the data stack (which already depends on auth)
  // so preTokenGeneration resolves the exact sandbox tables via event.userPoolId.
  const dataStack = Stack.of(onboardingFn);
  new SsmCfnParameter(dataStack, 'PreTokenUserProfileTableParam', {
    name: `/amplify/contractor-saas/${backend.auth.resources.userPool.userPoolId}/user-profile-table`,
    type: 'String',
    value: userProfileTable.tableName,
  });
  new SsmCfnParameter(dataStack, 'PreTokenOrganizationTableParam', {
    name: `/amplify/contractor-saas/${backend.auth.resources.userPool.userPoolId}/organization-table`,
    type: 'String',
    value: organizationTable.tableName,
  });
}

backend.tenantOnboarding.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      'cognito-idp:AdminGetUser',
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminAddUserToGroup',
      'cognito-idp:AdminUpdateUserAttributes',
    ],
    resources: [backend.auth.resources.userPool.userPoolArn],
  })
);
