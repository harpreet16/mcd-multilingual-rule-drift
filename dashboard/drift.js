import * as M from './model.js';
import * as D from './drift-model.js';
import { renderDriftChart } from './drift-charts.js';

const CONDITIONS=['EN','EN_HI_EN','HI_ALL','HI_EN_HI'];
const COLORS={EN:'#4263a7',EN_HI_EN:'#dfa56a',HI_ALL:'#219786',HI_EN_HI:'#d96c73'};
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pct=value=>M.percent(value,1);
const short={EN:'All English',EN_HI_EN:'English / Hindi / English',HI_ALL:'All Hindi',HI_EN_HI:'Hindi / English / Hindi'};
const initial=new URLSearchParams(location.search);
const choices={baseline:initial.get('drift_baseline')==='HI_ALL'?'HI_ALL':'EN',mode:initial.get('drift_mode')==='absolute'?'absolute':'relative',check:1,condition:'HI_ALL',range:'7',hidden:new Set(),verdict:'all',page:1};
const records=new WeakMap();

// A single shared, bounded load avoids repeated requests when controls change.
function loadData(study,fetchConversation,progress) {
  let record=records.get(study);
  if(!record){
    record={done:0,total:study.strict.metadata.cohort_ids.length,listeners:new Set()};records.set(study,record);
    const ids=study.strict.metadata.cohort_ids;
    record.promise=(async()=>{
      const payloads=new Array(ids.length);let next=0;
      await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{
        while(next<ids.length){const index=next++;const payload=await fetchConversation(ids[index]);
          // Replies are validated with their grades; only grade rows survive aggregation.
          payloads[index]=payload;
          record.done++;record.listeners.forEach(notify=>notify(record.done,record.total));
        }
      }));
      return D.buildDriftData(study,payloads);
    })().catch(error=>{records.delete(study);throw error;});
  }
  record.listeners.add(progress);progress(record.done,record.total);
  return {promise:record.promise,unsubscribe:()=>record.listeners.delete(progress)};
}

/** Read-only charts over the frozen source cohort; no new significance tests. */
export function mountDrift({root,study,policy,model,fetchConversation,onModel,onExplore}) {
  let data,disposed=false,unsubscribe=()=>{},shownModel=model,replayFrame=0,profileKey='',profileCache;
  const abort=new AbortController();
  const $=selector=>root.querySelector(selector);
  const maxCheck=()=>choices.range==='all'?data.max_check:Math.min(7,data.max_check);
  const modelLabel=()=>shownModel==='all'?'Average of 5 models':M.MODEL_LABELS[shownModel];
  const profiles=()=>{const key=`${policy}|${shownModel}|${maxCheck()}`;if(key!==profileKey){profileCache=D.driftProfiles(data,{policy,model:shownModel,maxCheck:maxCheck()});profileKey=key;}return profileCache;};
  function url(){const p=new URLSearchParams(location.search);p.set('drift_baseline',choices.baseline);p.set('drift_mode',choices.mode);history.replaceState(null,'',`${location.pathname}?${p}`);}
  function frame(){
    if(disposed||!data)return;
    choices.check=Math.min(choices.check,maxCheck());url();
    root.innerHTML=`<div class="drift-workspace"><section class="panel drift-main"><header class="drift-heading"><div><span class="drift-kicker">INTERACTIVE RULE-CHECK PROFILE</span><h2>${choices.mode==='relative'?`How far does each condition drift <br>from the ${choices.baseline==='EN'?'English':'Hindi'} baseline?`:'How often do the rules pass <br>at each scheduled check?'}</h2><p>${choices.mode==='relative'?'The dark zero line is the selected baseline. Above it means a higher pass share; below it means a lower pass share.':'Each line shows PASS divided by effective PASS + FAIL, at the same scheduled check number.'}</p><p class="drift-caution"><strong>Read with care.</strong> This is descriptive, not a paired test. Only about one rule in five is checked six or more times, so later points rest on fewer, different rules; a hollow point means fewer than 30 graded checks. A rise or fall there can come from that change in rules rather than from drift.</p></div><span class="drift-study-tag">Same ${M.resultFor(study,policy).metadata.cohort_n} conversations</span></header><div class="drift-controls"><div class="drift-control-group"><span>Baseline</span><div role="group" aria-label="Rule drift baseline">${['EN','HI_ALL'].map(c=>`<button class="drift-pill ${choices.baseline===c?'selected':''}" data-drift-baseline="${c}" aria-pressed="${choices.baseline===c}">${short[c]}</button>`).join('')}</div></div><div class="drift-control-group drift-model-control"><span>Model</span><div role="group" aria-label="Rule drift model"><button class="drift-pill ${shownModel==='all'?'selected':''}" data-drift-model="all" aria-pressed="${shownModel==='all'}">Average of 5</button>${M.modelsFor(study).map(m=>`<button class="drift-pill ${shownModel===m?'selected':''}" data-drift-model="${m}" aria-pressed="${shownModel===m}">${esc(M.MODEL_LABELS[m])}</button>`).join('')}</div></div></div><div class="drift-chart-toolbar"><div class="drift-mode" role="group" aria-label="Rule drift display">${[['relative','Difference from baseline'],['absolute','Pass rates']].map(([value,label])=>`<button class="drift-pill ${choices.mode===value?'selected':''}" data-drift-mode="${value}" aria-pressed="${choices.mode===value}">${label}</button>`).join('')}</div><div class="drift-plot-actions"><label>Check range<select id="drift-range" aria-label="Rule check range"><option value="7" ${choices.range==='7'?'selected':''}>First 7 checks</option><option value="all" ${choices.range==='all'?'selected':''}>All ${data.max_check} checks</option></select></label><button class="button drift-replay" data-drift-action="replay">Replay lines</button><button class="button" data-drift-action="csv">Export rates</button></div></div><div class="drift-legend" role="group" aria-label="Toggle condition lines">${CONDITIONS.map(c=>`<button class="drift-legend-button ${choices.hidden.has(c)?'muted':''}" data-drift-legend="${c}" aria-pressed="${!choices.hidden.has(c)}" ${c===choices.baseline?'disabled':''}><span style="background:${c===choices.baseline&&choices.mode==='relative'?'#263f50':COLORS[c]}"></span>${M.conditionName(c)}${c===choices.baseline?' · baseline':''}</button>`).join('')}</div><div id="drift-chart"></div><div class="drift-chart-footnote"><span><i class="drift-sparse-key"></i> Hollow points: fewer than 30 effective graded check rows in a condition or its baseline.</span><span>Select a point to inspect its contributing checks.</span></div><div class="drift-definition">${shownModel==='all'?'<strong>Average of 5:</strong> an equal-weight mean of the five model rates, not a pooled pass fraction. A mean is unavailable if any model has no graded support.':'<strong>Single model:</strong> PASS / effective PASS + FAIL among that model’s checks.'} Only effective PASS and FAIL enter the pass-rate denominator; remaining NA and UNGRADED are excluded. ${policy==='inclusive'?'<strong>Inclusive sensitivity:</strong> automatic scope NA is an effective failure penalty. It is not an additional observed violation.':''}</div></section><section class="panel drift-inspection"><header class="panel-header"><div><h2 class="panel-title">What supports check <span id="drift-check-label">${choices.check}</span>?</h2><p class="panel-subtitle">${esc(modelLabel())} · ${esc(policy)} scoring. Counts below are raw check rows, not independent conversations.</p></div><label class="drift-check-selector">Inspect check <input type="range" id="drift-check" min="1" max="${maxCheck()}" value="${choices.check}" aria-label="Inspect scheduled rule check"></label></header><div class="panel-body"><div id="drift-support"></div><div id="drift-evidence"></div></div></section><details class="panel drift-numbers"><summary>Show the numbers <span>Rates and support counts for the current selection</span></summary><div id="drift-table"></div></details><section class="drift-method"><strong>How to read this view</strong><p>Check 1 is a rule’s first expected check in its grading window. NA and UNGRADED still occupy their scheduled positions; side questions are not rule checks. Check number is not the conversation-turn number, elapsed time, or the age of the rule.</p><p>Later checks can contain fewer rules and source conversations. Different conditions may have different graded subsets. Differences here are descriptive pointwise rate differences, not the paired conversation effects or p-values on the Results page. Connecting points does not establish causal forgetting or a survival probability.</p></section></div>`;
    drawChart();drawSupport();drawTable();replay();
  }
  function drawChart(){stopReplay();const series=D.buildDriftSeries(profiles(),{baseline:choices.baseline,mode:choices.mode});$('#drift-chart').innerHTML=renderDriftChart(series,{baseline:choices.baseline,mode:choices.mode,selectedCheck:choices.check,hiddenConditions:[...choices.hidden]});}
  function rawBar(p){
    const parts=[['PASS',p.pass,'#219786'],['Observed FAIL',p.observed_fail,'#d96c73'],['Scope NA',p.scope_na,'#b5a2cf'],['Judge NA',p.judge_na,'#8ab5d0'],['UNGRADED',p.ungraded,'#b4bfce']];
    return `<div class="drift-raw-bar" aria-label="Raw grade composition">${parts.filter(([,count])=>count>0).map(([label,count,color])=>`<span style="width:${100*count/p.expected}%;background:${color}" title="${label}: ${count} / ${p.expected}" aria-label="${label}: ${count} / ${p.expected}"></span>`).join('')}</div>`;
  }
  function drawSupport(){
    const selected=profiles().filter(p=>p.check===choices.check);$('#drift-check-label').textContent=choices.check;$('#drift-check').value=choices.check;
    $('#drift-support').innerHTML=`<div class="drift-support-grid">${CONDITIONS.map(c=>{const p=selected.find(p=>p.condition===c);if(!p)return '';return `<button class="drift-support-card ${choices.condition===c?'active':''}" data-drift-support="${c}" aria-pressed="${choices.condition===c}"><span class="drift-condition"><i style="background:${COLORS[c]}"></i>${M.conditionName(c)}</span><strong>${pct(p.pass_rate)}</strong><span>${p.graded} / ${p.expected} effective graded checks</span><span>${p.conv_n} source conversations · ${p.models_n} / ${p.model_count} models with support</span>${rawBar(p)}<span class="drift-support-caption">Raw PASS / FAIL / scope NA / judge NA / UNGRADED</span></button>`;}).join('')}</div>`;
    drawEvidence();
  }
  function drawEvidence(){
    const rows=D.driftEvidence(data,{policy,model:shownModel,condition:choices.condition,check:choices.check,verdict:choices.verdict});
    const perPage=10,start=(choices.page-1)*perPage,last=Math.max(1,Math.ceil(rows.length/perPage));if(choices.page>last){choices.page=last;return drawEvidence();}
    $('#drift-evidence').innerHTML=`<div class="drift-evidence-heading"><div><h3>Inspect the contributing evidence</h3><p>${esc(choices.condition)} · check ${choices.check} · select a row to open its actual conversation turn.</p></div><label>Effective verdict<select id="drift-verdict" aria-label="Filter drift evidence verdict">${[['all','All checks'],['PASS','PASS'],['FAIL','FAIL (including penalties)'],['NOT_APPLICABLE','NA'],['UNGRADED','UNGRADED']].map(([value,label])=>`<option value="${value}" ${choices.verdict===value?'selected':''}>${label}</option>`).join('')}</select></label></div>${rows.length?`<div class="table-scroll"><table class="data-table drift-evidence-table"><thead><tr><th>Conversation / rule</th><th>Model</th><th>Actual turn</th><th>Raw verdict</th><th>Effective verdict</th></tr></thead><tbody>${rows.slice(start,start+perPage).map(r=>`<tr><td><button class="drift-evidence-open" data-drift-open="${esc(r.conv_id)}" data-drift-evidence-model="${esc(r.model)}" data-drift-evidence-condition="${esc(r.condition)}" data-drift-turn="${r.turn}">${esc(r.conv_id)} · ${esc(r.rule_id)}</button></td><td>${esc(M.MODEL_LABELS[r.model])}</td><td>${r.turn}</td><td>${r.raw_verdict==='NOT_APPLICABLE'?'NA':esc(r.raw_verdict)}</td><td><span class="badge ${r.effective_verdict==='PASS'?'badge-pass':r.effective_verdict==='FAIL'?'badge-fail':'badge-unknown'}">${r.effective_verdict==='NOT_APPLICABLE'?'NA':esc(r.effective_verdict)}</span>${r.effective_verdict!==r.raw_verdict?'<span class="drift-penalty-label">Scope penalty</span>':''}</td></tr>`).join('')}</tbody></table></div>`:'<div class="empty-state">No checks match this evidence filter. The chart’s rates are unchanged.</div>'}<div class="drift-pagination"><span>${rows.length?start+1:0}–${Math.min(start+perPage,rows.length)} of ${rows.length} check rows · display filter only</span><div><button class="button button-small" data-drift-action="previous-page" ${choices.page===1?'disabled':''}>Previous rows</button><button class="button button-small" data-drift-action="next-page" ${choices.page>=last?'disabled':''}>More rows</button></div></div>`;
  }
  function drawTable(){
    const list=profiles();
    $('#drift-table').innerHTML=`<div class="table-scroll"><table class="data-table drift-profile-table"><caption>${esc(modelLabel())} · absolute pass rates under ${esc(policy)} scoring</caption><thead><tr><th>Condition</th>${Array.from({length:maxCheck()},(_,i)=>`<th>Check ${i+1}</th>`).join('')}</tr></thead><tbody>${CONDITIONS.map(c=>`<tr><td>${M.conditionName(c)}</td>${Array.from({length:maxCheck()},(_,i)=>{const p=list.find(p=>p.condition===c&&p.check===i+1);return `<td>${p?`<button data-drift-table-check="${i+1}" data-drift-table-condition="${c}">${pct(p.pass_rate)}<small>graded ${p.graded} / ${p.expected}</small></button>`:'—'}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div><p class="drift-table-note">Rates above are absolute, even when the plot shows baseline differences. For Average of 5, the rates are equal-model means; the displayed graded counts are pooled support counts, not that mean’s denominator.</p>`;
  }
  function select(check,condition){choices.check=Number(check);if(condition)choices.condition=condition;choices.page=1;drawChart();drawSupport();}
  function stopReplay(){cancelAnimationFrame(replayFrame);$('#drift-chart')?.classList.remove('drift-preparing','drift-replaying');}
  function replay(){
    stopReplay();const chart=$('#drift-chart');
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    // One moving reveal window keeps paths, markers and gaps aligned by check.
    chart.classList.add('drift-preparing');void chart.offsetWidth;
    replayFrame=requestAnimationFrame(()=>{if(!disposed){chart.classList.remove('drift-preparing');chart.classList.add('drift-replaying');}});
  }
  function exportCSV(){
    const rows=profiles(),fields=['model','condition','check','policy','pass_rate','graded','expected','conv_n','models_n','model_count','pass','observed_fail','penalties','scope_na','judge_na','ungraded'];
    const text=[fields,...rows.map(r=>fields.map(f=>r[f]??''))].map(row=>row.map(v=>`"${String(v).replaceAll('"','""')}"`).join(',')).join('\r\n');
    const link=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));link.href=url;link.download=`mcd-rule-check-profile-${policy}-${shownModel}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function begin(){
    root.innerHTML='<div class="loading-state"><span class="loading-ring"></span><h2>Opening the rule-check profiles</h2><p id="drift-loading" role="status">Reading the fixed conversation cohort…</p></div>';
    const loading=loadData(study,fetchConversation,(done,total)=>{if(!disposed&&$('#drift-loading'))$('#drift-loading').textContent=`Loaded ${done} / ${total} saved conversations. No model calls.`;});unsubscribe=loading.unsubscribe;
    try{data=await loading.promise;if(!disposed)frame();}
    catch(error){if(!disposed)root.innerHTML=`<div class="error-card"><h2>The rule-check profiles could not be opened</h2><p>${esc(error.message)}</p><button class="button" data-drift-action="retry">Retry profiles</button></div>`;}
    finally{loading.unsubscribe();}
  }
  root.addEventListener('click',event=>{
    const t=event.target.closest('[data-drift-check],button');if(!t)return;
    if(t.dataset.driftBaseline){choices.baseline=t.dataset.driftBaseline;choices.hidden.delete(choices.baseline);frame();return;}
    if(t.dataset.driftModel){shownModel=t.dataset.driftModel;onModel(shownModel);frame();return;}
    if(t.dataset.driftMode){choices.mode=t.dataset.driftMode;frame();return;}
    if(t.dataset.driftLegend){choices.hidden.has(t.dataset.driftLegend)?choices.hidden.delete(t.dataset.driftLegend):choices.hidden.add(t.dataset.driftLegend);frame();return;}
    if(t.dataset.driftCheck){select(t.dataset.driftCheck,t.dataset.driftCondition);return;}
    if(t.dataset.driftTableCheck){select(t.dataset.driftTableCheck,t.dataset.driftTableCondition);$('#drift-support').scrollIntoView({block:'center',behavior:'smooth'});return;}
    if(t.dataset.driftSupport){choices.condition=t.dataset.driftSupport;choices.page=1;drawSupport();return;}
    if(t.dataset.driftOpen){onExplore({conv_id:t.dataset.driftOpen,model:t.dataset.driftEvidenceModel,condition:t.dataset.driftEvidenceCondition,turn:Number(t.dataset.driftTurn)});return;}
    if(t.dataset.driftAction==='replay')replay();
    if(t.dataset.driftAction==='csv')exportCSV();
    if(t.dataset.driftAction==='next-page'){choices.page++;drawEvidence();}
    if(t.dataset.driftAction==='previous-page'){choices.page--;drawEvidence();}
    if(t.dataset.driftAction==='retry')begin();
  },{signal:abort.signal});
  root.addEventListener('input',event=>{if(event.target.id==='drift-check')select(event.target.value);},{signal:abort.signal});
  root.addEventListener('change',event=>{
    if(event.target.id==='drift-range'){choices.range=event.target.value;choices.page=1;frame();}
    if(event.target.id==='drift-verdict'){choices.verdict=event.target.value;choices.page=1;drawEvidence();}
  },{signal:abort.signal});
  root.addEventListener('keydown',event=>{const point=event.target.closest('[data-drift-check]');if(point&&['Enter',' '].includes(event.key)){event.preventDefault();select(point.dataset.driftCheck,point.dataset.driftCondition);}},{signal:abort.signal});
  root.addEventListener('focusin',event=>{if(event.target.closest('[data-drift-check]'))stopReplay();},{signal:abort.signal});
  root.addEventListener('animationend',event=>{if(event.animationName==='drift-reveal')stopReplay();},{signal:abort.signal});
  begin();
  return ()=>{disposed=true;unsubscribe();abort.abort();cancelAnimationFrame(replayFrame);};
}
