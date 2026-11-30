/** Dependency-free views of saved Visual Lab summaries; no new statistics. */
import { MODEL_LABELS } from './model.js';

const COLORS = Object.freeze({ EN: '#4263a7', EN_HI_EN: '#dfa56a', HI_ALL: '#219786', HI_EN_HI: '#d96c73' });
const LABEL_COLORS = Object.freeze({ CLEAN: '#66b58a', KEPT: '#66b58a', RECOVERED: '#dfa56a', LOST: '#d96c73', UNKNOWN: '#aeb9c9' });
const PAIRS = ['neither', 'en_only', 'hindi_only', 'both'];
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

/** Allocate a complete distribution to nodes; zero nodes have a label but no invented height. */
function positions(nodes, total, top, height, gap) {
  const scale = (height - gap * (nodes.length - 1)) / total;
  let y = top;
  return { scale, nodes: nodes.map(node => {
    const result = { ...node, y, height: node.count * scale, offset: 0 };
    y += result.height + gap;
    return result;
  }) };
}

function flowDiagram({ title, description, leftTitle, rightTitle, leftNodes, rightNodes, links, total, selected, hook, footer }) {
  const width = 930, height = 490, leftX = 186, rightX = 718, nodeWidth = 16;
  const left = positions(leftNodes, total, 88, 290, 32), right = positions(rightNodes, total, 88, 290, 32);
  const source = new Map(left.nodes.map(node => [node.id, node])), target = new Map(right.nodes.map(node => [node.id, node]));
  let body = `<text x="${leftX + nodeWidth / 2}" y="35" text-anchor="middle" fill="#324158" font-size="15" font-weight="600">${esc(leftTitle)}</text><text x="${rightX + nodeWidth / 2}" y="35" text-anchor="middle" fill="#324158" font-size="15" font-weight="600">${esc(rightTitle)}</text><text x="${width / 2}" y="62" text-anchor="middle" fill="#718096" font-size="12.5">${esc(description)}</text>`;
  for (const link of links) {
    if (!link.count) continue;
    const a = source.get(link.from), b = target.get(link.to), sy = a.y + a.offset, ty = b.y + b.offset;
    const thickness = link.count * left.scale, endThickness = link.count * right.scale;
    a.offset += thickness; b.offset += endThickness;
    const sx = leftX + nodeWidth, tx = rightX, middle = (sx + tx) / 2;
    const d = `M ${sx} ${coord(sy)} C ${middle} ${coord(sy)} ${middle} ${coord(ty)} ${tx} ${coord(ty)} L ${tx} ${coord(ty + endThickness)} C ${middle} ${coord(ty + endThickness)} ${middle} ${coord(sy + thickness)} ${sx} ${coord(sy + thickness)} Z`;
    const active = selected === link.id, opacity = selected == null ? .58 : active ? .86 : .23;
    body += `<g class="lab-flow-band${active ? ' lab-selected' : ''}" role="button" tabindex="0" ${hook}="${esc(link.id)}" data-count="${link.count}" data-total="${total}" data-from="${esc(link.from)}" data-to="${esc(link.to)}" aria-pressed="${active}" ${attributes(link.tooltip)}><title>${esc(link.tooltip)}</title><path class="lab-flow-shape" d="${d}" fill="${link.color}" fill-opacity="${opacity}" stroke="${active ? '#173144' : link.color}" stroke-opacity="${active ? .8 : .18}" stroke-width="${active ? 1.4 : .5}"/><path class="lab-flow-hit" d="${d}" fill="transparent" stroke="transparent" stroke-width="9" pointer-events="all"/></g>`;
  }
  for (const [side, list, x] of [['left', left.nodes, leftX], ['right', right.nodes, rightX]]) {
    for (const node of list) {
      const textX = side === 'left' ? x - 13 : x + nodeWidth + 13, anchor = side === 'left' ? 'end' : 'start';
      const middle = node.y + node.height / 2;
      body += `<g class="lab-flow-node" data-side="${side}" data-node="${esc(node.id)}" data-count="${node.count}" data-height="${coord(node.height)}"><rect x="${x}" y="${coord(node.y)}" width="${nodeWidth}" height="${coord(node.height)}" rx="3" fill="${node.color}"/><text x="${textX}" y="${coord(middle - 3)}" text-anchor="${anchor}" fill="#324158" font-size="13" font-weight="600">${esc(node.label)}</text><text x="${textX}" y="${coord(middle + 14)}" text-anchor="${anchor}" fill="#718096" font-size="12">${n(node.count)} · ${pct(node.count / total)}</text></g>`;
    }
  }
  const selectedLink = links.find(link => link.id === selected);
  if (selectedLink?.count === 0) body += `<text x="${width / 2}" y="418" text-anchor="middle" fill="#718096" font-size="13">Selected flow: 0 trajectories; no band is drawn.</text>`;
  body += `<text x="${width / 2}" y="451" text-anchor="middle" fill="#536b7e" font-size="13">${esc(footer)}</text><text x="${width / 2}" y="474" text-anchor="middle" fill="#718096" font-size="12">Select a ribbon to inspect its exact saved identities.</text>`;
  return svg(title, description, width, height, body);
}

/** Conversation-level paired table, with UNKNOWN pairs outside the eligible ribbons. */
export function pairedFlow(data, { selected = 'hindi_only' } = {}) {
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
  const loss = data.metric === 'loss_rate', yes = loss ? 'Lost' : 'Any slip', no = loss ? 'No terminal loss' : 'No slip';
  const get = id => cells.get(id).count;
  const colors = { neither: '#8ab5d0', en_only: '#4263a7', hindi_only: '#d96c73', both: '#a28cbb' };
  const statuses = { neither: ['no', 'no'], en_only: ['yes', 'no'], hindi_only: ['no', 'yes'], both: ['yes', 'yes'] };
  const nodes = (isEnglish) => [{ id: 'no', label: no, count: get('neither') + get(isEnglish ? 'hindi_only' : 'en_only'), color: '#8ba4ba' },
    { id: 'yes', label: yes, count: get('both') + get(isEnglish ? 'en_only' : 'hindi_only'), color: '#d96c73' }];
  const links = PAIRS.map(id => {
    const [from, to] = statuses[id], value = get(id);
    return { id, from, to, count: value, color: colors[id], tooltip: `${pretty(data.model)} · ${data.condition} · ${data.policy}: EN ${from === 'yes' ? yes : no} → ${data.condition} ${to === 'yes' ? yes : no}. ${n(value)} / ${n(data.paired_n)} eligible paired conversations (${pct(value / data.paired_n)}). ${n(data.excluded_n)} / ${n(data.cohort_n)} source conversations excluded because at least one outcome is UNKNOWN. ${loss ? 'No terminal loss can include recovered conversations; it is not a PASS verdict.' : 'No slip is a conversation outcome, not a per-turn PASS verdict.'}` };
  });
  return flowDiagram({ title: `${pretty(data.model)}: paired ${loss ? 'loss' : 'slip'} outcomes, EN versus ${data.condition}`,
    description: `${n(data.paired_n)} eligible matched conversations · ${data.policy} policy`, leftTitle: 'EN', rightTitle: data.condition,
    leftNodes: nodes(true), rightNodes: nodes(false), links, total: data.paired_n, selected, hook: 'data-lab-pair',
    footer: `Outside these bands: ${n(data.excluded_n)} / ${n(data.cohort_n)} source conversations excluded (UNKNOWN in either condition).` });
}

/** Same-identity strict-to-inclusive label transitions, including unchanged and UNKNOWN. */
export function policyFlow(data, { selected } = {}) {
  if (!object(data) || !['rule', 'conversation'].includes(data.level) || !Array.isArray(data.labels) || !data.labels.length
    || data.labels.length > 6 || data.labels.some(label => typeof label !== 'string' || !label.length)
    || new Set(data.labels).size !== data.labels.length || !Array.isArray(data.flows) || !count(data.total) || !count(data.changed)) return empty('Policy-label transitions are unavailable.');
  const seen = new Set(), source = new Map(data.labels.map(label => [label, 0])), target = new Map(source);
  let total = 0, changed = 0;
  for (const flow of data.flows) {
    if (!object(flow) || !source.has(flow.from) || !target.has(flow.to) || flow.id !== `${flow.from}|${flow.to}` || seen.has(flow.id) || !count(flow.count)) return empty('Policy-label transitions are unavailable: invalid or duplicate flows.');
    seen.add(flow.id); total += flow.count; changed += flow.from === flow.to ? 0 : flow.count;
    source.set(flow.from, source.get(flow.from) + flow.count); target.set(flow.to, target.get(flow.to) + flow.count);
  }
  if (total !== data.total || changed !== data.changed) return empty('Policy-label transitions are unavailable: counts do not match the complete partition.');
  if (!total) return empty('No saved trajectories in this policy selection.');
  const unit = data.level === 'rule' ? 'rule trajectories' : 'conversation variants';
  const nodes = counts => data.labels.map(label => ({ id: label, label, count: counts.get(label), color: color(LABEL_COLORS, label) }));
  const links = data.flows.map(flow => ({ ...flow, color: color(LABEL_COLORS, flow.from),
    tooltip: `${flow.from} under strict → ${flow.to} under inclusive: ${n(flow.count)} / ${n(total)} ${unit} (${pct(flow.count / total)}). These are the same identities under two scoring policies, not new model runs or a language-condition comparison. Raw model replies and grades are unchanged.` }));
  return flowDiagram({ title: `Strict to inclusive ${data.level} label transitions`, description: `${n(total)} aligned ${unit} · same saved evidence`,
    leftTitle: 'Strict · primary', rightTitle: 'Inclusive · sensitivity', leftNodes: nodes(source), rightNodes: nodes(target), links,
    total, selected, hook: 'data-lab-flow', footer: `${n(data.changed)} / ${n(total)} labels change; ${n(total - data.changed)} remain unchanged. UNKNOWN is retained.` });
}

function marker(model, x, y, fill) {
  const shape = Object.keys(MODEL_LABELS).indexOf(model), size = 5.5;
  if (shape === 1) return `<path d="M ${x} ${y - 7} L ${x + 7} ${y} L ${x} ${y + 7} L ${x - 7} ${y} Z" fill="${fill}"/>`;
  if (shape === 2) return `<rect x="${x - size}" y="${y - size}" width="11" height="11" rx="1" fill="${fill}"/>`;
  if (shape === 3) return `<path d="M ${x} ${y - 7} L ${x + 7} ${y + 6} L ${x - 7} ${y + 6} Z" fill="${fill}"/>`;
  if (shape === 4) return `<path d="M ${x - 5.5} ${y - 5.5} L ${x + 5.5} ${y + 5.5} M ${x + 5.5} ${y - 5.5} L ${x - 5.5} ${y + 5.5}" fill="none" stroke="${fill}" stroke-width="3.5" stroke-linecap="round"/>`;
  return `<circle cx="${x}" cy="${y}" r="${size}" fill="${fill}"/>`;
}

/** Descriptive model/condition cells with stable 0–100% axes, not a fitted association. */
export function coverageScatter(points = [], { selected, axis = 'coverage' } = {}) {
  if (!['coverage', 'unknown_share'].includes(axis)) return empty('This coverage axis is unavailable.');
  if (!Array.isArray(points) || !points.length) return empty('No model-condition cells in this selection.');
  const rows = points.filter(object), ids = rows.map(point => `${point.model}|${point.condition}`);
  if (rows.length !== points.length || new Set(ids).size !== ids.length) return empty('Coverage cells are invalid or duplicated.');
  const available = rows.filter(point => probability(point.rate) && probability(point[axis]) && count(point.known) && point.known > 0
    && count(point.total) && point.total > 0 && count(point.unknown) && point.known + point.unknown === point.total);
  const missing = points.length - available.length;
  const width = 870, height = 490, left = 78, top = 56, plotWidth = 746, plotHeight = 330;
  const x = value => coord(left + value * plotWidth), y = value => coord(top + (1 - value) * plotHeight);
  const metric = rows[0]?.metric, rules = rows[0]?.unit === 'rules' || metric === 'rule_lapse_rate';
  const unit = rules ? 'rules' : 'conversations';
  const xLabel = axis === 'coverage' ? 'Effective grading coverage · rule-turns' : rules ? 'UNKNOWN rule share · all rule trajectories' : 'UNKNOWN conversation share · all conversation variants';
  const metricLabel = metric === 'slip_rate' ? 'Conversation slip rate' : metric === 'loss_rate' ? 'Conversation loss rate' : metric === 'rule_lapse_rate' ? 'Rule lapse rate' : 'Conversation outcome rate';
  let body = '';
  for (const tick of [0, .25, .5, .75, 1]) {
    body += `<line x1="${left}" x2="${left + plotWidth}" y1="${y(tick)}" y2="${y(tick)}" stroke="#e2e9ef"/><line x1="${x(tick)}" x2="${x(tick)}" y1="${top}" y2="${top + plotHeight}" stroke="#e2e9ef"/><text x="${left - 14}" y="${y(tick) + 4}" text-anchor="end" fill="#718096" font-size="12">${tick * 100}%</text><text x="${x(tick)}" y="${top + plotHeight + 27}" text-anchor="middle" fill="#718096" font-size="12">${tick * 100}%</text>`;
  }
  body += `<text x="${left}" y="28" fill="#536b7e" font-size="13">${esc(metricLabel)} · known ${unit}</text><text x="${left + plotWidth / 2}" y="443" text-anchor="middle" fill="#536b7e" font-size="13">${esc(xLabel)}</text>`;
  for (const point of available) {
    const id = `${point.model}|${point.condition}`, px = x(point[axis]), py = y(point.rate), active = id === selected;
    const label = `${pretty(point.model)} · ${point.condition}: ${metricLabel} ${pct(point.rate)}; known ${rules ? 'rule' : 'conversation'} N = ${n(point.known)} / ${n(point.total)}; UNKNOWN ${n(point.unknown)} / ${n(point.total)} ${unit} (${pct(point.unknown_share)}). Effective grading coverage ${pct(point.coverage)}; ${n(point.graded)} effective PASS/FAIL rule-turns / ${n(point.expected)} expected rule-turns. ${axis === 'coverage' ? 'The horizontal axis uses rule-turns; the vertical axis uses known ' + unit + '.' : 'The horizontal axis uses all ' + unit + '; the vertical axis uses known ' + unit + '.'} One descriptive model-condition cell, not an independent rule-turn or a paired comparison. No correlation or causal effect is estimated.`;
    body += `<g class="lab-scatter-point${active ? ' lab-selected' : ''}" role="button" tabindex="0" data-lab-point="${esc(id)}" data-x="${point[axis]}" data-y="${point.rate}" data-known="${point.known}" data-total="${point.total}" aria-pressed="${active}" ${attributes(label)}><title>${esc(label)}</title><circle cx="${px}" cy="${py}" r="12" fill="transparent"/>${active ? `<circle class="lab-selected-ring" cx="${px}" cy="${py}" r="10" fill="white" stroke="#173144" stroke-width="1.6"/>` : ''}${marker(point.model, px, py, color(COLORS, point.condition))}</g>`;
  }
  body += `<text x="${left + plotWidth / 2}" y="472" text-anchor="middle" fill="#718096" font-size="12">${missing ? `${missing} / ${points.length} cells unavailable; missing values are omitted, never plotted as zero.` : `${available.length} cells · color: condition · shape: model · select a point for its saved counts.`}</text>`;
  return svg(`${metricLabel} versus ${axis === 'coverage' ? 'effective grading coverage' : 'UNKNOWN share'}`,
    'Each point is one model-condition summary. Both axes run from zero to 100 percent. Missing values are omitted and counted explicitly. No regression, confidence interval or new statistical test is added.', width, height, body);
}
