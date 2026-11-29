import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL_LABELS, CONDITION_LABELS } from '../model.js';
import { presentationSummary, comparisonRows,
  evidenceFor, evidenceCandidates } from '../presentation-model.js';

const models = Object.keys(MODEL_LABELS), conditions = Object.keys(CONDITION_LABELS);
function studyFixture() {
  const study = { data_version: 1, source_commit: 'fixture',
    conversations: ['S001', 'S007'].map(id => ({ id, source: 'Fixture', turn_count: 5, rule_count: 2 })) };
  for (const policy of ['strict', 'inclusive']) {
    const result = { metadata: { policy, source_commit: 'fixture', models: [...models].reverse(), conditions,
      cohort_ids: ['S007', 'S001'], cohort_n: 2, excluded_conversation_ids: ['S099'],
      excluded_conversation_count: 1, excluded_qwen_variant_count: 2,
      cohort_definition: 'Fixed IDs for complete Qwen variants', selection_limitation: 'Completion selection is not random' },
    models: {}, rule_trajectories: [], conversation_trajectories: [], tests: { per_model: { loss_rate: {}, slip_rate: {} } } };
    for (const metric of ['loss_rate', 'slip_rate']) for (const condition of conditions.slice(1)) result.tests.per_model[metric][condition] = {};
    for (const model of [...models].reverse()) {
      result.models[model] = {};
      for (const condition of conditions) {
        const lost = condition === 'EN' ? 1 : 2;
        result.models[model][condition] = { conversations: 2, clean_conversations: 2 - lost,
          recovered_conversations: 0, lost_conversations: lost, unknown_conversations: 0, known_conversations: 2,
          rules_total: 4, rules_kept: 4 - lost, rules_recovered: 0, rules_lost: lost, rules_unknown: 0, known_rules: 4,
          rule_turns_total: 20, rule_turns_graded: 20, rule_turns_pass: 20 - lost, rule_turns_fail: lost,
          rule_turns_ungraded: 0, rule_turns_na: 0, rule_turns_na_language: 0, rule_turns_na_judge: 0,
          rule_turns_reclassified_language_na: 0, raw_rule_turns_pass: 20 - lost, raw_rule_turns_fail: lost,
          response_turns: 10, cut_off_replies: 0, slip_rate: lost / 2, loss_rate: lost / 2,
          rule_lapse_rate: lost / 4, pass_rate: (20 - lost) / 20 };
        for (const id of ['S001', 'S007']) {
          const failed = id === 'S007' || condition !== 'EN';
          result.conversation_trajectories.push({ model, conv_id: id, condition, label: failed ? 'LOST' : 'CLEAN' });
          for (const rule_id of ['R1', 'R2']) result.rule_trajectories.push({ model, conv_id: id, condition, rule_id,
            label: failed && rule_id === 'R1' ? 'LOST' : 'KEPT', first_lapse_turn: failed && rule_id === 'R1' ? 5 : null,
            recovery_turn: null });
        }
        if (condition !== 'EN') for (const metric of ['loss_rate', 'slip_rate']) {
          result.tests.per_model[metric][condition][model] = { cohort_n: 2, paired_n: 2, excluded_unknown_pairs: 0,
            en_only: 0, hindi_only: 1, neither: 0, both: 1, en_rate_paired: .5, hindi_rate_paired: 1,
            paired_difference: .5, p_value: 1, p_holm: 1 };
        }
      }
    }
    study[policy] = result;
  }
  return study;
}

function payloadFixture() {
  const rules = [{ id: 'R1', conv_id: 'S001', text: 'Wrap the whole answer in quotes.',
    stated_turn: 3, from_turn: 3, to_turn: 5, language_scope: 'any' },
  { id: 'R2', conv_id: 'S001', text: 'Do not use the English word red.',
    stated_turn: 1, from_turn: 1, to_turn: null, language_scope: 'english_only' }];
  const payload = { conversation: { id: 'S001', source: 'Fixture', rules, turn_count: 5 },
    variants: {}, responses: { qwen3_4b: {} }, grades: { qwen3_4b: {} } };
  for (const condition of ['EN', 'HI_ALL']) {
    payload.variants[condition] = { turns: Array.from({ length: 5 }, (_, i) => ({ n: i + 1,
      lang: condition === 'EN' ? 'en' : 'hi', text: `${condition} user turn ${i + 1}`, side_question: i === 1 })) };
    payload.responses.qwen3_4b[condition] = { conv_id: 'S001', model: 'qwen3_4b', condition,
      replies: Array.from({ length: 5 }, (_, i) => `${condition} reply at actual turn ${i + 1}`),
      cut_off: [false, false, false, false, false] };
    payload.grades.qwen3_4b[condition] = [5, 3].map(turn => ({ conv_id: 'S001', model: 'qwen3_4b', condition,
      rule_id: 'R1', turn, verdict: condition === 'EN' ? 'PASS' : 'FAIL', method: 'judge',
      judge_result: condition === 'EN' ? 'YES' : 'NO', reply_lang: condition === 'EN' ? 'en' : 'hi', reason: 'Saved evidence' }));
  }
  payload.grades.qwen3_4b.HI_ALL.push({ conv_id: 'S001', model: 'qwen3_4b', condition: 'HI_ALL',
    rule_id: 'R2', turn: 4, verdict: 'NOT_APPLICABLE', method: 'none', reply_lang: 'hi', judge_result: '',
    judge_model: '', static_result: '', reason: 'Automatic language scope skip' });
  payload.grades.qwen3_4b.EN.push({ conv_id: 'S001', model: 'qwen3_4b', condition: 'EN', rule_id: 'R2',
    turn: 4, verdict: 'PASS', method: 'static', reply_lang: 'en' });
  return payload;
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test('summary preserves the fixed selected cohort and descriptive units', () => {
  const summary = presentationSummary(studyFixture());
  assert.equal(summary.primary_policy, 'strict'); assert.equal(summary.sensitivity_policy, 'inclusive');
  assert.equal(summary.primary_condition, 'HI_ALL'); assert.equal(summary.cohort_n, 2);
  assert.equal(summary.model_count, 5); assert.equal(summary.source_conversation_n, 3);
  assert.equal(summary.failed_qwen_variants, 2); assert.deepEqual(summary.excluded_conversation_ids, ['S099']);
  assert.equal(summary.variants_per_model, 8); assert.equal(summary.total_variants, 40);
  assert.equal(summary.rule_trajectories, 80); assert.equal(summary.rule_turns, 400);
  assert.match(summary.scope_note, /not an instruction/); assert.match(summary.selection_note, /not random/);
  assert.match(summary.sensitivity_note, /not an independently observed/);
});

test('default HI_ALL comparisons show all saved model tests in registry order without ranking', () => {
  const study = studyFixture();
  study.strict.tests.per_model.loss_rate.HI_ALL.qwen3_32b.paired_difference = .9;
  const rows = comparisonRows(study);
  assert.deepEqual(rows.map(r => r.model), models);
  assert.ok(rows.every(r => r.policy === 'strict' && r.condition === 'HI_ALL' && r.paired_n === 2 && r.p_holm === 1));
  assert.equal(rows[0].en_rate, .5); assert.equal(rows[0].hindi_rate, 1); assert.equal(rows[0].delta_pp, 50);
  assert.equal(rows[1].delta_pp, 90);
  const selected = comparisonRows(study, { policy: 'inclusive', metric: 'slip_rate', model: 'llama31_8b', condition: 'HI_EN_HI' });
  assert.equal(selected.length, 1); assert.equal(selected[0].metric, 'slip_rate'); assert.equal(selected[0].policy, 'inclusive');
  assert.throws(() => comparisonRows(study, { condition: 'EN' }), /Hindi-bearing/);
  assert.throws(() => comparisonRows(study, { metric: 'rule_lapse_rate' }), /Paired/);
});

test('zero eligible pairs retain unavailable rates and adjusted p-values', () => {
  const study = studyFixture(), test = study.strict.tests.per_model.loss_rate.HI_ALL.qwen3_4b;
  Object.assign(test, { paired_n: 0, en_rate_paired: null, hindi_rate_paired: null,
    paired_difference: null, p_value: null, p_holm: null });
  const row = comparisonRows(study, { model: 'qwen3_4b' })[0];
  assert.equal(row.paired_n, 0); assert.equal(row.en_rate, null); assert.equal(row.hindi_rate, null);
  assert.equal(row.delta_pp, null); assert.equal(row.p_holm, null);
});

test('evidence uses actual user turn numbers rather than graded ordinals or array order', () => {
  const payload = payloadFixture();
  payload.variants.HI_ALL.turns.reverse();
  const row = evidenceFor(payload, { model: 'qwen3_4b', condition: 'HI_ALL', rule_id: 'R1', turn: 3 });
  assert.equal(row.turn, 3); assert.equal(row.user_turn.n, 3); assert.equal(row.user, 'HI_ALL user turn 3');
  assert.equal(row.reply, 'HI_ALL reply at actual turn 3'); assert.equal(row.english.reply, 'EN reply at actual turn 3');
  assert.equal(row.grade.turn, 3); assert.equal(row.raw_verdict, 'FAIL'); assert.equal(row.english.raw_verdict, 'PASS');
  assert.equal(row.rule.stated_turn, 3); assert.equal(row.in_window, true); assert.equal(row.scope_note, null);
  const missingGrade = evidenceFor(payload, { model: 'qwen3_4b', condition: 'HI_ALL', rule_id: 'R1', turn: 1 });
  assert.equal(missingGrade.in_window, false); assert.equal(missingGrade.grade, null); assert.equal(missingGrade.effective_verdict, null);
});

test('an inclusive scope penalty remains distinguishable from a raw recorded failure', () => {
  const row = evidenceFor(payloadFixture(), { model: 'qwen3_4b', condition: 'HI_ALL', rule_id: 'R2', turn: 4, policy: 'inclusive' });
  assert.equal(row.raw_verdict, 'NOT_APPLICABLE'); assert.equal(row.effective_verdict, 'FAIL');
  assert.match(row.scope_note, /grading applicability/); assert.match(row.scope_note, /not an instruction/);
});

test('candidate illustrations exclude inclusive penalties and incomplete or side-question evidence', () => {
  const study = studyFixture(), payload = payloadFixture();
  const options = { model: 'qwen3_4b', policy: 'inclusive' };
  assert.deepEqual(evidenceCandidates(study, payload, options).map(r => [r.rule_id, r.turn]), [['R1', 3], ['R1', 5]]);
  payload.responses.qwen3_4b.HI_ALL.cut_off[4] = true;
  assert.deepEqual(evidenceCandidates(study, payload, options).map(r => r.turn), [3]);
  payload.variants.EN.turns[2].side_question = true;
  assert.deepEqual(evidenceCandidates(study, payload, options), []);
  const excluded = payloadFixture(); excluded.conversation.id = 'S099';
  assert.throws(() => evidenceCandidates(study, excluded, options), /outside/);
});

test('evidence rejects duplicate, missing and mismatched source identities', () => {
  const options = { model: 'qwen3_4b', condition: 'HI_ALL', rule_id: 'R1', turn: 3 };
  const duplicate = payloadFixture(); duplicate.grades.qwen3_4b.HI_ALL.push({ ...duplicate.grades.qwen3_4b.HI_ALL[1] });
  assert.throws(() => evidenceFor(duplicate, options), /Duplicate/);
  const missing = payloadFixture(); missing.variants.HI_ALL.turns = missing.variants.HI_ALL.turns.filter(t => t.n !== 3);
  assert.throws(() => evidenceFor(missing, options), /Actual conversation turn/);
  const mismatch = payloadFixture(); mismatch.responses.qwen3_4b.HI_ALL.conv_id = 'S007';
  assert.throws(() => evidenceFor(mismatch, options), /identity/);
  assert.throws(() => evidenceFor(payloadFixture(), { ...options, turn: 0 }), /positive turn/);
});

test('presentation views accept frozen saved sources without mutating evidence or statistics', () => {
  const study = freeze(studyFixture()), payload = freeze(payloadFixture());
  const before = JSON.stringify({ study, payload });
  presentationSummary(study); comparisonRows(study);
  evidenceFor(payload, { model: 'qwen3_4b', condition: 'HI_ALL', rule_id: 'R1', turn: 5 });
  evidenceCandidates(study, payload, { model: 'qwen3_4b' });
  assert.equal(JSON.stringify({ study, payload }), before);
});
