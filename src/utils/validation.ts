/**
 * Shared Form & Boundary Validation Utilities
 * Enforces strict email, phone, required text, and numeric boundary checks
 * across Client CRM, Service Request, Technician, and User forms.
 */

export interface FieldValidationOptions {
  required?: boolean;
}

export interface PhoneValidationOptions {
  required?: boolean;
  minDigits?: number;
  maxDigits?: number;
}

export interface NumericValidationOptions {
  fieldLabel: string;
  required?: boolean;
  /**
   * Whether 0 is permitted. When false (default), 0 is rejected with "Must be greater than 0".
   * Fields like Client outstandingBalance explicitly allow 0 (paid in full) while rejecting negatives.
   */
  allowZero?: boolean;
  min?: number;
  max?: number;
}

const LOCAL_PART_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const TLD_REGEX = /^[a-zA-Z]{2,}$/;
const PHONE_ALLOWED_CHARS_REGEX = /^\+?[\d\s().-]+$/;
const STRICT_NUMBER_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * Validates required text fields after trimming whitespace.
 */
export function validateRequiredText(
  value: string | null | undefined,
  fieldLabel: string,
  minLength = 1
): string | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    return `${fieldLabel} is required.`;
  }
  if (minLength > 1 && trimmed.length < minLength) {
    return `${fieldLabel} must be at least ${minLength} characters.`;
  }
  return undefined;
}

/**
 * Validates an email address using standard structural and format checks.
 * Rejects malformed inputs such as "user@domain", "user@.com", "user@domain..com",
 * "user@domain.c", leading/trailing dots, and whitespace.
 */
export function validateEmail(
  value: string | null | undefined,
  options: FieldValidationOptions = {}
): string | undefined {
  const raw = value ?? '';
  const trimmed = raw.trim();

  if (!trimmed) {
    if (options.required) {
      return 'Email address is required.';
    }
    // Reject whitespace-only input if the user intentionally typed spaces
    if (raw.length > 0) {
      return 'Please enter a valid email address (e.g. name@domain.com).';
    }
    return undefined;
  }

  if (trimmed.length > 254 || /\s/.test(trimmed)) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  const localPart = trimmed.slice(0, atIndex);
  const domainPart = trimmed.slice(atIndex + 1);

  if (
    localPart.length > 64 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    !LOCAL_PART_REGEX.test(localPart)
  ) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  if (
    !domainPart ||
    domainPart.startsWith('.') ||
    domainPart.endsWith('.') ||
    domainPart.includes('..') ||
    !domainPart.includes('.')
  ) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  const labels = domainPart.split('.');
  if (labels.length < 2 || labels.some((label) => !DOMAIN_LABEL_REGEX.test(label))) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  const tld = labels[labels.length - 1];
  if (!TLD_REGEX.test(tld)) {
    return 'Please enter a valid email address (e.g. name@domain.com).';
  }

  return undefined;
}

/**
 * Normalizes a phone string by stripping standard formatting characters
 * (spaces, dashes, parentheses, dots, and a leading "+") and returns digits only.
 */
export function normalizePhoneDigits(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\D/g, '');
}

/**
 * Normalizes text identifiers for duplicate checks.
 */
export function normalizeDuplicateText(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Validates a phone number by checking allowed formatting characters,
 * rejecting alphabetic characters, and enforcing valid digit counts (default 7–15).
 */
export function validatePhone(
  value: string | null | undefined,
  options: PhoneValidationOptions = {}
): string | undefined {
  const { required = false, minDigits = 7, maxDigits = 15 } = options;
  const raw = value ?? '';
  const trimmed = raw.trim();

  if (!trimmed) {
    if (required) {
      return 'Phone number is required.';
    }
    if (raw.length > 0) {
      return 'Please enter a valid phone number.';
    }
    return undefined;
  }

  if (/[a-zA-Z]/.test(trimmed)) {
    return 'Phone number cannot contain letters.';
  }

  if (!PHONE_ALLOWED_CHARS_REGEX.test(trimmed) || trimmed.indexOf('+', 1) !== -1) {
    return 'Phone number contains invalid characters.';
  }

  const digits = normalizePhoneDigits(trimmed);
  if (digits.length < minDigits) {
    return `Phone number must contain at least ${minDigits} digits.`;
  }
  if (digits.length > maxDigits) {
    return `Phone number cannot exceed ${maxDigits} digits.`;
  }

  return undefined;
}

/**
 * Validates numeric inputs (pricing, balances, estimates, counts).
 * Guards against NaN, Infinity, non-numeric strings, negative values, and zero (when allowZero is false).
 */
export function validateNumericField(
  value: string | number | null | undefined,
  options: NumericValidationOptions
): string | undefined {
  const { fieldLabel, required = false, allowZero = false, min, max } = options;
  const trimmed = typeof value === 'number' ? String(value) : (value ?? '').trim();

  if (!trimmed) {
    if (required) {
      return `${fieldLabel} is required.`;
    }
    return undefined;
  }

  if (!STRICT_NUMBER_REGEX.test(trimmed)) {
    return `${fieldLabel} must be a valid number.`;
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    return `${fieldLabel} must be a valid finite number.`;
  }

  if (parsed < 0) {
    return `${fieldLabel} cannot be negative.`;
  }

  if (!allowZero && parsed <= 0) {
    return `${fieldLabel} must be greater than 0.`;
  }

  if (min !== undefined && parsed < min) {
    return `${fieldLabel} must be at least ${min}.`;
  }

  if (max !== undefined && parsed > max) {
    return `${fieldLabel} cannot exceed ${max}.`;
  }

  return undefined;
}

/**
 * Validates an estimated duration string (e.g. "2 hours", "1 hour", "Full Day", or numeric hours).
 * Strictly blocks zero, negative, NaN, Infinity, or malformed duration values.
 */
export function validateEstimatedDuration(
  value: string | null | undefined
): string | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    return 'Estimated duration is required.';
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'full day' || lower === 'all day') {
    return undefined;
  }

  const unitMatch = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:hours?|hrs?|h)?$/i);
  if (!unitMatch) {
    return 'Estimated duration must be a valid positive duration (e.g. "2 hours").';
  }

  const numericPart = Number(unitMatch[1]);
  if (!Number.isFinite(numericPart) || Number.isNaN(numericPart)) {
    return 'Estimated duration must be a valid finite number.';
  }

  if (numericPart < 0) {
    return 'Estimated duration cannot be negative.';
  }

  if (numericPart <= 0) {
    return 'Estimated duration must be greater than 0.';
  }

  return undefined;
}

/**
 * Validates optional GPS coordinates formatted as "lat, lng".
 * Ensures finite numbers within [-90, 90] and [-180, 180].
 */
export function validateGpsCoordinates(
  value: string | null | undefined
): string | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return undefined;

  const parts = trimmed.split(',').map((p) => p.trim());
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return 'GPS coordinates must be formatted as "Latitude, Longitude" (e.g. 37.7749, -122.4194).';
  }

  if (!STRICT_NUMBER_REGEX.test(parts[0]) || !STRICT_NUMBER_REGEX.test(parts[1])) {
    return 'GPS coordinates must contain valid numeric values.';
  }

  const lat = Number(parts[0]);
  const lng = Number(parts[1]);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return 'GPS coordinates must be finite numbers.';
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return 'Latitude must be between -90 and 90, and longitude between -180 and 180.';
  }

  return undefined;
}

/**
 * Validates optional postal/zip code format when provided.
 */
export function validateZipCode(
  value: string | null | undefined
): string | undefined {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return undefined;

  if (!/^[a-zA-Z0-9\s-]{3,10}$/.test(trimmed)) {
    return 'Please enter a valid postal/zip code (3-10 alphanumeric characters).';
  }

  return undefined;
}

export const CHECKLIST_STEP_MAX_LENGTH = 250;

/**
 * Strips invisible and zero-width characters (U+200B..U+200D, U+FEFF)
 * that could otherwise bypass empty/whitespace checks.
 */
export function stripInvisibleChars(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

/**
 * Normalizes and validates a checklist step input.
 * - Strips invisible/zero-width spaces.
 * - Rejects empty or whitespace-only text.
 * - Enforces the 250-character maximum length.
 */
export function validateChecklistStep(
  rawValue: string | null | undefined
): { valid: boolean; text: string; error?: string } {
  const cleaned = stripInvisibleChars(rawValue);
  const trimmed = cleaned.trim();

  if (trimmed.length === 0) {
    return {
      valid: false,
      text: '',
      error: 'Step description cannot be empty or whitespace only.',
    };
  }

  if (trimmed.length > CHECKLIST_STEP_MAX_LENGTH) {
    return {
      valid: false,
      text: trimmed.slice(0, CHECKLIST_STEP_MAX_LENGTH),
      error: `Step description cannot exceed ${CHECKLIST_STEP_MAX_LENGTH} characters.`,
    };
  }

  return {
    valid: true,
    text: trimmed,
  };
}

