import {state,ui,api,esc,fullDate,sameId,dialog,recoverSession,modal,icon,money} from './core.js';
import {heading} from './views.js';
let generation=0,detailGeneration=0,controller,detailController;
const labels={agent:'Assistant answers',payment:'Payment screening',monitoring:'Fraud monitoring',news:'News fraud checks',failure:'Failed model requests'};
const kindNames={agent:'Assistant',payment:'Payment screening',monitoring:'Fraud monitoring',news:'News check',failure:'Failed request'};
const types=['all',...Object.keys(labels)];
// Outcome wording and tone for every recorded decision or status.
const results={completed:['Completed','ok'],allow:['Allowed','ok'],unflagged:['Not flagged','ok'],'no referrals':['No referrals','ok'],review:['Held for review','warn'],flagged:['Flagged for review','warn'],referred:['Referred for review','warn'],withheld:['Answer withheld','warn'],block:['Blocked','bad'],failed:['Failed','bad'],rejected:['Rejected','bad'],incomplete:['Incomplete','muted'],open:['Open','warn'],closed:['Closed','ok'],pending_review:['Awaiting review','warn'],cancelled:['Cancelled','muted']};
const phases={banking_task:'Banking task',fraud_scoring:'Fraud scoring',narrative_repair:'Answer repair',narrative_validation:'Answer check',counterparty_news_research:'Company news research',counterparty_sanctions_research:'Sanctions research',news_monitoring_assessment:'News assessment',market_research:'Market research',public_research:'Public research',news_insights:'News advice'};
const narratives={validated_evidence:['Answer matched validated evidence','ok'],help_without_banking_claims:['Help answer with no banking claims','ok'],withheld:['Answer withheld by a safety check','warn'],historical_outcome:['Historical record','muted'],not_completed:['Request did not complete','bad']};
function current(){return state.aiAudit || (state.aiAudit={page:1,filters:{type:'all',days:'30',q:''},loading:false,error:'',data:null,summary:null,detail:null});}
export function cancelAiAuditDetail(){detailGeneration++;detailController?.abort();if(state.aiAudit)state.aiAudit.detail=null;}
export function cancelAiAudit(){generation++;controller?.abort();cancelAiAuditDetail();}
const humanize=value=>{const text=String(value ?? '').replaceAll('_',' ').trim();return text?text.charAt(0).toUpperCase()+text.slice(1):'';};
const pill=(value,[label,tone]=results[value]||[humanize(value)||'Unknown','muted'])=>'<span class="ai-pill ai-tone-'+tone+'">'+esc(label)+'</span>';
const list=items=>'<ul class="ai-reasons">'+items.map(x=>'<li>'+esc(typeof x==='string'?x:x.message || JSON.stringify(x))+'</li>').join('')+'</ul>';
const json=value=>'<pre class="metadata-json">'+esc(JSON.stringify(value,null,2))+'</pre>';
const code=value=>'<code class="ai-code">'+esc(value)+'</code>';
const yesNo=(value,{yes='ok',no='bad'}={})=>value===true?'<span class="ai-pill ai-tone-'+yes+'">Yes</span>':value===false?'<span class="ai-pill ai-tone-'+no+'">No</span>':'<span class="ai-muted">Not recorded</span>';
const plainYesNo=value=>value===true?'Yes':value===false?'No':'<span class="ai-muted">Not recorded</span>';
const facts=items=>'<dl class="ai-facts">'+items.filter(Boolean).map(([term,value])=>'<div><dt>'+esc(term)+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
const section=title=>'<h3 class="ai-section">'+esc(title)+'</h3>';
const duration=ms=>Number.isFinite(ms)?(ms<1000?ms+' ms':(ms/1000).toFixed(1)+' s'):'Duration not recorded';
const when=value=>{const [date,time]=fullDate(value).split(', ');return {date,time:time||''};};
// SVG sizes are attributes, so the bar renders under the strict style CSP without inline styles.
function scoreMeter(score,label='AI score'){
  const value=Math.max(0,Math.min(100,Math.round(Number(score)))),tone=value>=95?'bad':value>=65?'warn':'low';
  return '<span class="ai-score ai-score-'+tone+'" role="img" aria-label="'+esc(label)+' '+value+' out of 100"><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="ai-score-track" width="100" height="8"/><rect class="ai-score-fill" width="'+value+'" height="8"/></svg><span class="ai-score-value">'+value+'<span class="ai-score-max"> / 100</span></span></span>';
}
const unscored={agent:['Not risk-scored','Assistant answer'],news:['Not risk-scored','Reports findings, not scores'],failure:['No score','Model request failed'],monitoring:['No AI score','Inspect manually'],payment:['No AI score','Score not recorded']};
function scoreCell(e){
  if(Number.isFinite(e.score))return scoreMeter(e.score);
  const [label,why]=unscored[e.kind]||['No score',''];
  return '<span class="ai-score-none">'+esc(label)+'<small>'+esc(why)+'</small></span>';
}
const shortRef=value=>{const text=String(value || '');return text.length>14?'<code class="ai-ref" title="'+esc(text)+'">'+esc(text.slice(0,8))+'…</code>':'<code class="ai-ref">'+esc(text)+'</code>';};
function rowHtml(e){
  const t=when(e.createdAt),title=humanize(e.title==='assistant'?'Assistant request':e.title);
  const model=e.model?'<span class="ai-model">'+esc(e.model)+'</span>':'<span class="ai-muted">'+esc(e.provider && e.provider!=='not_recorded'?e.provider+' (model not recorded)':'Not recorded')+'</span>';
  return '<tr><td class="ai-when"><strong>'+esc(t.date)+'</strong><small>'+esc(t.time)+' SGT</small></td>'+
    '<td class="ai-activity"><span class="ai-kind ai-kind-'+esc(e.kind)+'">'+esc(kindNames[e.kind] || humanize(e.kind))+'</span><strong>'+esc(title)+'</strong>'+shortRef(e.reference || e.id)+'</td>'+
    '<td>'+pill(e.decision || e.status)+'</td><td>'+scoreCell(e)+'</td><td>'+model+'</td>'+
    '<td class="ai-action"><button type="button" class="button secondary ai-inspect" data-ai-audit-kind="'+esc(e.kind)+'" data-ai-audit-id="'+esc(e.id)+'" aria-label="Inspect '+esc(title)+', '+esc(fullDate(e.createdAt))+'">Inspect '+icon('arrow')+'</button></td></tr>';
}
function cardsHtml(w){
  const s=w.summary;if(!s)return '';
  const k=s.byKind,active=w.filters.type || 'all';
  const sub={all:s.scored+' scored · '+s.attention+' need attention',agent:k.agent.attention?k.agent.attention+' did not complete':'Answers are not risk-scored',
    payment:k.payment.scored+' scored · '+k.payment.attention+' held or blocked',monitoring:k.monitoring.scored+' scored · '+k.monitoring.attention+' flagged',
    news:k.news.attention?k.news.attention+' referred payments':'No referrals',failure:k.failure.total?'No score was invented':'No failed requests'};
  return '<div class="txn-dash-stats ai-audit-cards" role="group" aria-label="Show one record type">'+types.map(type=>{
    const total=type==='all'?s.total:k[type].total,on=active===type;
    return '<button type="button" class="txn-dash-stat ai-audit-card ai-card-'+type+(on?' active':'')+'" data-action="ai-audit-type" data-audit-type="'+type+'" aria-pressed="'+on+'"><span class="txn-dash-stat-label">'+esc(type==='all'?'All records':kindNames[type])+'</span><strong>'+esc(total)+'</strong><span class="txn-dash-stat-detail">'+esc(sub[type])+'</span></button>';
  }).join('')+'</div>';
}
function resultsHtml(w){
  const p=w.data?.pagination;
  if(w.loading)return '<p role="status" class="ai-audit-status">Loading saved AI records…</p>';
  if(w.error)return '<p class="ai-audit-status">Audit results could not be loaded. Retry the search.</p>';
  if(!w.data)return '<p class="ai-audit-status">Load the audit log to inspect saved evidence.</p>';
  const type=w.data.filters?.type || 'all';
  return '<div class="section-heading ai-results-heading"><h2>'+esc(type==='all'?'All records':labels[type])+'</h2><span class="tag" data-ai-audit-count>'+p.total+' matching '+(p.total===1?'record':'records')+' · Times in SGT</span></div>'+
    (w.data.entries.length?'<div class="table-scroll"><table class="ai-audit-table"><thead><tr><th scope="col">When</th><th scope="col">Activity</th><th scope="col">Result</th><th scope="col">AI score</th><th scope="col">Model</th><th scope="col"><span class="sr-only">Evidence</span></th></tr></thead><tbody>'+w.data.entries.map(rowHtml).join('')+'</tbody></table></div>'
      :'<div class="empty-state"><h2>No matching AI records.</h2><p>Use the assistant or submit an authorized payment to create recorded activity. Older entries may not contain request timing.</p></div>')+
    '<div class="pagination"><button type="button" class="button secondary" data-action="ai-audit-prev" '+(p.page<=1?'disabled':'')+'>Previous</button><span>Page '+p.page+' of '+Math.max(1,p.totalPages)+'</span><button type="button" class="button secondary" data-action="ai-audit-next" '+(p.page>=p.totalPages?'disabled':'')+'>Next</button></div>';
}
export function aiAuditPage(){
  if(state.user?.role!=='admin')return '';
  const w=current();
  return heading('AI audit log.','Inspect the evidence, evaluation outcomes and safety checks behind AI-assisted decisions.','')+
    '<div class="notice">This log shows recorded decision evidence and model request activity. Hidden model thoughts and raw chat prompts are not recorded. '+esc(w.data?.scope || 'Records are limited by your account permissions.')+'</div>'+
    '<section class="panel ai-audit-panel"><form id="ai-audit-filters" class="ai-audit-filters"><div class="field"><label for="ai-audit-query">Search record ID or task</label><input id="ai-audit-query" name="q" type="search" maxlength="150" value="'+esc(w.filters.q)+'" placeholder="Transaction ID, run ID or task name"></div><div class="field"><label for="ai-audit-type">Record type</label><select id="ai-audit-type" name="type"><option value="all">All records</option>'+Object.entries(labels).map(([key,label])=>'<option value="'+key+'" '+(w.filters.type===key?'selected':'')+'>'+label+'</option>').join('')+'</select></div><div class="field"><label for="ai-audit-days">Period</label><select id="ai-audit-days" name="days">'+[7,30,90].map(days=>'<option value="'+days+'" '+(String(w.filters.days)===String(days)?'selected':'')+'>Last '+days+' days</option>').join('')+'</select></div><button type="submit" class="button">'+icon('search')+'Search audit log</button></form><div role="alert" class="error-message">'+esc(w.error)+'</div></section>'+
    cardsHtml(w)+
    '<section class="panel ai-audit-results" aria-busy="'+Boolean(w.loading)+'">'+resultsHtml(w)+'</section>';
}
export async function loadAiAudit({form,page,type}={}){
  if(state.user?.role!=='admin' || state.signingOut)return;
  const w=current(),userId=state.user.id,request=++generation;
  if(form){w.filters=Object.fromEntries(new FormData(form));w.page=1;}
  if(type!==undefined && types.includes(type)){w.filters={...w.filters,type};w.page=1;}
  if(page!==undefined)w.page=Math.max(1,page);
  controller?.abort();controller=new AbortController();w.loading=true;w.error='';w.data=null;
  if(state.route.page==='aiAudit')ui.render();
  try{
    const result=await api('/ai-audit?'+new URLSearchParams({...w.filters,page:String(w.page),pageSize:'20'}),undefined,'GET',{signal:controller.signal});
    if(request!==generation || state.aiAudit!==w || state.user?.role!=='admin' || !sameId(state.user?.id,userId) || state.signingOut)return;
    w.data=result;w.summary=result.summary || null;
  }catch(error){if(request!==generation || error.status===-1 || state.aiAudit!==w || state.user?.role!=='admin' || !sameId(state.user?.id,userId))return;if(await recoverSession(error))return;w.error=error.message;w.summary=null;}
  finally{if(request===generation && state.aiAudit===w && state.user?.role==='admin' && sameId(state.user?.id,userId)){w.loading=false;if(state.route.page==='aiAudit')ui.render();}}
}
const subjectTitle={agent:d=>humanize(d.evidence.report?.title || 'Assistant request'),payment:()=>'Payment risk assessment',monitoring:()=>'Transaction monitoring',news:()=>'Daily news fraud check',failure:()=>'Model request failed'};
function outcome(d){
  const e=d.evidence;
  if(d.kind==='agent')return e.status;
  if(d.kind==='payment')return e.decisionSummary?.decision || e.assessment?.decision || 'incomplete';
  if(d.kind==='monitoring')return e.analysis?.flagged?'flagged':'unflagged';
  if(d.kind==='news')return (e.report?.referrals || []).length?'referred':'no referrals';
  return 'failed';
}
function scoresHtml(d){
  const e=d.evidence,meters=[];
  if(d.kind==='payment' && e.decisionSummary){const r=e.decisionSummary;if(Number.isFinite(r.aiScore))meters.push(['AI score',r.aiScore]);if(Number.isFinite(r.combinedScore))meters.push(['Combined score',r.combinedScore]);}
  if(d.kind==='monitoring'){const a=e.analysis || {};if(Number.isFinite(a.model?.score))meters.push(['AI score',a.model.score]);if(Number.isFinite(a.score))meters.push(['Combined score',a.score]);if(!meters.length)return '<p class="ai-detail-unscored">No AI score: the original screening input for this payment is unavailable, so a person must inspect it. No score is invented.</p>';}
  return meters.length?'<div class="ai-detail-scores">'+meters.map(([label,value])=>'<div><span class="ai-score-label">'+esc(label)+'</span>'+scoreMeter(value,label)+'</div>').join('')+'</div>':'';
}
function checksHtml(d){
  const e=d.evidence,g=e.guardrails || {};
  if(d.kind==='agent'){const [label,tone]=narratives[g.narrative] || [humanize(g.narrative) || 'Not recorded','muted'];const audit=e.report?.aiAudit || {};
    return facts([['Answer check','<span class="ai-pill ai-tone-'+tone+'">'+esc(label)+'</span>'],['Reason',g.reason?code(g.reason):'<span class="ai-muted">None recorded</span>'],
      audit.modelRequests?['Model requests',esc(audit.modelRequests)]:null,audit.intent?.requiredTools?.length?['Required tools',audit.intent.requiredTools.map(code).join(' ')]:null]);}
  if(d.kind==='payment')return facts([['Initial AI decision',g.initialDecision?pill(g.initialDecision):'<span class="ai-muted">Not recorded</span>'],['Payment control decision',g.paymentControlDecision?pill(g.paymentControlDecision):'<span class="ai-muted">Not recorded</span>'],
    ['Score bound to this exact payment',yesNo(g.payloadBinding)],['AI score recorded',yesNo(g.scoreRecorded)],['Provider',esc(g.recordedProvider || 'Not recorded')],['Rule version',esc(g.currentRuleVersion || e.policySnapshot?.version || 'Not recorded')]]);
  if(d.kind==='monitoring')return facts([['Flagged for a person',yesNo(g.flagged,{yes:'warn',no:'ok'})],['AI reassessment available',yesNo(g.modelAvailable,{yes:'ok',no:'warn'})],
    ['Human review',e.humanReview?pill(e.humanReview.status)+(e.humanReview.outcome?' '+esc(humanize(e.humanReview.outcome)):''):'<span class="ai-muted">No case recorded</span>'],['Detector',code(String(e.detectorVersion || 'Not recorded').split(':').slice(0,3).join(':'))]]);
  if(d.kind==='news')return facts([['AI assessment validated',yesNo(g.assessmentValidated)],['Validation attempts',esc(g.validationAttempts ?? 'Not recorded')],['Findings',esc(g.findings ?? 0)],['Payments referred',esc(g.referrals ?? 0)],
    ['Coverage gaps',(g.coverageGaps || []).length?g.coverageGaps.map(code).join(' '):'None'],['Who decides referrals',esc(g.referralRule || 'Not recorded')]]);
  return facts([['Status',pill('failed')],['Reason',g.reason?code(g.reason):'<span class="ai-muted">Not recorded</span>'],e.modelRequest?.phase?['Stage',esc(phases[e.modelRequest.phase] || humanize(e.modelRequest.phase))]:null,e.modelRequest?.attempt?['Attempt',esc(e.modelRequest.attempt)]:null]);
}
function bodyHtml(d){
  const e=d.evidence,r=e.decisionSummary,a=e.analysis;
  if(d.kind==='agent'){if(!e.report)return '';const answer=String(e.report.interpretation || e.report.reply || e.report.title || '');
    return section('Recorded answer')+'<blockquote class="ai-answer">'+esc(answer)+'</blockquote>'+(/\[E\d+\]/.test(answer)?'<p class="ai-note">Markers such as [E1] point to the evidence item the answer cites. The chat hides them.</p>':'');}
  if(d.kind==='payment'){
    const input=e.inputSnapshot || {},history=input.historySummary || {};
    return (r?section('Why the AI scored it this way')+(r.aiReasons.length?list(r.aiReasons):'<p class="ai-muted">No AI reasons were recorded.</p>')+section('Financial rules that matched')+(r.ruleMatches.length?list(r.ruleMatches):'<p class="ai-muted">No financial rule matched.</p>')+'<p class="ai-note">'+esc(e.scoreMeaning)+'</p>':'')+
      (e.inputSnapshot?section('What the AI was given')+facts([['Payment status',pill(e.paymentStatus)],['Amount',Number.isFinite(input.amountCents)?money(input.amountCents):'Not recorded'],['Available balance',Number.isFinite(input.accountBalanceCents)?money(input.accountBalanceCents):'Not recorded'],['Internal transfer',plainYesNo(input.isInternal)],
        ['Known payee',plainYesNo(history.knownPayee)],['Earlier payments compared',esc(history.historyCount ?? 'Not recorded')]])+'<p class="ai-note">'+esc(e.modelInput)+'</p><details class="ai-raw"><summary>Authoritative payment snapshot and policy</summary>'+json({input:e.inputSnapshot,policy:e.policySnapshot})+'</details>':'');
  }
  if(d.kind==='monitoring'&&a)return section('Suspicious-activity signals')+list(a.signals || [])+section('AI-selected reasons')+(a.model?list(a.model.reasons || []):'<p class="ai-muted">No validated model reassessment was available.</p>')+
    ((e.limitations || []).length?'<details class="ai-raw"><summary>Limitations of this check</summary>'+list(e.limitations)+'</details>':'');
  if(d.kind==='news')return e.report?.summary?section('What the AI concluded')+'<blockquote class="ai-answer">'+esc(e.report.summary)+'</blockquote>':'';
  return e.explanation?'<p class="ai-note">'+esc(e.explanation)+'</p>':'';
}
function detailHtml(d){
  const e=d.evidence,calls=d.modelCalls,t=fullDate(d.createdAt);
  const callRows=calls.map(c=>'<li><div class="ai-step-head"><strong>'+esc(phases[c.phase] || humanize(c.phase) || 'Model request')+'</strong>'+pill(c.status)+'</div><p class="ai-step-meta">'+esc(c.model || 'Model name not recorded')+' · '+esc(fullDate(c.startedAt || c.createdAt))+' SGT · '+esc(duration(c.durationMs))+' · '+(c.executed?'Request attempt through provider adapter':'Availability check; no inference')+'</p>'+(c.toolNames?.length?'<p class="ai-step-tools">Proposed tools: '+c.toolNames.map(code).join(' ')+'</p>':'')+(c.errorCode?'<p class="ai-step-error">Failure: '+code(c.errorCode)+'</p>':'')+'</li>').join('');
  return '<div class="ai-detail"><div class="ai-detail-head"><span class="ai-kind ai-kind-'+esc(d.kind)+'">'+esc(kindNames[d.kind] || humanize(d.kind))+'</span><div class="ai-detail-title"><h3>'+esc((subjectTitle[d.kind] || (()=>'AI record'))(d))+'</h3>'+pill(outcome(d))+'</div><p class="ai-detail-meta">'+esc(t)+' SGT · Record '+code(d.id)+(e.transactionId && e.transactionId!==d.id?' · Payment '+code(e.transactionId):'')+'</p>'+scoresHtml(d)+'</div>'+
    '<p class="notice ai-detail-note">'+esc(d.interpretation)+'</p>'+
    section('Decision and safety checks')+checksHtml(d)+bodyHtml(d)+
    section('Model request timeline')+'<p class="ai-note">'+esc(d.provenanceNote)+'</p>'+(calls.length?'<ol class="ai-audit-timeline">'+callRows+'</ol>':'')+(d.modelCallsTruncated?'<p class="ai-note">Only the first 100 request records are shown.</p>':'')+
    (e.tools?.length?section('Tools and retrieved evidence')+'<ol class="ai-audit-timeline">'+e.tools.map(tool=>'<li><div class="ai-step-head"><strong>Step '+esc(tool.step)+'</strong>'+code(tool.tool)+'</div><details class="ai-raw"><summary>Inspect permitted arguments and saved result</summary>'+json({arguments:tool.arguments,result:tool.result})+'</details></li>').join('')+'</ol>':'')+
    '<details class="ai-raw"><summary>Complete saved audit evidence</summary>'+json(d)+'</details><div class="modal-actions"><button type="button" class="button secondary" data-action="close-dialog">Done</button><button type="button" class="button" data-action="ai-audit-download">Download audit JSON</button></div></div>';
}
export async function showAiAudit(kind,id){
  if(state.user?.role!=='admin' || state.signingOut)return;
  const w=current(),userId=state.user.id,request=++detailGeneration;detailController?.abort();detailController=new AbortController();w.detail=null;
  dialog('AI evaluation audit.','<div class="loading-state" role="status"><p>Loading saved AI evidence...</p></div>',{wide:true});
  const token='ai-audit:'+request;modal.dataset.detailRequest=token;
  const active=()=>request===detailGeneration && state.aiAudit===w && state.user?.role==='admin' && sameId(state.user?.id,userId) && !state.signingOut && state.route.page==='aiAudit' && modal.open && modal.dataset.detailRequest===token;
  try{
    const {record}=await api('/ai-audit/'+encodeURIComponent(kind)+'/'+encodeURIComponent(id),undefined,'GET',{signal:detailController.signal});
    if(!active())return;
    w.detail=record;dialog('AI evaluation audit.',detailHtml(record),{wide:true});
  }catch(error){if(!active() || error.status===-1)return;if(!await recoverSession(error))dialog('AI audit unavailable.','<p class="modal-intro">'+esc(error.message)+'</p><div class="modal-actions"><button type="button" class="button secondary" data-action="close-dialog">Done</button></div>');}
}
export function downloadAiAudit(){
  const d=state.aiAudit?.detail;if(!d || state.user?.role!=='admin' || state.signingOut)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(d,null,2)],{type:'application/json'})),link=document.createElement('a');
  link.href=url;link.download='greenlink-ai-audit-'+d.kind+'-'+d.id.replace(/[^A-Za-z0-9_-]/g,'_').slice(0,60)+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
