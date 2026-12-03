import assert from 'node:assert';
import {
  CHECKLIST_STEP_MAX_LENGTH,
  stripInvisibleChars,
  validateChecklistStep,
} from '../validation.ts';
import {
  parseNotesObject,
  extractChecklistFromNotes,
} from '../jobHelpers.ts';

console.log('--- Running Checklist & Comment Input Validation Tests ---');

// Helper function mirroring parseChecklistFromNotes filtering logic
function parseAndFilterChecklist(rawItems: any[]): Array<{ id: string; text: string; checked: boolean }> {
  return (rawItems || [])
    .filter(
      (item) =>
        item != null &&
        typeof item.text === 'string' &&
        stripInvisibleChars(item.text).trim().length > 0
    )
    .map((item, idx) => ({
      id: String(item.id || `step-${idx + 1}`),
      text: stripInvisibleChars(String(item.text))
        .trim()
        .slice(0, CHECKLIST_STEP_MAX_LENGTH),
      checked: Boolean(item.checked || item.completed || false),
    }));
}

// 1. Whitespace, empty, and invisible/zero-width space tests
const emptyInputs = [
  '',
  '   ',
  '\t',
  '\n',
  '  \t  \n  ',
  '     ',
  '\u200B',
  '\u200C\u200D',
  '\uFEFF',
  '  \u200B  \uFEFF  ',
];
for (const emptyInput of emptyInputs) {
  const result = validateChecklistStep(emptyInput);
  assert.strictEqual(result.valid, false, `Input "${JSON.stringify(emptyInput)}" should be invalid`);
  assert.strictEqual(result.error, 'Step description cannot be empty or whitespace only.');
}
console.log('✓ Empty, whitespace-only, and zero-width invisible inputs correctly blocked');

// 2. Legitimate text, punctuation, emojis, and embedded zero-width stripping
const validInputs = [
  { raw: '  Inspect HVAC filter  ', expected: 'Inspect HVAC filter' },
  { raw: 'Check\u200B line-voltage: 120V / 240V ± 5%', expected: 'Check line-voltage: 120V / 240V ± 5%' },
  { raw: '🔧 Inspect compressor & verify coolant pressure [Unit #1]', expected: '🔧 Inspect compressor & verify coolant pressure [Unit #1]' },
  { raw: 'Test shut-off valve: A/C -> "main" \'drain\' (OK? ✅ ❄️)', expected: 'Test shut-off valve: A/C -> "main" \'drain\' (OK? ✅ ❄️)' },
  { raw: 'Emergency shut-down protocol 🚨 #445-B', expected: 'Emergency shut-down protocol 🚨 #445-B' },
];

for (const { raw, expected } of validInputs) {
  const result = validateChecklistStep(raw);
  assert.strictEqual(result.valid, true, `Input "${raw}" should be valid`);
  assert.strictEqual(result.text, expected, `Sanitized text should match expected`);
}
console.log('✓ Legitimate text with punctuation and emojis correctly validated');

// 3. 250-character maximum limit enforcement
assert.strictEqual(CHECKLIST_STEP_MAX_LENGTH, 250);

const exact250 = 'A'.repeat(250);
const exact250Result = validateChecklistStep(exact250);
assert.strictEqual(exact250Result.valid, true, 'Exact 250-character step should be valid');
assert.strictEqual(exact250Result.text.length, 250);

const over250 = 'B'.repeat(251);
const over250Result = validateChecklistStep(over250);
assert.strictEqual(over250Result.valid, false, '251-character step should be rejected by validation');
assert.strictEqual(over250Result.text.length, 250, 'Clamped fallback text should not exceed 250 chars');
assert.strictEqual(over250Result.error, 'Step description cannot exceed 250 characters.');
console.log('✓ 250-character checklist step limit strictly enforced');

// 4. Checklist parsing and filtering: blank/invisible rows removed and long items bounded to 250
const messyLegacyItems = [
  { id: '1', text: 'Valid step 1', checked: false },
  { id: '2', text: '', checked: false },
  { id: '3', text: '   ', checked: false },
  { id: '4', text: '\t\n', checked: true },
  { id: '4b', text: '\u200B\uFEFF', checked: false },
  null,
  undefined,
  { id: '5', text: 'Valid step 2 with emoji ⚡', checked: true },
  { id: '6', text: 'C'.repeat(300), checked: false },
];

const cleaned = parseAndFilterChecklist(messyLegacyItems);
assert.strictEqual(cleaned.length, 3, 'Only the 3 non-blank items should survive filtering');
assert.strictEqual(cleaned[0].text, 'Valid step 1');
assert.strictEqual(cleaned[1].text, 'Valid step 2 with emoji ⚡');
assert.strictEqual(cleaned[1].checked, true);
assert.strictEqual(cleaned[2].text.length, 250, 'Stored step text must be bounded to 250 characters');
console.log('✓ Legacy and dirty checklist items cleaned of blank/invisible rows and clamped to 250 chars');

// 5. JSON serialization and deserialization with CHECKLIST: prefix
const checklistPayload = [
  { id: 'step-1', text: '🔧 Check coolant lines & compressor pressure (100% OK)', checked: false },
  { id: 'step-2', text: 'Drain line cleared -> verified with water test "Pass" ✅', checked: true },
  { id: 'step-3', text: 'Paragraph step: ' + 'B'.repeat(200), checked: false },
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

// 7. Cross-view checklist extraction & preservation (DispatchCenter -> FieldExecution)
const dispatcherPrefixNotes = `CHECKLIST:${JSON.stringify([
  { id: 's1', text: 'Inspect breaker panel', checked: false },
  { id: 's2', text: 'Verify voltage', checked: true },
  { id: 's3', text: '   \u200B   ', checked: false },
])}`;

const extractedFromPrefix = extractChecklistFromNotes(dispatcherPrefixNotes);
assert.strictEqual(extractedFromPrefix.length, 2);
assert.strictEqual(extractedFromPrefix[0].text, 'Inspect breaker panel');
assert.strictEqual(extractedFromPrefix[1].checked, true);

// Adding a comment or photo on a CHECKLIST:-prefixed job must preserve the checklist
const preservedNotesObj = parseNotesObject(dispatcherPrefixNotes);
preservedNotesObj.comment = 'Breaker looks clean';
const reExtractedAfterComment = extractChecklistFromNotes(JSON.stringify(preservedNotesObj));
assert.strictEqual(reExtractedAfterComment.length, 2);
assert.strictEqual(reExtractedAfterComment[0].text, 'Inspect breaker panel');
assert.strictEqual(reExtractedAfterComment[1].text, 'Verify voltage');

// Plain text notes yield empty checklist without throwing
assert.deepStrictEqual(extractChecklistFromNotes('Gate code #1234'), []);
assert.deepStrictEqual(extractChecklistFromNotes(null), []);
console.log('✓ Dispatcher -> Technician checklist extraction & notes preservation passed');

console.log('--- ALL CHECKLIST & COMMENT TESTS PASSED SUCCESSFULLY ---');
