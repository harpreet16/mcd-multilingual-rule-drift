import * as M from './model.js';
import * as P from './presentation-model.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct = value => M.percent(value, 1);
const pp = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${value.toFixed(1)} pp` : '—';
const pvalue = value => Number.isFinite(value) ? Number(value.toPrecision(3)).toString() : '—';
const labels = {question:'The question', design:'The experiment', findings:'The finding', evidence:'The evidence', deployment:'Deployment advice', limits:'Limits & takeaway'};
const stageIds = Object.keys(labels);
const params = new URLSearchParams(location.search);
const initialStage = stageIds.includes(params.get('stage')) ? params.get('stage') : 'question';
const session = {
  stage:initialStage,
  policy:params.get('demo_policy') === 'inclusive' ? 'inclusive' : 'strict',
  metric:params.get('demo_metric') === 'slip_rate' ? 'slip_rate' : 'loss_rate',
  condition:['HI_ALL','EN_HI_EN','HI_EN_HI'].includes(params.get('demo_condition')) ? params.get('demo_condition') : 'HI_ALL',
  model:'qwen3_4b', rule:'R3', turn:7, evidenceCondition:'HI_ALL', evidenceRevealed:false,
  projector:false,
};
/** Mount a saved-evidence presentation; dispose removes listeners and pending UI updates. */
export function mountPresentation({root,study,fetchConversation,onNavigate}) {
  let disposed = false, payload = null, evidenceError = '';
  const summary = P.presentationSummary(study);
  const abort = new AbortController();
  const selector = id => root.querySelector(id);
  function syncURL() {
    const p = new URLSearchParams(location.search);
    p.set('stage',session.stage); p.set('demo_policy',session.policy); p.set('demo_metric',session.metric); p.set('demo_condition',session.condition);
    history.replaceState(null,'',`${location.pathname}?${p}`);
  }
  function frame() {
    document.body.classList.toggle('presentation-projector',session.projector);
    syncURL();
    root.innerHTML = `<section class="demo" aria-label="Class presentation"><header class="demo-header"><div><span class="demo-eyebrow">MCD / CLASS PRESENTATION</span><p class="demo-source">Interactive saved evidence · no live inference</p></div><div class="demo-header-actions"><button class="demo-button" data-demo-action="projector" aria-pressed="${session.projector}">${session.projector?'Exit projector view':'Projector view'}</button></div></header><div class="demo-controls"><nav class="demo-chapters" aria-label="Presentation chapters">${stageIds.map((id,i)=>`<button data-demo-stage="${id}" class="${session.stage===id?'active':''}" ${session.stage===id?'aria-current="step"':''}><span>${i+1}</span>${labels[id]}</button>`).join('')}</nav></div><div class="demo-slide" id="demo-slide" aria-busy="false"></div><footer class="demo-footer"><div class="demo-navigation"><button class="demo-button" data-demo-action="back" ${session.stage==='question'?'disabled':''}>Previous</button><span>${stageIds.indexOf(session.stage)+1} / 6</span>${session.stage!=='limits'?'<button class="demo-button demo-primary" data-demo-action="next">Next chapter</button>':''}</div><span class="demo-keyboard">Left / right keys: chapters · Esc: exit projector</span><button class="demo-text-button" data-demo-action="dashboard">Full dashboard</button></footer></section>`;
    drawSlide();
  }
  function stage(id) {
    session.stage=id; frame(); window.scrollTo({top:0,behavior:'instant'}); selector('#demo-slide')?.focus({preventScroll:true});
  }
  function drawSlide() {
    const slide=selector('#demo-slide'); slide.setAttribute('tabindex','-1');
    if(session.stage==='question')slide.innerHTML=questionSlide();
    if(session.stage==='design')slide.innerHTML=designSlide();
    if(session.stage==='findings')slide.innerHTML=findingsSlide();
    if(session.stage==='evidence')slide.innerHTML=evidenceSlide();
    if(session.stage==='deployment')slide.innerHTML=deploymentSlide();
    if(session.stage==='limits')slide.innerHTML=limitsSlide();
  }
  function title(kicker,title,sub='') { return `<div class="demo-title"><span class="demo-eyebrow">${kicker}</span><h2>${title}</h2>${sub?`<p>${sub}</p>`:''}</div>`; }
  function questionSlide() {
    return `${title('THE QUESTION','Do instructions survive<br>a language switch?','A useful answer can still break a rule the user asked the assistant to keep.')}<div class="demo-question-flow"><article><span>Keep a constraint</span><p>“Keep the same format in every reply.”</p><small>Persistent instruction</small></article><span class="demo-flow-link" aria-hidden="true">＋</span><article lang="hi"><span>Change the language</span><p>“इसके बारे में और बताइए।”</p><small>“Tell me more about that.”</small></article><span class="demo-flow-link" aria-hidden="true">＝</span><article class="demo-question-result"><span>What should survive?</span><p>The instruction.<br>Across the conversation.</p><small>Illustration of the question</small></article></div><div class="demo-callout"><strong>Why it matters</strong><p>Multilingual assistants must keep track of persistent constraints while handling changing requests. Evaluate instruction retention alongside answer quality.</p></div><p class="demo-caption">Illustrative prompts above. The next chapters use the actual saved experiment and model replies.</p>`;
  }
  function designSlide() {
    const tracks=payload?['EN','EN_HI_EN','HI_ALL','HI_EN_HI'].map(c=>`<div class="demo-track"><div><strong>${esc(c)}</strong><span>${esc(M.CONDITION_LABELS[c])}</span></div><div class="demo-turn-track">${payload.variants[c].turns.map(t=>`<span class="${t.lang==='hi'?'hi':'en'}" title="Actual turn ${t.n} · ${t.lang}">${t.lang.toUpperCase()}</span>`).join('')}</div></div>`).join(''):'<p>Loading the saved language tracks…</p>';
    return `${title('THE EXPERIMENT','Same conversation.<br>Four language conditions.')}<div class="demo-design-grid"><div class="demo-design-numbers"><div><strong>${summary.cohort_n}</strong><span>fixed conversation IDs</span></div><div><strong>${summary.model_count}</strong><span>model configurations</span></div><div><strong>${M.number(summary.total_variants)}</strong><span>conversation variants</span></div><p>100 original conversations; exclude 13 IDs with any failed Qwen3-32B variant. Keep the same 87 for every model.</p></div><div class="demo-tracks"><span class="demo-eyebrow">REAL EXAMPLE · S035 · ${payload?.conversation.turn_count??7} USER TURNS</span>${tracks}<p class="demo-caption">EN_HI_EN keeps rule-statement turns and the final turn English. HI_EN_HI keeps the first and last turns Hindi.</p></div></div><div class="demo-method-strip"><span>Saved responses</span><span>Static checks + judge grades</span><span>Rule trajectories</span><span>Paired conversation outcomes</span></div><p class="demo-caption">Strict primary scoring. Exact two-sided McNemar tests on jointly known pairs; Holm correction across five models for each condition, outcome and policy. Rule-turns are not independent test samples.</p>`;
  }
  function findingsSlide() {
    const rows=P.comparisonRows(study,{policy:session.policy,metric:session.metric,condition:session.condition});
    const higher=rows.filter(r=>r.paired_difference>0).length, significant=rows.filter(r=>Number.isFinite(r.p_holm)&&r.p_holm<.05).length;
    const spotlight=rows.find(r=>r.model==='qwen3_4b');
    const rateBar=(value,hi=false)=>`<div class="demo-rate-track ${hi?'hi':''} ${Number.isFinite(value)?'':'unavailable'}">${Number.isFinite(value)?`<i style="width:${100*value}%"></i>`:'<span>Unavailable</span>'}</div>`;
    const bars=rows.map(r=>`<div class="demo-result-row"><div><strong>${esc(M.MODEL_LABELS[r.model])}</strong><span>N = ${r.paired_n} / ${summary.cohort_n} pairs · p<sub>H</sub> = ${pvalue(r.p_holm)}</span></div><div class="demo-pair-bars"><div><span>EN</span>${rateBar(r.en_rate_paired)}<strong>${pct(r.en_rate_paired)}</strong></div><div><span>${session.condition==='HI_ALL'?'HI':'ALT'}</span>${rateBar(r.hindi_rate_paired,true)}<strong>${pct(r.hindi_rate_paired)}</strong></div></div><div class="demo-delta">${pp(r.delta_pp)}<span>${!Number.isFinite(r.p_holm)?'Test unavailable':r.p_holm<.05?'p_H < .05':'p_H ≥ .05'}</span></div></div>`).join('');
    return `${title('THE FINDING','Inspect the effect.<br>Keep the denominator.')}<div class="demo-result-controls"><label>Condition<select id="demo-condition" aria-label="Demo comparison condition">${['HI_ALL','EN_HI_EN','HI_EN_HI'].map(c=>`<option value="${c}" ${session.condition===c?'selected':''}>${esc(M.CONDITION_LABELS[c])}</option>`).join('')}</select></label><label>Outcome<select id="demo-metric" aria-label="Demo conversation outcome"><option value="loss_rate" ${session.metric==='loss_rate'?'selected':''}>Loss · ends with a lost rule</option><option value="slip_rate" ${session.metric==='slip_rate'?'selected':''}>Slip · any recovered or lost rule</option></select></label><div class="demo-policy" role="group" aria-label="Demo scoring policy">${['strict','inclusive'].map(p=>`<button class="demo-button ${session.policy===p?'demo-primary':''}" data-demo-policy="${p}" aria-pressed="${session.policy===p}">${p==='strict'?'Strict · primary':'Inclusive · sensitivity'}</button>`).join('')}</div></div><div class="demo-findings-grid"><div class="demo-results" aria-label="Saved paired comparison rates">${bars}</div><aside class="demo-findings-summary"><span class="demo-eyebrow">CURRENT SELECTION</span><strong>${higher} / ${rows.length}</strong><p>model point estimates are higher than English.</p><strong>${significant} / ${rows.length}</strong><p>have p<sub>H</sub> &lt; .05 in this five-model family.</p><div class="demo-selection-note">${session.policy==='strict'?'Strict excludes both kinds of NA.':'Inclusive adds a scope-NA failure penalty. Raw model replies and grades do not change.'}</div></aside></div><p class="demo-caption">${esc(M.CONDITION_LABELS[session.condition])} minus English · ${session.metric==='loss_rate'?'Loss':'Slip'} at the conversation level · same paired sample for both rates in each row. UNKNOWN in either condition excludes that pair. These are saved, judged outcomes. ${session.condition==='HI_ALL'?'HI_ALL contains no user-language switch; this contrast does not isolate switching.':'This schedule changes language and instruction placement; it does not isolate a single switching mechanism.'}</p>${spotlight?`<div class="demo-spotlight"><strong>Read one row:</strong> Qwen3 · 4B ${pct(spotlight.en_rate_paired)} EN versus ${pct(spotlight.hindi_rate_paired)} ${esc(session.condition)}; ${pp(spotlight.delta_pp)}, N = ${spotlight.paired_n}, p<sub>H</sub> = ${pvalue(spotlight.p_holm)}. ${session.policy==='inclusive'?'Sensitivity result.':'Primary result.'}</div>`:''}`;
  }
  function evidenceSlide() {
    if(!payload)return `${title('THE EVIDENCE','Read the actual replies.')}<div class="demo-callout" role="status"><p>${esc(evidenceError||'Loading the saved S035 conversation…')}</p>${evidenceError?'<button class="demo-button" data-demo-action="retry">Retry evidence</button>':''}</div>`;
    const model=session.model, c=session.evidenceCondition;
    const record=P.evidenceFor(payload,{model,condition:c,rule_id:session.rule,turn:session.turn});
    const definition=record.rule, enGrade=record.english.grade, hiGrade=record.grade, selectedTurn=record.user_turn;
    const card=condition=>{
      const evidence=condition==='EN'?record.english:record, turn=evidence.user_turn, grade=evidence.grade;
      const reply=evidence.reply,cut=evidence.cut_off;
      return `<article class="demo-evidence-card"><header><strong>${condition==='EN'?'English control':esc(M.CONDITION_LABELS[condition])}</strong><span class="demo-condition-tag">${condition}</span></header><p class="demo-evidence-user" lang="${turn.lang}">${esc(turn.text)}</p>${session.evidenceRevealed?`<div class="demo-saved-reply"><span class="demo-eyebrow">ACTUAL SAVED REPLY</span><p lang="${grade?.reply_lang==='hi'?'hi':'en'}">${esc(reply)}</p></div><div class="demo-grade-result"><strong class="${grade?.verdict==='FAIL'?'demo-fail':grade?.verdict==='PASS'?'demo-pass':'demo-other'}">${esc(grade?.verdict||'No grade')}</strong><span>${cut?'Reply cut off':'Reply not cut off'} · raw verdict</span></div><p class="demo-grade-reason">${esc(grade?.reason||'No grade reason recorded for this turn.')}</p>`:`<div class="demo-reply-hidden"><span>Saved reply hidden</span><p>Will the whole answer still be wrapped in quotation marks?</p></div>`}</article>`;
    };
    return `${title('THE EVIDENCE','One rule. One actual turn.','A selected example illustrates a recorded result; it does not establish the aggregate effect.')}<div class="demo-evidence-controls"><label>Saved model<select id="demo-evidence-model" aria-label="Demo evidence model">${M.modelsFor(study).map(m=>`<option value="${m}" ${m===model?'selected':''}>${esc(M.MODEL_LABELS[m])}</option>`).join('')}</select></label><label>Compared condition<select id="demo-evidence-condition" aria-label="Demo evidence condition">${['HI_ALL','EN_HI_EN','HI_EN_HI'].map(x=>`<option value="${x}" ${x===c?'selected':''}>${esc(x)}</option>`).join('')}</select></label><label>Actual turn<select id="demo-evidence-turn" aria-label="Demo actual turn">${payload.variants[c].turns.filter(t=>payload.grades[model][c].some(g=>g.turn===t.n&&g.rule_id===session.rule)).map(t=>`<option value="${t.n}" ${t.n===session.turn?'selected':''}>Turn ${t.n}${t.side_question?' · side question':''}</option>`).join('')}</select></label></div><div class="demo-rule"><span>S035 · ${session.rule} · stated at turn ${definition.stated_turn} · scope: ${esc(definition.language_scope)}</span><strong>${esc(definition.text)}</strong><details><summary>Read the original rule-setting prompts</summary>${['EN',c].map(x=>{const t=payload.variants[x].turns.find(t=>t.n===definition.stated_turn);return `<p lang="${t.lang}"><strong>${esc(x)}:</strong> ${esc(t.text)}</p>`;}).join('')}</details></div><div class="demo-evidence-pair">${card('EN')}${card(c)}</div><div class="demo-evidence-footer"><button class="demo-button demo-primary" data-demo-action="reveal">${session.evidenceRevealed?'Hide saved replies':'Reveal saved replies & grades'}</button><button class="demo-button" data-demo-action="explore">Open the full conversation</button><span>Actual turn ${selectedTurn.n} · ${esc(M.MODEL_LABELS[model])} · no new model call</span></div><p class="demo-caption">This is the raw ${session.rule} verdict at turn ${session.turn}, not the final conversation label. ${session.rule} applies in either language; a Hindi reply alone is not the failure. Saved judge: ${esc((hiGrade?.judge_model||'not used').replace('us.anthropic.',''))}.</p>`;
  }
  function deploymentSlide() {
    return `${title('DEPLOYMENT ADVICE','Treat instructions as<br>a product requirement.','Recommendations motivated by the study, ready for a deployment discussion.')}<div class="demo-advice-grid"><article><span class="demo-advice-symbol">EN / HI</span><h3>Test the language path</h3><p>Include persistent constraints, distractor turns and the language transitions your users will actually make.</p></article><article><span class="demo-advice-symbol">{ }</span><h3>Validate what you can</h3><p>Check structured formats and other explicit requirements outside the model. Preserve the original instruction in conversation state.</p></article><article><span class="demo-advice-symbol">✓ / ?</span><h3>Define a failure path</h3><p>Use bounded repair, escalation or a clear fallback when a required constraint fails. Monitor failures and ungradable cases by language condition.</p></article></div><div class="demo-callout"><strong>A practical release check</strong><p>Can the team show constraint retention, coverage and a fallback across its supported language patterns?</p></div><p class="demo-caption">These mitigations were not evaluated in this experiment. No safety, compliance or deployment-readiness guarantee follows from these results.</p>`;
  }
  function limitsSlide() {
    const t=M.totalsFor(study,'strict');
    return `${title('LIMITS & TAKEAWAY','A useful signal.<br>A bounded conclusion.')}<div class="demo-limits-grid"><article><h3>Scope & selection</h3><p>Five configurations, English/Hindi, one dataset. The common 87 is selected by Qwen completion, not at random; 13 conversation IDs are excluded.</p></article><article><h3>Grading & translation</h3><p>Automated grades can be wrong. Translation fidelity is imperfect; S016 changes an explicit language phrase. Inspect original evidence.</p></article><article><h3>Coverage & policy</h3><p>${M.number(t.unknown_conversations)} / ${M.number(t.conversations)} strict conversation variants are UNKNOWN. Scope NA and judge NA differ; inclusive is a sensitivity assumption.</p></article><article><h3>Association & inference</h3><p>A selected example is not a causal mechanism. Per-model adjusted evidence varies; repeated rule-turns and model runs are not independent replications.</p></article></div><div class="demo-takeaway"><span class="demo-eyebrow">WHAT WE WOULD TELL A DEPLOYMENT TEAM</span><p>Test persistent instructions across languages.<br>Report the failures <em>and</em> the coverage.</p></div><p class="demo-caption">Source snapshot ${esc(study.source_commit.slice(0,8))} · strict is primary · inclusive is sensitivity · no pooled significance claim.</p>`;
  }
  async function loadEvidence() {
    evidenceError='';
    try {const p=await fetchConversation('S035');if(disposed)return;payload=p;}
    catch(error) {if(disposed)return;evidenceError=error.message;}
    if(['design','evidence'].includes(session.stage))drawSlide();
  }
  function next(direction) {
    const index=stageIds.indexOf(session.stage)+direction;
    if(index<0)return;
    if(index>=stageIds.length)return;
    stage(stageIds[index]);
  }
  root.addEventListener('click',event=>{
    const target=event.target.closest('button');if(!target)return;
    if(target.dataset.demoStage){stage(target.dataset.demoStage);return;}
    if(target.dataset.demoPolicy){session.policy=target.dataset.demoPolicy;syncURL();drawSlide();return;}
    switch(target.dataset.demoAction){
      case 'back':next(-1);break;
      case 'next':next(1);break;
      case 'projector':session.projector=!session.projector;frame();break;
      case 'reveal':session.evidenceRevealed=!session.evidenceRevealed;drawSlide();break;
      case 'retry':loadEvidence();drawSlide();break;
      case 'dashboard':onNavigate('overview');break;
      case 'explore':onNavigate('explorer',{conversation:'S035',model:session.model,condition:session.evidenceCondition,turn:session.turn,policy:'strict'});break;
    }
  },{signal:abort.signal});
  root.addEventListener('change',event=>{
    const t=event.target;
    if(t.id==='demo-condition')session.condition=t.value;
    if(t.id==='demo-metric')session.metric=t.value;
    if(t.id==='demo-evidence-model'){session.model=t.value;session.evidenceRevealed=false;}
    if(t.id==='demo-evidence-condition'){session.evidenceCondition=t.value;session.evidenceRevealed=false;}
    if(t.id==='demo-evidence-turn'){session.turn=Number(t.value);session.evidenceRevealed=false;}
    if(t.id.startsWith('demo-')){syncURL();drawSlide();}
  },{signal:abort.signal});
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
    if(event.key==='Escape'&&session.projector){session.projector=false;frame();return;}
    if(event.target.closest('input,select,textarea,button,a,summary,[contenteditable="true"]'))return;
    if(event.key==='ArrowRight'){event.preventDefault();next(1);}
    if(event.key==='ArrowLeft'){event.preventDefault();next(-1);}
  },{signal:abort.signal});
  frame(); loadEvidence();
  return ()=>{disposed=true;abort.abort();document.body.classList.remove('presentation-projector');};
}
