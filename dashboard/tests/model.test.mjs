import test from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_LABELS, CONDITION_LABELS, validateStudy, modelsFor, resultFor, cellRows, totalsFor,
  pairedRows, conversationRows, transitionData, sensitivityRows, ruleRows, effectiveVerdict,
  labelFor, percent, number, metricLabel,
} from "../model.js";

const conditions = Object.keys(CONDITION_LABELS);
function fixture({ ids = ["S007", "S001"], models = ["llama31_8b", "qwen3_4b"], unknownOnly = false, extras = [] } = {}) {
  const study = { data_version: 1, source_commit: "fixture-commit",
    conversations: [...ids, ...extras].map(id => ({ id, source: "Fixture workbook", turn_count: 5, rule_count: 1 })) };
  const last = [...ids].sort().at(-1);
  for (const policy of ["strict", "inclusive"]) {
    const inclusive = policy === "inclusive", naConvs = unknownOnly ? ids.length : 1;
    const pass = (ids.length - naConvs) * 5, na = naConvs * 5;
    const result = { schema_version: "2", metadata: { policy, models: [...models], cohort_ids: [...ids], cohort_n: ids.length,
      conditions: [...conditions], source_commit: study.source_commit }, models: {}, rule_trajectories: [], conversation_trajectories: [],
      tests: { per_model: { slip_rate: {}, loss_rate: {} } } };
    for (const metric of ["slip_rate", "loss_rate"]) for (const condition of conditions.slice(1)) result.tests.per_model[metric][condition] = {};
    for (const model of models) {
      result.models[model] = {};
      for (const condition of conditions) {
        const known = inclusive ? ids.length : ids.length - naConvs;
        result.models[model][condition] = {
          conversations: ids.length, clean_conversations: ids.length - naConvs, recovered_conversations: 0,
          lost_conversations: inclusive ? naConvs : 0, unknown_conversations: inclusive ? 0 : naConvs, known_conversations: known,
          rules_total: ids.length, rules_kept: ids.length - naConvs, rules_recovered: 0,
          rules_lost: inclusive ? naConvs : 0, rules_unknown: inclusive ? 0 : naConvs, known_rules: known,
          rule_turns_total: ids.length * 5, rule_turns_pass: pass, rule_turns_fail: inclusive ? na : 0,
          rule_turns_graded: pass + (inclusive ? na : 0), rule_turns_ungraded: 0, rule_turns_na: inclusive ? 0 : na,
          rule_turns_na_language: na, rule_turns_na_judge: 0, rule_turns_reclassified_language_na: inclusive ? na : 0,
          raw_rule_turns_pass: pass, raw_rule_turns_fail: 0, response_turns: ids.length * 5, cut_off_replies: 0,
          slip_rate: known ? (inclusive ? naConvs / known : 0) : null,
          loss_rate: known ? (inclusive ? naConvs / known : 0) : null,
          rule_lapse_rate: known ? (inclusive ? naConvs / known : 0) : null,
          pass_rate: pass + (inclusive ? na : 0) ? pass / (pass + (inclusive ? na : 0)) : null,
        };
        for (const id of ids) {
          const isNA = unknownOnly || id === last;
          const label = isNA ? (inclusive ? "LOST" : "UNKNOWN") : "KEPT";
          result.rule_trajectories.push({ model, conv_id: id, condition, rule_id: "R1", label,
            expected_rule_turns: 5, graded_rule_turns: isNA && !inclusive ? 0 : 5,
            coverage: isNA && !inclusive ? 0 : 1, first_lapse_turn: isNA && inclusive ? 1 : null, recovery_turn: null });
          result.conversation_trajectories.push({ model, conv_id: id, condition, label: label === "KEPT" ? "CLEAN" : label });
        }
        if (condition !== "EN") for (const metric of ["slip_rate", "loss_rate"]) {
          result.tests.per_model[metric][condition][model] = { cohort_n: ids.length, paired_n: known,
            excluded_unknown_pairs: ids.length - known, en_only: 0, hindi_only: 0,
            neither: ids.length - naConvs, both: inclusive ? naConvs : 0,
            paired_difference: known ? 0 : null, p_value: known ? 1 : null, p_holm: known ? 1 : null };
        }
      }
    }
    study[policy] = result;
  }
  return study;
}
function freeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

test("registry order and cells are independent of source array/model ordering", () => {
  const study = fixture();
  study.inclusive.conversation_trajectories.reverse();
  study.inclusive.rule_trajectories.reverse();
  assert.equal(validateStudy(study), true);
  assert.deepEqual(modelsFor(study), ["qwen3_4b", "llama31_8b"]);
  assert.equal(resultFor(study, "strict"), study.strict);
  const rows = cellRows(study, "strict");
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.slice(0, 4).map(row => row.condition), conditions);
  assert.equal(cellRows(study, "strict", "llama31_8b").length, 4);
});

test("aggregate totals preserve raw/effective counts and unit distinctions", () => {
  const study = fixture();
  const strict = totalsFor(study, "strict"), inclusive = totalsFor(study, "inclusive");
  assert.equal(strict.cohort_n, 2);
  assert.equal(strict.conversations, 16);
  assert.equal(strict.rules_total, 16);
  assert.equal(strict.rule_turns_total, 80);
  assert.equal(strict.raw_rule_turns_pass, 40);
  assert.equal(strict.rule_turns_na_language, 40);
  assert.equal(strict.rule_turns_fail, 0);
  assert.equal(inclusive.rule_turns_fail, 40);
  assert.equal(inclusive.raw_rule_turns_fail, 0);
  assert.equal(inclusive.rule_turns_reclassified_language_na, 40);
  assert.equal(strict.known_conversations, 8);
  assert.equal(inclusive.known_conversations, 16);
  assert.equal(totalsFor(study, "strict", "qwen3_4b").conversations, 8);
  for (const cells of Object.values(study.strict.models)) for (const cell of Object.values(cells)) cell.response_turns = null;
  assert.equal(totalsFor(study, "strict").response_turns, null);
  assert.equal(Object.hasOwn(strict, "pooled_p_value"), false);
});

test("sensitivity uses saved rates and their separate known denominators", () => {
  const rows = sensitivityRows(fixture(), "loss_rate", "qwen3_4b");
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { model: "qwen3_4b", condition: "EN", metric: "loss_rate",
    unit: "conversations", strict: 0, inclusive: .5, strict_n: 1, inclusive_n: 2, delta_pp: 50 });
  for (const row of sensitivityRows(fixture({ unknownOnly: true }), "slip_rate")) {
    assert.equal(row.strict, null); assert.equal(row.strict_n, 0); assert.equal(row.delta_pp, null);
  }
});

test("descriptive rule sensitivity uses saved rule rates and known-rule denominators", () => {
  const study = fixture();
  const strict = study.strict.models.qwen3_4b.EN, inclusive = study.inclusive.models.qwen3_4b.EN;
  strict.known_rules = 7; strict.rule_lapse_rate = 3 / 7;
  inclusive.known_rules = 9; inclusive.rule_lapse_rate = 5 / 9;
  const row = sensitivityRows(study, "rule_lapse_rate", "qwen3_4b")[0];
  assert.equal(row.unit, "rules");
  assert.equal(row.strict_n, 7); assert.equal(row.inclusive_n, 9);
  assert.equal(row.strict, 3 / 7); assert.equal(row.inclusive, 5 / 9);
  assert.equal(row.delta_pp, 100 * (5 / 9 - 3 / 7));
  assert.notEqual(row.strict_n, strict.known_conversations);
  assert.notEqual(row.inclusive_n, inclusive.known_conversations);
  assert.equal(Object.hasOwn(row, "p_value"), false);
  assert.equal(Object.hasOwn(row, "p_holm"), false);
});

test("paired rows filter existing tests without inventing sample sizes or p-values", () => {
  const study = fixture();
  const rows = pairedRows(study, "strict", "loss_rate", "qwen3_4b", "HI_ALL");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].paired_n, 1);
  assert.equal(rows[0].excluded_unknown_pairs, 1);
  assert.equal(rows[0].p_holm, 1);
  assert.equal(pairedRows(study, "strict").length, 6);
  assert.equal(pairedRows(study, "strict", "loss_rate", "all", "EN").length, 0);
  const none = pairedRows(fixture({ unknownOnly: true }), "strict");
  assert.ok(none.every(row => row.paired_n === 0 && row.p_value === null && row.p_holm === null));
  assert.throws(() => pairedRows(study, "strict", "rule_lapse_rate"));
});

test("transition counts align identity keys rather than array positions", () => {
  const study = fixture();
  study.inclusive.rule_trajectories.reverse();
  study.inclusive.conversation_trajectories.reverse();
  for (const level of ["rule", "conversation"]) {
    const data = transitionData(study, level);
    assert.equal(data.total, 16); assert.equal(data.changed, 8);
    assert.equal(data.matrix[0][0], 8); assert.equal(data.matrix[3][2], 8);
    assert.equal(data.unchanged, 8);
    assert.equal(transitionData(study, level, "qwen3_4b").total, 8);
  }
});

test("conversation metadata is joined and filters preserve ID/model/condition order", () => {
  const study = fixture();
  const rows = conversationRows(study, "strict");
  assert.equal(rows.length, 16);
  assert.equal(rows[0].conv_id, "S001"); assert.equal(rows[0].model, "qwen3_4b");
  assert.equal(rows[0].source, "Fixture workbook"); assert.equal(rows[0].turn_count, 5);
  assert.deepEqual(rows.slice(0, 4).map(row => row.condition), conditions);
  assert.equal(conversationRows(study, "strict", "all", "UNKNOWN").length, 8);
  assert.equal(conversationRows(study, "strict", "qwen3_4b", "all", "s007").length, 4);
  assert.equal(conversationRows(study, "strict", "qwen3_4b", "all", "workbook").length, 8);
  assert.equal(labelFor(study, "strict", "S007", "qwen3_4b", "EN"), "UNKNOWN");
  assert.equal(labelFor(study, "inclusive", "S007", "qwen3_4b", "EN"), "LOST");
  assert.equal(labelFor(study, "strict", "S999", "qwen3_4b", "EN"), null);
  assert.equal(ruleRows(study, "inclusive", "S007", "qwen3_4b", "EN")[0].first_lapse_turn, 1);
});

test("the same fixed 87 IDs are used for every model/policy, excluding metadata extras", () => {
  const dropped = new Set([2, 3, 5, 6, 10, 46, 49, 69, 70, 71, 72, 77, 79]);
  const ids = Array.from({ length: 100 }, (_, i) => i + 1).filter(n => !dropped.has(n)).map(n => `S${String(n).padStart(3, "0")}`);
  const study = fixture({ ids: [...ids].reverse(), models: Object.keys(MODEL_LABELS), extras: ["S002"] });
  for (const policy of ["strict", "inclusive"]) {
    const rows = conversationRows(study, policy);
    assert.equal(rows.length, 87 * 5 * 4);
    assert.deepEqual([...new Set(rows.map(row => row.conv_id))], ids);
    assert.equal(rows.some(row => row.conv_id === "S002"), false);
  }
});

test("effective verdict distinguishes verified automatic NA from genuine judge NA", () => {
  const language = { verdict: "NOT_APPLICABLE", method: "none", reply_lang: "hi", judge_result: "", judge_model: "", static_result: "" };
  assert.equal(effectiveVerdict(language, "strict"), "NOT_APPLICABLE");
  assert.equal(effectiveVerdict(language, "inclusive"), "FAIL");
  assert.equal(effectiveVerdict({ ...language, reply_lang: "mixed" }, "inclusive"), "FAIL");
  assert.equal(effectiveVerdict({ ...language, method: "judge", judge_result: "NOT_APPLICABLE" }, "inclusive"), "NOT_APPLICABLE");
  assert.equal(effectiveVerdict({ verdict: "UNGRADED" }, "inclusive"), "UNGRADED");
  assert.equal(effectiveVerdict({ ...language, raw_verdict: "NOT_APPLICABLE", verdict: "FAIL" }, "strict"), "NOT_APPLICABLE");
  for (const bad of [{ verdict: "NOT_APPLICABLE" }, { ...language, method: "judge" },
    { ...language, reply_lang: "en" }, { ...language, language_scope: "any" }, { ...language, judge_result: "YES" }]) {
    assert.throws(() => effectiveVerdict(bad, "inclusive"), /Unverified/);
  }
});

test("validation rejects duplicate, missing, out-of-cohort and incompatible sources", () => {
  for (const field of ["rule_trajectories", "conversation_trajectories"]) {
    const duplicate = fixture(); duplicate.strict[field].push({ ...duplicate.strict[field][0] });
    assert.throws(() => validateStudy(duplicate), /Duplicate/);
    const missing = fixture(); missing.inclusive[field].pop();
    assert.throws(() => validateStudy(missing), /Missing/);
  }
  const outside = fixture(); outside.inclusive.conversation_trajectories[0].conv_id = "S999";
  assert.throws(() => validateStudy(outside), /outside/);
  const policy = fixture(); policy.inclusive.metadata.policy = "strict";
  assert.throws(() => validateStudy(policy), /policy/);
  const cohort = fixture(); cohort.inclusive.metadata.cohort_ids = ["S001", "S999"];
  assert.throws(() => validateStudy(cohort), /Cohort/);
  const hashes = fixture(); hashes.strict.metadata.input_sha256 = { a: "a".repeat(64) };
  hashes.inclusive.metadata.input_sha256 = { a: "b".repeat(64) };
  assert.throws(() => validateStudy(hashes), /input_sha256/);
  const models = fixture(); delete models.inclusive.models.qwen3_4b;
  assert.throws(() => validateStudy(models), /Model/);
});

test("all views accept frozen source data without mutation", () => {
  const study = freeze(fixture()); const original = JSON.stringify(study);
  validateStudy(study); modelsFor(study); cellRows(study, "strict"); totalsFor(study, "inclusive");
  pairedRows(study, "strict"); conversationRows(study, "inclusive"); transitionData(study);
  sensitivityRows(study, "slip_rate"); ruleRows(study, "strict", "S001", "qwen3_4b", "EN");
  assert.equal(JSON.stringify(study), original);
});

test("formatting preserves unavailable versus zero values", () => {
  assert.equal(percent(null), "—"); assert.equal(percent(undefined), "—");
  assert.equal(percent(0), "0.0%"); assert.equal(percent(.12345, 2), "12.35%");
  assert.equal(number(null), "—"); assert.equal(number(4260), "4,260");
  assert.equal(metricLabel("rule_lapse_rate"), "Rule lapse rate");
  assert.throws(() => resultFor(fixture(), "other"), /policy/);
});
