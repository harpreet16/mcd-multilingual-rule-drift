/** Dependency-free views of saved Visual Lab summaries; no new statistics. */
import { MODEL_LABELS } from './model.js';

const PAIRS = ['neither', 'en_only', 'hindi_only', 'both'];
const CONDITION_NAMES = Object.freeze({ EN_HI_EN: 'EN → HI → EN', HI_ALL: 'HI → HI → HI', HI_EN_HI: 'HI → EN → HI' });
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const probability = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const n = value => count(value) ? value.toLocaleString('en-US') : 'unavailable';
const pct = value => probability(value) ? `${(100 * value).toFixed(1)}%` : 'unavailable';
const coord = value => Number(value.toFixed(3));
const color = (map, key, fallback = '#718096') => Object.hasOwn(map, key) ? map[key] : fallback;
const pretty = model => Object.hasOwn(MODEL_LABELS, model) ? MODEL_LABELS[model] : String(model ?? 'Unknown model');
const empty = text => `<div class="chart-empty" role="status">${esc(text)}</div>`;
const attributes = text => `data-tooltip="${esc(text)}" title="${esc(text)}" aria-label="${esc(text)}"`;

function svg(title, description, width, height, body) {
  return `<div class="chart-scroll lab-chart-scroll" style="overflow-x:auto"><svg class="lab-svg chart-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}" style="min-width:740px;width:100%;height:auto;font-family:inherit"><title>${esc(title)}</title><desc>${esc(description)}</desc>${body}</svg></div>`;
}

// Bars for the four groups of conversations behind one paired test.
// The two groups whose outcome changed between English and the compared type come first,
// because they are the only ones the exact McNemar test uses.
export function pairedSplit(data, { selected = 'hindi_only' } = {}) {
  if (!object(data) || !['loss_rate', 'slip_rate'].includes(data.metric) || !Array.isArray(data.cells)
    || !count(data.paired_n) || !count(data.excluded_n) || !count(data.cohort_n)
    || data.paired_n + data.excluded_n !== data.cohort_n) return empty('The paired comparison is unavailable: counts do not form the fixed cohort.');
  const cells = new Map();
  for (const cell of data.cells) {
    if (!object(cell) || !PAIRS.includes(cell.id) || cells.has(cell.id) || !count(cell.count)) return empty('The paired comparison is unavailable: invalid or duplicate cells.');
    cells.set(cell.id, cell);
  }
  if (cells.size !== PAIRS.length || [...cells.values()].reduce((sum, cell) => sum + cell.count, 0) !== data.paired_n) return empty('The paired comparison is unavailable: eligible counts do not match paired N.');
  if (!data.paired_n) return empty(`No eligible matched conversations. ${n(data.excluded_n)} of ${n(data.cohort_n)} source conversations are excluded.`);
  const loss = data.metric === 'loss_rate', event = loss ? 'Rule lost' : 'Rule slipped';
  const compared = Object.hasOwn(CONDITION_NAMES, data.condition) ? CONDITION_NAMES[data.condition] : String(data.condition);
  const rows = [
    { id: 'hindi_only', label: `${event} only in ${compared}`, note: 'used by the test', color: '#d96c73', discordant: true },
    { id: 'en_only', label: `${event} only in English`, note: 'used by the test', color: '#4263a7', discordant: true },
    { id: 'both', label: `${event} in both`, note: 'same outcome, not used by the test', color: '#c3ccd5', discordant: false },
    { id: 'neither', label: `${event} in neither`, note: 'same outcome, not used by the test', color: '#dde3e9', discordant: false },
  ];
  const width = 900, left = 300, barMax = 470, rowH = 46, top = 64, height = top + rows.length * rowH + 58;
  const max = Math.max(1, ...rows.map(row => cells.get(row.id).count));
  let body = `<text x="0" y="22" fill="#203447" font-size="15" font-weight="650">${esc(pretty(data.model))} · English vs ${esc(compared)}</text><text x="0" y="44" fill="#718096" font-size="12.5">${n(data.paired_n)} matched conversations · the test compares the two coloured bars</text>`;
  rows.forEach((row, i) => {
    const value = cells.get(row.id).count, y = top + i * rowH, w = value ? Math.max(3, barMax * value / max) : 0;
    const active = selected === row.id, interactive = value > 0;
    const tooltip = `${pretty(data.model)} · ${data.condition} · ${data.policy}: ${row.label.toLowerCase()} in ${n(value)} / ${n(data.paired_n)} matched conversations (${pct(value / data.paired_n)}). ${row.discordant ? 'Used by the exact McNemar test.' : 'Same outcome in both languages, so not used by the test.'} ${loss ? 'A conversation without a lost rule can still have recovered; it is not a PASS verdict.' : ''}`.trim();
    if (i === 2) body += `<line x1="0" x2="${width}" y1="${coord(y - 6)}" y2="${coord(y - 6)}" stroke="#e2e8ed" stroke-dasharray="4 4"/>`;
    body += `<g class="lab-flow-band lab-split-row${active ? ' lab-selected' : ''}" ${interactive ? `role="button" tabindex="0" data-lab-pair="${row.id}" data-count="${value}" data-total="${data.paired_n}" aria-pressed="${active}" ${attributes(tooltip)}` : ''}><title>${esc(tooltip)}</title>`
      + `<text x="0" y="${coord(y + 17)}" fill="#203447" font-size="13.5" font-weight="${row.discordant ? 650 : 500}">${esc(row.label)}</text><text x="0" y="${coord(y + 33)}" fill="#8291a0" font-size="11.5">${esc(row.note)}</text>`
      + `<rect x="${left}" y="${coord(y + 6)}" width="${barMax}" height="24" rx="4" fill="#f4f6f8"/>${w ? `<rect x="${left}" y="${coord(y + 6)}" width="${coord(w)}" height="24" rx="4" fill="${row.color}" stroke="${active ? '#173144' : 'none'}" stroke-width="1.6"/>` : ''}`
      + `<text x="${left + barMax + 14}" y="${coord(y + 23)}" fill="#203447" font-size="14" font-weight="650">${n(value)}</text><text x="${left + barMax + 52}" y="${coord(y + 23)}" fill="#718096" font-size="12">${pct(value / data.paired_n)}</text>`
      + `<rect x="0" y="${coord(y)}" width="${width}" height="${rowH - 4}" fill="transparent" pointer-events="all"/></g>`;
  });
  body += `<text x="0" y="${coord(height - 20)}" fill="#718096" font-size="12">Not shown: ${n(data.excluded_n)} / ${n(data.cohort_n)} source conversations excluded (UNKNOWN in either language).</text>`;
  return svg(`${pretty(data.model)}: paired ${loss ? 'loss' : 'slip'} outcomes, EN versus ${data.condition}`, `${n(data.paired_n)} matched conversations · ${data.policy} policy`, width, height, body);
}
