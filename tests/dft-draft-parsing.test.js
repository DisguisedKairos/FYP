'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {extractDraft}=require('../banking/agents/drafts');
const accounts=[{id:'1',name:'Operating savings',number:'1088800101'},{id:'2',name:'Liquidity reserve',number:'1088800102'}];
const parse=(text,previous={})=>extractDraft(text,previous,accounts,[{id:'pub',name:'PUB'}],{now:()=>Date.parse('2026-10-24T08:00:00Z')});
test('Assistant preserves grouped currency amounts and refuses malformed decimal tokens',()=>{
  assert.equal(parse('Transfer SGD 1,000.50 to 1088800201').amount,'1000.50');
  assert.equal(parse('Pay 12,000 to PUB reference INV-1').amount,'12000');
  for(const token of ['10.005','1,00.50','1e3','-5','100.00.5'])assert.throws(()=>parse('Transfer '+token+' to 1088800201'),e=>e.status===400,token);
  assert.equal(parse('1088800201',{kind:'transfer',amount:'25.00'}).amount,'25.00');
});
test('Assistant never silently replaces an explicit unknown source with the first account',()=>{
  assert.throws(()=>parse('Transfer SGD 5 from Unknown account to 1088800201'),e=>e.status===400);
  assert.equal(parse('Transfer SGD 5 from Liquidity reserve to Operating savings').fromAccountId,'2');
  assert.equal(parse('Transfer SGD 5 from Liquidity reserve to Operating savings').toAccountNumber,'1088800101');
  assert.equal(parse('to Unknown business',{kind:'transfer',toAccountNumber:'1088800201'}).toAccountNumber,undefined);
});
test('Explicit tomorrow time is interpreted in Singapore and ambiguous dates are refused',()=>{
  assert.equal(parse('Schedule transfer SGD 5 to 1088800201 tomorrow at 15:30 once').scheduledAt,'2026-10-25T07:30:00.000Z');
  assert.equal(parse('Schedule transfer SGD 5 to 1088800201 tomorrow at 12 am once').scheduledAt,'2026-10-24T16:00:00.000Z');
  assert.throws(()=>parse('Schedule transfer SGD 5 tomorrow at 25:30 once'),e=>e.status===400);
  for(const time of ['9.30','15:300','9pmfoo','noon pm','afternoon'])assert.throws(()=>parse('Schedule transfer SGD 5 tomorrow at '+time+' once'),e=>e.status===400,time);
  assert.throws(()=>parse('Schedule transfer SGD 5 tomorrow at 2030-01-01T01:00:00Z once'),e=>e.status===400);
});

test('Punctuated billing drafts preserve the owned source, reference and unambiguous Singapore clock',()=>{
 for(const punctuation of [',',';'])for(const reference of ['RP-C300','"RP-C300"',"'RP-C300'"]){
  const draft=parse('Please put together a monthly PUB payment form for SGD 5.00'+punctuation+' from 1088800101'+punctuation+' reference '+reference+punctuation+' starting tomorrow at noon.');
  assert.equal(draft.kind,'schedule');assert.equal(draft.type,'bill');assert.equal(draft.billerId,'pub');assert.equal(draft.fromAccountId,'1');
  assert.equal(draft.amount,'5.00');assert.equal(draft.reference,'RP-C300');assert.equal(draft.frequency,'monthly');assert.equal(draft.scheduledAt,'2026-10-25T04:00:00.000Z');
 }
 assert.equal(parse('Prepare a once transfer of SGD 5 to 1088800201 tomorrow at midnight').scheduledAt,'2026-10-24T16:00:00.000Z');
 assert.throws(()=>parse('Prepare a bill of SGD 5 from Unknown account, reference RP-C300 starting tomorrow at noon'),e=>e.status===400);
 for(const token of ['5,,','5.001,','1,00.50;'])assert.throws(()=>parse('Transfer SGD '+token+' from 1088800101 to 1088800201'),e=>e.status===400);
});

test('One-off and one-time requests retain their explicit single-payment recurrence and future form',()=>{
 for(const cadence of ['one-off','one time','one-time','one\u2011off','one\u2013time']){
  const draft=parse('Please prepare a '+cadence+' transfer of SGD 5 from 1088800101 to 1088800201 tomorrow at 9am.',{kind:'transfer'});
  assert.equal(draft.kind,'schedule');assert.equal(draft.type,'transfer');assert.equal(draft.frequency,'once');
  assert.equal(draft.scheduledAt,'2026-10-25T01:00:00.000Z');assert.equal(draft.fromAccountId,'1');assert.equal(draft.toAccountNumber,'1088800201');assert.equal(draft.amount,'5');
 }
 const scheduled=parse('Prepare a transfer of SGD 5 to 1088800201 at 2026-10-25T01:00:00Z once',{kind:'transfer'});
 assert.equal(scheduled.kind,'schedule');assert.equal(scheduled.frequency,'once');
 assert.equal(parse('Schedule a transfer of SGD 5 to 1088800201 tomorrow').frequency,undefined,'An unspecified recurrence still needs clarification');
});

test('Quoted billing references do not create payment dates or recurrence',()=>{
 for(const reference of ['TOMORROW','WEEKLY','ONE-TIME']){
  const draft=parse('Prepare a PUB bill payment of SGD 5 from 1088800101 with reference "'+reference+'".');
  assert.equal(draft.kind,'bill');assert.equal(draft.reference,reference);assert.equal(draft.scheduledAt,undefined);assert.equal(draft.frequency,undefined);
 }
});

test('Source selection and named recipients survive ordinary payment-field ordering',()=>{
 for(const source of ['using Liquidity reserve','use Liquidity reserve','from Liquidity reserve']){
  const draft=parse('Prepare a transfer of SGD 5 to 1088800201 '+source);
  assert.equal(draft.fromAccountId,'2',source);assert.equal(draft.toAccountNumber,'1088800201');
 }
 const reordered=parse('Transfer SGD 5 to Liquidity reserve from Operating savings');
 assert.equal(reordered.fromAccountId,'1');assert.equal(reordered.toAccountNumber,'1088800102');
 assert.throws(()=>parse('Transfer SGD 5 to 1088800201 using Unknown account'),e=>e.status===400);
});

test('Unquoted billing references cannot alter payment recurrence, dates or source selection',()=>{
 for(const reference of ['MONTHLY-2026','TOMORROW-2026','PUBLIC-ONCE']){
  const draft=parse('Prepare a PUB bill of SGD 5 using Liquidity reserve reference '+reference);
  assert.equal(draft.kind,'bill');assert.equal(draft.fromAccountId,'2');assert.equal(draft.reference,reference);
  assert.equal(draft.scheduledAt,undefined);assert.equal(draft.frequency,undefined);
 }
 const scheduled=parse('Prepare a PUB bill of SGD 5 reference MONTHLY-2026 using Liquidity reserve starting tomorrow at noon monthly');
 assert.equal(scheduled.reference,'MONTHLY-2026');assert.equal(scheduled.fromAccountId,'2');assert.equal(scheduled.frequency,'monthly');assert.equal(scheduled.scheduledAt,'2026-10-25T04:00:00.000Z');
 const quoted=parse('Prepare a PUB bill of SGD 5 reference "from Operating savings" using Liquidity reserve');
 assert.equal(quoted.fromAccountId,'2');assert.equal(quoted.reference,'from Operating savings');
 const transfer=parse('Send SGD 5 to 1088800201 reference INV-1');assert.equal(transfer.kind,'transfer');assert.equal(transfer.reference,'INV-1');
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference TRANSFER-INV').kind,'bill');
});

test('Biller names match complete names outside reference fields and ambiguous choices need clarification',()=>{
 assert.equal(parse('Prepare a bill of SGD 5 to Republic Energy reference INV-1').billerId,undefined);
 assert.equal(parse('Prepare a bill of SGD 5 reference PUBLIC-INV-1').billerId,undefined);
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference INV-1').billerId,'pub');
 assert.throws(()=>extractDraft('Prepare a bill of SGD 5 to PUB or Singtel reference INV-1',{},accounts,[{id:'pub',name:'PUB'},{id:'singtel',name:'Singtel'}]),e=>e.status===400);
});

test('Conflicting amounts, currencies, recurrences and explicit dates cannot silently select the first instruction',()=>{
 for(const text of [
  'Prepare a transfer of SGD 5 or SGD 50 to 1088800201',
  'Prepare a transfer of SGD 5 to 1088800201 weekly or monthly starting tomorrow',
  'Schedule a transfer of SGD 5 to 1088800201 on 2026-10-25T01:00:00Z or 2026-10-26T01:00:00Z once',
  'Prepare a transfer of USD 5 to 1088800201',
  'Prepare a transfer of SGD 5 or EUR 50 to 1088800201'
 ])assert.throws(()=>parse(text),e=>e.status===400,text);
 assert.equal(parse('Prepare a transfer of SGD 5 to 1088800201; the amount is SGD 5').amount,'5');
 assert.equal(parse('Schedule SGD 5 to 1088800201 at 2026-10-25T01:00:00Z, repeating 2026-10-25T01:00:00.000Z once').scheduledAt,'2026-10-25T01:00:00Z');
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference "SGD 50 MONTHLY"').kind,'bill');
});

test('Unsupported recurrence cannot become an immediate or differently recurring payment',()=>{
 for(const recurrence of ['daily','every day','every weekday','fortnightly','biweekly','quarterly','annually','every other week','every 2 weeks','every two months','twice a month','two times per week','weekly and daily']){
  assert.throws(()=>parse('Prepare a transfer of SGD 5 to 1088800201 '+recurrence),e=>e.status===400&&/once|weekly|monthly|recurrence/i.test(e.message),recurrence);
 }
 const labeled=[...accounts,{id:'3',name:'Daily expenses',number:'1088800103'},{id:'4',name:'Quarterly reserve',number:'1088800104'}];
 for(const name of ['Daily expenses','Quarterly reserve']){
  const draft=extractDraft('Prepare a transfer of SGD 5 from '+name+' to 1088800201',{},labeled,[]);
  assert.equal(draft.kind,'transfer');assert.equal(draft.fromAccountId,name==='Daily expenses'?'3':'4');
 }
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference "DAILY-2026"').kind,'bill');
 for(const recurrence of ['daily','every day','every 2 weeks','fortnightly','two times per month'])assert.throws(()=>parse('Prepare a PUB bill of SGD 5 reference INV-1 '+recurrence),e=>e.status===400,recurrence);
 for(const reference of ['DAILY-2026','INV DAILY-2026','INV-FORTNIGHTLY'])assert.equal(parse('Prepare a PUB bill of SGD 5 reference '+reference).reference,reference);
});

test('Amount alternatives without a repeated currency cannot select the first value',()=>{
 for(const text of ['Transfer SGD 5 or 50 to 1088800201','Transfer 5 or 50 to 1088800201','Transfer SGD 5 and 50 to 1088800201','Transfer SGD 5 or 5 or 50 to 1088800201','Transfer SGD 5 or 5.001 to 1088800201'])assert.throws(()=>parse(text),e=>e.status===400,text);
 assert.equal(parse('Transfer SGD 5 or 5.00 to 1088800201').amount,'5');
 for(const adverb of ['maybe','perhaps','possibly','alternatively','about','around','approximately','perhaps around'])assert.throws(()=>parse('Transfer SGD 5 or '+adverb+' 50 to 1088800201'),e=>e.status===400,adverb);
});

test('Unresolved payment timing cannot silently become an immediate transfer',()=>{
 for(const timing of ['next Friday','on 2026-12-01','on 2026/12/01','today at 3pm','today 3pm','in 2 hours','after 2 days','this evening','in 2 months','on 1 December 2026','1st December 2026','on 01/12/2026','at 15:30','tomorrow or Friday'])assert.throws(()=>parse('Prepare a transfer of SGD 5 to 1088800201 '+timing),e=>e.status===400&&/date|time/i.test(e.message),timing);
 const labeled=[...accounts,{id:'3',name:'Friday reserve',number:'1088800103'}];
 assert.equal(extractDraft('Transfer SGD 5 from Friday reserve to 1088800201',{},labeled,[]).fromAccountId,'3');
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference "FRIDAY-2026"').kind,'bill');
 assert.equal(parse('Prepare a transfer of SGD 5 to 1088800201 description "Friday at 15:30"').kind,'transfer');
 assert.throws(()=>parse('Prepare a PUB bill of SGD 5 reference INV-1 next Friday'),e=>e.status===400&&/date|time/i.test(e.message));
 assert.equal(parse('Prepare a PUB bill of SGD 5 reference INV FRIDAY-2026').reference,'INV FRIDAY-2026');
 for(const timing of ['in December','during December','December 1','on the first of December','next business day','by the end of this month'])assert.throws(()=>parse('Transfer SGD 5 to 1088800201 '+timing),e=>e.status===400&&/date|time/i.test(e.message),timing);
 for(const name of ['Friday Utilities','December 1 Utilities','Monthly Utilities','Quarterly Utilities']){const draft=extractDraft('Prepare a bill payment of SGD 5 to '+name,{},accounts,[{id:'custom',name}]);assert.equal(draft.billerId,'custom');assert.equal(draft.kind,'bill');assert.equal(draft.frequency,undefined);}
 assert.equal(parse('May I prepare a transfer of SGD 5 to 1088800201?').kind,'transfer');
});

test('Several requested payments cannot become a form for just the first payment',()=>{
 for(const text of ['Transfer SGD 5 to 1088800201 and 50 to Liquidity reserve','Transfer 5 to 1088800201 and then 50 to 1088800201','Transfer SGD 5 to Liquidity reserve, then send 50 to 1088800201'])assert.throws(()=>parse(text),e=>e.status===400&&/one payment|single payment/i.test(e.message),text);
 assert.equal(parse('Transfer SGD 5 to 1088800201 description "and 50 to reserve"').toAccountNumber,'1088800201');
 assert.throws(()=>parse('Prepare a PUB bill of SGD 5 reference INV-1 and 50 to Liquidity reserve'),e=>e.status===400&&/one payment|single payment/i.test(e.message));
 for(const recipients of ['1088800201 and 1088800202','1088800201 or 1088800202','1088800201, 1088800202'])assert.throws(()=>parse('Transfer SGD 5 to '+recipients),e=>e.status===400&&/single recipient/i.test(e.message),recipients);
 assert.equal(parse('Transfer SGD 5 to 1088800201 from Liquidity reserve').fromAccountId,'2');
});

test('Conversational account selections retain exact labels and refuse competing matches',()=>{
 for(const source of ['my account Liquidity reserve','the Liquidity reserve account','Liquidity reserve instead','my Liquidity reserve, please'])assert.equal(parse('Transfer SGD 5 from '+source+' to 1088800201').fromAccountId,'2',source);
 for(const target of ['Liquidity reserve instead','my account Liquidity reserve','the Liquidity reserve account'])assert.equal(parse('to '+target,{kind:'transfer',amount:'5'}).toAccountNumber,'1088800102',target);
 assert.equal(parse('to account 1088800201 instead',{kind:'transfer',amount:'5'}).toAccountNumber,'1088800201');
 const labeled=[...accounts,{id:'3',name:'Liquidity reserve instead',number:'1088800103'}];
 assert.throws(()=>extractDraft('Transfer SGD 5 to Liquidity reserve instead',{},labeled,[]),e=>e.status===400);
});

test('Quoted payment descriptions are preserved separately from references and financial instructions',()=>{
 for(const text of ['Prepare a PUB bill of SGD 5 reference INV-1 description "Friday at 15:30"','Prepare a PUB bill of SGD 5 description "Friday at 15:30" reference INV-1']){
  const draft=parse(text);assert.equal(draft.reference,'INV-1');assert.equal(draft.description,'Friday at 15:30');assert.equal(draft.kind,'bill');assert.equal(draft.scheduledAt,undefined);
 }
 const draft=parse('Prepare a transfer of SGD 5 to 1088800201 description "SGD 50 from Liquidity reserve weekly"');
 assert.equal(draft.amount,'5');assert.equal(draft.fromAccountId,undefined);assert.equal(draft.kind,'transfer');assert.equal(draft.description,'SGD 50 from Liquidity reserve weekly');
 assert.equal(parse('description ""',{kind:'transfer',description:'Old note'}).description,'');
 assert.throws(()=>parse('Transfer SGD 5 description "Invoice" description "Refund"'),e=>e.status===400);
 assert.throws(()=>parse('Transfer SGD 5 description "'+('x'.repeat(101))+'"'),e=>e.status===400);
});
