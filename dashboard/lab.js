// "Conversations behind a test" page.
// For one model and one language type, it shows the saved paired table behind the exact McNemar test:
// which conversations broke a rule only in English, only in the compared type, in both or in neither.
// Nothing is recalculated here; the numbers come from the saved results.
import * as M from './model.js';
import * as L from './lab-model.js';
import { pairedSplit } from './lab-charts.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const percent = value => M.percent(value, 1);
const integer = value => M.number(value);
const pvalue = value => Number.isFinite(value) ? Number(value.toPrecision(4)).toString() : 'n/a';
const points = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${(100 * value).toFixed(1)} points` : 'n/a';
const badge = value => `<span class="badge badge-${String(value).toLowerCase()}">${esc(value)}</span>`;
const HINDI_TYPES = Object.keys(M.CONDITION_LABELS).slice(1);

// Plain names for the five groups of conversations.
function groupName(id, condition) {
  const names = {
    neither: 'Same outcome: rule held in both',
    en_only: 'Worse only in English',
    hindi_only: `Worse only in ${M.conditionName(condition)}`,
    both: 'Same outcome: rule broke in both',
    excluded: 'Left out: outcome Unknown',
  };
  return names[id];
}

// The page remembers the last type and outcome picked (also kept in the page address).
const startUrl = new URLSearchParams(location.search);
const settings = {
  condition: HINDI_TYPES.includes(startUrl.get('lab_condition')) ? startUrl.get('lab_condition') : 'HI_ALL',
  metric: startUrl.get('lab_metric') === 'slip_rate' ? 'slip_rate' : 'loss_rate',
  group: 'hindi_only',
  search: '',
  page: 1,
};

export function mountLab({ root, study, policy, model, condition, metric, onModel, onExplore }) {
  if (HINDI_TYPES.includes(condition)) settings.condition = condition;
  if (['slip_rate', 'loss_rate'].includes(metric)) settings.metric = metric;
  let shownModel = M.modelsFor(study).includes(model) ? model : 'qwen3_4b';
  let current, listed = [], frameId = 0, closed = false;
  const abort = new AbortController();
  const $ = selector => root.querySelector(selector);

  function saveToAddress() {
    const params = new URLSearchParams(location.search);
    params.set('lab_condition', settings.condition);
    params.set('lab_metric', settings.metric);
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }

  function select(label, id, options, selected) {
    const items = options.map(([value, text]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${esc(text)}</option>`).join('');
    return `<label class="lab-field">${label}<select id="${id}" aria-label="${label}">${items}</select></label>`;
  }

  function stat(label, value, detail) {
    return `<div class="lab-stat"><span>${label}</span><strong>${value}</strong><small>${detail}</small></div>`;
  }

  function controls() {
    return select('Model', 'lab-model', M.modelsFor(study).map(m => [m, M.MODEL_LABELS[m]]), shownModel)
      + select('Compared with English', 'lab-condition', HINDI_TYPES.map(c => [c, M.CONDITION_LABELS[c]]), settings.condition)
      + select('Outcome', 'lab-metric', [['loss_rate', 'Loss · a rule still broken at the end'], ['slip_rate', 'Slip · a rule broke at least once']], settings.metric);
  }

  // The chart, the five group cards and the saved test result.
  function chartSection() {
    current = L.pairedOutcomes(study, { policy, model: shownModel, condition: settings.condition, metric: settings.metric });
    listed = settings.group === 'excluded' ? current.excluded : current.cells.find(c => c.id === settings.group)?.rows || [];
    const test = current.test, typeName = M.conditionName(settings.condition), modelName = M.MODEL_LABELS[shownModel];
    const count = id => current.cells.find(c => c.id === id).count;
    const significant = Number.isFinite(test.p_holm) && test.p_holm < 0.05;
    const groups = [...current.cells, { id: 'excluded', count: current.excluded_n }];
    return `<header class="lab-heading"><span>THE PAIRED TEST, CONVERSATION BY CONVERSATION</span><h2>${esc(modelName)}: English vs ${esc(typeName)}</h2>
        <p>Each conversation was played in English and in ${esc(typeName)} by ${esc(modelName)}. The exact McNemar test only uses conversations whose outcome differs between the two: the two coloured bars. A longer red bar than blue bar means more conversations got worse in ${esc(typeName)}.</p></header>
      <div class="lab-stat-strip">
        ${stat('Matched conversations', integer(current.paired_n), `of ${current.cohort_n}; outcome known in both`)}
        ${stat('Left out', integer(current.excluded_n), 'outcome Unknown in either')}
        ${stat(`Worse only in ${esc(typeName)}`, integer(count('hindi_only')), 'used by the test')}
        ${stat('Worse only in English', integer(count('en_only')), 'used by the test')}
      </div>
      <div class="lab-chart">${pairedSplit(current, { selected: settings.group })}</div>
      <div class="lab-pair-cards" role="group" aria-label="List the conversations in a group">
        ${groups.map(g => `<button class="lab-count-card ${settings.group === g.id ? 'selected' : ''}" data-lab-pair="${g.id}" aria-pressed="${settings.group === g.id}"><strong>${g.count}</strong><span>${esc(groupName(g.id, settings.condition))}</span></button>`).join('')}
      </div>
      <div class="lab-saved-test">
        <div><span>English</span><strong>${percent(test.en_rate_paired)}</strong></div>
        <div><span>${esc(typeName)}</span><strong>${percent(test.hindi_rate_paired)}</strong></div>
        <div><span>Change</span><strong>${points(test.paired_difference)}</strong></div>
        <div><span>Adjusted p${significant ? ' · significant' : ''}</span><strong>${pvalue(test.p_holm)}</strong></div>
      </div>
      <p class="lab-explanation">Both rates use the same ${current.paired_n} matched conversations. The p-value is the saved exact McNemar test, Holm-adjusted across the five models for this language type and outcome. Select a bar or a card to list its conversations, then open any of them in English or ${esc(typeName)}.</p>`;
  }

  function draw({ animate = true } = {}) {
    if (closed) return;
    stopAnimation();
    saveToAddress();
    const tooltip = document.getElementById('tooltip');
    if (tooltip) tooltip.hidden = true;
    const chart = chartSection();
    const note = settings.group === 'excluded'
      ? 'Left out of the test because the outcome is Unknown in English or in the compared type (too few checks could be graded).'
      : 'Open the same conversation in either language to read the replies and grades.';
    root.innerHTML = `<div class="visual-lab">
      <section class="panel lab-main" id="lab-panel">
        <div class="lab-toolbar">${controls()}<div class="lab-toolbar-actions"><button class="button" data-lab-action="replay">Replay chart</button><button class="button" data-lab-action="export">Export data</button></div></div>
        ${chart}
      </section>
      <section class="panel lab-evidence">
        <header class="panel-header"><div><h2 class="panel-title">${esc(groupName(settings.group, settings.condition))} · ${listed.length} conversations</h2><p class="panel-subtitle">${esc(note)}</p></div></header>
        <div class="panel-body">
          <div class="lab-evidence-tools"><input class="search-input" id="lab-search" aria-label="Search by conversation ID" placeholder="Find a conversation ID…" value="${esc(settings.search)}"><span>Searching only filters this list. It never changes the rates or the saved test.</span></div>
          <div id="lab-evidence-list"></div>
        </div>
      </section>
      <p class="lab-bottom-note">The same ${M.resultFor(study, policy).metadata.cohort_n} conversations in every comparison. All numbers are the saved results; nothing is recalculated here.</p>
    </div>`;
    drawList();
    if (animate) startAnimation();
  }

  function openButton(row, condition, label) {
    return `<button class="lab-evidence-open" data-lab-open="${esc(row.conv_id)}" data-lab-open-model="${esc(row.model)}" data-lab-open-condition="${esc(condition)}" aria-label="Open ${esc(row.conv_id)}, ${esc(M.MODEL_LABELS[row.model])}, ${esc(M.conditionName(condition))}">${label}</button>`;
  }

  // The list of conversations in the selected group, ten at a time.
  function drawList() {
    const box = $('#lab-evidence-list');
    if (!box) return;
    const wanted = settings.search.trim().toLowerCase();
    const rows = listed.filter(r => !wanted || r.conv_id.toLowerCase().includes(wanted));
    const pages = Math.max(1, Math.ceil(rows.length / 10));
    settings.page = Math.min(settings.page, pages);
    const first = (settings.page - 1) * 10;
    const heads = ['Conversation', 'English outcome', `${M.conditionName(settings.condition)} outcome`, 'Open'];
    const body = rows.slice(first, first + 10).map(r => `<tr><td>${esc(r.conv_id)}</td><td>${badge(r.en_label)}</td><td>${badge(r.label)}</td><td>${openButton(r, 'EN', 'English')}${openButton(r, r.condition, esc(M.conditionName(r.condition)))}</td></tr>`).join('');
    box.innerHTML = rows.length
      ? `<div class="table-scroll"><table class="data-table lab-evidence-table"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`
      : '<div class="empty-state">No conversations in this group match the search.</div>';
    box.insertAdjacentHTML('beforeend', `<div class="lab-pagination"><span>${rows.length ? first + 1 : 0}–${Math.min(first + 10, rows.length)} of ${rows.length}</span><div>`
      + `<button class="button button-small" data-lab-action="previous-page" ${settings.page === 1 ? 'disabled' : ''}>Previous rows</button>`
      + `<button class="button button-small" data-lab-action="next-page" ${settings.page >= pages ? 'disabled' : ''}>More rows</button></div></div>`);
  }

  function stopAnimation() {
    cancelAnimationFrame(frameId);
    root.querySelector('.lab-chart')?.classList.remove('lab-animating');
  }

  function startAnimation() {
    stopAnimation();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const chart = $('.lab-chart');
    void chart.offsetWidth;
    frameId = requestAnimationFrame(() => { if (!closed) chart.classList.add('lab-animating'); });
  }

  // Download every conversation in this comparison, with its group, as a CSV file.
  function exportCsv() {
    const rows = [
      ...current.cells.flatMap(cell => cell.rows.map(r => ({ ...r, group: cell.id, used_by_test: true }))),
      ...current.excluded.map(r => ({ ...r, group: 'excluded', used_by_test: false })),
    ].map(r => ({ ...r, policy, metric: settings.metric }));
    const fields = [...new Set(rows.flatMap(r => Object.keys(r)))];
    const quote = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const text = [fields, ...rows.map(r => fields.map(f => r[f]))].map(row => row.map(quote).join(',')).join('\r\n');
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    link.href = url;
    link.download = `mcd-paired-${shownModel}-${settings.condition}-${settings.metric}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function pickGroup(element, { focus = false } = {}) {
    settings.group = element.dataset.labPair;
    settings.page = 1;
    settings.search = '';
    draw({ animate: false });
    if (focus) [...root.querySelectorAll('[data-lab-pair]')].find(el => el.dataset.labPair === settings.group)?.focus({ preventScroll: true });
  }

  root.addEventListener('click', event => {
    const target = event.target.closest('button,[data-lab-pair]');
    if (!target) return;
    if (target.hasAttribute('data-lab-pair')) { pickGroup(target); return; }
    if (target.dataset.labOpen) {
      onExplore({ conv_id: target.dataset.labOpen, model: target.dataset.labOpenModel, condition: target.dataset.labOpenCondition });
      return;
    }
    const action = target.dataset.labAction;
    if (action === 'replay') startAnimation();
    if (action === 'export') exportCsv();
    if (action === 'previous-page') { settings.page--; drawList(); }
    if (action === 'next-page') { settings.page++; drawList(); }
  }, { signal: abort.signal });

  root.addEventListener('change', event => {
    const id = event.target.id;
    if (id === 'lab-model') { shownModel = event.target.value; onModel(shownModel); }
    if (id === 'lab-condition') settings.condition = event.target.value;
    if (id === 'lab-metric') settings.metric = event.target.value;
    if (id.startsWith('lab-')) { settings.page = 1; settings.search = ''; draw(); }
  }, { signal: abort.signal });

  root.addEventListener('input', event => {
    if (event.target.id !== 'lab-search') return;
    settings.search = event.target.value;
    settings.page = 1;
    drawList();
  }, { signal: abort.signal });

  // Bars in the chart can be picked with the keyboard too.
  root.addEventListener('keydown', event => {
    const bar = event.target.closest('[data-lab-pair]');
    if (bar && bar.tagName.toLowerCase() !== 'button' && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      pickGroup(bar, { focus: true });
    }
  }, { signal: abort.signal });

  root.addEventListener('focusin', event => { if (event.target.closest('[data-lab-pair]')) stopAnimation(); }, { signal: abort.signal });
  root.addEventListener('animationend', event => { if (event.animationName === 'lab-band-reveal') stopAnimation(); }, { signal: abort.signal });

  draw();
  return () => { closed = true; abort.abort(); cancelAnimationFrame(frameId); };
}
