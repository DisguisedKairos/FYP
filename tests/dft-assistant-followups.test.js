'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {fixture}=require('./dft-helpers'),{createAgents}=require('../banking/agents'),response=require('../banking/agents/response');
const pg=(name,fn)=>test(name,{skip:!process.env.TEST_DATABASE_URL},fn);
const now=()=>Date.parse('2026-11-28T04:00:00Z');
const actor=async db=>(await db.query("SELECT * FROM users WHERE email='alex@greenlink.demo'")).rows[0];
const call=(name,args={})=>({tool_calls:[{function:{name,arguments:args}}]});
const provider=chat=>({mode:'openai',model:'controlled-openai',inspect:async()=>({available:true}),chat});
const reply=(name,text='The requested records are shown below [E1].')=>({content:text,intent:{mode:'banking_evidence',requiresResearch:false,requiredTools:[name]}});
function planner(selection,inspect=()=>{}){return provider(async messages=>{inspect(messages);return messages.some(m=>m.role==='tool')?reply(selection().name):call(selection().name,selection().args);});}

test('Compatible read conversions retain their date window and cannot discard search restrictions',()=>{
 const report={tool:'get_finance_report',arguments:{},period:{from:'2026-09-01',to:'2026-10-31'}};
 const chart=response.resolveEnquiry('get_company_activity',{reusePrevious:true},'Turn that into a bar chart for the same period.',report,{now});
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(chart.message,{now}),report.period);
 const changed=response.resolveEnquiry('get_company_activity',{reusePrevious:true},'Keep those dates and use a table.',{...report,tool:'get_company_activity'},{now});
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(changed.message,{now}),report.period);
 for(const args of [{q:'Harbour'},{accountId:'1'},{status:'rejected'},{type:'outgoing'}])assert.equal(response.compatibleEnquiry('get_company_activity',{...report,tool:'search_transactions',arguments:args}),null);
 assert.equal(response.compatibleEnquiry('get_finance_report',{...report,tool:'get_company_activity',arguments:{company:'Harbour Supplies'}}),null);
});

test('Explanatory and deferred payment questions cannot trigger the explicit-draft requirement',()=>{
 const intent={mode:'general_banking',requiresResearch:false,requiredTools:[]};
 for(const message of ['Tell me how to prepare a transfer.','Show me how to prepare a payment.','Walk me through how to create a transfer.','Do not prepare a transfer draft.']){
  assert.equal(response.actionRequested(message,{action:'draft',legacy:true}),false,message);
  assert.equal(require('../banking/agents/evidence').relevanceIssue(message,[],intent),null,message);
 }
 for(const [message,tool] of [['Create a bar chart of my bill payments.','get_company_activity'],['Prepare a finance report of my bill payments.','get_finance_report']])assert.equal(require('../banking/agents/evidence').relevanceIssue(message,[{tool}],{mode:'banking_evidence',requiresResearch:false,requiredTools:[tool]}),null,message);
});

test('Changing a receipt company replaces its exact filter without discarding dates or description filters',()=>{
 const previous={tool:'search_transactions',arguments:{q:'Harbour Supplies',counterparty:'Harbour Supplies',externalOnly:'true',dateBasis:'activity',status:'completed'},period:{from:'2026-10-01',to:'2026-10-31'}};
 const changed=response.resolveEnquiry('search_transactions',{reusePrevious:true,company:'Other Company'},'Now show Other Company for the same dates.',previous,{now});
 assert.equal(changed.args.counterparty,'Other Company');assert.equal(changed.args.q,undefined);assert.equal(changed.args.company,undefined);
 assert.equal(changed.args.status,'completed');assert.equal(changed.args.externalOnly,'true');assert.equal(changed.args.dateBasis,'activity');
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(changed.message,{now}),previous.period);
 const kept=response.resolveEnquiry('search_transactions',{reusePrevious:true,company:'Other Company'},'Switch to Other Company and keep that description filter and the dates.',previous,{now});
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(kept.message,{now}),previous.period);
 const invalid=response.resolveEnquiry('search_transactions',{reusePrevious:true},'Change the dates to 31 February 2026.',previous,{now});
 assert.throws(()=>require('../banking/assistant-period').requestedPeriod(invalid.message,{now}),e=>e.status===400);
 const narrowed=response.resolveEnquiry('search_transactions',{reusePrevious:true,q:'invoice'},'Only invoices.',previous,{now});
 assert.equal(narrowed.args.counterparty,'Harbour Supplies');assert.equal(narrowed.args.q,'invoice');
 const retained=response.resolveEnquiry('search_transactions',{reusePrevious:true,company:'Other Company'},'Other Company instead.',{...previous,arguments:{...previous.arguments,q:'invoice'}},{now});
 assert.equal(retained.args.q,'invoice');assert.equal(retained.args.counterparty,'Other Company');
 assert.throws(()=>response.resolveEnquiry('search_transactions',{reusePrevious:true,company:'Unrequested Company'},'Only invoices.',previous,{now}),e=>e.status===400);
 const all=response.resolveEnquiry('search_transactions',{reusePrevious:true,company:''},'Include all companies, keeping the dates.',previous,{now});
 assert.equal(all.args.counterparty,undefined);assert.equal(all.args.q,undefined);assert.equal(all.args.company,undefined);assert.equal(all.args.status,'completed');
 const descriptions=response.resolveEnquiry('search_transactions',{reusePrevious:true,company:''},'Include all companies, keeping the invoice filter.',{...previous,arguments:{...previous.arguments,q:'invoice'}},{now});
 assert.equal(descriptions.args.counterparty,undefined);assert.equal(descriptions.args.q,'invoice');
 const allChart=response.resolveEnquiry('get_company_activity',{reusePrevious:true,company:''},'Compare all companies for the same period.',{tool:'get_company_activity',arguments:{company:'Harbour Supplies'},period:previous.period},{now});
 assert.equal(allChart.args.company,undefined);assert.deepEqual(require('../banking/assistant-period').requestedPeriod(allChart.message,{now}),previous.period);
 const omitted=response.resolveEnquiry('search_transactions',{company:''},'Include all companies, keeping the same dates.',previous,{now});
 assert.equal(omitted.args.counterparty,undefined);assert.equal(omitted.args.status,'completed');assert.deepEqual(require('../banking/assistant-period').requestedPeriod(omitted.message,{now}),previous.period);
 assert.throws(()=>response.resolveEnquiry('get_company_activity',{},'Include all companies, keeping the same dates.',previous,{now}),e=>e.status===400);
});

test('Saved chart positions use the displayed order and cannot select deleted or conflicting views',()=>{
 const first={id:'first-owned',title:'Suppliers'},second={id:'second-owned',title:'Receipts'},previous=[first,second],fresh=[second,first];
 assert.equal(response.requestedSavedDashboard('Open the first one.',fresh,previous).id,first.id);
 assert.equal(response.requestedSavedDashboard('Open dashboard number 2.',fresh,previous).id,second.id);
 assert.equal(response.requestedSavedDashboard('Open the last chart.',fresh,previous).id,second.id);
 assert.equal(response.requestedSavedDashboard('Open the first one.',[second],previous),null);
 assert.equal(response.requestedSavedDashboard('Open the first one, Receipts.',fresh,previous),null);
 assert.equal(response.requestedSavedDashboard('Open the third chart.',fresh,previous),null);
 assert.equal(response.requestedSavedDashboard('Reopen Receipts.',fresh,previous).id,second.id);
 assert.equal(response.requestedSavedDashboard('Open my only saved chart.',[first]).id,first.id);
 assert.equal(response.requestedSavedDashboard("I'd like to reopen my saved chart; it's useful.",[first]).id,first.id);
 assert.equal(response.requestedSavedDashboard('Reopen "Missing view".',[first]),null);
 const short={id:'short',title:'Operations'},long={id:'long',title:'Operations 2025'};
 assert.equal(response.requestedSavedDashboard('Open "Operations 2025".',[short,long]).id,long.id);
 assert.equal(response.requestedSavedDashboard('Open Wholesales.',[{id:'sales',title:'Sales'}]),null);
});

pg('Saved chart reopening never substitutes a sole remaining view for a missing requested target',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),views=require('../banking/dashboard-views');
 await views.save(f.db,user,{title:'Suppliers',definition:{scope:'all',company:'',period:{kind:'rolling',days:30}}},{now});
 let listOnly=false,staleId=null;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const tools=messages.filter(m=>m.role==='tool');
  if(!tools.length)return call('list_saved_dashboards');
  if(listOnly)return reply('list_saved_dashboards','Your saved charts are listed below [E1].');
  if(tools.length===1)return call('open_saved_dashboard',{viewId:staleId||JSON.parse(tools[0].content).data.views[0].id});
  const result=JSON.parse(tools.at(-1).content).data;
  return reply('open_saved_dashboard',result.selectionRequired?'Please choose the saved chart you intend to reopen [E2].':'The selected saved chart is shown below [E2].');
 })});
 const missing=await agents.execute(user,'assistant',{message:'Reopen "Missing view".'});
 assert.equal(missing.companyDashboard,undefined);assert.equal((await agents.detail(user,missing.runId)).steps.at(-1).result.selectionRequired,true);
 const sole=await agents.execute(user,'assistant',{message:'Open my only saved chart.'});assert.ok(sole.companyDashboard);
 await views.save(f.db,user,{title:'Receipts',definition:{scope:'all',company:'',period:{kind:'rolling',days:60}}},{now});
 listOnly=true;const listed=await agents.execute(user,'assistant',{message:'List my saved charts.'}),prior=(await agents.detail(user,listed.runId)).steps[0].result.views;
 await f.db.query('DELETE FROM saved_dashboard_views WHERE id=$1',[prior[0].id]);
 listOnly=false;const deleted=await agents.execute(user,'assistant',{message:'Open the first one.',previousRunId:listed.runId});
 assert.equal(deleted.companyDashboard,undefined);assert.equal((await agents.detail(user,deleted.runId)).steps.at(-1).result.selectionRequired,true);
 staleId=prior[0].id;
 const stale=await agents.execute(user,'assistant',{message:'Open the first one.',previousRunId:listed.runId});
 assert.equal(stale.companyDashboard,undefined);assert.equal((await agents.detail(user,stale.runId)).steps.at(-1).result.selectionRequired,true);
});

pg('Relative reporting endpoints agree in finance reports, historical balances and receipt searches',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let selection={name:'get_finance_report',args:{}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)}),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 for(const name of ['get_finance_report','get_accounts','search_transactions']){
  selection.name=name;
  const result=await agents.execute(user,'assistant',{message:({get_finance_report:'Generate a finance report',get_accounts:'Show historical account balances',search_transactions:'List my receipts'})[name]+' from last month to today.'});
  assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
  const value=(await agents.detail(user,result.runId)).steps[0].result;
  assert.equal(value.period.from,'2026-10-01');assert.equal(value.period.to,'2026-11-28');
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

test('Public research reaches the model beyond its opening paragraphs without cutting JSON or financial fields',()=>{
 const text='Company background. '.repeat(100)+'\n\nRecent dated business news: the company announced a new trade settlement service.';
 const report={kind:'company',parts:[{text,annotations:[{url:'https://company.example.org/news',start:1900,end:1910}]}],sources:[{title:'Company announcement',url:'https://company.example.org/news'}]};
 const complete=JSON.parse(response.toolEvidence(1,report));assert.equal(complete.data.parts[0].text,text);assert.equal(complete.contextTruncated,undefined);assert.equal(complete.data.parts[0].annotations,undefined);assert.deepEqual(complete.data.sources,report.sources);
 const large={reports:Array.from({length:12},()=>report),amountCents:123456,period:{from:'2026-10-01',to:'2026-10-31'},actions:[{type:'navigate'}]};
 const serialized=response.toolEvidence(2,large),bounded=JSON.parse(serialized);
 assert.ok(serialized.length<=18000);assert.equal(bounded.data.amountCents,123456);assert.deepEqual(bounded.data.period,large.period);assert.equal(bounded.data.actions,undefined);assert.equal(bounded.contextTruncated,true);assert.match(bounded.contextNote,/Do not infer omitted/);
 assert.equal(large.reports[0].parts[0].text,text);
});

pg('A saved-chart ordinal follow-up reopens its owned view from the displayed list after a fresh listing',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),views=require('../banking/dashboard-views');
 for(const [title,days] of [['Suppliers',30],['Receipts',60]])await views.save(f.db,user,{title,definition:{scope:'all',company:'',period:{kind:'rolling',days}}},{now});
 let selectedId=null;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const tools=messages.filter(m=>m.role==='tool');
  if(!tools.length)return call('list_saved_dashboards');
  if(!selectedId)return reply('list_saved_dashboards','Your saved charts are listed below [E1].');
  if(tools.length===1)return call('open_saved_dashboard',{viewId:selectedId});
  return reply('open_saved_dashboard','The selected saved chart has been reopened with fresh records [E2].');
 })});
 const listed=await agents.execute(user,'assistant',{message:'Show my saved charts.'});
 const detail=await agents.detail(user,listed.runId);selectedId=detail.steps[0].result.views[0].id;
 const opened=await agents.execute(user,'assistant',{message:'Open the first one.',previousRunId:listed.runId});
 assert.equal(opened.narrativeWithheld,undefined,opened.narrativeIssue);assert.ok(opened.companyDashboard);
 assert.equal((await agents.detail(user,opened.runId)).steps.find(s=>s.tool==='open_saved_dashboard').result.view.id,selectedId);
});

pg('A request for a money-in and money-out graph cannot be answered by a report without an actual chart',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,now,model:provider(async messages=>{
  calls++;
  if(calls===1)return call('get_finance_report');
  if(calls===2)return reply('get_finance_report','The requested bar graph compares recorded money in and money out [E1].');
  if(calls===3){assert.match(messages.at(-1).content,/get_company_activity/);return call('get_company_activity',{chartType:'bar'});}
  return {content:'The requested comparison chart is shown below [E2].',intent:{mode:'banking_evidence',requiresResearch:false,requiredTools:['get_finance_report','get_company_activity']}};
 })}).execute(user,'assistant',{message:'Give me a bar graph comparing money in and money out over the past three months.'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.ok(result.companyDashboard);assert.equal(result.companyDashboard.presentation.chartType,'bar');
 assert.equal(result.companyDashboard.data.period.from,'2026-09-01');
});

pg('Report-to-chart and table follow-ups preserve the requested dates and reread owned activity',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let selection={name:'get_company_activity',args:{company:'Harbour Supplies'}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)});
 const oldChart=await agents.execute(user,'assistant',{message:'Show my activity with Harbour Supplies for the last 30 days.'});
 selection={name:'get_finance_report',args:{}};
 const first=await agents.execute(user,'assistant',{message:'Give me a finance report for September and October 2026.',previousRunId:oldChart.runId});
 selection={name:'get_company_activity',args:{reusePrevious:true,chartType:'bar'}};
 const chart=await agents.execute(user,'assistant',{message:'Can you turn that into a bar graph for the same period?',previousRunId:first.runId});
 assert.equal(chart.narrativeWithheld,undefined,chart.narrativeIssue);assert.equal(chart.companyDashboard.data.scopeType,'all');assert.equal(chart.companyDashboard.data.period.from,'2026-09-01');assert.equal(chart.companyDashboard.data.period.to,'2026-10-31');
 selection.args.chartType='table';
 const table=await agents.execute(user,'assistant',{message:'Now show it as a table, keeping those dates.',previousRunId:chart.runId});
 assert.equal(table.companyDashboard.data.period.from,'2026-09-01');assert.equal(table.companyDashboard.data.period.to,'2026-10-31');assert.equal(table.companyDashboard.presentation.chartType,'table');
});

pg('A chart receipt follow-up keeps exact company, external scope and settlement-date boundaries through Activity and export',async t=>{
 const f=await fixture(t,{now}),user=await actor(f.db),client=f.client();await client.login();
 const account=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 const wanted=randomUUID(),outside=randomUUID(),nearMatch=randomUUID(),internal=randomUUID();
 for(const [id,company,settled,own,description] of [[wanted,'Harbour Supplies','2026-10-01T00:00:00Z',false,'Delivered supplies'],[outside,'Harbour Supplies','2026-11-01T00:00:00Z',false,'Other period'],[nearMatch,'Other Company','2026-10-01T00:00:00Z',false,'Harbour Supplies mention only'],[internal,'Harbour Supplies','2026-10-01T00:00:00Z',true,'Own funds']])await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,internal,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer',$3,-100,$4,'completed','FOLLOWUP',$5,'2026-09-30T00:00:00Z','2026-09-30T00:00:00Z',$6,nextval('settlement_sequence'))",[id,account,description,company,own,settled]);
 let selection={name:'get_company_activity',args:{company:'Harbour Supplies'}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection,messages=>{
  if(selection.args.company==='Other Company'){
   assert.ok(messages.some(m=>m.content?.includes('This is the most recent read enquiry')));
   assert.equal(messages.some(m=>m.content?.startsWith('Selected owned company dashboard definition')),false,'An older chart must not override the current receipt filters');
  }
 })});
 const chart=await agents.execute(user,'assistant',{message:'Show my activity with Harbour Supplies for October 2026.'});
 selection={name:'search_transactions',args:{reusePrevious:true}};
 const receipts=await agents.execute(user,'assistant',{message:'Show the individual receipts behind that chart.',previousRunId:chart.runId});
 assert.equal(receipts.narrativeWithheld,undefined,receipts.narrativeIssue);
 const detail=await agents.detail(user,receipts.runId),search=detail.steps.find(s=>s.tool==='search_transactions').result;
 assert.equal(search.period.from,'2026-10-01');assert.equal(search.filters.counterparty,'Harbour Supplies');assert.deepEqual(search.transactions.map(t=>t.id),[wanted]);
 const action=receipts.actions.find(a=>a.page==='activity'),params=new URLSearchParams(action.filters);
 const activity=await client.request('/api/transactions?'+params);assert.equal(activity.status,200);assert.deepEqual(activity.data.transactions.map(t=>t.id),[wanted]);
 const exported=await client.request('/api/transactions/export?'+params,{responseType:'text'});assert.equal(exported.status,200);assert.ok(exported.data.includes(wanted));for(const id of [outside,nearMatch,internal])assert.ok(!exported.data.includes(id));
 selection.args.status='rejected';
 const rejected=await agents.execute(user,'assistant',{message:'Only rejected payments.',previousRunId:receipts.runId});assert.equal((await agents.detail(user,rejected.runId)).steps[0].result.total,0);
 selection.args.status='all';
 const all=await agents.execute(user,'assistant',{message:'Include all statuses again.',previousRunId:rejected.runId});assert.deepEqual((await agents.detail(user,all.runId)).steps[0].result.transactions.map(t=>t.id),[wanted]);
 selection.args={reusePrevious:true,company:'Other Company'};
 const switched=await agents.execute(user,'assistant',{message:'Now show Other Company for the same dates.',previousRunId:all.runId});
 const switchedSearch=(await agents.detail(user,switched.runId)).steps[0].result;
 assert.equal(switchedSearch.filters.counterparty,'Other Company');assert.equal(switchedSearch.filters.q,undefined);assert.deepEqual(switchedSearch.transactions.map(t=>t.id),[nearMatch]);
 assert.deepEqual(switchedSearch.period,search.period);
 const switchedParams=new URLSearchParams(switched.actions.find(a=>a.page==='activity').filters);
 const switchedActivity=await client.request('/api/transactions?'+switchedParams);assert.deepEqual(switchedActivity.data.transactions.map(t=>t.id),[nearMatch]);
 const switchedExport=await client.request('/api/transactions/export?'+switchedParams,{responseType:'text'});assert.ok(switchedExport.data.includes(nearMatch));assert.ok(!switchedExport.data.includes(wanted));
 selection.args={reusePrevious:true,company:''};
 const allCompanies=await agents.execute(user,'assistant',{message:'Include all companies, keeping the dates.',previousRunId:switched.runId});
 const allSearch=(await agents.detail(user,allCompanies.runId)).steps[0].result;assert.equal(allSearch.filters.counterparty,undefined);assert.equal(allSearch.total,2);assert.deepEqual(allSearch.period,search.period);
 const saveMessage='Save that earlier chart as "Original supplier view".';
 selection={name:'save_company_dashboard',args:{title:'Original supplier view',requestQuote:saveMessage}};
 const saved=await agents.execute(user,'assistant',{message:saveMessage,previousRunId:switched.runId}),savedView=(await agents.detail(user,saved.runId)).steps[0].result.view;
 assert.equal(savedView.definition.company,'Harbour Supplies');assert.deepEqual(savedView.definition.period,{kind:'fixed',from:'2026-10-01',to:'2026-10-31'});
 selection={name:'get_company_activity',args:{reusePrevious:true,company:''}};
 const allChart=await agents.execute(user,'assistant',{message:'Now chart all companies for the same period.',previousRunId:saved.runId});
 assert.equal(allChart.companyDashboard.data.scopeType,'all');assert.equal(allChart.companyDashboard.data.period.from,'2026-10-01');assert.equal(allChart.companyDashboard.data.period.to,'2026-10-31');
});

pg('Payment review forms preserve reordered owned accounts and label-only references without financial writes',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),own=(await f.db.query('SELECT id::text,name,number FROM accounts WHERE user_id=$1 ORDER BY id',[user.id])).rows;
 assert.ok(own.length>=2);const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,schedules=(await f.db.query('SELECT count(*) FROM scheduled_payments')).rows;
 for(const [kind,message,action] of [
  ['transfer','Prepare a transfer of SGD 5 to '+own[0].name+' using '+own[1].name,'draft_transfer'],
  ['bill','Prepare a PUB bill of SGD 5 using '+own[1].name+' reference MONTHLY-2026','draft_payment']
 ]){
  const agents=createAgents({db:f.db,now,model:provider(async messages=>{
   const steps=messages.filter(m=>m.role==='tool');
   if(!steps.length)return call('get_payment_sources');
   if(steps.length===1)return call('prepare_payment_draft',{kind,requestQuote:message});
   return reply('prepare_payment_draft','The payment form is ready for your review and separate authorization [E2].');
  })});
  const result=await agents.execute(user,'assistant',{message});assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
  const draft=result.actions.find(a=>a.type===action)?.draft;assert.ok(draft);assert.equal(draft.fromAccountId,own[1].id);assert.equal(draft.amount,'5.00');
  if(kind==='transfer')assert.equal(draft.toAccountNumber,own[0].number);else{assert.equal(draft.reference,'MONTHLY-2026');assert.equal(draft.scheduledAt,undefined);assert.equal(draft.frequency,undefined);}
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);assert.deepEqual((await f.db.query('SELECT count(*) FROM scheduled_payments')).rows,schedules);
});

pg('Invalid or conflicting user draft details produce a useful clarification without a failed request or financial action',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 for(const message of [
  'Prepare a transfer of SGD 5 or SGD 50 to 1020002001.',
  'Prepare a transfer of USD 5 to 1020002001.',
  'Prepare a transfer of SGD 5 from Unknown account to 1020002001.',
  'Schedule a transfer of SGD 5 to 1020002001 at 2026-02-30T01:00:00Z once.'
 ]){
  const agents=createAgents({db:f.db,now,model:provider(async messages=>{
   const steps=messages.filter(m=>m.role==='tool');if(!steps.length)return call('get_payment_sources');
   if(steps.length===1)return call('prepare_payment_draft',{kind:/^Schedule/.test(message)?'schedule':'transfer',requestQuote:message});
   return reply('prepare_payment_draft','Please repeat the full payment request with the corrected details shown below [E2].');
  })});
  const result=await agents.execute(user,'assistant',{message});assert.equal(result.clarification,true);assert.equal(result.narrativeWithheld,undefined);assert.equal(result.actions.some(a=>a.type.startsWith('draft_')),false);
  const detail=await agents.detail(user,result.runId);assert.equal(detail.status,'completed');assert.equal(detail.steps.at(-1).result.needsClarification,true);
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('A model plan cannot discard a retained receipt description and reporting window by switching to an incompatible chart',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let repairs=0;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const message=messages.find(m=>m.role==='user').content,steps=messages.filter(m=>m.role==='tool');
  if(steps.length)return reply('search_transactions');
  if(message.startsWith('Find invoice'))return call('search_transactions',{company:'Harbour Supplies Pte. Ltd.',q:'invoice'});
  if(!messages.some(m=>m.content?.includes('Its filters cannot be represented'))){return call('get_company_activity',{});}
  repairs++;return call('search_transactions',{company:'',reusePrevious:true});
 })});
 const first=await agents.execute(user,'assistant',{message:'Find invoice receipts with Harbour Supplies Pte. Ltd. for the last 30 days.'});
 const previous=(await agents.detail(user,first.runId)).steps[0].result;
 const next=await agents.execute(user,'assistant',{message:'Include all companies, keeping the invoice filter and the same dates.',previousRunId:first.runId});
 assert.equal(repairs,1);assert.equal(next.clarification,undefined);assert.equal(next.narrativeWithheld,undefined);assert.deepEqual(next.steps.map(s=>s.tool),['search_transactions']);
 const result=(await agents.detail(user,next.runId)).steps[0].result;assert.equal(result.filters.q,'invoice');assert.equal(result.filters.counterparty,undefined);assert.deepEqual(result.period,previous.period);
});

pg('Draft requests require actual field validation instead of a model-invented account mismatch',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let calls=0;
 const message='Prepare a transfer of SGD 5 or SGD 50 to 1020001001 using Liquidity reserve.';
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  calls++;
  if(calls===1)return call('get_payment_sources');
  if(calls===2)return reply('get_payment_sources','Please confirm the intended destination because it differs from the reserve account [E1].');
  if(calls===3){assert.match(messages.at(-1).content,/server validation/);return call('prepare_payment_draft',{kind:'transfer',requestQuote:message});}
  return reply('prepare_payment_draft','The request gives two possible amounts. Please specify the intended amount and repeat the full request [E2].');
 })});
 const result=await agents.execute(user,'assistant',{message});assert.equal(calls,4);assert.equal(result.clarification,true);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(result.actions.length,0);
 assert.deepEqual((await agents.detail(user,result.runId)).steps.at(-1).result.inputIssue,{field:'amount',count:2});assert.doesNotMatch(result.reply,/destination because/);
});

pg('Partial payment instructions cannot produce a draft or a reassuring funding check',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,schedules=(await f.db.query('SELECT count(*) FROM scheduled_payments')).rows;
 for(const message of ['Prepare a transfer of SGD 5 to 1020002001 daily.','Prepare a transfer of SGD 5 or 50 to 1020002001.']){
  let narratives=0;
  const agents=createAgents({db:f.db,now,model:provider(async messages=>{
   const steps=messages.filter(m=>m.role==='tool');if(!steps.length)return call('get_payment_sources');
   if(steps.length===1)return call('prepare_payment_draft',{kind:'transfer',requestQuote:message});
   return reply('prepare_payment_draft',++narratives===1?'I have prepared your transfer draft for review [E2].':'Please repeat the full payment request with the corrected details shown below [E2].');
  })});
  const result=await agents.execute(user,'assistant',{message});assert.equal(result.clarification,true);assert.equal(result.actions.length,0);assert.equal(result.narrativeWithheld,undefined);
  assert.equal(narratives,2);assert.match(result.reply,/corrected details/);assert.doesNotMatch(result.reply,/have prepared/);
  assert.equal((await agents.detail(user,result.runId)).steps.at(-1).result.needsClarification,true);
 }
 const agents=createAgents({db:f.db,now,model:planner(()=>({name:'check_payment_funds',args:{}}))});
 for(const amount of ['SGD 5 or 50','SGD 5 or JPY 500','SGD 5 or CHF 50']){
  const result=await agents.execute(user,'assistant',{message:'Can I pay '+amount+' to Harbour Supplies from Operating savings by tomorrow?'});
  assert.equal(result.paymentReadiness.complete,false);assert.equal(result.paymentReadiness.status,'needs_details');assert.equal(result.paymentReadiness.amountCents,null);assert.equal(result.actions.length,0);assert.equal(result.narrativeWithheld,undefined);
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);assert.deepEqual((await f.db.query('SELECT count(*) FROM scheduled_payments')).rows,schedules);
});

pg('Date and compound-payment ambiguities clarify while ordinary account follow-ups prepare the intended review form',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 let clarificationTurns=0;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const message=messages.find(m=>m.role==='user').content,steps=messages.filter(m=>m.role==='tool');
  if(message.startsWith('To ')&&!steps.length&&!messages.some(m=>m.content?.startsWith('Validate the pending draft fields'))){clarificationTurns++;return {content:'I cannot change the draft source from that description alone. Please use the payment form.',intent:{mode:'clarification',requiresResearch:false,requiredTools:[]}};}
  if(!steps.length)return call('get_payment_sources');
  if(steps.length===1)return call('prepare_payment_draft',{kind:'transfer',...(/^Prepare|^Transfer/.test(message)?{requestQuote:message}:{})});
  const result=JSON.parse(steps.at(-1).content).data;
  return reply('prepare_payment_draft',result.complete?'The transfer form is ready for your review and separate authorization [E2].':'Please provide the missing or corrected payment details shown below [E2].');
 })});
 for(const message of ['Prepare a transfer of SGD 5 to 1020002001 next Friday.','Transfer SGD 5 to 1020002001 and 50 to Liquidity reserve.']){
  const result=await agents.execute(user,'assistant',{message});assert.equal(result.clarification,true);assert.equal(result.narrativeWithheld,undefined);assert.equal(result.actions.length,0);assert.equal((await agents.detail(user,result.runId)).steps.at(-1).result.needsClarification,true);
 }
 const first=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 5 from my account Liquidity reserve.'});assert.equal(first.actions.length,0);assert.equal((await agents.detail(user,first.runId)).steps.at(-1).result.complete,false);
 const second=await agents.execute(user,'assistant',{message:'To the Operating savings account instead.',previousRunId:first.runId});assert.equal(second.clarification,undefined);assert.equal(second.narrativeWithheld,undefined);
 assert.equal(clarificationTurns,1);assert.doesNotMatch(second.reply,/cannot change/);
 const form=second.actions.find(a=>a.type==='draft_transfer')?.draft;assert.ok(form);assert.equal(form.toAccountNumber,'1020001001');assert.equal(form.amount,'5.00');assert.equal(form.fromAccountId,(await f.db.query("SELECT id::text FROM accounts WHERE number='1020001002'")).rows[0].id);
 const described=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 5 from Liquidity reserve to Operating savings description "Friday at 15:30".'});assert.equal(described.actions.find(a=>a.type==='draft_transfer')?.draft.description,'Friday at 15:30');
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);assert.equal(Number((await f.db.query('SELECT count(*) FROM scheduled_payments')).rows[0].count),0);
});

pg('Ambiguous amount-only draft replies retain unchanged fields and cannot reuse the disputed amount',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const model=provider(async messages=>{
  const steps=messages.filter(m=>m.role==='tool');if(!steps.length)return call('get_payment_sources');
  if(steps.length===1)return call('prepare_payment_draft',{kind:'transfer'});
  const value=JSON.parse(steps.at(-1).content).data;
  return reply('prepare_payment_draft',value.complete?'The transfer form is ready for your review [E2].':'Please provide the missing or corrected draft details [E2].');
 }),agents=createAgents({db:f.db,model,now});
 const first=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 5 from Liquidity reserve.'});assert.equal(first.actions.length,0);
 const ambiguous=await agents.execute(user,'assistant',{message:'SGD 10 or maybe 50',previousRunId:first.runId});assert.equal(ambiguous.clarification,true);assert.equal(ambiguous.actions.length,0);assert.equal(ambiguous.narrativeWithheld,undefined);
 const stored=(await agents.detail(user,ambiguous.runId)).steps.at(-1).result.draft;
 assert.equal(stored.amount,undefined);assert.equal(stored.fromAccountId,(await f.db.query("SELECT id::text FROM accounts WHERE number='1020001002'")).rows[0].id);
 const recipient=await agents.execute(user,'assistant',{message:'To 1020001001 instead.',previousRunId:ambiguous.runId});assert.equal(recipient.actions.length,0);assert.equal(recipient.narrativeWithheld,undefined);
 const incomplete=(await agents.detail(user,recipient.runId)).steps.at(-1).result;assert.equal(incomplete.complete,false);assert.ok(incomplete.missing.includes('amount'));assert.equal(incomplete.draft.toAccountNumber,'1020001001');
 const corrected=await agents.execute(user,'assistant',{message:'SGD 10',previousRunId:recipient.runId});assert.equal(corrected.narrativeWithheld,undefined);
 const action=corrected.actions.find(a=>a.type==='draft_transfer');assert.ok(action);assert.equal(action.draft.amount,'10.00');assert.equal(action.draft.fromAccountId,stored.fromAccountId);assert.equal(action.draft.toAccountNumber,'1020001001');
 for(const message of ['SGD 10 or 50 to 1020002001','Prepare a transfer of SGD 10 or 50 to 1020002001']){
  const result=await agents.execute(user,'assistant',{message,previousRunId:first.runId});assert.equal(result.actions.length,0);assert.equal((await agents.detail(user,result.runId)).steps.at(-1).result.draft,null,'A changed recipient or independent request cannot inherit prior financial fields');
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Quoted field replies keep the unfinished draft while an independent payment request starts fresh',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const message=messages.find(m=>m.role==='user').content,steps=messages.filter(m=>m.role==='tool');
  if(!steps.length)return call('get_payment_sources');
  if(steps.length===1)return call('prepare_payment_draft',{kind:'transfer',requestQuote:message});
  return reply('prepare_payment_draft',JSON.parse(steps.at(-1).content).data.complete?'The transfer form is ready for your review [E2].':'Please provide the missing or corrected draft details [E2].');
 })});
 const first=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 5 from Liquidity reserve.'});assert.equal(first.actions.length,0);
 const selected=await agents.execute(user,'assistant',{message:'To the Operating savings account instead.',previousRunId:first.runId});
 const action=selected.actions.find(a=>a.type==='draft_transfer');assert.ok(action,'A quoted field reply must retain the unfinished amount and source');
 const reserve=(await f.db.query("SELECT id::text FROM accounts WHERE number='1020001002'")).rows[0];
 assert.equal(action.draft.fromAccountId,reserve.id);assert.equal(action.draft.toAccountNumber,'1020001001');assert.equal(action.draft.amount,'5.00');assert.equal(selected.narrativeWithheld,undefined);
 const fresh=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 7 to 1020002001.',previousRunId:first.runId});
 const next=fresh.actions.find(a=>a.type==='draft_transfer');assert.ok(next);assert.notEqual(next.draft.fromAccountId,reserve.id);assert.equal(next.draft.toAccountNumber,'1020002001');assert.equal(next.draft.amount,'7.00');
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('A quoted billing-reference reply fills its pending bill but cannot start an unrelated draft',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const message=messages.find(m=>m.role==='user').content,steps=messages.filter(m=>m.role==='tool');
  if(!steps.length)return call('get_payment_sources');
  if(steps.length===1)return call('prepare_payment_draft',{kind:'bill',requestQuote:message});
  return reply('prepare_payment_draft',JSON.parse(steps.at(-1).content).data.complete?'Your bill form is ready for review [E2].':'Please provide the billing reference [E2].');
 })});
 const first=await agents.execute(user,'assistant',{message:'Prepare a PUB bill of SGD 5 from Liquidity reserve.'});assert.equal(first.actions.length,0);
 const message='reference "Do not prepare another transfer"',next=await agents.execute(user,'assistant',{message,previousRunId:first.runId});
 const action=next.actions.find(a=>a.type==='draft_payment');assert.ok(action);assert.equal(action.draft.reference,'Do not prepare another transfer');assert.equal(action.draft.billerId,'pub');assert.equal(action.draft.amount,'5.00');assert.equal(action.draft.fromAccountId,(await f.db.query("SELECT id::text FROM accounts WHERE number='1020001002'")).rows[0].id);
 await assert.rejects(agents.execute(user,'assistant',{message}),e=>e.status===400);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Completed funding checks support amount and deadline what-ifs without creating drafts or changing balances',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id::text,number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;let selection={name:'check_payment_funds',args:{}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)});
 const first=await agents.execute(user,'assistant',{message:'Can I pay SGD 10 from '+source.number+' to Harbour Supplies by the end of this month?'});assert.equal(first.paymentReadiness.complete,true);
 selection.args.reusePrevious=true;
 const amount=await agents.execute(user,'assistant',{message:'What if it is SGD 20 instead?',previousRunId:first.runId});assert.equal(amount.paymentReadiness.complete,true);assert.equal(amount.paymentReadiness.amountCents,2000);assert.equal(amount.paymentReadiness.source.id,source.id);assert.equal(amount.paymentReadiness.company,'Harbour Supplies');
 const date=await agents.execute(user,'assistant',{message:'What if I need to pay them tomorrow instead?',previousRunId:amount.runId});assert.equal(date.paymentReadiness.complete,true);assert.equal(date.paymentReadiness.deadline.date,'2026-11-29');assert.equal(date.paymentReadiness.amountCents,2000);
 assert.deepEqual(date.actions,[]);assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
 const stored=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[date.runId])).rows[0].context_json.lastFundingEnquiry;
 assert.deepEqual(Object.keys(stored).sort(),['amountCents','company','deadlineDate','flowMonth','requiresCompany','sourceAccountId']);
});

pg('Immediate funding questions and missing-source replies retain a fresh read-only scenario',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id::text,number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;let selection={name:'check_payment_funds',args:{}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)});
 const first=await agents.execute(user,'assistant',{message:'Can I afford SGD 10 from '+source.number+'?'});
 assert.equal(first.paymentReadiness?.complete,true);assert.equal(first.paymentReadiness.deadline.date,'2026-11-28');
 selection.args.reusePrevious=true;
 const changed=await agents.execute(user,'assistant',{message:'What about SGD 20 instead?',previousRunId:first.runId});
 assert.equal(changed.paymentReadiness.complete,true);assert.equal(changed.paymentReadiness.amountCents,2000);assert.equal(changed.paymentReadiness.source.id,source.id);
 selection.args={};
 const missing=await agents.execute(user,'assistant',{message:'Can I afford SGD 10?'});assert.equal(missing.paymentReadiness.complete,false);
 selection.args.reusePrevious=true;
 const filled=await agents.execute(user,'assistant',{message:source.number,previousRunId:missing.runId});
 assert.equal(filled.paymentReadiness.complete,true);assert.equal(filled.paymentReadiness.amountCents,1000);assert.equal(filled.paymentReadiness.source.id,source.id);
 assert.deepEqual(filled.actions,[]);assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Immediate affordability checks include schedules due later today without requiring a date phrase',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id::text,number,balance_cents FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const amount=Number(source.balance_cents)-500,at='2026-11-28T05:00:00Z';
 await f.db.query("INSERT INTO scheduled_payments(id,user_id,type,payload_json,amount_cents,frequency,status,next_run_at,scheduled_at,authorization_json) VALUES($1,$2,'bill',$3,$4,'once','active',$5,$5,'{}'::jsonb)",[randomUUID(),user.id,{fromId:source.id,billerId:'pub',reference:'DUE-TODAY',amountCents:amount},amount,at]);
 const agents=createAgents({db:f.db,now,model:planner(()=>({name:'check_payment_funds',args:{}}))});
 const result=await agents.execute(user,'assistant',{message:'Can I afford SGD 10 from '+source.number+'?'});
 assert.equal(result.paymentReadiness.status,'needs_funding');assert.equal(result.paymentReadiness.scheduledCount,1);assert.equal(result.paymentReadiness.shortageCents,500);
 assert.equal(result.fundingWarnings[0].shortageCents,500);assert.deepEqual(result.actions,[]);
 assert.equal((await f.db.query('SELECT balance_cents FROM accounts WHERE id=$1',[source.id])).rows[0].balance_cents,source.balance_cents);
});

pg('An invalid report or company-chart period can be completed by replying with a month',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let selection={name:'get_finance_report',args:{}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)});
 const first=await agents.execute(user,'assistant',{message:'Generate a finance report from date to date.'});assert.equal(first.clarification,true);
 const corrected=await agents.execute(user,'assistant',{message:'October',previousRunId:first.runId});assert.equal(corrected.financeReport.period.from,'2026-10-01');
 selection={name:'get_company_activity',args:{company:'Harbour Supplies'}};
 const chart=await agents.execute(user,'assistant',{message:'Show a chart for Harbour Supplies from date to date.'});assert.equal(chart.clarification,true);
 selection.args={};
 const fixed=await agents.execute(user,'assistant',{message:'October',previousRunId:chart.runId});assert.equal(fixed.companyDashboard.data.period.from,'2026-10-01');assert.equal(fixed.companyDashboard.data.company,'Harbour Supplies Pte. Ltd.');
});

pg('A direct date question retains the finance task through validated period clarification and a month reply',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let validated=0;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const steps=messages.filter(m=>m.role==='tool'),retry=messages.some(m=>m.content?.startsWith('Validate the unresolved reporting dates'));
  if(!steps.length&&!retry&&messages.at(-1).content.includes('from date to date'))return {content:'What start and end dates should I use for your finance report?',intent:{mode:'clarification',requiresResearch:false,requiredTools:[]}};
  if(!steps.length){if(retry)validated++;return call('get_finance_report');}
  const value=JSON.parse(steps.at(-1).content).data;
  return reply('get_finance_report',value.needsClarification?'Please provide the start and end dates for your finance report.':'Your finance report for the selected period is ready [E1].');
 })});
 const first=await agents.execute(user,'assistant',{message:'Generate a finance report from date to date.'});
 assert.equal(validated,1);assert.equal(first.clarification,true);assert.equal(first.narrativeWithheld,undefined,first.narrativeIssue);assert.match(first.reply,/provide the start and end dates/);
 const detail=await agents.detail(user,first.runId);assert.equal(detail.steps[0].result.clarificationType,'period');
 const second=await agents.execute(user,'assistant',{message:'October',previousRunId:first.runId});
 assert.equal(second.narrativeWithheld,undefined,second.narrativeIssue);assert.deepEqual(second.financeReport.period,{from:'2026-10-01',to:'2026-10-31',timeZone:'Asia/Singapore'});
});

pg('Bounded final interpretation cannot substitute account balances for an unfulfilled finance-report request',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let calls=0;
 const model=provider(async()=>++calls<=4?call('get_accounts'):reply('get_finance_report','Your finance report is ready [E1].'));
 const result=await createAgents({db:f.db,model,now}).execute(user,'assistant',{message:'Generate my downloadable finance report for October.'});
 assert.equal(calls,5);assert.equal(result.narrativeWithheld,true);assert.equal(result.financeReport,undefined);assert.deepEqual(result.actions,[]);
});

pg('Balance placeholder text is repaired using the retrieved evidence rather than shown to the customer',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,now,model:provider(async()=>{
  if(++calls===1)return call('get_accounts');
  if(calls===2)return reply('get_accounts','The opening balance was S$[opening balance] [E1].');
  return {content:'Your current balances are shown in the account details below [E1].'};
 })}).execute(user,'assistant',{message:'Show my current balances.'});
 assert.equal(calls,3);assert.equal(result.narrativeWithheld,undefined);assert.doesNotMatch(result.reply,/opening balance\]/);
});

pg('A wording repair cannot replace ambiguous amounts with empty currency choices',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,now,model:provider(async()=>{
  if(++calls===1)return call('prepare_payment_draft',{kind:'transfer',requestQuote:'Prepare a transfer of SGD 10 or 50 to 1020002001.'});
  if(calls===2)return reply('prepare_payment_draft','Please choose SGD ten or SGD fifty [E1].');
  if(calls===3)return {content:'Please clarify whether you intend to pay SGD or SGD . [E1]'};
  return {content:'Please specify the intended payment amount [E1].'};
 })}).execute(user,'assistant',{message:'Prepare a transfer of SGD 10 or 50 to 1020002001.'});
 assert.equal(calls,4);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(result.clarification,true);assert.equal(result.reply,'Please specify the intended payment amount [E1].');assert.deepEqual(result.actions,[]);
});

pg('Report-date exemptions cannot turn malformed currency amounts into an accepted balance',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 for(const malformed of ['Your balance is USD 1 November 2026 [E1].','Your balance is SGD November 2026 [E1].']){
  let calls=0;const model=provider(async()=>{
   if(++calls===1)return call('get_finance_report');
   if(calls===2)return reply('get_finance_report',malformed);
   return {content:'Your finance report for the selected period is ready [E1].'};
  });
  const result=await createAgents({db:f.db,now,model}).execute(user,'assistant',{message:'Generate a finance report from 1 November 2026 to 25 November 2026.'});
  assert.equal(calls,3);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(result.reply,'Your finance report for the selected period is ready [E1].');assert.equal(result.financeReport.period.from,'2026-11-01');assert.equal(result.financeReport.period.to,'2026-11-25');
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});


test('Literal receipt search terms cannot activate or rewrite previous reporting filters',()=>{
 const previous={tool:'search_transactions',arguments:{counterparty:'Harbour Supplies'},period:{from:'2026-10-01',to:'2026-10-31'}};
 for(const message of ['Find transactions containing "the same dates".','Find receipts with reference "same period".','Find receipts with description \u201cthe original dates\u201d.']){
  assert.equal(response.retainsPeriod(message,previous),false,message);
  const result=response.resolveEnquiry('search_transactions',{q:'same period'},message,previous,{now});
  assert.deepEqual(result.args,{q:'same period'});assert.equal(result.message,message);assert.equal(result.resumed,undefined);
 }
 const message='Find transactions containing "same period", keeping the same dates.';
 const mixed=response.resolveEnquiry('search_transactions',{q:'same period'},message,previous,{now});
 assert.equal(mixed.args.counterparty,'Harbour Supplies');assert.equal(mixed.args.q,'same period');assert.ok(mixed.message.includes('containing "same period"'));
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(mixed.message,{now}),previous.period);
 const changed=response.resolveEnquiry('search_transactions',{reusePrevious:true,q:'same period'},'Find receipts containing "same period" for November 2026.',previous,{now});
 assert.deepEqual(require('../banking/assistant-period').requestedPeriod(changed.message,{now}),{from:'2026-11-01',to:'2026-11-28'});
});

pg('A fresh literal receipt search includes matches beyond the previous company and dates',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),account=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 const wanted=randomUUID(),earlier=randomUUID();
 for(const [id,counterparty,date] of [[earlier,'Harbour Supplies','2026-10-12T04:00:00Z'],[wanted,'Other Company','2026-11-12T04:00:00Z']])await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','the same dates',-100,$3,'completed','LITERAL',$4,$4,$4,nextval('settlement_sequence'))",[id,account,counterparty,date]);
 let selection={name:'search_transactions',args:{company:'Harbour Supplies'}};
 const agents=createAgents({db:f.db,now,model:planner(()=>selection)}),first=await agents.execute(user,'assistant',{message:'Show my transactions with Harbour Supplies for October 2026.'});
 selection={name:'search_transactions',args:{q:'the same dates'}};
 const result=await agents.execute(user,'assistant',{message:'Start a fresh search across all my transactions containing "the same dates".',previousRunId:first.runId}),data=(await agents.detail(user,result.runId)).steps[0].result;
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(data.filters.counterparty,undefined);assert.deepEqual(new Set(data.transactions.map(row=>row.id)),new Set([wanted,earlier]));
});


test('Unquoted references cannot become period follow-ups or historical dates',()=>{
 const previous={tool:'search_transactions',arguments:{counterparty:'Harbour Supplies'},period:{from:'2026-10-01',to:'2026-10-31'}},period=require('../banking/assistant-period');
 for(const q of ['same period','original dates','October 2026','Budget [Q4].*'])for(const prefix of ['reference ','reference reads ','description is ','mentioning ','matching ']){
  const message='Start a fresh search for receipts '+prefix+q+'.',result=response.resolveEnquiry('search_transactions',{q},message,previous,{now});
  assert.equal(response.retainsPeriod(message,previous,{recordText:q}),false,message);assert.deepEqual(result.args,{q});assert.equal(result.resumed,undefined);assert.equal(result.message,message);assert.deepEqual(period.requestedPeriod(result.message,{now,recordText:q}),{});
 }
 const q='October 2026',message='Find receipts with reference '+q+' from 1 to 20 November 2026.';
 assert.deepEqual(period.requestedPeriod(message,{now,recordText:q}),{from:'2026-11-01',to:'2026-11-20'});
 const mixed=response.resolveEnquiry('search_transactions',{q:'same period'},'Find receipts with reference same period and keep the same dates.',previous,{now});
 assert.equal(mixed.args.counterparty,'Harbour Supplies');assert.ok(mixed.message.includes('reference same period'));assert.deepEqual(period.requestedPeriod(mixed.message,{now,recordText:'same period'}),previous.period);
 assert.deepEqual(period.requestedPeriod('Show receipts for October 2026.',{now,recordText:'October 2026'}),previous.period,'A date outside a record label remains an actual date even if the model mistakenly repeats it as q');
});

pg('Unquoted date-like reference searches keep matches beyond a previous company and period',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),account=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id,ids={};
 for(const reference of ['October 2026','same period']){ids[reference]=randomUUID();await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','Reference search receipt',-100,'Other Company','completed',$3,'2026-11-12T04:00:00Z','2026-11-12T04:00:00Z','2026-11-12T04:00:00Z',nextval('settlement_sequence'))",[ids[reference],account,reference]);}
 let selection={name:'search_transactions',args:{company:'Harbour Supplies'}};const agents=createAgents({db:f.db,now,model:planner(()=>selection)}),first=await agents.execute(user,'assistant',{message:'Show my transactions with Harbour Supplies for October 2026.'});
 for(const q of Object.keys(ids)){
  selection={name:'search_transactions',args:{q}};const result=await agents.execute(user,'assistant',{message:'Start a fresh search across all my receipts with reference '+q+'.',previousRunId:first.runId}),value=(await agents.detail(user,result.runId)).steps[0].result;
  assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(value.period,null);assert.equal(value.filters.counterparty,undefined);assert.deepEqual(value.transactions.map(t=>t.id),[ids[q]]);
 }
});


test('Period-shaped company names remain literal while actual date follow-ups retain their window',()=>{
 const period=require('../banking/assistant-period'),previous={tool:'get_company_activity',arguments:{company:'Harbour Supplies'},period:{from:'2026-10-01',to:'2026-10-31'}};
 for(const company of ['May Holdings Pte. Ltd.','First Quarter Shipping Pte. Ltd.','Same Period Logistics Ltd.']){
  const message='Show activity for '+company+'.',result=response.resolveEnquiry('get_company_activity',{company},message,previous,{now});
  assert.equal(result.resumed,undefined);assert.equal(result.message,message);assert.deepEqual(period.requestedPeriod(result.message,{now,company}),{});
  const kept=response.resolveEnquiry('get_company_activity',{company},message+' Keep the same dates.',previous,{now});assert.equal(kept.resumed,true);assert.ok(kept.message.includes(company));assert.deepEqual(period.requestedPeriod(kept.message,{now,company}),previous.period);
 }
 assert.deepEqual(period.requestedPeriod('Show activity for May 2026.',{now}),{from:'2026-05-01',to:'2026-05-31'});
 assert.deepEqual(period.requestedPeriod('Show activity for May\u00a0Holdings Pte. Ltd. during October 2026.',{now,company:'May Holdings Pte. Ltd.'}),previous.period,'Copied company whitespace must not make its month word into a reporting filter');
});

pg('Fresh exact-company receipt searches keep all dates even when the company name resembles a reporting window',async t=>{
 const testNow=()=>Date.parse('2026-12-01T04:00:00Z'),f=await fixture(t,{http:false,now:testNow}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id,ids={};
 for(const company of ['May Holdings Pte. Ltd.','Same Period Logistics Ltd.']){ids[company]=[];for(const at of ['2026-10-15T04:00:00Z','2026-11-15T04:00:00Z']){const id=randomUUID();ids[company].push(id);await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','Company-name search',-100,$3,'completed','ENTITY-DATES',$4,$4,$4,nextval('settlement_sequence'))",[id,source,company,at]);}}
 await f.db.query("UPDATE accounts SET balance_cents=balance_cents-400,created_at=LEAST(created_at,'2026-09-01T00:00:00Z'::timestamptz) WHERE id=$1",[source]);
 let selection={name:'get_finance_report',args:{}};const agents=createAgents({db:f.db,now:testNow,model:planner(()=>selection)}),first=await agents.execute(user,'assistant',{message:'Give me a finance report for October 2026.'});
 for(const company of Object.keys(ids)){
  selection={name:'search_transactions',args:{company}};const result=await agents.execute(user,'assistant',{message:'Start a fresh search for transactions with '+company+'.',previousRunId:first.runId}),data=(await agents.detail(user,result.runId)).steps[0].result;
  assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(data.period,null);assert.equal(data.filters.counterparty,company);assert.deepEqual(new Set(data.transactions.map(t=>t.id)),new Set(ids[company]));assert.ok(data.items.some(i=>i.title==='Transaction period'&&i.detail.includes('no date filter')));
 }
});


test('An explicit all-date receipt enquiry retains its unbounded scope for same-date follow-ups',()=>{
 const prior=response.enquiryFor('search_transactions',{period:null,actions:[{page:'activity',filters:{counterparty:'Unbounded Partner Ltd.',status:'completed',type:'outgoing'}}]});assert.equal(prior.period,null);
 for(const args of [{q:'invoice'},{q:'invoice',reusePrevious:true}]){
  const kept=response.resolveEnquiry('search_transactions',args,'Only invoice receipts, keeping the same dates.',prior,{now});assert.equal(kept.resumed,true);assert.equal(kept.args.counterparty,'Unbounded Partner Ltd.');assert.equal(kept.args.status,'completed');assert.equal(kept.args.type,'outgoing');assert.deepEqual(require('../banking/assistant-period').requestedPeriod(kept.message,{now}),{});
 }
 const changed=response.resolveEnquiry('search_transactions',{reusePrevious:true},'Use November 2026 instead.',prior,{now});assert.deepEqual(require('../banking/assistant-period').requestedPeriod(changed.message,{now}),{from:'2026-11-01',to:'2026-11-28'});
 assert.equal(response.retainsPeriod('Keep the same dates.',{tool:'search_transactions',arguments:{}}),false,'Unknown old context cannot be promoted to a verified all-date enquiry');
 assert.equal(response.retainsPeriod('Find receipts with reference "same dates".',prior),false);
});

pg('An all-date receipt follow-up preserves earlier months and only adopts a month when explicitly requested',async t=>{
 const testNow=()=>Date.parse('2026-12-01T04:00:00Z'),f=await fixture(t,{http:false,now:testNow}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id,ids=[];
 for(const at of ['2026-06-15T04:00:00Z','2026-11-15T04:00:00Z']){ids.push(randomUUID());await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','Invoice settlement',-100,'Unbounded Partner Ltd.','completed','UNBOUNDED',$3,$3,$3,nextval('settlement_sequence'))",[ids.at(-1),source,at]);}
 await f.db.query("UPDATE accounts SET balance_cents=balance_cents-200,created_at=LEAST(created_at,'2026-05-01T00:00:00Z'::timestamptz) WHERE id=$1",[source]);
 let selection={name:'search_transactions',args:{company:'Unbounded Partner Ltd.'}};const agents=createAgents({db:f.db,now:testNow,model:planner(()=>selection)}),first=await agents.execute(user,'assistant',{message:'Find all my transactions with Unbounded Partner Ltd.'});
 selection.args={q:'invoice'};const kept=await agents.execute(user,'assistant',{message:'Only invoice receipts, keeping the same dates.',previousRunId:first.runId}),search=(await agents.detail(user,kept.runId)).steps[0].result;
 assert.equal(kept.narrativeWithheld,undefined,kept.narrativeIssue);assert.equal(kept.clarification,undefined);assert.equal(search.period,null);assert.equal(search.filters.counterparty,'Unbounded Partner Ltd.');assert.deepEqual(new Set(search.transactions.map(row=>row.id)),new Set(ids));
 const context=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[kept.runId])).rows[0].context_json;assert.equal(context.lastReadEnquiry.period,null);assert.equal(context.pendingDateEnquiry,null);
 selection.args={reusePrevious:true};const dated=await agents.execute(user,'assistant',{message:'Now limit it to November 2026.',previousRunId:kept.runId}),month=(await agents.detail(user,dated.runId)).steps[0].result;assert.equal(month.period.from,'2026-11-01');assert.equal(month.period.to,'2026-11-30');assert.deepEqual(month.transactions.map(t=>t.id),[ids[1]]);
});


pg('Receipt keyword searches include inflections while quoted and reference searches stay literal across follow-ups',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id,ids=[];
 for(const at of ['2026-10-15T04:00:00Z','2026-11-15T04:00:00Z']){ids.push(randomUUID());await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Invoice settlement',100,'Keyword Partner Ltd.','completed','WORD-FORMS',$3,$3,$3,nextval('settlement_sequence'))",[ids.at(-1),source,at]);}
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 let selection={name:'search_transactions',args:{q:'invoices',company:'Keyword Partner Ltd'}};const agents=createAgents({db:f.db,now,model:planner(()=>selection)}),first=await agents.execute(user,'assistant',{message:'Show invoices with Keyword Partner Ltd across all available dates.'});const search=(await agents.detail(user,first.runId)).steps[0].result;
 assert.equal(first.narrativeWithheld,undefined,first.narrativeIssue);assert.equal(search.total,2);assert.equal(search.filters.textMatch,'words');assert.equal(search.filters.counterparty,'Keyword Partner Ltd.');assert.equal(search.actions[0].filters.counterparty,'Keyword Partner Ltd.');
 selection.args={reusePrevious:true};const dated=await agents.execute(user,'assistant',{message:'Only November 2026 instead.',previousRunId:first.runId}),month=(await agents.detail(user,dated.runId)).steps[0].result;assert.equal(month.total,1);assert.equal(month.transactions[0].id,ids[1]);assert.equal(month.filters.textMatch,'words');
 selection.args={reusePrevious:true};const unbounded=await agents.execute(user,'assistant',{message:'Use all recorded dates instead.',previousRunId:dated.runId}),all=(await agents.detail(user,unbounded.runId)).steps[0].result;assert.equal(all.period,null);assert.equal(all.total,2);assert.equal(all.filters.textMatch,'words');
 selection.args={q:'invoices',textMatch:'literal',company:'Keyword Partner Ltd.'};const exact=await agents.execute(user,'assistant',{message:'Show Keyword Partner Ltd. receipts for the word invoices exactly as entered, without word variations.'}),exactValue=(await agents.detail(user,exact.runId)).steps[0].result;assert.equal(exactValue.total,0);assert.equal(exactValue.filters.textMatch,'literal');
 for(const message of ['Find receipts containing invoices with Keyword Partner Ltd.','Find receipts with reference invoices for Keyword Partner Ltd.','Find receipts for Keyword Partner Ltd. with "invoices".','Find receipts with description: invoices for Keyword Partner Ltd.']){
  selection.args={q:'invoices',textMatch:'words',company:'Keyword Partner Ltd.'};const literal=await agents.execute(user,'assistant',{message}),value=(await agents.detail(user,literal.runId)).steps[0].result;assert.equal(value.total,0,message);assert.equal(value.filters.textMatch,'literal',message);
  selection.args={reusePrevious:true};const next=await agents.execute(user,'assistant',{message:'Now November 2026.',previousRunId:literal.runId}),kept=(await agents.detail(user,next.runId)).steps[0].result;assert.equal(kept.total,0);assert.equal(kept.filters.textMatch,'literal');
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Company choices retain receipt filters and dates without guessing a label or asking for dates again',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 for(const name of ['Twin Partner Ltd.','Twin Partner Ltd..'])await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Invoice settlement',100,$3,'completed','CHOICE','2026-11-15T04:00:00Z','2026-11-15T04:00:00Z','2026-11-15T04:00:00Z',nextval('settlement_sequence'))",[randomUUID(),source,name]);
 let selection={name:'search_transactions',args:{company:'Twin Partner Ltd',q:'invoices',status:'completed',type:'incoming'}};const agents=createAgents({db:f.db,now,model:provider(async messages=>messages.some(m=>m.role==='tool')?reply('search_transactions',JSON.parse(messages.findLast(m=>m.role==='tool').content).data.needsClarification?'Please choose the full recorded company name shown below [E1].':'The matching records are shown below [E1].'):call(selection.name,selection.args))});
 const first=await agents.execute(user,'assistant',{message:'Show completed incoming invoices with Twin Partner Ltd for November 2026.'}),choice=(await agents.detail(user,first.runId)).steps[0].result;assert.equal(first.clarification,true);assert.equal(first.narrativeWithheld,undefined,first.narrativeIssue);assert.equal(choice.total,undefined);assert.equal(choice.clarificationType,'company');assert.deepEqual(choice.companies,['Twin Partner Ltd.','Twin Partner Ltd..']);
 const context=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[first.runId])).rows[0].context_json;assert.equal(context.pendingDateEnquiry,null);assert.equal(context.lastReadEnquiry.selectionRequired,true);assert.equal(context.lastReadEnquiry.arguments.counterparty,'Twin Partner Ltd');
 for(const action of choice.actions){assert.equal(action.filters.from,'2026-11-01');assert.equal(action.filters.to,'2026-11-28');assert.equal(action.filters.status,'completed');assert.equal(action.filters.type,'incoming');}
 selection.args={company:'Twin Partner Ltd.',reusePrevious:true};const selected=await agents.execute(user,'assistant',{message:'Use Twin Partner Ltd.',previousRunId:first.runId}),value=(await agents.detail(user,selected.runId)).steps[0].result;
 assert.equal(selected.clarification,undefined);assert.equal(selected.narrativeWithheld,undefined,selected.narrativeIssue);assert.equal(value.total,1);assert.equal(value.period.from,'2026-11-01');assert.equal(value.period.to,'2026-11-28');assert.equal(value.filters.q,'invoices');assert.equal(value.filters.textMatch,'words');assert.equal(value.filters.status,'completed');assert.equal(value.filters.type,'incoming');assert.equal(value.transactions[0].counterparty,'Twin Partner Ltd.');
});


test('Explicit all-date searches clear prior dates without broadening quoted terms or unbounded finance reports',()=>{
 const period=require('../banking/assistant-period'),previous={tool:'search_transactions',arguments:{q:'invoice',textMatch:'words',counterparty:'Harbour Supplies'},period:{from:'2026-10-01',to:'2026-10-31'}};
 for(const phrase of ['all dates','all available dates','all the recorded dates','all-time','full transaction history','entire history']){
  const message='Show receipts across '+phrase+'.';assert.deepEqual(period.requestedPeriod(message,{now,allowUnbounded:true}),{unbounded:true});assert.throws(()=>period.requestedPeriod('Generate a finance report for '+phrase+'.',{now}),e=>e.status===400);
  const resumed=response.resolveEnquiry('search_transactions',{reusePrevious:true},message,previous,{now});assert.equal(resumed.args.counterparty,'Harbour Supplies');assert.deepEqual(period.requestedPeriod(resumed.message,{now,allowUnbounded:true}),{unbounded:true});assert.ok(!resumed.message.includes('2026-10-01'));
 }
 assert.deepEqual(period.requestedPeriod('Show all recorded dates in November 2026.',{now,allowUnbounded:true}),{from:'2026-11-01',to:'2026-11-28'});
 assert.deepEqual(period.requestedPeriod('Find receipts containing "all dates".',{now,recordText:'all dates',allowUnbounded:true}),{});
 assert.throws(()=>period.requestedPeriod('Show all dates from 31 February 2026 to 1 March 2026.',{now,allowUnbounded:true}),e=>e.status===400);
});


pg('A fresh receipt plan can correct a model-added company full stop once without reusing older dates',async t=>{
 const f=await fixture(t,{http:false,now}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Invoice settlement',100,'Named Partner Ltd.','completed','2026-11-15T04:00:00Z','2026-11-15T04:00:00Z','2026-11-15T04:00:00Z',nextval('settlement_sequence'))",[randomUUID(),source]);
 let fresh=false,attempts=0,alwaysWrong=false;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  if(messages.some(m=>m.role==='tool'))return reply('search_transactions');
  if(!fresh)return call('search_transactions',{company:'Named Partner Ltd.'});
  attempts++;return call('search_transactions',{company:attempts===1||alwaysWrong?'Named Partner Ltd.':'Named Partner Ltd',q:'invoices',textMatch:'literal'});
 })});
 const first=await agents.execute(user,'assistant',{message:'Show transactions with Named Partner Ltd. for November 2026.'});fresh=true;
 const result=await agents.execute(user,'assistant',{message:'Start a fresh receipt search for Named Partner Ltd: match invoices exactly as entered.',previousRunId:first.runId}),detail=await agents.detail(user,result.runId),value=detail.steps[0].result;
 assert.equal(attempts,2);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(detail.steps.length,1);assert.equal(value.period,null);assert.equal(value.total,0);assert.equal(value.filters.textMatch,'literal');assert.equal(value.filters.counterparty,'Named Partner Ltd.');
 attempts=0;alwaysWrong=true;await assert.rejects(agents.execute(user,'assistant',{message:'Start a fresh receipt search for Named Partner Ltd: match invoices exactly as entered.',previousRunId:first.runId}),e=>e.status===400&&e.code==='ASSISTANT_COMPANY_MISMATCH');assert.equal(attempts,2,'An invalid repeated plan remains bounded and cannot run the query');
});


test('Negated all-date instructions retain a bound period or ask for one instead of broadening history',()=>{
 const period=require('../banking/assistant-period'),previous={tool:'search_transactions',arguments:{q:'invoice',textMatch:'words'},period:{from:'2026-10-01',to:'2026-10-31'}};
 for(const message of ['Do not use all recorded dates; keep the same period.','Never search across all dates.','Avoid full transaction history.','Do not include all-time.']){
  assert.throws(()=>period.requestedPeriod(message,{now,allowUnbounded:true}),e=>e.code==='ASSISTANT_UNBOUNDED_NEGATED');
  const resolved=response.resolveEnquiry('search_transactions',{reusePrevious:true},message,previous,{now});assert.deepEqual(period.requestedPeriod(resolved.message,{now,allowUnbounded:true}),previous.period,message);assert.equal(resolved.args.q,'invoice');
 }
 assert.deepEqual(period.requestedPeriod('Not all dates, only November 2026.',{now,allowUnbounded:true}),{from:'2026-11-01',to:'2026-11-28'});
 assert.deepEqual(period.requestedPeriod('Find receipts containing "not all dates".',{now,allowUnbounded:true,recordText:'not all dates'}),{});
});


test('Punctuation variations in known company names stay separate from dates without changing literal references',()=>{
 const period=require('../banking/assistant-period'),company='May Holdings Pte. Ltd.';
 for(const name of ['May Holdings Pte. Ltd.','May Holdings Pte. Ltd','May Holdings Pte Ltd'])assert.deepEqual(period.requestedPeriod('Generate a finance report for '+name+' for November 2026.',{now,company}),{from:'2026-11-01',to:'2026-11-28'});
 assert.deepEqual(period.requestedPeriod('Generate a finance report for May 2026.',{now,company}),{from:'2026-05-01',to:'2026-05-31'});
 assert.deepEqual(period.requestedPeriod('Show receipts from 01.11.2026 to 19.11.2026.',{now,company:'...'}),{from:'2026-11-01',to:'2026-11-19'},'A punctuation-only company label cannot erase date separators');
 const helper=require.resolve('../banking/assistant-period'),script='const p=require('+JSON.stringify(helper)+');const input="May"+".".repeat(100)+" Other for November 2026";if(p.withoutRecordText(input,{company:"May"+".".repeat(100)+" Holdings"})!==input)process.exit(2);';require('node:child_process').execFileSync(process.execPath,['-e',script],{timeout:8000,stdio:'pipe'});
 const literal='Find receipts with reference May Holdings Pte Ltd';assert.equal(period.withoutRecordText(literal,{recordText:company}),literal,'Optional company punctuation must not turn a different literal reference into a match');
 assert.deepEqual(period.requestedPeriod('Show receipts with October 2026 Trading Pte Ltd for November 2026.',{now,company:'October 2026 Trading Pte. Ltd.'}),{from:'2026-11-01',to:'2026-11-28'});
});


test('Returning to current balances clears inherited report dates while preserving explicit historical requests',()=>{
 const period=require('../banking/assistant-period'),previous={tool:'get_finance_report',arguments:{},period:{from:'2026-10-01',to:'2026-10-31'}};
 for(const message of ['Show my current balance.','What funds are available right now?','How much is left in my accounts now?']){
  const current=response.resolveEnquiry('get_accounts',{reusePrevious:true,current:true},message,previous,{now});assert.deepEqual(period.requestedPeriod(current.message,{now}),{},message);assert.ok(!current.message.includes('2026-10-01'));
 }
 for(const args of [{reusePrevious:true},{reusePrevious:true,current:false}])assert.deepEqual(period.requestedPeriod(response.resolveEnquiry('get_accounts',args,'Show opening and closing balances.',previous,{now}).message,{now}),previous.period);
 assert.deepEqual(period.requestedPeriod(response.resolveEnquiry('get_accounts',{reusePrevious:true,current:true},'Show the balances for November 2026.',previous,{now}).message,{now}),{from:'2026-11-01',to:'2026-11-28'});
 assert.deepEqual(period.requestedPeriod(response.resolveEnquiry('get_accounts',{reusePrevious:true,current:true},'Keep the same period and show the closing balances.',previous,{now}).message,{now}),previous.period);
});

pg('A live balance follow-up returns current funds and a schedule funding check instead of the older closing-balance report',async t=>{
 const testNow=()=>Date.parse('2026-12-02T04:00:00Z'),f=await fixture(t,{http:false,now:testNow}),user=await actor(f.db);let selected='get_finance_report';
 const agents=createAgents({db:f.db,now:testNow,model:planner(()=>({name:selected,args:selected==='get_accounts'?{reusePrevious:true,current:true}:{}}))}),first=await agents.execute(user,'assistant',{message:'Generate a finance report for November 2026.'}),historical=(await agents.detail(user,first.runId)).steps[0].result;
 const added=Math.abs(historical.totals.balanceCents-historical.totals.closingBalanceCents)+1,source=historical.accounts[0].id;await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Later receipt',$3,'Current Balance Test Partner','completed',$4,$4,$4,nextval('settlement_sequence'))",[randomUUID(),source,added,new Date(testNow()).toISOString()]);await f.db.query('UPDATE accounts SET balance_cents=balance_cents+$2 WHERE id=$1',[source,added]);
 const baseline=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;selected='get_accounts';const result=await agents.execute(user,'assistant',{message:'What funds are available right now?',previousRunId:first.runId}),detail=await agents.detail(user,result.runId),value=detail.steps[0].result;
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(value.period,undefined);assert.ok(value.fundingCheck);assert.equal(value.fundingCheck.checkedAt,new Date(testNow()).toISOString());
 const current=baseline.filter(a=>value.accounts.some(owned=>owned.id===String(a.id))).reduce((sum,a)=>sum+Number(a.balance_cents),0);assert.equal(value.accounts.reduce((sum,a)=>sum+a.balanceCents,0),current);assert.notEqual(current,historical.totals.closingBalanceCents);
 const context=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[result.runId])).rows[0].context_json;assert.equal(context.lastReadEnquiry.tool,'get_accounts');assert.equal(context.lastReadEnquiry.period,undefined);assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,baseline);
});
