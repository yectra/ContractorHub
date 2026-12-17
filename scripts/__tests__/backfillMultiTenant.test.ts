import assert from 'node:assert';
import {
  buildOrgGroupNames,
  planMultiTenantBackfill,
  type BackfillInput,
} from '../backfill-multi-tenant-logic';

console.log('--- Running Phase 2 Multi-Tenant Backfill Unit Tests ---');

const baseInput: BackfillInput = {
  organizations: [],
  userProfiles: [
    {
      id: 'prof-admin-1',
      email: 'Admin@Acme.com',
      name: 'Alice Admin',
      role: 'Admin',
      status: 'Active',
    },
  ],
  technicians: [
    {
      id: 'tech-1',
      name: 'Bob Tech',
      email: 'bob.tech@acme.com',
      specialty: 'HVAC',
      isAvailable: true,
    },
    {
      id: 'tech-unmatched',
      name: 'Unlinked Contractor',
      email: 'unlinked@acme.com',
      specialty: 'Plumbing',
      isAvailable: true,
    },
  ],
  clients: [
    { id: 'client-1', name: 'Metro Tower' },
    {
      id: 'client-other-org',
      name: 'Other Org Client',
      organizationId: 'org-existing-2',
      orgAdminGroup: 'org:org-existing-2:admin',
      orgTechGroup: 'org:org-existing-2:tech',
    },
  ],
  serviceRequests: [
    {
      id: 'sr-1',
      client: 'Metro Tower',
      service: 'Chiller Repair',
      location: '100 Main St',
      requestTime: '09:00 AM',
      estimatedDuration: '2 hours',
      assignedTechnicianId: 'tech-1',
    },
    {
      id: 'sr-unlinked',
      client: 'Metro Tower',
      service: 'Pipe Leak',
      location: '100 Main St',
      requestTime: '11:00 AM',
      estimatedDuration: '1 hour',
      assignedTechnicianId: 'tech-unmatched',
    },
  ],
  scheduledJobs: [
    {
      id: 'job-1',
      techId: 'tech-1',
      serviceRequestId: 'sr-1',
      startHour: 9,
      duration: 2,
    },
  ],
  serviceHistories: [
    {
      id: 'hist-1',
      clientId: 'client-1',
      technicianId: 'tech-1',
      service: 'Inspection',
    },
  ],
  cognitoUsers: [
    {
      username: 'sub-admin-1',
      sub: 'sub-admin-1',
      email: 'admin@acme.com',
      name: 'Alice Admin',
      groups: ['Admin'],
      enabled: true,
    },
    {
      username: 'sub-tech-1',
      sub: 'sub-tech-1',
      email: 'bob.tech@acme.com',
      name: 'Bob Tech',
      groups: ['Technician'],
      enabled: true,
    },
    {
      username: 'sub-disp-2',
      sub: 'sub-disp-2',
      email: 'dispatcher2@acme.com',
      name: 'Dana Dispatcher',
      groups: ['Dispatcher'],
      enabled: true,
    },
  ],
  options: {
    nowIso: '2026-12-17T08:00:00.000Z',
  },
};

// 1. Initial backfill planning
const plan1 = planMultiTenantBackfill(baseInput);
assert.strictEqual(plan1.organizationAction, 'create-default');
assert.strictEqual(plan1.targetOrganization.id, 'org-default-legacy');
assert.strictEqual(plan1.targetOrganization.ownerSub, 'sub-admin-1');
assert.deepStrictEqual(buildOrgGroupNames('org-default-legacy'), {
  orgAdminGroup: 'org:org-default-legacy:admin',
  orgTechGroup: 'org:org-default-legacy:tech',
});

// Creates: 1 default Organization + 2 missing UserProfiles (sub-tech-1 and sub-disp-2)
assert.strictEqual(plan1.creates.length, 3);
const createdTechProfile = plan1.creates.find(
  (c) => c.model === 'UserProfile' && c.item.cognitoSub === 'sub-tech-1'
);
assert(createdTechProfile, 'Expected UserProfile creation for Cognito technician');
assert.strictEqual(createdTechProfile.item.role, 'Technician');
assert.strictEqual(createdTechProfile.item.technicianId, 'tech-1');
assert.strictEqual(createdTechProfile.item.organizationId, 'org-default-legacy');

const createdDispProfile = plan1.creates.find(
  (c) => c.model === 'UserProfile' && c.item.cognitoSub === 'sub-disp-2'
);
assert(createdDispProfile, 'Expected UserProfile creation for Cognito dispatcher');
assert.strictEqual(createdDispProfile.item.role, 'Dispatcher');

// Existing UserProfile linked with cognitoSub + org fields
const profUpdate = plan1.updates.find((u) => u.model === 'UserProfile' && u.id === 'prof-admin-1');
assert(profUpdate);
assert.strictEqual(profUpdate.fields.cognitoSub, 'sub-admin-1');
assert.strictEqual(profUpdate.fields.organizationId, 'org-default-legacy');

// Technician linked with cognitoSub
const techUpdate = plan1.updates.find((u) => u.model === 'Technician' && u.id === 'tech-1');
assert(techUpdate);
assert.strictEqual(techUpdate.fields.cognitoSub, 'sub-tech-1');

// Existing Client in another org must NOT be overwritten
const otherOrgClientUpdate = plan1.updates.find(
  (u) => u.model === 'Client' && u.id === 'client-other-org'
);
assert.strictEqual(otherOrgClientUpdate, undefined);

// Assigned job/request/history ownership populated via tech-1 -> sub-tech-1
const srUpdate = plan1.updates.find((u) => u.model === 'ServiceRequest' && u.id === 'sr-1');
assert(srUpdate);
assert.strictEqual(srUpdate.fields.assignedTechnicianOwner, 'sub-tech-1');

const jobUpdate = plan1.updates.find((u) => u.model === 'ScheduledJob' && u.id === 'job-1');
assert(jobUpdate);
assert.strictEqual(jobUpdate.fields.technicianOwner, 'sub-tech-1');

const histUpdate = plan1.updates.find((u) => u.model === 'ServiceHistory' && u.id === 'hist-1');
assert(histUpdate);
assert.strictEqual(histUpdate.fields.technicianOwner, 'sub-tech-1');

// Warnings emitted for unmatched technician and sr-unlinked
assert.strictEqual(plan1.warnings.length, 2);
console.log('✓ Initial backfill plan & ownership linking passed');

// 2. Idempotency check: applying plan1 and re-running produces 0 creates and 0 updates
const applyMap = new Map<string, Record<string, unknown>>();
for (const u of plan1.updates) {
  applyMap.set(`${u.model}:${u.id}`, u.fields);
}

const afterApply: BackfillInput = {
  organizations: [plan1.targetOrganization],
  userProfiles: [
    ...baseInput.userProfiles.map((r) => ({ ...r, ...(applyMap.get(`UserProfile:${r.id}`) || {}) })),
    ...plan1.creates
      .filter((c) => c.model === 'UserProfile')
      .map((c) => c.item as typeof baseInput.userProfiles[number]),
  ],
  technicians: baseInput.technicians.map((r) => ({
    ...r,
    ...(applyMap.get(`Technician:${r.id}`) || {}),
  })),
  clients: baseInput.clients.map((r) => ({
    ...r,
    ...(applyMap.get(`Client:${r.id}`) || {}),
  })),
  serviceRequests: baseInput.serviceRequests.map((r) => ({
    ...r,
    ...(applyMap.get(`ServiceRequest:${r.id}`) || {}),
  })),
  scheduledJobs: baseInput.scheduledJobs.map((r) => ({
    ...r,
    ...(applyMap.get(`ScheduledJob:${r.id}`) || {}),
  })),
  serviceHistories: baseInput.serviceHistories.map((r) => ({
    ...r,
    ...(applyMap.get(`ServiceHistory:${r.id}`) || {}),
  })),
  cognitoUsers: baseInput.cognitoUsers,
  options: baseInput.options,
};

const plan2 = planMultiTenantBackfill(afterApply);
assert.strictEqual(plan2.organizationAction, 'reuse-existing');
assert.strictEqual(plan2.creates.length, 0);
assert.strictEqual(plan2.updates.length, 0);
console.log('✓ Idempotent re-run produced 0 creates and 0 updates');

console.log('--- ALL PHASE 2 BACKFILL UNIT TESTS PASSED SUCCESSFULLY ---');
