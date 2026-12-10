import { Amplify } from 'aws-amplify';

export interface AmplifyAuthOutputs {
  user_pool_id?: string;
  user_pool_client_id?: string;
  identity_pool_id?: string;
  aws_region?: string;
  [key: string]: unknown;
}

export interface AmplifyModelIntrospection {
  fields?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AmplifyEnumIntrospection {
  values?: string[];
  [key: string]: unknown;
}

export interface AmplifyDataOutputs {
  url?: string;
  aws_region?: string;
  default_authorization_type?: string;
  authorization_types?: string[];
  model_introspection?: {
    version?: number;
    models?: Record<string, AmplifyModelIntrospection>;
    enums?: Record<string, AmplifyEnumIntrospection>;
    nonModels?: Record<string, unknown>;
    mutations?: Record<string, unknown>;
  };
  [key: string]: unknown;
}

export interface AmplifyOutputs {
  version?: string;
  auth?: AmplifyAuthOutputs;
  data?: AmplifyDataOutputs;
  [key: string]: unknown;
}

type AmplifyConfigureInput = Parameters<typeof Amplify.configure>[0];

type AmplifyJsonModule = AmplifyOutputs & { default?: AmplifyOutputs };

// Load amplify_outputs.json optionally so fresh clones and CI typechecks work before sandbox generation.
// Note: Call import.meta.glob unconditionally at top level so Vite statically transforms it.
const outputModules = import.meta.glob<AmplifyJsonModule>(
  ['../amplify_outputs.json', '/amplify_outputs.json'],
  { eager: true },
);

const rawModule =
  outputModules['../amplify_outputs.json'] ??
  outputModules['/amplify_outputs.json'] ??
  Object.values(outputModules)[0];

const rawOutputs = rawModule?.default ?? rawModule;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isConfiguredString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    !trimmed.includes('REPLACE_WITH_') &&
    !trimmed.includes('00000000-0000-0000-0000-000000000000')
  );
}

export function hasValidAuthConfig(config: AmplifyOutputs): boolean {
  const auth = config.auth;
  if (!isPlainRecord(auth)) return false;
  return (
    isConfiguredString(auth.user_pool_id) &&
    isConfiguredString(auth.user_pool_client_id) &&
    isConfiguredString(auth.aws_region)
  );
}

export function hasValidDataConfig(config: AmplifyOutputs): boolean {
  const data = config.data;
  if (!isPlainRecord(data)) return false;
  return (
    isConfiguredString(data.url) &&
    data.url.startsWith('https://') &&
    isConfiguredString(data.aws_region)
  );
}

export const outputs: AmplifyOutputs = isPlainRecord(rawOutputs) ? rawOutputs : {};
export const isAmplifyAuthConfigured = hasValidAuthConfig(outputs);
export const isAmplifyDataConfigured = hasValidDataConfig(outputs);
export const isAmplifyConfigured = isAmplifyAuthConfigured || isAmplifyDataConfigured;

let configureError: string | null = null;
let hasWarnedUnconfigured = false;

function warnUnconfigured(message?: string): void {
  if (hasWarnedUnconfigured) return;
  hasWarnedUnconfigured = true;
  console.warn(
    message ??
      '[Amplify] amplify_outputs.json is missing, empty, or contains placeholder values. ' +
        'Run `npx ampx sandbox` (or deploy via Amplify CI/CD) to generate real backend outputs. ' +
        'See amplify_outputs.example.json and README.md for setup details.',
  );
}

/**
 * Configures AWS Amplify once when valid generated outputs are available.
 * Returns true if Amplify is configured, or false when running without backend outputs.
 */
export function ensureAmplifyConfigured(): boolean {
  if (!isAmplifyConfigured) {
    warnUnconfigured();
    return false;
  }

  try {
    const existing = Amplify.getConfig();
    if (!existing || Object.keys(existing).length === 0) {
      Amplify.configure(outputs as AmplifyConfigureInput);
    }
    return true;
  } catch (err) {
    try {
      Amplify.configure(outputs as AmplifyConfigureInput);
      return true;
    } catch (configErr) {
      configureError =
        configErr instanceof Error ? configErr.message : String(configErr ?? err);
      warnUnconfigured(
        `[Amplify] Failed to configure Amplify from amplify_outputs.json: ${configureError}`,
      );
      return false;
    }
  }
}

ensureAmplifyConfigured();

export const amplifyConfigError = configureError;
export default outputs;
