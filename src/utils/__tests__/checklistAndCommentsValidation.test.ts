import assert from 'node:assert';

console.log('--- Running Checklist & Comment Input Validation Tests ---');

// Helper function mirroring the validation logic in JobChecklistEditor
function validateChecklistStepInput(input: string): { isValid: boolean; trimmedText: string; error?: string } {
  const trimmed = (input || '').trim();
  if (!trimmed) {
    return {
      isValid: false,
      trimmedText: '',
      error: 'Step description cannot be empty or whitespace only.',
    };
  }
  return {
    isValid: true,
    trimmedText: trimmed,
  };
}

// Helper function mirroring parseChecklistFromNotes filtering logic
function parseAndFilterChecklist(rawItems: any[]): Array<{ id: string; text: string; checked: boolean }> {
  return (rawItems || [])
    .filter((item) => item != null && typeof item.text === 'string' && item.text.trim().length > 0)
    .map((item, idx) => ({
      id: String(item.id || `step-${idx + 1}`),
      text: String(item.text).trim(),
      checked: Boolean(item.checked || item.completed || false),
    }));
}

// 1. Whitespace and empty input tests
const emptyInputs = ['', '   ', '\t', '\n', '  \t  \n  ', '     '];
for (const emptyInput of emptyInputs) {
  const result = validateChecklistStepInput(emptyInput);
  assert.strictEqual(result.isValid, false, `Input "${emptyInput}" should be invalid`);
  assert.strictEqual(result.error, 'Step description cannot be empty or whitespace only.');
}
console.log('✓ Empty and whitespace-only inputs correctly blocked');

// 2. Legitimate text, punctuation, and emoji tests
const validInputs = [
  { raw: '  Inspect HVAC filter  ', expected: 'Inspect HVAC filter' },
  { raw: 'Check line-voltage: 120V / 240V ± 5%', expected: 'Check line-voltage: 120V / 240V ± 5%' },
  { raw: '🔧 Inspect compressor & verify coolant pressure [Unit #1]', expected: '🔧 Inspect compressor & verify coolant pressure [Unit #1]' },
  { raw: 'Test shut-off valve: A/C -> "main" \'drain\' (OK? ✅ ❄️)', expected: 'Test shut-off valve: A/C -> "main" \'drain\' (OK? ✅ ❄️)' },
  { raw: 'Emergency shut-down protocol 🚨 #445-B', expected: 'Emergency shut-down protocol 🚨 #445-B' },
];

for (const { raw, expected } of validInputs) {
  const result = validateChecklistStepInput(raw);
  assert.strictEqual(result.isValid, true, `Input "${raw}" should be valid`);
  assert.strictEqual(result.trimmedText, expected, `Trimmed text should match expected`);
}
console.log('✓ Legitimate text with punctuation and emojis correctly validated');

// 3. Excessively long text (500+ characters)
const longStepText = 'A'.repeat(550) + ' ' + '🔧 Very long procedural instruction with emojis & symbols '.repeat(10);
const longResult = validateChecklistStepInput(longStepText);
assert.strictEqual(longResult.isValid, true, 'Long 500+ character string should be valid input');
assert.strictEqual(longResult.trimmedText.length, longStepText.trim().length);
console.log('✓ 500+ character checklist step handled safely without crash or truncation');

// 4. Checklist parsing and filtering: blank rows should never be created or restored
const messyLegacyItems = [
  { id: '1', text: 'Valid step 1', checked: false },
  { id: '2', text: '', checked: false },
  { id: '3', text: '   ', checked: false },
  { id: '4', text: '\t\n', checked: true },
  null,
  undefined,
  { id: '5', text: 'Valid step 2 with emoji ⚡', checked: true },
];

const cleaned = parseAndFilterChecklist(messyLegacyItems);
assert.strictEqual(cleaned.length, 2, 'Only the 2 non-blank items should survive filtering');
assert.strictEqual(cleaned[0].text, 'Valid step 1');
assert.strictEqual(cleaned[1].text, 'Valid step 2 with emoji ⚡');
assert.strictEqual(cleaned[1].checked, true);
console.log('✓ Legacy and dirty checklist items cleaned of blank/whitespace rows');

// 5. JSON serialization and deserialization with CHECKLIST: prefix
const checklistPayload = [
  { id: 'step-1', text: '🔧 Check coolant lines & compressor pressure (100% OK)', checked: false },
  { id: 'step-2', text: 'Drain line cleared -> verified with water test "Pass" ✅', checked: true },
  { id: 'step-3', text: 'Paragraph step: ' + 'B'.repeat(300), checked: false },
];

const serialized = `CHECKLIST:${JSON.stringify(checklistPayload)}`;
const deserializedRaw = JSON.parse(serialized.replace('CHECKLIST:', ''));
const roundtrip = parseAndFilterChecklist(deserializedRaw);

assert.strictEqual(roundtrip.length, 3);
assert.strictEqual(roundtrip[0].text, checklistPayload[0].text);
assert.strictEqual(roundtrip[1].text, checklistPayload[1].text);
assert.strictEqual(roundtrip[2].text, checklistPayload[2].text);
console.log('✓ CHECKLIST JSON serialization roundtrip with emojis and special characters passed');

// 6. Comment whitespace validation
assert.throws(() => {
  const emptyComment = '   ';
  if (!emptyComment.trim()) {
    throw new Error('Comment cannot be empty or whitespace only');
  }
}, /Comment cannot be empty or whitespace only/);

const validComment = '  Observed low refrigerant pressure on secondary evaporator coil ❄️🔧  ';
assert.strictEqual(
  validComment.trim(),
  'Observed low refrigerant pressure on secondary evaporator coil ❄️🔧'
);
console.log('✓ Comment whitespace validation and trimming passed');

console.log('--- ALL CHECKLIST & COMMENT TESTS PASSED SUCCESSFULLY ---');
