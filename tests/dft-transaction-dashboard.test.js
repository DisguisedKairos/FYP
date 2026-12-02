'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {fixture}=require('./dft-helpers');
const pg=(name,work)=>test(name,{skip:!process.env.TEST_DATABASE_URL},work);
const SOURCE=fs.readFileSync(path.join(__dirname,'../public/js/transaction-dashboard.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Loads the browser module with explicit stubs; companyCharts and the table
// are the shared renderers and are covered by their own tests.
function load({state,api,navigated=[]}){
 const context={state,ui:{render:()=>{},composeAssistant:text=>{context.composed=text;}},api,esc,icon:()=>'',money:cents=>'SGD '+(cents/100).toFixed(2),
  emptyFilters:()=>({search:'',type:'',account:'',status:'',from:'',to:''}),navigate:page=>navigated.push({page,filters:{...state.filters}}),
  captureSession:()=>()=>true,recoverSession:async()=>false,heading:title=>'<h1>'+title+'</h1>',
  transactionTable:items=>'<table data-rows="'+items.length+'"></table>',companyCharts:data=>'<div data-charts="'+esc(data.company)+'"><button data-company-choice="x"></button></div>',
  document:{querySelector:()=>null},AbortController,URLSearchParams,Date,console};
 vm.runInNewContext(SOURCE+';globalThis.frontend={periodRange,transactionDashboardPage,loadTransactionDashboard,transactionDashboardControl,transactionDashboardChange};',context);
 return context;
}

test('Transaction dashboard periods use Singapore dates and reject future or oversized custom ranges',()=>{
 const {frontend:{periodRange}}=load({state:{remote:{}}});
 const now=Date.parse('2026-12-02T17:30:00Z'); // 3 Dec 2026 01:30 SGT
 assert.deepEqual({...periodRange('last30',{now})},{from:'2026-11-04',to:'2026-12-03'});
 assert.deepEqual({...periodRange('last90',{now})},{from:'2026-09-05',to:'2026-12-03'});
 assert.deepEqual({...periodRange('months6',{now})},{from:'2026-07-01',to:'2026-12-03'});
 assert.deepEqual({...periodRange('months12',{now})},{from:'2026-01-01',to:'2026-12-03'});
 assert.deepEqual({...periodRange('unknown',{now})},{from:'2026-09-05',to:'2026-12-03'});
 assert.deepEqual({...periodRange('custom',{from:'2026-11-01',to:'2026-11-30',now})},{from:'2026-11-01',to:'2026-11-30'});
 assert.throws(()=>periodRange('custom',{from:'',to:'2026-11-30',now}),/start and an end/);
 assert.throws(()=>periodRange('custom',{from:'2026-11-30',to:'2026-11-01',now}),/on or before/);
 assert.throws(()=>periodRange('custom',{from:'2026-11-01',to:'2026-12-04',now}),/up to today/);
 assert.throws(()=>periodRange('custom',{from:'2025-12-01',to:'2026-12-02',now}),/366 days/);
 assert.doesNotThrow(()=>periodRange('custom',{from:'2025-12-03',to:'2026-12-03',now}));
});

test('Transaction dashboard renders totals, charts and recent activity, and company bars open filtered Activity',async()=>{
 const state={user:{id:'1'},route:{page:'transactionDashboard'},remote:{},filters:{},signingOut:false};
 const navigated=[],requests=[];
 const dashboard={status:'ready',scopeType:'all',company:'All companies',scope:'Only transactions on your accounts.',
  totals:{incomeCents:5520000,outgoingCents:5130000,netCents:390000,completedCount:7,pendingCount:1,rejectedCount:0,companyCount:3,transactionCount:8},months:[],companies:[],pagination:{page:1,pageSize:8,total:3,totalPages:1}};
 const api=async route=>{requests.push(route);return route.startsWith('/company-activity')?{dashboard}:{transactions:[{id:'t1'},{id:'t2'}],pagination:{total:12}};};
 const context=load({state,api,navigated}),{frontend}=context;
 assert.match(frontend.transactionDashboardPage(),/Loading|Transaction dashboard/);
 await frontend.loadTransactionDashboard();
 assert.equal(requests.length,2);
 const activityRequest=new URLSearchParams(requests.find(r=>r.startsWith('/company-activity')).split('?')[1]);
 assert.equal(activityRequest.get('scope'),'all');assert.equal(activityRequest.get('pageSize'),'8');
 assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(activityRequest.get('from'))&&activityRequest.get('to')>=activityRequest.get('from'));
 const html=frontend.transactionDashboardPage();
 for(const text of ['Money received','SGD 55200.00','Money paid','SGD 51300.00','Net movement','SGD 3900.00','Awaiting review','Rejected','3 companies or billers','data-charts="All companies"','data-rows="2"','Latest 2 of 12'])assert.ok(html.includes(text),text);
 assert.match(html,/id="txn-dashboard-filters"/);assert.doesNotMatch(html,/txn-dash-from/,'preset periods hide custom date inputs');
 const body={};
 const bar={dataset:{companyChoice:'Harbor Freight Pte. Ltd.'},closest:selector=>selector==='.txn-dash-body'?body:null};
 assert.equal(await frontend.transactionDashboardControl(bar),true);
 assert.equal(navigated.at(-1).page,'activity');
 assert.equal(navigated.at(-1).filters.counterparty,'Harbor Freight Pte. Ltd.');assert.equal(navigated.at(-1).filters.externalOnly,'true');
 assert.equal(navigated.at(-1).filters.from,state.remote.transactionDashboard.filters.from);
 const outside={dataset:{companyChoice:'Other'},closest:()=>null};
 assert.equal(await frontend.transactionDashboardControl(outside),false,'chat and saved-chart company bars keep their own handlers');
 assert.equal(await frontend.transactionDashboardControl({dataset:{txnDash:'ask'},closest:()=>null}),true);assert.match(context.composed,/inflow and outflow/);
});

test('Transaction dashboard chart changes re-render without a new read and custom dates validate before reading',async()=>{
 const state={user:{id:'1'},route:{page:'transactionDashboard'},remote:{},filters:{},signingOut:false};
 let reads=0;const api=async()=>{reads++;return {dashboard:{totals:{},months:[],companies:[]},transactions:[],pagination:{total:0}};};
 const {frontend}=load({state,api});
 await frontend.loadTransactionDashboard();reads=0;
 const form={};
 assert.equal(frontend.transactionDashboardChange({name:'chartType',value:'line',closest:()=>form}),true);
 assert.equal(state.remote.transactionDashboard.filters.chartType,'line');assert.equal(reads,0);
 assert.equal(frontend.transactionDashboardChange({name:'period',value:'custom',closest:()=>form}),true);
 assert.equal(state.remote.transactionDashboard.filters.period,'custom');assert.equal(reads,0);
 assert.match(frontend.transactionDashboardPage(),/txn-dash-from/);
 assert.equal(frontend.transactionDashboardChange({name:'q',closest:()=>null}),false,'unrelated forms are ignored');
});

pg('Transaction dashboard page and reads use only the signed-in business records',async t=>{
 const f=await fixture(t),a=f.client();await a.login();
 assert.equal((await a.request('/transaction-dashboard',{responseType:'text'})).status,200);
 const account=(await a.dashboard()).accounts[0];
 await f.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at,completed_at,settlement_seq) VALUES($1,$2,'transfer','Dashboard supplier payment',-4200,'Dashboard Supplier Pte. Ltd.','completed',now(),now(),now(),nextval('settlement_sequence'))",[randomUUID(),account.id]);
 const state={user:{id:'1'},route:{page:'transactionDashboard'},remote:{},filters:{},signingOut:false};
 const api=async route=>{const result=await a.request('/api'+route);assert.equal(result.status,200,JSON.stringify(result.data));return result.data;};
 const {frontend}=load({state,api});
 await frontend.loadTransactionDashboard();
 const w=state.remote.transactionDashboard;
 assert.equal(w.error,'');assert.equal(w.activity.scopeType,'all');
 assert.ok(w.activity.totals.outgoingCents>=4200);assert.ok(w.recent.transactions.some(row=>row.description==='Dashboard supplier payment'));
 const anonymous=f.client();
 assert.notEqual((await anonymous.request('/api/company-activity?scope=all')).status,200);
});
