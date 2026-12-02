import {state,ui,api,esc,icon,money,fullDate,toast,recoverSession,sameId,statusPill} from './core.js';

// Daily AI news fraud check panel on the staff Fraud monitoring page.
let session=0;
const STATUS={completed:'Completed',partial:'Completed with coverage gaps',unavailable:'Unavailable',failed:'Failed',running:'Running',interrupted:'Interrupted'};
const FLAG={human_review:['Human review','news-flag-review'],watch:['Watch','news-flag-watch'],no_reliable_match:['No reliable match','news-flag-none']};
const CATEGORY={sanctions:'Sanctions',enforcement:'Regulatory enforcement',fraud_or_scam:'Fraud or scam',payment_diversion:'Payment diversion',adverse_media:'Adverse media',cybersecurity:'Cybersecurity',other:'Other public news'};
const SUBJECT={company:'Recent payee',industry:'Customer industry',general:'Business payment fraud'};

export function cancelNewsCheck(){session++;state.newsCheckBusy=false;}
const link=source=>'<a href="'+esc(source.url)+'" target="_blank" rel="noopener noreferrer">'+esc(source.title||source.url)+'</a>';
const sourcesOf=finding=>[...new Map(finding.evidence.flatMap(e=>e.sources||[]).map(s=>[s.url,s])).values()].slice(0,4);
function metric(label,value){return '<div><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong></div>';}

function findingHtml(f){
  const [label,kind]=FLAG[f.flag]||[f.flag,''];
  return '<article class="news-finding"><div class="news-finding-heading"><span class="news-flag '+kind+'">'+esc(label)+'</span><div><h3>'+esc(f.subject)+'</h3><p>'+esc(SUBJECT[f.subjectType]||'')+' · '+esc(CATEGORY[f.category]||f.category)+'</p></div></div>'+
    '<p>'+esc(f.why)+'</p>'+
    (f.evidence.length?f.evidence.map(e=>'<blockquote>'+esc(e.quote)+'</blockquote>').join(''):'')+
    (sourcesOf(f).length?'<p class="news-sources">Sources: '+sourcesOf(f).map(link).join(' · ')+'</p>':'')+
    '<ul class="news-checks">'+f.checks.map(c=>'<li>'+esc(c)+'</li>').join('')+'</ul></article>';
}
function referralsHtml(referrals){
  if(!referrals.length)return '<p class="muted">No payment met a referral rule in this check.</p>';
  return '<div class="table-scroll"><table><thead><tr><th>Business / payee</th><th>Amount</th><th>Why it was referred</th><th>Case</th></tr></thead><tbody>'+referrals.map(r=>
    '<tr><td><strong>'+esc(r.business)+'</strong><small>To '+esc(r.counterparty)+' · '+fullDate(r.requestedAt)+' SGT</small></td><td>'+money(r.amountCents)+'<small>'+statusPill(r.status)+'</small></td><td>'+r.signalCodes.map(code=>'<small>'+esc(code.replace(/^news_/,'').replaceAll('_',' '))+'</small>').join('')+'</td><td>'+
    (r.caseId?'<button type="button" class="text-button" data-fraud-case="'+esc(r.caseId)+'">'+(r.created?'New case':r.reopened?'Reopened case':'Existing case')+' '+icon('arrow')+'</button>':'Unavailable')+'</td></tr>').join('')+'</tbody></table></div>';
}
function coverageHtml(report){
  const c=report.coverage||{companies:[],industries:[]},alerts=report.scamAlerts||{records:[]};
  return '<details class="news-coverage"><summary>What this check covered</summary>'+
    '<h3>Recent payees researched</h3>'+(c.companies.length?'<ul>'+c.companies.map(p=>'<li>'+esc(p.company)+' <small>'+esc(p.payments)+' payment'+(p.payments===1?'':'s')+' from '+esc(p.customers)+' customer'+(p.customers===1?'':'s')+' in the last 90 days</small></li>').join('')+'</ul>':'<p>No recent external payees.</p>')+
    (c.omittedCompanies?'<p class="muted">'+esc(c.omittedCompanies)+' older payees were not included in this check.</p>':'')+
    '<h3>Customer industries researched</h3>'+(c.industries.length?'<ul>'+c.industries.map(i=>'<li>'+esc(i.topic)+' <small>'+esc(i.businesses.join(', '))+'</small></li>').join('')+'</ul>':'<p>No approved business industries.</p>')+
    '<h3>Official ScamShield alerts compared</h3>'+(alerts.records.length?'<ul>'+alerts.records.map(a=>'<li>'+link({url:a.url,title:a.title})+' <small>Published '+esc(a.publishedAt)+'</small></li>').join('')+'</ul>':'<p>Alerts were unavailable for this check.</p>')+
    '<h3>Live research sources</h3>'+((report.research||[]).length?(report.research).map(r=>'<p><strong>'+esc(r.title)+'</strong> · '+(r.status==='ready'?esc(r.sources.length)+' cited sources':'unavailable')+'</p>'+(r.sources.length?'<ul>'+r.sources.map(s=>'<li>'+link(s)+'</li>').join('')+'</ul>':'')).join(''):'<p>No live research ran.</p>')+
    '<h3>Limitations</h3><ul>'+(report.limitations||[]).map(l=>'<li>'+esc(l)+'</li>').join('')+'</ul></details>';
}
function historyHtml(history){
  if(history.length<2)return '';
  return '<details class="news-history"><summary>Recent checks</summary><div class="table-scroll"><table><thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>Findings</th><th>Referrals</th></tr></thead><tbody>'+history.map(h=>
    '<tr><td>'+fullDate(h.startedAt)+' SGT</td><td>'+(h.trigger==='scheduled'?'Daily schedule':'Staff: '+esc(h.actorName||'bank staff'))+'</td><td>'+esc(STATUS[h.status]||h.status)+'</td><td>'+esc(h.findingCount)+'</td><td>'+esc(h.referralCount)+'</td></tr>').join('')+'</tbody></table></div></details>';
}
export function newsCheckPanel(){
  const remote=state.remote.newsCheck,data=remote?.data,busy=Boolean(state.newsCheckBusy);
  const header='<div class="section-heading"><h2>Daily news fraud check</h2><button type="button" class="button secondary" data-action="news-check-run" '+(busy||data?.running?'disabled':'')+'>'+(busy?'Checking live news…':'Run news check now')+'</button></div>';
  const open='<section class="panel news-check-panel" data-news-check aria-busy="'+busy+'">';
  if(!data)return open+header+'<p role="'+(remote?.error?'alert':'status')+'">'+esc(remote?.error||'Loading the latest news check…')+'</p>'+(remote?.error?'<button type="button" class="button secondary" data-action="news-check-retry">Retry</button>':'')+'</section>';
  const run=data.latest,report=run?.report;
  const intro='<p>The AI researches live public news and official sanctions sources for the companies customers recently paid and for each customer’s industry, then compares official ScamShield alerts with first payments to new payees. Fixed rules decide which payments are referred for human investigation.</p><p class="muted">'+esc(data.schedule)+'</p>'+(busy?'<p role="status" class="notice">Researching live news and official sources. This usually takes under a minute.</p>':data.running?'<p role="status" class="notice">A news check is running. Refresh shortly to see its result.</p>':'');
  if(!run)return open+header+intro+'<div class="empty-state">'+icon('shield')+'<h3>No news check has run yet.</h3><p>Run a check now, or wait for the daily schedule.</p></div></section>';
  const findings=(report?.findings||[]),flagged=findings.filter(f=>f.flag!=='no_reliable_match'),quiet=findings.filter(f=>f.flag==='no_reliable_match'),referrals=report?.referrals||[];
  return open+header+intro+
    '<p data-news-check-status>Last check: <strong>'+fullDate(run.completedAt||run.startedAt)+' SGT</strong> · '+esc(STATUS[run.status]||run.status)+' · '+(run.trigger==='scheduled'?'Daily schedule':'Started by '+esc(run.actorName||'bank staff'))+'</p>'+
    '<div class="agent-metrics news-metrics">'+metric('Recent payees checked',report?.coverage?.companies?.length??0)+metric('Customer industries',report?.coverage?.industries?.length??0)+metric('ScamShield alerts compared',report?.scamAlerts?.records?.length??0)+metric('Findings for staff',flagged.length)+metric('Payments referred',referrals.length)+'</div>'+
    ((report?.failures||[]).length?'<div class="notice news-gaps"><strong>Coverage gaps</strong><ul>'+report.failures.map(f=>'<li>'+esc(f.message)+'</li>').join('')+'</ul></div>':'')+
    (report?.summary?'<p class="news-check-summary">'+esc(report.summary)+'</p>':'')+
    (flagged.length?'<div class="news-findings">'+flagged.map(findingHtml).join('')+'</div>':report?.summary?'<p class="muted">No cited news needed staff attention in this check.</p>':'')+
    (quiet.length?'<details class="news-quiet"><summary>'+quiet.length+' subject'+(quiet.length===1?'':'s')+' without a reliable news match</summary><ul>'+quiet.map(f=>'<li><strong>'+esc(f.subject)+'</strong> '+esc(f.why)+'</li>').join('')+'</ul><p class="muted">No match does not establish that a company is safe.</p></details>':'')+
    '<h3 class="news-subheading">Payments referred for human investigation</h3>'+referralsHtml(referrals)+
    (report?coverageHtml(report):'')+historyHtml(data.history||[])+'</section>';
}

export async function loadNewsCheck({render=true}={}){
  if(state.user?.role!=='admin'||state.signingOut)return;
  const current=session,userId=state.user.id;
  try{
    const data=await api('/fraud/news-checks');
    if(current!==session||!sameId(state.user?.id,userId))return;
    state.remote.newsCheck={data};
  }catch(error){
    if(current!==session||error.status===-1)return;
    if(await recoverSession(error))return;
    state.remote.newsCheck={error:error.message};
  }
  if(render&&state.route.page==='fraud'&&!ui.renderFraudPanel?.('newsCheck'))ui.render();
}

export async function runNewsCheck(){
  if(state.newsCheckBusy||state.user?.role!=='admin')return;
  const current=++session,userId=state.user.id;
  state.newsCheckBusy=true;
  if(!ui.renderFraudPanel?.('newsCheck'))ui.render();
  try{
    const {run}=await api('/fraud/news-checks',{},'POST',{timeoutMs:180000});
    if(current!==session||!sameId(state.user?.id,userId))return;
    const referred=run?.report?.referrals?.length||0;
    toast(run?'News check '+(STATUS[run.status]||run.status).toLowerCase()+'. '+referred+' payment'+(referred===1?'':'s')+' referred for human review.':'Today’s scheduled check has already run.');
    // Sequential reads avoid starting extra hosted instances right after a long check.
    await loadNewsCheck({render:false});
    if(current===session)await ui.loadFraudCases?.({render:false});
  }catch(error){
    if(current===session&&error.status!==-1&&!await recoverSession(error))toast(error.message);
  }finally{
    if(current===session){state.newsCheckBusy=false;if(state.route.page==='fraud')ui.render();}
  }
}
