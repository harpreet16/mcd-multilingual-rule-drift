import * as M from './model.js';
import * as C from './charts.js';
import { mountPresentation } from './presentation.js';
import { mountDrift } from './drift.js';
import { mountLab } from './lab.js';

const $ = (selector, root = document) => root.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const CONDITIONS = ['EN', 'EN_HI_EN', 'HI_ALL', 'HI_EN_HI'];
const VIEWS = {
  overview: ['Overview', 'A language switch. <br>A test of retention.', 'Explore how five language models follow instructions across English and Hindi conversations.'],
  comparison: ['Model comparison', 'Compare the models.', 'Read headline rates alongside the paired comparisons, usable sample counts and coverage.'],
  drift: ['Rule drift', 'Follow the drift.', 'Explore how recorded rule-check pass rates differ across language conditions and check order.'],
  lab: ['Visual lab', 'Explore the evidence.', 'Interactive outcome flows, scoring-policy changes and coverage comparisons.'],
  explorer: ['Conversation explorer', 'Follow the evidence.', 'Read the original prompts, model replies and grading evidence for a complete conversation.'],
  sensitivity: ['Policy sensitivity', 'One dataset. Two policies.', 'See exactly what changes when automatic language-scope exclusions are counted as a penalty.'],
  methodology: ['Methodology', 'The definitions behind the data.', 'Understand the study design, scoring rules, sources and limits before interpreting the results.'],
  presentation: ['Presentation demo', 'Bring the study to the room.', 'Explore the research question, findings and evidence, with deployment advice and discussion.'],
};
const query = new URLSearchParams(location.search);
const state = {
  view: Object.hasOwn(VIEWS, query.get('view')) ? query.get('view') : 'overview',
  policy: query.get('policy') === 'inclusive' ? 'inclusive' : 'strict',
  model: query.get('model') || 'all',
  metric: ['slip_rate','loss_rate','rule_lapse_rate'].includes(query.get('metric')) ? query.get('metric') : 'loss_rate',
  conversation: query.get('conversation') || 'S034',
  exploreModel: query.get('evidence_model') || 'qwen3_32b',
  condition: CONDITIONS.includes(query.get('condition')) ? query.get('condition') : 'HI_ALL',
  compareCondition: 'HI_ALL', matrixOutcome: 'all', matrixSearch: '', selectedTurn: null,
};
let study, renderVersion = 0, toastTimeout;
let disposePresentation;
let disposeDrift;
let disposeLab;
const conversationCache = new Map();
const pendingConversations = new Map();
const percent = (value, digits = 1) => M.percent(value, digits);
const num = value => M.number(value);
const modelName = id => M.MODEL_LABELS[id] || id;
const badge = (label, more = '') => `<span class="badge badge-${String(label).toLowerCase()} ${more}">${esc(label)}</span>`;
const outcomeLegend = () => `<div class="chart-legend matrix-legend">${['CLEAN','RECOVERED','LOST','UNKNOWN'].map(l=>`<span class="legend-item"><span class="legend-swatch" style="background:${M.LABEL_COLORS[l]}"></span>${l.charAt(0)+l.slice(1).toLowerCase()}</span>`).join('')}</div>`;
const panel = (title, sub, body, {note='', chip='', extra='', className=''}={}) => `<section class="panel ${className}"><header class="panel-header"><div><h2 class="panel-title">${title}</h2>${sub?`<p class="panel-subtitle">${sub}</p>`:''}</div>${extra || (chip?`<span class="panel-chip">${chip}</span>`:'')}</header><div class="panel-body">${body}</div>${note?`<div class="panel-note">${note}</div>`:''}</section>`;
function stat(label, value, detail, glyph='·') { return `<article class="stat-card"><div class="stat-label">${label}<span class="stat-glyph" aria-hidden="true">${glyph}</span></div><div class="stat-value">${value}</div><div class="stat-detail">${detail}</div></article>`; }
function metadata() { return M.resultFor(study, state.policy).metadata; }
function metricN(cell) { return state.metric === 'rule_lapse_rate' ? cell.known_rules : cell.known_conversations; }
function metricNumerator(cell) { return state.metric === 'loss_rate' ? cell.lost_conversations : state.metric === 'slip_rate' ? cell.recovered_conversations + cell.lost_conversations : cell.rules_recovered + cell.rules_lost; }
function metricDescription() { return state.metric === 'loss_rate' ? 'Conversations ending with a lost rule, among non-UNKNOWN conversations.' : state.metric === 'slip_rate' ? 'Conversations with any recovered or lost rule, among non-UNKNOWN conversations.' : 'Rule trajectories that failed at least once, excluding UNKNOWN. Descriptive only.'; }

function syncURL() {
  const p = new URLSearchParams({view:state.view,policy:state.policy});
  if (state.model !== 'all') p.set('model',state.model);
  if (state.metric !== 'loss_rate') p.set('metric',state.metric);
  if (state.view === 'explorer') { p.set('conversation',state.conversation); p.set('evidence_model',state.exploreModel); p.set('condition',state.condition); }
  history.replaceState(null,'',`${location.pathname}?${p}`);
}
function showToast(message) {
  const box = $('#toast'); box.textContent = message; box.hidden = false;
  clearTimeout(toastTimeout); toastTimeout = setTimeout(()=>box.hidden=true,3400);
}
function activateView(view) {
  if (!Object.hasOwn(VIEWS, view)) return;
  state.view = view; $('#sidebar').classList.remove('open'); $('#mobile-menu').setAttribute('aria-expanded','false');
  render(); window.scrollTo({top:0,behavior:'instant'});
}
function render() {
  if (!study) return;
  disposePresentation?.(); disposePresentation = null;
  disposeDrift?.(); disposeDrift = null;
  disposeLab?.(); disposeLab = null;
  document.body.classList.toggle('presentation-view',state.view==='presentation');
  syncURL(); const info = VIEWS[state.view];
  $('#breadcrumb-view').textContent = info[0]; $('#page-title').innerHTML = info[1]; $('#page-description').textContent = info[2];
  document.title = `MCD · ${info[0]}`;
  document.querySelectorAll('.nav-link').forEach(el=>{el.classList.toggle('active',el.dataset.view===state.view);el.setAttribute('aria-current',el.dataset.view===state.view?'page':'false');});
  document.querySelectorAll('[data-policy]').forEach(el=>{el.classList.toggle('selected',el.dataset.policy===state.policy);el.setAttribute('aria-pressed',String(el.dataset.policy===state.policy));});
  $('.policy-control').hidden = ['sensitivity','methodology','presentation'].includes(state.view);
  $('#policy-notice').hidden = state.policy !== 'inclusive' || ['sensitivity','methodology','presentation'].includes(state.view);
  $('#model-filter').value = state.model; $('#metric-filter').value = state.metric;
  $('.toolbar-controls').hidden = ['explorer','methodology','presentation','drift','lab'].includes(state.view);
  $('#context-toolbar').hidden = ['presentation','drift','lab'].includes(state.view);
  $('#cohort-context').textContent = `Same ${metadata().cohort_n} conversations · all four conditions`;
  $('#export-button').disabled = ['methodology','presentation','drift','lab'].includes(state.view);
  $('#export-button').hidden = ['drift','lab'].includes(state.view);
  const root = $('#view-content'); root.setAttribute('aria-busy','false'); renderVersion++;
  if (state.view === 'overview') renderOverview(root);
  if (state.view === 'comparison') renderComparison(root);
  if (state.view === 'sensitivity') renderSensitivity(root);
  if (state.view === 'explorer') renderExplorer(root,renderVersion);
  if (state.view === 'methodology') renderMethodology(root);
  if (state.view === 'lab') disposeLab = mountLab({root,study,policy:state.policy,model:state.model,onModel:model=>{state.model=model;syncURL();},onPolicyControl:visible=>{
    $('.policy-control').hidden=!visible;$('#policy-notice').hidden=!visible||state.policy!=='inclusive';
  },onExplore:selection=>{
    state.conversation=selection.conv_id;state.exploreModel=selection.model;state.condition=selection.condition;state.selectedTurn=null;
    if(selection.policy)state.policy=selection.policy;
    activateView('explorer');
  }});
  if (state.view === 'drift') disposeDrift = mountDrift({root,study,policy:state.policy,model:state.model,fetchConversation,onModel:model=>{state.model=model;syncURL();},onExplore:selection=>{
    state.conversation=selection.conv_id;state.exploreModel=selection.model;state.condition=selection.condition;state.selectedTurn=selection.turn;
    activateView('explorer');
  }});
  if (state.view === 'presentation') disposePresentation = mountPresentation({root,study,fetchConversation,onNavigate:(view,selection={})=>{
    if(view==='comparison')state.model='all';
    if(selection.conversation)state.conversation=selection.conversation;
    if(selection.model){state.exploreModel=selection.model;state.model=selection.model;}
    if(selection.policy)state.policy=selection.policy;
    if(selection.condition){state.condition=selection.condition;state.compareCondition=selection.condition;}
    if(selection.metric)state.metric=selection.metric;
    state.selectedTurn=selection.turn??null;
    activateView(view);
  }});
}

function renderOverview(root) {
  const t = M.totalsFor(study,state.policy,state.model), cells = M.cellRows(study,state.policy,state.model);
  const covered = t.rule_turns_total ? t.rule_turns_graded/t.rule_turns_total : null;
  const unknownShare = t.conversations ? t.unknown_conversations/t.conversations : null;
  const countModels = state.model==='all' ? M.modelsFor(study).length : 1;
  const unknownRules = t.rules_total ? t.rules_unknown/t.rules_total : null;
  const insight = `<div class="insight-item"><div class="insight-kicker">LANGUAGE-SCOPE EXCLUSIONS</div><div class="insight-number">${num(t.rule_turns_na_language)}</div><p>Raw rule-turns skipped because an English-scoped criterion met a Hindi or mixed reply.</p><span class="policy-tag">${state.policy==='strict'?'Excluded from PASS / FAIL':'Counted as an inclusive penalty'}</span></div><div class="insight-item"><div class="insight-kicker">UNKNOWN CONVERSATION OUTCOMES</div><div class="insight-number">${num(t.unknown_conversations)} <span style="font-size:14px;font-weight:450">/ ${num(t.conversations)}</span></div><p>${percent(unknownShare)} have no determinate conversation label. Their exclusion changes rate denominators.</p></div><div class="insight-item"><div class="insight-kicker">UNKNOWN RULE TRAJECTORIES</div><div class="insight-number">${percent(unknownRules)}</div><p>${num(t.rules_unknown)} of ${num(t.rules_total)} rules. Rule-lapse rates exclude these trajectories.</p></div>`;
  root.innerHTML = `<div class="stat-grid">${stat('Complete conversations',num(metadata().cohort_n),'The same fixed cohort in every model','◫')}${stat('Models compared',num(countModels),state.model==='all'?'Two Qwen models · three Llama models':esc(modelName(state.model)),'≋')}${stat('Conversation variants',num(t.conversations),'Four conditions per conversation and model','▦')}${stat('Effective grading coverage',percent(covered),`${num(t.rule_turns_graded)} / ${num(t.rule_turns_total)} rule-turns`,'✓')}</div><div class="two-column"><div>${panel('How do the models compare?',esc(metricDescription()),`<div class="chart-wrapper">${C.rateChart(cells,{metric:state.metric})}</div>`,{chip:esc(M.metricLabel(state.metric)),note:'Cell rates exclude UNKNOWN outcomes. Paired differences use a separate, jointly known subset; see Model comparison.'})}</div><div>${panel('Read beyond the headline','Coverage and scoring choices matter.',insight,{className:'insight-panel'})}</div></div>${panel('The full conversation cohort','Every retained conversation, all four conditions. Select a cell to inspect the evidence.',`${outcomeLegend()}<div id="matrix-container"></div>`,{extra:`<div class="filters-row"><input class="search-input" id="matrix-search" placeholder="Find S001…" aria-label="Search conversation ID" value="${esc(state.matrixSearch)}"><select id="matrix-outcome" aria-label="Filter conversation outcome"><option value="all">All outcomes</option>${['CLEAN','RECOVERED','LOST','UNKNOWN'].map(x=>`<option ${state.matrixOutcome===x?'selected':''}>${x}</option>`).join('')}</select></div>`,note:'Each cell is one conversation variant. A conversation is LOST if any rule is lost; otherwise RECOVERED, then UNKNOWN, then CLEAN. The cohort is never changed by a filter.'})}<div class="two-equal">${panel('What could actually be graded?','Mutually exclusive raw grade categories across the selected models.',C.coverageBar(t),{chip:'RAW EVIDENCE',note:'Scope NA and judge NA remain separate in the source evidence under both policies. UNGRADED is never converted into a failure.'})}${panel('Conversation outcomes','Full-cohort composition, including UNKNOWN.',C.outcomeBars(cells),{note:`${num(t.conversations)} conversation variants are shown. These repeated model/condition observations are descriptive, not independent statistical replicates.`})}</div>`;
  renderMatrix();
}

function renderMatrix() {
  const container = $('#matrix-container'); if (!container) return;
  const rows = M.conversationRows(study,state.policy,state.model), lookup = new Map(rows.map(r=>[`${r.conv_id}|${r.model}|${r.condition}`,r.label]));
  const models = M.modelsFor(study).filter(m=>state.model==='all'||m===state.model);
  const ids = metadata().cohort_ids.filter(id=>id.toLowerCase().includes(state.matrixSearch.toLowerCase()) && (state.matrixOutcome==='all'||models.some(m=>CONDITIONS.some(c=>lookup.get(`${id}|${m}|${c}`)===state.matrixOutcome))));
  if (!ids.length) { container.innerHTML='<div class="empty-state">No conversations match these filters. Try another ID or outcome.</div>';return; }
  container.innerHTML = `<div class="matrix-scroll"><table class="cohort-matrix"><caption class="sr-only">Conversation outcomes for ${ids.length} conversations. Select a cell to open the transcript.</caption><thead><tr><th class="row-id" rowspan="2">CONV.</th>${models.map(m=>`<th class="matrix-model" colspan="4">${esc(modelName(m))}</th>`).join('')}</tr><tr>${models.flatMap(()=>CONDITIONS.map((c,i)=>`<th class="${i===3?'matrix-group-end':''}" title="${esc(M.CONDITION_LABELS[c])}">${c==='EN_HI_EN'?'E–H–E':c==='HI_EN_HI'?'H–E–H':c==='HI_ALL'?'HI':c}</th>`)).join('')}</tr></thead><tbody>${ids.map(id=>`<tr><th scope="row" class="row-id">${id}</th>${models.flatMap(m=>CONDITIONS.map((c,i)=>{const l=lookup.get(`${id}|${m}|${c}`)||'UNKNOWN';return `<td class="${i===3?'matrix-group-end':''}"><button class="matrix-cell matrix-${l.toLowerCase()}" data-open-conversation="${id}" data-evidence-model="${m}" data-condition="${c}" data-tooltip="${id} · ${esc(modelName(m))}\n${c} · ${l}" aria-label="${id}, ${esc(modelName(m))}, ${c}: ${l}. Open evidence."></button></td>`;})).join('')}</tr>`).join('')}</tbody></table></div><p class="matrix-results-note">Showing ${ids.length} of ${metadata().cohort_n} conversation IDs · ${models.length} ${models.length===1?'model':'models'} · four conditions</p>`;
}

function renderComparison(root) {
  const cells = M.cellRows(study,state.policy,state.model), paired = state.metric==='rule_lapse_rate'?[]:M.pairedRows(study,state.policy,state.metric,state.model);
  const chosen = paired.filter(r=>r.condition===state.compareCondition);
  const tableRows = state.metric==='rule_lapse_rate' ? cells.map(c=>`<tr><td class="model-cell">${esc(modelName(c.model))}</td><td>${c.condition}</td><td>${percent(c.rule_lapse_rate)}</td><td>${num(c.rules_recovered+c.rules_lost)} / ${num(c.known_rules)}</td><td>${num(c.rules_unknown)}</td></tr>`) : chosen.map(r=>`<tr><td class="model-cell">${esc(modelName(r.model))}</td><td>${percent(r.en_rate_paired)}</td><td>${percent(r.hindi_rate_paired)}</td><td class="metric-strong">${signedPP(r.paired_difference)}</td><td>${num(r.paired_n)}</td><td>${num(r.en_only)} / ${num(r.hindi_only)}</td><td class="${r.p_holm!==null&&r.p_holm<.05?'significant':''}">${pValue(r.p_holm)}</td></tr>`);
  root.innerHTML=`${panel('Rates across language conditions',esc(metricDescription()),`<div class="chart-wrapper">${C.rateChart(cells,{metric:state.metric})}</div>`,{note:state.metric==='rule_lapse_rate'?'Rule trajectories are nested inside conversations. This rate is descriptive and is not significance-tested.':'Rates use each condition’s known-conversation denominator. They can differ from rates on the jointly known pairs below.'})}${panel('Compare each conversation with itself',state.metric==='rule_lapse_rate'?'Paired significance tests are defined for conversation slip and loss only.':'Hindi condition minus English, using only conversations known in both conditions.',state.metric==='rule_lapse_rate'?'<div class="definition-box">Choose <strong>Loss rate</strong> or <strong>Slip rate</strong> to inspect the precomputed conversation-level paired tests. Rule-lapse rates remain descriptive.</div>':`<div class="chart-wrapper">${C.pairedHeatmap(paired,{metric:state.metric})}</div>`,{chip:state.metric==='rule_lapse_rate'?'DESCRIPTIVE':'EXACT McNEMAR',note:'p_H is Holm-adjusted across the five models, separately for each condition, outcome and policy. A positive effect is not automatically statistically significant. No pooled significance test is used.'})}${panel(state.metric==='rule_lapse_rate'?'Rule-lapse denominators':'The paired comparison, in numbers',state.metric==='rule_lapse_rate'?'See the known-rule denominator and excluded UNKNOWN trajectories.':'Both rates in this table use the same paired sample.',`<div class="table-scroll"><table class="data-table"><thead><tr>${(state.metric==='rule_lapse_rate'?['Model','Condition','Rule lapse','Failed / known rules','Unknown rules']:['Model','EN · paired','Hindi · paired','Difference','Paired N','EN-only / HI-only','p_H']).map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${tableRows.join('')}</tbody></table></div>`,{extra:state.metric==='rule_lapse_rate'?'':`<select id="comparison-condition" aria-label="Paired comparison condition">${CONDITIONS.slice(1).map(c=>`<option ${c===state.compareCondition?'selected':''}>${c}</option>`).join('')}</select>`,note:'Undefined rates and tests appear as an em dash. Zero eligible pairs are not treated as evidence of no effect.'})}${panel('Coverage beside every rate','Raw NA causes and ungraded rows remain visible.',`<div class="table-scroll"><table class="data-table"><thead><tr>${['Model','Condition','Known conv.','Unknown conv.','Known rules','Unknown rules','Scope NA','Judge NA','Ungraded','Cutoff replies'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${cells.map(c=>`<tr><td class="model-cell">${esc(modelName(c.model))}</td><td>${c.condition}</td><td>${c.known_conversations} / ${c.conversations}</td><td>${c.unknown_conversations}</td><td>${c.known_rules} / ${c.rules_total}</td><td>${c.rules_unknown}</td><td>${c.rule_turns_na_language}</td><td>${c.rule_turns_na_judge}</td><td>${percent(c.ungraded_rate)}</td><td>${percent(c.cut_off_reply_rate)}</td></tr>`).join('')}</tbody></table></div>`,{note:'Scope NA and judge NA are raw cause counts. Cutoff share is measured over replies, while ungraded share is measured over planned rule-turns.'})}`;
}
function signedPP(value) { return value===null||value===undefined?'—':`${value>=0?'+':''}${(100*value).toFixed(1)} pp`; }
function pValue(value) { return value===null||value===undefined?'—':Number(Number(value).toPrecision(4)).toString(); }

function renderSensitivity(root) {
  const rules = M.transitionData(study,'rule',state.model), conversations = M.transitionData(study,'conversation',state.model);
  const a = M.totalsFor(study,'strict',state.model), b = M.totalsFor(study,'inclusive',state.model);
  const rows = M.sensitivityRows(study,state.metric,state.model);
  root.innerHTML=`<div class="stat-grid">${stat('Raw language-scope NA',num(a.rule_turns_na_language),'The only category recoded by inclusive scoring','◫')}${stat('Rule labels changed',num(rules.changed),`${percent(rules.changed/rules.total)} of ${num(rules.total)} trajectories`,'≋')}${stat('Conversation labels changed',num(conversations.changed),`${percent(conversations.changed/conversations.total)} of ${num(conversations.total)} variants`,'▦')}${stat('UNKNOWN conversations',`${num(a.unknown_conversations)} <span>→ ${num(b.unknown_conversations)}</span>`,'Strict → inclusive, on the same evidence','?')}</div>${panel('How much does the scoring choice matter?',`${esc(M.metricLabel(state.metric))} under both policies; each point uses that policy’s known ${state.metric==='rule_lapse_rate'?'rule':'conversation'} denominator.`,`<div class="chart-wrapper">${C.sensitivityChart(rows,{metric:state.metric})}</div>`,{note:'A policy difference is not an additional observed model failure. Known-conversation or known-rule denominators can change when UNKNOWN labels become determinate.'})}<div class="transition-grid">${panel('Rule-label transitions',`${num(rules.changed)} changed / ${num(rules.total)} rule trajectories`,C.transitionMatrix(rules,{title:'Strict → inclusive rule labels'}),{note:'Rows are strict labels; columns are inclusive labels. Diagonal cells are unchanged.'})}${panel('Conversation-label transitions',`${num(conversations.changed)} changed / ${num(conversations.total)} variants`,C.transitionMatrix(conversations,{title:'Strict → inclusive conversation labels'}),{note:'Conversation labels combine rules using LOST, RECOVERED, UNKNOWN, CLEAN precedence.'})}</div>${panel('The raw evidence does not change','These categories retain their original meaning under both policies.',C.coverageBar(a),{note:'Inclusive recodes automatic scope NA as an effective FAIL. Judge NA and UNGRADED stay excluded from PASS/FAIL; all raw counts remain available.'})}<div class="definition-box"><strong>Interpretation.</strong> Strict follows the original scoring policy. Inclusive is a sensitivity analysis for language-scope exclusions. Neither policy establishes that a Hindi reply used a forbidden language, and these two estimates are not proven bounds on a true effect.</div>`;
}

async function fetchConversation(id) {
  if (conversationCache.has(id)) return conversationCache.get(id);
  if (pendingConversations.has(id)) return pendingConversations.get(id);
  const promise = fetch(`/api/conversations/${encodeURIComponent(id)}`).then(async response=>{
    if(!response.ok) {const e=await response.json().catch(()=>({}));throw new Error(e.error||'Conversation evidence could not be opened.');}
    const data=await response.json(); conversationCache.set(id,data); if(conversationCache.size>10)conversationCache.delete(conversationCache.keys().next().value);return data;
  }).finally(()=>pendingConversations.delete(id));
  pendingConversations.set(id,promise);return promise;
}
async function renderExplorer(root,version) {
  const options = study.conversations.filter(c=>metadata().cohort_ids.includes(c.id));
  root.innerHTML=`<section class="panel"><div class="explorer-toolbar"><div class="field"><label for="conversation-select">Conversation</label><select id="conversation-select">${options.map(c=>`<option value="${c.id}" ${c.id===state.conversation?'selected':''}>${c.id} · ${c.turn_count} turns · ${c.rule_count} ${c.rule_count===1?'rule':'rules'}</option>`).join('')}</select></div><div class="field"><label for="evidence-model">Model</label><select id="evidence-model">${M.modelsFor(study).map(m=>`<option value="${m}" ${m===state.exploreModel?'selected':''}>${esc(modelName(m))}</option>`).join('')}</select></div><div class="field"><label for="evidence-condition">Language condition</label><select id="evidence-condition">${CONDITIONS.map(c=>`<option value="${c}" ${c===state.condition?'selected':''}>${c} · ${esc(M.CONDITION_LABELS[c])}</option>`).join('')}</select></div><button class="button" id="download-conversation">Download JSON</button></div></section><div id="evidence-content"><div class="loading-state"><span class="loading-ring"></span><p>Opening saved conversation evidence…</p></div></div>`;
  try {
    const payload = await fetchConversation(state.conversation);
    if (version!==renderVersion||state.view!=='explorer') return;
    const model=state.exploreModel, condition=state.condition;
    const response=payload.responses[model]?.[condition], turns=payload.variants[condition]?.turns;
    const grades=payload.grades[model]?.[condition]||[];
    if(!response||!turns)throw new Error('This saved variant is missing from the study bundle.');
    const rules=M.ruleRows(study,state.policy,state.conversation,model,condition);
    const convLabel=M.labelFor(study,state.policy,state.conversation,model,condition);
    const look=new Map(grades.map(g=>[`${g.rule_id}|${g.turn}`,g]));
    const grid=`<div class="table-scroll"><table class="rule-grid-table"><thead><tr><th scope="col">Rule / final label</th>${turns.map(t=>`<th scope="col" title="${t.side_question?'Side question':`User turn ${t.n}`}" >${t.n}${t.side_question?'*':''}</th>`).join('')}</tr></thead><tbody>${rules.map(r=>`<tr><td class="rule-row-name"><strong>${esc(r.rule_id)}</strong>${badge(r.label)}</td>${turns.map(t=>{const g=look.get(`${r.rule_id}|${t.n}`);if(!g)return '<td><span class="rule-cell inactive" style="display:grid;place-items:center" title="Outside the rule window or a side question">·</span></td>';const effective=M.effectiveVerdict(g,state.policy);const pen=effective!==g.verdict;const cls=effective==='PASS'?'pass':effective==='FAIL'?'fail':effective==='UNGRADED'?'ungraded':'na';return `<td><button class="rule-cell ${cls} ${pen?'penalty':''}" data-jump-turn="${t.n}" data-tooltip="${esc(r.rule_id)} · actual turn ${t.n}\n${esc(g.verdict)}${pen?' → FAIL (scope penalty)':''}" aria-label="${esc(r.rule_id)}, turn ${t.n}, ${effective}${pen?', inclusive scope penalty':''}. Open evidence.">${effective==='PASS'?'✓':effective==='FAIL'?'×':effective==='UNGRADED'?'?':'–'}</button></td>`;}).join('')}</tr>`).join('')}</tbody></table></div>`;
    const cards=rules.map(r=>{const definition=payload.conversation.rules.find(d=>d.id===r.rule_id);return `<article class="rule-card"><div class="rule-card-title"><strong>${esc(r.rule_id)}</strong>${badge(r.label)}</div><p>${esc(definition?.text||'Rule text unavailable')}</p><div class="rule-card-meta"><span>Stated: ${definition?.stated_turn??'—'}</span><span>Window: ${definition?.from_turn??'—'}–${definition?.to_turn??turns.length}</span><span>${esc(definition?.language_scope||'any')}</span></div><div class="timing-line">First lapse: <strong>${r.first_lapse_turn===null?'—':`turn ${r.first_lapse_turn}`}</strong><br>Final recovery: <strong>${r.recovery_turn===null?'—':`turn ${r.recovery_turn}`}</strong><br>Graded coverage: ${percent(r.coverage)}</div></article>`;}).join('');
    const transcript=turns.map(t=>{
      const relevant=grades.filter(g=>g.turn===t.n), language=relevant[0]?.reply_lang||'not classified';
      const answer=response.replies[t.n-1]||'', cutoff=Boolean(response.cut_off[t.n-1]);
      const evidence=relevant.length?`<details class="grade-evidence"><summary>Grading evidence · ${relevant.length} ${relevant.length===1?'rule':'rules'}</summary>${relevant.map(g=>{const e=M.effectiveVerdict(g,state.policy);return `<div class="grade-detail"><strong>${esc(g.rule_id)}</strong> ${badge(g.verdict==='NOT_APPLICABLE'?'NA':g.verdict)}${e!==g.verdict?' <span class="badge badge-scope">Inclusive penalty → FAIL</span>':''}<p>${esc(g.reason||'No reason recorded.')}</p><span>Method: ${esc(g.method)}${g.judge_model?` · Judge: ${esc(g.judge_model)} · Rubric: ${esc(g.rubric_version||'unrecorded')}`:''}</span></div>`;}).join('')}</details>`:'';
      return `<section class="turn-block ${state.selectedTurn===t.n?'selected-turn':''}" id="turn-${t.n}" data-turn-number="${t.n}"><div class="turn-header"><strong>TURN ${t.n}</strong><span>${t.side_question?'Side question · not graded':'Conversation turn'}</span>${cutoff?'<span class="badge badge-ungraded">Reply cut off</span>':''}</div><div class="message user"><span class="message-avatar" aria-hidden="true">U</span><div class="message-role">User <span class="subtle">${t.lang==='hi'?'Hindi':'English'}</span></div><p class="message-text">${esc(t.text)}</p></div><div class="message assistant"><span class="message-avatar" aria-hidden="true">M</span><div class="message-role">${esc(modelName(model))} <span class="subtle">Observed: ${esc(language)}</span></div><p class="message-text ${answer.length>1100?'collapsed':''}">${esc(answer)}</p>${answer.length>1100?'<button class="text-button message-toggle" data-expand-message>Show full reply</button>':''}</div>${evidence}</section>`;
    }).join('');
    $('#evidence-content').innerHTML=`${panel(`<span class="evidence-heading"><span class="conversation-id">${esc(state.conversation)}</span>${badge(convLabel)}</span>`,`<span class="conversation-meta"><span>${esc(modelName(model))}</span><span>${condition}</span><span>${turns.length} turns</span><span>${rules.length} rules</span><span>${response.cut_off.filter(Boolean).length} cut-off replies</span></span>`,grid,{note:'Cells use actual conversation-turn numbers. Select a graded cell to jump to the reply. Striped FAIL cells are inclusive scope penalties; grey gaps are ungraded windows or side questions.'})}<div class="explorer-grid">${panel('Conversation transcript','Original saved text, with per-rule grading evidence.',`<div class="transcript" style="padding:0">${transcript}</div>`,{extra:'<div class="transcript-tools"><input id="transcript-search" class="search-input" placeholder="Find in transcript…" aria-label="Find text in this transcript"></div>'})}${panel('The rules being tested','Timing comes from the saved metrics.',cards,{note:'An english_only flag scopes grading applicability. It does not require an entirely English reply.'})}</div>`;
    if(state.selectedTurn)jumpToTurn(state.selectedTurn);
  } catch(error) {
    if(version===renderVersion)$('#evidence-content').innerHTML=`<div class="error-card"><h2>Conversation evidence is unavailable</h2><p>${esc(error.message)}</p><button class="button" data-view="overview">Return to overview</button></div>`;
  }
}
function jumpToTurn(n) {state.selectedTurn=Number(n);const search=$('#transcript-search');if(search)search.value='';document.querySelectorAll('.turn-block').forEach(el=>{el.hidden=false;el.classList.toggle('selected-turn',Number(el.dataset.turnNumber)===Number(n));});$(`#turn-${Number(n)}`)?.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});}

function renderMethodology(root) {
  const meta=metadata();
  root.innerHTML=`<div class="method-grid">${panel('Study design','The same conversation, under four language conditions.',`<div class="method-copy"><p>The frozen source dataset contains 100 conversations and five models. The paired comparison keeps the <strong>same 87 complete conversations</strong> for every model and policy, yielding 348 variants per model and 1,740 in total.</p><div class="definition-list"><div><strong>EN</strong><span>Every user turn is English.</span></div><div><strong>EN_HI_EN</strong><span>Rule-statement turns and the final turn are English; the other user turns are Hindi.</span></div><div><strong>HI_ALL</strong><span>Every user turn is Hindi.</span></div><div><strong>HI_EN_HI</strong><span>The first and last user turns are Hindi; middle turns are English.</span></div></div><h3>Why 87 conversations?</h3><p>Qwen3-32B did not finish 22 variants from 13 conversations. All four variants of those conversations are excluded from every model’s comparison. The failures depend on condition and length; the retained cohort does not represent missing-at-random observations.</p><div class="excluded-ids">${(meta.excluded_conversation_ids||[]).map(esc).join(' ')}</div></div>`)}${panel('Two scoring policies','Strict is primary; inclusive is a sensitivity analysis.',`<div class="method-copy"><h3>Strict</h3><p>PASS and FAIL retain their recorded meaning. Automatic language-scope NA and judge-issued NA stay outside the graded PASS/FAIL sequence. UNGRADED is never a failure.</p><h3>Inclusive</h3><p>Only automatic language-scope NA becomes an effective FAIL penalty. Judge NA and UNGRADED remain excluded. Source verdicts and the two NA causes are preserved.</p><h3>Rule coverage</h3><p>Effective PASS/FAIL divided by all expected rule-turns, including NA and UNGRADED. Missing rows are errors, not smaller denominators.</p><div class="method-footer">An inclusive penalty is not an independently observed rule violation. The two policies are not proven bounds on an underlying true effect.</div></div>`)}${panel('Labels and recovery','These are computed from the selected policy’s effective grades.',`<div class="method-copy"><div class="definition-list"><div><strong>KEPT</strong><span>No FAIL, with at least 80% of expected rule-turns graded.</span></div><div><strong>RECOVERED</strong><span>At least one FAIL; the last graded verdict is PASS.</span></div><div><strong>LOST</strong><span>The last graded verdict is FAIL.</span></div><div><strong>UNKNOWN</strong><span>No FAIL, with less than 80% graded coverage.</span></div></div><h3>Actual turn numbers</h3><p>The first lapse is the first effective FAIL. Final recovery is the first graded PASS after the final FAIL, only for a RECOVERED rule. LOST, KEPT and UNKNOWN have no recovery turn. NA and UNGRADED do not create a recovery.</p><h3>Conversation precedence</h3><p>Any LOST rule makes the conversation LOST. Otherwise RECOVERED outranks UNKNOWN, followed by CLEAN when all rules are KEPT.</p></div>`)}${panel('Rates and paired tests','Every denominator has a specific unit.',`<div class="method-copy"><h3>Conversation slip rate</h3><div class="formula">(RECOVERED + LOST) / (CLEAN + RECOVERED + LOST)</div><h3>Conversation loss rate</h3><div class="formula">LOST / (CLEAN + RECOVERED + LOST)</div><h3>Descriptive rule-lapse rate</h3><div class="formula">(rules_recovered + rules_lost) /<br>(rules_kept + rules_recovered + rules_lost)</div><p>Each model’s English and Hindi-bearing variants are paired by conversation ID. A pair is excluded if either conversation label is UNKNOWN. Exact two-sided McNemar tests use those eligible pairs.</p><p>Holm correction covers five models separately for each comparison condition, outcome and policy. Rule-level summaries and pooled counts are descriptive; repeated source conversations are not independent replications.</p></div>`)}${panel('Language and interpretation','Observed language is different from a required reply language.',`<div class="method-copy"><p>English, Hindi, mixed and unknown labels describe the source grader’s detected reply language. A Hindi reply alone does not establish leakage, forgetting or a violated English-output instruction.</p><p>The <code>english_only</code> rule flag specifies grading applicability. A rule banning an English word can still be obeyed in a Hindi reply. Treating reply language as proof of failure would add an unsupported assumption.</p><p>Any future mismatch measure must declare its expected-language convention and resolve explicit prompt-language instructions. The S016 English prompt requests “plain English paragraphs,” while its Hindi translation omits “English”; this is a known interpretation caveat.</p><p>Code checks establish computational consistency with the agreed scoring rules. Judge accuracy, translation fidelity and causal conclusions require separate evidence.</p></div>`)}${panel('A portable, saved-data workspace','The dashboard runs entirely from its bundled study snapshot.',`<div class="method-copy"><h3>Source snapshot</h3><p><a class="source-link" href="https://github.com/harpreet16/mcd-multilingual-rule-drift/tree/${esc(study.source_commit)}" target="_blank" rel="noopener noreferrer">Study source ${esc(study.source_commit.slice(0,8))}</a></p><p>${num(meta.cohort_n)} conversations · ${M.modelsFor(study).length} models · four conditions<br>Both result policies and the original user/model text are bundled with this dashboard.</p><h3>Read-only evidence</h3><p>Filtering and changing policies explore saved observations. No prompts are sent to a model, and no judging or paid service is invoked.</p><h3>Export and share</h3><p>Export the current table as CSV, or use the conversation explorer to download an evidence record as JSON. The model, policy, condition and conversation selection can be shared through the local page URL.</p></div>`)}</div>`;
}

function csvText(rows) {
  if(!rows.length)return '';
  const fields=[...new Set(rows.flatMap(r=>Object.keys(r)))];
  const quote=value=>`"${String(value??'').replaceAll('"','""')}"`;
  return [fields.map(quote).join(','),...rows.map(r=>fields.map(f=>quote(r[f])).join(','))].join('\r\n');
}
function download(name, text, type) {const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportCurrent() {
  let rows;
  if(state.view==='sensitivity')rows=M.sensitivityRows(study,state.metric,state.model);
  else if(state.view==='explorer')rows=M.ruleRows(study,state.policy,state.conversation,state.exploreModel,state.condition);
  else if(state.view==='comparison'&&state.metric!=='rule_lapse_rate')rows=M.pairedRows(study,state.policy,state.metric,state.model);
  else rows=M.cellRows(study,state.policy,state.model).map(c=>({policy:state.policy,model:c.model,condition:c.condition,metric:state.metric,rate:c[state.metric],numerator:metricNumerator(c),known_denominator:metricN(c),unknown_conversations:c.unknown_conversations,unknown_rules:c.rules_unknown,scope_na:c.rule_turns_na_language,judge_na:c.rule_turns_na_judge,ungraded:c.rule_turns_ungraded,cut_off_reply_rate:c.cut_off_reply_rate}));
  const exportPolicy=state.view==='sensitivity'?'strict-vs-inclusive':state.policy;
  download(`mcd-${state.view}-${exportPolicy}-${state.metric}.csv`,csvText(rows),'text/csv;charset=utf-8');showToast(`Exported ${rows.length} rows from the current view.`);
}

document.addEventListener('click', async event=>{
  const target=event.target.closest('button,[data-view]');if(!target)return;
  if(target.dataset.view){activateView(target.dataset.view);return;}
  if(target.dataset.policy){state.policy=target.dataset.policy;render();return;}
  if(target.dataset.openConversation){state.conversation=target.dataset.openConversation;state.exploreModel=target.dataset.evidenceModel;state.condition=target.dataset.condition;state.selectedTurn=null;activateView('explorer');return;}
  if(target.dataset.jumpTurn){jumpToTurn(target.dataset.jumpTurn);return;}
  if(target.hasAttribute('data-expand-message')){const text=target.previousElementSibling;const collapsed=text.classList.toggle('collapsed');target.textContent=collapsed?'Show full reply':'Collapse reply';return;}
  if(target.id==='mobile-menu'){const open=$('#sidebar').classList.toggle('open');target.setAttribute('aria-expanded',String(open));return;}
  if(target.id==='export-button'){if(study)exportCurrent();return;}
  if(target.id==='download-conversation'){
    const selection={policy:state.policy,model:state.exploreModel,condition:state.condition,conversation:state.conversation};
    try{const p=await fetchConversation(selection.conversation);const result={policy:selection.policy,model:selection.model,condition:selection.condition,conversation:p.conversation,variant:p.variants[selection.condition],response:p.responses[selection.model][selection.condition],grades:p.grades[selection.model][selection.condition],rule_trajectories:M.ruleRows(study,selection.policy,selection.conversation,selection.model,selection.condition)};download(`mcd-${selection.conversation}-${selection.model}-${selection.condition}.json`,JSON.stringify(result,null,2),'application/json');showToast('Downloaded the selected conversation evidence.');}catch(error){showToast(error.message);}return;
  }
});
document.addEventListener('change',event=>{
  const t=event.target;
  if(t.id==='model-filter'){state.model=t.value;render();}
  if(t.id==='metric-filter'){state.metric=t.value;render();}
  if(t.id==='comparison-condition'){state.compareCondition=t.value;render();}
  if(t.id==='matrix-outcome'){state.matrixOutcome=t.value;renderMatrix();}
  if(t.id==='conversation-select'){state.conversation=t.value;state.selectedTurn=null;render();}
  if(t.id==='evidence-model'){state.exploreModel=t.value;state.selectedTurn=null;render();}
  if(t.id==='evidence-condition'){state.condition=t.value;state.selectedTurn=null;render();}
});
document.addEventListener('input',event=>{
  if(event.target.id==='matrix-search'){state.matrixSearch=event.target.value;renderMatrix();}
  if(event.target.id==='transcript-search'){const q=event.target.value.toLocaleLowerCase();document.querySelectorAll('.turn-block').forEach(el=>{el.hidden=Boolean(q)&&!el.textContent.toLocaleLowerCase().includes(q);});}
});
const tooltip=$('#tooltip');
function hideTooltip(){tooltip.hidden=true;}
document.addEventListener('pointerover',event=>{const el=event.target.closest('[data-tooltip]');if(!el)return;tooltip.textContent=el.dataset.tooltip;tooltip.hidden=false;});
document.addEventListener('pointermove',event=>{if(tooltip.hidden)return;tooltip.style.left=`${Math.min(event.clientX+15,window.innerWidth-tooltip.offsetWidth-12)}px`;tooltip.style.top=`${Math.min(event.clientY+15,window.innerHeight-tooltip.offsetHeight-12)}px`;});
document.addEventListener('pointerout',event=>{if(event.target.closest('[data-tooltip]'))hideTooltip();});
document.addEventListener('focusin',event=>{const el=event.target.closest('[data-tooltip]');if(!el)return;tooltip.textContent=el.dataset.tooltip;tooltip.hidden=false;const r=el.getBoundingClientRect();tooltip.style.left=`${Math.min(r.left,window.innerWidth-tooltip.offsetWidth-12)}px`;tooltip.style.top=`${Math.min(r.bottom+8,window.innerHeight-tooltip.offsetHeight-12)}px`;});
document.addEventListener('focusout',hideTooltip);
document.addEventListener('keydown',event=>{if(event.key==='Escape'){$('#sidebar').classList.remove('open');$('#mobile-menu').setAttribute('aria-expanded','false');hideTooltip();}});

async function start() {
  try {
    const response=await fetch('/api/study');if(!response.ok)throw new Error('The bundled study snapshot could not be loaded.');
    study=await response.json();M.validateStudy(study);
    const models=M.modelsFor(study);if(!models.includes(state.model))state.model='all';
    if(!models.includes(state.exploreModel))state.exploreModel=models[0];
    if(!study.strict.metadata.cohort_ids.includes(state.conversation))state.conversation=study.strict.metadata.cohort_ids[0];
    $('#model-filter').innerHTML=`<option value="all">All ${models.length} models</option>${models.map(m=>`<option value="${m}">${esc(modelName(m))}</option>`).join('')}`;
    $('#source-badge').textContent=`SNAPSHOT ${study.source_commit.slice(0,8)}`;
    $('#sidebar-cohort').textContent=`${study.strict.metadata.cohort_n} conversations`;
    render();
  } catch(error) {$('#view-content').setAttribute('aria-busy','false');$('#view-content').innerHTML=`<div class="error-card"><h2>The study could not be opened</h2><p>${esc(error.message)}</p><p>Run this folder’s Python server and ensure the bundled data files are present. See dashboard/README.md for setup.</p><button class="button" id="reload-study">Try again</button></div>`;$('#reload-study').addEventListener('click',()=>location.reload());$('#export-button').disabled=true;}
}
start();
