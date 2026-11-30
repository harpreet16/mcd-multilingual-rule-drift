/** Descriptive rule-check profiles from the frozen, saved study evidence. */
import * as M from './model.js';

const MODELS = Object.keys(M.MODEL_LABELS), CONDITIONS = Object.keys(M.CONDITION_LABELS);
const VERDICTS = ['PASS', 'FAIL', 'NOT_APPLICABLE', 'UNGRADED'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const key = values => JSON.stringify(values);
const natural = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const sameKeys = (value, wanted) => object(value) && Object.keys(value).length === wanted.length && wanted.every(k => Object.hasOwn(value, k));
function policyName(policy) { requireThat(['strict', 'inclusive'].includes(policy), 'Unknown drift policy'); return policy; }
function effective(row, policy) { return M.effectiveVerdict({ ...row.grade, language_scope: row.language_scope }, policy); }
function selectedModels(data, model) {
  requireThat(Array.isArray(data?.rows) && Array.isArray(data.model_ids) && data.model_ids.length === MODELS.length
    && MODELS.every(id => data.model_ids.includes(id)), 'Invalid drift source data');
  requireThat(model === 'all' || data.model_ids.includes(model), 'Unknown drift model');
  return model === 'all' ? [...data.model_ids] : [model];
}

/** A check is the ordinal expected rule-turn, including NA and UNGRADED rows.
 * Side questions and turns outside a rule's window never receive a check index.
 */
export function buildDriftData(study, payloads) {
  M.validateStudy(study);
  const strict = M.resultFor(study, 'strict'), ids = strict.metadata.cohort_ids;
  requireThat(ids.length === 87 && M.modelsFor(study).length === MODELS.length, 'Drift requires the fixed 87-conversation, five-model cohort');
  const entries = payloads instanceof Map ? [...payloads.entries()]
    : Array.isArray(payloads) ? payloads.map(p => [p?.conversation?.id, p])
      : object(payloads) ? Object.entries(payloads) : [];
  requireThat(entries.length === ids.length, 'Missing or extra drift conversation payloads');
  const index = new Map();
  for (const [id, payload] of entries) {
    requireThat(typeof id === 'string' && ids.includes(id) && payload?.conversation?.id === id && !index.has(id),
      'Duplicate, outside-cohort or mismatched conversation payload');
    index.set(id, payload);
  }
  const summaries = new Map(study.conversations.map(row => [row.id, row]));
  const rows = [], counts = new Map();
  let maxCheck = 0;
  for (const cid of [...ids].sort(natural)) {
    const payload = index.get(cid), conversation = payload.conversation, summary = summaries.get(cid);
    requireThat(conversation.turn_count === summary.turn_count && Array.isArray(conversation.rules)
      && conversation.rules.length === summary.rule_count, 'Conversation sizes differ from study metadata');
    requireThat(sameKeys(payload.variants, CONDITIONS) && sameKeys(payload.grades, MODELS)
      && sameKeys(payload.responses, MODELS), 'Missing or unexpected drift model/condition');
    const rules = new Map();
    for (const rule of conversation.rules) {
      requireThat(object(rule) && typeof rule.id === 'string' && rule.id.length && !rules.has(rule.id)
        && rule.conv_id === cid && Number.isInteger(rule.stated_turn) && Number.isInteger(rule.from_turn)
        && rule.stated_turn >= 1 && rule.stated_turn <= rule.from_turn && rule.from_turn <= conversation.turn_count
        && (rule.to_turn === null || rule.to_turn === undefined || (Number.isInteger(rule.to_turn)
          && rule.to_turn >= rule.from_turn && rule.to_turn <= conversation.turn_count))
        && ['any', 'english_only'].includes(rule.language_scope), 'Invalid or duplicate drift rule');
      rules.set(rule.id, rule);
    }
    const savedRuleIds = strict.rule_trajectories.filter(row => row.conv_id === cid && row.model === MODELS[0]
      && row.condition === 'EN').map(row => row.rule_id);
    requireThat(savedRuleIds.length === rules.size && savedRuleIds.every(id => rules.has(id)), 'Drift rule identities differ from saved results');
    for (const condition of CONDITIONS) {
      const turns = payload.variants[condition]?.turns;
      requireThat(Array.isArray(turns) && turns.length === conversation.turn_count, 'Missing drift user turns');
      const turnIndex = new Map();
      for (const turn of turns) {
        requireThat(object(turn) && Number.isInteger(turn.n) && turn.n >= 1 && turn.n <= conversation.turn_count
          && !turnIndex.has(turn.n) && typeof turn.text === 'string' && ['en', 'hi'].includes(turn.lang)
          && (turn.side_question === undefined || typeof turn.side_question === 'boolean'), 'Invalid or duplicate actual user turn');
        turnIndex.set(turn.n, turn);
      }
      const expected = new Set();
      for (const rule of rules.values()) for (const turn of turns) {
        if (!turn.side_question && turn.n >= rule.from_turn && (rule.to_turn == null || turn.n <= rule.to_turn)) expected.add(key([rule.id, turn.n]));
      }
      for (const model of MODELS) {
        requireThat(sameKeys(payload.grades[model], CONDITIONS) && sameKeys(payload.responses[model], CONDITIONS), 'Missing or unexpected drift model/condition');
        const grades = payload.grades[model][condition], response = payload.responses[model][condition];
        requireThat(Array.isArray(grades) && object(response) && response.conv_id === cid && response.model === model
          && response.condition === condition && Array.isArray(response.replies) && Array.isArray(response.cut_off)
          && response.replies.length === conversation.turn_count && response.cut_off.length === conversation.turn_count
          && response.replies.every(reply => typeof reply === 'string') && response.cut_off.every(flag => typeof flag === 'boolean'), 'Invalid or incomplete saved drift response');
        const found = new Map();
        for (const grade of grades) {
          requireThat(object(grade) && grade.conv_id === cid && grade.model === model && grade.condition === condition
            && Number.isInteger(grade.turn) && VERDICTS.includes(grade.verdict), 'Invalid drift grade identity or verdict');
          const identity = key([grade.rule_id, grade.turn]);
          requireThat(!found.has(identity), 'Duplicate drift grade identity');
          requireThat(expected.has(identity), 'Grade outside rule window or on a side question');
          requireThat(!response.cut_off[grade.turn - 1] || grade.verdict === 'UNGRADED', 'Cut-off drift reply has a graded verdict');
          found.set(identity, grade);
        }
        requireThat(found.size === expected.size, 'Missing expected drift grade rows');
        for (const rule of rules.values()) {
          const sequence = grades.filter(grade => grade.rule_id === rule.id).sort((a, b) => a.turn - b.turn);
          sequence.forEach((grade, ordinal) => {
            const scoped = { ...grade, language_scope: rule.language_scope };
            const naKind = grade.verdict === 'NOT_APPLICABLE'
              ? M.effectiveVerdict(scoped, 'inclusive') === 'FAIL' ? 'scope' : 'judge' : null;
            const turn = turnIndex.get(grade.turn), check = ordinal + 1;
            rows.push({ conv_id: cid, model, condition, rule_id: rule.id, turn: grade.turn, check,
              verdict: grade.verdict, raw_verdict: grade.verdict, language_scope: rule.language_scope, na_kind: naKind,
              grade: { ...grade }, rule_text: rule.text, user: turn.text, user_lang: turn.lang,
              reply: response.replies[grade.turn - 1], cut_off: response.cut_off[grade.turn - 1] });
            maxCheck = Math.max(maxCheck, check);
            const cellKey = key([model, condition]);
            if (!counts.has(cellKey)) counts.set(cellKey, { rule_turns_total: 0, raw_rule_turns_pass: 0, raw_rule_turns_fail: 0,
              rule_turns_na_language: 0, rule_turns_na_judge: 0, rule_turns_ungraded: 0 });
            const count = counts.get(cellKey); count.rule_turns_total++;
            if (grade.verdict === 'PASS') count.raw_rule_turns_pass++;
            else if (grade.verdict === 'FAIL') count.raw_rule_turns_fail++;
            else if (grade.verdict === 'UNGRADED') count.rule_turns_ungraded++;
            else count[naKind === 'scope' ? 'rule_turns_na_language' : 'rule_turns_na_judge']++;
          });
        }
      }
    }
  }
  for (const model of MODELS) for (const condition of CONDITIONS) {
    const observed = counts.get(key([model, condition])) ?? { rule_turns_total: 0 };
    for (const policy of ['strict', 'inclusive']) {
      const cell = study[policy].models[model][condition];
      for (const [field, value] of Object.entries(observed)) if (cell[field] !== undefined) {
        requireThat(cell[field] === value, `Drift raw counts differ from saved results: ${model}/${condition}/${field}`);
      }
    }
  }
  return { rows, model_ids: [...MODELS], cohort_n: ids.length, max_check: maxCheck };
}

/** Counts are pooled descriptive support; the all-model rate is an equal-weight mean. */
export function driftProfiles(data, { policy = 'strict', model = 'all', maxCheck = 7 } = {}) {
  policyName(policy);
  const models = selectedModels(data, model);
  requireThat(Number.isInteger(maxCheck) && maxCheck >= 1, 'Maximum check must be a positive integer');
  const buckets = new Map();
  for (const row of data.rows) {
    if (!models.includes(row.model) || row.check > maxCheck) continue;
    const identity = key([row.model, row.condition, row.check]);
    if (!buckets.has(identity)) buckets.set(identity, []);
    buckets.get(identity).push(row);
  }
  const profiles = [];
  for (const condition of CONDITIONS) for (let check = 1; check <= maxCheck; check++) {
    const modelRows = models.map(id => buckets.get(key([id, condition, check])) ?? []);
    const selected = modelRows.flat(), rates = [];
    let pass = 0, fail = 0, scopeNA = 0, judgeNA = 0, ungraded = 0, observedFail = 0, penalties = 0;
    for (const group of modelRows) {
      let modelPass = 0, modelFail = 0;
      for (const row of group) {
        const verdict = effective(row, policy);
        if (verdict === 'PASS') modelPass++;
        else if (verdict === 'FAIL') modelFail++;
        if (row.raw_verdict === 'FAIL') observedFail++;
        if (row.raw_verdict === 'UNGRADED') ungraded++;
        if (row.na_kind === 'scope') scopeNA++;
        if (row.na_kind === 'judge') judgeNA++;
        if (verdict === 'FAIL' && row.raw_verdict === 'NOT_APPLICABLE') penalties++;
      }
      pass += modelPass; fail += modelFail;
      rates.push(modelPass + modelFail ? modelPass / (modelPass + modelFail) : null);
    }
    const graded = pass + fail, expected = selected.length, defined = rates.filter(rate => rate !== null);
    profiles.push({ model, condition, check, policy, pass_rate: defined.length === models.length
      ? defined.reduce((sum, rate) => sum + rate, 0) / models.length : null,
    pass, fail, graded, expected, scope_na: scopeNA, judge_na: judgeNA, ungraded, observed_fail: observedFail,
    penalties, conv_n: new Set(selected.map(row => row.conv_id)).size, models_n: defined.length,
    model_count: models.length, coverage: expected ? graded / expected : null });
  }
  return profiles;
}

/** Pointwise baseline subtraction; undefined own/baseline rates remain gaps. */
export function buildDriftSeries(profiles, { baseline = 'EN', mode = 'relative' } = {}) {
  requireThat(Array.isArray(profiles), 'Drift profiles must be an array');
  requireThat(['EN', 'HI_ALL'].includes(baseline) && ['relative', 'absolute'].includes(mode), 'Unknown drift baseline or mode');
  const index = new Map();
  for (const row of profiles) {
    requireThat(object(row) && CONDITIONS.includes(row.condition) && Number.isInteger(row.check) && row.check > 0
      && (row.pass_rate === null || (typeof row.pass_rate === 'number' && Number.isFinite(row.pass_rate)
        && row.pass_rate >= 0 && row.pass_rate <= 1)), 'Invalid drift profile');
    const identity = key([row.condition, row.check]);
    requireThat(!index.has(identity), 'Duplicate drift profile identity'); index.set(identity, row);
  }
  return CONDITIONS.map(condition => ({ condition, points: profiles.filter(row => row.condition === condition)
    .sort((a, b) => a.check - b.check).map(row => {
      const reference = index.get(key([baseline, row.check])), rate = row.pass_rate, baselineRate = reference?.pass_rate ?? null;
      return { ...row, value: rate === null || (mode === 'relative' && baselineRate === null) ? null
        : 100 * (mode === 'absolute' ? rate : rate - baselineRate), rate, baseline_rate: baselineRate,
      baseline_graded: reference?.graded ?? null, baseline_expected: reference?.expected ?? null,
      baseline_models_n: reference?.models_n ?? null, baseline_model_count: reference?.model_count ?? null,
      baseline_conv_n: reference?.conv_n ?? null };
    }) }));
}

/** Exact underlying rule-turns for a displayed point; source verdicts remain intact. */
export function driftEvidence(data, { policy = 'strict', model = 'all', condition, check, verdict = 'all' } = {}) {
  policyName(policy); const models = selectedModels(data, model);
  requireThat(CONDITIONS.includes(condition) && Number.isInteger(check) && check >= 1, 'Invalid drift evidence selection');
  requireThat(verdict === 'all' || VERDICTS.includes(verdict) || ['scope_na', 'judge_na'].includes(verdict), 'Unknown drift verdict filter');
  return data.rows.filter(row => models.includes(row.model) && row.condition === condition && row.check === check)
    .map(row => { const status = effective(row, policy); return { ...row, grade: { ...row.grade }, policy,
      verdict: status, effective_verdict: status, penalty: status !== row.raw_verdict }; })
    .filter(row => verdict === 'all' || (verdict === 'scope_na' ? row.na_kind === 'scope'
      : verdict === 'judge_na' ? row.na_kind === 'judge' : row.effective_verdict === verdict))
    .sort((a, b) => models.indexOf(a.model) - models.indexOf(b.model) || natural(a.conv_id, b.conv_id)
      || natural(a.rule_id, b.rule_id) || a.turn - b.turn);
}
