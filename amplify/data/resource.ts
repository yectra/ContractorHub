import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { sendNotification } from '../functions/send-notification/resource';
import { jobLifecycle } from '../functions/job-lifecycle/resource';

const DISPATCHER_GROUPS = ['Admin', 'Dispatcher'];
const STAFF_GROUPS = ['Admin', 'Dispatcher', 'Technician'];

const schema = a.schema({
  // User Profiles & Roles - staff directory, role permissions, and push notification tokens
  UserProfile: a
    .model({
      id: a.id(),
      email: a.email().required(),
      name: a.string().required(),
      phone: a.phone(),
      role: a.enum(['Admin', 'Dispatcher', 'Technician']),
      status: a.enum(['Active', 'Inactive']),
      specialty: a.enum(['Plumbing', 'HVAC', 'Electrical', 'General']),
      permissions: a.string().array(),
      technicianId: a.string(),
      devicePushToken: a.string(),
      deviceType: a.enum(['iOS', 'Android', 'Web']),
      deviceRegisteredAt: a.datetime(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('email'), index('role')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read']),
      allow.owner().to(['read', 'update']),
    ]),

  // Service Requests - jobs/work orders that need to be dispatched
  ServiceRequest: a
    .model({
      id: a.id(),
      type: a.enum(['Emergency', 'WebRequest', 'Scheduled']),
      priority: a.enum(['high', 'medium', 'low']),
      clientId: a.string(),
      client: a.string().required(),
      service: a.string().required(),
      location: a.string().required(),
      requestTime: a.string().required(),
      estimatedDuration: a.string().required(),
      status: a.enum(['Unassigned', 'Assigned', 'InProgress', 'Completed', 'Cancelled', 'Reopened']),
      assignedTechnicianId: a.string(),
      notes: a.string(),
      statusReason: a.string(),
      version: a.integer().default(1),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('assignedTechnicianId')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read', 'update']),
      allow.owner().to(['create', 'read', 'update']),
    ]),

  // Technicians - field staff available for dispatch
  Technician: a
    .model({
      id: a.id(),
      name: a.string().required(),
      specialty: a.enum(['Plumbing', 'HVAC', 'Electrical', 'General']),
      email: a.email(),
      phone: a.phone(),
      avatar: a.string(),
      color: a.string(),
      isAvailable: a.boolean().default(true),
      devicePushToken: a.string(),
      deviceType: a.enum(['iOS', 'Android', 'Web']),
      deviceRegisteredAt: a.datetime(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('email')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read']),
      allow.owner().to(['read', 'update']),
    ]),

  // Scheduled Jobs - dispatch timeline assignments
  ScheduledJob: a
    .model({
      id: a.id(),
      techId: a.string().required(),
      serviceRequestId: a.string().required(),
      clientId: a.string(),
      startHour: a.integer().required(),
      duration: a.integer().required(),
      status: a.enum(['Scheduled', 'InProgress', 'Completed', 'Cancelled', 'Reopened']),
      notes: a.string(),
      statusReason: a.string(),
      scheduledDate: a.string(),
      version: a.integer().default(1),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('serviceRequestId')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read', 'update']),
      allow.owner().to(['read', 'update']),
    ]),

  // Job Checklist Items - field verification steps per work order
  JobChecklistItem: a
    .model({
      id: a.id(),
      scheduledJobId: a.string().required(),
      serviceRequestId: a.string(),
      text: a.string().required(),
      checked: a.boolean().default(false),
      sortOrder: a.integer().required(),
      completedBy: a.string(),
      completedAt: a.datetime(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('scheduledJobId').sortKeys(['sortOrder']),
      index('serviceRequestId'),
    ])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read', 'update']),
      allow.owner().to(['read', 'update']),
    ]),

  // Job Attachments - field photos and inspection documents per work order
  JobAttachment: a
    .model({
      id: a.id(),
      scheduledJobId: a.string().required(),
      serviceRequestId: a.string(),
      name: a.string().required(),
      storagePath: a.string(),
      url: a.string().required(),
      contentType: a.string(),
      uploadedBy: a.string(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('scheduledJobId'), index('serviceRequestId')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['create', 'read']),
      allow.owner().to(['create', 'read', 'update', 'delete']),
    ]),

  // Job Comments - technician and dispatcher notes/audit entries
  JobComment: a
    .model({
      id: a.id(),
      scheduledJobId: a.string().required(),
      serviceRequestId: a.string(),
      text: a.string().required(),
      author: a.string().required(),
      authorRole: a.enum(['Admin', 'Dispatcher', 'Technician']),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('scheduledJobId'), index('serviceRequestId')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['create', 'read']),
      allow.owner().to(['create', 'read', 'update', 'delete']),
    ]),

  // Client Details - company/customer CRM records
  Client: a
    .model({
      id: a.id(),
      name: a.string().required(),
      email: a.email(),
      phone: a.phone(),
      address: a.string(),
      city: a.string(),
      state: a.string(),
      zipCode: a.string(),
      gpsCoordinates: a.string(),
      outstandingBalance: a.string(),
      notes: a.string(),
      preferenceNotes: a.string(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('email')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['read']),
      allow.owner().to(['read', 'update']),
    ]),

  // Service History - completed work records and invoicing summary
  ServiceHistory: a
    .model({
      id: a.id(),
      clientId: a.string().required(),
      technicianId: a.string().required(),
      serviceRequestId: a.string(),
      scheduledJobId: a.string(),
      service: a.string().required(),
      cost: a.string(),
      date: a.date(),
      notes: a.string(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [index('clientId')])
    .authorization((allow) => [
      allow.groups(DISPATCHER_GROUPS),
      allow.groups(['Technician']).to(['create', 'read']),
      allow.owner().to(['read']),
    ]),

  // Secure backend email notification mutation connected to Lambda (authenticated staff only)
  sendEmailNotification: a
    .mutation()
    .arguments({
      to: a.string().required(),
      subject: a.string().required(),
      html: a.string(),
      body: a.string(),
      text: a.string(),
      from: a.string(),
      senderName: a.string(),
      fromName: a.string(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        messageId: a.string(),
        error: a.string(),
      })
    )
    .handler(a.handler.function(sendNotification))
    .authorization((allow) => [allow.groups(STAFF_GROUPS)]),

  // Function-name aligned notification mutation (authenticated staff only)
  sendNotification: a
    .mutation()
    .arguments({
      to: a.string().required(),
      subject: a.string().required(),
      html: a.string(),
      body: a.string(),
      text: a.string(),
      from: a.string(),
      senderName: a.string(),
      fromName: a.string(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        messageId: a.string(),
        error: a.string(),
      })
    )
    .handler(a.handler.function(sendNotification))
    .authorization((allow) => [allow.groups(STAFF_GROUPS)]),

  // Guarded job status transition mutation (FSM + Optimistic Locking)
  transitionJobStatus: a
    .mutation()
    .arguments({
      jobId: a.string().required(),
      targetStatus: a.string().required(),
      expectedVersion: a.integer(),
      expectedUpdatedAt: a.string(),
      reason: a.string(),
      userRole: a.string(),
      confirmed: a.boolean(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        statusCode: a.integer().required(),
        code: a.string(),
        error: a.string(),
        jobJson: a.string(),
        latestJobJson: a.string(),
      })
    )
    .handler(a.handler.function(jobLifecycle))
    .authorization((allow) => [allow.groups(STAFF_GROUPS)]),

  // Guarded job details PATCH mutation with Optimistic Concurrency Control
  updateJobWithLock: a
    .mutation()
    .arguments({
      jobId: a.string().required(),
      patchJson: a.string().required(),
      expectedVersion: a.integer(),
      expectedUpdatedAt: a.string(),
      userRole: a.string(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        statusCode: a.integer().required(),
        code: a.string(),
        error: a.string(),
        jobJson: a.string(),
        latestJobJson: a.string(),
      })
    )
    .handler(a.handler.function(jobLifecycle))
    .authorization((allow) => [allow.groups(STAFF_GROUPS)]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});
