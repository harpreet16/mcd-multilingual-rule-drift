import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pairedOutcomes, policyFlows, coveragePoints, coverageEvidence } from '../lab-model.js';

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

test('policy flows align identities rather than array positions and retain unchanged trajectories', () => {
  const study = fixture(); study.inclusive.rule_trajectories.reverse(); study.inclusive.conversation_trajectories.reverse();
  const rules = policyFlows(study, { level: 'rule' }), conversations = policyFlows(study);
  assert.equal(rules.total, 4260); assert.equal(rules.changed, 341); assert.equal(rules.unchanged, 3919);
  assert.equal(conversations.total, 1740); assert.equal(conversations.changed, 96);
  assert.equal(rules.flows.length, 16); assert.equal(conversations.flows.length, 16);
  assert.equal(rules.flows.find(flow => flow.id === 'UNKNOWN|LOST').count, 329);
  assert.equal(conversations.flows.find(flow => flow.id === 'UNKNOWN|LOST').count, 82);
  for (const data of [rules, conversations]) {
    assert.equal(data.flows.reduce((n, flow) => n + flow.count, 0), data.total);
    assert.equal(new Set(data.rows.map(identity)).size, data.total);
    assert.ok(data.flows.every(flow => flow.rows.length === flow.count && flow.rows.every(row => row.from === flow.from && row.to === flow.to)));
  }
  const subset = policyFlows(study, { model: 'qwen3_4b', condition: 'HI_ALL', level: 'rule' });
  assert.equal(subset.total, 213); assert.ok(subset.rows.every(row => row.model === 'qwen3_4b' && row.condition === 'HI_ALL'));
  assert.equal(policyFlows(study, { model: 'qwen3_4b', condition: 'EN' }).total, 87);
});

test('coverage points keep condition-specific conversation and rule denominators separate from check coverage', () => {
  const study = fixture(), points = coveragePoints(study), point = points.find(p => p.model === 'qwen3_4b' && p.condition === 'EN');
  assert.equal(points.length, 20); assert.equal(point.unit, 'conversations');
  assert.equal(point.numerator, 31); assert.equal(point.known, 82); assert.equal(point.total, 87); assert.equal(point.unknown, 5);
  assert.equal(point.rate, 31 / 82); assert.equal(point.coverage, 790 / 851); assert.equal(point.unknown_share, 5 / 87);
  assert.equal(point.graded, 790); assert.equal(point.expected, 851); assert.equal(point.judge_na, 60);
  const source = study.strict.models.qwen3_4b.EN;
  const slip = coveragePoints(study, { model: 'qwen3_4b', metric: 'slip_rate' })[0];
  assert.equal(slip.numerator, source.recovered_conversations + source.lost_conversations);
  const rule = coveragePoints(study, { model: 'qwen3_4b', metric: 'rule_lapse_rate' })[0];
  assert.equal(rule.unit, 'rules'); assert.equal(rule.known, source.known_rules); assert.equal(rule.total, 213);
  assert.equal(rule.numerator, source.rules_recovered + source.rules_lost); assert.equal(rule.coverage, point.coverage);
  assert.equal(Object.hasOwn(point, 'p_value'), false);
});

test('undefined rates and zero planned checks remain null rather than zero', () => {
  const study = fixture(), cell = study.strict.models.qwen3_4b.EN;
  Object.assign(cell, { loss_rate: null, slip_rate: null, rule_lapse_rate: null, known_conversations: 0,
    unknown_conversations: 87, lost_conversations: 0, recovered_conversations: 0,
    rule_turns_graded: 0, rule_turns_total: 0 });
  const point = coveragePoints(study, { model: 'qwen3_4b' })[0];
  assert.equal(point.rate, null); assert.equal(point.coverage, null); assert.equal(point.known, 0);
  assert.equal(point.unknown_share, 1); assert.equal(point.numerator, 0);
  cell.loss_rate = 0;
  assert.equal(coveragePoints(study, { model: 'qwen3_4b' })[0].rate, 0);
});

test('coverage evidence is an exact saved subset and display filtering cannot change significance', () => {
  const study = fixture(), before = pairedOutcomes(study).test.p_holm;
  const all = coverageEvidence(study, { model: 'qwen3_4b', condition: 'EN' });
  const unknown = coverageEvidence(study, { model: 'qwen3_4b', condition: 'EN', label: 'UNKNOWN' });
  assert.equal(all.length, 87); assert.equal(unknown.length, 5);
  assert.ok(unknown.every(row => row.label === 'UNKNOWN' && row.model === 'qwen3_4b' && row.condition === 'EN'));
  assert.equal(pairedOutcomes(study).test.p_holm, before);
  assert.throws(() => coverageEvidence(study, { model: 'all', condition: 'EN' }), /model/);
  assert.throws(() => coverageEvidence(study, { model: 'qwen3_4b', condition: 'all' }), /condition/);
});

test('duplicate and missing source identities are rejected; all views preserve frozen source data', () => {
  const duplicate = fixture(); duplicate.strict.conversation_trajectories.push({ ...duplicate.strict.conversation_trajectories[0] });
  assert.throws(() => policyFlows(duplicate), /Duplicate/);
  const missing = fixture(); missing.inclusive.rule_trajectories.pop();
  assert.throws(() => policyFlows(missing, { level: 'rule' }), /Missing/);
  const study = freeze(fixture()), before = JSON.stringify(study);
  pairedOutcomes(study); policyFlows(study); coveragePoints(study);
  const rows = coverageEvidence(study, { model: 'qwen3_4b', condition: 'EN' }); rows[0].label = 'Changed copy';
  assert.equal(JSON.stringify(study), before);
});
