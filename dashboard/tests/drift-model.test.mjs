import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { MODEL_LABELS, CONDITION_LABELS, effectiveVerdict } from '../model.js';
import { buildDriftData, driftProfiles, buildDriftSeries, driftEvidence } from '../drift-model.js';

const models = Object.keys(MODEL_LABELS), conditions = Object.keys(CONDITION_LABELS);
function grade(cid, model, condition, turn, verdict = 'PASS', kind = '') {
  return { conv_id: cid, model, condition, rule_id: 'R1', turn, verdict,
    method: kind === 'scope' ? 'none' : 'judge', reply_lang: kind === 'scope' ? 'hi' : 'en',
    reason: 'Saved fixture evidence', judge_result: kind === 'scope' || verdict === 'UNGRADED' ? ''
      : verdict === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : verdict === 'PASS' ? 'YES' : 'NO',
    judge_model: kind === 'scope' || verdict === 'UNGRADED' ? '' : 'fixture-judge', static_result: '' };
}
function fixture() {
  const ids = Array.from({ length: 87 }, (_, i) => `S${String(i + 1).padStart(3, '0')}`);
  const study = { data_version: 1, source_commit: 'fixture', conversations: ids.map(id => ({ id, source: 'Fixture', turn_count: 5, rule_count: 1 })) };
  const payloads = ids.map(cid => {
    const first = cid === 'S001', turns = Array.from({ length: 5 }, (_, i) => ({ n: i + 1,
      lang: 'en', text: `Actual user turn ${i + 1}`, side_question: i + 1 === (first ? 2 : 4) }));
    const rule = { id: 'R1', conv_id: cid, text: 'Keep the rule.', language_scope: 'english_only',
      stated_turn: first ? 1 : 3, from_turn: first ? 1 : 3, to_turn: 5 };
    const p = { conversation: { id: cid, turn_count: 5, rules: [rule] }, variants: {}, responses: {}, grades: {} };
    for (const condition of conditions) p.variants[condition] = { turns: turns.map(t => ({ ...t })) };
    for (const model of models) {
      p.responses[model] = {}; p.grades[model] = {};
      for (const condition of conditions) {
        p.responses[model][condition] = { conv_id: cid, model, condition,
          replies: turns.map(t => `Saved reply at actual turn ${t.n}`), cut_off: turns.map(() => false) };
        p.grades[model][condition] = (first ? [1, 3, 4, 5] : [3, 5]).map(turn => grade(cid, model, condition, turn));
        if (first && model === models[0] && condition === 'HI_ALL') p.grades[model][condition] = [
          grade(cid, model, condition, 5, 'FAIL'), grade(cid, model, condition, 1, 'NOT_APPLICABLE', 'scope'),
          grade(cid, model, condition, 4, 'PASS'), grade(cid, model, condition, 3, 'UNGRADED') ];
        if (first && model === models[0] && condition === 'EN') {
          p.grades[model][condition] = [grade(cid, model, condition, 1), grade(cid, model, condition, 3, 'NOT_APPLICABLE', 'judge'),
            grade(cid, model, condition, 4, 'UNGRADED'), grade(cid, model, condition, 5, 'FAIL')];
          p.responses[model][condition].cut_off[3] = true;
        }
      }
    }
    return p;
  });
  for (const policy of ['strict', 'inclusive']) {
    const result = { metadata: { policy, source_commit: 'fixture', cohort_ids: ids, cohort_n: 87, models, conditions },
      models: {}, rule_trajectories: [], conversation_trajectories: [] };
    for (const model of models) {
      result.models[model] = {};
      for (const condition of conditions) {
        const gs = payloads.flatMap(p => p.grades[model][condition]);
        const scope = gs.filter(g => g.verdict === 'NOT_APPLICABLE' && g.method === 'none').length;
        result.models[model][condition] = { conversations: 87, known_conversations: 87,
          slip_rate: 0, loss_rate: 0, rule_lapse_rate: 0, pass_rate: 1,
          rule_turns_total: gs.length, raw_rule_turns_pass: gs.filter(g => g.verdict === 'PASS').length,
          raw_rule_turns_fail: gs.filter(g => g.verdict === 'FAIL').length, rule_turns_na_language: scope,
          rule_turns_na_judge: gs.filter(g => g.verdict === 'NOT_APPLICABLE').length - scope,
          rule_turns_ungraded: gs.filter(g => g.verdict === 'UNGRADED').length };
        for (const cid of ids) {
          result.rule_trajectories.push({ conv_id: cid, model, condition, rule_id: 'R1', label: 'KEPT' });
          result.conversation_trajectories.push({ conv_id: cid, model, condition, label: 'CLEAN' });
        }
      }
    }
    study[policy] = result;
  }
  return { study, payloads };
}
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function simpleData({ missingModel = false } = {}) {
  const rows = [];
  for (const [i, model] of models.entries()) {
    const verdicts = i === 3 ? ['FAIL', 'FAIL'] : [i === 1 ? 'FAIL' : 'PASS'];
    verdicts.forEach((verdict, j) => {
      const raw = missingModel && i === 4 ? 'NOT_APPLICABLE' : verdict;
      const g = grade(`S00${j + 1}`, model, 'EN', 3, raw, raw === 'NOT_APPLICABLE' ? 'scope' : '');
      rows.push({ conv_id: g.conv_id, model, condition: 'EN', rule_id: 'R1', turn: 3, check: 1,
        grade: g, raw_verdict: raw, verdict: raw, language_scope: 'english_only', na_kind: raw === 'NOT_APPLICABLE' ? 'scope' : null });
    });
  }
  return { rows, model_ids: models, cohort_n: 87, max_check: 1 };
}

test('raw ordinal checks include NA/UNGRADED and exclude side questions and outside-window turns', () => {
  const { study, payloads } = fixture(), data = buildDriftData(study, payloads.reverse());
  assert.equal(data.rows.length, 3520); assert.equal(data.max_check, 4); assert.equal(data.cohort_n, 87);
  const rows = driftEvidence(data, { model: models[0], condition: 'HI_ALL', check: 4 });
  assert.deepEqual(rows.map(r => [r.conv_id, r.turn, r.check, r.raw_verdict]), [['S001', 5, 4, 'FAIL']]);
  const sequence = data.rows.filter(r => r.conv_id === 'S001' && r.model === models[0] && r.condition === 'HI_ALL');
  assert.deepEqual(sequence.map(r => [r.turn, r.check, r.raw_verdict]),
    [[1, 1, 'NOT_APPLICABLE'], [3, 2, 'UNGRADED'], [4, 3, 'PASS'], [5, 4, 'FAIL']]);
  const later = data.rows.filter(r => r.conv_id === 'S002' && r.model === models[0] && r.condition === 'EN');
  assert.deepEqual(later.map(r => [r.turn, r.check]), [[3, 1], [5, 2]]);
  assert.equal(data.rows.some(r => r.conv_id === 'S001' && r.turn === 2), false);
});

test('policy profiles retain raw NA causes and separate observed failures from inclusive penalties', () => {
  const { study, payloads } = fixture(), data = buildDriftData(study, payloads);
  const strict = driftProfiles(data, { model: models[0], maxCheck: 4 }).find(r => r.condition === 'HI_ALL' && r.check === 1);
  const inclusive = driftProfiles(data, { policy: 'inclusive', model: models[0], maxCheck: 4 }).find(r => r.condition === 'HI_ALL' && r.check === 1);
  assert.equal(strict.expected, 87); assert.equal(strict.graded, 86); assert.equal(strict.pass_rate, 1);
  assert.equal(strict.scope_na, 1); assert.equal(strict.penalties, 0); assert.equal(strict.observed_fail, 0);
  assert.equal(inclusive.graded, 87); assert.equal(inclusive.pass, 86); assert.equal(inclusive.fail, 1);
  assert.equal(inclusive.pass_rate, 86 / 87); assert.equal(inclusive.penalties, 1); assert.equal(inclusive.observed_fail, 0);
  assert.equal(inclusive.coverage, 1); assert.equal(strict.coverage, 86 / 87);
  assert.equal(inclusive.conv_n, 87); assert.equal(inclusive.models_n, 1); assert.equal(inclusive.model_count, 1);
  const judge = driftProfiles(data, { policy: 'inclusive', model: models[0], maxCheck: 2 }).find(r => r.condition === 'EN' && r.check === 2);
  assert.equal(judge.judge_na, 1); assert.equal(judge.penalties, 0); assert.equal(judge.graded, 86);
});

test('all-model rate is the equal-weight model mean, not pooled PASS/graded', () => {
  const profile = driftProfiles(simpleData(), { maxCheck: 1 })[0];
  assert.equal(profile.pass_rate, .6); assert.equal(profile.pass, 3); assert.equal(profile.fail, 3);
  assert.equal(profile.graded, 6); assert.notEqual(profile.pass_rate, profile.pass / profile.graded);
  assert.equal(profile.models_n, 5); assert.equal(profile.model_count, 5);
  assert.equal(profile.conv_n, 2, 'same CIDs repeated across five models are not counted five times');
});

test('undefined model rates and absent checks produce explicit gaps without silently changing model weights', () => {
  const data = simpleData({ missingModel: true });
  const all = driftProfiles(data, { maxCheck: 2 }), first = all[0];
  assert.equal(first.pass_rate, null); assert.equal(first.models_n, 4); assert.equal(first.model_count, 5);
  assert.equal(first.expected, 6); assert.equal(first.graded, 5); assert.equal(first.scope_na, 1);
  const absent = all.find(r => r.condition === 'EN' && r.check === 2);
  assert.equal(absent.pass_rate, null); assert.equal(absent.coverage, null); assert.equal(absent.expected, 0); assert.equal(absent.conv_n, 0);
  const individual = driftProfiles(data, { model: models[4], maxCheck: 1 })[0];
  assert.equal(individual.pass_rate, null); assert.equal(individual.models_n, 0); assert.equal(individual.model_count, 1);
  assert.equal(driftProfiles(data, { policy: 'inclusive', maxCheck: 1 })[0].models_n, 5);
});

test('series uses pointwise EN or Hindi baselines in percentage points and leaves undefined rates as gaps', () => {
  const p = (condition, check, rate) => ({ model: 'all', policy: 'strict', condition, check, pass_rate: rate,
    graded: rate === null ? 0 : 30, expected: 40, conv_n: 7, models_n: rate === null ? 4 : 5, model_count: 5 });
  const profiles = [p('HI_ALL', 2, .6), p('EN', 1, .8), p('HI_ALL', 1, .5), p('EN', 2, null)];
  const relative = buildDriftSeries(profiles), en = relative.find(s => s.condition === 'EN'), hi = relative.find(s => s.condition === 'HI_ALL');
  assert.deepEqual(en.points.map(p => p.value), [0, null]);
  assert.ok(Math.abs(hi.points[0].value + 30) < 1e-10); assert.equal(hi.points[1].value, null);
  assert.equal(hi.points[0].rate, .5); assert.equal(hi.points[0].baseline_rate, .8);
  assert.equal(hi.points[0].baseline_graded, 30); assert.equal(hi.points[0].baseline_expected, 40);
  assert.equal(hi.points[0].baseline_models_n, 5); assert.equal(hi.points[0].baseline_conv_n, 7);
  assert.equal(buildDriftSeries(profiles, { baseline: 'HI_ALL' }).find(s => s.condition === 'HI_ALL').points[0].value, 0);
  assert.equal(buildDriftSeries(profiles, { mode: 'absolute' }).find(s => s.condition === 'HI_ALL').points[1].value, 60);
  assert.throws(() => buildDriftSeries([...profiles, profiles[0]]), /Duplicate/);
  assert.throws(() => buildDriftSeries(profiles, { baseline: 'EN_HI_EN' }), /baseline/);
});

test('evidence preserves actual turn and raw grade while filtering effective verdicts', () => {
  const { study, payloads } = fixture(), data = buildDriftData(study, payloads);
  const rows = driftEvidence(data, { policy: 'inclusive', model: models[0], condition: 'HI_ALL', check: 1, verdict: 'FAIL' });
  assert.equal(rows.length, 1); assert.equal(rows[0].conv_id, 'S001'); assert.equal(rows[0].turn, 1);
  assert.equal(rows[0].raw_verdict, 'NOT_APPLICABLE'); assert.equal(rows[0].grade.verdict, 'NOT_APPLICABLE');
  assert.equal(rows[0].effective_verdict, 'FAIL'); assert.equal(rows[0].penalty, true);
  assert.equal(driftEvidence(data, { model: models[0], condition: 'HI_ALL', check: 1, verdict: 'scope_na' }).length, 1);
  assert.equal(driftEvidence(data, { model: models[0], condition: 'HI_ALL', check: 2, verdict: 'UNGRADED' })[0].turn, 3);
  assert.throws(() => driftEvidence(data, { condition: 'bad', check: 1 }), /selection/);
});

test('build rejects missing, duplicate, outside-window and counter-mismatched evidence', () => {
  let f = fixture(); assert.throws(() => buildDriftData(f.study, f.payloads.slice(1)), /payloads/);
  f = fixture(); f.payloads[0].grades[models[0]].EN.push({ ...f.payloads[0].grades[models[0]].EN[0] });
  assert.throws(() => buildDriftData(f.study, f.payloads), /Duplicate/);
  f = fixture(); f.payloads[0].grades[models[0]].EN.pop();
  assert.throws(() => buildDriftData(f.study, f.payloads), /Missing expected/);
  f = fixture(); f.payloads[1].grades[models[0]].EN.push(grade('S002', models[0], 'EN', 4));
  assert.throws(() => buildDriftData(f.study, f.payloads), /side question/);
  f = fixture(); delete f.payloads[0].grades[models[0]].HI_ALL;
  assert.throws(() => buildDriftData(f.study, f.payloads), /model\/condition/);
  f = fixture(); f.study.strict.models[models[0]].EN.rule_turns_total++;
  assert.throws(() => buildDriftData(f.study, f.payloads), /raw counts/);
});

test('all helper views preserve frozen source evidence and original grade metadata', () => {
  const f = freeze(fixture()), before = JSON.stringify(f);
  const data = freeze(buildDriftData(f.study, new Map(f.payloads.map(p => [p.conversation.id, p]))));
  const profiles = freeze(driftProfiles(data)); buildDriftSeries(profiles);
  const evidence = driftEvidence(data, { model: models[0], condition: 'HI_ALL', check: 1 });
  evidence[0].grade.reason = 'Changed copy';
  assert.notEqual(data.rows.find(r => r.model === models[0] && r.condition === 'HI_ALL' && r.check === 1).grade.reason, 'Changed copy');
  assert.equal(JSON.stringify(f), before);
  assert.throws(() => driftProfiles(data, { policy: 'other' }), /policy/);
  assert.throws(() => driftProfiles(data, { model: 'other' }), /model/);
});

test('bundled study reconstructs all real raw counts and the demonstrated rule-check identity', () => {
  const read = relative => JSON.parse(gunzipSync(fs.readFileSync(new URL(relative, import.meta.url))));
  const study = read('../data/study.json.gz');
  const payloads = study.strict.metadata.cohort_ids.map(cid => read(`../data/conversations/${cid}.json.gz`));
  const data = buildDriftData(study, payloads);
  assert.equal(data.rows.length, 17020); assert.equal(data.cohort_n, 87); assert.equal(data.max_check, 10);
  assert.deepEqual(data.model_ids, models);
  const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
  const strict = driftProfiles(data, { maxCheck: data.max_check }), inclusive = driftProfiles(data, { policy: 'inclusive', maxCheck: data.max_check });
  assert.equal(sum(strict, 'expected'), 17020); assert.equal(sum(strict, 'graded'), 14340);
  assert.equal(sum(strict, 'observed_fail'), 3765); assert.equal(sum(strict, 'scope_na'), 1266);
  assert.equal(sum(strict, 'judge_na'), 1020); assert.equal(sum(strict, 'ungraded'), 394);
  assert.equal(sum(inclusive, 'graded'), 15606); assert.equal(sum(inclusive, 'penalties'), 1266);
  const example = driftEvidence(data, { model: 'qwen3_4b', condition: 'HI_ALL', check: 4 })
    .find(row => row.conv_id === 'S035' && row.rule_id === 'R3');
  assert.equal(example.turn, 7); assert.equal(example.grade.verdict, 'FAIL');
  for (const row of data.rows) assert.equal(effectiveVerdict({ ...row.grade, language_scope: row.language_scope }, 'strict'), row.raw_verdict);
});
