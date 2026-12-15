import assert from 'node:assert';
import {
  DEFAULT_CHECKLIST_STEPS,
  parseChecklistCache,
  mergeChecklistTemplateAndCache,
  resolveChecklistForJob,
} from '../checklistHelpers.ts';

console.log('--- Running Checklist Helpers Unit Tests ---');

// 1. Valid cache parsing & template merge
{
  const notes = JSON.stringify({
    checklist: [
      { id: 'step-a', text: 'Inspect panel', checked: false },
      { id: 'step-b', text: 'Test breaker', checked: false },
      { id: 'step-c', text: 'Seal enclosure', checked: false },
    ],
  });

  const storage = new Map<string, string>([
    [
      'checklist_job_job-1',
      JSON.stringify([
        { id: 'step-a', text: 'Old text', checked: true },
        { id: 'step-b', text: 'Old text 2', completed: false },
        { id: 'step-c', text: 'Old text 3', completed: true },
      ]),
    ],
  ]);

  const resolved = resolveChecklistForJob({
    jobId: 'job-1',
    notes,
    readStorage: (key) => storage.get(key) ?? null,
  });

  assert.deepStrictEqual(resolved, [
    { id: 'step-a', text: 'Inspect panel', checked: true },
    { id: 'step-b', text: 'Test breaker', checked: false },
    { id: 'step-c', text: 'Seal enclosure', checked: true },
  ]);
}
console.log('✓ Valid template & cache merge passed');

// 2. Corrupted JSON / malformed cache recovery
{
  assert.strictEqual(parseChecklistCache('{broken json'), null);
  assert.strictEqual(parseChecklistCache('{"not":"an-array"}'), null);
  assert.strictEqual(parseChecklistCache('[]'), null);
  assert.strictEqual(parseChecklistCache(null), null);

  // Filters out malformed entries while preserving valid ones
  const partial = parseChecklistCache(
    JSON.stringify([
      null,
      { id: '1', text: '   ' },
      { id: '2', text: 'Valid step\u200B', completed: true },
    ])
  );
  assert.deepStrictEqual(partial, [{ id: '2', text: 'Valid step', checked: true }]);

  // Corrupted cache with dispatcher template -> falls back to template
  const notes = `CHECKLIST:${JSON.stringify([
    { id: 't1', text: 'Step One', checked: false },
    { id: 't2', text: 'Step Two', checked: true },
  ])}`;
  const resolvedWithTemplate = resolveChecklistForJob({
    jobId: 'job-2',
    notes,
    readStorage: () => '{corrupted',
  });
  assert.strictEqual(resolvedWithTemplate.length, 2);
  assert.strictEqual(resolvedWithTemplate[0].text, 'Step One');
  assert.strictEqual(resolvedWithTemplate[0].checked, false);
  assert.strictEqual(resolvedWithTemplate[1].text, 'Step Two');
  assert.strictEqual(resolvedWithTemplate[1].checked, true);
}
console.log('✓ Corrupted JSON & malformed cache recovery passed');

// 3. Empty templates fallback to cache or DEFAULT_CHECKLIST_STEPS
{
  const mergedEmptyTemplate = mergeChecklistTemplateAndCache(null, [
    { id: 'c1', text: 'Cached step', checked: true },
  ]);
  assert.deepStrictEqual(mergedEmptyTemplate, [
    { id: 'c1', text: 'Cached step', checked: true },
  ]);

  const resolvedNoTemplateNoCache = resolveChecklistForJob({
    jobId: 'job-3',
    notes: '',
    secondaryNotes: null,
    readStorage: () => null,
  });
  assert.deepStrictEqual(resolvedNoTemplateNoCache, DEFAULT_CHECKLIST_STEPS);
}
console.log('✓ Empty template fallback passed');

console.log('--- ALL CHECKLIST HELPERS UNIT TESTS PASSED SUCCESSFULLY ---');
