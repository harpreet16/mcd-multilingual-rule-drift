/** Identity-aligned visual-lab views of saved results; no new statistical tests. */
import * as M from './model.js';

const MODELS = Object.keys(M.MODEL_LABELS), CONDITIONS = Object.keys(M.CONDITION_LABELS);
const CONVERSATION_LABELS = ['CLEAN', 'RECOVERED', 'LOST', 'UNKNOWN'];
const RULE_LABELS = ['KEPT', 'RECOVERED', 'LOST', 'UNKNOWN'];
const CELL_IDS = ['neither', 'en_only', 'hindi_only', 'both'];
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const key = values => JSON.stringify(values);
const natural = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
const count = value => Number.isInteger(value) && value >= 0 ? value : null;
const sum = (a, b) => count(a) === null || count(b) === null ? null : a + b;
function source(study, policy) {
  const result = M.resultFor(study, policy), models = M.modelsFor(study);
  requireThat(result.metadata.cohort_n === 87 && models.length === MODELS.length && MODELS.every(model => models.includes(model)),
    'Visual lab requires the fixed 87-conversation, five-model study');
  return result;
}
function modelSelection(study, model, allowAll = true) {
  requireThat((allowAll && model === 'all') || M.modelsFor(study).includes(model), 'Unknown visual-lab model');
  return model === 'all' ? M.modelsFor(study) : [model];
}
function conditionSelection(condition, allowAll = false) {
  requireThat((allowAll && condition === 'all') || CONDITIONS.includes(condition), 'Unknown visual-lab condition');
  return condition === 'all' ? CONDITIONS : [condition];
}
function eventFor(label, metric) {
  if (label === 'UNKNOWN') return null;
  return metric === 'loss_rate' ? label === 'LOST' : label === 'RECOVERED' || label === 'LOST';
}

/** Reconstruct membership of the saved conversation-level McNemar table.
 * UNKNOWN on either side excludes a pair; saved p-values are never recomputed.
 */
export function pairedOutcomes(study, { model = 'qwen3_4b', condition = 'HI_ALL', metric = 'loss_rate', policy = 'strict' } = {}) {
  const result = source(study, policy); modelSelection(study, model, false);
  requireThat(CONDITIONS.slice(1).includes(condition), 'A paired outcome needs a Hindi-bearing condition');
  requireThat(['slip_rate', 'loss_rate'].includes(metric), 'Paired outcomes are defined for conversation slip and loss only');
  const records = M.conversationRows(study, policy, model);
  const labels = new Map(records.map(row => [key([row.conv_id, row.condition]), row.label]));
  const cells = CELL_IDS.map(id => ({ id, count: 0, rows: [] })), byId = new Map(cells.map(cell => [cell.id, cell]));
  const excluded = [];
  for (const cid of [...result.metadata.cohort_ids].sort(natural)) {
    const enLabel = labels.get(key([cid, 'EN'])), label = labels.get(key([cid, condition]));
    requireThat(CONVERSATION_LABELS.includes(enLabel) && CONVERSATION_LABELS.includes(label), 'Missing paired conversation identity');
    const enEvent = eventFor(enLabel, metric), conditionEvent = eventFor(label, metric);
    const row = { conv_id: cid, model, condition, en_label: enLabel, label, en_event: enEvent, condition_event: conditionEvent };
    if (enEvent === null || conditionEvent === null) { excluded.push(row); continue; }
    const id = enEvent ? conditionEvent ? 'both' : 'en_only' : conditionEvent ? 'hindi_only' : 'neither';
    byId.get(id).rows.push(row); byId.get(id).count++;
  }
  const test = M.pairedRows(study, policy, metric, model, condition)[0];
  const pairedN = cells.reduce((total, cell) => total + cell.count, 0);
  requireThat(test && test.cohort_n === result.metadata.cohort_n && test.paired_n === pairedN
    && test.excluded_unknown_pairs === excluded.length && cells.every(cell => test[cell.id] === cell.count),
    'Rebuilt paired outcomes differ from the saved test counts');
  return { model, condition, metric, policy, cohort_n: result.metadata.cohort_n, paired_n: pairedN,
    excluded_n: excluded.length, cells, excluded, test };
}

/** Strict-to-inclusive label flows on the same source trajectory identities. */
export function policyFlows(study, { model = 'all', condition = 'all', level = 'conversation' } = {}) {
  const strict = source(study, 'strict'), inclusive = source(study, 'inclusive');
  const models = modelSelection(study, model), conditions = conditionSelection(condition, true);
  requireThat(['conversation', 'rule'].includes(level), 'Flow level must be conversation or rule');
  const labels = level === 'rule' ? RULE_LABELS : CONVERSATION_LABELS;
  const field = level === 'rule' ? 'rule_trajectories' : 'conversation_trajectories';
  const identity = row => key([row.model, row.conv_id, row.condition, ...(level === 'rule' ? [row.rule_id] : [])]);
  const targets = new Map(inclusive[field].map(row => [identity(row), row]));
  const rows = strict[field].filter(row => models.includes(row.model) && conditions.includes(row.condition)).map(row => {
    const target = targets.get(identity(row));
    requireThat(target, 'Missing identity-aligned inclusive trajectory');
    return { model: row.model, conv_id: row.conv_id, condition: row.condition,
      ...(level === 'rule' ? { rule_id: row.rule_id } : {}), from: row.label, to: target.label };
  }).sort((a, b) => MODELS.indexOf(a.model) - MODELS.indexOf(b.model) || natural(a.conv_id, b.conv_id)
    || CONDITIONS.indexOf(a.condition) - CONDITIONS.indexOf(b.condition) || natural(a.rule_id ?? '', b.rule_id ?? ''));
  const flows = labels.flatMap(from => labels.map(to => ({ id: `${from}|${to}`, from, to, count: 0, rows: [] })));
  const byId = new Map(flows.map(flow => [flow.id, flow]));
  for (const row of rows) {
    const flow = byId.get(`${row.from}|${row.to}`);
    flow.rows.push(row); flow.count++;
  }
  const changed = rows.filter(row => row.from !== row.to).length;
  return { level, model, condition, labels: [...labels], rows, flows, total: rows.length, changed, unchanged: rows.length - changed };
}

/** One point per model/condition; saved rates keep their own known denominators. */
export function coveragePoints(study, { model = 'all', policy = 'strict', metric = 'loss_rate' } = {}) {
  source(study, policy); modelSelection(study, model);
  requireThat(['slip_rate', 'loss_rate', 'rule_lapse_rate'].includes(metric), 'Unknown visual-lab coverage metric');
  const unit = metric === 'rule_lapse_rate' ? 'rules' : 'conversations';
  return M.cellRows(study, policy, model).map(cell => {
    const total = count(unit === 'rules' ? cell.rules_total : cell.conversations);
    const known = count(unit === 'rules' ? cell.known_rules : cell.known_conversations);
    const unknown = count(unit === 'rules' ? cell.rules_unknown : cell.unknown_conversations);
    const graded = count(cell.rule_turns_graded), expected = count(cell.rule_turns_total);
    requireThat(known === null || total === null || known <= total, 'Known outcomes exceed the saved total');
    requireThat(known === null || unknown === null || total === null || known + unknown === total, 'Saved known/unknown outcomes do not partition the total');
    requireThat(graded === null || expected === null || graded <= expected, 'Graded checks exceed expected checks');
    const numerator = metric === 'loss_rate' ? count(cell.lost_conversations) : metric === 'slip_rate'
      ? sum(cell.recovered_conversations, cell.lost_conversations) : sum(cell.rules_recovered, cell.rules_lost);
    return { model: cell.model, condition: cell.condition, metric, policy, unit, rate: cell[metric], numerator, known, total, unknown,
      coverage: expected > 0 && graded !== null ? graded / expected : null,
      unknown_share: total > 0 && unknown !== null ? unknown / total : null, graded, expected,
      scope_na: count(cell.rule_turns_na_language), judge_na: count(cell.rule_turns_na_judge),
      ungraded: count(cell.rule_turns_ungraded), observed_fail: count(cell.raw_rule_turns_fail),
      penalties: count(cell.rule_turns_reclassified_language_na), cut_off_reply_rate: cell.cut_off_reply_rate ?? null };
  });
}

/** Saved conversation labels behind a scatter point; filtering never changes rates. */
export function coverageEvidence(study, { model, condition, policy = 'strict', label = 'all' } = {}) {
  source(study, policy); modelSelection(study, model, false); conditionSelection(condition);
  requireThat(label === 'all' || CONVERSATION_LABELS.includes(label), 'Unknown visual-lab conversation label');
  return M.conversationRows(study, policy, model, label).filter(row => row.condition === condition);
}
