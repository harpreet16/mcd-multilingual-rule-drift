// The Results page: the research question, the conclusion, and one section per sub-question.
// All numbers come from findings-model.js, which reads the saved results.
import * as M from './model.js';
import * as F from './findings-model.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const pct = value => isNumber(value) ? `${Math.round(100 * value)}%` : 'n/a';
const signed = value => isNumber(value) ? `${value > 0 ? '+' : ''}${Math.round(100 * value)}` : 'n/a';
const pvalue = value => isNumber(value) ? String(Number(value.toPrecision(3))) : 'n/a';
const name = model => M.MODEL_LABELS[model] || model;
const ROLE_OF = Object.fromEntries(F.ROLES.map(r => [r.condition, r.role]));
const METRIC_TEXT = { slip_rate: ['Slip rate', 'a rule broke at least once'], loss_rate: ['Loss rate', 'a rule was still broken at the end'] };
const TYPE_COLOR = { EN: '#4263a7', EN_HI_EN: '#c9822f', HI_EN_HI: '#d96c73', HI_ALL: '#219786' };
// One colour per model. Checked for colour-blind separation; every line is also labelled by name.
const MODEL_COLOR = { llama32_3b: '#2a78d6', qwen3_4b: '#eb6834', llama31_8b: '#1baf7a', qwen3_32b: '#eda100', llama33_70b: '#e87ba4' };

// Red when worse than English, blue when better, grey at zero. White text on the darkest cells.
export function cellColour(difference) {
  if (!isNumber(difference)) return { fill: '#f1f3f6', ink: '#8291a0' };
  const strength = difference >= 0 ? Math.min(1, difference / 0.24) : Math.min(1, -difference / 0.08);
  const target = difference >= 0 ? [184, 67, 75] : [111, 163, 199];
  const fill = '#' + [244, 246, 248].map((start, i) => Math.round(start + (target[i] - start) * strength).toString(16).padStart(2, '0')).join('');
  return { fill, ink: difference >= 0 && strength > 0.5 ? '#ffffff' : '#203447' };
}

function panel(id, title, subtitle, body, note = '') {
  return `<section class="panel" id="${id}"><header class="panel-header"><div><h2 class="panel-title">${title}</h2>`
    + `${subtitle ? `<p class="panel-subtitle">${subtitle}</p>` : ''}</div></header><div class="panel-body">${body}</div>`
    + `${note ? `<div class="panel-note">${note}</div>` : ''}</section>`;
}
const rqTitle = (rq, question, tag = '') => `<span class="rq-tag">${rq}</span>${esc(question)}${tag ? ` <span class="rq-exploratory">${tag}</span>` : ''}`;

// Conclusion: did we answer the question, what we found that is new, and a sharper statement.
function conclusionBody(c) {
  return `<div class="conclusion">
    <div class="conclusion-row"><span class="conclusion-label">Question</span><p>${esc(c.question)}</p></div>
    <div class="conclusion-row"><span class="conclusion-label">Did we answer it?</span><p>${esc(c.achieved)}</p></div>
    <div class="conclusion-row"><span class="conclusion-label">Answer</span><p><strong>${esc(c.answer)}</strong></p></div>
    <div class="conclusion-row"><span class="conclusion-label">New findings</span><ul>${c.newFindings.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>
    <div class="conclusion-row conclusion-statement"><span class="conclusion-label">Proposed statement</span><p>${esc(c.statement)}</p></div>
    <div class="conclusion-row"><span class="conclusion-label">Still open</span><p>${esc(c.nextStep)}</p></div>
  </div>`;
}

function answerCards(study, policy) {
  const cards = F.claims(study, policy).map(c => `<a class="finding-card finding-${c.kind}" href="#${c.id}">`
    + `<div class="finding-top"><span class="finding-index">${c.rq}</span><span class="finding-verdict">${esc(c.verdict)}</span></div>`
    + `<div class="finding-question">${esc(c.question)}</div><h2>${esc(c.title)}</h2>`
    + `<div class="finding-value">${esc(c.value)}</div><div class="finding-unit">${esc(c.unit)}</div><p>${esc(c.detail)}</p></a>`);
  return `<section class="findings-claims" aria-label="Answers to the research questions">${cards.join('')}</section>`;
}

// Scorecard chart: one line per model across the four language types.
function scoreChart(rows, metric) {
  const types = F.SCORE_ORDER, W = 660, H = 300, left = 46, right = 128, top = 16, bottom = 50;
  const plotW = W - left - right, plotH = H - top - bottom;
  const values = rows.flatMap(r => types.map(t => r.cells[t][metric])).filter(isNumber);
  const low = Math.max(0, Math.floor(Math.min(...values) * 10) / 10 - 0.1), high = Math.min(1, Math.ceil(Math.max(...values) * 10) / 10);
  const x = i => left + 24 + (plotW - 48) * i / (types.length - 1);
  const y = v => top + plotH * (high - v) / (high - low);
  let svg = '';
  for (let t = low; t <= high + 1e-9; t += 0.1) {
    svg += `<line x1="${left}" x2="${left + plotW}" y1="${y(t)}" y2="${y(t)}" stroke="#edf1f4"/><text x="${left - 8}" y="${y(t) + 4}" text-anchor="end" fill="#8291a0" font-size="10.5">${Math.round(100 * t)}%</text>`;
  }
  types.forEach((t, i) => {
    svg += `<text x="${x(i)}" y="${H - 28}" text-anchor="middle" fill="#203447" font-size="11.5" font-weight="600">${M.conditionName(t)}</text>`
      + `<text x="${x(i)}" y="${H - 13}" text-anchor="middle" fill="#8291a0" font-size="10">${esc(ROLE_OF[t])}</text>`;
  });
  const labels = [];
  for (const row of rows) {
    const color = MODEL_COLOR[row.model] || '#718096';
    const points = types.map((t, i) => [x(i), y(row.cells[t][metric])]);
    svg += `<polyline fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" points="${points.map(p => p.join(',')).join(' ')}"/>`;
    types.forEach((t, i) => {
      const cell = row.cells[t], tip = `${name(row.model)} · ${M.conditionName(t)}: ${pct(cell[metric])} (${cell.known} conversations with a known outcome).`;
      svg += `<g data-tooltip="${esc(tip)}"><title>${esc(tip)}</title><circle cx="${points[i][0]}" cy="${points[i][1]}" r="4.5" fill="${color}" stroke="white" stroke-width="1.5"/></g>`;
    });
    labels.push({ model: row.model, color, y: points.at(-1)[1] });
  }
  // Keep the end labels from overlapping.
  labels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++) if (labels[i].y - labels[i - 1].y < 15) labels[i].y = labels[i - 1].y + 15;
  for (const l of labels) svg += `<text x="${left + plotW + 8}" y="${l.y + 4}" fill="#203447" font-size="11.5" font-weight="600"><tspan fill="${l.color}">●</tspan> ${esc(name(l.model))}</text>`;
  return `<svg class="findings-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(METRIC_TEXT[metric][0])} for each model in each language type">${svg}</svg>`;
}

// Scorecard table: the same rates, shaded from light (few rule breaks) to dark (many).
function scoreTable(rows, metric) {
  const shade = value => {
    const strength = Math.max(0, Math.min(1, (value - 0.3) / 0.55));
    const rgb = [244, 246, 248].map((start, i) => Math.round(start + ([184, 67, 75][i] - start) * strength));
    return { fill: `rgb(${rgb.join(',')})`, ink: strength > 0.6 ? '#ffffff' : '#203447' };
  };
  const head = `<tr><th scope="col" class="effect-model">Model</th>${F.SCORE_ORDER.map(t => `<th scope="col">${M.conditionName(t)}<small>${esc(ROLE_OF[t])}</small></th>`).join('')}</tr>`;
  const body = rows.map(row => `<tr><th scope="row" class="effect-model">${esc(name(row.model))}</th>${F.SCORE_ORDER.map(t => {
    const cell = row.cells[t], { fill, ink } = shade(cell[metric]);
    return `<td><span class="score-cell" style="background:${fill};color:${ink}" title="${esc(`${pct(cell[metric])} of ${cell.known} conversations with a known outcome`)}">${pct(cell[metric])}</span></td>`;
  }).join('')}</tr>`).join('');
  return `<div class="table-scroll"><table class="effect-table score-table"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function scorecardBody(study, policy, metric) {
  const rows = F.scorecard(study, policy);
  const buttons = F.METRICS.map(m => `<button class="lab-chip ${m === metric ? 'selected' : ''}" data-score-metric="${m}" aria-pressed="${m === metric}">${METRIC_TEXT[m][0]} · ${METRIC_TEXT[m][1]}</button>`).join('');
  return `<div class="score-toggle" role="group" aria-label="Outcome shown">${buttons}</div><div class="score-grid"><div>${scoreChart(rows, metric)}</div><div>${scoreTable(rows, metric)}</div></div>`;
}

function roleStrip() {
  return `<div class="role-grid">${F.ROLES.map(r => `<div class="role-card role-${r.condition.toLowerCase()}">`
    + `<div class="role-head"><strong>${M.conditionName(r.condition)}</strong><span>${esc(r.role)}</span></div>`
    + `<div class="turn-strip">${[...r.pattern].map(c => `<span class="turn-cell ${c === 'H' ? 'hi' : 'en'}">${c === 'H' ? 'HI' : 'EN'}</span>`).join('')}</div>`
    + `<p>${esc(r.summary)}</p></div>`).join('')}</div>`;
}

// RQ1: each model's English rate and EN_HI_EN rate, joined by a line. One chart per outcome.
function dumbbell(rows, metric) {
  const [title, meaning] = METRIC_TEXT[metric];
  const W = 560, left = 120, right = 150, plot = W - left - right, rowH = 40, top = 34, H = top + rows.length * rowH + 22;
  const x = v => left + plot * v;
  let svg = `<text x="0" y="16" fill="#203447" font-size="13.5" font-weight="650">${title}<tspan fill="#708092" font-weight="450"> · ${meaning}</tspan></text>`;
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    svg += `<line x1="${x(t)}" x2="${x(t)}" y1="${top - 6}" y2="${H - 22}" stroke="#edf1f4"/><text x="${x(t)}" y="${H - 6}" text-anchor="middle" fill="#8291a0" font-size="10.5">${Math.round(100 * t)}%</text>`;
  }
  rows.forEach((r, i) => {
    const yy = top + i * rowH + 14, a = x(r.en), b = x(r.hindi);
    const tip = `${name(r.model)} · ${title}: ${pct(r.en)} in English, ${pct(r.hindi)} in EN → HI → EN, on ${r.paired_n} matched conversations. ${r.worse_in_hindi} got worse only in EN → HI → EN, ${r.worse_in_english} only in English. Adjusted p = ${pvalue(r.p_holm)}.`;
    svg += `<g data-tooltip="${esc(tip)}" tabindex="0" aria-label="${esc(tip)}"><title>${esc(tip)}</title>`
      + `<text x="0" y="${yy + 4}" fill="#203447" font-size="12.5" font-weight="600">${esc(name(r.model))}</text>`
      + `<line x1="${a}" x2="${b}" y1="${yy}" y2="${yy}" stroke="#aab6c2" stroke-width="3" stroke-linecap="round"/>`
      + `<circle cx="${a}" cy="${yy}" r="6" fill="${TYPE_COLOR.EN}"/><circle cx="${b}" cy="${yy}" r="6" fill="${TYPE_COLOR.EN_HI_EN}"/>`
      + `<text x="${left + plot + 14}" y="${yy - 2}" fill="#203447" font-size="12.5" font-weight="650">${signed(r.difference)}${r.significant ? ' ★' : ''}</text>`
      + `<text x="${left + plot + 14}" y="${yy + 12}" fill="#708092" font-size="10.5">${r.worse_in_hindi} worse vs ${r.worse_in_english} better</text></g>`;
  });
  return `<svg class="findings-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}: English against EN → HI → EN for each model">${svg}</svg>`;
}

// RQ2: each model's change from English in each Hindi-bearing type. Cells open the conversations behind the test.
function effectTable(study, policy, metric) {
  const rows = F.effectGrid(study, policy).filter(r => r.metric === metric);
  const byKey = new Map(rows.map(r => [`${r.model}|${r.condition}`, r]));
  const [title, meaning] = METRIC_TEXT[metric];
  const head = `<tr><th scope="col" class="effect-model">Model, small → large</th>${F.COMPARED.map(t => `<th scope="col">${M.conditionName(t)}<small>${esc(ROLE_OF[t])}</small></th>`).join('')}</tr>`;
  const body = F.sizeOrdered(study).map(model => `<tr><th scope="row" class="effect-model">${esc(name(model))}</th>${F.COMPARED.map(t => {
    const r = byKey.get(`${model}|${t}`);
    if (!r) return '<td>n/a</td>';
    const { fill, ink } = cellColour(r.difference);
    const tip = `${name(model)} · ${M.conditionName(t)} vs English · ${title}: ${pct(r.en)} to ${pct(r.hindi)} on ${r.paired_n} matched conversations (${signed(r.difference)} points). Adjusted p = ${pvalue(r.p_holm)}, ${r.significant ? 'significant' : 'not significant'}.`;
    return `<td><button class="effect-cell${r.significant ? ' significant' : ''}" style="background:${fill};color:${ink}" data-findings-open="${metric}|${t}|${model}" data-tooltip="${esc(tip)}" aria-label="${esc(tip)} Open the conversations behind this test.">`
      + `<strong>${signed(r.difference)}${r.significant ? ' ★' : ''}</strong><small>${pct(r.en)} → ${pct(r.hindi)}</small></button></td>`;
  }).join('')}</tr>`).join('');
  return `<div class="effect-block"><h3>${title}<span> · ${meaning}</span></h3><div class="table-scroll"><table class="effect-table"><thead>${head}</thead><tbody>${body}</tbody></table></div></div>`;
}

function effectLegend() {
  const swatches = [-0.05, 0, 0.08, 0.16, 0.24].map(d => {
    const { fill, ink } = cellColour(d);
    return `<span style="background:${fill};color:${ink}">${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(Math.round(100 * d))}</span>`;
  }).join('');
  return `<div class="effect-legend"><span class="effect-legend-label">Change from English, in points</span><span class="effect-swatches">${swatches}</span>`
    + `<span><strong>★</strong> significant: exact McNemar, Holm-adjusted p &lt; .05</span><span>Small line: English rate → compared-type rate</span></div>`;
}

// RQ3: change in slip rate for each model, ordered by size, one line per Hindi-bearing type.
function sizeChart(grid) {
  const rows = grid.filter(r => r.metric === 'slip_rate'), models = [...new Set(rows.map(r => r.model))];
  const W = 640, H = 270, left = 46, right = 120, top = 18, bottom = 44, plotW = W - left - right, plotH = H - top - bottom;
  const x = m => left + 30 + (plotW - 60) * models.indexOf(m) / Math.max(1, models.length - 1);
  const yMax = 0.25, yMin = -0.05, y = v => top + plotH * (yMax - v) / (yMax - yMin);
  let svg = '';
  for (const t of [-0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.25]) {
    svg += `<line x1="${left}" x2="${left + plotW}" y1="${y(t)}" y2="${y(t)}" stroke="${t === 0 ? '#9aa7b4' : '#edf1f4'}"/><text x="${left - 8}" y="${y(t) + 4}" text-anchor="end" fill="#8291a0" font-size="10.5">${t > 0 ? '+' : ''}${Math.round(100 * t)}</text>`;
  }
  for (const m of models) {
    svg += `<text x="${x(m)}" y="${H - 22}" text-anchor="middle" fill="#203447" font-size="11.5" font-weight="600">${esc(name(m))}</text><text x="${x(m)}" y="${H - 8}" text-anchor="middle" fill="#8291a0" font-size="10.5">${F.MODEL_SIZE[m]}B</text>`;
  }
  for (const t of F.COMPARED) {
    const line = models.map(m => rows.find(r => r.model === m && r.condition === t)).filter(Boolean);
    svg += `<polyline fill="none" stroke="${TYPE_COLOR[t]}" stroke-width="2.4" points="${line.map(r => `${x(r.model)},${y(r.difference)}`).join(' ')}"/>`;
    for (const r of line) {
      const tip = `${name(r.model)} (${F.MODEL_SIZE[r.model]}B) · ${M.conditionName(t)}: ${signed(r.difference)} points vs English${r.significant ? ', significant' : ''}.`;
      svg += `<g data-tooltip="${esc(tip)}"><title>${esc(tip)}</title><circle cx="${x(r.model)}" cy="${y(r.difference)}" r="${r.significant ? 7 : 4.5}" fill="${TYPE_COLOR[t]}" stroke="${r.significant ? '#203447' : 'white'}" stroke-width="${r.significant ? 2 : 1.5}"/></g>`;
    }
    const last = line.at(-1), nudge = t === 'HI_ALL' ? -7 : t === 'EN_HI_EN' ? 7 : 0;
    if (last) svg += `<text x="${left + plotW + 10}" y="${y(last.difference) + 4 + nudge}" fill="${TYPE_COLOR[t]}" font-size="11.5" font-weight="650">${M.conditionName(t)}</text>`;
  }
  return `<svg class="findings-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Change in slip rate from English for each model, smallest to largest">${svg}</svg>`;
}

// RQ4: share of English user turns answered in Hindi, in HI_EN_HI.
function driftBars(study, policy) {
  return F.languageDrift(study, policy).map(r => {
    const tip = `${name(r.model)}: ${r.hindi} of ${r.total} English user turns in HI → EN → HI were answered in Hindi or mixed text (${pct(r.share)}).`;
    return `<div class="lang-row" data-tooltip="${esc(tip)}" tabindex="0" aria-label="${esc(tip)}"><span class="lang-model">${esc(name(r.model))}</span>`
      + `<span class="lang-bar"><span class="lang-hi" style="width:${(100 * (r.share || 0)).toFixed(1)}%"></span></span><span class="lang-share">${pct(r.share)}</span></div>`;
  }).join('');
}

// RQ4: in EN_HI_EN, the share of graded checks that failed, by reply language.
function replyFailureBars(rows) {
  const key = '<div class="lang-key"><span><i class="lang-en"></i>English reply</span><span><i class="lang-hi"></i>Hindi or mixed reply</span></div>';
  return key + rows.map(r => {
    const tip = `${name(r.model)}, EN → HI → EN: ${r.en_fail} of ${r.en_checks} checks failed in English replies (${pct(r.en_rate)}); ${r.hindi_fail} of ${r.hindi_checks} in Hindi or mixed replies (${pct(r.hindi_rate)}).`;
    return `<div class="fail-row" data-tooltip="${esc(tip)}" tabindex="0" aria-label="${esc(tip)}"><span class="lang-model">${esc(name(r.model))}</span><div class="fail-bars">`
      + `<span class="fail-track"><span class="lang-en" style="width:${(100 * (r.en_rate || 0)).toFixed(1)}%"></span></span><span class="fail-value">${pct(r.en_rate)}</span>`
      + `<span class="fail-track"><span class="lang-hi" style="width:${(100 * (r.hindi_rate || 0)).toFixed(1)}%"></span></span><span class="fail-value">${pct(r.hindi_rate)}</span></div></div>`;
  }).join('');
}

// Table 1: all 30 paired tests, grouped by language type.
function tableOne(study, policy) {
  const rows = F.effectGrid(study, policy);
  const heads = ['Model', 'Outcome', 'English', 'Compared type', 'Change (points)', 'Worse in Hindi / in English', 'Matched conversations', 'Adjusted p', ''];
  const groups = F.COMPARED.map(t => `<tr class="table-group"><th colspan="9">${M.conditionName(t)} · ${esc(ROLE_OF[t])} vs English</th></tr>`
    + rows.filter(r => r.condition === t).map(r => `<tr class="${r.significant ? 'significant-row' : ''}"><td class="model-cell">${esc(name(r.model))}</td>`
      + `<td>${r.metric === 'slip_rate' ? 'Slip' : 'Loss'}</td><td>${pct(r.en)}</td><td>${pct(r.hindi)}</td><td class="metric-strong">${signed(r.difference)}</td>`
      + `<td>${r.worse_in_hindi} / ${r.worse_in_english}</td><td>${r.paired_n}</td><td>${pvalue(r.p_holm)}</td><td>${r.significant ? '★' : ''}</td></tr>`).join('')).join('');
  return `<div class="table-scroll"><table class="data-table table-one"><thead><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${groups}</tbody></table></div>`;
}

const NEXT = [
  ['lab', 'See the conversations behind a test', 'Pick a model and language type: which conversations got worse, or better, than in English. Each one opens in the reader.'],
  ['explorer', 'Read a real conversation', 'The Terminator example: Llama 3.1-8B keeps the persona in English and drops it in all-Hindi at turn 8.'],
  ['drift', 'See it over the conversation', 'Descriptive: the pass rate at each check after a rule is given, for each language type.'],
  ['methodology', 'Understand the method', 'How conversations were built, how rules are graded, and how the rates and tests are defined.'],
];

// Draw the page, then load the per-check grades that RQ4 and the conclusion need.
export function mountFindings({ root, study, policy, onNavigate, fetchConversation }) {
  const abort = new AbortController();
  let disposed = false;
  const grid = F.effectGrid(study, policy), main = grid.filter(r => r.condition === 'EN_HI_EN');
  const meta = M.resultFor(study, policy).metadata, modelCount = F.sizeOrdered(study).length;
  const mainSig = main.filter(r => r.significant).length;
  const sigSizes = [...new Set(grid.filter(r => r.significant).map(r => `${F.MODEL_SIZE[r.model]}B`))];
  const knowns = F.scorecard(study, policy).flatMap(r => Object.values(r.cells).map(c => c.known));
  const rq1Note = mainSig
    ? `${mainSig} of these ${main.length} comparisons ${mainSig === 1 ? 'is' : 'are'} significant (★).`
    : `None of these ${main.length} comparisons is significant: with every rule given in English, the switch itself does not measurably hurt.`;
  const rq3Note = sigSizes.length
    ? `Every significant change is in the ${sigSizes.join(' and ')} models. Llama and Qwen also differ in other ways, so size is not the only difference between these models.`
    : 'No change is significant for any model size.';

  root.innerHTML = `<div class="findings">
    <p class="research-question"><strong>Research question.</strong> Do language models keep following a user’s rules after the conversation switches from English to Hindi? ${modelCount} models, ${meta.cohort_n} conversations, each played in four language types and compared with its own English version.</p>
    ${panel('conclusion', 'Conclusion', 'What the study shows, in one place.', `<div id="conclusion-body">${conclusionBody(F.conclusion(study, policy))}</div>`)}
    ${answerCards(study, policy)}
    ${panel('scorecard', 'Scorecard: how each model did in each language type', 'Share of conversations where a rule broke. One line and one row per model, from all English to all Hindi. Lower is better.',
      `<div id="scorecard-body">${scorecardBody(study, policy, 'slip_rate')}</div>`,
      `Descriptive. Each rate uses that language type’s own conversations with a known outcome (${Math.min(...knowns)}–${Math.max(...knowns)} per cell), so it can differ by a point or two from the paired rates below, which use only conversations known in both English and the compared type. Whether a difference is significant is answered in RQ1 to RQ3.`)}
    ${panel('design', 'Design: four language types, four roles', 'Only the user turns change language; the model chooses its own reply language. Example: a 9-turn conversation whose rule is given at turn 1.', roleStrip(),
      'In EN → HI → EN, every turn that gives a rule is English, wherever it falls, so conversations with several rules switch back and forth. Each turn is entirely one language.')}
    ${panel('rq1', rqTitle('RQ1', 'Does a switch to Hindi make models break rules more?'), 'English (blue) against EN → HI → EN (orange), on the same conversations. Right: change in points, and how many conversations got worse vs better.',
      `<div class="dumbbell-grid">${dumbbell(main.filter(r => r.metric === 'slip_rate'), 'slip_rate')}${dumbbell(main.filter(r => r.metric === 'loss_rate'), 'loss_rate')}</div>`, `Short lines mean little change. ${rq1Note}`)}
    ${panel('rq2', rqTitle('RQ2', 'Is it the switch or the language?'), 'Each model’s change from English in all three Hindi-bearing types. The reverse switch and the all-Hindi control both start in Hindi. Select a cell to see the conversations behind its test.',
      `<div class="effect-grids">${effectTable(study, policy, 'slip_rate')}${effectTable(study, policy, 'loss_rate')}</div>${effectLegend()}`,
      'Rates are on the matched conversations each test uses (outcome known in both English and the compared type), so the English rate can differ slightly between columns.')}
    ${panel('rq3', rqTitle('RQ3', 'Does model size matter?'), 'Change in slip rate from English for each model, ordered from smallest (3B) to largest (70B). Large, outlined points are significant.',
      `<div class="scale-wrap">${sizeChart(grid)}</div>`, rq3Note)}
    ${panel('rq4', rqTitle('RQ4', 'Where does it go wrong?', 'Exploratory'), 'Two descriptive measures from the saved reply languages and grades. No significance tests.',
      `<div class="two-equal rq4-grid"><div><h3 class="rq4-heading">Replies drift into Hindi</h3><p class="rq4-sub">HI → EN → HI: share of the user’s English turns that the model answered in Hindi or mixed text.</p>${driftBars(study, policy)}</div>`
      + `<div><h3 class="rq4-heading">Rules break more in Hindi replies</h3><p class="rq4-sub">EN → HI → EN: share of graded rule checks that failed, by the language of the model’s reply.</p><div id="rq4a"><div class="loading-state"><span class="loading-ring"></span><p>Loading the graded checks…</p></div></div></div></div>`,
      'Reply language comes from an automatic detector. English and Hindi replies answer different turns, so the rules being checked are not identical. Read these as patterns, not effects.')}
    ${panel('table1', 'Table 1: all 30 paired tests', 'Every Hindi-bearing type against English, for every model and both outcomes. Exact McNemar test on matched conversations; p-values Holm-adjusted across the five models.', tableOne(study, policy))}
    <div class="two-equal findings-pair">
      ${panel('limits', 'Limitations', 'Read every result with these limits.', `<ul class="caveat-list">${F.caveats(study, policy).map(c => `<li>${esc(c)}</li>`).join('')}</ul>`)}
      ${panel('next', 'Where to go next', 'Each question has one page that answers it.', `<div class="next-grid next-grid-2">${NEXT.map(([view, title, text]) => `<button class="next-card" data-findings-view="${view}"><strong>${esc(title)} →</strong><span>${esc(text)}</span></button>`).join('')}</div>`)}
    </div>
  </div>`;

  // RQ4 and one line of the conclusion need the per-check grades, which live in the per-conversation files.
  (async () => {
    const payloads = [];
    try {
      for (let i = 0; i < meta.cohort_ids.length; i += 4) {
        payloads.push(...await Promise.all(meta.cohort_ids.slice(i, i + 4).map(id => fetchConversation(id))));
        if (disposed) return;
      }
      const replyFailures = F.failureByReplyLanguage(payloads, F.sizeOrdered(study), 'EN_HI_EN');
      root.querySelector('#rq4a').innerHTML = replyFailureBars(replyFailures);
      root.querySelector('#conclusion-body').innerHTML = conclusionBody(F.conclusion(study, policy, replyFailures));
    } catch (error) {
      const target = root.querySelector('#rq4a');
      if (target && !disposed) target.innerHTML = `<div class="empty-state">The graded checks could not be loaded: ${esc(error.message)}</div>`;
    }
  })();

  root.addEventListener('click', event => {
    const score = event.target.closest('[data-score-metric]');
    if (score) { root.querySelector('#scorecard-body').innerHTML = scorecardBody(study, policy, score.dataset.scoreMetric); return; }
    const target = event.target.closest('[data-findings-open],[data-findings-view]');
    if (!target) return;
    if (target.dataset.findingsOpen) {
      const [metric, condition, model] = target.dataset.findingsOpen.split('|');
      onNavigate('lab', { metric, condition, model });
      return;
    }
    const view = target.dataset.findingsView;
    if (view === 'explorer') onNavigate(view, { conversation: 'S028', model: 'llama31_8b', condition: 'HI_ALL' });
    else if (view) onNavigate(view);
  }, { signal: abort.signal });

  return () => { disposed = true; abort.abort(); };
}
