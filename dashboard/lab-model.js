/** Identity-aligned visual-lab views of saved results; no new statistical tests. */
import * as M from './model.js';

const MODELS = Object.keys(M.MODEL_LABELS), CONDITIONS = Object.keys(M.CONDITION_LABELS);
const CONVERSATION_LABELS = ['CLEAN', 'RECOVERED', 'LOST', 'UNKNOWN'];
const CELL_IDS = ['neither', 'en_only', 'hindi_only', 'both'];
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const key = values => JSON.stringify(values);
const natural = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
const count = value => Number.isInteger(value) && value >= 0 ? value : null;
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
