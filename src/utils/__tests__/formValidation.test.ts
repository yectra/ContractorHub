import assert from 'node:assert';
import {
  validateRequiredText,
  validateEmail,
  validatePhone,
  normalizePhoneDigits,
  validateNumericField,
  validateEstimatedDuration,
  validateGpsCoordinates,
  validateZipCode,
} from '../validation.ts';

console.log('--- Running Form Field & Boundary Validation Unit Tests ---');

// 1. Required Text Validation
assert.strictEqual(validateRequiredText('', 'Client name', 2), 'Client name is required.');
assert.strictEqual(validateRequiredText('   ', 'Client name', 2), 'Client name is required.');
assert.strictEqual(validateRequiredText('A', 'Client name', 2), 'Client name must be at least 2 characters.');
assert.strictEqual(validateRequiredText('  AB  ', 'Client name', 2), undefined);
assert.strictEqual(validateRequiredText('AC', 'Service description', 3), 'Service description must be at least 3 characters.');
assert.strictEqual(validateRequiredText('AC Repair', 'Service description', 3), undefined);
console.log('✓ Required text validation passed');

// 2. Email Validation
const invalidEmails = [
  'user@domain',
  'user@.com',
  'user@domain.c',
  'user@domain..com',
  'user@.domain.com',
  '.user@domain.com',
  'user.@domain.com',
  '@domain.com',
  'user@',
  'user name@domain.com',
  'user@@domain.com',
  'user@-domain.com',
  'user@domain-.com',
  '   ',
];

for (const badEmail of invalidEmails) {
  const err = validateEmail(badEmail, { required: false });
  assert.ok(err, `Email "${badEmail}" should be rejected`);
}

assert.strictEqual(validateEmail('', { required: true }), 'Email address is required.');
assert.strictEqual(validateEmail('', { required: false }), undefined);

const validEmails = [
  'billing@wayne.com',
  'john.doe+dispatch@sub.contractor-saas.co.uk',
  'tech_01@domain.io',
];
for (const goodEmail of validEmails) {
  assert.strictEqual(validateEmail(goodEmail, { required: true }), undefined, `Email "${goodEmail}" should pass`);
}
console.log('✓ Email validation passed');

// 3. Phone Number Validation
assert.strictEqual(validatePhone('', { required: true }), 'Phone number is required.');
assert.strictEqual(validatePhone('', { required: false }), undefined);

const invalidPhones = [
  { val: '555-CALL', reason: 'alphabetic characters' },
  { val: 'abc1234567', reason: 'alphabetic characters mixed with digits' },
  { val: '123456', reason: 'too few digits (6)' },
  { val: '123-45', reason: 'too few digits (5)' },
  { val: '1234567890123456', reason: 'too many digits (16)' },
  { val: '---()', reason: 'only formatting characters (0 digits)' },
  { val: '555+123-4567', reason: 'plus sign not at start' },
  { val: '555#0199', reason: 'unsupported symbol #' },
  { val: '   ', reason: 'whitespace-only' },
];

for (const { val, reason } of invalidPhones) {
  const err = validatePhone(val, { required: false });
  assert.ok(err, `Phone "${val}" (${reason}) should be rejected`);
}

const validPhones = [
  { raw: '555-0155', digits: '5550155' },
  { raw: '(555) 123-4567', digits: '5551234567' },
  { raw: '+1 (555) 234-5678', digits: '15552345678' },
  { raw: '+44 20 7946 0958', digits: '442079460958' },
  { raw: '555.019.9999', digits: '5550199999' },
];

for (const { raw, digits } of validPhones) {
  assert.strictEqual(validatePhone(raw, { required: true }), undefined, `Phone "${raw}" should be valid`);
  assert.strictEqual(normalizePhoneDigits(raw), digits);
}
console.log('✓ Phone normalization and validation passed');

// 4. Numeric Boundary Validation (pricing/estimates disallow <= 0; balance allows 0 but rejects < 0)
assert.strictEqual(
  validateNumericField('-10', { fieldLabel: 'Estimate', allowZero: false }),
  'Estimate cannot be negative.'
);
assert.strictEqual(
  validateNumericField('0', { fieldLabel: 'Estimate', allowZero: false }),
  'Estimate must be greater than 0.'
);
assert.strictEqual(
  validateNumericField('0.00', { fieldLabel: 'Estimate', allowZero: false }),
  'Estimate must be greater than 0.'
);
assert.strictEqual(
  validateNumericField('150.50', { fieldLabel: 'Estimate', allowZero: false }),
  undefined
);

// Explicit zero-allowance field (Outstanding Balance)
assert.strictEqual(
  validateNumericField('0.00', { fieldLabel: 'Outstanding balance', allowZero: true }),
  undefined,
  'Outstanding balance explicitly allows 0.00'
);
assert.strictEqual(
  validateNumericField('-0.01', { fieldLabel: 'Outstanding balance', allowZero: true }),
  'Outstanding balance cannot be negative.'
);

// NaN, Infinity, non-numeric string guards
for (const badNum of ['NaN', 'Infinity', '-Infinity', 'abc', '12px', '--5', '1e999', '10..2']) {
  const err = validateNumericField(badNum, { fieldLabel: 'Amount', allowZero: true });
  assert.ok(err, `Numeric input "${badNum}" should be rejected`);
}
assert.ok(validateNumericField(NaN, { fieldLabel: 'Amount', allowZero: true }));
assert.ok(validateNumericField(Infinity, { fieldLabel: 'Amount', allowZero: true }));
assert.ok(validateNumericField(-Infinity, { fieldLabel: 'Amount', allowZero: true }));
console.log('✓ Numeric boundary and NaN/Infinity guards passed');

// 5. Estimated Duration Validation
assert.strictEqual(validateEstimatedDuration(''), 'Estimated duration is required.');
assert.strictEqual(validateEstimatedDuration('0 hours'), 'Estimated duration must be greater than 0.');
assert.strictEqual(validateEstimatedDuration('0'), 'Estimated duration must be greater than 0.');
assert.strictEqual(validateEstimatedDuration('-2 hours'), 'Estimated duration cannot be negative.');
assert.strictEqual(validateEstimatedDuration('NaN'), 'Estimated duration must be a valid positive duration (e.g. "2 hours").');
assert.strictEqual(validateEstimatedDuration('Infinity'), 'Estimated duration must be a valid positive duration (e.g. "2 hours").');
assert.strictEqual(validateEstimatedDuration('2 hours'), undefined);
assert.strictEqual(validateEstimatedDuration('1 hour'), undefined);
assert.strictEqual(validateEstimatedDuration('Full Day'), undefined);
console.log('✓ Estimated duration validation passed');

// 6. GPS Coordinates & Zip Code Validation
assert.strictEqual(validateGpsCoordinates(''), undefined);
assert.strictEqual(validateGpsCoordinates('37.7749, -122.4194'), undefined);
assert.ok(validateGpsCoordinates('95, 10'));
assert.ok(validateGpsCoordinates('37.7749, 200'));
assert.ok(validateGpsCoordinates('NaN, -122.4194'));
assert.ok(validateGpsCoordinates('invalid'));

assert.strictEqual(validateZipCode(''), undefined);
assert.strictEqual(validateZipCode('07001'), undefined);
assert.strictEqual(validateZipCode('12345-6789'), undefined);
assert.ok(validateZipCode('12'));
assert.ok(validateZipCode('@@!!'));
console.log('✓ GPS and zip code validation passed');

console.log('--- ALL FORM VALIDATION UNIT TESTS PASSED SUCCESSFULLY ---');
