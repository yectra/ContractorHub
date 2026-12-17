/**
 * Phase 2 Multi-Tenant Backfill CLI
 *
 * Safely and idempotently:
 * 1. Discovers deployed DynamoDB tables from `amplify_outputs.json` + AppSync DataSources (with ListTables fallback).
 * 2. Lists Cognito User Pool users + groups (`Admin`, `Dispatcher`, `Technician`).
 * 3. Creates a default/legacy `Organization` if missing.
 * 4. Populates `organizationId`, `orgAdminGroup`, `orgTechGroup`, `cognitoSub`,
 *    `assignedTechnicianOwner`, and `technicianOwner` on existing records.
 *
 * Usage:
 *   Dry-run (default, zero writes):
 *     node node_modules/tsx/dist/cli.mjs scripts/backfill-multi-tenant.ts
 *   Live backfill:
 *     node node_modules/tsx/dist/cli.mjs scripts/backfill-multi-tenant.ts --apply
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SignatureV4 } from '@smithy/signature-v4';
import type { HttpRequest } from '@smithy/types';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import {
  AppSyncClient,
  ListDataSourcesCommand,
  ListGraphqlApisCommand,
} from '@aws-sdk/client-appsync';
import {
  CognitoIdentityProviderClient,
  ListUsersCommand,
  AdminListGroupsForUserCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  planMultiTenantBackfill,
  type BackfillModelName,
  type CognitoUserSnapshot,
  type OrganizationRecord,
  type TenantScopedRecord,
} from './backfill-multi-tenant-logic';

const MODELS: BackfillModelName[] = [
  'Organization',
  'UserProfile',
  'Technician',
  'Client',
  'ServiceRequest',
  'ScheduledJob',
  'ServiceHistory',
];

interface CliOptions {
  apply: boolean;
  dryRun: boolean;
  orgId?: string;
  orgName?: string;
  orgSlug?: string;
  ownerSub?: string;
  skipCognito: boolean;
  createMissingProfiles: boolean;
  verbose: boolean;
  outputsPath: string;
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    apply: false,
    dryRun: true,
    skipCognito: false,
    createMissingProfiles: true,
    verbose: false,
    outputsPath: path.resolve(process.cwd(), 'amplify_outputs.json'),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply' || arg === '--live') {
      opts.apply = true;
      opts.dryRun = false;
    } else if (arg === '--dry-run') {
      opts.apply = false;
      opts.dryRun = true;
    } else if (arg === '--skip-cognito') {
      opts.skipCognito = true;
    } else if (arg === '--no-create-profiles') {
      opts.createMissingProfiles = false;
    } else if (arg === '--verbose' || arg === '-v') {
      opts.verbose = true;
    } else if (arg === '--org-id' && argv[i + 1]) {
      opts.orgId = argv[++i];
    } else if (arg === '--org-name' && argv[i + 1]) {
      opts.orgName = argv[++i];
    } else if (arg === '--org-slug' && argv[i + 1]) {
      opts.orgSlug = argv[++i];
    } else if (arg === '--owner-sub' && argv[i + 1]) {
      opts.ownerSub = argv[++i];
    } else if (arg === '--outputs' && argv[i + 1]) {
      opts.outputsPath = path.resolve(process.cwd(), argv[++i]);
    }
  }

  return opts;
}

/**
 * Minimal Node `crypto` Sha256 implementation compatible with `@smithy/signature-v4`.
 */
class NodeSha256 {
  private hash: crypto.Hash | crypto.Hmac;

  constructor(secret?: string | ArrayBuffer | ArrayBufferView) {
    if (secret !== undefined) {
      const key =
        typeof secret === 'string'
          ? Buffer.from(secret)
          : ArrayBuffer.isView(secret)
          ? Buffer.from(secret.buffer, secret.byteOffset, secret.byteLength)
          : Buffer.from(secret);
      this.hash = crypto.createHmac('sha256', key);
    } else {
      this.hash = crypto.createHash('sha256');
    }
  }

  update(data: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof data === 'string') {
      this.hash.update(data, 'utf8');
    } else if (ArrayBuffer.isView(data)) {
      this.hash.update(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } else {
      this.hash.update(Buffer.from(data));
    }
  }

  async digest(): Promise<Uint8Array> {
    return new Uint8Array(this.hash.digest());
  }
}

type DdbAttributeValue =
  | { S: string }
  | { N: string }
  | { BOOL: boolean }
  | { NULL: true }
  | { L: DdbAttributeValue[] }
  | { M: Record<string, DdbAttributeValue> }
  | { SS: string[] };

function toDdbValue(value: unknown): DdbAttributeValue {
  if (value === null || value === undefined) return { NULL: true };
  if (typeof value === 'string') return { S: value };
  if (typeof value === 'number') return { N: String(value) };
  if (typeof value === 'boolean') return { BOOL: value };
  if (Array.isArray(value)) return { L: value.map(toDdbValue) };
  if (typeof value === 'object') {
    const map: Record<string, DdbAttributeValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) map[k] = toDdbValue(v);
    }
    return { M: map };
  }
  return { S: String(value) };
}

function fromDdbValue(attr: DdbAttributeValue): unknown {
  if ('S' in attr) return attr.S;
  if ('N' in attr) return Number(attr.N);
  if ('BOOL' in attr) return attr.BOOL;
  if ('NULL' in attr) return null;
  if ('SS' in attr) return attr.SS;
  if ('L' in attr) return attr.L.map(fromDdbValue);
  if ('M' in attr) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(attr.M)) {
      out[k] = fromDdbValue(v);
    }
    return out;
  }
  return null;
}

function marshallItem(item: Record<string, unknown>): Record<string, DdbAttributeValue> {
  const out: Record<string, DdbAttributeValue> = {};
  for (const [k, v] of Object.entries(item)) {
    if (v !== undefined) {
      out[k] = toDdbValue(v);
    }
  }
  return out;
}

function unmarshallItem<T extends object>(
  raw: Record<string, DdbAttributeValue>
): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = fromDdbValue(v);
  }
  return out as T;
}

/**
 * Lightweight SigV4 DynamoDB JSON client using installed `@smithy/signature-v4`
 * and `@aws-sdk/credential-provider-node`, requiring no extra npm packages.
 */
class SigV4DynamoClient {
  private region: string;
  private signer: SignatureV4;

  constructor(region: string) {
    this.region = region;
    this.signer = new SignatureV4({
      service: 'dynamodb',
      region,
      credentials: defaultProvider(),
      sha256: NodeSha256,
    });
  }

  async call<TResponse>(target: string, body: Record<string, unknown>): Promise<TResponse> {
    const hostname = `dynamodb.${this.region}.amazonaws.com`;
    const payload = JSON.stringify(body);
    const request: HttpRequest = {
      method: 'POST',
      protocol: 'https:',
      hostname,
      path: '/',
      headers: {
        host: hostname,
        'content-type': 'application/x-amz-json-1.0',
        'x-amz-target': `DynamoDB_20120810.${target}`,
      },
      body: payload,
    };

    const signed = await this.signer.sign(request);
    const res = await fetch(`https://${hostname}/`, {
      method: signed.method,
      headers: signed.headers as Record<string, string>,
      body: payload,
    });

    const text = await res.text();
    const parsed = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const errType = parsed.__type || `HTTP_${res.status}`;
      const errMsg = parsed.message || parsed.Message || text || 'DynamoDB request failed';
      const err = new Error(`${errType}: ${errMsg}`) as Error & { code?: string };
      err.code = String(errType);
      throw err;
    }
    return parsed as TResponse;
  }

  async listAllTables(): Promise<string[]> {
    const tables: string[] = [];
    let exclusiveStartTableName: string | undefined;
    do {
      const res = await this.call<{ TableNames?: string[]; LastEvaluatedTableName?: string }>(
        'ListTables',
        exclusiveStartTableName ? { ExclusiveStartTableName: exclusiveStartTableName } : {}
      );
      if (Array.isArray(res.TableNames)) {
        tables.push(...res.TableNames);
      }
      exclusiveStartTableName = res.LastEvaluatedTableName;
    } while (exclusiveStartTableName);
    return tables;
  }

  async scanAll<T extends object>(tableName: string): Promise<T[]> {
    const items: T[] = [];
    let exclusiveStartKey: Record<string, DdbAttributeValue> | undefined;
    do {
      const res = await this.call<{
        Items?: Record<string, DdbAttributeValue>[];
        LastEvaluatedKey?: Record<string, DdbAttributeValue>;
      }>(
        'Scan',
        exclusiveStartKey
          ? { TableName: tableName, ExclusiveStartKey: exclusiveStartKey }
          : { TableName: tableName }
      );
      for (const raw of res.Items || []) {
        items.push(unmarshallItem<T>(raw));
      }
      exclusiveStartKey = res.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return items;
  }

  async putIfAbsent(tableName: string, item: Record<string, unknown>): Promise<boolean> {
    try {
      await this.call('PutItem', {
        TableName: tableName,
        Item: marshallItem(item),
        ConditionExpression: 'attribute_not_exists(id)',
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('ConditionalCheckFailedException')) {
        return false;
      }
      throw err;
    }
  }

  async updateFields(
    tableName: string,
    id: string,
    fields: Record<string, unknown>
  ): Promise<void> {
    const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return;

    const exprNames: Record<string, string> = {};
    const exprValues: Record<string, DdbAttributeValue> = {};
    const setClauses: string[] = [];

    entries.forEach(([key, val], idx) => {
      const nameAlias = `#f${idx}`;
      const valAlias = `:v${idx}`;
      exprNames[nameAlias] = key;
      exprValues[valAlias] = toDdbValue(val);
      setClauses.push(`${nameAlias} = ${valAlias}`);
    });

    await this.call('UpdateItem', {
      TableName: tableName,
      Key: { id: { S: id } },
      UpdateExpression: `SET ${setClauses.join(', ')}`,
      ConditionExpression: 'attribute_exists(id)',
      ExpressionAttributeNames: exprNames,
      ExpressionAttributeValues: exprValues,
    });
  }
}

interface AmplifyOutputsShape {
  auth?: {
    user_pool_id?: string;
    aws_region?: string;
  };
  data?: {
    url?: string;
    aws_region?: string;
  };
}

async function discoverDynamoTables(
  region: string,
  graphqlUrl: string | undefined,
  ddb: SigV4DynamoClient
): Promise<Record<BackfillModelName, string>> {
  const discovered = {} as Record<BackfillModelName, string>;

  // 1. Primary: Resolve exact DataSource table names via AppSync API matching amplify_outputs.json
  if (graphqlUrl) {
    try {
      const appsync = new AppSyncClient({ region });
      let nextToken: string | undefined;
      let matchedApiId: string | undefined;

      do {
        const apisRes = await appsync.send(new ListGraphqlApisCommand({ nextToken }));
        const match = (apisRes.graphqlApis || []).find(
          (api) => api.uris?.GRAPHQL === graphqlUrl
        );
        if (match?.apiId) {
          matchedApiId = match.apiId;
          break;
        }
        nextToken = apisRes.nextToken;
      } while (nextToken);

      if (matchedApiId) {
        let dsToken: string | undefined;
        do {
          const dsRes = await appsync.send(
            new ListDataSourcesCommand({ apiId: matchedApiId, nextToken: dsToken })
          );
          for (const ds of dsRes.dataSources || []) {
            if (ds.type !== 'AMAZON_DYNAMODB' || !ds.dynamodbConfig?.tableName) continue;
            for (const model of MODELS) {
              if (
                ds.name === `${model}Table` ||
                ds.dynamodbConfig.tableName.startsWith(`${model}-`)
              ) {
                discovered[model] = ds.dynamodbConfig.tableName;
              }
            }
          }
          dsToken = dsRes.nextToken;
        } while (dsToken);
      }
    } catch (err) {
      console.warn(
        '[Backfill] AppSync DataSource discovery fell back to DynamoDB ListTables:',
        err instanceof Error ? err.message : err
      );
    }
  }

  // 2. Fallback: match `<Model>-<apiId>-NONE` via DynamoDB ListTables
  const missingModels = MODELS.filter((m) => !discovered[m]);
  if (missingModels.length > 0) {
    const allTables = await ddb.listAllTables();
    for (const model of missingModels) {
      const envOverride = process.env[`TABLE_${model.toUpperCase()}`];
      if (envOverride) {
        discovered[model] = envOverride;
        continue;
      }
      const matches = allTables.filter((t) => new RegExp(`^${model}-[A-Za-z0-9]+-NONE$`).test(t));
      if (matches.length === 1) {
        discovered[model] = matches[0];
      } else if (matches.length > 1) {
        throw new Error(
          `Multiple DynamoDB tables matched model "${model}" (${matches.join(', ')}). Set TABLE_${model.toUpperCase()} explicitly.`
        );
      } else {
        throw new Error(
          `Could not locate DynamoDB table for model "${model}". Ensure Phase 1 schema is deployed via \`ampx sandbox\` or set TABLE_${model.toUpperCase()}.`
        );
      }
    }
  }

  return discovered;
}

async function fetchCognitoUsers(
  region: string,
  userPoolId: string
): Promise<CognitoUserSnapshot[]> {
  const cognito = new CognitoIdentityProviderClient({ region });
  const users: CognitoUserSnapshot[] = [];
  let paginationToken: string | undefined;

  do {
    const res = await cognito.send(
      new ListUsersCommand({
        UserPoolId: userPoolId,
        PaginationToken: paginationToken,
        Limit: 60,
      })
    );

    for (const u of res.Users || []) {
      if (!u.Username) continue;
      const attrs = new Map<string, string>();
      for (const a of u.Attributes || []) {
        if (a.Name && a.Value !== undefined) {
          attrs.set(a.Name, a.Value);
        }
      }

      const groups: string[] = [];
      let groupToken: string | undefined;
      do {
        const gRes = await cognito.send(
          new AdminListGroupsForUserCommand({
            UserPoolId: userPoolId,
            Username: u.Username,
            NextToken: groupToken,
          })
        );
        for (const g of gRes.Groups || []) {
          if (g.GroupName) groups.push(g.GroupName);
        }
        groupToken = gRes.NextToken;
      } while (groupToken);

      users.push({
        username: u.Username,
        sub: attrs.get('sub') || u.Username,
        email: attrs.get('email'),
        name: attrs.get('name') || attrs.get('given_name'),
        customRole: attrs.get('custom:role'),
        groups,
        enabled: u.Enabled,
        status: u.UserStatus,
      });
    }

    paginationToken = res.PaginationToken;
  } while (paginationToken);

  return users;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.outputsPath)) {
    throw new Error(`amplify_outputs.json not found at ${opts.outputsPath}`);
  }

  const outputs = JSON.parse(fs.readFileSync(opts.outputsPath, 'utf8')) as AmplifyOutputsShape;
  const region = outputs.data?.aws_region || outputs.auth?.aws_region || process.env.AWS_REGION || 'us-east-1';
  const userPoolId = outputs.auth?.user_pool_id;

  console.log(`\n=== Phase 2 Multi-Tenant Backfill (${opts.dryRun ? 'DRY-RUN' : 'LIVE APPLY'}) ===`);
  console.log(`Region: ${region}`);
  console.log(`Outputs: ${opts.outputsPath}`);

  const ddb = new SigV4DynamoClient(region);
  const tables = await discoverDynamoTables(region, outputs.data?.url, ddb);
  console.log('Discovered DynamoDB tables:');
  for (const model of MODELS) {
    console.log(`  - ${model}: ${tables[model]}`);
  }

  let cognitoUsers: CognitoUserSnapshot[] = [];
  if (!opts.skipCognito && userPoolId) {
    console.log(`Scanning Cognito User Pool: ${userPoolId}...`);
    cognitoUsers = await fetchCognitoUsers(region, userPoolId);
    console.log(`  Found ${cognitoUsers.length} Cognito user(s).`);
  } else {
    console.log('Skipping Cognito scan (--skip-cognito or missing user_pool_id).');
  }

  const [
    organizations,
    userProfiles,
    technicians,
    clients,
    serviceRequests,
    scheduledJobs,
    serviceHistories,
  ] = await Promise.all([
    ddb.scanAll<OrganizationRecord>(tables.Organization),
    ddb.scanAll<TenantScopedRecord>(tables.UserProfile),
    ddb.scanAll<TenantScopedRecord>(tables.Technician),
    ddb.scanAll<TenantScopedRecord>(tables.Client),
    ddb.scanAll<TenantScopedRecord>(tables.ServiceRequest),
    ddb.scanAll<TenantScopedRecord>(tables.ScheduledJob),
    ddb.scanAll<TenantScopedRecord>(tables.ServiceHistory),
  ]);

  const plan = planMultiTenantBackfill({
    organizations,
    userProfiles,
    technicians,
    clients,
    serviceRequests,
    scheduledJobs,
    serviceHistories,
    cognitoUsers,
    options: {
      defaultOrgId: opts.orgId,
      defaultOrgName: opts.orgName,
      defaultOrgSlug: opts.orgSlug,
      ownerSub: opts.ownerSub,
      createMissingProfiles: opts.createMissingProfiles,
    },
  });

  console.log(
    `\nTarget Organization (${plan.organizationAction}): id=${plan.targetOrganization.id}, ` +
      `name="${plan.targetOrganization.name}", orgAdminGroup="${plan.targetOrganization.orgAdminGroup}", ` +
      `orgTechGroup="${plan.targetOrganization.orgTechGroup}"`
  );

  console.log('\nPlanned changes by model:');
  for (const model of MODELS) {
    const s = plan.stats[model];
    console.log(
      `  - ${model.padEnd(15)} scanned=${s.scanned} create=${s.toCreate} update=${s.toUpdate} unchanged=${s.unchanged}`
    );
  }

  if (plan.warnings.length > 0) {
    console.log('\nWarnings (manual review recommended before Phase 3):');
    for (const w of plan.warnings) {
      console.warn(`  ! ${w}`);
    }
  }

  if (opts.verbose || opts.dryRun) {
    const previewCreates = plan.creates.slice(0, 10);
    const previewUpdates = plan.updates.slice(0, 15);
    if (previewCreates.length > 0) {
      console.log('\nSample creates:');
      for (const c of previewCreates) {
        console.log(`  + [${c.model}] id=${String(c.item.id)} (${c.reason})`);
      }
    }
    if (previewUpdates.length > 0) {
      console.log('\nSample updates:');
      for (const u of previewUpdates) {
        console.log(`  ~ [${u.model}] id=${u.id}: ${u.reasons.join(', ')}`);
      }
      if (plan.updates.length > previewUpdates.length) {
        console.log(`  ... and ${plan.updates.length - previewUpdates.length} more update(s).`);
      }
    }
  }

  if (opts.dryRun) {
    console.log('\nDry-run complete. No DynamoDB records were modified. Re-run with `--apply` to persist.');
    return;
  }

  let appliedCreates = 0;
  let skippedCreates = 0;
  for (const c of plan.creates) {
    const inserted = await ddb.putIfAbsent(tables[c.model], c.item);
    if (inserted) appliedCreates += 1;
    else skippedCreates += 1;
  }

  let appliedUpdates = 0;
  for (const u of plan.updates) {
    await ddb.updateFields(tables[u.model], u.id, u.fields);
    appliedUpdates += 1;
  }

  console.log(
    `\nLive backfill complete: ${appliedCreates} created (${skippedCreates} already existed), ${appliedUpdates} updated.`
  );
}

main().catch((err) => {
  console.error('\n[Backfill Error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
