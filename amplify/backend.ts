import { defineBackend } from '@aws-amplify/backend';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { Function as LambdaFunction } from 'aws-cdk-lib/aws-lambda';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { sendNotification } from './functions/send-notification/resource';
import { jobLifecycle } from './functions/job-lifecycle/resource';

export const backend = defineBackend({
  auth,
  data,
  sendNotification,
  jobLifecycle,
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
