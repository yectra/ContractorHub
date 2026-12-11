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

export interface AmplifyValidationResult {
  isValid: boolean;
  authValid: boolean;
  dataValid: boolean;
  errors: string[];
}

export interface AmplifyConfigStatus {
  configured: boolean;
  authValid: boolean;
  dataValid: boolean;
  errors: string[];
  configureError: string | null;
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

function isValidHttpsUrl(value: unknown): value is string {
  if (!isConfiguredString(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateAmplifyOutputs(candidate: unknown): AmplifyValidationResult {
  if (!isPlainRecord(candidate) || Object.keys(candidate).length === 0) {
    return {
      isValid: false,
      authValid: false,
      dataValid: false,
      errors: [
        'amplify_outputs.json is missing, empty ({}), or not a valid JSON object.',
      ],
    };
  }

  const errors: string[] = [];

  const auth = candidate.auth;
  let authValid = true;
  if (!isPlainRecord(auth)) {
    authValid = false;
    errors.push('Missing or invalid "auth" section in amplify_outputs.json.');
  } else {
    if (!isConfiguredString(auth.user_pool_id)) {
      authValid = false;
      errors.push('Missing or placeholder "auth.user_pool_id".');
    }
    if (!isConfiguredString(auth.user_pool_client_id)) {
      authValid = false;
      errors.push('Missing or placeholder "auth.user_pool_client_id".');
    }
    if (!isConfiguredString(auth.aws_region)) {
      authValid = false;
      errors.push('Missing or placeholder "auth.aws_region".');
    }
  }

  const data = candidate.data;
  let dataValid = true;
  if (!isPlainRecord(data)) {
    dataValid = false;
    errors.push('Missing or invalid "data" section in amplify_outputs.json.');
  } else {
    if (!isValidHttpsUrl(data.url)) {
      dataValid = false;
      errors.push('Missing or invalid HTTPS "data.url" endpoint.');
    }
    if (!isConfiguredString(data.aws_region)) {
      dataValid = false;
      errors.push('Missing or placeholder "data.aws_region".');
    }
  }

  return {
    isValid: authValid && dataValid && errors.length === 0,
    authValid,
    dataValid,
    errors,
  };
}

export function hasValidAuthConfig(config: AmplifyOutputs): boolean {
  return validateAmplifyOutputs(config).authValid;
}

export function hasValidDataConfig(config: AmplifyOutputs): boolean {
  return validateAmplifyOutputs(config).dataValid;
}

export const outputs: AmplifyOutputs = isPlainRecord(rawOutputs) ? rawOutputs : {};
const initialValidation = validateAmplifyOutputs(outputs);

export const isAmplifyAuthConfigured = initialValidation.authValid;
export const isAmplifyDataConfigured = initialValidation.dataValid;
export const isAmplifyConfigured = initialValidation.isValid;

let configureError: string | null = null;
let isConfigured = false;
let hasWarnedUnconfigured = false;

function warnUnconfigured(message?: string): void {
  if (hasWarnedUnconfigured) return;
  hasWarnedUnconfigured = true;
  console.warn(
    message ??
      '[Amplify] amplify_outputs.json is missing, empty, or incomplete. ' +
        'Run `npx ampx sandbox` (or deploy via Amplify CI/CD) to generate real backend outputs. ' +
        'See amplify_outputs.example.json and README.md for setup details.',
  );
}

/**
 * Configures AWS Amplify once when valid generated outputs (auth + data) are available.
 * Returns true if Amplify is configured, or false when outputs are missing or invalid.
 */
export function ensureAmplifyConfigured(): boolean {
  if (!initialValidation.isValid) {
    isConfigured = false;
    warnUnconfigured(
      `[Amplify] Invalid or incomplete amplify_outputs.json: ${initialValidation.errors.join(' ')}`,
    );
    return false;
  }

  try {
    const existing = Amplify.getConfig();
    if (!existing || Object.keys(existing).length === 0) {
      Amplify.configure(outputs as AmplifyConfigureInput);
    }
    configureError = null;
    isConfigured = true;
    return true;
  } catch (err) {
    try {
      Amplify.configure(outputs as AmplifyConfigureInput);
      configureError = null;
      isConfigured = true;
      return true;
    } catch (configErr) {
      isConfigured = false;
      configureError =
        configErr instanceof Error ? configErr.message : String(configErr ?? err);
      console.error('[Amplify] Failed to configure Amplify:', configErr);
      warnUnconfigured(
        `[Amplify] Failed to configure Amplify from amplify_outputs.json: ${configureError}`,
      );
      return false;
    }
  }
}

ensureAmplifyConfigured();

export function getAmplifyConfigStatus(): AmplifyConfigStatus {
  return {
    configured: isConfigured && initialValidation.isValid && configureError === null,
    authValid: initialValidation.authValid,
    dataValid: initialValidation.dataValid,
    errors: initialValidation.errors,
    configureError,
  };
}

export const amplifyConfigError: string | null =
  configureError ??
  (initialValidation.errors.length > 0 ? initialValidation.errors.join(' ') : null);
export default outputs;
