import assert from 'node:assert';
import { formatJobNumber } from '../formatters.ts';

console.log('--- Running Formatters Unit Tests ---');

// 1. Persisted jobNumber priority
assert.strictEqual(
  formatJobNumber({ id: 'job-123', serviceRequestId: 'sr-456', jobNumber: 'J-PERSIST-001' }),
  'J-PERSIST-001'
);
assert.strictEqual(
  formatJobNumber({ id: 'job-123', job_number: '  J-SNAKE-002  ' }),
  'J-SNAKE-002'
);

// Persisted jobNumber on matching scheduledJobs entry overrides legacy hash
const scheduledJobs = [
  { id: 'job-101', serviceRequestId: 'sr-101', jobNumber: 'J-MATCH-101' },
  { id: 'job-102', serviceRequestId: 'sr-102', job_number: 'J-MATCH-102' },
];
assert.strictEqual(formatJobNumber('job-101', scheduledJobs), 'J-MATCH-101');
assert.strictEqual(formatJobNumber('sr-102', scheduledJobs), 'J-MATCH-102');
assert.strictEqual(
  formatJobNumber({ id: 'job-999', serviceRequestId: 'sr-101' }, scheduledJobs),
  'J-MATCH-101'
);
console.log('✓ Persisted jobNumber priority passed');

// 2. Legacy fallback hash determinism
const legacyA1 = formatJobNumber('sr-legacy-abc-123');
const legacyA2 = formatJobNumber('  sr-legacy-abc-123  ');
assert.strictEqual(legacyA1, legacyA2);
assert.match(legacyA1, /^J[1-9]\d{3}$/);
console.log('✓ Legacy fallback hash determinism passed');

// 3. Signed 32-bit edge cases (negative intermediate hashes / high-bit overflow)
const edgeInputs = [
  'zzzzzzzzzzzz',
  'negative-hash-candidate-1',
  'negative-hash-candidate-2',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  '00000000-0000-0000-0000-000000000000',
  '\uFFFF\uFFFF\uFFFF\uFFFF',
];
for (const input of edgeInputs) {
  const formatted = formatJobNumber(input);
  assert.match(
    formatted,
    /^J[1-9]\d{3}$/,
    `Expected unsigned 4-digit code J1000-J9999 for "${input}", got "${formatted}"`
  );
}
console.log('✓ Signed 32-bit edge cases passed');

// 4. Empty / null / undefined inputs
assert.strictEqual(formatJobNumber(undefined), 'J0000');
assert.strictEqual(formatJobNumber(null), 'J0000');
assert.strictEqual(formatJobNumber(''), 'J0000');
assert.strictEqual(formatJobNumber('   '), 'J0000');
assert.strictEqual(formatJobNumber({}), 'J0000');
console.log('✓ Empty/null/undefined inputs passed');

console.log('--- ALL FORMATTERS UNIT TESTS PASSED SUCCESSFULLY ---');
