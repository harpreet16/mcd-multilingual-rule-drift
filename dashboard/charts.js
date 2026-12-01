/** Dependency-free, escaped renderers for the saved study results. */
const MODEL_LABELS = {
  llama32_3b: 'Llama 3.2-3B', qwen3_4b: 'Qwen3-4B', llama31_8b: 'Llama 3.1-8B',
  qwen3_32b: 'Qwen3-32B', llama33_70b: 'Llama 3.3-70B',
};
const OUTCOMES = [
  ['CLEAN', 'clean_conversations', '#219786'], ['RECOVERED', 'recovered_conversations', '#dfa56a'],
  ['LOST', 'lost_conversations', '#d96c73'], ['UNKNOWN', 'unknown_conversations', '#aeb9c9'],
];
const RAW = [
  ['Pass', 'raw_rule_turns_pass', '#219786'], ['Fail', 'raw_rule_turns_fail', '#d96c73'],
  ['Skipped: English-only rule, Hindi reply', 'rule_turns_na_language', '#b5a2cf'], ['Skipped: judge said not applicable', 'rule_turns_na_judge', '#8ab5d0'],
  ['Could not be graded', 'rule_turns_ungraded', '#b4bfce'],
];
const TEXT = '#324158';
const MUTED = '#718096';
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const finite = value => typeof value === 'number' && Number.isFinite(value);
const probability = value => finite(value) && value >= 0 && value <= 1;
const count = value => Number.isSafeInteger(value) && value >= 0;
const pretty = value => Object.hasOwn(MODEL_LABELS, value) ? MODEL_LABELS[value] : String(value ?? 'Unknown model');
const records = value => Array.isArray(value) ? value.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : [];
const percent = value => probability(value) ? `${(value * 100).toFixed(1)}%` : 'NA';
const integer = value => count(value) ? value.toLocaleString('en-US') : 'NA';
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
    body += `<text x="6" y="${y + 18}" font-size="12.5" fill="${TEXT}">${escape(pretty(cell.model))} / ${escape(shortName(cell.condition))}</text>`;
    const parts = validPartition(cell, OUTCOMES, 'conversations');
    if (!parts || !parts.total) {
      body += `<text x="${plot.left + 8}" y="${y + 18}" font-size="13" fill="${MUTED}">NA</text>`;
      return;
    }
    let left = plot.left;
    OUTCOMES.forEach(([label, key, color], index) => {
      const value = parts.values[index], fraction = value / parts.total, length = fraction * plot.width;
      const description = `${pretty(cell.model)} · ${shortName(cell.condition)}: ${label} ${integer(value)} / ${integer(parts.total)} conversations (${percent(fraction)}). UNKNOWN remains in the denominator.`;
      body += mark(description, `<rect x="${left}" y="${y + 2}" width="${length}" height="24" fill="${color}"/>${fraction >= .19 ? `<text x="${left + length / 2}" y="${y + 19}" text-anchor="middle" font-size="12" fill="#172030">${value} (${Math.round(fraction * 100)}%)</text>` : ''}`,
        `data-kind="${key}" data-count="${value}" data-total="${parts.total}"`);
      left += length;
    });
  });
  return svg('Conversation outcome composition', 'All conversations are retained in each row, including UNKNOWN outcomes.', width, height, body) + legend(OUTCOMES.map(([label, , color]) => [label, color]));
}


const SHORT_NAMES = { EN: 'EN → EN → EN', EN_HI_EN: 'EN → HI → EN', HI_EN_HI: 'HI → EN → HI', HI_ALL: 'HI → HI → HI' };
const shortName = condition => Object.hasOwn(SHORT_NAMES, condition) ? SHORT_NAMES[condition] : String(condition);

