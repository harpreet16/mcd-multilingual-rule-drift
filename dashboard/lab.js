import * as M from './model.js';
import * as L from './lab-model.js';
import { pairedFlow, policyFlow, coverageScatter } from './lab-charts.js';

const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const CONDITIONS=Object.keys(M.CONDITION_LABELS),TABS={paired:'Paired outcomes',policy:'Policy shifts',coverage:'Coverage landscape'};
const COLORS={EN:'#4263a7',EN_HI_EN:'#dfa56a',HI_ALL:'#219786',HI_EN_HI:'#d96c73'};
const initial=new URLSearchParams(location.search);
const settings={tab:Object.hasOwn(TABS,initial.get('lab_tab'))?initial.get('lab_tab'):'paired',condition:CONDITIONS.slice(1).includes(initial.get('lab_condition'))?initial.get('lab_condition'):'HI_ALL',metric:initial.get('lab_metric')==='slip_rate'?'slip_rate':'loss_rate',level:'conversation',conditionFilter:'all',axis:'coverage',pair:'hindi_only',flow:null,point:null,search:'',label:'all',page:1};
const percent=v=>M.percent(v,1),integer=v=>M.number(v),pvalue=v=>Number.isFinite(v)?Number(v.toPrecision(4)).toString():'—';
const pp=v=>Number.isFinite(v)?`${v>=0?'+':''}${(100*v).toFixed(1)} pp`:'—';
const pairNames={neither:'Neither condition',en_only:'English only',hindi_only:'Comparison only',both:'Both conditions',excluded:'UNKNOWN exclusions'};
const badge=v=>`<span class="badge badge-${String(v).toLowerCase()}">${esc(v)}</span>`;

/** Additional descriptive views over saved results; every interaction preserves source identities. */
export function mountLab({root,study,policy,model,onModel,onPolicyControl,onExplore}) {
  let shownModel=model,disposed=false,currentData,currentPoints=[],evidence=[],evidenceKind='',animationFrame=0;
  const abort=new AbortController(),$=s=>root.querySelector(s);
  const pairedModel=()=>shownModel==='all'?'qwen3_4b':shownModel;
  function sync(){const p=new URLSearchParams(location.search);p.set('lab_tab',settings.tab);p.set('lab_condition',settings.condition);p.set('lab_metric',settings.metric);history.replaceState(null,'',`${location.pathname}?${p}`);}
  function resetList(){settings.page=1;settings.search='';}
  function options(values,selected){return values.map(([value,label])=>`<option value="${value}" ${selected===value?'selected':''}>${esc(label)}</option>`).join('');}
  function field(label,id,values,selected){return `<label class="lab-field">${label}<select id="${id}" aria-label="${label}">${options(values,selected)}</select></label>`;}
  function stat(label,value,detail){return `<div class="lab-stat"><span>${label}</span><strong>${value}</strong><small>${detail}</small></div>`;}
  function controls(){
    const models=M.modelsFor(study).map(m=>[m,M.MODEL_LABELS[m]]);
    let result=field('Graph model','lab-model',settings.tab==='paired'?models:[['all','All 5 models'],...models],settings.tab==='paired'?pairedModel():shownModel);
    if(settings.tab==='paired')result+=field('Compared language condition','lab-condition',CONDITIONS.slice(1).map(c=>[c,M.CONDITION_LABELS[c]]),settings.condition);
    else result+=field('Filter language condition','lab-condition-filter',[['all','All four conditions'],...CONDITIONS.map(c=>[c,M.CONDITION_LABELS[c]])],settings.conditionFilter);
    if(settings.tab!=='policy')result+=field('Conversation outcome','lab-metric',[['loss_rate','Loss · final lost rule'],['slip_rate','Slip · any effective rule failure']],settings.metric);
    else result+=`<div class="lab-field"><span>Trajectory unit</span><div role="group" aria-label="Policy flow unit">${[['conversation','Conversations'],['rule','Rules']].map(([v,t])=>`<button class="lab-chip ${settings.level===v?'selected':''}" data-lab-level="${v}" aria-pressed="${settings.level===v}">${t}</button>`).join('')}</div></div>`;
    return result;
  }
  function frame({animate=true}={}){
    if(disposed)return;stopReplay();sync();onPolicyControl(settings.tab!=='policy');
    const tooltip=document.getElementById('tooltip');if(tooltip)tooltip.hidden=true;
    let graph;
    if(settings.tab==='paired')graph=pairedContent();
    if(settings.tab==='policy')graph=policyContent();
    if(settings.tab==='coverage')graph=coverageContent();
    root.innerHTML=`<div class="visual-lab"><nav class="lab-tabs" role="tablist" aria-label="Interactive graph type">${Object.entries(TABS).map(([id,label])=>`<button role="tab" tabindex="${settings.tab===id?0:-1}" class="${settings.tab===id?'active':''}" aria-selected="${settings.tab===id}" aria-controls="lab-panel" id="lab-tab-${id}" data-lab-tab="${id}">${label}<small>${id==='paired'?'Same conversation, two conditions':id==='policy'?'Same evidence, two scoring policies':'Coverage beside the failure rate'}</small></button>`).join('')}</nav><section class="panel lab-main" id="lab-panel" role="tabpanel" aria-labelledby="lab-tab-${settings.tab}"><div class="lab-toolbar">${controls()}<div class="lab-toolbar-actions"><button class="button" data-lab-action="replay">Replay chart</button><button class="button" data-lab-action="export">Export data</button></div></div>${graph}</section><section class="panel lab-evidence"><header class="panel-header"><div><h2 class="panel-title" id="lab-evidence-title">${esc(evidenceTitle())}</h2><p class="panel-subtitle" id="lab-evidence-description">${esc(evidenceDescription())}</p></div></header><div class="panel-body"><div class="lab-evidence-tools"><input class="search-input" id="lab-search" aria-label="Search graph evidence by conversation ID" placeholder="Find a conversation ID…" value="${esc(settings.search)}">${settings.tab==='coverage'?field('Evidence conversation label','lab-label',[['all','All outcomes'],...['CLEAN','RECOVERED','LOST','UNKNOWN'].map(x=>[x,x])],settings.label):''}<span>Display filters never change graph rates or saved tests.</span></div><div id="lab-evidence-list"></div></div></section><p class="lab-bottom-note">Fixed comparison cohort: the same 87 source conversation IDs. All views use saved results. Repeated model and language observations are not independent replications.</p></div>`;
    drawEvidence();if(animate)replay();
  }
  function heading(kicker,title,description){return `<header class="lab-heading"><span>${kicker}</span><h2>${title}</h2><p>${description}</p></header>`;}
  function pairedContent(){
    const data=currentData=L.pairedOutcomes(study,{policy,model:pairedModel(),condition:settings.condition,metric:settings.metric});
    const cell=data.cells.find(c=>c.id===settings.pair);evidence=settings.pair==='excluded'?data.excluded:cell?.rows||[];evidenceKind='paired';
    const test=data.test,event=settings.metric==='loss_rate'?'terminal loss':'a slip';
    return `${heading('PAIRED CONVERSATION OUTCOMES','Which conversations change outcome?',`Each band links the English outcome with ${esc(settings.condition)} for the same eligible conversation IDs. Band width represents a conversation count.`)}<div class="lab-stat-strip">${stat('Eligible pairs',integer(data.paired_n),`of ${data.cohort_n} retained source IDs`)}${stat('Excluded UNKNOWN pairs',integer(data.excluded_n),'unknown on either side')}${stat('English only',integer(data.cells.find(c=>c.id==='en_only').count),`scored ${event}`)}${stat('Comparison only',integer(data.cells.find(c=>c.id==='hindi_only').count),`scored ${event}`)}</div><div class="lab-chart">${pairedFlow(data,{selected:settings.pair})}</div><div class="lab-pair-cards" role="group" aria-label="Inspect paired outcome category">${[...data.cells,{id:'excluded',count:data.excluded_n}].map(c=>`<button class="lab-count-card ${settings.pair===c.id?'selected':''}" data-lab-pair="${c.id}" aria-pressed="${settings.pair===c.id}"><strong>${c.count}</strong><span>${pairNames[c.id]}</span></button>`).join('')}</div><div class="lab-saved-test"><div><span>English · paired</span><strong>${percent(test.en_rate_paired)}</strong></div><div><span>${esc(settings.condition)} · paired</span><strong>${percent(test.hindi_rate_paired)}</strong></div><div><span>Difference</span><strong>${pp(test.paired_difference)}</strong></div><div><span>Saved adjusted p<sub>H</sub></span><strong>${pvalue(test.p_holm)}</strong></div></div><p class="lab-explanation">Both rates use the same ${data.paired_n} eligible IDs. Exact McNemar tests compare English-only with comparison-only events; p<sub>H</sub> is the saved Holm adjustment across five models for this condition, outcome and policy. Selecting a band only filters the evidence list. No statistical test is recalculated.</p>`;
  }
  function policyContent(){
    const data=currentData=L.policyFlows(study,{model:shownModel,condition:settings.conditionFilter,level:settings.level});
    const positive=data.flows.filter(f=>f.count>0);
    if(!positive.some(f=>f.id===settings.flow))settings.flow=positive.find(f=>f.id==='UNKNOWN|LOST')?.id||positive[0]?.id;
    evidence=data.flows.find(f=>f.id===settings.flow)?.rows||[];evidenceKind='policy';
    return `${heading('IDENTITY-ALIGNED POLICY FLOWS','What changes when the scoring policy changes?','Follow the same rule or conversation from its strict label to its inclusive label. These bands compare scoring policies, not language transitions or changes over time.')}<div class="lab-stat-strip">${stat('Trajectories shown',integer(data.total),`${settings.level==='rule'?'rule':'conversation'} histories`)}${stat('Changed labels',integer(data.changed),percent(data.total?data.changed/data.total:null))}${stat('Unchanged labels',integer(data.unchanged),'same source and target label')}${stat('Policies compared','2','Strict primary · inclusive sensitivity')}</div><div class="lab-chart">${policyFlow(data,{selected:settings.flow})}</div><div class="lab-flow-select">${field('Inspect label transition','lab-flow',positive.map(f=>[f.id,`${f.from} → ${f.to} · ${f.count}`]),settings.flow)}<span>Each band retains the exact model, conversation, condition${settings.level==='rule'?' and rule':''} identities.</span></div><p class="lab-explanation">Inclusive turns only automatic language-scope NA into an effective FAIL penalty. Judge NA and UNGRADED remain excluded. A changed label is a consequence of the scoring assumption; it is not an additional observed violation or proof that a Hindi reply used a forbidden language.</p>`;
  }
  function coverageContent(){
    const points=currentPoints=L.coveragePoints(study,{policy,model:shownModel,metric:settings.metric}).filter(p=>settings.conditionFilter==='all'||p.condition===settings.conditionFilter);
    if(!points.some(p=>`${p.model}|${p.condition}`===settings.point))settings.point=points[0]?`${points[0].model}|${points[0].condition}`:null;
    const selected=points.find(p=>`${p.model}|${p.condition}`===settings.point);
    currentData=selected;evidence=selected?L.coverageEvidence(study,{policy,model:selected.model,condition:selected.condition,label:settings.label}):[];evidenceKind='coverage';
    return `${heading('COVERAGE AND FAILURE RATES','Read the outcome alongside what could be graded.','Each point is one model × language-condition cell. Inspect the known conversation denominator and expected rule-check coverage before comparing failure rates.')}<div class="lab-axis-controls" role="group" aria-label="Coverage horizontal axis">${[['coverage','Effective grading coverage'],['unknown_share','UNKNOWN conversation share']].map(([axis,label])=>`<button class="lab-chip ${settings.axis===axis?'selected':''}" data-lab-axis="${axis}" aria-pressed="${settings.axis===axis}">${label}</button>`).join('')}<span>${points.length} model / condition points</span></div><div class="lab-condition-legend">${CONDITIONS.map(c=>`<span><i style="background:${COLORS[c]}"></i>${c}</span>`).join('')}</div><div class="lab-chart">${coverageScatter(points,{selected:settings.point,axis:settings.axis})}</div><div class="lab-flow-select">${field('Inspect model / condition','lab-point',points.map(p=>[`${p.model}|${p.condition}`,`${M.MODEL_LABELS[p.model]} · ${p.condition}`]),settings.point)}<span>Select a point or choose its model and condition here when points overlap.</span></div>${selected?`<div class="lab-selected-point"><span>${esc(M.MODEL_LABELS[selected.model])} · ${selected.condition}</span><div>${stat('Selected failure rate',percent(selected.rate),`${selected.numerator} / ${selected.known} known conversations`)}${stat('Grading coverage',percent(selected.coverage),`${selected.graded} / ${selected.expected} expected rule checks`)}${stat('UNKNOWN outcomes',`${selected.unknown} / ${selected.total}`,percent(selected.unknown_share))}${stat('Scope NA / judge NA',`${selected.scope_na} / ${selected.judge_na}`,'raw grading categories')}</div></div>`:''}<p class="lab-explanation">These points are descriptive, unpooled cell summaries. Grading coverage is effective PASS + FAIL divided by all expected rule checks; the failure rate uses known conversation outcomes. Under inclusive scoring, higher effective coverage can result from recoding scope NA, not new evidence or better judge accuracy. The scatter shows association, not a causal effect or a new correlation significance test.</p>`;
  }
  function evidenceTitle(){
    if(evidenceKind==='paired')return `${settings.pair==='excluded'?'Excluded pairs':pairNames[settings.pair]} · ${evidence.length} conversation IDs`;
    if(evidenceKind==='policy')return `${settings.flow?.replace('|',' → ')||'Selected transition'} · ${evidence.length} ${settings.level==='rule'?'rule':'conversation'} trajectories`;
    return currentData?`${M.MODEL_LABELS[currentData.model]} · ${currentData.condition} · conversation outcomes`:'Selected point evidence';
  }
  function evidenceDescription(){
    if(evidenceKind==='paired')return settings.pair==='excluded'?'These source IDs are excluded from the paired test because at least one outcome is UNKNOWN.':'Open either language condition for the exact same source conversation.';
    if(evidenceKind==='policy')return 'Inspect the strict and inclusive interpretation of the same saved conversation.';
    return 'All 87 source IDs belong to this cell; use the label filter to inspect particular outcomes.';
  }
  function openButton(row,condition,selectedPolicy,label){return `<button class="lab-evidence-open" data-lab-open="${esc(row.conv_id)}" data-lab-open-model="${esc(row.model)}" data-lab-open-condition="${esc(condition)}" data-lab-open-policy="${selectedPolicy}" aria-label="Inspect ${esc(row.conv_id)} ${esc(M.MODEL_LABELS[row.model])} ${esc(condition)} under ${selectedPolicy}">${label}</button>`;}
  function drawEvidence(){
    if(!$('#lab-evidence-list'))return;
    const wanted=settings.search.trim().toLowerCase();const rows=evidence.filter(r=>!wanted||r.conv_id.toLowerCase().includes(wanted));
    const pages=Math.max(1,Math.ceil(rows.length/10));settings.page=Math.min(settings.page,pages);const start=(settings.page-1)*10;
    const heads=evidenceKind==='paired'?['Conversation','English label','Comparison label','Inspect saved evidence']:evidenceKind==='policy'?['Conversation / rule','Model / condition','Strict label','Inclusive label','Inspect interpretation']:['Conversation','Outcome label','Inspect saved evidence'];
    const cells=row=>evidenceKind==='paired'?`<td>${esc(row.conv_id)}</td><td>${badge(row.en_label)}</td><td>${badge(row.label)}</td><td>${openButton(row,'EN',policy,'EN')}${openButton(row,row.condition,policy,row.condition)}</td>`:evidenceKind==='policy'?`<td>${esc(row.conv_id)}${row.rule_id?` · ${esc(row.rule_id)}`:''}</td><td>${esc(M.MODEL_LABELS[row.model])}<small>${row.condition}</small></td><td>${badge(row.from)}</td><td>${badge(row.to)}</td><td>${openButton(row,row.condition,'strict','Strict')}${openButton(row,row.condition,'inclusive','Inclusive')}</td>`:`<td>${esc(row.conv_id)}</td><td>${badge(row.label)}</td><td>${openButton(row,row.condition,policy,'Open conversation')}</td>`;
    $('#lab-evidence-list').innerHTML=rows.length?`<div class="table-scroll"><table class="data-table lab-evidence-table"><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.slice(start,start+10).map(r=>`<tr>${cells(r)}</tr>`).join('')}</tbody></table></div>`:'<div class="empty-state">No source records match this display selection. The graph and saved tests are unchanged.</div>';
    $('#lab-evidence-list').insertAdjacentHTML('beforeend',`<div class="lab-pagination"><span>${rows.length?start+1:0}–${Math.min(start+10,rows.length)} of ${rows.length} displayed records</span><div><button class="button button-small" data-lab-action="previous-page" ${settings.page===1?'disabled':''}>Previous rows</button><button class="button button-small" data-lab-action="next-page" ${settings.page>=pages?'disabled':''}>More rows</button></div></div>`);
  }
  function stopReplay(){cancelAnimationFrame(animationFrame);root.querySelector('.lab-chart')?.classList.remove('lab-animating');}
  function replay(){stopReplay();if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;const chart=$('.lab-chart');void chart.offsetWidth;animationFrame=requestAnimationFrame(()=>{if(!disposed)chart.classList.add('lab-animating');});}
  function exportData(){
    let rows;
    if(settings.tab==='paired')rows=[...currentData.cells.flatMap(cell=>cell.rows.map(r=>({...r,category:cell.id,eligible:true}))),...currentData.excluded.map(r=>({...r,category:'excluded',eligible:false}))].map(r=>({...r,policy,metric:settings.metric}));
    else if(settings.tab==='policy')rows=currentData.rows;
    else rows=currentPoints;
    const fields=[...new Set(rows.flatMap(r=>Object.keys(r)))],quote=v=>`"${String(v??'').replaceAll('"','""')}"`;
    const text=[fields,...rows.map(r=>fields.map(f=>r[f]))].map(row=>row.map(quote).join(',')).join('\r\n');
    const a=document.createElement('a'),url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));a.href=url;a.download=`mcd-visual-lab-${settings.tab}-${settings.tab==='policy'?'strict-vs-inclusive':policy}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function selectTarget(element,{focus=false}={}){
    const pair=element.dataset.labPair,flow=element.dataset.labFlow,point=element.dataset.labPoint;
    if(pair!==undefined)settings.pair=pair;
    if(flow!==undefined)settings.flow=flow;
    if(point!==undefined)settings.point=point;
    resetList();frame({animate:false});
    if(focus){const name=pair!==undefined?'labPair':flow!==undefined?'labFlow':'labPoint',value=pair??flow??point;[...root.querySelectorAll('[data-lab-pair],[data-lab-flow],[data-lab-point]')].find(el=>el.dataset[name]===value)?.focus({preventScroll:true});}
  }
  root.addEventListener('click',event=>{
    const t=event.target.closest('button,[data-lab-pair],[data-lab-flow],[data-lab-point]');if(!t)return;
    if(t.dataset.labTab){settings.tab=t.dataset.labTab;resetList();frame();return;}
    if(t.dataset.labLevel){settings.level=t.dataset.labLevel;settings.flow=null;resetList();frame();return;}
    if(t.dataset.labAxis){settings.axis=t.dataset.labAxis;frame();return;}
    if(t.hasAttribute('data-lab-pair')||t.hasAttribute('data-lab-flow')||t.hasAttribute('data-lab-point')){selectTarget(t);return;}
    if(t.dataset.labOpen){onExplore({conv_id:t.dataset.labOpen,model:t.dataset.labOpenModel,condition:t.dataset.labOpenCondition,policy:t.dataset.labOpenPolicy});return;}
    if(t.dataset.labAction==='replay')replay();
    if(t.dataset.labAction==='export')exportData();
    if(t.dataset.labAction==='previous-page'){settings.page--;drawEvidence();}
    if(t.dataset.labAction==='next-page'){settings.page++;drawEvidence();}
  },{signal:abort.signal});
  root.addEventListener('change',event=>{
    const t=event.target;
    if(t.id==='lab-model'){shownModel=t.value;onModel(shownModel);}
    if(t.id==='lab-condition')settings.condition=t.value;
    if(t.id==='lab-condition-filter')settings.conditionFilter=t.value;
    if(t.id==='lab-metric')settings.metric=t.value;
    if(t.id==='lab-flow')settings.flow=t.value;
    if(t.id==='lab-point')settings.point=t.value;
    if(t.id==='lab-label')settings.label=t.value;
    if(t.id.startsWith('lab-')){resetList();frame();}
  },{signal:abort.signal});
  root.addEventListener('input',event=>{if(event.target.id==='lab-search'){settings.search=event.target.value;settings.page=1;drawEvidence();}},{signal:abort.signal});
  root.addEventListener('keydown',event=>{
    const target=event.target.closest('[data-lab-pair],[data-lab-flow],[data-lab-point]');
    if(target&&target.tagName.toLowerCase()!=='button'&&['Enter',' '].includes(event.key)){event.preventDefault();selectTarget(target,{focus:true});}
    if(event.target.getAttribute('role')==='tab'&&['ArrowRight','ArrowLeft','Home','End'].includes(event.key)){
      event.preventDefault();const ids=Object.keys(TABS),index=ids.indexOf(settings.tab);settings.tab=event.key==='Home'?ids[0]:event.key==='End'?ids.at(-1):ids[(index+(event.key==='ArrowRight'?1:-1)+ids.length)%ids.length];resetList();frame();$(`[data-lab-tab="${settings.tab}"]`).focus();
    }
  },{signal:abort.signal});
  root.addEventListener('focusin',event=>{if(event.target.closest('[data-lab-pair],[data-lab-flow],[data-lab-point]'))stopReplay();},{signal:abort.signal});
  root.addEventListener('animationend',event=>{if(['lab-band-reveal','lab-point-in'].includes(event.animationName))stopReplay();},{signal:abort.signal});
  frame();
  return ()=>{disposed=true;abort.abort();cancelAnimationFrame(animationFrame);};
}
