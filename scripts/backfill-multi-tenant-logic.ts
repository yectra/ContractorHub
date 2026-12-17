/**
 * Pure, idempotent Phase 2 multi-tenant backfill planner.
 *
 * Computes deterministic creates and field-level patches without performing any AWS I/O,
 * enabling safe `--dry-run` previews and unit testing prior to live DynamoDB writes.
 */

export type BackfillModelName =
  | 'Organization'
  | 'UserProfile'
  | 'Technician'
  | 'Client'
  | 'ServiceRequest'
  | 'ScheduledJob'
  | 'ServiceHistory';

export interface CognitoUserSnapshot {
  username: string;
  sub: string;
  email?: string;
  name?: string;
  customRole?: string;
  groups: string[];
  enabled?: boolean;
  status?: string;
}

export interface OrganizationRecord {
  id: string;
  name: string;
  slug?: string | null;
  ownerSub: string;
  orgAdminGroup: string;
  orgTechGroup: string;
  status?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface TenantScopedRecord {
  id: string;
  organizationId?: string | null;
  orgAdminGroup?: string | null;
  orgTechGroup?: string | null;
  [key: string]: unknown;
}

export interface BackfillInput {
  organizations: OrganizationRecord[];
  userProfiles: TenantScopedRecord[];
  technicians: TenantScopedRecord[];
  clients: TenantScopedRecord[];
  serviceRequests: TenantScopedRecord[];
  scheduledJobs: TenantScopedRecord[];
  serviceHistories: TenantScopedRecord[];
  cognitoUsers: CognitoUserSnapshot[];
  options?: {
    defaultOrgId?: string;
    defaultOrgName?: string;
    defaultOrgSlug?: string;
    ownerSub?: string;
    createMissingProfiles?: boolean;
    nowIso?: string;
  };
}

export interface PlannedCreate {
  model: 'Organization' | 'UserProfile';
  item: Record<string, unknown>;
  reason: string;
}

export interface PlannedUpdate {
  model: Exclude<BackfillModelName, 'Organization'>;
  id: string;
  fields: Record<string, unknown>;
  reasons: string[];
}

export interface BackfillModelStats {
  scanned: number;
  toCreate: number;
  toUpdate: number;
  unchanged: number;
}

export interface BackfillPlan {
  targetOrganization: OrganizationRecord;
  organizationAction: 'reuse-existing' | 'create-default';
  creates: PlannedCreate[];
  updates: PlannedUpdate[];
  warnings: string[];
  stats: Record<BackfillModelName, BackfillModelStats>;
}

const DEFAULT_ORG_ID = 'org-default-legacy';
const DEFAULT_ORG_NAME = 'Default Organization';
const DEFAULT_ORG_SLUG = 'default-organization';

export function buildOrgGroupNames(organizationId: string): {
  orgAdminGroup: string;
  orgTechGroup: string;
} {
  return {
    orgAdminGroup: `org:${organizationId}:admin`,
    orgTechGroup: `org:${organizationId}:tech`,
  };
}

function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveUserRoleFromCognito(
  user: CognitoUserSnapshot,
  matchedTechnician: boolean
): 'Admin' | 'Dispatcher' | 'Technician' {
  const lowerGroups = user.groups.map((g) => g.trim().toLowerCase());
  const customRole = (user.customRole || '').trim().toLowerCase();

  if (lowerGroups.includes('admin') || customRole === 'admin') {
    return 'Admin';
  }
  if (
    lowerGroups.includes('dispatcher') ||
    lowerGroups.includes('dispatch') ||
    customRole === 'dispatcher' ||
    customRole === 'dispatch'
  ) {
    return 'Dispatcher';
  }
  if (
    lowerGroups.includes('technician') ||
    lowerGroups.includes('tech') ||
    customRole === 'technician' ||
    customRole === 'tech' ||
    matchedTechnician
  ) {
    return 'Technician';
  }
  return 'Technician';
}

function resolveTargetOrganization(
  organizations: OrganizationRecord[],
  cognitoUsers: CognitoUserSnapshot[],
  options: NonNullable<BackfillInput['options']>,
  nowIso: string
): {
  org: OrganizationRecord;
  action: 'reuse-existing' | 'create-default';
} {
  const requestedId = nonEmptyString(options.defaultOrgId);
  const requestedSlug = nonEmptyString(options.defaultOrgSlug) ?? DEFAULT_ORG_SLUG;
  const requestedName = nonEmptyString(options.defaultOrgName) ?? DEFAULT_ORG_NAME;

  // 1. Reuse by explicit orgId if provided
  if (requestedId) {
    const byId = organizations.find((org) => org.id === requestedId);
    if (byId) {
      return { org: byId, action: 'reuse-existing' };
    }
  }

  // 2. Reuse existing default/legacy org by slug or deterministic ID
  const byDefaultMatch = organizations.find(
    (org) =>
      org.id === DEFAULT_ORG_ID ||
      (typeof org.slug === 'string' && org.slug.trim().toLowerCase() === requestedSlug.toLowerCase())
  );
  if (byDefaultMatch) {
    return { org: byDefaultMatch, action: 'reuse-existing' };
  }

  // 3. If a single organization already exists and no explicit new orgId was passed, reuse it
  if (!requestedId && organizations.length === 1) {
    return { org: organizations[0], action: 'reuse-existing' };
  }

  const orgId = requestedId ?? DEFAULT_ORG_ID;
  const groups = buildOrgGroupNames(orgId);

  // Pick the first Admin/Dispatcher Cognito user as ownerSub, falling back to any user or sentinel
  const adminUser =
    cognitoUsers.find((u) =>
      u.groups.some((g) => ['admin', 'dispatcher'].includes(g.trim().toLowerCase()))
    ) ||
    cognitoUsers.find((u) => ['admin', 'dispatcher'].includes((u.customRole || '').trim().toLowerCase())) ||
    cognitoUsers[0];

  const ownerSub = nonEmptyString(options.ownerSub) ?? adminUser?.sub ?? 'system-backfill';

  return {
    action: 'create-default',
    org: {
      id: orgId,
      name: requestedName,
      slug: requestedSlug,
      ownerSub,
      orgAdminGroup: groups.orgAdminGroup,
      orgTechGroup: groups.orgTechGroup,
      status: 'Active',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

function planTenantGroupFields(
  record: TenantScopedRecord,
  fallbackOrgId: string
): { fields: Record<string, unknown>; reasons: string[]; effectiveOrgId: string } {
  const existingOrgId = nonEmptyString(record.organizationId);
  const effectiveOrgId = existingOrgId ?? fallbackOrgId;
  const expectedGroups = buildOrgGroupNames(effectiveOrgId);

  const fields: Record<string, unknown> = {};
  const reasons: string[] = [];

  if (!existingOrgId) {
    fields.organizationId = effectiveOrgId;
    reasons.push(`set organizationId=${effectiveOrgId}`);
  }
  if (!nonEmptyString(record.orgAdminGroup)) {
    fields.orgAdminGroup = expectedGroups.orgAdminGroup;
    reasons.push(`set orgAdminGroup=${expectedGroups.orgAdminGroup}`);
  }
  if (!nonEmptyString(record.orgTechGroup)) {
    fields.orgTechGroup = expectedGroups.orgTechGroup;
    reasons.push(`set orgTechGroup=${expectedGroups.orgTechGroup}`);
  }

  return { fields, reasons, effectiveOrgId };
}

export function planMultiTenantBackfill(input: BackfillInput): BackfillPlan {
  const options = input.options ?? {};
  const nowIso = options.nowIso ?? new Date().toISOString();
  const createMissingProfiles = options.createMissingProfiles !== false;

  const creates: PlannedCreate[] = [];
  const updates: PlannedUpdate[] = [];
  const warnings: string[] = [];

  const stats: Record<BackfillModelName, BackfillModelStats> = {
    Organization: { scanned: input.organizations.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    UserProfile: { scanned: input.userProfiles.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    Technician: { scanned: input.technicians.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    Client: { scanned: input.clients.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    ServiceRequest: { scanned: input.serviceRequests.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    ScheduledJob: { scanned: input.scheduledJobs.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
    ServiceHistory: { scanned: input.serviceHistories.length, toCreate: 0, toUpdate: 0, unchanged: 0 },
  };

  // Step 1: Resolve or create default/legacy Organization
  const { org: targetOrganization, action: organizationAction } = resolveTargetOrganization(
    input.organizations,
    input.cognitoUsers,
    options,
    nowIso
  );

  if (organizationAction === 'create-default') {
    creates.push({
      model: 'Organization',
      item: {
        ...targetOrganization,
        __typename: 'Organization',
      },
      reason: 'Create default/legacy Organization for existing records',
    });
    stats.Organization.toCreate = 1;
    stats.Organization.unchanged = input.organizations.length;
  } else {
    stats.Organization.unchanged = input.organizations.length;
  }

  // Index Cognito users by normalized email and sub
  const cognitoByEmail = new Map<string, CognitoUserSnapshot>();
  const cognitoBySub = new Map<string, CognitoUserSnapshot>();
  for (const user of input.cognitoUsers) {
    if (nonEmptyString(user.sub)) {
      cognitoBySub.set(user.sub.trim(), user);
    }
    const email = normalizeEmail(user.email);
    if (email) {
      cognitoByEmail.set(email, user);
    }
  }

  // Step 2: Backfill Technicians and build techId -> cognitoSub lookup
  const techSubById = new Map<string, string>();
  const techIdBySub = new Map<string, string>();
  const techIdByEmail = new Map<string, string>();

  for (const tech of input.technicians) {
    const { fields, reasons } = planTenantGroupFields(tech, targetOrganization.id);
    const existingSub = nonEmptyString(tech.cognitoSub);
    const techEmail = normalizeEmail(tech.email);
    const matchedUser =
      (existingSub ? cognitoBySub.get(existingSub) : undefined) ??
      (techEmail ? cognitoByEmail.get(techEmail) : undefined);

    const resolvedSub = existingSub ?? nonEmptyString(matchedUser?.sub);
    if (!existingSub && resolvedSub) {
      fields.cognitoSub = resolvedSub;
      reasons.push(`link cognitoSub=${resolvedSub} via email`);
    } else if (!resolvedSub) {
      warnings.push(
        `Technician "${String(tech.name || tech.id)}" (${techEmail || 'no email'}) has no matching Cognito user; cognitoSub left unset.`
      );
    }

    if (resolvedSub) {
      techSubById.set(tech.id, resolvedSub);
      techIdBySub.set(resolvedSub, tech.id);
    }
    if (techEmail) {
      techIdByEmail.set(techEmail, tech.id);
    }

    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'Technician', id: tech.id, fields, reasons });
      stats.Technician.toUpdate += 1;
    } else {
      stats.Technician.unchanged += 1;
    }
  }

  // Step 3: Backfill existing UserProfiles and track covered Cognito users
  const coveredSubs = new Set<string>();
  const coveredEmails = new Set<string>();

  for (const profile of input.userProfiles) {
    const { fields, reasons } = planTenantGroupFields(profile, targetOrganization.id);
    const existingSub = nonEmptyString(profile.cognitoSub);
    const profileEmail = normalizeEmail(profile.email);
    const matchedUser =
      (existingSub ? cognitoBySub.get(existingSub) : undefined) ??
      (profileEmail ? cognitoByEmail.get(profileEmail) : undefined);

    const resolvedSub = existingSub ?? nonEmptyString(matchedUser?.sub);
    if (!existingSub && resolvedSub) {
      fields.cognitoSub = resolvedSub;
      reasons.push(`link cognitoSub=${resolvedSub} via email`);
    }

    // Link technicianId on Technician UserProfiles if missing
    const existingTechId = nonEmptyString(profile.technicianId);
    const profileRole = nonEmptyString(profile.role);
    if (!existingTechId && profileRole === 'Technician') {
      const matchedTechId =
        (resolvedSub ? techIdBySub.get(resolvedSub) : undefined) ??
        (profileEmail ? techIdByEmail.get(profileEmail) : undefined);
      if (matchedTechId) {
        fields.technicianId = matchedTechId;
        reasons.push(`link technicianId=${matchedTechId}`);
      }
    }

    if (resolvedSub) coveredSubs.add(resolvedSub);
    if (profileEmail) coveredEmails.add(profileEmail);

    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'UserProfile', id: profile.id, fields, reasons });
      stats.UserProfile.toUpdate += 1;
    } else {
      stats.UserProfile.unchanged += 1;
    }
  }

  // Step 3b: Create missing UserProfile entries for Cognito users lacking one
  if (createMissingProfiles) {
    const defaultGroups = buildOrgGroupNames(targetOrganization.id);

    for (const user of input.cognitoUsers) {
      const userSub = nonEmptyString(user.sub);
      const userEmail = normalizeEmail(user.email);
      if (!userSub || !userEmail) continue;
      if (coveredSubs.has(userSub) || coveredEmails.has(userEmail)) continue;

      const matchedTechId = techIdBySub.get(userSub) ?? techIdByEmail.get(userEmail);
      const role = resolveUserRoleFromCognito(user, Boolean(matchedTechId));
      const fallbackName = nonEmptyString(user.name) ?? userEmail.split('@')[0] ?? 'User';

      creates.push({
        model: 'UserProfile',
        item: {
          id: userSub,
          __typename: 'UserProfile',
          organizationId: targetOrganization.id,
          orgAdminGroup: defaultGroups.orgAdminGroup,
          orgTechGroup: defaultGroups.orgTechGroup,
          cognitoSub: userSub,
          email: userEmail,
          name: fallbackName,
          role,
          status: user.enabled === false ? 'Inactive' : 'Active',
          ...(matchedTechId ? { technicianId: matchedTechId } : {}),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        reason: `Create UserProfile for Cognito user ${userEmail} (${role})`,
      });
      stats.UserProfile.toCreate += 1;
      coveredSubs.add(userSub);
      coveredEmails.add(userEmail);
    }
  }

  // Step 4: Backfill Clients
  for (const client of input.clients) {
    const { fields, reasons } = planTenantGroupFields(client, targetOrganization.id);
    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'Client', id: client.id, fields, reasons });
      stats.Client.toUpdate += 1;
    } else {
      stats.Client.unchanged += 1;
    }
  }

  // Step 5: Backfill ServiceRequests + assignedTechnicianOwner
  for (const sr of input.serviceRequests) {
    const { fields, reasons } = planTenantGroupFields(sr, targetOrganization.id);
    const assignedTechId = nonEmptyString(sr.assignedTechnicianId);
    const existingAssignedOwner = nonEmptyString(sr.assignedTechnicianOwner);

    if (assignedTechId && !existingAssignedOwner) {
      const resolvedSub = techSubById.get(assignedTechId);
      if (resolvedSub) {
        fields.assignedTechnicianOwner = resolvedSub;
        reasons.push(`set assignedTechnicianOwner=${resolvedSub}`);
      } else {
        warnings.push(
          `ServiceRequest "${sr.id}" references assignedTechnicianId="${assignedTechId}" which has no cognitoSub.`
        );
      }
    }

    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'ServiceRequest', id: sr.id, fields, reasons });
      stats.ServiceRequest.toUpdate += 1;
    } else {
      stats.ServiceRequest.unchanged += 1;
    }
  }

  // Step 6: Backfill ScheduledJobs + technicianOwner
  for (const job of input.scheduledJobs) {
    const { fields, reasons } = planTenantGroupFields(job, targetOrganization.id);
    const techId = nonEmptyString(job.techId);
    const existingTechOwner = nonEmptyString(job.technicianOwner);

    if (techId && !existingTechOwner) {
      const resolvedSub = techSubById.get(techId);
      if (resolvedSub) {
        fields.technicianOwner = resolvedSub;
        reasons.push(`set technicianOwner=${resolvedSub}`);
      } else {
        warnings.push(
          `ScheduledJob "${job.id}" references techId="${techId}" which has no cognitoSub.`
        );
      }
    }

    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'ScheduledJob', id: job.id, fields, reasons });
      stats.ScheduledJob.toUpdate += 1;
    } else {
      stats.ScheduledJob.unchanged += 1;
    }
  }

  // Step 7: Backfill ServiceHistory + technicianOwner
  for (const hist of input.serviceHistories) {
    const { fields, reasons } = planTenantGroupFields(hist, targetOrganization.id);
    const techId = nonEmptyString(hist.technicianId);
    const existingTechOwner = nonEmptyString(hist.technicianOwner);

    if (techId && !existingTechOwner) {
      const resolvedSub = techSubById.get(techId);
      if (resolvedSub) {
        fields.technicianOwner = resolvedSub;
        reasons.push(`set technicianOwner=${resolvedSub}`);
      } else {
        warnings.push(
          `ServiceHistory "${hist.id}" references technicianId="${techId}" which has no cognitoSub.`
        );
      }
    }

    if (Object.keys(fields).length > 0) {
      fields.updatedAt = nowIso;
      updates.push({ model: 'ServiceHistory', id: hist.id, fields, reasons });
      stats.ServiceHistory.toUpdate += 1;
    } else {
      stats.ServiceHistory.unchanged += 1;
    }
  }

  return {
    targetOrganization,
    organizationAction,
    creates,
    updates,
    warnings,
    stats,
  };
}
