'use strict';
// Read-only bank staff review of customer and business accounts. Listing is
// not audited; opening one customer's record is written to the audit log.
const {HttpError}=require('../models/errors');
const {assertActor}=require('./agents/reports');
const iso=value=>new Date(value).toISOString();
const STATUSES=['all','approved','pending_review','rejected','none'];
const PAGE_SIZE=20,DAY=86400000;
const CUSTOMER="(u.role='customer' OR b.id IS NOT NULL)";
const OPENING="NOT(t.type='credit' AND (t.reference='DEMO-OPENING' OR lower(btrim(t.description))='opening balance'))";
const SCOPE='Read-only bank staff view. Customer details cannot be changed here, and opening a customer record is written to the audit log.';

function parameters(params){
  for(const key of params.keys())if(!['q','status','page'].includes(key)||params.getAll(key).length!==1)throw new HttpError(400,'Unsupported or duplicate customer filter.');
  const q=(params.get('q')||'').trim().replace(/\s+/g,' ');
  if(q.length>100)throw new HttpError(400,'Use a customer search of at most 100 characters.');
  const status=params.get('status')||'all';
  if(!STATUSES.includes(status))throw new HttpError(400,'Choose a supported business status.');
  const page=params.get('page')||'1';
  if(!/^[1-9]\d{0,4}$/.test(page))throw new HttpError(400,'Choose a valid page.');
  return {q,status,page:Number(page)};
}

async function list(db,user,params=new URLSearchParams(),{now=Date.now}={}){
  const p=parameters(params);
  return db.transaction(async client=>{
    await assertActor(client,user,{admin:true});
    const values=[p.status,'%'+p.q.replace(/[\\%_]/g,v=>'\\'+v)+'%',p.q];
    const base=`FROM users u LEFT JOIN businesses b ON b.primary_user_id=u.id WHERE ${CUSTOMER}
      AND ($1='all' OR ($1='none' AND b.id IS NULL) OR b.status=$1)
      AND ($3='' OR u.name ILIKE $2 ESCAPE '\\' OR u.email ILIKE $2 ESCAPE '\\' OR b.legal_name ILIKE $2 ESCAPE '\\' OR b.registration_number ILIKE $2 ESCAPE '\\'
        OR EXISTS(SELECT 1 FROM accounts sa WHERE sa.user_id=u.id AND sa.number=$3))`;
    const total=Number((await client.query('SELECT count(*) AS total '+base,values)).rows[0].total);
    const totalPages=Math.max(1,Math.ceil(total/PAGE_SIZE)),page=Math.min(p.page,totalPages);
    const rows=(await client.query(`SELECT u.id::text,u.name,u.email,u.created_at,b.legal_name,b.registration_number,b.industry,b.status AS business_status,
      (SELECT count(*) FROM accounts a WHERE a.user_id=u.id AND a.status='active')::int AS active_accounts,
      (SELECT count(*) FROM accounts a WHERE a.user_id=u.id)::int AS accounts,
      (SELECT COALESCE(sum(a.balance_cents),0) FROM accounts a WHERE a.user_id=u.id AND a.status='active')::text AS balance,
      (SELECT max(t.requested_at) FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=u.id AND ${OPENING}) AS last_activity,
      (SELECT count(*) FROM fraud_cases c JOIN transactions t ON t.id=c.transaction_id JOIN accounts a ON a.id=t.account_id WHERE a.user_id=u.id AND c.status<>'closed')::int AS open_cases,
      (SELECT count(*) FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=u.id AND t.status='pending_review')::int AS pending_reviews
      ${base} ORDER BY lower(COALESCE(b.legal_name,u.name)),u.id LIMIT ${PAGE_SIZE} OFFSET $4`,[...values,(page-1)*PAGE_SIZE])).rows;
    const totals=(await client.query(`SELECT count(*)::int AS customers,
      count(*) FILTER(WHERE b.status='approved')::int AS approved,count(*) FILTER(WHERE b.status='pending_review')::int AS pending,count(*) FILTER(WHERE b.status='rejected')::int AS rejected,
      COALESCE(sum((SELECT count(*) FROM accounts a WHERE a.user_id=u.id AND a.status='active')),0)::int AS active_accounts,
      COALESCE(sum((SELECT COALESCE(sum(a.balance_cents),0) FROM accounts a WHERE a.user_id=u.id AND a.status='active')),0)::text AS balance,
      COALESCE(sum((SELECT count(*) FROM fraud_cases c JOIN transactions t ON t.id=c.transaction_id JOIN accounts a ON a.id=t.account_id WHERE a.user_id=u.id AND c.status<>'closed')),0)::int AS open_cases
      FROM users u LEFT JOIN businesses b ON b.primary_user_id=u.id WHERE ${CUSTOMER}`)).rows[0];
    return {
      customers:rows.map(row=>({id:row.id,name:row.name,email:row.email,createdAt:iso(row.created_at),
        business:row.legal_name?{legalName:row.legal_name,registrationNumber:row.registration_number,industry:row.industry,status:row.business_status}:null,
        accountCount:row.accounts,activeAccountCount:row.active_accounts,balanceCents:Number(row.balance),lastActivityAt:row.last_activity?iso(row.last_activity):null,
        openCaseCount:row.open_cases,pendingReviewCount:row.pending_reviews})),
      totals:{customers:totals.customers,approved:totals.approved,pending:totals.pending,rejected:totals.rejected,activeAccounts:totals.active_accounts,balanceCents:Number(totals.balance),openCases:totals.open_cases},
      pagination:{page,pageSize:PAGE_SIZE,total,totalPages},filters:{q:p.q,status:p.status},generatedAt:iso(now()),scope:SCOPE};
  },{isolation:'REPEATABLE READ',readOnly:true});
}

async function detail(db,user,id,{now=Date.now,ip=null}={}){
  if(typeof id!=='string'||!/^[1-9]\d{0,18}$/.test(id))throw new HttpError(400,'Choose a valid customer.');
  return db.transaction(async client=>{
    const actor=await assertActor(client,user,{admin:true});
    const row=(await client.query(`SELECT u.id::text,u.name,u.email,u.created_at,(m.enabled_at IS NOT NULL) AS mfa_enabled,
      b.legal_name,b.registration_number,b.country,b.legal_form,b.industry,b.registered_address,b.status AS business_status,b.created_at AS business_created_at
      FROM users u LEFT JOIN businesses b ON b.primary_user_id=u.id LEFT JOIN user_mfa m ON m.user_id=u.id WHERE u.id=$1 AND ${CUSTOMER}`,[id])).rows[0];
    if(!row)throw new HttpError(404,'Customer not found.');
    const accounts=(await client.query("SELECT id::text,name,number,product_type,status,balance_cents::text,opening_balance_cents::text,created_at FROM accounts WHERE user_id=$1 ORDER BY (status='active') DESC,id",[id])).rows;
    const since=iso(now()-30*DAY);
    const activity=(await client.query(`SELECT COALESCE(sum(t.amount_cents) FILTER(WHERE t.status='completed' AND t.amount_cents>0 AND NOT t.internal),0)::text AS received,
      COALESCE(sum(-t.amount_cents) FILTER(WHERE t.status='completed' AND t.amount_cents<0 AND NOT t.internal),0)::text AS paid,
      count(*) FILTER(WHERE t.status='completed')::int AS completed,count(*) FILTER(WHERE t.status='pending_review')::int AS pending,count(*) FILTER(WHERE t.status='rejected')::int AS rejected
      FROM transactions t JOIN accounts a ON a.id=t.account_id WHERE a.user_id=$1 AND COALESCE(t.completed_at,t.requested_at)>=$2 AND ${OPENING}`,[id,since])).rows[0];
    const transactions=(await client.query(`SELECT t.id,t.type,t.description,t.counterparty,t.amount_cents::text,t.status,t.internal,t.requested_at,a.number AS account_number,c.id AS case_id,c.status AS case_status
      FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN fraud_cases c ON c.transaction_id=t.id WHERE a.user_id=$1 ORDER BY t.requested_at DESC,t.id DESC LIMIT 10`,[id])).rows;
    const schedules=(await client.query(`SELECT s.id,s.type,s.amount_cents::text,s.frequency,s.next_run_at,s.payload_json->>'reference' AS reference,COALESCE(bl.name,s.payload_json->>'number') AS payee,
      count(*) OVER()::int AS total FROM scheduled_payments s LEFT JOIN billers bl ON bl.id=s.payload_json->>'billerId' WHERE s.user_id=$1 AND s.status='active' ORDER BY s.next_run_at NULLS LAST,s.id LIMIT 10`,[id])).rows;
    const cases=(await client.query(`SELECT c.id,c.status,c.score,c.outcome,c.updated_at,t.id AS transaction_id,t.amount_cents::text,t.counterparty,s.evidence_json->'signals' AS signals
      FROM fraud_cases c JOIN transactions t ON t.id=c.transaction_id JOIN accounts a ON a.id=t.account_id JOIN fraud_screenings s ON s.id=c.screening_id
      WHERE a.user_id=$1 ORDER BY (c.status<>'closed') DESC,c.updated_at DESC LIMIT 10`,[id])).rows;
    await client.query("INSERT INTO audit_log(actor_id,target_user_id,event_type,ip_address,metadata,created_at) VALUES($1,$2,'admin.customer_viewed',$3,$4,$5)",[actor.id,id,ip,{view:'customer_accounts'},iso(now())]);
    return {
      customer:{id:row.id,name:row.name,email:row.email,createdAt:iso(row.created_at),mfaEnabled:Boolean(row.mfa_enabled)},
      business:row.legal_name?{legalName:row.legal_name,registrationNumber:row.registration_number,country:row.country,legalForm:row.legal_form,industry:row.industry,registeredAddress:row.registered_address,status:row.business_status,createdAt:iso(row.business_created_at)}:null,
      accounts:accounts.map(a=>({id:a.id,name:a.name,number:a.number,productType:a.product_type,status:a.status,balanceCents:Number(a.balance_cents),openingBalanceCents:Number(a.opening_balance_cents),createdAt:iso(a.created_at)})),
      activity30:{from:since,to:iso(now()),receivedCents:Number(activity.received),paidCents:Number(activity.paid),completedCount:activity.completed,pendingCount:activity.pending,rejectedCount:activity.rejected},
      recentTransactions:transactions.map(t=>({id:t.id,type:t.type,description:t.description,counterparty:t.counterparty,amountCents:Number(t.amount_cents),status:t.status,internal:t.internal,requestedAt:iso(t.requested_at),accountNumber:t.account_number,caseId:t.case_id||null,caseStatus:t.case_status||null})),
      schedules:{activeCount:schedules[0]?.total||0,items:schedules.map(s=>({id:s.id,type:s.type,amountCents:Number(s.amount_cents),frequency:s.frequency,nextRunAt:s.next_run_at?iso(s.next_run_at):null,payee:s.payee||'',reference:s.reference||''}))},
      cases:cases.map(c=>({id:c.id,status:c.status,score:c.score,outcome:c.outcome,updatedAt:iso(c.updated_at),transactionId:c.transaction_id,amountCents:-Number(c.amount_cents),counterparty:c.counterparty,reasons:(Array.isArray(c.signals)?c.signals:[]).map(s=>s?.message).filter(m=>typeof m==='string').slice(0,3)})),
      viewedAt:iso(now()),scope:SCOPE};
  });
}

module.exports={list,detail,STATUSES};
