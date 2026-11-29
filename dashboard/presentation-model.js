/** Pure presentation views over the saved study. No scoring or new inference. */
import * as M from './model.js';

const definitions = [
  ['question', 'The research question'], ['design', 'Study design'], ['findings', 'What the saved results show'],
  ['evidence', 'Read the original evidence'], ['deployment', 'Deployment implications'], ['limits', 'Limits and next steps'],
];
export const PRESENTATION_STAGES = Object.freeze(definitions.map(([id, title], index) => Object.freeze({
  id, title, label: title, index,
})));

const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const natural = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
const conditions = Object.keys(M.CONDITION_LABELS);
const SCOPE_NOTE = 'english_only scopes grading applicability; it is not an instruction to reply entirely in English.';

/** Cohort counts are descriptive; strict remains the primary analysis. */
export function presentationSummary(study) {
  const meta = M.resultFor(study, 'strict').metadata, models = M.modelsFor(study);
  const totals = { strict: M.totalsFor(study, 'strict'), inclusive: M.totalsFor(study, 'inclusive') };
  const excluded = [...(meta.excluded_conversation_ids ?? [])];
  const excludedCount = meta.excluded_conversation_count ?? excluded.length;
  return {
    source_commit: study.source_commit, primary_policy: 'strict', sensitivity_policy: 'inclusive',
    primary_condition: 'HI_ALL', models, model_count: models.length, cohort_ids: [...meta.cohort_ids], cohort_n: meta.cohort_n,
    source_conversation_n: meta.cohort_n + excludedCount, excluded_conversation_ids: excluded,
    excluded_conversation_count: excludedCount, failed_qwen_variants: meta.excluded_qwen_variant_count ?? null,
    variants_per_model: meta.cohort_n * meta.conditions.length, total_variants: totals.strict.conversations,
    rule_trajectories: totals.strict.rules_total, rule_turns: totals.strict.rule_turns_total, policy_totals: totals,
    cohort_definition: meta.cohort_definition ?? 'The same selected conversation IDs are used for every model and policy.',
    selection_note: meta.selection_limitation ?? 'The cohort was selected for complete Qwen3-32B variants; completion-based exclusion is not random.',
    comparison_note: 'Paired conversation tests use only IDs known in both conditions; they can use fewer than the selected cohort.',
    sensitivity_note: 'Inclusive is a sensitivity policy. Its automatic language-scope penalty is not an independently observed rule violation.',
    scope_note: SCOPE_NOTE,
  };
}

/** All selected models in registry order; no effect or significance ranking. */
export function comparisonRows(study, { policy = 'strict', metric = 'loss_rate', condition = 'HI_ALL', model = 'all' } = {}) {
  requireThat(conditions.slice(1).includes(condition), 'A paired comparison needs a Hindi-bearing condition');
  return M.pairedRows(study, policy, metric, model, condition).map(row => ({
    ...row, policy, model_label: M.MODEL_LABELS[row.model], condition_label: M.CONDITION_LABELS[row.condition],
    en_rate: row.en_rate_paired, hindi_rate: row.hindi_rate_paired,
    delta_pp: row.paired_difference === null ? null : 100 * row.paired_difference,
  }));
}

function gradeAt(payload, model, condition, ruleId, turn) {
  const grades = payload.grades?.[model]?.[condition];
  requireThat(Array.isArray(grades), 'Saved grading evidence is missing');
  const found = grades.filter(grade => grade.rule_id === ruleId && grade.turn === turn);
  requireThat(found.length <= 1, 'Duplicate saved grade identity');
  if (!found.length) return null;
  const grade = found[0];
  requireThat(grade.conv_id === payload.conversation.id && grade.model === model && grade.condition === condition,
    'Saved grade identity differs from the selected evidence');
  return { ...grade };
}

function turnEvidence(payload, model, condition, ruleId, turn, policy) {
  const variant = payload.variants?.[condition], response = payload.responses?.[model]?.[condition];
  requireThat(Array.isArray(variant?.turns) && object(response), 'Saved transcript evidence is missing');
  const turns = variant.turns.filter(row => row.n === turn);
  requireThat(turns.length === 1, 'Actual conversation turn is missing or duplicated');
  requireThat(response.conv_id === payload.conversation.id && response.model === model && response.condition === condition,
    'Saved response identity differs from the selected evidence');
  requireThat(Array.isArray(response.replies) && typeof response.replies[turn - 1] === 'string'
    && Array.isArray(response.cut_off) && typeof response.cut_off[turn - 1] === 'boolean', 'Saved reply is missing');
  const grade = gradeAt(payload, model, condition, ruleId, turn);
  return { user: turns[0].text, user_turn: { ...turns[0] }, reply: response.replies[turn - 1],
    grade, raw_verdict: grade?.verdict ?? null, effective_verdict: grade ? M.effectiveVerdict(grade, policy) : null,
    cut_off: response.cut_off[turn - 1], side_question: Boolean(turns[0].side_question) };
}

/** Exact saved text and grading evidence at an actual numbered user turn. */
export function evidenceFor(payload, { model, condition, rule_id, turn, policy = 'strict' } = {}) {
  requireThat(['strict', 'inclusive'].includes(policy), 'Unknown evidence policy');
  requireThat(object(payload?.conversation) && typeof payload.conversation.id === 'string', 'Conversation evidence is missing');
  requireThat(Object.hasOwn(M.MODEL_LABELS, model) && conditions.includes(condition), 'Unknown evidence model or condition');
  requireThat(Number.isInteger(turn) && turn >= 1, 'Evidence needs an actual positive turn number');
  const rules = payload.conversation.rules;
  requireThat(Array.isArray(rules), 'Saved rules are missing');
  const matching = rules.filter(rule => rule.id === rule_id);
  requireThat(matching.length === 1, 'Saved rule identity is missing or duplicated');
  const rule = { ...matching[0] }, evidence = turnEvidence(payload, model, condition, rule_id, turn, policy);
  const english = turnEvidence(payload, model, 'EN', rule_id, turn, policy);
  return { conv_id: payload.conversation.id, model, condition, rule_id, turn, policy, rule,
    in_window: turn >= rule.from_turn && (rule.to_turn === null || rule.to_turn === undefined || turn <= rule.to_turn),
    ...evidence, english, scope_note: rule.language_scope === 'english_only' ? SCOPE_NOTE : null,
    illustration_note: 'One saved example illustrates a recorded result; it does not establish the overall effect or its cause.' };
}

/** Candidate illustrations only: recorded FAIL versus same-rule/turn English PASS.
 * Automatic inclusive penalties and cut-off replies are never called violations.
 * Stable model/actual-turn/rule ordering is independent of p-values and effect sizes.
 */
export function evidenceCandidates(study, payload, { model = 'all', condition = 'HI_ALL', policy = 'strict' } = {}) {
  const result = M.resultFor(study, policy);
  requireThat(conditions.slice(1).includes(condition), 'An illustration needs a Hindi-bearing condition');
  requireThat(result.metadata.cohort_ids.includes(payload?.conversation?.id), 'Illustration is outside the fixed study cohort');
  const models = M.modelsFor(study).filter(name => model === 'all' || name === model);
  const rows = [];
  for (const name of models) {
    const grades = payload.grades?.[name]?.[condition];
    requireThat(Array.isArray(grades), 'Saved grading evidence is missing');
    for (const grade of grades) {
      if (grade.verdict !== 'FAIL') continue;
      const evidence = evidenceFor(payload, { model: name, condition, rule_id: grade.rule_id, turn: grade.turn, policy });
      if (evidence.in_window && !evidence.side_question && !evidence.english.side_question && !evidence.cut_off
        && !evidence.english.cut_off && evidence.english.raw_verdict === 'PASS') rows.push(evidence);
    }
  }
  return rows.sort((a, b) => models.indexOf(a.model) - models.indexOf(b.model) || a.turn - b.turn || natural(a.rule_id, b.rule_id));
}
