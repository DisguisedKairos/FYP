'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {fixture}=require('./dft-helpers');
const customers=require('../banking/admin-customers');
const pg=(name,work)=>test(name,{skip:!process.env.TEST_DATABASE_URL},work);
const users=async db=>Object.fromEntries((await db.query("SELECT id,role,auth_version,email FROM users")).rows.map(u=>[u.email.split('@')[0],u]));

pg('Bank staff can list, search and open customer accounts read-only, and each opened record is audited',async t=>{
 const f=await fixture(t,{http:false}),u=await users(f.db);
 const staffOnly=(await f.db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Staff Only','staff-only@greenlink.demo','x','admin') RETURNING id,role,auth_version")).rows[0];
 const all=await customers.list(f.db,u.reviewer);
 assert.deepEqual(all.customers.map(c=>c.business.legalName),['Harbour Supplies Pte. Ltd.','Meridian Logistics Pte. Ltd.','Northstar Treasury Pte. Ltd.']);
 assert.ok(!all.customers.some(c=>c.email==='staff-only@greenlink.demo'),'staff without a business are not customers');
 const meridian=all.customers.find(c=>c.email==='alex@greenlink.demo');
 const balances=(await f.db.query("SELECT COALESCE(sum(balance_cents),0)::text AS cents FROM accounts WHERE user_id=$1 AND status='active'",[u.alex.id])).rows[0];
 assert.equal(meridian.balanceCents,Number(balances.cents));assert.equal(meridian.activeAccountCount,2);
 assert.equal(all.totals.customers,3);assert.equal(all.totals.approved,3);assert.equal(all.totals.activeAccounts,4);
 assert.deepEqual((await customers.list(f.db,u.reviewer,new URLSearchParams({q:'harbour'}))).customers.map(c=>c.email),['jamie@greenlink.demo']);
 assert.deepEqual((await customers.list(f.db,u.reviewer,new URLSearchParams({q:'1020001002'}))).customers.map(c=>c.email),['alex@greenlink.demo'],'exact account numbers find their owner');
 assert.deepEqual((await customers.list(f.db,u.reviewer,new URLSearchParams({q:'50%'}))).customers,[],'search wildcards are literal');
 assert.equal((await customers.list(f.db,u.reviewer,new URLSearchParams({status:'pending_review'}))).pagination.total,0);
 for(const params of [{status:'everyone'},{page:'0'},{q:'x'.repeat(101)},{sort:'balance'}])await assert.rejects(customers.list(f.db,u.reviewer,new URLSearchParams(params)),e=>e.status===400,JSON.stringify(params));
 await assert.rejects(customers.list(f.db,u.jamie),e=>e.status===403);

 const before=(await f.db.query("SELECT count(*) FROM audit_log WHERE event_type='admin.customer_viewed'")).rows[0].count;
 const record=await customers.detail(f.db,u.reviewer,String(u.jamie.id),{ip:'127.0.0.1'});
 assert.equal(record.business.legalName,'Harbour Supplies Pte. Ltd.');assert.equal(record.customer.email,'jamie@greenlink.demo');
 assert.deepEqual(record.accounts.map(a=>a.number),['1020002001']);
 assert.ok(record.recentTransactions.some(t=>t.description==='Supplier invoice payment'&&t.amountCents===8500));
 assert.equal(record.activity30.receivedCents,8500,'opening balances are not counted as receipts');
 assert.equal(record.schedules.activeCount,0);assert.deepEqual(record.cases,[]);
 const audit=(await f.db.query("SELECT actor_id,target_user_id,ip_address FROM audit_log WHERE event_type='admin.customer_viewed' ORDER BY id DESC LIMIT 1")).rows[0];
 assert.equal(Number((await f.db.query("SELECT count(*) FROM audit_log WHERE event_type='admin.customer_viewed'")).rows[0].count),Number(before)+1);
 assert.equal(String(audit.actor_id),String(u.reviewer.id));assert.equal(String(audit.target_user_id),String(u.jamie.id));assert.equal(audit.ip_address,'127.0.0.1');
 await assert.rejects(customers.detail(f.db,u.jamie,String(u.alex.id)),e=>e.status===403);
 await assert.rejects(customers.detail(f.db,u.reviewer,'abc'),e=>e.status===400);
 await assert.rejects(customers.detail(f.db,u.reviewer,'999999'),e=>e.status===404);
 await assert.rejects(customers.detail(f.db,u.reviewer,String(staffOnly.id)),e=>e.status===404,'staff accounts are not customer records');
});

pg('Customer account routes and page are available to staff only',async t=>{
 const f=await fixture(t),staff=f.client(),customer=f.client();
 await staff.login('reviewer@greenlink.demo');await customer.login('jamie@greenlink.demo');
 assert.equal((await staff.request('/customer-accounts',{responseType:'text'})).status,200);
 const listed=await staff.request('/api/admin/customers?q=meridian');
 assert.equal(listed.status,200,JSON.stringify(listed.data));assert.equal(listed.data.customers.length,1);
 const opened=await staff.request('/api/admin/customers/'+listed.data.customers[0].id);
 assert.equal(opened.status,200);assert.equal(opened.data.accounts.length,2);
 assert.equal((await customer.request('/api/admin/customers')).status,403);
 assert.equal((await customer.request('/api/admin/customers/'+listed.data.customers[0].id)).status,403);
 assert.equal((await f.client().request('/api/admin/customers')).status,401);
});

test('The customer accounts page lists customers and opens a read-only record',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../public/js/customer-accounts.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const state={user:{id:'9',role:'admin'},route:{page:'customers'},remote:{},signingOut:false},requests=[];
 const list={customers:[{id:'2',name:'Jamie Lee',email:'jamie@greenlink.demo',business:{legalName:'Harbour <Supplies>',registrationNumber:'202600002B',industry:'Business services',status:'approved'},accountCount:1,activeAccountCount:1,balanceCents:120000,lastActivityAt:'2026-11-18T00:00:00Z',openCaseCount:1,pendingReviewCount:0}],
  totals:{customers:1,approved:1,pending:0,rejected:0,activeAccounts:1,balanceCents:120000,openCases:1},pagination:{page:1,pageSize:20,total:1,totalPages:1},filters:{q:'',status:'all'},scope:'Read-only.'};
 const detail={customer:{id:'2',name:'Jamie Lee',email:'jamie@greenlink.demo',createdAt:'2026-09-01T00:00:00Z',mfaEnabled:false},business:{legalName:'Harbour <Supplies>',registrationNumber:'202600002B',country:'SG',legalForm:'company',industry:'Business services',registeredAddress:'1 Test',status:'approved',createdAt:'2026-09-01T00:00:00Z'},
  accounts:[{id:'3',name:'Operating savings',number:'1020002001',productType:'business_savings',status:'active',balanceCents:120000,openingBalanceCents:0,createdAt:'2026-09-01T00:00:00Z'}],activity30:{receivedCents:8500,paidCents:0,completedCount:1,pendingCount:0,rejectedCount:0},
  recentTransactions:[{id:'t1',description:'Supplier invoice payment',counterparty:'Meridian',amountCents:8500,status:'completed',internal:false,requestedAt:'2026-11-18T00:00:00Z',accountNumber:'1020002001',caseId:'c1',caseStatus:'open'}],
  schedules:{activeCount:0,items:[]},cases:[{id:'c1',status:'open',score:null,outcome:null,updatedAt:'2026-11-20T00:00:00Z',transactionId:'t1',amountCents:8500,counterparty:'Meridian',reasons:['Cited news names this payee.']}],scope:'Read-only staff view.'};
 const context={state,ui:{render:()=>{}},api:async route=>{requests.push(route);return route.startsWith('/admin/customers?')?list:detail;},esc,icon:()=>'',money:c=>'SGD '+(c/100).toFixed(2),fullDate:v=>v,shortDate:v=>v.slice(0,10),statusPill:s=>'<span>'+s+'</span>',
  captureSession:()=>()=>true,recoverSession:async()=>false,heading:(title,subtitle,actions)=>'<h1>'+esc(title)+'</h1><p>'+esc(subtitle)+'</p>'+actions,AbortController,URLSearchParams,FormData:class{constructor(form){this.form=form;}*[Symbol.iterator](){yield* Object.entries(this.form.values);}},window:{},console};
 vm.runInNewContext(source+';globalThis.frontend={customerAccountsPage,loadCustomerAccounts,customerAccountsControl};',context);
 const {frontend}=context;
 await frontend.loadCustomerAccounts({form:{values:{q:' harbour ',status:'approved'}}});
 assert.equal(requests[0],'/admin/customers?q=harbour&status=approved&page=1');
 let html=frontend.customerAccountsPage();
 for(const text of ['Customer accounts','Harbour &lt;Supplies&gt;','UEN 202600002B','SGD 1200.00','data-customer-id="2"','Open investigation cases'])assert.ok(html.includes(text),text);
 assert.ok(!html.includes('Harbour <Supplies>'),'names are escaped');
 assert.equal(await frontend.customerAccountsControl({dataset:{customerId:'2'}}),true);
 assert.equal(requests.at(-1),'/admin/customers/2');
 html=frontend.customerAccountsPage();
 for(const text of ['Read-only customer record','1020002001','Supplier invoice payment','data-customer-case="c1"','Cited news names this payee.','All customers'])assert.ok(html.includes(text),text);
 assert.equal(await frontend.customerAccountsControl({dataset:{customers:'back'}}),true);
 assert.match(frontend.customerAccountsPage(),/data-customer-id="2"/);
 state.route.page='overview';
 assert.equal(await frontend.customerAccountsControl({dataset:{customerId:'2'}}),false,'controls only act on the customer accounts page');
});
