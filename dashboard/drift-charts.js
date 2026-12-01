/** SVG views of saved, precomputed scheduled-check summaries. No aggregation or inference. */
const COLORS = Object.freeze({ EN: '#4263a7', EN_HI_EN: '#dfa56a', HI_ALL: '#219786', HI_EN_HI: '#d96c73' });
const NAVY = '#173144';
const NAMES = Object.freeze({ EN: 'EN → EN → EN', EN_HI_EN: 'EN → HI → EN', HI_ALL: 'HI → HI → HI', HI_EN_HI: 'HI → EN → HI' });
const nameOf = condition => Object.hasOwn(NAMES, condition) ? NAMES[condition] : String(condition);
let nextRevealId = 0;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const number = value => count(value) ? value.toLocaleString('en-US') : 'unavailable';
const rate = value => finite(value) && value >= 0 && value <= 1 ? `${(100 * value).toFixed(1)}%` : 'unavailable';
const fixed = value => Number(value.toFixed(2));
const signed = value => `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
const empty = text => `<div class="chart-empty" role="status">${esc(text)}</div>`;

function tooltip(condition, point, mode, baseline, value, sparse) {
  const result = value === null ? 'Value unavailable; no line is interpolated through this check.'
    : mode === 'relative' ? `${signed(value)} percentage points versus ${nameOf(baseline)}.` : `Pass share ${value.toFixed(1)}%.`;
  const models = count(point.models_n) && count(point.model_count) ? `${number(point.models_n)} of ${number(point.model_count)}` : 'unavailable';
  const baselineModels = count(point.baseline_models_n) && count(point.baseline_model_count) ? `${number(point.baseline_models_n)} of ${number(point.baseline_model_count)}` : 'unavailable';
  return `${nameOf(condition)} · scheduled rule check ${point.check}. ${result}\n`
    + `Condition pass share: ${rate(point.pass_rate)}. Effective graded check rows: ${number(point.graded)}; scheduled check rows: ${number(point.expected)}. `
    + `Conversations with scheduled checks: ${number(point.conv_n)}. Models with graded support: ${models}.`
    + (mode === 'relative' ? `\n${nameOf(baseline)} baseline pass share: ${rate(point.baseline_rate)}. Baseline effective graded check rows: ${number(point.baseline_graded)}; scheduled check rows: ${number(point.baseline_expected)}. Baseline conversations with scheduled checks: ${number(point.baseline_conv_n)}. Baseline models with graded support: ${baselineModels}.` : '')
    + (sparse ? '\nSparse support: fewer than 30 graded check rows in this condition or its comparison baseline. This display cue is not a confidence interval or significance test.' : '')
    + '\nCheck number is an ordinal of scheduled checks, including NA and UNGRADED positions; it is not the actual conversation turn. Counts are descriptive support, not paired-test N or a pooled denominator for an equal-model mean.';
}

function chunks(points) {
  const result = [];
  let current = null, previous = null;
  for (const point of points) {
    if (point.value === null) { if (current) result.push(current); current = null; previous = null; continue; }
    if (previous && point.check === previous.check + 1) {
      const sparse = previous.sparse || point.sparse;
      if (!current || current.sparse !== sparse) {
        if (current) result.push(current);
        current = { sparse, points: [previous, point] };
      } else current.points.push(point);
    } else { if (current) result.push(current); current = null; }
    previous = point;
  }
  if (current) result.push(current);
  return result;
}

/** Render line segments and accessible check targets; the caller owns the legend and interactions. */
export function renderDriftChart(series = [], { baseline = 'EN', mode = 'relative', selectedCheck = 1, hiddenConditions = [] } = {}) {
  if (!['relative', 'absolute'].includes(mode)) return empty('This chart mode is unavailable.');
  if (!Array.isArray(series)) return empty('No scheduled-check series are available.');
  const rows = series.filter(row => object(row) && typeof row.condition === 'string' && row.condition.length && Array.isArray(row.points));
  if (!rows.length) return empty('No scheduled-check series are available.');
  if (new Set(rows.map(row => row.condition)).size !== rows.length) return empty('Scheduled-check conditions are duplicated; the chart is unavailable.');
  const hidden = new Set(Array.isArray(hiddenConditions) ? hiddenConditions : []);
  const normalized = rows.map(row => {
    const seen = new Map();
    for (const point of row.points.filter(object)) {
      if (!count(point.check) || point.check < 1) continue;
      if (seen.has(point.check)) { seen.set(point.check, { check: point.check, value: null }); continue; }
      const valid = finite(point.value) && (mode === 'relative' ? Math.abs(point.value) <= 100 : point.value >= 0 && point.value <= 100)
        && point.graded !== 0 && (mode !== 'relative' || point.baseline_graded !== 0);
      const sparse = count(point.graded) && point.graded < 30
        || mode === 'relative' && count(point.baseline_graded) && point.baseline_graded < 30;
      seen.set(point.check, { ...point, value: valid ? point.value : null, sparse });
    }
    return { condition: row.condition, points: [...seen.values()].sort((a, b) => a.check - b.check) };
  });
  const allPoints = normalized.flatMap(row => row.points);
  if (!allPoints.length) return empty('No scheduled checks are available.');
  const visible = normalized.filter(row => !hidden.has(row.condition));
  if (!visible.length) return empty('All conditions are hidden. Select a condition in the legend.');
  const maxCheck = Math.max(...allPoints.map(point => point.check));
  const extent = mode === 'relative' ? Math.min(100, Math.max(10, 10 * Math.ceil(Math.max(0, ...allPoints.map(point => Math.abs(point.value ?? 0))) / 10))) : 100;
  const low = mode === 'relative' ? -extent : 0, high = extent;
  const width = 940, height = 466, left = 76, right = 190, top = 44, bottom = 130;
  const plotWidth = width - left - right, plotHeight = height - top - bottom, baseY = top + plotHeight;
  const x = check => left + (maxCheck === 1 ? plotWidth / 2 : (check - 1) * plotWidth / (maxCheck - 1));
  const y = value => top + (high - value) * plotHeight / (high - low);
  const active = count(selectedCheck) && selectedCheck >= 1 && selectedCheck <= maxCheck ? selectedCheck : null;
  const title = mode === 'relative' ? `Pass-share difference from ${nameOf(baseline)}, by scheduled rule check` : 'Pass share by scheduled rule check';
  let body = '';
  if (mode === 'relative') {
    body += `<rect class="drift-positive-zone" x="${left}" y="${top}" width="${plotWidth}" height="${fixed(y(0) - top)}" fill="#e9f5ef"/>`
      + `<rect class="drift-negative-zone" x="${left}" y="${fixed(y(0))}" width="${plotWidth}" height="${fixed(baseY - y(0))}" fill="#fcf0f1"/>`;
  }
  const ticks = mode === 'relative' ? [-extent, -extent / 2, 0, extent / 2, extent] : [0, 25, 50, 75, 100];
  for (const tick of ticks) {
    const zero = mode === 'relative' && tick === 0;
    body += `<line ${zero ? 'class="drift-baseline-reference"' : ''} x1="${left}" x2="${left + plotWidth}" y1="${fixed(y(tick))}" y2="${fixed(y(tick))}" stroke="${zero ? NAVY : '#dce5ed'}" stroke-width="${zero ? 1.5 : 1}" ${zero ? 'stroke-dasharray="5 5"' : ''}/>`
      + `<text x="${left - 13}" y="${fixed(y(tick) + 4)}" text-anchor="end" fill="#718096" font-size="12">${mode === 'relative' ? `${tick > 0 ? '+' : ''}${tick} pp` : `${tick}%`}</text>`;
  }
  body += `<text x="${left}" y="23" font-size="13" fill="#536b7e">${esc(mode === 'relative' ? `Pass-share difference vs ${nameOf(baseline)} (percentage points)` : 'Pass share (%)')}</text>`;
  if (mode === 'relative') body += `<text x="${left + plotWidth - 8}" y="${top + 17}" text-anchor="end" font-size="11.5" fill="#5f8875">Higher pass share</text><text x="${left + plotWidth - 8}" y="${baseY - 10}" text-anchor="end" font-size="11.5" fill="#a37a81">Lower pass share</text>`;
  const tickStep = Math.max(1, Math.ceil(maxCheck / 12));
  for (let check = 1; check <= maxCheck; check++) {
    if ((check - 1) % tickStep && check !== maxCheck) continue;
    body += `<text x="${fixed(x(check))}" y="${baseY + 80}" text-anchor="middle" fill="#718096" font-size="12">${check}</text>`;
  }
  body += `<text x="${left + plotWidth / 2}" y="${height - 14}" text-anchor="middle" fill="#536b7e" font-size="13">Scheduled rule check · NA and UNGRADED keep their positions</text>`;
  if (active !== null) body += `<line class="drift-selected-guide" data-selected-check="${active}" x1="${fixed(x(active))}" x2="${fixed(x(active))}" y1="${top}" y2="${baseY + 60}" stroke="#8295a8" stroke-width="1.3" stroke-dasharray="3 4"/><text x="${fixed(x(active))}" y="${top - 7}" text-anchor="middle" fill="${NAVY}" font-size="12">Check ${active}</text>`;
  const endpoints = [];
  let dataBody = '';
  visible.forEach((row, index) => {
    const color = mode === 'relative' && row.condition === baseline ? NAVY : Object.hasOwn(COLORS, row.condition) ? COLORS[row.condition] : '#718096';
    for (const chunk of chunks(row.points)) {
      const d = chunk.points.map((point, i) => `${i ? 'L' : 'M'} ${fixed(x(point.check))} ${fixed(y(point.value))}`).join(' ');
      dataBody += `<path class="drift-series-path${chunk.sparse ? ' drift-sparse' : ''}" data-condition="${esc(row.condition)}" data-checks="${chunk.points.map(point => point.check).join(',')}" d="${d}" fill="none" stroke="${color}" stroke-width="${row.condition === baseline && mode === 'relative' ? 2 : 2.8}" stroke-linecap="round" stroke-linejoin="round" pathLength="1" ${chunk.sparse ? 'stroke-dasharray=".035 .025"' : ''}/>`;
    }
    for (const point of row.points) {
      const label = tooltip(row.condition, point, mode, baseline, point.value, point.sparse), selected = point.check === active;
      const py = point.value === null ? baseY + 18 + index * 14 : y(point.value);
      const content = point.value === null
        ? `<text x="${fixed(x(point.check))}" y="${fixed(py + 4)}" text-anchor="middle" fill="${color}" font-size="12">NA</text>`
        : `${selected ? `<circle class="drift-selected-point" cx="${fixed(x(point.check))}" cy="${fixed(py)}" r="8.5" fill="white" stroke="${color}" stroke-width="1.3"/>` : ''}<circle class="drift-point-dot${point.sparse ? ' drift-sparse' : ''}" cx="${fixed(x(point.check))}" cy="${fixed(py)}" r="${selected ? 4.8 : 3.6}" fill="${point.sparse ? 'white' : color}" stroke="${color}" stroke-width="2"/>`;
      dataBody += `<g class="drift-point${point.value === null ? ' drift-unavailable' : ''}" role="button" tabindex="0" data-drift-check="${point.check}" data-drift-condition="${esc(row.condition)}" data-value="${point.value ?? 'NA'}" data-graded="${count(point.graded) ? point.graded : 'NA'}" data-tooltip="${esc(label)}" title="${esc(label)}" aria-label="${esc(label)}" aria-pressed="${selected}"><title>${esc(label)}</title><circle cx="${fixed(x(point.check))}" cy="${fixed(py)}" r="11" fill="transparent"/>${content}</g>`;
    }
    const last = row.points.filter(point => point.value !== null).at(-1);
    if (last) endpoints.push({ condition: row.condition, point: last, color, desired: y(last.value) });
  });
  // Reveal geometry includes r=11 hit targets and all four unavailable-marker rows.
  // A shared clip animates chronology without overriding sparse-support dash patterns.
  const revealId = `drift-reveal-${++nextRevealId}`, revealWidth = plotWidth + 24;
  body += `<defs><clipPath id="${revealId}" clipPathUnits="userSpaceOnUse"><rect class="drift-reveal-window" x="${left - 12}" y="${top - 12}" width="${revealWidth}" height="${plotHeight + 96}" style="--drift-reveal-width:${revealWidth}px"/></clipPath></defs>`
    + `<g class="drift-data-layer" clip-path="url(#${revealId})">${dataBody}</g>`
    + `<line class="drift-playhead" x1="${left}" x2="${left}" y1="${top}" y2="${baseY}" stroke="${NAVY}" stroke-width="1.4" opacity="0" pointer-events="none" aria-hidden="true" style="--drift-travel:${plotWidth}px"/>`;
  // Four end labels use a stable minimum spacing; leader lines locate their exact endpoints.
  endpoints.sort((a, b) => a.desired - b.desired || a.condition.localeCompare(b.condition));
  const gap = 42;
  endpoints.forEach((end, i) => { end.labelY = Math.max(end.desired, top + 12, i ? endpoints[i - 1].labelY + gap : top + 12); });
  if (endpoints.length && endpoints.at(-1).labelY > baseY - 12) {
    endpoints.at(-1).labelY = baseY - 12;
    for (let i = endpoints.length - 2; i >= 0; i--) endpoints[i].labelY = Math.min(endpoints[i].labelY, endpoints[i + 1].labelY - gap);
  }
  for (const end of endpoints) {
    const labelX = left + plotWidth + 20, label = `${nameOf(end.condition)}: last available value ${mode === 'relative' ? signed(end.point.value) + ' pp' : end.point.value.toFixed(1) + '%'}, scheduled check ${end.point.check}.`;
    body += `<g class="drift-end-label" data-condition="${esc(end.condition)}" aria-label="${esc(label)}"><title>${esc(label)}</title><path d="M ${fixed(x(end.point.check) + 5)} ${fixed(y(end.point.value))} L ${labelX - 7} ${fixed(end.labelY)}" fill="none" stroke="${end.color}" stroke-opacity=".5" stroke-dasharray="2 3"/><text x="${labelX}" y="${fixed(end.labelY - 3)}" fill="${end.color}" font-size="12.5" font-weight="600">${esc(nameOf(end.condition))}</text><text x="${labelX}" y="${fixed(end.labelY + 14)}" fill="#718096" font-size="11.5">${mode === 'relative' ? signed(end.point.value) + ' pp' : end.point.value.toFixed(1) + '%'} · check ${end.point.check}</text></g>`;
  }
  const desc = 'Straight line segments connect adjacent available scheduled checks only. NA markers below the plot are unavailable values, not zeros. A hollow point or dashed segment marks fewer than 30 graded check rows; this is a display cue, not statistical confidence. End labels identify the last available check. The baseline zero line is a reference, not an imputed observation.';
  return `<div class="chart-scroll drift-chart-scroll" style="overflow-x:auto"><svg class="chart-svg drift-chart-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}" data-mode="${mode}" data-y-min="${low}" data-y-max="${high}" style="min-width:650px;width:100%;height:auto;font-family:inherit"><title>${esc(title)}</title><desc>${esc(desc)}</desc>${body}</svg></div>`;
}
