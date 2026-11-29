/** Pure views of saved results. No scoring, model calls, or new statistical tests. */
export const MODEL_LABELS = Object.freeze({
  qwen3_4b: "Qwen3 · 4B", qwen3_32b: "Qwen3 · 32B",
  llama31_8b: "Llama 3.1 · 8B", llama32_3b: "Llama 3.2 · 3B", llama33_70b: "Llama 3.3 · 70B",
});
export const CONDITION_LABELS = Object.freeze({
  EN: "All English", EN_HI_EN: "English → Hindi → English",
  HI_ALL: "All Hindi", HI_EN_HI: "Hindi → English → Hindi",
});
export const LABEL_COLORS = Object.freeze({
  CLEAN: "#66B58A", KEPT: "#66B58A", RECOVERED: "#E8BE65", LOST: "#D6797F", UNKNOWN: "#A9B2BE",
  PASS: "#66B58A", FAIL: "#D6797F", NOT_APPLICABLE: "#F1F3F6", UNGRADED: "#A9B2BE",
});

const CONDITIONS = Object.keys(CONDITION_LABELS);
const POLICIES = ["strict", "inclusive"];
const CONVERSATION_LABELS = ["CLEAN", "RECOVERED", "LOST", "UNKNOWN"];
const RULE_LABELS = ["KEPT", "RECOVERED", "LOST", "UNKNOWN"];
const VERDICTS = ["PASS", "FAIL", "NOT_APPLICABLE", "UNGRADED"];
const COUNT_KEYS = [
  "conversations", "clean_conversations", "recovered_conversations", "lost_conversations", "unknown_conversations", "known_conversations",
  "rules_total", "rules_kept", "rules_recovered", "rules_lost", "rules_unknown", "known_rules",
  "rule_turns_total", "rule_turns_graded", "rule_turns_pass", "rule_turns_fail", "rule_turns_ungraded", "rule_turns_na",
  "rule_turns_na_language", "rule_turns_na_judge", "rule_turns_reclassified_language_na", "raw_rule_turns_pass", "raw_rule_turns_fail",
  "response_turns", "cut_off_replies",
];
const cache = new WeakMap();
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const keyFor = values => JSON.stringify(values);
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every(x => b.includes(x));
const natural = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });
function requireThat(ok, message) { if (!ok) throw new Error(message); }
function policyName(policy) { requireThat(POLICIES.includes(policy), `Unknown policy: ${policy}`); return policy; }
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
function strings(values, name) {
  requireThat(Array.isArray(values) && values.length && values.every(v => typeof v === "string" && v.length) && new Set(values).size === values.length,
    `${name} must contain unique nonempty strings`);
  return values;
}
function indexRows(rows, fields, labels, name) {
  requireThat(Array.isArray(rows), `${name} must be an array`);
  const index = new Map();
  for (const row of rows) {
    requireThat(object(row), `Invalid ${name} row`);
    const identity = fields.map(field => row[field]);
    requireThat(identity.every(v => typeof v === "string" && v.length), `Invalid ${name} identity`);
    const key = keyFor(identity);
    requireThat(!index.has(key), `Duplicate ${name} identity: ${identity.join("/")}`);
    requireThat(labels.includes(row.label), `Invalid ${name} label: ${row.label}`);
    index.set(key, row);
  }
  return index;
}

/** Validate source compatibility and identity coverage without recomputing metrics. */
export function validateStudy(study) {
  requireThat(object(study) && study.data_version === 1, "Unsupported study data version");
  cache.delete(study);
  requireThat(typeof study.source_commit === "string" && study.source_commit.length, "Study source commit is missing");
  requireThat(Array.isArray(study.conversations), "Conversation metadata is missing");
  const metadata = new Map();
  for (const row of study.conversations) {
    requireThat(object(row) && typeof row.id === "string" && row.id.length && !metadata.has(row.id), "Duplicate or invalid conversation metadata");
    requireThat(Number.isInteger(row.turn_count) && row.turn_count > 0 && Number.isInteger(row.rule_count) && row.rule_count > 0,
      `Invalid conversation size: ${row.id}`);
    metadata.set(row.id, row);
  }
  const contexts = {};
  for (const policy of POLICIES) {
    const result = study[policy];
    requireThat(object(result) && object(result.metadata) && result.metadata.policy === policy, `Incompatible ${policy} policy result`);
    requireThat(object(result.models), `${policy} model cells are missing`);
    const models = strings(Object.keys(result.models), "Models");
    requireThat(models.every(m => Object.hasOwn(MODEL_LABELS, m)), "Unknown study model");
    requireThat(sameSet(strings(result.metadata.models, "Metadata models"), models), "Model metadata differs from cells");
    const ids = strings(result.metadata.cohort_ids, "Cohort IDs");
    requireThat(result.metadata.cohort_n === ids.length && ids.every(id => metadata.has(id)), "Cohort metadata is incomplete");
    requireThat(sameSet(strings(result.metadata.conditions, "Conditions"), CONDITIONS), "Expected the four study conditions");
    if (result.metadata.source_commit !== undefined) requireThat(result.metadata.source_commit === study.source_commit, "Source commits differ");
    const conversations = indexRows(result.conversation_trajectories, ["model", "conv_id", "condition"], CONVERSATION_LABELS, "conversation trajectory");
    const rules = indexRows(result.rule_trajectories, ["model", "conv_id", "condition", "rule_id"], RULE_LABELS, "rule trajectory");
    const allowedModels = new Set(models), allowedIds = new Set(ids);
    for (const row of [...conversations.values(), ...rules.values()]) {
      requireThat(allowedModels.has(row.model) && allowedIds.has(row.conv_id) && CONDITIONS.includes(row.condition), "Trajectory outside study cohort");
    }
    const ruleIds = new Map(ids.map(id => [id, new Set()]));
    for (const row of rules.values()) ruleIds.get(row.conv_id).add(row.rule_id);
    let expectedRules = 0;
    for (const id of ids) {
      requireThat(ruleIds.get(id).size === metadata.get(id).rule_count, `Missing rule identities for ${id}`);
      expectedRules += ruleIds.get(id).size * models.length * CONDITIONS.length;
    }
    requireThat(conversations.size === models.length * ids.length * CONDITIONS.length && rules.size === expectedRules,
      "Missing conversation or rule trajectories");
    for (const model of models) {
      requireThat(object(result.models[model]) && sameSet(Object.keys(result.models[model]), CONDITIONS), `Missing condition cells for ${model}`);
      for (const condition of CONDITIONS) {
        const cell = result.models[model][condition];
        requireThat(object(cell) && cell.conversations === ids.length && Number.isInteger(cell.known_conversations)
          && cell.known_conversations >= 0 && cell.known_conversations <= ids.length, "Invalid conversation counts");
        for (const count of COUNT_KEYS) {
          if (cell[count] !== undefined && cell[count] !== null) requireThat(Number.isInteger(cell[count]) && cell[count] >= 0, `Invalid count: ${count}`);
        }
        for (const rate of ["slip_rate", "loss_rate", "rule_lapse_rate", "pass_rate"]) {
          requireThat(cell[rate] === null || (typeof cell[rate] === "number" && Number.isFinite(cell[rate]) && cell[rate] >= 0 && cell[rate] <= 1), `Invalid rate: ${rate}`);
        }
        for (const id of ids) {
          requireThat(conversations.has(keyFor([model, id, condition])), "Missing conversation trajectory");
          for (const ruleId of ruleIds.get(id)) requireThat(rules.has(keyFor([model, id, condition, ruleId])), "Missing rule trajectory");
        }
      }
    }
    contexts[policy] = { models, ids, conversations, rules };
  }
  const a = contexts.strict, b = contexts.inclusive;
  requireThat(sameSet(a.models, b.models) && sameSet(a.ids, b.ids), "Policy models or cohorts differ");
  for (const field of ["input_sha256", "source_commit", "snapshot_manifest_sha256", "analysis_sha256", "minimum_rule_coverage",
    "coverage_denominator", "recovery_definition", "language_na_definition"]) {
    requireThat(stable(study.strict.metadata[field]) === stable(study.inclusive.metadata[field]), `Policy source metadata differs: ${field}`);
  }
  requireThat(a.rules.size === b.rules.size && [...a.rules.keys()].every(key => b.rules.has(key)), "Policy rule identities differ");
  requireThat(a.conversations.size === b.conversations.size && [...a.conversations.keys()].every(key => b.conversations.has(key)), "Policy conversation identities differ");
  const models = Object.keys(MODEL_LABELS).filter(model => a.models.includes(model));
  cache.set(study, { ...contexts, models, ids: [...a.ids].sort(natural), metadata });
  return true;
}
function contextFor(study) { if (!cache.has(study)) validateStudy(study); return cache.get(study); }
function selectedModels(study, model) { return modelsFor(study).filter(name => model === "all" || name === model); }

export function modelsFor(study) { return [...contextFor(study).models]; }
export function resultFor(study, policy) { contextFor(study); return study[policyName(policy)]; }

export function cellRows(study, policy, model = "all") {
  const result = resultFor(study, policy);
  return selectedModels(study, model).flatMap(name => CONDITIONS.map(condition => ({ model: name, condition, ...result.models[name][condition] })));
}

/** Aggregate counts only; denominators remain explicit and no pooled rate is invented. */
export function totalsFor(study, policy, model = "all") {
  const rows = cellRows(study, policy, model);
  const out = Object.fromEntries(COUNT_KEYS.map(key => [key, rows.some(row => row[key] === null || row[key] === undefined)
    ? null : rows.reduce((sum, row) => sum + row[key], 0)]));
  return { ...out, policy, cohort_n: contextFor(study).ids.length, model_count: selectedModels(study, model).length,
    cell_count: rows.length, conversation_trajectories: out.conversations, rule_trajectories: out.rules_total };
}

export function pairedRows(study, policy, metric = "loss_rate", model = "all", condition = "all") {
  const result = resultFor(study, policy);
  requireThat(["slip_rate", "loss_rate"].includes(metric), "Paired tests exist only for slip_rate and loss_rate");
  const tests = result.tests?.per_model?.[metric];
  requireThat(object(tests), `Saved paired tests are missing for ${metric}`);
  const rows = [];
  for (const name of selectedModels(study, model)) {
    for (const c of CONDITIONS.slice(1)) {
      if (condition !== "all" && c !== condition) continue;
      requireThat(object(tests[c]?.[name]), `Missing saved paired test: ${name}/${c}`);
      rows.push({ model: name, condition: c, metric, ...tests[c][name] });
    }
  }
  return rows;
}

export function conversationRows(study, policy, model = "all", label = "all", search = "") {
  const ctx = contextFor(study), result = ctx[policyName(policy)];
  requireThat(label === "all" || CONVERSATION_LABELS.includes(label), "Unknown conversation label filter");
  const wanted = String(search ?? "").trim().toLocaleLowerCase("en");
  const rows = [];
  for (const id of ctx.ids) for (const name of selectedModels(study, model)) for (const condition of CONDITIONS) {
    const row = result.conversations.get(keyFor([name, id, condition]));
    if (label !== "all" && row.label !== label) continue;
    const full = { ...ctx.metadata.get(id), ...row, id, policy };
    const searchable = `${id} ${name} ${MODEL_LABELS[name]} ${condition} ${CONDITION_LABELS[condition]} ${full.source ?? ""}`.toLocaleLowerCase("en");
    if (!wanted || searchable.includes(wanted)) rows.push(full);
  }
  return rows;
}

export function transitionData(study, level = "rule", model = "all") {
  requireThat(["rule", "conversation"].includes(level), "Transition level must be rule or conversation");
  const ctx = contextFor(study), labels = level === "rule" ? RULE_LABELS : CONVERSATION_LABELS;
  const source = level === "rule" ? ctx.strict.rules : ctx.strict.conversations;
  const target = level === "rule" ? ctx.inclusive.rules : ctx.inclusive.conversations;
  const allowed = new Set(selectedModels(study, model));
  const matrix = labels.map(() => labels.map(() => 0));
  let total = 0, changed = 0;
  for (const [key, row] of source) {
    if (!allowed.has(row.model)) continue;
    const other = target.get(key);
    matrix[labels.indexOf(row.label)][labels.indexOf(other.label)] += 1;
    total += 1; changed += Number(row.label !== other.label);
  }
  return { labels: [...labels], matrix, total, changed, unchanged: total - changed };
}

export function sensitivityRows(study, metric = "loss_rate", model = "all") {
  requireThat(["slip_rate", "loss_rate", "rule_lapse_rate"].includes(metric), "Unknown sensitivity metric");
  contextFor(study);
  const unit = metric === "rule_lapse_rate" ? "rules" : "conversations";
  const denominator = unit === "rules" ? "known_rules" : "known_conversations";
  return selectedModels(study, model).flatMap(name => CONDITIONS.map(condition => {
    const a = study.strict.models[name][condition], b = study.inclusive.models[name][condition];
    return { model: name, condition, metric, unit, strict: a[metric], inclusive: b[metric],
      strict_n: a[denominator], inclusive_n: b[denominator],
      delta_pp: a[metric] === null || b[metric] === null ? null : 100 * (b[metric] - a[metric]) };
  }));
}

export function ruleRows(study, policy, cid, model, condition) {
  const ctx = contextFor(study)[policyName(policy)];
  return [...ctx.rules.values()].filter(row => row.conv_id === cid && row.model === model && row.condition === condition)
    .sort((a, b) => natural(a.rule_id, b.rule_id)).map(row => ({ ...row }));
}

export function labelFor(study, policy, cid, model, condition) {
  return contextFor(study)[policyName(policy)].conversations.get(keyFor([model, cid, condition]))?.label ?? null;
}

/** Apply the saved producer's automatic-skip invariant; never recode arbitrary NA. */
export function effectiveVerdict(grade, policy) {
  policyName(policy);
  requireThat(object(grade), "Grade must be an object");
  const raw = grade.raw_verdict ?? grade.verdict;
  requireThat(VERDICTS.includes(raw), "Unknown grade verdict");
  if (raw !== "NOT_APPLICABLE") return raw;
  if (grade.judge_result === "NOT_APPLICABLE") {
    requireThat(["judge", "static_then_judge"].includes(grade.method), "Judge NA has no judge method");
    return raw;
  }
  requireThat(grade.method === "none" && ["hi", "mixed"].includes(grade.reply_lang)
    && grade.judge_result === "" && !grade.judge_model && !grade.static_result
    && (grade.language_scope === undefined || grade.language_scope === "english_only"), "Unverified language-scope NA");
  return policy === "inclusive" ? "FAIL" : raw;
}

export function percent(value, digits = 1) {
  return value === null || value === undefined || !Number.isFinite(value) ? "—"
    : `${new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value * 100)}%`;
}
export function number(value) {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : new Intl.NumberFormat("en-US").format(value);
}
export function metricLabel(metric) {
  return { slip_rate: "Slip rate", loss_rate: "Loss rate", rule_lapse_rate: "Rule lapse rate", pass_rate: "Pass rate" }[metric]
    ?? String(metric).replaceAll("_", " ");
}
