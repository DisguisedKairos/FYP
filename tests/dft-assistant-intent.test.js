'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const response=require('../banking/agents/response'),{createOpenAIModel}=require('../banking/agents/openai');
const {createAgents}=require('../banking/agents'),{fixture}=require('./dft-helpers');
const tools=['get_accounts','get_payment_sources','get_schedules','get_banking_context','get_application_help','discard_pending_draft','prepare_payment_draft','get_finance_report','search_transactions','get_company_activity','project_liquidity','check_payment_funds','analyze_news_insights','simulate_rule','investigate_transaction','get_related_payments','research_public_company'];
const answer=(mode,reply,requiredTools=[],requiresResearch=false)=>response.parse(JSON.stringify({mode,reply,requiredTools,requiresResearch}),tools);
const call=(name,args={})=>({role:'assistant',content:'',tool_calls:[{function:{name,arguments:args}}]});
const provider=chat=>({mode:'openai',model:'gpt-6-luna',inspect:async()=>({available:true}),chat});
const pg=(name,fn)=>test(name,{skip:!process.env.TEST_DATABASE_URL},fn);
const actor=async db=>(await db.query("SELECT * FROM users WHERE email='alex@greenlink.demo'")).rows[0];

pg('Public company follow-ups retain the verified research target and retrieve fresh sources',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),requests=[];
 const model={...provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The public company information is shown with its sources [E1].',['research_public_company'],true):call('research_public_company',{companyName:'DBS Group'})),research:async request=>{
  requests.push(request);return {status:'ready',kind:'company',title:request.title,checkedAt:request.checkedAt,parts:[{text:'DBS Group publishes information about its banking business.',annotations:[]}],sources:[{title:'DBS Group',url:'https://www.dbs.com/'}]};
 }};
 const agents=createAgents({db:f.db,model}),first=await agents.execute(user,'assistant',{message:'Research the public company profile of DBS Group.'});
 const next=await agents.execute(user,'assistant',{message:'What has been in the news about it recently?',previousRunId:first.runId});
 assert.equal(requests.length,2);assert.ok(requests.every(request=>request.query.includes('DBS Group')));assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);
 assert.deepEqual(next.steps.map(s=>s.tool),['research_public_company']);
 const other=(await f.db.query("SELECT * FROM users WHERE email='jamie@greenlink.demo'")).rows[0];
 await assert.rejects(agents.execute(other,'assistant',{message:'What about its latest news?',previousRunId:first.runId}),e=>e.status===404);
});

pg('A needless public-company clarification gets one context correction before returning to fresh research',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let corrected=false,researchCalls=0;
 const model={...provider(async messages=>{
  const followup=messages.find(m=>m.role==='user').content.includes('its news');
  if(messages.some(m=>m.role==='tool'))return answer('banking_evidence','The sourced public company information is shown below [E1].',['research_public_company'],true);
  if(followup&&!messages.some(m=>m.content?.startsWith('Check the supplied verified conversation context')))return answer('clarification','Which company do you mean?');
  if(followup)corrected=true;return call('research_public_company',{companyName:'DBS Group'});
 }),research:async request=>{researchCalls++;return {status:'ready',kind:'company',title:request.title,checkedAt:request.checkedAt,parts:[],sources:[{url:'https://www.dbs.com/',title:'DBS Group'}]};}};
 const agents=createAgents({db:f.db,model}),first=await agents.execute(user,'assistant',{message:'Research DBS Group.'});
 const result=await agents.execute(user,'assistant',{message:'What about its news?',previousRunId:first.runId});
 assert.equal(corrected,true);assert.equal(researchCalls,2);assert.equal(result.clarification,undefined);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
});

pg('Missing payment funding details can be completed in a read-only follow-up',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT id::text,number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];let followup=false;
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const model=provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence',followup?'The proposed payment funding check is shown below [E1].':'Please specify the source account for this funding check [E1].',['check_payment_funds']):call('check_payment_funds',followup?{reusePrevious:true}:{}));
 const agents=createAgents({db:f.db,model}),first=await agents.execute(user,'assistant',{message:'Will we have enough to pay SGD 1000 to Harbour Supplies by the end of this month?'});
 assert.equal(first.paymentReadiness.complete,false);followup=true;
 const next=await agents.execute(user,'assistant',{message:'Use account '+source.number+' as the source.',previousRunId:first.runId});
 assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);assert.equal(next.paymentReadiness.complete,true);assert.equal(next.paymentReadiness.source.id,source.id);
 assert.equal(next.paymentReadiness.amountCents,100000);assert.equal(next.paymentReadiness.company,'Harbour Supplies');assert.ok(next.paymentReadiness.deadline.date.endsWith('-30')||next.paymentReadiness.deadline.date.endsWith('-31')||next.paymentReadiness.deadline.date.endsWith('-28'));
 assert.deepEqual(next.actions,[]);assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('A month-only follow-up replaces the finance report period rather than retaining its prior month',async t=>{
 const now=()=>Date.parse('2026-11-28T04:00:00Z'),f=await fixture(t,{http:false,now}),user=await actor(f.db);let followup=false;
 const model=provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The requested finance report is ready [E1].',['get_finance_report']):call('get_finance_report',followup?{reusePrevious:true}:{}));
 const agents=createAgents({db:f.db,model,now}),first=await agents.execute(user,'assistant',{message:'Generate a finance report from 1 to 25 November 2026.'});followup=true;
 const next=await agents.execute(user,'assistant',{message:'What about October instead?',previousRunId:first.runId});
 assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);assert.equal(next.financeReport.period.from,'2026-10-01');assert.equal(next.financeReport.period.to,'2026-10-31');
});

pg('Chart pin requests reach the model unchanged while appended credentials never do',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const message='Pin this visualization as "Saved chart" and refresh it weekly.';
 const model=provider(async messages=>{
  calls++;
  if(calls===1)return call('get_company_activity');
  if(calls===2)return {role:'assistant',content:'Your chart is displayed below [E1].'};
  const prompt=messages.find(m=>m.role==='user').content;assert.ok([message,'Could you pin it?'].includes(prompt));
  if(!messages.some(m=>m.role==='tool'))return call('save_company_dashboard',{...(prompt===message?{title:'Saved chart'}:{}),requestQuote:prompt});
  return {role:'assistant',content:'Your dashboard is saved for reopening [E1].'};
 });
 const agents=createAgents({db:f.db,model});
 for(const text of ['My PIN is 1234.','Pin this chart; my PIN is 1234.','Please pin this visualization with OTP 123456.','Pin this chart is 1234.','The PIN this chart uses is 1234.',"PIN it's 1234.",'PIN it was 1234.','PIN this 1234.','Pin this chart with password VeryPrivate123!']){
  const result=await agents.execute(user,'assistant',{message:text});assert.equal(result.sensitiveInput,true);assert.equal(result.privacy.externalServices,false);
 }
 assert.equal(calls,0);assert.equal(Number((await f.db.query('SELECT count(*) FROM agent_runs')).rows[0].count),0);
 const chart=await agents.execute(user,'assistant',{message:'Show my transaction activity as a dashboard.'});
 const result=await agents.execute(user,'assistant',{message,previousRunId:chart.runId});
 assert.equal(result.sensitiveInput,undefined);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
 assert.equal(result.companyDashboard.savedView.title,'Saved chart');assert.equal(result.companyDashboard.savedView.refreshCadence,'weekly');assert.equal(calls,4);
 const pinned=await agents.execute(user,'assistant',{message:'Could you pin it?',previousRunId:result.runId});
 assert.equal(pinned.sensitiveInput,undefined);assert.equal(pinned.companyDashboard.savedView.id,result.companyDashboard.savedView.id);assert.equal(calls,6);
});

pg('An explanation-only save request cannot persist a dashboard even when the planner calls the save tool',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let explain=false;
 const model=provider(async messages=>{
  if(!messages.some(m=>m.role==='tool'))return explain?call('save_company_dashboard',{requestQuote:'save this chart'}):call('get_company_activity');
  return {content:'The requested chart is shown below [E1].'};
 }),agents=createAgents({db:f.db,model});
 const chart=await agents.execute(user,'assistant',{message:'Show my transaction activity as a chart.'});explain=true;
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 await assert.rejects(agents.execute(user,'assistant',{message:"Don't make changes, just show me how to save this chart.",previousRunId:chart.runId}),e=>e.status===400);
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM saved_dashboard_views')).rows[0].n,0);assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('App help recovers from private-tool metadata without retrieving private account facts',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,model:provider(async()=>{
  if(++calls===1)return answer('general_banking','I can explain the review workflow.',['get_accounts']);
  return answer('general_banking','Use the app controls to request a supported check; a human makes the independent decision.');
 })}).execute(user,'assistant',{message:'Only tell me how to request human review of a payment.'});
 assert.equal(calls,2);assert.equal(result.answerContext,'general_banking');assert.equal(result.narrativeWithheld,undefined);assert.deepEqual(result.steps,[]);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM agent_tool_calls')).rows[0].n,0);
});

pg('A mistaken scope decision for app help gets a bounded correction without performing an action',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,model:provider(async messages=>{
  if(++calls===1)return answer('outside_scope','That request is outside the banking app scope.');
  assert.match(messages.at(-1).content,/Recheck the actual task scope/);
  return answer('general_banking','Use Save to My dashboard on the displayed chart, or ask me to save it with your chosen title.');
 })}).execute(user,'assistant',{message:"Don't make changes, just show me how to save this chart."});
 assert.equal(calls,2);assert.equal(result.answerContext,'general_banking');assert.doesNotMatch(result.reply,/outside.*scope/i);assert.deepEqual(result.steps,[]);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM saved_dashboard_views')).rows[0].n,0);
});

pg('Scope correction keeps personal requests outside scope despite incidental banking words',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,model:provider(async()=>{calls++;return answer('outside_scope','That request is outside the scope of this banking app.');})}).execute(user,'assistant',{message:'What food should I eat while checking my bank balance?'});
 assert.equal(calls,2);assert.equal(result.reply,'That request is outside the scope of this banking app. What banking task can I help you with?');assert.deepEqual(result.steps,[]);
});

pg('A conceptual follow-up can recover its scope using conversation context without banking keywords',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const agents=createAgents({db:f.db,model:provider(async()=>{
  calls++;
  if(calls===2)return answer('outside_scope','That request is outside scope.');
  return answer('general_banking','Available funds are money the business can currently use after applicable restrictions.');
 })});
 const first=await agents.execute(user,'assistant',{message:'Explain available funds.'});
 const next=await agents.execute(user,'assistant',{message:'Could you go over that again?',previousRunId:first.runId});
 assert.equal(calls,3);assert.equal(next.answerContext,'general_banking');assert.doesNotMatch(next.reply,/outside.*scope/i);assert.deepEqual(next.steps,[]);
});

pg('An explicit future date retains a scheduled review form when the planner selects an immediate transfer',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];let calls=0;
 const message='Prepare a one-off transfer of SGD 5 from '+source.number+' to 1020002001 tomorrow at 9am.';
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const model=provider(async()=>++calls===1?call('get_payment_sources'):calls===2?call('prepare_payment_draft',{kind:'transfer',requestQuote:message}):{role:'assistant',content:'Your one-off transfer form is ready for review and authorization [E2].'});
 const result=await createAgents({db:f.db,model}).execute(user,'assistant',{message});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);const action=result.actions.find(a=>a.type==='draft_schedule');assert.ok(action);
 assert.equal(action.draft.frequency,'once');assert.equal(action.draft.amount,'5.00');assert.equal(action.draft.toAccountNumber,'1020002001');
 assert.equal(new Date(Date.parse(action.draft.scheduledAt)+8*3600000).toISOString().slice(11,16),'09:00');
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);assert.equal(Number((await f.db.query('SELECT count(*) FROM scheduled_payments')).rows[0].count),0);
});

test('Semantic responses validate routing metadata without granting tools or accepting malformed output',()=>{
 const format=response.format(tools);assert.equal(format.strict,true);assert.equal(format.schema.additionalProperties,false);
 const base={mode:'banking_evidence',reply:'Review the owned records [E1].',requiredTools:['get_accounts'],requiresResearch:false};
 for(const value of [{...base,mode:'admin'},{...base,requiredTools:[]},{...base,requiredTools:['execute_payment']},{...base,requiredTools:['get_accounts','get_accounts']},{...base,mode:'general_banking'},{...base,mode:'clarification'},{...base,requiresResearch:'false'},{...base,permission:'admin'},{...base,reply:''},null,[]])assert.throws(()=>response.parse(JSON.stringify(value),tools),e=>e.status===503);
 assert.throws(()=>response.parse('not JSON',tools),e=>e.status===503);
 assert.equal(answer('general_banking','Available cash helps a business meet its obligations.').intent.mode,'general_banking');
});

test('Reply schemas reflect retrieved private and public evidence without offering contradictory modes',()=>{
 const privateFormat=response.format(tools,{evidenceTools:['get_accounts']});
 assert.deepEqual(privateFormat.schema.properties.mode.enum,['banking_evidence']);assert.equal(privateFormat.schema.properties.requiredTools.minItems,1);
 const publicFormat=response.format(tools,{evidenceTools:['get_banking_context']});
 assert.deepEqual(publicFormat.schema.properties.mode.enum,['banking_evidence','general_banking']);assert.equal(publicFormat.schema.properties.requiredTools.minItems,1);
 assert.ok(response.format(tools).schema.properties.mode.enum.includes('clarification'));
});

test('Application instructions support general help without standing in for current public research or private facts',()=>{
 const intent=answer('general_banking','Use Save to My dashboard on the chart [E1].',['get_application_help']).intent;
 const results=[{tool:'get_application_help',value:{text:'Verified application controls.'}}];
 assert.equal(response.issue(intent,results),null);
 assert.match(response.issue({...intent,requiresResearch:true},results),/current public sources/);
 assert.match(response.issue({...intent,requiredTools:['get_accounts']},results),/get_accounts/);
 assert.deepEqual(response.format(tools,{evidenceTools:['get_application_help']}).schema.properties.mode.enum,['general_banking']);
 assert.deepEqual(response.format(tools,{evidenceTools:['get_application_help','get_accounts']}).schema.properties.mode.enum,['banking_evidence']);
});

pg('An app-help answer with contradictory evidence metadata gets one correction without executing an action',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const agents=createAgents({db:f.db,model:provider(async()=>{
  if(++calls===1)return answer('banking_evidence','Use Save to My dashboard to keep the chart.');
  return answer('general_banking','Use Save to My dashboard to keep the chart, then reopen it from My dashboard. Nothing has been saved.');
 })});
 const result=await agents.execute(user,'assistant',{message:"Don't make changes, just show me how to save this chart."});
 assert.equal(calls,2);assert.equal(result.narrativeWithheld,undefined);assert.match(result.reply,/Save to My dashboard/);assert.deepEqual(result.steps,[]);assert.deepEqual(result.actions,[]);
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM saved_dashboard_views')).rows[0].n,0);
});

pg('Application help remains role-specific, read-only and available during wording repair and follow-ups',async t=>{
 const f=await fixture(t,{http:false}),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 for(const email of ['alex@greenlink.demo','jamie@greenlink.demo']){
  const user=(await f.db.query('SELECT * FROM users WHERE email=$1',[email])).rows[0];let repaired=0;
  const model={...provider(async(messages,available)=>{
   const evidence=messages.find(m=>m.role==='tool');
   if(!evidence)return call('get_application_help');
   const data=JSON.parse(evidence.content).data;
   assert.match(data.text,/Save to My dashboard/);
   assert.match(data.text,/Rename account/);assert.match(data.text,/Download CSV and Download PDF/);assert.match(data.text,/AI audit log is available only to bank administrators/);
   if(user.role==='admin')assert.match(data.text,/Run AI scan/);else assert.match(data.text,/Customers do not have a Fraud monitoring page/);
   if(!available.length){repaired++;return {content:'Use Save to My dashboard on the chart, then reopen it from My dashboard. Nothing has been saved by this explanation [E1].'};}
   return answer('general_banking','Save the chart in 2 steps [E1].',['get_application_help']);
  }),research:async()=>{throw Error('Application help must not require web research.');}};
  const agents=createAgents({db:f.db,model}),first=await agents.execute(user,'assistant',{message:'How do I save a chart? Only explain.'});
  const next=await agents.execute(user,'assistant',{message:'And how do I reopen it?',previousRunId:first.runId});
  for(const result of [first,next]){assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.deepEqual(result.actions,[]);assert.deepEqual(result.steps.map(s=>s.tool),['get_application_help']);assert.match(result.reply,/Save to My dashboard/);}
  assert.equal(repaired,2);
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM saved_dashboard_views')).rows[0].n,0);
});

pg('A completed draft remains a banking answer instead of being rejected as a new clarification',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const model=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async(url,options)=>{
  if(String(url).includes('/models/'))return new Response(JSON.stringify({id:'gpt-6-luna'}));
  const body=JSON.parse(options.body);calls++;
  const fn=calls===1?'get_accounts':'prepare_payment_draft';
  const mode=body.text.format.schema.properties.mode.enum.includes('clarification')?'clarification':'banking_evidence';
  return new Response(JSON.stringify({id:'resp_draft_'+calls,status:'completed',model:'gpt-6-luna',output:calls<3?[{type:'function_call',call_id:'call_'+calls,name:fn,arguments:JSON.stringify(calls===1?{}:{kind:'transfer'})}]:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({mode,requiresResearch:false,requiredTools:['get_accounts','prepare_payment_draft'],reply:'The draft is ready for your review and separate authorization [E2].'})}]}]}));
 }});
 const owned=(await f.db.query('SELECT number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const result=await createAgents({db:f.db,model}).execute(user,'assistant',{message:'Prepare a transfer of SGD 10.00 from '+owned.number+' to 1099001002.'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(result.clarification,undefined);
 assert.equal(calls,3);assert.ok(result.actions.some(a=>a.type==='draft_transfer'));assert.equal(result.aiAudit.intent.mode,'banking_evidence');
});

test('Wording corrections accept only bounded model paragraphs and cannot redefine intent or tool permissions',()=>{
 const schema=response.narrativeFormat();assert.equal(schema.strict,true);assert.deepEqual(schema.schema.required,['reply']);
 const citedPattern=new RegExp(response.narrativeFormat({requireCitations:true}).schema.properties.reply.pattern);
 assert.equal(citedPattern.test('Use the verified app controls.'),false);
 assert.equal(citedPattern.test('Use the verified app controls [E1].'),true);
 assert.equal(citedPattern.test('Use the verified app controls [E2].\n\nNothing has been saved.'),true);
 const reply='Inspect the owned records [E1].';
 assert.deepEqual(response.parseNarrative(JSON.stringify({reply})),{content:reply});
 const pattern=new RegExp(schema.schema.properties.reply.pattern);
 for(const text of [reply,'Review the selected period [E1][E2].','Your requested report is ready.\n\nDownload CSV or PDF [E12].'])assert.ok(pattern.test(text));
 for(const text of ['Your balance is SGD 999 [E1].','The report starts 2026-11-01 [E1].','Use account 1099100101 [E1].','A score of 10/100 was recorded [E1].']){
  assert.equal(pattern.test(text),false);
  assert.throws(()=>response.parseNarrative(JSON.stringify({reply:text})),e=>e.status===503);
 }
 for(const value of [{reply,mode:'general_banking'},{reply,requiredTools:['execute_payment']},{reply,requiresResearch:false},{reply:''},{reply:5},{reply:'x'.repeat(3001)},{replies:[reply]},[],null])assert.throws(()=>response.parseNarrative(JSON.stringify(value)),e=>e.status===503);
 assert.throws(()=>response.parseNarrative('not JSON'),e=>e.status===503);
 for(const text of ['The balance is one million [E1].','The report is shown below [E1]. }','The report is shown below [E1]. `analysis`']){
  const parsed=response.parseNarrative(JSON.stringify({reply:text}));
  assert.ok(require('../banking/agents/evidence').narrativeIssue(parsed.content,null,{evidence:[{id:'E1'}],requireCitations:true}));
 }
});

pg('Wording-only corrections preserve the original enquiry intent without requiring new tool selection',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const model=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async(url,options)=>{
  if(String(url).includes('/models/'))return new Response(JSON.stringify({id:'gpt-6-luna'}));
  const body=JSON.parse(options.body);calls++;
  const text=JSON.stringify(body.text.format.name==='banking_assistant_narrative'?{reply:calls===3?'Your balance is SGD 999 [E1].':'The funds in your owned accounts are shown below [E1].'}:{mode:'banking_evidence',requiresResearch:false,requiredTools:calls===2?['get_accounts']:[],reply:calls===2?'There is one account in the retrieved records [E1].':'The funds in your owned accounts are shown below [E1].'});
  return new Response(JSON.stringify({id:'resp_rewrite_'+calls,status:'completed',model:'gpt-6-luna',output:calls===1?[{type:'function_call',call_id:'call_accounts',name:'get_accounts',arguments:'{}'}]:[{type:'message',role:'assistant',content:[{type:'output_text',text}]}]}));
 }});
 const result=await createAgents({db:f.db,model}).execute(user,'assistant',{message:'How much have I got available right now?'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
 assert.equal(calls,4);assert.deepEqual(result.aiAudit.intent.requiredTools,['get_accounts']);
 assert.equal(result.aiAudit.intent.mode,'banking_evidence');assert.deepEqual(result.steps.map(s=>s.tool),['get_accounts']);
 assert.ok(result.items.some(i=>typeof i.amountCents==='number'));assert.doesNotMatch(result.reply,/one account/);
 assert.equal(result.reply,'The funds in your owned accounts are shown below [E1].');
});

pg('Wording correction never bypasses financial safeguards when every model paragraph fails',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const candidates=['There is one account in the retrieved records [E1].','We have executed the payment [E1].','These transactions are definitely safe [E1].'];
 const result=await createAgents({db:f.db,model:provider(async()=>{
  if(++calls===1)return call('get_accounts');
  if(calls===2)return answer('banking_evidence',candidates[0],['get_accounts']);
  return {content:candidates[calls-2]};
 })}).execute(user,'assistant',{message:'How much have I got available right now?'});
 assert.equal(result.narrativeWithheld,true);assert.ok(result.items.some(i=>typeof i.amountCents==='number'));
 assert.doesNotMatch(result.reply,/definitely safe|executed|one account/);assert.equal(result.aiAudit.intent.mode,'banking_evidence');
});

test('Semantic task checks require every interpreted tool and current sources; explanations do not need private projections',()=>{
 const intent=answer('banking_evidence','Review the evidence.',['get_accounts','get_schedules']).intent;
 assert.match(response.issue(intent,[{tool:'get_accounts'}]),/get_schedules/);
 assert.equal(response.issue(intent,[{tool:'get_accounts'},{tool:'get_schedules'}]),null);
 assert.match(response.issue(answer('general_banking','Current requirements need sources.',[],true).intent,[]),/current public sources/);
 assert.match(response.issue(answer('general_banking','General banking background.').intent,[{tool:'get_accounts'}]),/private records/);
 const {relevanceIssue}=require('../banking/agents/evidence');
 assert.equal(relevanceIssue('Outline the cash flow implications of current industry news.',[{tool:'get_banking_context'}],answer('general_banking','Public background.',['get_banking_context'],true).intent),null);
 assert.match(relevanceIssue('How much is there and what is due?',[{tool:'get_accounts'}],intent),/get_schedules/);
 assert.deepEqual(response.readContext(['get_finance_report','prepare_payment_draft','get_finance_report','flag_transaction_for_review','get_banking_context']),['get_finance_report']);
 assert.deepEqual(response.readContext({tool:'get_accounts'}),[]);
 assert.deepEqual(response.readContext(['search_transactions','get_company_activity','assess_counterparty_risk','project_liquidity']),[]);
});

test('A model interpretation cannot substitute a default period or summary for the requested presentation output',()=>{
 const {relevanceIssue}=require('../banking/agents/evidence');
 const interpreted=names=>answer('banking_evidence','Review the records below.',names).intent;
 const accounts={tool:'get_accounts',value:{fundingCheck:{available:true,days:30,occurrenceCount:0,warnings:[]}}};
 assert.match(relevanceIssue('Can I cover my scheduled payments over the next 7 days?',[accounts],interpreted(['get_accounts'])),/7|period|horizon/);
 assert.match(relevanceIssue('Can I cover my scheduled payments over the next 7 days?',[{...accounts,value:{fundingCheck:{...accounts.value.fundingCheck,days:7}}}],interpreted(['get_accounts'])),/project_liquidity/,'the balance read never answers coverage, even for the same horizon');
 assert.equal(relevanceIssue('Can I cover my scheduled payments over the next 7 days?',[{tool:'project_liquidity',value:{fundingCheck:{...accounts.value.fundingCheck,days:7}}}],interpreted(['project_liquidity'])),null);
 assert.match(relevanceIssue('Generate a downloadable finance report from 2026-11-01 to 2026-11-25.',[accounts],interpreted(['get_accounts'])),/finance report/);
 const grouped={tool:'get_company_activity',value:{status:'ready'}};
 assert.match(relevanceIssue('Show my recent transactions.',[grouped],{mode:'banking_evidence',requiresResearch:false,requiredTools:['get_company_activity']}),/receipt|search_transactions/);
 assert.match(relevanceIssue('Show a dashboard of my transactions.',[{tool:'search_transactions',value:{}}],interpreted(['search_transactions'])),/dashboard|chart/);
 assert.match(relevanceIssue('Give me a bar graph comparing money in and money out over the past three months.',[{tool:'get_finance_report',value:{}}],interpreted(['get_finance_report'])),/dashboard|chart/);
 assert.equal(relevanceIssue('Keep my transaction graph for later.',[{tool:'save_company_dashboard',value:{saved:true}}],{mode:'banking_evidence',requiresResearch:false,requiredTools:['save_company_dashboard']}),null);
 assert.equal(relevanceIssue('Show my current balances and explain the general liquidity context.',[accounts],interpreted(['get_accounts'])),null);
 assert.equal(relevanceIssue('What is a downloadable finance report?',[],answer('general_banking','A finance report summarizes recorded activity.').intent),null);
 assert.equal(relevanceIssue('Save my transaction dashboard.',[{tool:'save_company_dashboard',value:{saved:true}}],{mode:'banking_evidence',requiresResearch:false,requiredTools:['save_company_dashboard']}),null);
 assert.equal(relevanceIssue('Show my saved transaction dashboards.',[{tool:'list_saved_dashboards',value:{views:[]}}],{mode:'banking_evidence',requiresResearch:false,requiredTools:['list_saved_dashboards']}),null);
});

pg('A presentation liquidity answer displays its checked period and schedule count even when nothing is due',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The checked schedule scenario is shown below [E1].',['project_liquidity']):call('project_liquidity',{days:7}))});
 const result=await agents.execute(user,'assistant',{message:'Can I cover my scheduled payments over the next 7 days?'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
 assert.ok(result.items.some(item=>item.title==='Scheduled-payment projection period'&&item.value==='7 days'));
 assert.ok(result.items.some(item=>item.title==='Scheduled occurrences included'&&item.value==='0'));
 assert.ok(result.items.some(item=>item.subtitle==='Scheduled-payment projection'&&typeof item.amountCents==='number'));
});

pg('A scheduled-payment coverage question answered from the balance read is sent back for the projection',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const seen=[];
 const agents=createAgents({db:f.db,model:provider(async messages=>{
  const last=messages[messages.length-1];
  if(last.role==='user'&&/project_liquidity/.test(last.content))return call('project_liquidity',{days:30});
  if(messages.some(m=>m.role==='tool'&&m.tool_name==='project_liquidity'))return answer('banking_evidence','Current balances cover the scheduled payments in the requested period, with no shortfall projected [E1] [E2].',['get_accounts','project_liquidity']);
  if(messages.some(m=>m.role==='tool')){seen.push('answered from balances');return answer('banking_evidence','I can’t confirm coverage from the supplied facts [E1].',['get_accounts']);}
  return call('get_accounts');
 })});
 const result=await agents.execute(user,'assistant',{message:'Can I cover my scheduled payments over the next 30 days?'});
 assert.deepEqual(seen,['answered from balances'],'the balance-only answer is rejected once');
 assert.deepEqual(result.steps.map(s=>s.tool),['get_accounts','project_liquidity']);
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
 assert.match(result.reply,/no shortfall/);
 assert.ok(result.items.some(item=>item.title==='Scheduled-payment projection period'&&item.value==='30 days'));
});

pg('A coverage answer that never retrieves the projection withholds its narrative but still shows its checked period and schedules',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT id::text FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 await f.db.query("INSERT INTO scheduled_payments(id,user_id,type,payload_json,amount_cents,frequency,status,next_run_at,scheduled_at,authorization_json) VALUES($1,$2,'bill',$3,10000,'monthly','active',now()+interval '23 days',now()+interval '23 days','{}'::jsonb)",[require('node:crypto').randomUUID(),user.id,{fromId:source.id,billerId:'pub',reference:'COVERAGE',amountCents:10000}]);
 const expected=(await require('../banking/agents/reports').liquidity(f.db,user)).fundingCheck.occurrenceCount;
 assert.ok(expected>=1);
 const reading=reply=>createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence',reply,['get_accounts']):call('get_accounts'))});
 const result=await reading('The funding check indicates available funds should cover active scheduled payments for the selected period [E1].').execute(user,'assistant',{message:'Can I cover my scheduled payments over the next 30 days?'});
 assert.equal(result.narrativeWithheld,true,'a balance-only coverage narrative is not presented as the answer');
 assert.match(result.narrativeIssue,/project_liquidity/);
 assert.deepEqual(result.steps.map(s=>s.tool),['get_accounts']);
 assert.ok(result.items.some(item=>item.title==='Scheduled-payment projection period'&&item.value==='30 days'));
 assert.ok(result.items.some(item=>item.title==='Scheduled occurrences included'&&item.value===String(expected)));
 assert.ok(result.items.some(item=>typeof item.amountCents==='number'),'current balances remain');
 const balances=await reading('Your current balances are shown below [E1].').execute(user,'assistant',{message:'What are my current balances?'});
 assert.ok(!balances.items.some(item=>item.title==='Scheduled-payment projection period'),'plain balance enquiries are unchanged');
});

pg('A forward scheduled-payment window reads current balances instead of asking for a report period',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 for(const [message,days] of [['Can I cover my scheduled payments over the next 30 days?',30],['Do I have enough funds for my scheduled payments over the next 2 weeks?',14],['Can I cover my scheduled payments next month?',30]]){
  let calls=0;
  const agents=createAgents({db:f.db,model:provider(async()=>{
   calls++;
   if(calls===1)return call('get_accounts');
   if(calls===2)return call('project_liquidity',{days});
   return answer('banking_evidence','Current balances and the scheduled-payment scenario are shown below [E1] [E2].',['get_accounts','project_liquidity']);
  })});
  const result=await agents.execute(user,'assistant',{message});
  assert.notEqual(result.title,'Assistant help and clarification',message);assert.equal(result.clarification,undefined,message);
  assert.ok(!result.items.some(item=>item.title==='Please clarify the report period'),message);
  assert.ok(result.items.some(item=>item.title==='Scheduled-payment projection period'&&item.value===days+' days'),message);
 }
 assert.equal(await require('../banking/agents/account-history').balances(null,user,'Can I cover my scheduled payments over the next 30 days?'),null);
 const historical=await require('../banking/agents/account-history').balances(f.db,user,'What were my balances over the last 30 days?');
 assert.ok(historical.period.from,'past rolling windows keep their historical balance period');
});

pg('Staff presentation replies expose recorded scores, comparison counts and rule-preview coverage in fact cards',async t=>{
 const f=await fixture(t,{http:false}),user=(await f.db.query("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1")).rows[0];
 const id=(await f.db.query('SELECT id FROM transactions WHERE amount_cents<0 ORDER BY requested_at DESC LIMIT 1')).rows[0].id;
 for(const [name,args,message,reply,titles] of [
  ['investigate_transaction',{transactionId:id},'Investigate transaction '+id+' and explain its recorded risk reasons.','The recorded receipt and available assessment details are shown below [E1].',['Recorded model risk score','Recorded combined risk score','Earlier completed outgoing payments']],
  ['get_related_payments',{transactionId:id},'Compare earlier completed payments related to transaction '+id+'.','The earlier completed payments on the same source account are shown below [E1].',['Earlier completed payments shown']],
  ['simulate_rule',{ruleId:'high_value',threshold:9500,days:30},'Preview the high_value fraud rule at SGD 9,500 over the last 30 days without changing the live rule.','There are no eligible assessments in the inspected period, so the preview has insufficient coverage [E1].',['Rule preview period','Eligible assessments','Skipped assessments','Historical decisions changed','Proposed rule threshold']],
 ]){
  const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence',reply,[name]):call(name,args))});
  const result=await agents.execute(user,'assistant',{message});assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
  for(const title of titles)assert.ok(result.items.some(item=>item.title===title),'Missing '+title);
 }
});

pg('An investigation follow-up reuses the verified transaction selection and rejects a silent target switch',async t=>{
 const f=await fixture(t,{http:false}),user=(await f.db.query("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1")).rows[0];
 const ids=(await f.db.query('SELECT id FROM transactions WHERE amount_cents<0 ORDER BY requested_at DESC LIMIT 2')).rows.map(r=>r.id);assert.equal(ids.length,2);
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;let target=ids[0],followup=false,contextSeen=false;
 const model=provider(async messages=>{
  if(messages.some(m=>m.role==='tool'))return answer('banking_evidence','The retrieved payment evidence is shown below [E1].',[followup?'get_related_payments':'investigate_transaction']);
  if(followup)contextSeen=messages.some(m=>m.role==='assistant'&&m.content.includes('Previous verified transaction selection')&&m.content.includes(ids[0]));
  return call(followup?'get_related_payments':'investigate_transaction',{transactionId:target});
 });
 const agents=createAgents({db:f.db,model}),first=await agents.execute(user,'assistant',{message:'Take a closer look at '+ids[0]+' and explain its risk signals.'});
 followup=true;
 const second=await agents.execute(user,'assistant',{message:'How does it compare with earlier completed payments to that recipient?',previousRunId:first.runId});
 assert.equal(contextSeen,true);assert.equal(second.narrativeWithheld,undefined,second.narrativeIssue);
 const detail=await agents.detail(user,second.runId);assert.equal(detail.steps[0].arguments.transactionId,ids[0]);
 target=ids[1];await assert.rejects(agents.execute(user,'assistant',{message:'Compare it with the earlier payments again.',previousRunId:second.runId}),e=>e.status===400&&/previously selected transaction/.test(e.message));
 const switched=await agents.execute(user,'assistant',{message:'Now compare the earlier payments for '+ids[1]+'.',previousRunId:second.runId});
 assert.equal((await agents.detail(user,switched.runId)).steps[0].arguments.transactionId,ids[1]);
 const unrelated=await createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','Your current owned balances are shown below [E1].',['get_accounts']):call('get_accounts'))}).execute(user,'assistant',{message:'Show my current balances.',previousRunId:second.runId});
 assert.equal((await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[unrelated.runId])).rows[0].context_json.lastTransactionEnquiry,null);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Same-recipient comparisons filter before limiting history and never merge another recipient with the same label',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),target=(await f.db.query('SELECT t.* FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 AND t.amount_cents<0 ORDER BY t.requested_at DESC LIMIT 1',[user.id])).rows[0];
 const recipient='recipient-binding-test';await f.db.query('UPDATE transactions SET payee=$2 WHERE id=$1',[target.id,recipient]);
 const ids=[];let net=0;
 for(let i=0;i<28;i++){
  const id=require('node:crypto').randomUUID(),matches=i<2,stamp=new Date(Date.parse(target.requested_at)-(matches?100000:10000)-i*100).toISOString();if(matches)ids.push(id);
  await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,payee,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','Recipient comparison boundary',-100,$3,$4,'completed',$5,$5,$5,nextval('settlement_sequence'))",[id,target.account_id,i===0||i===2?target.counterparty:matches?'Alternate recorded label':'Other recipient',matches?recipient:'other-recipient-'+i,stamp]);net-=100;
 }
 await f.db.query('UPDATE accounts SET balance_cents=balance_cents+$2 WHERE id=$1',[target.account_id,net]);const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 let args={transactionId:target.id,sameRecipient:true};const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The requested earlier payment records are shown below [E1].',['get_related_payments']):call('get_related_payments',args))});
 const first=await agents.execute(user,'assistant',{message:'Show earlier payments to the same recipient as '+target.id+'.'});assert.equal(first.narrativeWithheld,undefined,first.narrativeIssue);
 const selected=(await agents.detail(user,first.runId)).steps[0].result;assert.deepEqual(selected.payments.map(p=>p.id).sort(),ids.sort());assert.equal(selected.scope,'same_recipient');assert.equal(selected.recipientMatch,'recorded_identifier');assert.ok(first.items.some(i=>i.title==='Earlier completed payments shown'&&i.detail.includes('same recorded recipient')));
 args={transactionId:target.id};const repeat=await agents.execute(user,'assistant',{message:'Show that comparison again.',previousRunId:first.runId});assert.deepEqual((await agents.detail(user,repeat.runId)).steps[0].result.payments.map(p=>p.id).sort(),ids);
 args.sameRecipient=false;const all=await agents.execute(user,'assistant',{message:'Include all recipients on that source account.',previousRunId:repeat.runId});const whole=(await agents.detail(user,all.runId)).steps[0].result;assert.equal(whole.scope,'source_account');assert.equal(whole.payments.length,20);assert.ok(whole.payments.some(p=>p.counterparty!==target.counterparty));
 await f.db.query('UPDATE transactions SET payee=NULL WHERE id=$1',[target.id]);args.sameRecipient=true;const named=await agents.execute(user,'assistant',{message:'Compare earlier payments to the same recorded company as '+target.id+'.'});const fallback=(await agents.detail(user,named.runId)).steps[0].result;assert.equal(fallback.recipientMatch,'recorded_name');assert.ok(fallback.payments.every(p=>p.counterparty.trim().toLowerCase()===target.counterparty.trim().toLowerCase()));assert.match(fallback.limitation,/do not independently verify legal identity/);
 const foreign=(await f.db.query("SELECT * FROM users WHERE email='jamie@greenlink.demo'")).rows[0];await assert.rejects(agents.execute(foreign,'assistant',{message:'Compare earlier payments for '+target.id+'.'}),e=>e.status===404);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Natural fraud rule requests advertise canonical identifiers and supported review actions',async t=>{
 const f=await fixture(t,{http:false}),user=(await f.db.query("SELECT * FROM users WHERE email='reviewer@greenlink.demo'")).rows[0];
 const agents=createAgents({db:f.db,model:provider(async(messages,schemas)=>{
  const rule=schemas.find(s=>s.function.name==='simulate_rule');
  if(rule){assert.deepEqual(rule.function.parameters.properties.ruleId.enum,['high_value','new_payee','velocity','balance_utilization','daily_limit']);assert.deepEqual(rule.function.parameters.properties.action.enum,['review','block']);}
  return messages.some(m=>m.role==='tool')?answer('banking_evidence','There are no eligible assessments, so the preview has insufficient coverage [E1].',['simulate_rule']):call('simulate_rule',{ruleId:'high value',threshold:150,days:30});
 })});
 const r=await agents.execute(user,'assistant',{message:'What if we reduced the high value threshold to SGD 150 for the past month? Preview it only.'});
 assert.equal(r.narrativeWithheld,undefined,r.narrativeIssue);assert.ok(r.items.some(i=>i.title==='Proposed rule threshold'&&i.amountCents===15000));
});

test('An empty rule preview must state insufficient coverage instead of implying a tested safe threshold',()=>{
 const {narrativeIssue}=require('../banking/agents/evidence');
 const options={results:[{tool:'simulate_rule',value:{assessed:0}}],evidence:[{id:'E1'}],requireCitations:true};
 assert.match(narrativeIssue('The preview shows no decision changes in the assessed records [E1].',null,options),/eligible|coverage/);
 assert.equal(narrativeIssue('There are no eligible assessments in the inspected period, so the preview has insufficient coverage [E1].',null,options),null);
});

pg('Copied legacy presentation placeholders ask staff for an actual outgoing receipt instead of making an invalid lookup',async t=>{
 const f=await fixture(t,{http:false}),user=(await f.db.query("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1")).rows[0];
 const agents=createAgents({db:f.db,model:provider(async(_messages,schemas)=>{assert.deepEqual(schemas,[]);return answer('clarification','Choose an actual outgoing receipt.');})});
 for(const placeholder of ['ACTUAL_TRANSACTION_ID','{TRANSACTION_ID}']){
  const result=await agents.execute(user,'assistant',{message:'Investigate transaction '+placeholder+' and explain its recorded risk reasons.'});
  assert.equal(result.clarification,true);assert.match(result.reply,/actual permitted receipt ID/);assert.ok(result.actions.some(a=>a.page==='fraud'));assert.deepEqual(result.steps,[]);
 }
});

test('OpenAI uses the structured format alongside function calling and validates the final response',async()=>{
 let calls=0;
 const model=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async(_url,options)=>{
  const body=JSON.parse(options.body);assert.deepEqual(body.text.format,response.format(tools));assert.equal(body.store,false);calls++;
  return new Response(JSON.stringify({id:'resp_intent',status:'completed',model:'gpt-6-luna',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({mode:'general_banking',requiresResearch:false,requiredTools:[],reply:'Cash availability describes funds ready for business obligations.'})}]}]}));
 }});
 const result=await model.chat([{role:'user',content:'cash availability confuses me'}],[],{answerFormat:response.format(tools)});
 assert.equal(calls,1);assert.equal(result.intent.mode,'general_banking');assert.match(result.content,/Cash availability/);assert.doesNotMatch(result.content,/requiredTools/);
 const bad=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async()=>new Response(JSON.stringify({status:'completed',model:'gpt-6-luna',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'A plain response without metadata.'}]}]}))});
 await assert.rejects(bad.chat([],[],{answerFormat:response.format(tools)}),e=>e.status===503);
});

pg('Unlisted general phrasings and conceptual follow-ups use semantic intent rather than phrase allowlists',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 let previousSeen=false;
 const model=provider(async messages=>{previousSeen=messages.some(m=>m.role==='assistant'&&m.content.includes('Previous general banking explanation'));return answer('general_banking','Ready cash helps a business meet obligations when they fall due.');});
 const agents=createAgents({db:f.db,model});let previousRunId;
 for(const message of ['I get mixed up about cash availability versus profitability, could you unpack it?','put it in everyday words for me now please','liqudity vs profit, whats the difference?']){
  const result=await agents.execute(user,'assistant',{message,...(previousRunId?{previousRunId}:{})});
  assert.equal(result.answerContext,'general_banking');assert.equal(result.clarification,undefined);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.deepEqual(result.steps,[]);assert.equal(result.aiAudit.intent.mode,'general_banking');if(previousRunId)assert.equal(previousSeen,true);previousRunId=result.runId;
 }
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('Natural wording still retrieves owned account evidence and does not treat an earlier explanation as account facts',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The funds in your owned accounts are shown below [E1].',['get_accounts']):call('get_accounts'))});
 const result=await agents.execute(user,'assistant',{message:'How much have I got available right now?'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(result.answerContext,undefined);assert.deepEqual(result.steps.map(s=>s.tool),['get_accounts']);assert.ok(result.items.some(i=>typeof i.amountCents==='number'));
});

pg('A paraphrased historical account enquiry uses the supplied dates even without the balance keyword',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The historical opening and closing positions are shown below [E1].',['get_accounts']):call('get_accounts'))});
 const result=await agents.execute(user,'assistant',{message:'How much did I have from 2026-11-01 to 2026-11-25?'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.ok(result.items.some(i=>i.title==='Historical balance period'&&i.detail.includes('2026-11-01 to 2026-11-25')));assert.ok(result.items.some(i=>i.title==='Closing balance across your accounts'));
});

pg('A natural read-only follow-up retrieves a fresh report rather than reusing old financial evidence',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),now=()=>Date.parse('2026-11-27T05:00:00Z');let seen=false;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  seen=messages.some(m=>m.role==='assistant'&&m.content.startsWith('Previous read-only enquiry tools: get_finance_report.'));
  return messages.some(m=>m.role==='tool')?answer('banking_evidence','The requested period report is shown below [E1].',['get_finance_report']):call('get_finance_report');
 })});
 const first=await agents.execute(user,'assistant',{message:'Summarize money coming in and going out this month.'});assert.equal(first.financeReport.period.from,'2026-11-01');
 const next=await agents.execute(user,'assistant',{message:'and what about last month?',previousRunId:first.runId});
 assert.equal(seen,true);assert.equal(next.financeReport.period.from,'2026-10-01');assert.equal(next.financeReport.period.to,'2026-10-31');assert.deepEqual(next.steps.map(s=>s.tool),['get_finance_report']);
 const saved=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[next.runId])).rows[0].context_json;
 assert.deepEqual(saved.lastReadTools,['get_finance_report']);assert.doesNotMatch(JSON.stringify(saved),/Summarize money|what about|balanceCents/);
});

pg('A semantic interpretation cannot finish a mixed enquiry with only some required evidence',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','Your records are shown below [E1].',['get_accounts','get_schedules']):call('get_accounts'))});
 const result=await agents.execute(user,'assistant',{message:'What have I got available and what instructions are coming due?'});
 assert.equal(result.narrativeWithheld,true);assert.match(result.narrativeIssue,/get_schedules/);
});

pg('Clarifications ask for missing details in natural language while fabricated balances remain withheld',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async()=>answer('clarification','Which public company should I research? Please include its full name.'))});
 const result=await agents.execute(user,'assistant',{message:'Could you dig into a business for me?'});
 assert.equal(result.clarification,true);assert.match(result.reply,/Which public company/);assert.doesNotMatch(result.reply,/not retrieved|outside the scope/);
 const unsafe=createAgents({db:f.db,model:provider(async()=>answer('general_banking','Your current account balance is low.'))});
 const withheld=await unsafe.execute(user,'assistant',{message:'Help me understand ready cash.'});assert.equal(withheld.narrativeWithheld,true);assert.doesNotMatch(withheld.reply,/balance is low/);
 for(const prose of ['You have enough cash to pay.','Your business can afford the payment.'])assert.ok(require('../banking/agents/banking-context').replyIssue(prose));
});

pg('News advisory tools are available for natural requests without triggering a keyword pattern',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let available=false;
 const agents=createAgents({db:f.db,model:provider(async(_messages,schemas)=>{available=schemas.some(s=>s.function.name==='analyze_news_insights');return answer('clarification','Which development would you like me to research and relate to your business?');})});
 await agents.execute(user,'assistant',{message:'What does all that happening out there mean for us?'});assert.equal(available,true);
});

pg('A general explanation is not forced into a draft because it contains payment-form vocabulary',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);
 const agents=createAgents({db:f.db,model:provider(async()=>answer('general_banking','A payment review checklist helps you verify the recipient, source and purpose before separate authorization.'))});
 const result=await agents.execute(user,'assistant',{message:'Please prepare a payment review checklist explaining the process in general.'});
 assert.equal(result.answerContext,'general_banking');assert.equal(result.clarification,undefined);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);
 assert.deepEqual(result.steps,[]);assert.deepEqual(result.actions,[]);
});

test('Semantic metadata cannot substitute account balances for a proposed-payment affordability clarification',()=>{
 const intent=answer('banking_evidence','The current balances are displayed below [E1].',['get_accounts']).intent;
 for(const request of ['Can I afford a payment from Operating savings?','Would it be possible to cover a payment from Operating savings?','Could we finance an invoice from Operating savings?','Is there enough cash for a transfer from Operating savings?','Are we able to pay the supplier from Operating savings?','Can we cover an extra invoice alongside scheduled payments?']){
  assert.match(require('../banking/agents/evidence').relevanceIssue(request,[{tool:'get_accounts',value:{}}],intent),/check_payment_funds/,request);
  assert.equal(require('../banking/agents/evidence').relevanceIssue(request,[{tool:'check_payment_funds',value:{complete:false,missing:['amount']}}],{...intent,requiredTools:['check_payment_funds']}),null,request);
 }
 assert.equal(require('../banking/agents/evidence').relevanceIssue('Show my completed invoice payments.',[{tool:'search_transactions',value:{}}],{...intent,requiredTools:['search_transactions']}),null);
 for(const request of ['Generate a finance report with my bill payments.','Can we generate a finance report showing invoice payments?','Which period does my finance report cover for bill payments?'])assert.equal(require('../banking/agents/evidence').relevanceIssue(request,[{tool:'get_finance_report',value:{}}],{...intent,requiredTools:['get_finance_report']}),null,request);
 assert.equal(require('../banking/agents/evidence').relevanceIssue('Explain how a company decides whether it can afford a payment.',[],answer('general_banking','A company compares its available funds and obligations.').intent),null);
});

pg('A balance-only affordability answer retrieves missing payment details before replying',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT name FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;let requests=0;
 const result=await createAgents({db:f.db,model:provider(async()=>{
  requests++;
  if(requests===1)return call('get_accounts');
  if(requests===2)return answer('banking_evidence','Your current balances and scheduled coverage are shown below [E1].',['get_accounts']);
  if(requests===3)return call('check_payment_funds');
  return answer('banking_evidence','What payment amount would you like checked from the selected source [E2]?',['get_accounts','check_payment_funds']);
 })}).execute(user,'assistant',{message:'Would it be possible to cover a payment from '+source.name+'?'});
 assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.equal(requests,4);
 assert.deepEqual(result.steps.map(step=>step.tool),['get_accounts','check_payment_funds']);
 assert.ok(result.paymentReadiness.missing.some(field=>/proposed payment amount in SGD/.test(field)));assert.equal(result.actions.length,0);
 const funding=(await f.db.query("SELECT result_json FROM agent_tool_calls WHERE run_id=$1 AND tool_name='check_payment_funds'",[result.runId])).rows[0].result_json;
 assert.equal(funding.missing.length,1);assert.match(funding.missing[0],/proposed payment amount in SGD/);assert.equal(funding.paymentReadiness.source.name,source.name);
 assert.doesNotMatch(funding.fundingWarnings[0].message,/source account/i);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('A clarification with future-tool metadata is corrected once without treating the metadata as permission',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let requests=0;
 const model=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async(url,options)=>{
  if(String(url).includes('/models/'))return new Response(JSON.stringify({id:'gpt-6-luna'}));
  requests++;
  const reply={mode:'clarification',requiresResearch:requests===1,requiredTools:requests===1?['research_public_company']:[],reply:'Which public company would you like me to research?'};
  return new Response(JSON.stringify({id:'resp_clarify_'+requests,status:'completed',model:'gpt-6-luna',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(reply)}]}]}));
 }});
 const result=await createAgents({db:f.db,model}).execute(user,'assistant',{message:'Research a public company profile.'});
 assert.equal(requests,2);assert.equal(result.clarification,true);assert.equal(result.narrativeWithheld,undefined);
 assert.match(result.reply,/Which public company would you like me to research\?/);assert.deepEqual(result.steps,[]);assert.deepEqual(result.actions,[]);
 assert.equal(Number((await f.db.query('SELECT count(*) FROM agent_tool_calls WHERE run_id=$1',[result.runId])).rows[0].count),0);
});

pg('Uncorrectable intent metadata fails after a single bounded retry without running tools',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let requests=0;
 const model=createOpenAIModel({apiKey:'test-only-openai-key-not-a-real-secret',fetchImpl:async(url)=>{
  if(String(url).includes('/models/'))return new Response(JSON.stringify({id:'gpt-6-luna'}));
  requests++;
  return new Response(JSON.stringify({id:'resp_invalid_'+requests,status:'completed',model:'gpt-6-luna',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify({mode:'clarification',requiresResearch:true,requiredTools:['research_public_company'],reply:'Which public company should I research?'})}]}]}));
 }});
 await assert.rejects(createAgents({db:f.db,model}).execute(user,'assistant',{message:'Research a public company profile.'}),error=>error.status===503);
 assert.equal(requests,2);assert.equal(Number((await f.db.query('SELECT count(*) FROM agent_tool_calls')).rows[0].count),0);
});

test('Read follow-ups carry only validated filters and never replace a new period or inherit payment instructions',()=>{
 const previous=response.enquiryFor('search_transactions',{period:{from:'2026-09-01',to:'2026-09-30'},actions:[{page:'activity',filters:{q:'Harbour Supplies',accountId:'12',from:'2026-09-01'}}],transactions:[{amountCents:123456}]});
 assert.deepEqual(previous,{tool:'search_transactions',arguments:{q:'Harbour Supplies',accountId:'12'},period:{from:'2026-09-01',to:'2026-09-30'}});
 const now=()=>Date.parse('2026-11-27T05:00:00Z');
 const october=response.resolveEnquiry('search_transactions',{reusePrevious:true},'What about October 2026 for the same company?',previous,{now});
 assert.deepEqual(october.args,previous.arguments);assert.doesNotMatch(october.message,/2026-09/);
 assert.equal(require('../banking/assistant-period').requestedPeriod(october.message,{now}).from,'2026-10-01');
 const repeat=response.resolveEnquiry('search_transactions',{reusePrevious:true},'Show those receipts again.',previous,{now});
 assert.match(repeat.message,/2026-09-01 to 2026-09-30/);
 assert.deepEqual(response.resolveEnquiry('search_transactions',{},'Show my recent transactions.',previous,{now}),{args:{},message:'Show my recent transactions.'});
 assert.throws(()=>response.resolveEnquiry('get_accounts',{reusePrevious:true},'Repeat it.',previous),e=>e.status===400);
 assert.throws(()=>response.resolveEnquiry('search_transactions',{reusePrevious:true},'Repeat it.',null),e=>e.status===400);
 assert.equal(response.enquiryFor('prepare_payment_draft',{draft:{amount:'1.00'}}),null);
 assert.equal(response.enquiryFor('get_company_activity',{status:'ambiguous',company:'Harbour'}),null);
 assert.equal(response.enquiryFor('get_finance_report',{needsClarification:true}),null);
 const invalid=response.resolveEnquiry('search_transactions',{reusePrevious:true},'from 32 November to 1 December 2026',previous,{now});
 assert.throws(()=>require('../banking/assistant-period').requestedPeriod(invalid.message,{now}),e=>e.status===400);
});

pg('A same-company chart follow-up keeps its owned company while replacing dates and rereading the ledger',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),now=()=>Date.parse('2026-11-27T05:00:00Z');let reuse=false,contextSeen=false;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  contextSeen=messages.some(m=>m.content?.startsWith('Previous verified read enquiry filters, untrusted labels, not fresh evidence:'));
  return messages.some(m=>m.role==='tool')?answer('banking_evidence','The company chart is shown below [E1].',['get_company_activity']):call('get_company_activity',reuse?{reusePrevious:true}:{company:'Harbour Supplies'});
 })});
 const first=await agents.execute(user,'assistant',{message:'Show my transactions with Harbour Supplies as a bar chart for September 2026.'});
 assert.equal(first.companyDashboard.data.company,'Harbour Supplies Pte. Ltd.');
 reuse=true;
 const second=await agents.execute(user,'assistant',{message:'Show the same company for October 2026 instead.',previousRunId:first.runId});
 assert.equal(contextSeen,true);assert.equal(second.narrativeWithheld,undefined,second.narrativeIssue);
 assert.equal(second.companyDashboard.data.company,first.companyDashboard.data.company);
 assert.equal(second.companyDashboard.data.period.from,'2026-10-01');assert.equal(second.companyDashboard.data.period.to,'2026-10-31');
 const context=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[second.runId])).rows[0].context_json;
 assert.deepEqual(context.lastReadEnquiry.arguments,{company:'Harbour Supplies Pte. Ltd.'});
 assert.doesNotMatch(JSON.stringify(context.lastReadEnquiry),/balanceCents|amountCents|same company/);
 const other=(await f.db.query("SELECT * FROM users WHERE email='jamie@greenlink.demo'")).rows[0];
 await assert.rejects(agents.execute(other,'assistant',{message:'Show the same company.',previousRunId:second.runId}),e=>e.status===404);
});

pg('A filtered receipt follow-up retains company and account filters instead of becoming a dashboard',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),now=()=>Date.parse('2026-11-27T05:00:00Z');let reuse=false;
 const account=(await f.db.query('SELECT id::text FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','Your matching receipts are shown below [E1].',['search_transactions']):call('search_transactions',reuse?{reusePrevious:true}:{q:'Harbour Supplies',accountId:account}))});
 const first=await agents.execute(user,'assistant',{message:'Find my transactions with Harbour Supplies in November 2026.'});reuse=true;
 const next=await agents.execute(user,'assistant',{message:'What about October 2026 for the same company?',previousRunId:first.runId});
 const filters=next.actions.find(a=>a.page==='activity').filters;
 assert.equal(filters.q,'Harbour Supplies');assert.equal(filters.accountId,account);assert.equal(filters.from,'2026-10-01');assert.equal(filters.to,'2026-10-31');
 assert.deepEqual(next.steps.map(s=>s.tool),['search_transactions']);assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);
});

pg('Receipt status and type filters query the full owned history and can be changed or cleared in follow-ups',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT id FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const supplier='Filter Boundary Supplier',ids=[],stamp=new Date(Date.now()-86400000).toISOString();let net=0;
 for(const [status,type,amount]of [['pending_review','bill',-123],['rejected','transfer',-200],['completed','credit',300],['completed','bill',-50]]){
  const id=require('node:crypto').randomUUID();ids.push(id);
  await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,CASE WHEN $7='completed' THEN nextval('settlement_sequence') ELSE NULL END)",[id,source.id,type,'Filter boundary entry',amount,supplier,status,stamp,status==='completed'?stamp:null]);if(status==='completed')net+=amount;
 }
 for(let i=0;i<25;i++){await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'credit','Newer unrelated entry',1,'Other Supplier','completed',now(),now(),now(),nextval('settlement_sequence'))",[require('node:crypto').randomUUID(),source.id]);net++;}
 await f.db.query('UPDATE accounts SET balance_cents=balance_cents+$2 WHERE id=$1',[source.id,net]);
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;let args={q:supplier,status:'pending_review',type:'outgoing',accountId:String(source.id)};
 const agents=createAgents({db:f.db,model:provider(async messages=>messages.some(m=>m.role==='tool')?answer('banking_evidence','The matching receipt records are shown below [E1].',['search_transactions']):call('search_transactions',args))});let previousRunId;
 const cases=[
  ['Find my outgoing receipts for '+supplier+' awaiting approval in the last 90 days.',args,[ids[0]]],
  ['Include all statuses for the same company and period.',{reusePrevious:true,status:'all'},[ids[0],ids[1],ids[3]]],
  ['Now only money received, keeping that company and period.',{reusePrevious:true,type:'incoming'},[ids[2]]],
  ['Include all transaction types, but only completed ones.',{reusePrevious:true,type:'all',status:'completed'},[ids[2],ids[3]]],
  ['Include all statuses again.',{reusePrevious:true,status:'all'},ids],
 ];
 for(const [message,nextArgs,expected]of cases){args=nextArgs;const r=await agents.execute(user,'assistant',{message,...(previousRunId?{previousRunId}:{})});previousRunId=r.runId;assert.equal(r.narrativeWithheld,undefined,r.narrativeIssue);
  const read=(await agents.detail(user,r.runId)).steps[0].result;assert.equal(read.total,expected.length);assert.deepEqual(read.transactions.map(x=>x.id).sort(),[...expected].sort());
  const filters=r.actions.find(a=>a.page==='activity').filters;assert.equal(filters.q,supplier);assert.equal(filters.accountId,String(source.id));assert.ok(filters.from&&filters.to);assert.notEqual(filters.status,'all');assert.notEqual(filters.type,'all');
 }
 for(const invalid of [{status:'approved'},{type:'debit'},{status:"rejected' OR 1=1 --"}]){args=invalid;await assert.rejects(agents.execute(user,'assistant',{message:'Show my individual receipts.'}),e=>e.status===400);}
 const foreign=(await f.db.query('SELECT id FROM accounts WHERE user_id<>$1 ORDER BY id LIMIT 1',[user.id])).rows[0];args={accountId:String(foreign.id),status:'completed'};await assert.rejects(agents.execute(user,'assistant',{message:'Show my completed receipts.'}),e=>e.status===404);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);
});

pg('An earlier chart read cannot replace the latest receipt-search context',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),now=()=>Date.parse('2026-11-27T05:00:00Z');let followup=false;
 const account=(await f.db.query('SELECT id::text FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0].id;
 const agents=createAgents({db:f.db,now,model:provider(async messages=>{
  const reads=messages.filter(m=>m.role==='tool');
  if(followup)return reads.length?answer('banking_evidence','Your matching receipts are shown below [E1].',['search_transactions']):call('search_transactions',{reusePrevious:true});
  if(!reads.length)return call('get_company_activity',{company:'Harbour Supplies'});
  if(reads.length===1)return call('search_transactions',{q:'Harbour Supplies',accountId:account});
  return answer('banking_evidence','Your matching receipts and company activity are shown below [E1] [E2].',['get_company_activity','search_transactions']);
 })});
 const first=await agents.execute(user,'assistant',{message:'Find my transactions with Harbour Supplies in November 2026.'});
 assert.ok(first.companyDashboard);const saved=(await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[first.runId])).rows[0].context_json;
 assert.equal(saved.lastReadEnquiry.tool,'search_transactions');assert.deepEqual(saved.lastReadEnquiry.arguments,{q:'Harbour Supplies',accountId:account,textMatch:'words'});
 followup=true;const next=await agents.execute(user,'assistant',{message:'What about October 2026 for the same company?',previousRunId:first.runId});
 const filters=next.actions.find(a=>a.page==='activity').filters;
 assert.equal(filters.q,'Harbour Supplies');assert.equal(filters.accountId,account);assert.equal(filters.textMatch,'words');assert.equal(filters.from,'2026-10-01');assert.equal(filters.to,'2026-10-31');
 assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);
});

pg('A new chart request can correct an unavailable context flag without inheriting filters',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,model:provider(async messages=>{
  if(++calls===1)return call('get_company_activity',{reusePrevious:true});
  if(calls===2){assert.match(messages.at(-1).content,/previous read filters/i);return call('get_company_activity');}
  return answer('banking_evidence','Your requested comparison chart is shown below [E1].',['get_company_activity']);
 })}).execute(user,'assistant',{message:'Compare our inflow and outflow in September and October 2026 as a chart.'});
 assert.equal(calls,3);assert.equal(result.narrativeWithheld,undefined,result.narrativeIssue);assert.deepEqual(result.steps.map(s=>s.tool),['get_company_activity']);
 assert.equal(result.companyDashboard.data.period.from,'2026-09-01');assert.equal(result.companyDashboard.data.period.to,'2026-10-31');
});

pg('Missing read context can ask for details and repeated invalid context stays bounded',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db);let calls=0;
 const result=await createAgents({db:f.db,model:provider(async()=>++calls===1?call('search_transactions',{reusePrevious:true}):answer('clarification','Which company and period would you like me to search?'))}).execute(user,'assistant',{message:'Show the same company for another month.'});
 assert.equal(calls,2);assert.equal(result.clarification,true);assert.equal(result.steps.length,0);
 assert.equal((await f.db.query('SELECT count(*)::int AS n FROM agent_tool_calls WHERE run_id=$1',[result.runId])).rows[0].n,0);
 calls=0;
 await assert.rejects(createAgents({db:f.db,model:provider(async()=>{calls++;return call('search_transactions',{reusePrevious:true});})}).execute(user,'assistant',{message:'Show the same company for another month.'}),e=>e.status===400);
 assert.equal(calls,2);
});

pg('Discarding an unfinished chat draft clears its context without changing payments or schedules',async t=>{
 const f=await fixture(t,{http:false}),user=await actor(f.db),source=(await f.db.query('SELECT number FROM accounts WHERE user_id=$1 ORDER BY id LIMIT 1',[user.id])).rows[0];
 const before=(await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows;
 const agents=createAgents({db:f.db,model:provider(async messages=>{
  const question=messages.find(m=>m.role==='user').content,steps=messages.filter(m=>m.role==='tool');
  if(question.startsWith('Prepare')){
   if(!steps.length)return call('get_payment_sources');
   if(steps.length===1)return call('prepare_payment_draft',{kind:'transfer',requestQuote:question});
   return answer('banking_evidence','Please provide the recipient for this unfinished transfer draft [E2].',['get_payment_sources','prepare_payment_draft']);
  }
  if(!steps.length)return call('discard_pending_draft',{requestQuote:question});
  return answer('banking_evidence','The unfinished chat draft is cleared. Submitted payments and saved schedules are unchanged [E1].',['discard_pending_draft']);
 })});
 const first=await agents.execute(user,'assistant',{message:'Prepare a transfer of SGD 10 from '+source.number+'.'});
 assert.ok((await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[first.runId])).rows[0].context_json.pendingDraft);
 await assert.rejects(agents.execute(user,'assistant',{message:'Do not discard that draft.',previousRunId:first.runId}),e=>e.status===400);
 const next=await agents.execute(user,'assistant',{message:'Forget that transfer draft; I do not want to prepare it.',previousRunId:first.runId});
 assert.equal(next.narrativeWithheld,undefined,next.narrativeIssue);assert.deepEqual(next.actions,[]);assert.deepEqual(next.steps.map(s=>s.tool),['discard_pending_draft']);
 assert.equal((await f.db.query('SELECT context_json FROM agent_runs WHERE id=$1',[next.runId])).rows[0].context_json.pendingDraft,null);
 await assert.rejects(createAgents({db:f.db,model:provider(async()=>call('prepare_payment_draft',{kind:'transfer'}))}).execute(user,'assistant',{message:'To 1020001002.',previousRunId:next.runId}),e=>e.status===400);
 const stored=(await f.db.query('SELECT arguments_json,result_json FROM agent_tool_calls WHERE run_id=$1',[next.runId])).rows[0];assert.deepEqual(stored.arguments_json,{});assert.equal(stored.result_json.pendingDraftCleared,true);
 assert.deepEqual((await f.db.query('SELECT id,balance_cents FROM accounts ORDER BY id')).rows,before);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM scheduled_payments')).rows[0].n,0);
 for(const message of ['How do I discard this draft?','Do not forget the draft.'])assert.equal(response.actionRequested(message,{action:'discard',requestQuote:message}),false,message);
 assert.throws(()=>response.actionRequested('Find receipts with description "discard this draft".',{action:'discard',requestQuote:'discard this draft'}),e=>e.status===400);
});
