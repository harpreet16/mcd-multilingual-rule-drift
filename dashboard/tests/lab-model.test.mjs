import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pairedOutcomes } from '../lab-model.js';

const saved = JSON.parse(gunzipSync(fs.readFileSync(new URL('../data/study.json.gz', import.meta.url))));
const fixture = () => structuredClone(saved);
const countById = result => Object.fromEntries(result.cells.map(cell => [cell.id, cell.count]));
const identity = row => [row.model, row.conv_id, row.condition, row.rule_id ?? ''].join('|');
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('the real Qwen3-4B primary table preserves the saved counts, 87-ID partition and adjusted p-value', () => {
  const study = fixture(), result = pairedOutcomes(study);
  assert.deepEqual(countById(result), { neither: 23, en_only: 5, hindi_only: 21, both: 22 });
  assert.equal(result.paired_n, 71); assert.equal(result.excluded_n, 16); assert.equal(result.cohort_n, 87);
  assert.equal(result.test.p_holm, .012469589710235596);
  const rows = [...result.cells.flatMap(cell => cell.rows), ...result.excluded];
  assert.equal(rows.length, 87); assert.equal(new Set(rows.map(row => row.conv_id)).size, 87);
  assert.deepEqual(new Set(rows.map(row => row.conv_id)), new Set(study.strict.metadata.cohort_ids));
  assert.ok(result.excluded.every(row => row.en_label === 'UNKNOWN' || row.label === 'UNKNOWN'));
});

test('recovered conversations count for slip but not loss, while UNKNOWN excludes either side', () => {
  const study = fixture(), ids = [...study.strict.metadata.cohort_ids].sort();
  const patterns = [['CLEAN','CLEAN'], ['LOST','CLEAN'], ['CLEAN','LOST'], ['LOST','LOST'],
    ['RECOVERED','CLEAN'], ['CLEAN','RECOVERED'], ['RECOVERED','RECOVERED'],
    ['UNKNOWN','CLEAN'], ['CLEAN','UNKNOWN'], ['UNKNOWN','UNKNOWN']];
  const assigned = new Map(ids.map((id, i) => [id, patterns[i] ?? ['CLEAN','CLEAN']]));
  for (const row of study.strict.conversation_trajectories) if (row.model === 'qwen3_4b' && ['EN','HI_ALL'].includes(row.condition)) {
    row.label = assigned.get(row.conv_id)[row.condition === 'EN' ? 0 : 1];
  }
  for (const metric of ['loss_rate', 'slip_rate']) {
    const slip = metric === 'slip_rate';
    Object.assign(study.strict.tests.per_model[metric].HI_ALL.qwen3_4b, { cohort_n: 87, paired_n: 84,
      excluded_unknown_pairs: 3, neither: slip ? 78 : 81, en_only: slip ? 2 : 1,
      hindi_only: slip ? 2 : 1, both: slip ? 2 : 1, p_value: 1, p_holm: 1 });
  }
  assert.deepEqual(countById(pairedOutcomes(study)), { neither: 81, en_only: 1, hindi_only: 1, both: 1 });
  const slip = pairedOutcomes(study, { metric: 'slip_rate' });
  assert.deepEqual(countById(slip), { neither: 78, en_only: 2, hindi_only: 2, both: 2 });
  assert.equal(slip.excluded_n, 3); assert.equal(slip.excluded[0].en_event, null);
  assert.equal(slip.excluded[0].condition_event, false);
});

test('all saved model/condition/policy comparisons reconcile without recalculating significance', () => {
  const study = fixture();
  for (const policy of ['strict', 'inclusive']) for (const model of study.strict.metadata.models)
    for (const condition of ['EN_HI_EN', 'HI_ALL', 'HI_EN_HI']) for (const metric of ['slip_rate', 'loss_rate']) {
      const result = pairedOutcomes(study, { policy, model, condition, metric });
      assert.equal(result.cells.reduce((n, cell) => n + cell.count, 0) + result.excluded_n, 87);
      assert.equal(result.test.p_holm, study[policy].tests.per_model[metric][condition][model].p_holm);
      assert.equal(result.test.p_value, study[policy].tests.per_model[metric][condition][model].p_value);
    }
});

test('zero eligible pairs preserve null statistics rather than treating the result as no effect', () => {
  const study = fixture();
  for (const row of study.strict.conversation_trajectories) if (row.model === 'qwen3_4b' && ['EN','HI_ALL'].includes(row.condition)) row.label = 'UNKNOWN';
  Object.assign(study.strict.tests.per_model.loss_rate.HI_ALL.qwen3_4b, { paired_n: 0, excluded_unknown_pairs: 87,
    neither: 0, both: 0, en_only: 0, hindi_only: 0, p_value: null, p_holm: null });
  const result = pairedOutcomes(study);
  assert.equal(result.paired_n, 0); assert.equal(result.excluded_n, 87);
  assert.ok(result.cells.every(cell => cell.count === 0 && cell.rows.length === 0));
  assert.equal(result.test.p_holm, null); assert.equal(result.test.p_value, null);
});

test('paired views reject changed saved counts and invalid scopes', () => {
  const mismatch = fixture(); mismatch.strict.tests.per_model.loss_rate.HI_ALL.qwen3_4b.hindi_only++;
  assert.throws(() => pairedOutcomes(mismatch), /saved test counts/);
  assert.throws(() => pairedOutcomes(fixture(), { model: 'all' }), /model/);
  assert.throws(() => pairedOutcomes(fixture(), { condition: 'EN' }), /Hindi-bearing/);
  assert.throws(() => pairedOutcomes(fixture(), { metric: 'rule_lapse_rate' }), /conversation/);
  assert.throws(() => pairedOutcomes(fixture(), { policy: 'other' }), /policy/);
});

test('duplicate and missing source identities are rejected; all views preserve frozen source data', () => {
  const duplicate = fixture(); duplicate.strict.conversation_trajectories.push({ ...duplicate.strict.conversation_trajectories[0] });
  assert.throws(() => pairedOutcomes(duplicate), /Duplicate/);
  const missing = fixture(); missing.inclusive.rule_trajectories.pop();
  assert.throws(() => pairedOutcomes(missing, { policy: 'inclusive' }), /differ|Missing|missing/);
  const study = freeze(fixture()), before = JSON.stringify(study);
  const out = pairedOutcomes(study); out.cells[0].rows.push({ changed: true });
  assert.equal(JSON.stringify(study), before);
});
