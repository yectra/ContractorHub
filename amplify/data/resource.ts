import { type ClientSchema, a, defineData } from '@aws-amplify/backend';
import { sendNotification } from '../functions/send-notification/resource';
import { jobLifecycle } from '../functions/job-lifecycle/resource';
import { tenantOnboarding } from '../functions/tenant-onboarding/resource';
import { sendClientPaymentLink } from '../functions/send-client-payment-link/resource';

const schema = a.schema({
  // Organizations - tenant boundaries for multi-business data isolation (Phase 1 additive)
  Organization: a
    .model({
      id: a.id(),
      name: a.string().required(),
      slug: a.string(),
      ownerSub: a.string().required(),
      orgAdminGroup: a.string().required(),
      orgTechGroup: a.string().required(),
      status: a.enum(['Active', 'Suspended']),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('slug').name('organizationsBySlug').queryField('listOrganizationsBySlug'),
      index('ownerSub').name('organizationsByOwnerSub').queryField('listOrganizationsByOwnerSub'),
    ])
    .authorization((allow) => [
      // Phase 3: Tenant-scoped via Pre-Token Generation virtual groups; creation happens via bootstrapOrganization
      allow.groupDefinedIn('orgAdminGroup').to(['read', 'update']),
      allow.groupDefinedIn('orgTechGroup').to(['read']),
    ]),

  // User Profiles - Dispatchers, Admins, and Technicians metadata
  UserProfile: a
    .model({
      id: a.id(),
      // Phase 1/2 additive multi-tenant & identity link fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      cognitoSub: a.string(),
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
    .secondaryIndexes((index) => [
      index('email').name('userProfilesByEmail').queryField('listUserProfileByEmail'),
      index('role').name('userProfilesByRole').queryField('listUserProfileByRole'),
      index('organizationId')
        .name('userProfilesByOrganizationId')
        .queryField('listUserProfilesByOrganizationId'),
      index('cognitoSub')
        .name('userProfilesByCognitoSub')
        .queryField('listUserProfilesByCognitoSub'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.groupDefinedIn('orgTechGroup').to(['read']),
      allow.ownerDefinedIn('cognitoSub').to(['read', 'update']),
    ]),

  // Service Requests - jobs that need to be dispatched
  ServiceRequest: a
    .model({
      id: a.id(),
      // Phase 1 additive multi-tenant fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      jobNumber: a.string(),
      type: a.enum(['Emergency', 'WebRequest', 'Scheduled']),
      priority: a.enum(['high', 'medium', 'low']),
      client: a.string().required(),
      service: a.string().required(),
      location: a.string().required(),
      requestTime: a.string().required(),
      estimatedDuration: a.string().required(),
      scheduledDate: a.string(),
      status: a.enum(['Unassigned', 'Assigned', 'InProgress', 'Completed', 'Cancelled', 'Reopened']),
      assignedTechnicianId: a.string(),
      assignedTechnicianOwner: a.string(),
      notes: a.string(),
      statusReason: a.string(),
      version: a.integer().default(1),
      clientPaymentAmountCents: a.integer(),
      clientPaymentCurrency: a.string().default('usd'),
      clientPaymentStatus: a.enum(['PENDING', 'LINK_SENT', 'PAID', 'FAILED']),
      stripePaymentLinkId: a.string(),
      stripePaymentLinkUrl: a.string(),
      stripeCheckoutSessionId: a.string(),
      clientPaidAt: a.datetime(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('organizationId')
        .name('serviceRequestsByOrganizationId')
        .queryField('listServiceRequestsByOrganizationId'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.ownerDefinedIn('assignedTechnicianOwner').to(['read', 'update']),
    ]),

  // Technicians - staff available for dispatch
  Technician: a
    .model({
      id: a.id(),
      // Phase 1 additive multi-tenant fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      cognitoSub: a.string(),
      name: a.string().required(),
      specialty: a.enum(['Plumbing', 'HVAC', 'Electrical', 'General']),
      email: a.email(),
      phone: a.phone(),
      avatar: a.string(),
      color: a.string(),
      isAvailable: a.boolean().default(true),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('organizationId')
        .name('techniciansByOrganizationId')
        .queryField('listTechniciansByOrganizationId'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.groupDefinedIn('orgTechGroup').to(['read']),
      allow.ownerDefinedIn('cognitoSub').to(['read']),
    ]),

  // Scheduled Jobs - dispatch assignments
  ScheduledJob: a
    .model({
      id: a.id(),
      // Phase 1 additive multi-tenant fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      jobNumber: a.string(),
      techId: a.string().required(),
      technicianOwner: a.string(),
      serviceRequestId: a.string().required(),
      startHour: a.integer().required(),
      duration: a.integer().required(),
      status: a.enum(['Scheduled', 'InProgress', 'Completed', 'Cancelled', 'Reopened']),
      notes: a.string(),
      statusReason: a.string(),
      scheduledDate: a.string(),
      version: a.integer().default(1),
      clientPaymentAmountCents: a.integer(),
      clientPaymentCurrency: a.string().default('usd'),
      clientPaymentStatus: a.enum(['PENDING', 'LINK_SENT', 'PAID', 'FAILED']),
      stripePaymentLinkId: a.string(),
      stripePaymentLinkUrl: a.string(),
      stripeCheckoutSessionId: a.string(),
      clientPaidAt: a.datetime(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('organizationId')
        .name('scheduledJobsByOrganizationId')
        .queryField('listScheduledJobsByOrganizationId'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.ownerDefinedIn('technicianOwner').to(['read', 'update']),
    ]),

  // Client Details - company/customer information
  Client: a
    .model({
      id: a.id(),
      // Phase 1 additive multi-tenant fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      name: a.string().required(),
      email: a.email(),
      phone: a.phone(),
      address: a.string(),
      city: a.string(),
      state: a.string(),
      zipCode: a.string(),
      outstandingBalance: a.string(),
      notes: a.string(),
      preferenceNotes: a.string(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('organizationId')
        .name('clientsByOrganizationId')
        .queryField('listClientsByOrganizationId'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.groupDefinedIn('orgTechGroup').to(['read']),
    ]),

  // Service History - past work records
  ServiceHistory: a
    .model({
      id: a.id(),
      // Phase 1 additive multi-tenant fields (optional until backfill & Pre-Token claims)
      organizationId: a.id(),
      orgAdminGroup: a.string(),
      orgTechGroup: a.string(),
      clientId: a.string().required(),
      technicianId: a.string().required(),
      technicianOwner: a.string(),
      service: a.string().required(),
      cost: a.string(),
      date: a.date(),
      notes: a.string(),
      createdAt: a.datetime(),
      updatedAt: a.datetime(),
    })
    .secondaryIndexes((index) => [
      index('organizationId')
        .name('serviceHistoriesByOrganizationId')
        .queryField('listServiceHistoriesByOrganizationId'),
    ])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup'),
      allow.ownerDefinedIn('technicianOwner').to(['read']),
    ]),

  // Idempotency log for processed Stripe webhook events
  StripeWebhookEvent: a
    .model({
      eventId: a.string().required(),
      eventType: a.string(),
      organizationId: a.string(),
      orgAdminGroup: a.string(),
      jobId: a.string(),
      status: a.string(),
      processedAt: a.datetime(),
    })
    .identifier(['eventId'])
    .authorization((allow) => [
      allow.groupDefinedIn('orgAdminGroup').to(['read']),
    ]),

  // Secure backend email notification mutation connected to Lambda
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
    .authorization((allow) => [allow.authenticated()]),

  // Function-name aligned mutation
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
    .authorization((allow) => [allow.authenticated()]),

  // Bootstrap a new business organization and assign caller as Admin
  bootstrapOrganization: a
    .mutation()
    .arguments({
      businessName: a.string().required(),
      ownerName: a.string(),
      phone: a.string(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        organizationId: a.string(),
        organizationName: a.string(),
        orgAdminGroup: a.string(),
        orgTechGroup: a.string(),
        userProfileId: a.string(),
        error: a.string(),
      })
    )
    .handler(a.handler.function(tenantOnboarding))
    .authorization((allow) => [allow.authenticated()]),

  // Invite or provision a Dispatcher/Technician directly inside the caller's organization
  inviteOrganizationUser: a
    .mutation()
    .arguments({
      email: a.string().required(),
      name: a.string().required(),
      phone: a.string(),
      role: a.string().required(),
      specialty: a.string(),
      permissions: a.string().array(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        organizationId: a.string(),
        userProfileId: a.string(),
        technicianId: a.string(),
        cognitoSub: a.string(),
        temporaryPasswordSent: a.boolean(),
        error: a.string(),
      })
    )
    .handler(a.handler.function(tenantOnboarding))
    .authorization((allow) => [allow.authenticated()]),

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
    .authorization((allow) => [allow.authenticated()]),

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
    .authorization((allow) => [allow.authenticated()]),

  // Admin/Dispatcher-only mutation to create a Stripe Payment Link and email it via SES
  sendClientPaymentLink: a
    .mutation()
    .arguments({
      jobId: a.string().required(),
      amountCents: a.integer().required(),
      currency: a.string(),
      clientEmail: a.string(),
      clientName: a.string(),
      successUrl: a.string(),
      cancelUrl: a.string(),
    })
    .returns(
      a.customType({
        success: a.boolean().required(),
        statusCode: a.integer().required(),
        code: a.string(),
        error: a.string(),
        paymentLinkId: a.string(),
        paymentLinkUrl: a.string(),
        clientPaymentStatus: a.string(),
        clientPaymentAmountCents: a.integer(),
        clientPaymentCurrency: a.string(),
        messageId: a.string(),
        maskedRecipient: a.string(),
        recipientSource: a.string(),
        sesRegion: a.string(),
      })
    )
    .handler(a.handler.function(sendClientPaymentLink))
    .authorization((allow) => [allow.authenticated()]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: 'userPool',
  },
});
