'use strict';

const history=require('../history');
const {cents}=require('../ledger');
const {assertActor}=require('./reports');
const {requestedPeriod,withoutRecordText,normalizeDurations}=require('../assistant-period');
const {periodBalances}=require('../account-period-balances');
const {HttpError}=require('../../models/errors');
const businesses=require('../business');
const DAY=86400000;
// Forward windows ("over the next 30 days", "next month") describe a
// scheduled-payment projection. Balances for such questions are current ones.
const FORWARD_WINDOW=/\b(?:next|upcoming|coming|following)\s+(?:\d+\s+)?(?:days?|weeks?|months?)\b/i;
function rangeFor(message,now,{recordText,company,allowUnbounded=false}={}){
  const period=requestedPeriod(message,{now,recordText,company,allowUnbounded});
  if(!period.from)return null;
  const range=history.dateRange(new URLSearchParams(period)),today=new Date(now()+8*3600000).toISOString().slice(0,10);
  if(range.to>today||Date.parse(range.end)-Date.parse(range.start)>366*DAY)throw new HttpError(400,'Choose past or current dates spanning at most 366 days. Future balances require a scheduled-payment projection.');
  return range;
}
async function balances(db,user,message,{now=Date.now}={}){
  const readTime=now(),readNow=()=>readTime;
  // Undated questions keep the current-balance path. Potential dates need the
  // owned business label excluded before the reporting period is decided.
  try{if(!rangeFor(message,readNow))return null;}catch{if(FORWARD_WINDOW.test(normalizeDurations(message)))return null;}
  return history.snapshot(db,async client=>{
    await assertActor(client,user);
    const business=await businesses.own(client,user),range=rangeFor(message,readNow,{company:business?.legalName});
    if(!range)return null;
    const accounts=await periodBalances(client,user,range);
    const total=key=>cents(accounts.reduce((sum,a)=>sum+BigInt(a[key]),0n));
    return {business:business?{legalName:business.legalName}:null,period:{from:range.from,to:range.to,timeZone:'Asia/Singapore'},accounts,
      items:[{title:'Historical balance period',detail:range.from+' to '+range.to+' (inclusive, SGT); settled entries only'},
        {title:'Opening balance across your accounts',amountCents:total('openingBalanceCents')},
        {title:'Closing balance across your accounts',amountCents:total('closingBalanceCents')},
        {title:'Balance change during the period',amountCents:total('balanceChangeCents')},
        ...accounts.map(a=>({title:a.name,amountCents:a.closingBalanceCents,detail:'Period closing balance; account ending '+a.number.slice(-4)}))],actions:[]};
  });
}
async function search(db,user,args,message,{now=Date.now}={}){
  await assertActor(db,user);
  const range=rangeFor(message,now,{recordText:args.q,company:args.counterparty,allowUnbounded:true}),filters={...args,...(range?{from:range.from,to:range.to}:{})};
  for(const key of ['status','type'])if(filters[key]==='all')delete filters[key];
  if(filters.q){
    const q=filters.q.trim(),quoted=[...message.matchAll(/"([^"\r\n]*)"|'([^'\r\n]*)'|\u201c([^\u201d\r\n]*)\u201d|\u2018([^\u2019\r\n]*)\u2019/g)].some(m=>m.slice(1).some(value=>value?.toLowerCase().includes(q.toLowerCase())));
    const literal=quoted||withoutRecordText(message,{recordText:q})!==message||q.toLowerCase()===filters.counterparty?.toLowerCase();
    if(literal||!filters.textMatch)filters.textMatch=!literal&&/^[a-z]+(?:[ -][a-z]+)*$/i.test(q)?'words':'literal';
  }
  const period=range?{from:range.from,to:range.to,timeZone:'Asia/Singapore',dateBasis:filters.dateBasis==='activity'?'Completed date for settled payments; request date for pending or rejected payments.':'Receipt date'}:null;
  let result;try{result=await history.list(db,user,new URLSearchParams({...filters,pageSize:'20'}));}catch(error){
    if(error.code!=='TRANSACTION_COMPANY_AMBIGUOUS')throw error;
    return {needsClarification:true,clarificationType:'company',status:'ambiguous',period,filters,companies:error.companies,reason:error.message,
      items:[{title:'Choose the full recorded company name',detail:'These are separate recorded labels, not verified legal identities.'},...error.companies.map(title=>({title}))],
      actions:error.companies.map(company=>({type:'navigate',page:'activity',label:'View '+company,filters:{...filters,counterparty:company}}))};
  }
  if(result.counterparty)filters.counterparty=result.counterparty;
  return {total:result.pagination.total,totals:result.totals,period,filters,transactions:result.transactions,
    items:[{title:'Transaction period',detail:period?period.from+' to '+period.to+' (inclusive, SGT); '+period.dateBasis:'All recorded dates; no date filter applied.'},
      ...(filters.textMatch==='words'?[{title:'Search text',detail:'Matching word forms for '+filters.q+'. Quoted text and labelled references use literal matching.'}]:[]),
      ...(filters.externalOnly==='true'?[{title:'Chart receipt scope',detail:'External activity only; own-account transfers and opening funds excluded.'}]:[]),
      ...(filters.status||filters.type?[{title:'Transaction filters',detail:[filters.status&&'Status: '+({completed:'Completed',pending_review:'Awaiting review',rejected:'Rejected'}[filters.status]),filters.type&&'Type: '+({transfer:'Transfers',bill:'Bill payments',incoming:'Money in',outgoing:'Money out'}[filters.type])].filter(Boolean).join('; ')}]:[]),
      {title:'Matching transactions',detail:String(result.pagination.total)+' matching receipts; showing '+result.transactions.length+(result.pagination.total>result.transactions.length?'. Open Activity to view all matching records.':'.')},
      {title:'Completed money received in this search',amountCents:result.totals.incomeCents},
      {title:'Completed money paid in this search',amountCents:result.totals.outgoingCents},
      ...result.transactions.map(t=>({title:t.description,amountCents:t.amountCents,status:t.status,date:filters.dateBasis==='activity'?t.completedAt||t.requestedAt:t.createdAt,detail:t.counterparty}))],
    actions:[{type:'navigate',page:'activity',label:'View matching transactions',filters}]};
}
function balanceDisplay(results){
  // This is an application caption for already retrieved ledger cards, not a
  // substitute model assessment. Never recover a partial or unrelated result.
  if(!Array.isArray(results)||results.length!==1||!results[0]||!['get_accounts','get_finance_report'].includes(results[0].tool))return null;
  const {tool,value}=results[0];
  if(!value||value.needsClarification||value.complete===false||value.period?.timeZone!=='Asia/Singapore'||!Array.isArray(value.accounts)||!value.accounts.length||!Array.isArray(value.items))return null;
  try{const range=history.dateRange(new URLSearchParams(value.period));if(range.from!==value.period.from||range.to!==value.period.to)return null;}catch{return null;}
  let opening=0n,closing=0n;
  for(const a of value.accounts){
    if(!a||!Number.isSafeInteger(a.openingBalanceCents)||a.openingBalanceCents<0||!Number.isSafeInteger(a.closingBalanceCents)||a.closingBalanceCents<0||a.balanceChangeCents!==a.closingBalanceCents-a.openingBalanceCents)return null;
    opening+=BigInt(a.openingBalanceCents);closing+=BigInt(a.closingBalanceCents);
  }
  if(opening>BigInt(Number.MAX_SAFE_INTEGER)||closing>BigInt(Number.MAX_SAFE_INTEGER))return null;
  const metrics=tool==='get_accounts'?[['Opening balance across your accounts',opening],['Closing balance across your accounts',closing],['Balance change during the period',closing-opening]]:[['Period opening balance',opening],['Period closing balance',closing],['Period balance change',closing-opening]];
  if(metrics.some(([title,cents])=>{const cards=value.items.filter(item=>item?.title===title);return cards.length!==1||cards[0].amountCents!==Number(cents);}))return null;
  if(tool==='get_finance_report'&&(!value.totals||value.totals.openingBalanceCents!==Number(opening)||value.totals.closingBalanceCents!==Number(closing)||value.totals.balanceChangeCents!==Number(closing-opening)))return null;
  return 'Your verified opening and closing balances for the selected period are shown below. They reflect settled entries only; current available funds are shown separately when included in the report. [E1]';
}
module.exports={balances,search,balanceDisplay};
