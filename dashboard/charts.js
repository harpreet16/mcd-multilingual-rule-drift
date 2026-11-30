/** Dependency-free, escaped renderers for the saved study results. */
const CONDITIONS = ['EN', 'EN_HI_EN', 'HI_ALL', 'HI_EN_HI'];
const COLORS = { EN: '#4263a7', EN_HI_EN: '#dfa56a', HI_ALL: '#219786', HI_EN_HI: '#d96c73' };
const MODEL_LABELS = {
  qwen3_4b: 'Qwen3 · 4B', qwen3_32b: 'Qwen3 · 32B', llama31_8b: 'Llama 3.1 · 8B',
  llama32_3b: 'Llama 3.2 · 3B', llama33_70b: 'Llama 3.3 · 70B',
};
const OUTCOMES = [
  ['CLEAN', 'clean_conversations', '#219786'], ['RECOVERED', 'recovered_conversations', '#dfa56a'],
  ['LOST', 'lost_conversations', '#d96c73'], ['UNKNOWN', 'unknown_conversations', '#aeb9c9'],
];
const RAW = [
  ['PASS', 'raw_rule_turns_pass', '#219786'], ['Observed FAIL', 'raw_rule_turns_fail', '#d96c73'],
  ['Scope NA', 'rule_turns_na_language', '#b5a2cf'], ['Judge NA', 'rule_turns_na_judge', '#8ab5d0'],
  ['UNGRADED', 'rule_turns_ungraded', '#b4bfce'],
];
const TEXT = '#324158';
const MUTED = '#718096';
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const probability = value => finite(value) && value >= 0 && value <= 1;
const count = value => Number.isSafeInteger(value) && value >= 0;
const pretty = value => Object.hasOwn(MODEL_LABELS, value) ? MODEL_LABELS[value] : String(value ?? 'Unknown model');
const colorFor = condition => Object.hasOwn(COLORS, condition) ? COLORS[condition] : '#aeb9c9';
const records = value => Array.isArray(value) ? value.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : [];
const unique = values => [...new Set(values)];
const percent = value => probability(value) ? `${(value * 100).toFixed(1)}%` : 'NA';
const signed = value => finite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(1)}` : 'NA';
const integer = value => count(value) ? value.toLocaleString('en-US') : 'NA';
const pvalue = value => probability(value) ? Number(value.toPrecision(4)).toString() : 'NA';
const metricName = metric => metric === 'slip_rate' ? 'Slip rate' : metric === 'loss_rate' ? 'Loss rate' : metric === 'rule_lapse_rate' ? 'Rule lapse rate' : String(metric);
const metricUnit = metric => metric === 'rule_lapse_rate' ? 'rules' : 'conversations';
const tooltip = text => `data-tooltip="${escape(text)}" title="${escape(text)}" aria-label="${escape(text)}" tabindex="0"`;
const empty = text => `<div class="chart-empty" role="status">${escape(text)}</div>`;

function legend(items) {
  return `<div class="mini-legend">${items.map(([label, color]) => `<span><i aria-hidden="true" style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${color}"></i> ${escape(label)}</span>`).join('')}</div>`;
}

function svg(title, description, width, height, body) {
  return `<div class="chart-scroll" style="overflow-x:auto"><svg class="chart-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}" style="min-width:${width}px;width:100%;height:auto;font-family:inherit"><title>${escape(title)}</title><desc>${escape(description)}</desc>${body}</svg></div>`;
}

function mark(label, content, attributes = '') {
  return `<g ${tooltip(label)} ${attributes}><title>${escape(label)}</title>${content}</g>`;
}

function axis(width, height, { left = 56, right = 20, top = 20, bottom = 58, horizontal = false } = {}) {
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  let body = '';
  for (const tick of [0, .25, .5, .75, 1]) {
    if (horizontal) {
      const x = left + tick * plotWidth;
      body += `<line x1="${x}" y1="${top}" x2="${x}" y2="${top + plotHeight}" stroke="#e5eaf2"/><text x="${x}" y="${top + plotHeight + 25}" text-anchor="middle" font-size="13" fill="${MUTED}">${tick * 100}%</text>`;
    } else {
      const y = top + (1 - tick) * plotHeight;
      body += `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#e5eaf2"/><text x="${left - 12}" y="${y + 4}" text-anchor="end" font-size="13" fill="${MUTED}">${tick * 100}%</text>`;
    }
  }
  return { body, left, top, width: plotWidth, height: plotHeight, base: top + plotHeight };
}

function validPartition(row, categories, totalKey) {
  const total = row?.[totalKey];
  if (!count(total) || categories.some(([, key]) => !count(row?.[key]))) return null;
  const values = categories.map(([, key]) => row[key]);
  if (values.reduce((sum, value) => sum + value, 0) !== total) return null;
  return { total, values };
}

/** Each rate uses its own known-rule or known-conversation denominator. */
export function rateChart(cells = [], { metric = 'loss_rate' } = {}) {
  cells = records(cells);
  if (!cells.length) return empty('No rate cells in this selection.');
  const models = unique(cells.map(cell => cell.model));
  const present = unique(cells.map(cell => cell.condition));
  const conditions = [...CONDITIONS.filter(condition => present.includes(condition)), ...present.filter(condition => !CONDITIONS.includes(condition))];
  const width = Math.max(680, models.length * 132 + 80), height = 328;
  const plot = axis(width, height);
  const groupWidth = plot.width / models.length, slot = groupWidth / (conditions.length + 1);
  let body = plot.body;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    for (let j = 0; j < conditions.length; j++) {
      const condition = conditions[j];
      const matches = cells.filter(cell => cell.model === model && cell.condition === condition);
      const cell = matches.length === 1 ? matches[0] : {};
      const value = probability(cell[metric]) ? cell[metric] : null;
      const unit = metricUnit(metric);
      const knownKey = unit === 'rules' ? 'known_rules' : 'known_conversations';
      const totalKey = unit === 'rules' ? 'rules_total' : 'conversations';
      const unknownKey = unit === 'rules' ? 'rules_unknown' : 'unknown_conversations';
      const known = count(cell[knownKey]) ? cell[knownKey] :
        count(cell[totalKey]) && count(cell[unknownKey]) && cell[unknownKey] <= cell[totalKey] ? cell[totalKey] - cell[unknownKey] : null;
      const x = plot.left + i * groupWidth + (j + .55) * slot;
      const barWidth = slot * .77;
      const label = `${pretty(model)} · ${condition}: ${metricName(metric)} ${percent(value)}; known ${unit} N = ${integer(known)}. UNKNOWN ${unit} are excluded from this cell's denominator.`;
      const content = value === null
        ? `<text x="${x + barWidth / 2}" y="${plot.base - 8}" text-anchor="middle" fill="${MUTED}" font-size="12">NA</text>`
        : `<rect x="${x}" y="${plot.base - value * plot.height}" width="${barWidth}" height="${value * plot.height}" rx="3" fill="${colorFor(condition)}"/>`;
      body += mark(label, content, `data-model="${escape(model)}" data-condition="${escape(condition)}" data-rate="${value === null ? 'NA' : value}"`);
    }
    body += `<text x="${plot.left + (i + .5) * groupWidth}" y="${plot.base + 30}" text-anchor="middle" font-size="13" fill="${TEXT}">${escape(pretty(model))}</text>`;
  }
  return svg(metricName(metric), `Grouped rates from zero to one. Values and known-${metricUnit(metric)} denominators are available on each bar.`, width, height, body) +
    legend(conditions.map(condition => [condition, colorFor(condition)]));
}

/** Raw evidence is always a complete, mutually exclusive partition. */
export function coverageBar(totals = {}) {
  const parts = validPartition(totals, RAW, 'rule_turns_total');
  if (!parts) return empty('Raw grade coverage is unavailable: counts do not form a complete partition.');
  if (!parts.total) return empty('No raw rule-turns in this selection.');
  const width = 680, plotWidth = 660, x0 = 10;
  let left = x0, body = '';
  RAW.forEach(([label, key, color], index) => {
    const value = parts.values[index], fraction = value / parts.total, length = fraction * plotWidth;
    const description = `${label}: ${integer(value)} / ${integer(parts.total)} raw rule-turns (${percent(fraction)}).`;
    body += mark(description, `<rect x="${left}" y="9" width="${length}" height="32" fill="${color}"/>${fraction >= .08 ? `<text x="${left + length / 2}" y="30" text-anchor="middle" font-size="12" fill="#172030">${percent(fraction)}</text>` : ''}`,
      `data-kind="${key}" data-count="${value}" data-total="${parts.total}"`);
    left += length;
  });
  return svg('Raw rule-turn coverage', `${integer(parts.total)} raw rule-turns; scope NA, judge NA and UNGRADED remain separate from observed FAIL under both policies.`, width, 56, body) +
    legend(RAW.map(([label, , color], index) => [`${label} · ${integer(parts.values[index])}`, color]));
}

/** Stacked outcomes retain UNKNOWN and all cohort conversations. */
export function outcomeBars(cells = []) {
  cells = records(cells);
  if (!cells.length) return empty('No conversation outcomes in this selection.');
  const width = 760, rowHeight = 32, height = cells.length * rowHeight + 70;
  const plot = axis(width, height, { left: 218, right: 20, top: 10, bottom: 42, horizontal: true });
  let body = plot.body;
  cells.forEach((cell, row) => {
    const y = plot.top + row * rowHeight;
    body += `<text x="6" y="${y + 18}" font-size="12.5" fill="${TEXT}">${escape(pretty(cell.model))} / ${escape(cell.condition)}</text>`;
    const parts = validPartition(cell, OUTCOMES, 'conversations');
    if (!parts || !parts.total) {
      body += `<text x="${plot.left + 8}" y="${y + 18}" font-size="13" fill="${MUTED}">NA</text>`;
      return;
    }
    let left = plot.left;
    OUTCOMES.forEach(([label, key, color], index) => {
      const value = parts.values[index], fraction = value / parts.total, length = fraction * plot.width;
      const description = `${pretty(cell.model)} · ${cell.condition}: ${label} ${integer(value)} / ${integer(parts.total)} conversations (${percent(fraction)}). UNKNOWN remains in the denominator.`;
      body += mark(description, `<rect x="${left}" y="${y + 2}" width="${length}" height="24" fill="${color}"/>${fraction >= .19 ? `<text x="${left + length / 2}" y="${y + 19}" text-anchor="middle" font-size="12" fill="#172030">${value} (${Math.round(fraction * 100)}%)</text>` : ''}`,
        `data-kind="${key}" data-count="${value}" data-total="${parts.total}"`);
      left += length;
    });
  });
  return svg('Conversation outcome composition', 'All conversations are retained in each row, including UNKNOWN outcomes.', width, height, body) + legend(OUTCOMES.map(([label, , color]) => [label, color]));
}

function tint(value, maximum = .30) {
  if (!finite(value)) return '#f0f3f8';
  const target = value >= 0 ? [217, 108, 115] : [66, 99, 167];
  const strength = Math.min(1, Math.abs(value) / maximum) * .65;
  return `rgb(${target.map(channel => Math.round(255 + (channel - 255) * strength)).join(',')})`;
}

/** Precomputed paired contrasts; the input N is never replaced by cohort N. */
export function pairedHeatmap(rows = [], { metric = 'loss_rate' } = {}) {
  rows = records(rows);
  rows = rows.filter(row => (row.metric === undefined || row.metric === metric) && row.condition !== 'EN');
  if (!rows.length) return empty('No paired comparisons in this selection.');
  const models = unique(rows.map(row => row.model));
  const present = unique(rows.map(row => row.condition));
  const conditions = [...CONDITIONS.slice(1).filter(condition => present.includes(condition)), ...present.filter(condition => !CONDITIONS.includes(condition))];
  const body = models.map(model => `<tr><th scope="row">${escape(pretty(model))}</th>${conditions.map(condition => {
    const matches = rows.filter(row => row.model === model && row.condition === condition);
    const cell = matches.length === 1 ? matches[0] : {};
    const n = count(cell.paired_n) ? cell.paired_n : null;
    const difference = n > 0 && finite(cell.paired_difference) && Math.abs(cell.paired_difference) <= 1 ? cell.paired_difference : null;
    const label = `${pretty(model)} · ${condition}: paired ${metricName(metric)} difference ${difference === null ? 'NA' : signed(difference * 100) + ' percentage points'}; eligible pairs N = ${integer(n)}; Holm-adjusted McNemar p = ${pvalue(cell.p_holm)}. Both labels must be non-UNKNOWN.`;
    return `<td ${tooltip(label)} data-paired-n="${n ?? 'NA'}" data-difference="${difference ?? 'NA'}" style="background-color:${tint(difference)}"><strong>${difference === null ? 'NA' : signed(difference * 100) + ' pp'}</strong><br><span>n = ${integer(n)}</span><br><small>pH = ${pvalue(cell.p_holm)}</small></td>`;
  }).join('')}</tr>`).join('');
  return `<div class="chart-scroll" style="overflow-x:auto"><table class="heatmap-table" style="min-width:560px" aria-label="${escape('Paired ' + metricName(metric) + ' differences from English')}"><thead><tr><th scope="col">Model</th>${conditions.map(condition => `<th scope="col">${escape(condition)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Marginal policy rates have their own known Ns, separate from paired-test Ns. */
export function sensitivityChart(rows = [], { metric = 'loss_rate' } = {}) {
  rows = records(rows);
  rows = rows.filter(row => row.metric === undefined || row.metric === metric);
  if (!rows.length) return empty('No policy comparisons in this selection.');
  const width = 820, rowHeight = 31, height = rows.length * rowHeight + 70;
  const plot = axis(width, height, { left: 218, right: 176, top: 10, bottom: 42, horizontal: true });
  let body = plot.body;
  rows.forEach((row, index) => {
    const y = plot.top + index * rowHeight + 13;
    const strict = probability(row.strict) ? row.strict : null, inclusive = probability(row.inclusive) ? row.inclusive : null;
    const delta = finite(row.delta_pp) ? row.delta_pp : strict !== null && inclusive !== null ? (inclusive - strict) * 100 : null;
    const unit = ['rules', 'conversations'].includes(row.unit) ? row.unit : metricUnit(metric);
    const label = `${pretty(row.model)} · ${row.condition}: ${metricName(metric)} strict ${percent(strict)} (known ${unit} N = ${integer(row.strict_n)}), inclusive ${percent(inclusive)} (known ${unit} N = ${integer(row.inclusive_n)}); inclusive minus strict ${signed(delta)} pp. These are known ${unit} denominators, not paired-test N.`;
    let marks = `<rect x="${plot.left}" y="${y - 12}" width="${plot.width}" height="25" fill="transparent"/>`;
    if (strict !== null && inclusive !== null) marks += `<line x1="${plot.left + strict * plot.width}" y1="${y}" x2="${plot.left + inclusive * plot.width}" y2="${y}" stroke="#b3bece" stroke-width="3"/>`;
    if (strict !== null) marks += `<circle cx="${plot.left + strict * plot.width}" cy="${y}" r="5" fill="#4263a7"/>`;
    if (inclusive !== null) {
      const x = plot.left + inclusive * plot.width;
      marks += `<path d="M ${x} ${y - 6} L ${x + 6} ${y} L ${x} ${y + 6} L ${x - 6} ${y} Z" fill="white" stroke="#dfa56a" stroke-width="2.4"/>`;
    }
    if (strict === null || inclusive === null) marks += `<text x="${plot.left + 8}" y="${y + 4}" font-size="12" fill="${MUTED}">${strict === null ? 'Strict NA' : ''}${strict === null && inclusive === null ? ' · ' : ''}${inclusive === null ? 'Inclusive NA' : ''}</text>`;
    body += `<text x="6" y="${y + 4}" font-size="12.5" fill="${TEXT}">${escape(pretty(row.model))} / ${escape(row.condition)}</text>` + mark(label, marks, `data-strict-n="${count(row.strict_n) ? row.strict_n : 'NA'}" data-inclusive-n="${count(row.inclusive_n) ? row.inclusive_n : 'NA'}"`);
    body += `<text x="${width - 8}" y="${y + 4}" text-anchor="end" font-size="12" fill="${MUTED}">${signed(delta)} pp · N ${integer(row.strict_n)} → ${integer(row.inclusive_n)}</text>`;
  });
  return svg(`${metricName(metric)} policy sensitivity`, `Strict and inclusive cell rates with their separate known ${metricUnit(metric)} denominators.`, width, height, body) + legend([['Strict · primary', '#4263a7'], ['Inclusive · sensitivity', '#dfa56a']]);
}

/** Same-trajectory policy transitions; counts are descriptive, not extra tests. */
export function transitionMatrix(data, { title = 'Strict → inclusive label transitions' } = {}) {
  const labels = data?.labels, matrix = data?.matrix;
  if (!Array.isArray(labels) || !labels.length || !Array.isArray(matrix) || matrix.length !== labels.length || matrix.some(row => !Array.isArray(row) || row.length !== labels.length)) return empty('Label transitions are unavailable.');
  const valid = matrix.flat().every(count);
  const maximum = valid ? Math.max(1, ...matrix.flat()) : 1;
  const body = labels.map((source, row) => `<tr><th scope="row">${escape(source)}</th>${labels.map((target, column) => {
    const value = matrix[row][column];
    const total = matrix[row].every(count) ? matrix[row].reduce((sum, item) => sum + item, 0) : null;
    const detail = `${source} under strict → ${target} under inclusive: ${integer(value)} trajectories; strict-row total ${integer(total)}. This compares scoring policies on the same evidence.`;
    const strength = count(value) ? Math.sqrt(value / maximum) : null;
    return `<td ${tooltip(detail)} data-count="${count(value) ? value : 'NA'}" style="background-color:${tint(strength === null ? null : -strength, 1)};${row !== column && count(value) && value ? 'box-shadow:inset 0 0 0 2px #dfa56a' : ''}">${integer(value)}</td>`;
  }).join('')}</tr>`).join('');
  return `<div class="chart-scroll" style="overflow-x:auto"><table class="heatmap-table" style="min-width:500px" aria-label="${escape(title)}"><caption>${escape(title)}</caption><thead><tr><th scope="col">Strict ↓ / inclusive →</th>${labels.map(label => `<th scope="col">${escape(label)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
