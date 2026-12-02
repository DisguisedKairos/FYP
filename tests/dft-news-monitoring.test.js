'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {fixture}=require('./dft-helpers');
const news=require('../banking/news-monitoring');
const pg=(name,work)=>test(name,{skip:!process.env.TEST_DATABASE_URL},work);
const users=async db=>Object.fromEntries((await db.query("SELECT id,role,auth_version,email FROM users")).rows.map(u=>[u.email.split('@')[0],u]));

const NEWS_TEXT='Singapore Police Force advisory: Harbour Supplies Pte. Ltd. was named in a payment diversion investigation after customers received changed bank details by email.';
const INDUSTRY_TEXT='Businesses across Singapore were warned about fake supplier invoices that ask finance teams to pay new bank accounts.';
const SOURCE={url:'https://www.police.gov.sg/media-room/news/advisory',title:'SPF advisory'};
function research(request){
  const text=request.kind==='counterparty_news'?NEWS_TEXT+' '+INDUSTRY_TEXT:'No company-specific official sanctions record was found for the queried names on the MAS list service.';
  const source=request.kind==='counterparty_news'?SOURCE:{url:'https://www.mas.gov.sg/regulation/anti-money-laundering/targeted-financial-sanctions/lists-of-designated-individuals-and-entities',title:'MAS lists'};
  return {status:'ready',kind:request.kind,title:request.title,checkedAt:request.checkedAt,parts:[{text,annotations:[{...source,start:0,end:20}]}],sources:[source],modelResponse:{provider:'openai',model:'gpt-test',responseId:'resp_research'}};
}
function submission(input,overrides={}){
  const company=input.subjects.find(s=>s.type==='company'&&/harbour supplies/i.test(s.name));
  const others=input.subjects.filter(s=>s.type==='company'&&s!==company);
  const part=input.parts.find(p=>p.text.includes('Harbour Supplies'));
  return {summary:'A cited police advisory names a recent payee in a payment diversion investigation, so related payments need independent review.',findings:[
    {subject:company.key,flag:'human_review',category:'payment_diversion',why:'A cited police advisory names this payee in a payment diversion investigation. The legal entity still needs verification.',evidence:[{partId:part.partId,quote:'Harbour Supplies Pte. Ltd. was named in a payment diversion investigation'}],checks:['verify_legal_identity','confirm_beneficiary']},
    ...others.map(s=>({subject:s.key,flag:'no_reliable_match',category:'other',why:'No cited source names this exact company.',evidence:[],checks:['monitor_developments']})),
    ...overrides.extra||[],
  ]};
}
function stubModel({chat}={}){
  const calls={research:[],chat:0};
  return {calls,mode:'openai',model:'gpt-test',configured:true,
    research:async request=>{calls.research.push(request.kind);return research(request);},
    chat:chat||(async(messages,tools)=>{calls.chat++;const input=JSON.parse(messages[1].content);assert.equal(tools[0].function.name,'submit_news_fraud_check');return {role:'assistant',content:'',tool_calls:[{function:{name:'submit_news_fraud_check',arguments:submission(input)}}],modelResponse:{provider:'openai',model:'gpt-test',responseId:'resp_assess'}};})};
}
const alertsContext=(available=true)=>({get:async()=>({sources:{alerts:{available,sourceUrl:'https://www.scamshield.gov.sg/resources/scam-alert/',records:available?[{title:'Fake supplier invoice scams target businesses',publishedAt:'2026-11-30',url:'https://www.scamshield.gov.sg/resources/scam-alert/fake-invoices/',topics:['invoice']}]:[]}}})});

test('Daily news assessments must cite exact source text, cover every recent payee and stay qualitative',()=>{
 const input={checkedAt:new Date().toISOString(),subjects:[{key:'C1',type:'company',name:'Harbour Supplies Pte. Ltd.'},{key:'C2',type:'company',name:'Other Co'},{key:'I1',type:'industry',name:'general business'},{key:'GENERAL',type:'general',name:'Business payment fraud and scams'}],
  parts:[{partId:'R1P1',text:NEWS_TEXT,sources:[SOURCE]}]};
 const reply=body=>({tool_calls:[{function:{name:'submit_news_fraud_check',arguments:body}}]});
 const base={summary:'A cited advisory names a payee.',findings:[
  {subject:'C2',flag:'no_reliable_match',category:'other',why:'No cited source names this company.',evidence:[],checks:['monitor_developments']},
  {subject:'C1',flag:'human_review',category:'payment_diversion',why:'A police advisory names this payee.',evidence:[{partId:'R1P1',quote:'was named in a payment diversion investigation'}],checks:['verify_legal_identity']}]};
 const ok=news.validateAssessment(reply(base),input);
 assert.equal(ok.findings[0].flag,'human_review','review findings are listed first');
 assert.deepEqual(ok.findings[0].evidence[0].sources,[SOURCE]);
 const bad=body=>assert.throws(()=>news.validateAssessment(reply(body),input),e=>e.code==='NEWS_MONITORING_INVALID');
 bad({...base,findings:[base.findings[1]]});
 bad({...base,findings:[base.findings[0],{...base.findings[1],evidence:[{partId:'R1P1',quote:'was convicted of fraud and money laundering'}]}]});
 bad({...base,findings:[...base.findings,{subject:'C9',flag:'watch',category:'other',why:'Unknown.',evidence:[],checks:['monitor_developments']}]});
 bad({...base,findings:[base.findings[0],{...base.findings[1],why:'Three payments were diverted.'.replace('Three','3')}]});
 bad({...base,findings:[base.findings[0],{...base.findings[1],why:'This payee is cleared and safe to pay.'}]});
 bad({...base,findings:[base.findings[0],{...base.findings[1],evidence:[]}]});
 bad({...base,findings:[base.findings[0],{...base.findings[1],checks:['approve_payment']}]});
 assert.throws(()=>news.validateAssessment({content:'Everything is fine.'},input),e=>e.code==='NEWS_MONITORING_INVALID');
});

pg('The daily news check researches recent payees and industries, refers matching payments and runs once per Singapore day',async t=>{
 const f=await fixture(t,{http:false}),u=await users(f.db),model=stubModel();
 const jamieAccount=(await f.db.query("SELECT id FROM accounts WHERE number='1020002001'")).rows[0].id;
 const newPayee=randomUUID();
 await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,reference,internal,created_at,requested_at,completed_at,settlement_seq,payee) VALUES($1,$2,'transfer','Supplier invoice payment',-50000,'New Vendor Pte. Ltd.','completed','INV-77',false,now()-interval '2 days',now()-interval '2 days',now()-interval '2 days',nextval('settlement_sequence'),'1029999999')",[newPayee,jamieAccount]);
 const result=await news.daily(f.db,{model,marketContext:alertsContext()});
 assert.equal(result.status,'completed',JSON.stringify(result));assert.equal(result.referrals,2);
 assert.deepEqual(model.calls.research.sort(),['counterparty_news','counterparty_sanctions']);assert.equal(model.calls.chat,1);
 assert.deepEqual(await news.daily(f.db,{model,marketContext:alertsContext()}),{skipped:'already_ran',runDate:result.runDate});
 assert.equal(model.calls.chat,1,'a second job tick on the same day does not research again');

 const run=(await f.db.query('SELECT * FROM news_monitoring_runs')).rows;
 assert.equal(run.length,1);assert.equal(run[0].trigger,'scheduled');assert.equal(run[0].actor_id,null);
 const report=run[0].report_json;
 assert.ok(report.coverage.companies.some(c=>c.company==='New Vendor Pte. Ltd.')&&report.coverage.companies.some(c=>c.company==='Harbour Supplies Pte. Ltd.'));
 assert.equal(report.findings[0].flag,'human_review');assert.equal(report.scamAlerts.records.length,1);
 const cases=(await f.db.query("SELECT c.status,c.score,t.counterparty,s.detector_version,s.evidence_json FROM fraud_cases c JOIN transactions t ON t.id=c.transaction_id JOIN fraud_screenings s ON s.id=c.screening_id ORDER BY t.counterparty")).rows;
 assert.deepEqual(cases.map(c=>c.counterparty),['Harbour Supplies Pte. Ltd.','New Vendor Pte. Ltd.']);
 assert.ok(cases.every(c=>c.status==='open'&&c.score===null&&c.detector_version.startsWith('news-monitor-v1:')&&c.evidence_json.flagged===true));
 assert.deepEqual(cases[0].evidence_json.signals.map(s=>s.code),['news_counterparty_payment_diversion']);
 assert.deepEqual(cases[1].evidence_json.signals.map(s=>s.code),['news_scamshield_invoice']);
 assert.equal(cases[0].evidence_json.signals[0].evidence[0].sources[0].url,SOURCE.url);
 const before=(await f.db.query("SELECT id,status,balance_cents FROM accounts ORDER BY id")).rows;

 const latest=await news.latest(f.db,u.reviewer);
 assert.equal(latest.latest.status,'completed');assert.equal(latest.history.length,1);assert.equal(latest.history[0].referralCount,2);
 await assert.rejects(news.latest(f.db,u.jamie),e=>e.status===403);
 await assert.rejects(news.run(f.db,{model,marketContext:alertsContext(),actor:u.jamie}),e=>e.status===403);
 await assert.rejects(news.run(f.db,{model,marketContext:alertsContext(),actor:u.reviewer}),e=>e.status===409,'manual runs wait ten minutes after a completed check');
 const later=Date.now()+11*60000;
 const manual=await news.run(f.db,{model,marketContext:alertsContext(),actor:u.reviewer,now:()=>later});
 assert.equal(manual.trigger,'manual');assert.equal(manual.report.referrals.length,2);
 assert.ok(manual.report.referrals.every(r=>!r.created),'the same signals do not create duplicate cases');
 assert.equal(Number((await f.db.query('SELECT count(*) FROM fraud_cases')).rows[0].count),2);
 assert.deepEqual((await f.db.query("SELECT id,status,balance_cents FROM accounts ORDER BY id")).rows,before,'news checks never change accounts');

 const audit=(await f.db.query("SELECT metadata FROM audit_log WHERE event_type='ai.model_call' AND metadata->>'subjectKind'='news' ORDER BY id")).rows.map(r=>r.metadata);
 assert.ok(audit.some(m=>m.phase==='news_monitoring_assessment'&&m.status==='completed'&&m.errorCode===null));
 assert.ok(audit.some(m=>m.phase==='counterparty_news_research'&&m.status==='completed'));
 const aiAudit=require('../banking/ai-audit');
 const listed=await aiAudit.list(f.db,u.reviewer,new URLSearchParams({type:'news'}),{now:()=>later});
 assert.equal(listed.entries.length,2);assert.ok(listed.entries.every(e=>e.title==='Daily news fraud check'&&e.decision==='referred'));
 const detail=await aiAudit.detail(f.db,u.reviewer,'news',run[0].id);
 assert.equal(detail.evidence.guardrails.referrals,2);assert.ok(detail.modelCalls.length>=3);
 await assert.rejects(aiAudit.detail(f.db,u.jamie,'news',run[0].id),e=>e.status===403);

 const view=news.assistantView(await news.latest(f.db,u.reviewer));
 assert.ok(view.items.some(i=>i.title==='Payments referred for human review'&&i.value==='2'));
 assert.ok(view.items.some(i=>i.title==='Harbour Supplies Pte. Ltd.'&&i.value==='Human review'));
});

pg('Without a configured AI provider the daily check is skipped, and manual checks still compare official alerts',async t=>{
 const f=await fixture(t,{http:false}),u=await users(f.db);
 assert.deepEqual(await news.daily(f.db,{model:{mode:'openai',model:'gpt-test',configured:false,research(){},chat(){}},marketContext:alertsContext()}),{skipped:'ai_unavailable'});
 assert.equal(Number((await f.db.query('SELECT count(*) FROM news_monitoring_runs')).rows[0].count),0);
 const run=await news.run(f.db,{model:{mode:'openai',configured:false},marketContext:alertsContext(false),actor:u.reviewer});
 assert.equal(run.status,'unavailable');assert.ok(run.report.failures.some(g=>g.stage==='ai'));assert.deepEqual(run.report.findings,[]);
 const failing=stubModel({chat:async()=>({tool_calls:[{function:{name:'submit_news_fraud_check',arguments:{summary:'Invented.',findings:[]}}}]})});
 const partial=await news.run(f.db,{model:failing,marketContext:alertsContext(),actor:u.reviewer,now:()=>Date.now()+11*60000});
 assert.equal(partial.status,'partial');assert.ok(partial.report.failures.some(g=>g.stage==='assessment'));assert.deepEqual(partial.report.findings,[]);
});

pg('Staff can start and read the news check over HTTP, customers cannot, and the assistant reads it for staff only',async t=>{
 const model=stubModel();
 const f=await fixture(t,{agentModel:model,marketContext:alertsContext()});
 const staff=f.client();await staff.login('reviewer@greenlink.demo');
 const customer=f.client();await customer.login('jamie@greenlink.demo');
 assert.equal((await customer.request('/api/fraud/news-checks')).status,403);
 assert.equal((await customer.request('/api/fraud/news-checks',{method:'POST',body:{}})).status,403);
 assert.equal((await staff.request('/api/fraud/news-checks',{method:'POST',body:{force:true}})).status,400);
 const started=await staff.request('/api/fraud/news-checks',{method:'POST',body:{}});
 assert.equal(started.status,200,JSON.stringify(started.data));assert.equal(started.data.run.trigger,'manual');assert.equal(started.data.run.status,'completed');
 const read=await staff.request('/api/fraud/news-checks');
 assert.equal(read.status,200);assert.equal(read.data.latest.id,started.data.run.id);assert.equal(read.data.latest.actorName,'Sam Rivera');
 const jobs=await f.runJobs();assert.deepEqual(jobs.newsMonitoring,{skipped:'disabled'},'injected test models do not start daily checks unless enabled');

 const {createAgents}=require('../banking/agents'),response=require('../banking/agents/response');
 const toolNames=['get_news_fraud_check','get_accounts'];
 const answer=(reply,requiredTools)=>response.parse(JSON.stringify({mode:'banking_evidence',reply,requiredTools,requiresResearch:false}),toolNames);
 const assistant=chat=>createAgents({db:f.db,model:{mode:'openai',model:'gpt-6-luna',inspect:async()=>({available:true}),chat}});
 const u=await users(f.db);
 const reply=await assistant(async messages=>messages.some(m=>m.role==='tool')?answer('The latest daily news check referred payments for human investigation; these are not proof of fraud [E1].',['get_news_fraud_check']):{role:'assistant',content:'',tool_calls:[{function:{name:'get_news_fraud_check',arguments:{}}}]}).execute(u.reviewer,'assistant',{message:'What did the daily news fraud check find today?'});
 assert.equal(reply.narrativeWithheld,undefined,reply.narrativeIssue);
 assert.deepEqual(reply.steps.map(s=>s.tool),['get_news_fraud_check']);
 assert.equal(started.data.run.report.referrals.length,1,'only the payment to the named payee qualifies');
 assert.ok(reply.items.some(i=>i.title==='Payments referred for human review'&&i.value==='1'));
 assert.ok(reply.actions.some(a=>a.page==='fraud'));
 await assert.rejects(assistant(async()=>({role:'assistant',content:'',tool_calls:[{function:{name:'get_news_fraud_check',arguments:{}}}]})).execute(u.jamie,'assistant',{message:'What did the daily news fraud check find today?'}),e=>e.status===403);
});

test('The fraud monitoring news panel shows cited findings, referrals and coverage gaps',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/js/news-monitoring.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const state={user:{id:'1',role:'admin'},route:{page:'fraud'},remote:{}};
 const context={state,ui:{},api:async()=>({}),esc,icon:()=>'',money:c=>'SGD '+(c/100).toFixed(2),fullDate:v=>v,toast:()=>{},recoverSession:async()=>false,sameId:(a,b)=>String(a)===String(b),statusPill:s=>'<span>'+s+'</span>',console};
 vm.runInNewContext(source+';globalThis.panel=newsCheckPanel;',context);
 assert.match(context.panel(),/Loading the latest news check/);
 state.remote.newsCheck={data:{latest:null,history:[],running:false,schedule:'Runs daily.'}};
 assert.match(context.panel(),/No news check has run yet/);
 state.remote.newsCheck={data:{running:false,schedule:'Runs daily.',history:[],latest:{id:'r1',status:'partial',trigger:'scheduled',startedAt:'2026-12-02T00:00:00Z',completedAt:'2026-12-02T00:01:00Z',report:{
  summary:'A cited advisory names a payee.',coverage:{companies:[{company:'Harbour Supplies Pte. Ltd.',payments:1,customers:1}],industries:[{topic:'logistics and transport',businesses:['Meridian']}],omittedCompanies:0},
  scamAlerts:{available:true,records:[{title:'Fake invoices',publishedAt:'2026-11-30',url:'https://www.scamshield.gov.sg/x/'}]},research:[{title:'News',status:'ready',sources:[SOURCE]}],
  findings:[{subject:'Harbour Supplies Pte. Ltd.',subjectType:'company',flag:'human_review',category:'payment_diversion',why:'Named in an advisory.',evidence:[{quote:'was named in a payment diversion investigation',sources:[SOURCE]}],checks:['Confirm the beneficiary.']},{subject:'Other Co',subjectType:'company',flag:'no_reliable_match',category:'other',why:'Not named.',evidence:[],checks:['Recheck.']}],
  referrals:[{transactionId:'t1',business:'Meridian',counterparty:'Harbour Supplies Pte. Ltd.',amountCents:8500,status:'completed',requestedAt:'2026-11-18T00:00:00Z',signalCodes:['news_counterparty_payment_diversion'],caseId:'case-1',created:true}],
  failures:[{stage:'counterparty_sanctions',message:'Official-source sanctions research was unavailable.'}],limitations:['Not proof of fraud.']}}}};
 const html=context.panel();
 for(const text of ['Human review','was named in a payment diversion investigation','https://www.police.gov.sg/media-room/news/advisory','data-fraud-case="case-1"','New case','Coverage gaps','Official-source sanctions research was unavailable.','1 subject without a reliable news match','Run news check now','Fake invoices'])assert.ok(html.includes(text),text);
 state.newsCheckBusy=true;assert.match(context.panel(),/Checking live news/);
});

pg('Rejected research is retried and each attempt is audited, and three rejections are reported as a coverage gap',async t=>{
 const f=await fixture(t,{http:false}),u=await users(f.db);
 const flaky=(failures)=>{const model=stubModel(),attempts={};model.research=async request=>{attempts[request.kind]=(attempts[request.kind]||0)+1;if(request.kind==='counterparty_sanctions'&&attempts[request.kind]<=failures)throw Object.assign(new Error('unverified'),{status:503});return research(request);};model.attempts=attempts;return model;};
 const once=flaky(1),recovered=await news.run(f.db,{model:once,marketContext:alertsContext(),actor:u.reviewer});
 assert.equal(recovered.status,'completed');assert.equal(once.attempts.counterparty_sanctions,2);assert.equal(once.attempts.counterparty_news,1);
 const calls=(await f.db.query("SELECT metadata FROM audit_log WHERE event_type='ai.model_call' AND metadata->>'subjectId'=$1 AND metadata->>'phase'='counterparty_sanctions_research' ORDER BY id",[recovered.id])).rows.map(r=>r.metadata.status+':'+r.metadata.attempt);
 assert.deepEqual(calls,['failed:1','completed:2']);
 const always=flaky(3),gap=await news.run(f.db,{model:always,marketContext:alertsContext(),actor:u.reviewer,now:()=>Date.now()+11*60000});
 assert.equal(gap.status,'partial');assert.equal(always.attempts.counterparty_sanctions,3);
 assert.deepEqual(gap.report.failures.map(g=>g.stage),['counterparty_sanctions']);
 assert.equal(gap.report.findings[0].flag,'human_review','the news research still produces findings');
});
