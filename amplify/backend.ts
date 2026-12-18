import { defineBackend } from '@aws-amplify/backend';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { Function as LambdaFunction } from 'aws-cdk-lib/aws-lambda';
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

// Grant preTokenGeneration read-only access to UserProfile tables without creating
// a cross-stack CloudFormation dependency between `auth` and `data`.
backend.preTokenGeneration.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    effect: Effect.ALLOW,
    actions: [
      'dynamodb:ListTables',
      'dynamodb:ListTagsOfResource',
      'dynamodb:Query',
      'dynamodb:Scan',
      'dynamodb:GetItem',
    ],
    resources: ['*'],
  })
);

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
