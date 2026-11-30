'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {fixture}=require('./dft-helpers');
const views=require('../banking/dashboard-views'),company=require('../banking/company-activity');
const {createAgents}=require('../banking/agents');
const {narrativeIssue}=require('../banking/agents/evidence');
const pg=(name,work)=>test(name,{skip:!process.env.TEST_DATABASE_URL},work);
const definition={scope:'all',company:'',period:{kind:'rolling',days:90}};

pg('Saving a relative range ending yesterday preserves the displayed dates when reopened later',async t=>{
 const now=()=>Date.parse('2026-11-28T04:00:00Z'),f=await fixture(t,{http:false,now}),user=(await f.db.query("SELECT * FROM users WHERE email='alex@greenlink.demo'")).rows[0];
 const activity=require('../banking/company-activity');
 const chart=await activity.assistantDashboard(f.db,user,{},'Graph activity from the past three months through yesterday.',{now});
 assert.equal(chart.period.from,'2026-09-01');assert.equal(chart.period.to,'2026-11-27');
 assert.deepEqual(chart.viewDefinition.period,{kind:'fixed',from:'2026-09-01',to:'2026-11-27'});
 const saved=await views.save(f.db,user,{definition:chart.viewDefinition},{now});
 const later=await views.detail(f.db,user,saved.view.id,{now:()=>now()+86400000});
 assert.equal(later.dashboard.period.from,chart.period.from);assert.equal(later.dashboard.period.to,chart.period.to);assert.deepEqual(later.dashboard.totals,chart.totals);
});

test('An explicit inline chart type overrides preferences without changing saved defaults',()=>{
 assert.equal(views.messageOptions('Show my activity as a bar graph.',{chartType:'line'}).presentation.chartType,'bar');
 assert.equal(views.messageOptions('Use a line chart for my transactions.',{chartType:'bar'}).presentation.chartType,'line');
 assert.equal(views.messageOptions('Show the activity in a table.',{chartType:'line'}).presentation.chartType,'table');
 assert.equal(views.messageOptions('Show my transactions.',{chartType:'line'}).presentation.chartType,'line');
 assert.equal(views.messageOptions("Don't use a bar chart.",{chartType:'line'}).presentation.chartType,'line');
});

test('Quoted saved-chart labels cannot change chart type or refresh cadence',()=>{
 for(const message of ['Save this chart as "Weekly summary".','Save this chart under "Line chart weekly".','Keep my "Weekly line chart" chart.','Save "Weekly line chart".','Save this chart as \u201cWeekly line chart\u201d.']){
  const options=views.messageOptions(message,{chartType:'bar'});
  assert.equal(options.presentation.chartType,'bar',message);assert.equal(options.refreshCadence,undefined,message);
 }
 const options=views.messageOptions('Save this chart as "Weekly line chart" and use a bar graph; do not refresh it weekly.',{chartType:'line'});
 assert.equal(options.title,'Weekly line chart');assert.equal(options.presentation.chartType,'bar');assert.equal(options.refreshCadence,'manual');
 const weekly=views.messageOptions('Save this chart as "Manual review" and refresh it weekly using a line chart.',{chartType:'bar'});
 assert.equal(weekly.title,'Manual review');assert.equal(weekly.presentation.chartType,'line');assert.equal(weekly.refreshCadence,'weekly');
});

test('Chart-style corrections use the last affirmative choice and leave negated styles unapplied',()=>{
 for(const [message,expected] of [["Don't use a bar chart; use a line chart.",'line'],["Don't display it as a line chart.",'bar'],['Show it as a bar graph, then use a line chart instead.','line'],['Show it as a line chart, then as a table.','table'],['Not a line graph, please.','bar']])assert.equal(views.messageOptions(message,{chartType:'bar'}).presentation.chartType,expected,message);
});

test('Refresh corrections and ordinary weekly/manual wording retain the final requested setting',()=>{
 for(const [message,expected] of [['Save this chart; do not refresh it weekly. Actually, refresh it every week.','weekly'],['Save this chart and update it each week.','weekly'],['Save this chart and refresh it manually.','manual'],['Save this chart and refresh it on demand.','manual'],['Save this chart and refresh it weekly, but do not update it every week.','manual'],['Save this chart as "Weekly review". Actually, refresh it manually.','manual']])assert.equal(views.messageOptions(message).refreshCadence,expected,message);
});

test('Grounded unquoted dashboard names remain data while later settings still apply',()=>{
 const {savedOptions}=require('../banking/agents/response');
 for(const message of ['Save this chart as Weekly line chart.','Save this chart under Weekly line chart.','Keep my Weekly line chart chart.']){
  const options=savedOptions(message,{title:'Weekly line chart'},{chartType:'bar'});
  assert.equal(options.title,'Weekly line chart');assert.equal(options.presentation.chartType,'bar');assert.equal(options.refreshCadence,undefined);
 }
 const options=savedOptions('Save this chart as Weekly line chart and refresh it weekly using a line chart.',{title:'Weekly line chart'},{chartType:'bar'});
 assert.equal(options.presentation.chartType,'line');assert.equal(options.refreshCadence,'weekly');
 const literal='Q4 [Ops].* Weekly line chart';
 assert.equal(savedOptions('Save this chart as '+literal+'.',{title:literal},{chartType:'bar'}).refreshCadence,undefined);
 assert.throws(()=>savedOptions('Save this chart as "Weekly line chart".',{title:'line chart'},{chartType:'bar'}),e=>e.status===400);
});

test('Saved-dashboard names containing ordinals or chart numbers do not become list selections',()=>{
 const {requestedSavedDashboard:select}=require('../banking/agents/response');
 for(const title of ['First chart review','Chart 1 audit','First chart review [Q4]']){
  const listed=[{id:'other',title:'Operating summary'},{id:'target',title}];
  for(const message of ['Open "'+title+'".','Open '+title+'.'])assert.equal(select(message,listed)?.id,'target',message);
  assert.equal(select('Open "'+title+'", the first chart.',listed),null,'Conflicting selection outside the title still needs clarification.');
  assert.equal(select('Open "'+title+'", the second chart.',listed)?.id,'target');
  assert.equal(select('Open the second chart.',listed)?.id,'target');
  assert.equal(select('Open chart number 1.',listed)?.id,'other');
  for(const request of ['Open the first chart or the second chart.','Open the first chart, chart number 2.'])assert.equal(select(request,listed),null,request);
  assert.equal(select('Open the first chart, chart number 1.',listed)?.id,'other');
  assert.equal(select('Open "Unknown chart".',listed),null);
 }
});

test('Exact names containing quotes keep their identity instead of selecting an embedded shorter name',()=>{
 const {requestedSavedDashboard:select}=require('../banking/agents/response');
 for(const title of ['Supplier "North" review',"Supplier 'North' review",'Supplier [North] review']){
  const listed=[{id:'short',title:'North'},{id:'target',title},{id:'other',title:'Other view'}];
  for(const message of ['Open my saved dashboard "'+title+'".','Open my saved dashboard '+title+'.'])assert.equal(select(message,listed)?.id,'target',message);
  assert.equal(select('Open "North".',listed)?.id,'short');
  assert.equal(select('Open "Unknown" and '+title+'.',listed),null);
  assert.equal(select('Open '+title+' and North.',listed),null);
 }
});

pg('Saving a displayed bar chart retains its style across weekly saving and reopening',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 await require('../banking/assistant-preferences').update(f.db,user,{chartType:'line'});
 const before=await financial(f.db);
 const first=await createAgents({db:f.db,model:model({save:false})}).execute(user,'assistant',{message:'Show a dashboard of my transactions as a bar graph.'});
 assert.equal(first.companyDashboard.presentation.chartType,'bar');
 const saved=await createAgents({db:f.db,model:model({followup:true})}).execute(user,'assistant',{message:'Save this chart as "Presentation bars" and refresh it weekly.',previousRunId:first.runId});
 assert.equal(saved.companyDashboard.presentation.chartType,'bar');assert.equal(saved.companyDashboard.savedView.presentation.chartType,'bar');
 assert.equal(saved.companyDashboard.savedView.refreshCadence,'weekly');
 const reopened=await views.detail(f.db,user,saved.companyDashboard.savedView.id);assert.equal(reopened.view.presentation.chartType,'bar');
 assert.equal((await require('../banking/assistant-preferences').read(f.db,user)).chartType,'line');
 assert.deepEqual(await financial(f.db),before);
});
async function actors(db){return Object.fromEntries((await db.query('SELECT * FROM users')).rows.map(u=>[u.email.split('@')[0],u]));}
async function financial(db){return {accounts:(await db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,transactions:(await db.query('SELECT * FROM transactions ORDER BY id')).rows,schedules:(await db.query('SELECT * FROM scheduled_payments ORDER BY id')).rows,rules:(await db.query('SELECT * FROM fraud_rules ORDER BY id')).rows};}
function model({save=true,followup=false,companyName}={}){return {mode:'openai',model:'controlled-saved-view-test',inspect:async()=>({available:true}),chat:async messages=>{
 const calls=messages.filter(m=>m.role==='tool');
 if(!calls.length)return {role:'assistant',content:'',tool_calls:[{function:{name:followup?'save_company_dashboard':'get_company_activity',arguments:!followup&&companyName?{company:companyName}:{}}}]};
 if(save && calls.at(-1).tool_name==='get_company_activity')return {role:'assistant',content:'',tool_calls:[{function:{name:'save_company_dashboard',arguments:{}}}]};
 return {role:'assistant',content:save?'Your dashboard is saved privately. Reopen it to refresh the company activity [E'+calls.length+'].':'Inspect your company activity in the dashboard [E1].'};
}};}
pg('All-company summary reconciles the full owned ledger and paginates company groups independently',async t=>{
 const f=await fixture(t),client=f.client();await client.login();
 const response=await client.request('/api/company-activity?scope=all&pageSize=2');assert.equal(response.status,200,JSON.stringify(response.data));const data=response.data.dashboard;
 assert.equal(data.scopeType,'all');assert.equal(data.totals.incomeCents,662780);assert.equal(data.totals.outgoingCents,25980);assert.equal(data.totals.netCents,636800);assert.equal(data.totals.completedCount,5);assert.equal(data.totals.companyCount,5);assert.equal(data.companies.length,2);assert.equal(data.pagination.totalPages,3);
 assert.equal(data.months.reduce((n,m)=>n+m.incomeCents,0),data.totals.incomeCents);assert.equal(data.months.reduce((n,m)=>n+m.outgoingCents,0),data.totals.outgoingCents);
 const jamie=f.client();await jamie.login('jamie@greenlink.demo');const theirs=(await jamie.request('/api/company-activity?scope=all')).data.dashboard;assert.equal(theirs.totals.companyCount,1);assert.equal(theirs.totals.incomeCents,8500);assert.equal(theirs.companies[0].company,'Meridian Logistics Pte. Ltd.');
});
pg('Saved dashboard definitions persist, deduplicate concurrent requests and never copy or mutate money',async t=>{
 const f=await fixture(t),user=(await actors(f.db)).alex,before=await financial(f.db),client=f.client();await client.login();
 const results=await Promise.all([views.save(f.db,user,{definition}),views.save(f.db,user,{definition})]);assert.equal(results.filter(r=>!r.alreadySaved).length,1);assert.equal(results[0].view.id,results[1].view.id);
 const saved=results[0].view;assert.deepEqual(saved.definition,definition);assert.equal((await views.list(f.db,user)).length,1);
 const detail=await views.detail(f.db,user,saved.id);assert.equal(detail.dashboard.scopeType,'all');assert.equal(detail.dashboard.totals.companyCount,5);
 const row=(await f.db.query('SELECT * FROM saved_dashboard_views WHERE id=$1',[saved.id])).rows[0];assert.equal(row.config_json.totals,undefined);assert.equal(row.config_json.transactions,undefined);
 assert.deepEqual(await financial(f.db),before);
 await client.request('/api/auth/logout',{method:'POST',body:{}});await client.login();assert.equal((await client.request('/api/dashboard-views')).data.views[0].id,saved.id);
});
pg('Rolling saved views refresh from new receipts and fixed ranges preserve their original period',async t=>{
 const nowValue=Date.parse('2026-10-31T01:00:00Z');let clock=nowValue;
 const f=await fixture(t,{http:false,now:()=>clock}),user=(await actors(f.db)).alex;
 const saved=await views.save(f.db,user,{definition:{...definition,period:{kind:'rolling',days:1}}},{now:()=>clock});
 const before=await views.detail(f.db,user,saved.view.id,{now:()=>clock});assert.equal(before.dashboard.totals.transactionCount,0);
 const account=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Invoice receipt',12500,'New Partner Ltd','completed',$3,$3,$3,nextval('settlement_sequence'))",[randomUUID(),account.id,new Date(clock).toISOString()]);
 const updated=await views.detail(f.db,user,saved.view.id,{now:()=>clock});assert.equal(updated.dashboard.totals.incomeCents,12500);assert.equal(updated.dashboard.companies[0].company,'New Partner Ltd');
 const fixed=await views.save(f.db,user,{definition:{...definition,period:{kind:'fixed',from:'2026-10-31',to:'2026-10-31'}}},{now:()=>clock});
 clock+=86400000;const tomorrow=await views.detail(f.db,user,saved.view.id,{now:()=>clock});assert.equal(tomorrow.dashboard.period.from,'2026-11-01');assert.equal(tomorrow.dashboard.totals.incomeCents,0);
 const old=await views.detail(f.db,user,fixed.view.id,{now:()=>clock});assert.equal(old.dashboard.period.from,'2026-10-31');assert.equal(old.dashboard.totals.incomeCents,12500);
});
pg('Saved views enforce ownership for customers and administrators, CSRF, deletion and revoked authorization',async t=>{
 const f=await fixture(t),users=await actors(f.db),alex=f.client(),jamie=f.client(),admin=f.client();await alex.login();await jamie.login('jamie@greenlink.demo');await admin.login('reviewer@greenlink.demo');
 const saved=await alex.request('/api/dashboard-views',{method:'POST',body:{title:'My company summary',definition}});assert.equal(saved.status,200);const id=saved.data.view.id;
 for(const client of [jamie,admin]){assert.deepEqual((await client.request('/api/dashboard-views')).data.views,[]);assert.equal((await client.request('/api/dashboard-views/'+id)).status,404);assert.equal((await client.request('/api/dashboard-views/'+id,{method:'DELETE',body:{}})).status,404);}
 assert.equal((await alex.request('/api/dashboard-views',{method:'POST',body:{definition},csrf:false})).status,403);
 assert.equal((await alex.request('/api/dashboard-views/'+id+'?page=0')).status,400);assert.equal((await alex.request('/api/dashboard-views/'+id+'?company=Acme')).status,400);
 for(const path of ['/saved-dashboards','/company-activity']){const moved=await alex.request(path,{responseType:'text'});assert.equal(moved.status,302);assert.equal(moved.headers.get('location'),'/dashboard?chat=open');}
 await assert.rejects(views.save(f.db,users.alex,{definition:{...definition,period:{kind:'rolling',days:30}}},{validateSession:async()=>{throw new (require('../models/errors').HttpError)(401,'Session ended.');}}),e=>e.status===401);
 assert.equal((await views.list(f.db,users.alex)).length,1);
 assert.equal((await alex.request('/api/dashboard-views/'+id,{method:'DELETE',body:{}})).status,200);assert.equal((await alex.request('/api/dashboard-views/'+id)).status,404);
 await f.db.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[users.alex.id]);await assert.rejects(views.list(f.db,users.alex),e=>e.status===409);
});
pg('Saved definitions refuse broadening, unknown fields, invalid dates and ambiguous company targets',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const invalid=[{...definition,userId:'2'},{...definition,scope:'bank'},{...definition,company:'Acme'},{scope:'company',company:'Acme',period:{kind:'rolling',days:90}},{...definition,period:{kind:'rolling',days:0}},{...definition,period:{kind:'rolling',days:366.5}},{...definition,period:{kind:'fixed',from:'2026-02-30',to:'2026-10-31'}},{...definition,period:{kind:'fixed',from:'2026-10-31',to:'2099-01-01'}}];
 for(const item of invalid)await assert.rejects(views.save(f.db,user,{definition:item}),e=>[400,409].includes(e.status));
 const first=await views.save(f.db,user,{definition:{scope:'company',company:'harbour supplies pte. ltd.',period:{kind:'rolling',days:90}}});
 const again=await views.save(f.db,user,{definition:{scope:'company',company:'Harbour Supplies Pte. Ltd.',period:{kind:'rolling',days:90}}});assert.equal(first.view.id,again.view.id);assert.equal(again.alreadySaved,true);
 assert.equal((await views.list(f.db,user)).length,1);
});
pg('Assistant summarizes all companies, saves only requested evidence and supports a save-this follow-up',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex,before=await financial(f.db);
 const agents=createAgents({db:f.db,model:model()});
 const result=await agents.execute(user,'assistant',{message:'Summarize my transactions with other companies in a dashboard and save it for future use.'});
 assert.equal(result.narrativeWithheld,undefined);assert.deepEqual(result.steps.map(s=>s.tool),['get_company_activity','save_company_dashboard']);assert.ok(result.companyDashboard.savedView.id);assert.deepEqual(result.actions,[]);assert.equal((await views.list(f.db,user)).length,1);
 const detail=await agents.detail(user,result.runId);assert.equal(detail.steps[0].result.scopeType,'all');assert.equal(detail.steps[1].result.saved,true);
 const read=await createAgents({db:f.db,model:model({save:false,companyName:'Harbour Supplies'})}).execute(user,'assistant',{message:'Show a dashboard with Harbour Supplies for the last 30 days'});
 assert.equal((await views.list(f.db,user)).length,1);
 const follow=await createAgents({db:f.db,model:model({followup:true})}).execute(user,'assistant',{message:'Save it as a dashboard view for future use',previousRunId:read.runId});assert.equal(follow.narrativeWithheld,undefined);assert.equal((await views.list(f.db,user)).length,2);
 const target=(await views.list(f.db,user)).find(v=>v.definition.scope==='company');assert.equal(target.definition.company,'Harbour Supplies Pte. Ltd.');assert.deepEqual(target.definition.period,{kind:'rolling',days:30});
 await assert.rejects(createAgents({db:f.db,model:model()}).execute(user,'assistant',{message:'Summarize my company transactions in a dashboard.'}),e=>e.status===400);
 await assert.rejects(createAgents({db:f.db,model:model({followup:true})}).execute(user,'assistant',{message:'Save a dashboard with Acme'}),e=>e.status===409);
 assert.deepEqual(await financial(f.db),before);
});
test('Saved-view intent and narrative checks reject unrequested or invented persistence claims',()=>{
 assert.equal(views.saveIntent('Summarize company transactions and save the dashboard'),true);assert.equal(views.followup('Save it as a dashboardview for future use'),true);
 assert.equal(views.saveIntent("Show a summary but don't save a dashboard"),false);assert.equal(views.saveIntent('How can I save a dashboard?'),false);assert.equal(views.saveIntent('Explain how to save a dashboard'),false);assert.equal(views.saveIntent('Save this dashboard, but not now'),false);assert.equal(views.saveIntent("Do not save this dashboard"),false);assert.equal(views.saveIntent('Don\u2019t save this dashboard'),false);
 assert.equal(views.followup('Save a dashboard with Acme'),false);assert.ok(narrativeIssue('I saved your dashboard.'));assert.ok(narrativeIssue('Your dashboard has been successfully saved.'));assert.ok(narrativeIssue('Saved your dashboard.'));
 assert.equal(require('../banking/agents/evidence').relevanceIssue('Save this company dashboard',[{tool:'get_company_activity',value:{status:'ambiguous'}}]),null);
 assert.equal(narrativeIssue('Your dashboard is saved privately [E1].',null,{results:[{tool:'save_company_dashboard',value:{saved:true}}]}),null);
});

pg('Saved views have a serialized per-user limit without preventing idempotent saves',async t=>{
 const f=await fixture(t,{http:false,poolMax:4}),user=(await actors(f.db)).alex;
 const results=await Promise.allSettled(Array.from({length:22},(_,i)=>views.save(f.db,user,{definition:{...definition,period:{kind:'rolling',days:i+1}}})));
 const failures=results.filter(r=>r.status==='rejected').map(r=>({status:r.reason.status||null,code:r.reason.code||r.reason.name}));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,20,JSON.stringify(failures));assert.equal(results.filter(r=>r.status==='rejected' && r.reason.status===409).length,2);
 const saved=(await views.list(f.db,user))[0];assert.equal((await views.save(f.db,user,{definition:saved.definition})).alreadySaved,true);assert.equal((await views.list(f.db,user)).length,20);
});

pg('A paused dashboard save cannot block an independent application schema',async t=>{
 const a=await fixture(t,{http:false,poolMax:2}),b=await fixture(t,{http:false,poolMax:2}),firstUser=(await actors(a.db)).alex,secondUser=(await actors(b.db)).alex;
 assert.equal(firstUser.id,secondUser.id);
 let entered,release,timer,second;const started=new Promise(resolve=>entered=resolve),hold=new Promise(resolve=>release=resolve);
 const first=views.save(a.db,firstUser,{definition},{validateSession:async()=>{entered();await hold;}});
 try{
  await Promise.race([started,first]);second=views.save(b.db,secondUser,{definition});
  const saved=await Promise.race([second,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('An independent schema waited for another schema dashboard lock.')),5000);})]);
  assert.equal(saved.alreadySaved,false);
 }finally{clearTimeout(timer);release();await first;if(second)await second;}
 assert.equal((await views.list(a.db,firstUser)).length,1);assert.equal((await views.list(b.db,secondUser)).length,1);
});

pg('A single-connection app can save dashboards and finish assistant tasks without nested pool timeouts',async t=>{
 const f=await fixture(t,{poolMax:1}),client=f.client();await client.login();
 const saved=await client.request('/api/dashboard-views',{method:'POST',body:{definition}});assert.equal(saved.status,200,JSON.stringify(saved.data));
 const answer=await client.request('/api/agents/assistant',{method:'POST',body:{message:'What is my balance?'}});assert.equal(answer.status,200,JSON.stringify(answer.data));
 assert.ok(answer.data.items.some(item=>typeof item.amountCents==='number'));
});

pg('Company label casing changes reuse the same private saved dashboard',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const saved=await views.save(f.db,user,{definition:{scope:'company',company:'Harbour Supplies Pte. Ltd.',period:{kind:'rolling',days:90}}});
 await f.db.query('UPDATE transactions SET counterparty=upper(counterparty) WHERE lower(counterparty)=lower($1)',['Harbour Supplies Pte. Ltd.']);
 const again=await views.save(f.db,user,{definition:saved.view.definition});
 assert.equal(again.view.id,saved.view.id);assert.equal(again.alreadySaved,true);assert.equal((await views.list(f.db,user)).length,1);
 assert.equal((await views.detail(f.db,user,saved.view.id)).dashboard.status,'ready');
});

pg('Assistant lists and reopens only owned saved dashboards as inline data',async t=>{
 const f=await fixture(t,{http:false}),users=await actors(f.db),before=await financial(f.db);
 const saved=await views.save(f.db,users.alex,{definition});
 const reopen={mode:'openai',model:'controlled-inline-open',inspect:async()=>({available:true}),chat:async messages=>{
  const calls=messages.filter(m=>m.role==='tool');
  if(!calls.length)return {role:'assistant',content:'',tool_calls:[{function:{name:'list_saved_dashboards',arguments:{}}}]};
  if(calls.length===1){const listed=JSON.parse(calls[0].content).data.views;if(listed.length)return {role:'assistant',content:'',tool_calls:[{function:{name:'open_saved_dashboard',arguments:{viewId:listed[0].id}}}]};}
  return {role:'assistant',content:'Review your saved company activity here in chat [E'+calls.length+'].'};
 }};
 const result=await createAgents({db:f.db,model:reopen}).execute(users.alex,'assistant',{message:'Open my saved dashboard'});
 assert.equal(result.narrativeWithheld,undefined);assert.equal(result.savedDashboards[0].id,saved.view.id);
 assert.equal(result.companyDashboard.savedView.id,saved.view.id);assert.equal(result.companyDashboard.data.scopeType,'all');assert.ok(result.companyDashboard.data.months.length);
 assert.deepEqual(result.actions,[]);
 const other=await createAgents({db:f.db,model:reopen}).execute(users.jamie,'assistant',{message:'Show my saved dashboards'});
 assert.deepEqual(other.savedDashboards,[]);assert.equal(other.companyDashboard,undefined);
 await views.save(f.db,users.alex,{definition:{...definition,period:{kind:'rolling',days:30}}});
 const ambiguous=await createAgents({db:f.db,model:reopen}).execute(users.alex,'assistant',{message:'Open my saved dashboard'});
 assert.equal(ambiguous.savedDashboards.length,2);assert.equal(ambiguous.companyDashboard,undefined,'multiple saved views require a user choice');
 assert.deepEqual(await financial(f.db),before);
});
pg('Customer and administrator literal chart titles reopen without wording repairs or financial changes',async t=>{
 const f=await fixture(t,{http:false}),users=await actors(f.db),before=await financial(f.db);
 for(const user of [users.alex,users.jamie])for(const [index,title]of ['Weekly [Ops] summary','Budget [E1]','Monthly [E9] review','Second chart review','Chart 2 audit','Supplier "North" review',"Supplier 'North' review"].entries()){
  const saved=await views.save(f.db,user,{title,definition:{...definition,period:{kind:'rolling',days:90+index}}});let calls=0;
  const ai={mode:'openai',inspect:async()=>({available:true}),chat:async messages=>{
   calls++;const steps=messages.filter(row=>row.role==='tool');
   if(!steps.length)return {tool_calls:[{function:{name:'list_saved_dashboards',arguments:{}}}]};
   if(steps.length===1)return {tool_calls:[{function:{name:'open_saved_dashboard',arguments:{viewId:saved.view.id}}}]};
   const quote=title.includes('"')?"'":'"';return {content:'Your '+quote+title+quote+' chart is open [E2].'};
  }};
  const result=await createAgents({db:f.db,model:ai}).execute(user,'assistant',{message:'Open my "'+title+'" chart.'});
  assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(calls,3);
  assert.equal(result.companyDashboard.savedView.title,title);assert.equal(result.companyDashboard.savedView.id,saved.view.id);assert.deepEqual(result.actions,[]);
 }
 assert.deepEqual(await financial(f.db),before);
});

pg('A model cannot open an invented saved view or skip the owned saved list',async t=>{
 const f=await fixture(t,{http:false}),users=await actors(f.db),saved=await views.save(f.db,users.alex,{definition});
 for(const listed of [false,true]){
  const hostile={mode:'openai',model:'controlled-inline-invalid',inspect:async()=>({available:true}),chat:async messages=>{
   const calls=messages.filter(m=>m.role==='tool');
   return {role:'assistant',content:'',tool_calls:[{function:{name:listed&&!calls.length?'list_saved_dashboards':'open_saved_dashboard',arguments:listed&&!calls.length?{}:{viewId:saved.view.id}}}]};
  }};
  await assert.rejects(createAgents({db:f.db,model:hostile}).execute(users.jamie,'assistant',{message:'Open my saved dashboard'}),e=>e.status===409);
 }
});

pg('Saving a displayed chat selection validates its owned definition instead of reusing an older chart',async t=>{
 const f=await fixture(t,{http:false}),users=await actors(f.db),before=await financial(f.db);
 const shown=await createAgents({db:f.db,model:model({save:false,companyName:'Pte. Ltd.'})}).execute(users.alex,'assistant',{message:'Show a company dashboard for Pte. Ltd.'});
 assert.equal(shown.companyDashboard.data.status,'ambiguous');
 const selection={scope:'company',company:'Acme Trading Pte. Ltd.',period:{kind:'rolling',days:90}};
 const agents=createAgents({db:f.db,model:model({followup:true})});
 const saved=await agents.execute(users.alex,'assistant',{message:'Save this dashboard',previousRunId:shown.runId,dashboardDefinition:selection});
 assert.equal(saved.companyDashboard.savedView.definition.company,selection.company);
 assert.equal(saved.companyDashboard.data.totals.incomeCents,520000);
 for(const invalid of [{...selection,userId:users.jamie.id},{...selection,company:'Meridian Logistics Pte. Ltd.'}]){
  await assert.rejects(agents.execute(users.alex,'assistant',{message:'Save this dashboard',previousRunId:shown.runId,dashboardDefinition:invalid}),error=>[400,409].includes(error.status));
 }
 const balances={mode:'openai',model:'controlled-selected-context',inspect:async()=>({available:true}),chat:async messages=>messages.some(m=>m.role==='tool')?{role:'assistant',content:'Your permitted account balances are shown below [E1].'}:{role:'assistant',content:'',tool_calls:[{function:{name:'get_accounts',arguments:{}}}]}};
 const unrelated=await createAgents({db:f.db,model:balances}).execute(users.alex,'assistant',{message:'What is my balance?',dashboardDefinition:selection});
 assert.deepEqual(unrelated.steps.map(s=>s.tool),['get_accounts']);assert.equal(unrelated.companyDashboard,undefined,'Displayed context must not request another chart or grant save permission.');
 const retained=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[unrelated.runId])).rows[0].context_json;
 assert.deepEqual(retained.lastCompanyDashboard,selection,'An unrelated answer must not erase the displayed chart selection.');
 const read={...balances,chat:async messages=>messages.some(m=>m.role==='tool')?{role:'assistant',content:'The selected company activity is shown below [E1].'}:{role:'assistant',content:'',tool_calls:[{function:{name:'get_company_activity',arguments:{reusePrevious:true}}}]}};
 const changed=await createAgents({db:f.db,model:read}).execute(users.alex,'assistant',{message:'Show the same company for October 2026 instead.',previousRunId:shown.runId,dashboardDefinition:selection});
 assert.equal(changed.companyDashboard.data.company,selection.company);assert.equal(changed.companyDashboard.data.period.from,'2026-10-01');assert.equal(changed.companyDashboard.data.period.to,'2026-10-31');
 assert.equal((await views.list(f.db,users.alex)).length,1);
 assert.deepEqual(await financial(f.db),before);
});

function sequenceModel(plan){return {mode:'openai',model:'controlled-dashboard-sequence',inspect:async()=>({available:true}),chat:async messages=>{
 const step=messages.filter(row=>row.role==='tool').length;
 return step<plan.length?{role:'assistant',content:'',tool_calls:[{function:plan[step]}]}:{role:'assistant',content:'Review the company activity and stored receipt [E'+step+'].'};
}};}

pg('An informal bookmark request retains displayed filters, title, cadence and follow-up context without storing prompt text',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 await require('../banking/assistant-preferences').update(f.db,user,{chartType:'line'});
 const before=await financial(f.db),agents=createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{chartType:'bar'}}])});
 const first=await agents.execute(user,'assistant',{message:'Map our money coming in against what went out over the past six months as columns.'});
 assert.equal(first.companyDashboard.presentation.chartType,'bar');
 const message='Hang on to this under "Supplier review" and keep it up to date each week.';
 const kept=await createAgents({db:f.db,model:sequenceModel([{name:'save_company_dashboard',arguments:{requestQuote:message,title:'Supplier review',refreshCadence:'weekly'}}])}).execute(user,'assistant',{message,previousRunId:first.runId});
 assert.equal(kept.companyDashboard.savedView.title,'Supplier review');assert.equal(kept.companyDashboard.savedView.refreshCadence,'weekly');
 assert.deepEqual(kept.companyDashboard.savedView.definition.period,{kind:'months',months:6});assert.equal(kept.companyDashboard.presentation.chartType,'bar');
 const record=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[kept.runId])).rows[0].context_json;
 assert.equal(record.lastReadEnquiry.tool,'get_company_activity');
 const stored=(await f.db.query('SELECT arguments_json FROM agent_tool_calls WHERE run_id=$1',[kept.runId])).rows;
 assert.doesNotMatch(JSON.stringify(stored),/requestQuote|Hang on/);
 const next=await createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{reusePrevious:true}}])}).execute(user,'assistant',{message:'What about October 2026 instead?',previousRunId:kept.runId});
 assert.equal(next.companyDashboard.data.period.from,'2026-10-01');assert.equal(next.companyDashboard.data.period.to,'2026-10-31');
 assert.deepEqual(await financial(f.db),before);
});

pg('A quoted clause cannot override a user refusal to save a chart',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const first=await createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{}}])}).execute(user,'assistant',{message:'Show my activity as a chart.'});
 const message='Do not save this chart.';
 await assert.rejects(createAgents({db:f.db,model:sequenceModel([{name:'save_company_dashboard',arguments:{requestQuote:'save this chart'}}])}).execute(user,'assistant',{message,previousRunId:first.runId}),e=>e.status===400);
 assert.equal((await views.list(f.db,user)).length,0);
});
pg('Saving this dashboard refuses to invent an all-company view when the earlier choice was ambiguous',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const earlier=await createAgents({db:f.db,model:model({save:false,companyName:'Pte. Ltd.'})}).execute(user,'assistant',{message:'Show a company dashboard for Pte. Ltd.'});
 assert.equal(earlier.companyDashboard.data.status,'ambiguous');
 await assert.rejects(createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{}},{name:'save_company_dashboard',arguments:{}}])}).execute(user,'assistant',{message:'Save this dashboard',previousRunId:earlier.runId}),error=>error.status===409);
 assert.equal((await views.list(f.db,user)).length,0);
});
pg('A reply never labels another company chart as the saved view',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const switched=await createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{company:'Harbour Supplies'}},{name:'save_company_dashboard',arguments:{}},{name:'get_company_activity',arguments:{company:'Acme Trading'}}])}).execute(user,'assistant',{message:'Save a dashboard with Harbour Supplies and show a dashboard with Acme Trading.'});
 assert.equal(switched.companyDashboard.data.company,'Acme Trading Pte. Ltd.');
 assert.equal(switched.companyDashboard.savedView,null,'a saved Harbour view cannot be attached to an Acme chart');
});

pg('A saved dashboard list includes bookmarks created later in the same reply',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const combined=await createAgents({db:f.db,model:sequenceModel([{name:'list_saved_dashboards',arguments:{}},{name:'get_company_activity',arguments:{}},{name:'save_company_dashboard',arguments:{}}])}).execute(user,'assistant',{message:'List my saved dashboards and save an all-company dashboard.'});
 assert.ok(combined.savedDashboards.some(view=>view.id===combined.companyDashboard.savedView.id),'the saved list must include the bookmark created in this reply');
});


test('Model-inferred refresh cadence cannot be sourced from a chart title',()=>{
 const {savedOptions}=require('../banking/agents/response');
 for(const title of ['Weekly line chart','Manual review']){
  const result=savedOptions('Save this chart as '+title+'.',{title,refreshCadence:title.startsWith('Weekly')?'weekly':'manual'},{chartType:'bar'});
  assert.equal(result.refreshCadence,undefined);assert.equal(result.presentation.chartType,'bar');
 }
 const message='Save this chart as Weekly line chart and keep it current once every seven days.';
 assert.equal(savedOptions(message,{title:'Weekly line chart',refreshCadence:'weekly',refreshRequestQuote:'keep it current once every seven days'},{chartType:'bar'}).refreshCadence,'weekly');
 for(const refreshRequestQuote of ['Weekly line chart','as Weekly line chart','[label]','refresh it every seven days'])assert.throws(()=>savedOptions('Save this chart as Weekly line chart.',{title:'Weekly line chart',refreshCadence:'weekly',refreshRequestQuote},{chartType:'bar'}),e=>e.status===400,refreshRequestQuote);
 assert.throws(()=>savedOptions('Save this chart and refresh it manually.',{refreshCadence:'weekly',refreshRequestQuote:'refresh it manually'},{chartType:'bar'}),e=>e.status===400);
});

pg('Saved chart receipts retain existing refresh settings when the title alone suggests a cadence',async t=>{
 const f=await fixture(t,{http:false}),user=(await actors(f.db)).alex;
 const first=await createAgents({db:f.db,model:sequenceModel([{name:'get_company_activity',arguments:{}}])}).execute(user,'assistant',{message:'Graph my transaction activity.'});
 const save=async(message,args,previousRunId)=>createAgents({db:f.db,model:sequenceModel([{name:'save_company_dashboard',arguments:{requestQuote:message,...args}}])}).execute(user,'assistant',{message,previousRunId});
 const saved=await save('Save this chart as Weekly line chart.',{title:'Weekly line chart',refreshCadence:'weekly'},first.runId);
 assert.equal(saved.companyDashboard.savedView.refreshCadence,'manual');assert.equal(saved.companyDashboard.savedView.presentation.chartType,'bar');
 const weekly=await save('Keep this chart and keep it current once every seven days.',{refreshCadence:'weekly',refreshRequestQuote:'keep it current once every seven days'},saved.runId);
 assert.equal(weekly.companyDashboard.savedView.refreshCadence,'weekly');
 const renamed=await save('Save this chart as Manual review.',{title:'Manual review',refreshCadence:'manual'},weekly.runId);
 assert.equal(renamed.companyDashboard.savedView.refreshCadence,'weekly');assert.equal(renamed.companyDashboard.savedView.title,'Manual review');
 const stored=(await f.db.query('SELECT arguments_json FROM agent_tool_calls WHERE run_id=$1',[weekly.runId])).rows;
 assert.doesNotMatch(JSON.stringify(stored),/refreshRequestQuote|seven days/);
});
