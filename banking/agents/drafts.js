'use strict';

const { HttpError } = require('../../models/errors');
const ledger = require('../ledger');
const { assertActor } = require('./reports');
const {draftWarnings}=require('./funds');
const {additionalAmounts,hasForeignAmount}=require('../payment-input');
const MONTH_NAMES='jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const fields = ['kind','type','fromAccountId','toAccountNumber','billerId','reference','amount','description','scheduledAt','frequency'];
const object = v => v && typeof v === 'object' && !Array.isArray(v);

async function prepareDraft(db,user,input,{now=Date.now}={}) {
  await assertActor(db,user);
  if(!object(input) || Object.keys(input).some(k=>!fields.includes(k))) throw new HttpError(400,'Unsupported draft fields.');
  const draft=Object.fromEntries(Object.entries(input).map(([k,v])=>{if(typeof v!=='string' || v.length>150)throw new HttpError(400,'Invalid draft value.');return [k,v.trim()];}));
  if(!['transfer','bill','schedule'].includes(draft.kind))throw new HttpError(400,'Choose a transfer, bill or schedule draft.');
  const accounts=(await db.query("SELECT a.*,b.status AS business_status FROM accounts a LEFT JOIN businesses b ON b.id=a.business_id WHERE a.user_id=$1 AND a.status='active' ORDER BY a.id",[user.id])).rows;
  if(!accounts.length || accounts.some(a=>a.business_status!=='approved'))throw new HttpError(403,'An approved business account is required for payment drafts.');
  if(!draft.fromAccountId)draft.fromAccountId=String(accounts[0].id);
  const source=accounts.find(a=>String(a.id)===draft.fromAccountId);
  if(!source)throw new HttpError(404,'Owned savings account not found.');
  if(draft.kind==='schedule' && !draft.type)draft.type='transfer';
  const type=draft.kind==='schedule'?draft.type:draft.kind;
  if(!['transfer','bill'].includes(type))throw new HttpError(400,'Choose a valid scheduled payment type.');
  if(type==='bill'&&draft.description)throw new HttpError(400,'Bill payment forms support the biller and billing reference, but not an additional description. Remove the description before preparing this form.');
  const missing=[];
  let cents;
  if(!draft.amount)missing.push('amount');else{cents=ledger.parseAmount(draft.amount);draft.amount=(cents/100).toFixed(2);}
  if(type==='transfer'){
    if(!draft.toAccountNumber)missing.push('recipient account number');
    else if(!/^\d{10}$/.test(draft.toAccountNumber) || draft.toAccountNumber===source.number)throw new HttpError(400,'Choose a different 10-digit recipient account.');
  }else{
    const billers=(await db.query('SELECT id,name FROM billers')).rows;
    if(!draft.billerId)missing.push('biller');else if(!billers.some(b=>b.id===draft.billerId))throw new HttpError(400,'Choose a supported biller.');
    if(!draft.reference)missing.push('billing reference');
    else if(!/^[A-Za-z0-9 _./-]{3,64}$/.test(draft.reference))throw new HttpError(400,'Enter a billing reference of 3-64 characters.');
  }
  if(draft.kind==='schedule'){
    if(!draft.scheduledAt)missing.push('future date and time');
    else {
      if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(draft.scheduledAt) || !Number.isFinite(Date.parse(draft.scheduledAt)) || Date.parse(draft.scheduledAt)<=now())throw new HttpError(400,'Use a future ISO UTC date, for example 2026-12-01T02:00:00Z.');
      const normalized=draft.scheduledAt.replace(/(?:\.(\d{1,3}))?Z$/,(_,fraction='')=>`.${fraction.padEnd(3,'0')}Z`);
      if(new Date(draft.scheduledAt).toISOString()!==normalized)throw new HttpError(400,'Choose a real calendar date for the schedule.');
      draft.scheduledAt=new Date(draft.scheduledAt).toISOString();
    }
    if(!draft.frequency)missing.push('frequency (once, weekly or monthly)');
    else if(!['once','weekly','monthly'].includes(draft.frequency))throw new HttpError(400,'Choose once, weekly or monthly.');
  }
  if(draft.description && draft.description.length>100)draft.description=draft.description.slice(0,100);
  const warnings=cents>Number(source.balance_cents)?['The selected account currently has insufficient funds. Review the amount and funding before authorization.']:[];
  const {kind,...payload}=draft;
  return {kind,draft,complete:!missing.length,missing,warnings,fundingWarnings:draftWarnings(source,cents,{scheduled:kind==='schedule',now}),source:{id:String(source.id),name:source.name,balanceCents:Number(source.balance_cents)},
    requiresAuthorization:true,actions:missing.length?[]:[{type:kind==='schedule'?'draft_schedule':kind==='bill'?'draft_payment':'draft_transfer',label:'Review '+(kind==='bill'?'bill payment':kind)+' draft',draft:payload}]};
}

function ambiguity(field,count,message){const error=new HttpError(400,message);error.inputIssue={field,count};return error;}
function accountForms(value){
  const forms=new Set([value.trim().replace(/[.!?,;]+$/,'').replace(/\s+/g,' ').toLowerCase()]);
  for(const text of forms){
    const prefix=text.replace(/^(?:(?:my|the|account(?:\s+number)?)\s+)+/,'');
    const suffix=text.replace(/(?:\s*[,;]\s*|\s+)(?:account|instead|please|rather)$/,'').trim().replace(/[.!?,;]+$/,'');
    if(prefix)forms.add(prefix);if(suffix)forms.add(suffix);
  }
  return forms;
}
function matchingAccounts(value,accounts){const forms=accountForms(value);return accounts.filter(a=>forms.has(a.name.trim().replace(/\s+/g,' ').toLowerCase())||forms.has(a.number));}
function extractDraft(message,previous={},accounts=[],billers=[],{now=Date.now}={}){
  const text=message.trim();
  const reference=text.match(/\b(?:with\s+)?(?:ref(?:erence)?)\s+("[^"\r\n]*"[.!?,;]?|'[^'\r\n]*'[.!?,;]?|.+?)(?=\s+(?:from|use|using|starting|tomorrow|at|on|once|weekly|monthly|description(?=\s+["'])|(?:daily|everyday|nightly|hourly|fortnightly|biweekly|bimonthly|quarterly|yearly|annually|weekdays|weekends|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|yesterday)(?!-)|(?:next|this|coming|following)(?=\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|day|week|month|year)\b)|(?:and(?:\s+(?:then|also))?|then|also|plus)(?=\s+(?:(?:transfer|send|move|pay)\s+)?(?:SGD\s*|S\$\s*|\$\s*)?[-+\d])|(?:each|every|twice|thrice)(?=\s+(?:\d|one\b|two\b|three\b|other\b|a\b|per\b|day\b|week\b|month\b|weekday\b))|(?:\d+|one|two|three|four|five|six)\s+times?)\b|$)/i);
  // References are labels, even when they contain words such as MONTHLY or
  // "from Operating savings". Read financial instructions outside that field.
  const referenceFree=reference?text.slice(0,reference.index)+' [label] '+text.slice(reference.index+reference[0].length):text;
  const descriptions=[...referenceFree.matchAll(/\bdescription\s+(?:"([^"\r\n]*)"|'([^'\r\n]*)')/gi)];
  const notes=[...new Set(descriptions.map(match=>(match[1]??match[2]).trim()))];
  if(notes.length>1)throw new HttpError(400,'Provide a single description for this payment.');
  if(notes.some(note=>note.length>100))throw new HttpError(400,'Use a payment description of at most 100 characters.');
  const instructions=referenceFree.replace(/\bdescription\s+(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,'[label]');
  if(/\b(?:and(?:\s+(?:then|also))?|then|also|plus)\s+(?:(?:transfer|send|move|pay)\s+)?(?:SGD\s*|S\$\s*|\$\s*)?[-+\d][\d,.]*\s+to\b/i.test(instructions))throw new HttpError(400,'Prepare one payment at a time; repeat a single payment with its amount and recipient.');
  const targetClauses=[...instructions.matchAll(/\bto\s+(.+?)(?=\s+(?:then|also|from|use|using|for|with|reference|ref|at|on|starting|tomorrow|once|weekly|monthly|\[label)\b|$)/gi)];
  const destinations=new Set(targetClauses.flatMap(match=>[...matchingAccounts(match[1],accounts).map(a=>a.number),...[...match[1].matchAll(/\b\d{10}\b/g)].map(number=>number[0])]));
  if(destinations.size>1)throw new HttpError(400,'Prepare one payment with a single recipient at a time.');
  // A named account such as "Daily expenses" is a label, not recurrence.
  const accountTiming=accounts.reduce((value,account)=>{
    const name=account.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return value.replace(new RegExp('(\\b(?:from|use|using|to)\\s+(?:(?:my|the|account(?:\\s+number)?)\\s+)*)'+name+'(?=$|[.!?,;]|\\s+(?:account|instead|please|to|from|use|using|for|at|on|starting|tomorrow|once|weekly|monthly)\\b)','gi'),'$1[label]');
  },instructions);
  const timingText=billers.reduce((value,biller)=>{
    const name=biller.name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return value.replace(new RegExp('(^|[^\\p{L}\\p{N}_])'+name+'(?=$|[^\\p{L}\\p{N}_])','giu'),'$1[label]');
  },accountTiming);
  const unresolvedTiming=timingText.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z\b/g,'[date]');
  const unsupportedDate=/\b\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight|yesterday)\b|\b(?:next|this|coming|following)\s+(?:day|week|month|year|morning|afternoon|evening|night)\b|\b(?:in|after)\s+(?:\d+|a|an|one|two|three)\s+(?:minutes?|hours?|days?|weeks?|months?|years?)\b|\b(?:on\s+|\d{1,2}(?:st|nd|rd|th)?\s+)(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(unresolvedTiming);
  const unsupportedClock=!/\btomorrow\b/i.test(unresolvedTiming)&&/\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b|\b(?:at|around|by)\s+(?:\d{1,2}|noon|midnight)\b/i.test(unresolvedTiming);
  const otherCalendarDate=new RegExp('\\b(?:in|during|of)\\s+(?:'+MONTH_NAMES+')\\b|\\b(?:'+MONTH_NAMES+')\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b(?:next|this|coming|following)\\s+(?:business|working|calendar)\\s+day\\b|\\b(?:by|at|on)\\s+(?:the\\s+)?end\\s+of\\s+(?:(?:this|next|the)\\s+)?(?:week|month|year)\\b','i').test(unresolvedTiming);
  if(unsupportedDate||unsupportedClock||otherCalendarDate)throw new HttpError(400,'Specify the payment date and time using tomorrow at HH:MM in Singapore, or a future ISO UTC date and time. Timing cannot be omitted from this request.');
  if(hasForeignAmount(instructions))throw new HttpError(400,'Payment drafts support SGD only. Specify one SGD amount.');
  const recurrencePhrases=[...timingText.matchAll(/\b(?:each|every)\s+(?:(?:\d+|one|two|three|four|five|six|other)\s+)?(?:(?:business|working|calendar)\s+)?(?:days?|weeks?|months?|quarters?|years?|hours?|minutes?)\b/gi)];
  if(recurrencePhrases.some(match=>!/^(?:each|every)\s+(?:week|month)$/i.test(match[0])) || /\b(?:daily|everyday|nightly|hourly|fortnightly|bi[ -]?weekly|bi[ -]?monthly|quarterly|yearly|annually|semi[ -]?annually|weekdays?|weekends?)\b|\b(?:twice|thrice|(?:\d+|one|two|three|four|five|six)\s+times?)\s+(?:a|per|each|every)\s+(?:day|week|month|quarter|year)\b/i.test(timingText))throw new HttpError(400,'Choose a supported recurrence: once, weekly or monthly.');
  const oncePer=timingText.match(/\bonce\s+(?:a|per|each|every)\s+(\w+)\b/i);
  if(oncePer&&!/^(?:weeks?|months?)$/i.test(oncePer[1]))throw new HttpError(400,'Choose a single payment, weekly or monthly recurrence.');
  const cadences=[...timingText.matchAll(/\b(once\s+(?:a|per|each|every)\s+(?:weeks?|months?)|(?:each|every)\s+(?:week|month)|one[ \u2010-\u2014-]?(?:off|time)|once|weekly|monthly)\b/gi)].map(match=>match[1].toLowerCase());
  const frequencies=cadences.map(cadence=>cadence.includes('week')?'weekly':cadence.includes('month')?'monthly':cadence.startsWith('one')?'once':cadence);
  const frequencyCount=new Set(frequencies).size;
  if(frequencyCount>1)throw ambiguity('frequency',frequencyCount,'Choose one payment frequency: once, weekly or monthly.');
  const frequency=frequencies[0];
  const schedule=/\b(?:schedule|scheduled)\b/i.test(timingText)||['weekly','monthly'].includes(frequency);
  const payment=/\b(?:pay|payment|bill)\b/i.test(instructions) && !/\btransfer\b/i.test(instructions);
  let draft={...previous};
  if(notes.length)draft.description=notes[0];
  if(!draft.kind)draft.kind=schedule?'schedule':payment?'bill':'transfer';
  if(schedule && draft.kind!=='schedule'){draft.type=draft.kind;draft.kind='schedule';}
  // Read the whole monetary token before validating it. Matching a valid prefix
  // would turn 1,000.50 into 1 or silently truncate excessive decimal places.
  const explicit=[...instructions.matchAll(/(?:\bSGD\s*|S\$\s*|\$\s*|\bamount(?:\s+(?:is|of))?\s*(?=[-+\d]))([^\s]+)/gi)];
  const numeric=explicit[0] || instructions.match(/(?:\b(?:SGD|amount)\s*|S\$\s*|\$\s*)([^\s]+)/i)
    || instructions.match(/^(?:please\s+)?(?:transfer|send|move|pay)\s+([-+\d][^\s]*)/i)
    || (!/^\d{10}$/.test(instructions) && instructions.match(/^([-+\d][\d.,eE+-]*)$/));
  if(numeric){
    const matches=explicit.length?explicit:[numeric];
    const amounts=matches.flatMap(match=>[match[1],...additionalAmounts(instructions,match)]).map(value=>{
      const token=value.replace(/[!?]+$/,'').replace(/[,;]$/,'');
      if(!/^(?:\d{1,11}|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(token))throw new HttpError(400,'Enter a valid SGD amount with no more than two decimal places.');
      const amount=token.replace(/,/g,'');ledger.parseAmount(amount);return amount;
    });
    const amountCount=new Set(amounts.map(ledger.parseAmount)).size;
    if(amountCount>1)throw ambiguity('amount',amountCount,'Specify one unambiguous SGD payment amount.');
    draft.amount=amounts[0];
  }
  const sourceText=instructions.match(/\b(?:from|use|using)\s+(.+?)(?=\s+(?:to|for|at|on|starting|tomorrow|once|weekly|monthly|\[label|(?:with\s+)?ref(?:erence)?)\b|$)/i)?.[1];
  if(sourceText){
    const matches=matchingAccounts(sourceText,accounts);
    if(matches.length!==1)throw new HttpError(400,'Choose an unambiguous owned source account by name or account number.');
    draft.fromAccountId=String(matches[0].id);
  }
  const numberedTargets=[...instructions.matchAll(/\bto\s+(\d{10})(?=$|\s|[.!?,;](?=$|\s))/gi)].map(match=>match[1]);
  if(new Set(numberedTargets).size>1)throw new HttpError(400,'Choose an unambiguous destination account number.');
  const targetText=numberedTargets[0] || instructions.match(/\bto\s+(.+?)(?=\s+(?:from|use|using|for|with|reference|ref|at|on|starting|tomorrow|once|weekly|monthly|\[label)\b|$)/i)?.[1] || (/^\d{10}$/.test(text)?text:null);
  if(targetText){
    const forms=accountForms(targetText),owned=matchingAccounts(targetText,accounts);
    delete draft.toAccountNumber;
    if(owned.length>1)throw new HttpError(400,'Choose an unambiguous destination account number.');
    if(owned.length===1)draft.toAccountNumber=owned[0].number;
    else {const numbers=[...forms].filter(value=>/^\d{10}$/.test(value));if(numbers.length===1)draft.toAccountNumber=numbers[0];}
  }
  const lower=instructions.toLowerCase();
  const namedBillers=billers.filter(b=>{
    const name=b.name.toLowerCase();let at=-1;
    while((at=lower.indexOf(name,at+1))!==-1)if(!/[\p{L}\p{N}_]/u.test(lower[at-1]||'')&&!/[\p{L}\p{N}_]/u.test(lower[at+name.length]||''))return true;
    return false;
  });
  if(namedBillers.length>1)throw new HttpError(400,'Choose an unambiguous supported biller.');
  const biller=namedBillers[0];
  if(biller)draft.billerId=biller.id;
  if(draft.kind==='schedule'&&!draft.type)draft.type=draft.toAccountNumber?'transfer':biller||payment?'bill':'transfer';
  if(reference){const value=reference[1].trim(),quoted=value.match(/^(["'])(.*)\1[.!?,;]?$/);draft.reference=quoted?quoted[2]:value.replace(/[!?;,]+$/,'');}
  const dates=[...timingText.matchAll(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z\b/g)];
  const dateCount=new Set(dates.map(match=>Date.parse(match[0]))).size;
  if(dateCount>1)throw ambiguity('date',dateCount,'Specify one unambiguous scheduled date and time.');
  const date=dates[0];
  if(date)draft.scheduledAt=date[0];
  if(/\btomorrow\b/i.test(timingText)){
    if(date)throw new HttpError(400,'Choose either tomorrow or an explicit UTC date, not both.');
    const tomorrow=new Date(now()+86400000);
    const sg=new Date(tomorrow.getTime()+8*3600000).toISOString().slice(0,10);
    const clock=timingText.match(/\btomorrow\s+(?:(at)\s+)?(\S+)(?:\s+(am|pm)\b)?/i);
    const clockToken=clock?.[2].replace(/[.,!?]$/,'');
    const explicit=clock && (clock[1] || /^\d/.test(clockToken));
    const time=explicit?(clockToken+(clock[3] || '')).match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?$/i):null;
    let hour=9,minute=0;
    if(/^(?:noon|midnight)$/i.test(clockToken||'')&&!clock?.[3])hour=/^noon$/i.test(clockToken)?12:0;
    else if(time){hour=Number(time[1]);minute=Number(time[2] || 0);if(minute>59 || (time[3]?hour<1 || hour>12:hour>23))throw new HttpError(400,'Choose a valid time for tomorrow in Singapore.');if(time[3])hour=hour%12+(/pm/i.test(time[3])?12:0);}
    else if(explicit || /\btomorrow\s+(?:at\b|(?:in\s+the\s+)?(?:morning|afternoon|evening|night|noon|midnight)\b)/i.test(timingText))throw new HttpError(400,'Use a valid time such as tomorrow at 15:30.');
    draft.scheduledAt=new Date(sg+'T'+String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0')+':00+08:00').toISOString();
  }
  if(draft.scheduledAt&&draft.kind!=='schedule'){draft.type=draft.kind;draft.kind='schedule';}
  if(frequency)draft.frequency=frequency;
  return draft;
}
module.exports={prepareDraft,extractDraft};
