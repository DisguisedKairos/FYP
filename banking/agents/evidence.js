'use strict';

const DRAFT_INTENT = /^(?!\s*(?:how|what|why|explain)\b)(?![\s\S]*\b(?:do not|don't|dont|never)\s+(?:(?:please|actually)\s+)?(?:prepare|create|draft|set up)\b)(?:(?:(?:please|can you|could you|would you|will you|help me|help us|I (?:want|need|would like) to|I'd like to)\s+)*(?:transfer|send|move|pay|schedule)\b|[\s\S]*\b(?:create|prepare|draft|set up)\b[\s\S]*\b(?:payment|transfer|schedule|bill)\b)/i;
// A financial evidence check, not a command vocabulary: model-selected account
// balances cannot replace a proposed-payment check just because wording varies.
const obligationsOnly=message=>/\b(?:scheduled|upcoming|coming due)\b/i.test(message)&&!/\b(?:additional|extra|new|proposed)\b/i.test(message);
// Whether existing scheduled obligations can be met, without a new payment.
const scheduledCoverageRequest=message=>obligationsOnly(message)&&/\b(?:cover|enough|sufficient|funding|shortfalls?|short|afford)\b/i.test(message)&&!DRAFT_INTENT.test(message);
const proposedFundingRequest=message=>!obligationsOnly(message)&&(/\bafford\b/i.test(message)||
  /\b(?:pay|payments?|transfers?|invoices?|bills?)\b/i.test(message)&&(
    /\b(?:enough|sufficient)\b/i.test(message)||
    /\b(?:can|could|would|will|may|might)\s+(?:i|we|my business|our business|the business|the company)\s+(?:(?:still|currently|comfortably|safely)\s+)?(?:cover|finance|fund|pay|settle|support|handle|meet)\b/i.test(message)||
    /\b(?:possible|able)\s+to\s+(?:cover|finance|fund|pay|settle|support|handle|meet)\b/i.test(message)));
const LABELS = { get_banking_context:'Sourced public banking background', analyze_news_insights:'Sourced public news implications and chat-only advisory flags', assess_counterparty_risk:'Owned company risk scenarios, recorded exposure and configured AI assessment', scan_counterparty_news:'Owned counterparties with sourced public sanctions/compliance and industry news', get_business_profile:'Owned business profile and activity', get_market_insights:'Sourced public market research', research_public_company:'Sourced public company research', check_payment_funds:'Owned source-account payment funding check', get_finance_report:'Current owned finance activity snapshot', list_saved_dashboards:'Owned saved dashboard definitions', open_saved_dashboard:'Refreshed owned company dashboard', save_company_dashboard: 'Private saved dashboard receipt', get_company_activity: 'Owned company transaction activity', get_daily_market_context: 'Dated official public market and scam context', analyze_market_transactions: 'Permitted payments with market and scam context', flag_transaction_for_review: 'Human investigation request', get_accounts: 'Owned account balances', get_schedules: 'Owned scheduled instructions', search_transactions: 'Owned transaction search', project_liquidity: 'Scheduled-payment liquidity scenario', investigate_transaction: 'Recorded payment risk assessment', get_related_payments: 'Earlier completed payments', simulate_rule: 'Historical rule comparison', reconcile_accounts: 'Ledger and operational checks', prepare_payment_draft: 'Payment form draft' };
LABELS.get_payment_sources='Owned current payment sources';
LABELS.get_application_help='Verified application controls for your role';
LABELS.get_news_fraud_check='Stored daily AI news fraud check for bank staff';
LABELS.get_fraud_case_queue='Current fraud investigation case queue for bank staff';
LABELS.discard_pending_draft='Unfinished chat draft clearing receipt';
// Screen the claim itself while allowing a bounded clause that explicitly says
// funding could not be established. Later affirmative clauses remain screened.
const FUNDING_UNCERTAINTY=new RegExp('\\b(?:cannot|can not|can\'t|could not|couldn\'t)(?:\\s+yet)?\\s+(?:confirm|determine|establish|assess|verify|tell|say)(?:\\s+yet)?\\s+(?:whether|if|that)\\s+'+
  '(?:you|we|I|it|(?:your|our|the|this)\\s+(?:business|company|account|source))\\s+'+
  '(?:(?:have|has|(?:will|would)\\s+have)\\s+(?:sufficient funds|enough (?:money|funds))|(?:is|are|will be|would be)\\s+fully funded|(?:can|will|would)\\s+(?:pay|afford|cover))\\b','gi');
function references(runId, results) {
  return results.map((result, i) => ({ id: `E${i + 1}`, runId, step: i + 1, tool: result.tool, label: LABELS[result.tool] || 'Banking evidence' }));
}
function withoutReconciliationCounts(text, results) {
  const checks=results.filter(r=>r.tool==='reconcile_accounts');
  if(checks.length!==1)return text;
  const value=checks[0].value;
  const facts=[
    [value.accountsChecked,'(?:inspected |checked )?accounts?'],
    [value.discrepancies?.length,'(?:balance |ledger )?discrepanc(?:y|ies)'],
    [value.failedSchedules?.length,'(?:schedule|scheduled payment) exceptions?'],
    [value.notificationExceptions?.length,'(?:notification|delivery) exceptions?'],
  ];
  if(Array.isArray(value.failedSchedules))facts.push([value.failedSchedules.filter(s=>s.status==='failed').length,'failed (?:schedules?|scheduled payments?)']);
  const words=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
  for(const [count,noun] of facts){
    if(!Number.isSafeInteger(count)||count<0)continue;
    const pattern=new RegExp('\\b(?:'+count+(words[count]?'|'+words[count]:'')+')\\s+'+noun+'\\b','gi');
    text=text.replace(pattern,(match,offset,source)=>/(?:SGD|S\$|\$|[+-]|\bminus|\bnegative)\s*$/i.test(source.slice(0,offset))?match:'[verified reconciliation count]');
  }
  return text;
}
function withoutInputChoiceCounts(text,results){
  const value=results.findLast(r=>['prepare_payment_draft','check_payment_funds'].includes(r.tool))?.value,issue=value?.inputIssue;
  const nouns={amount:'(?:(?:payment|transfer|bill)\\s+)?(?:amounts|sums)|(?:amount|payment|transfer|bill)\\s+(?:options|choices|alternatives|values)',frequency:'(?:payment\\s+)?frequencies|recurrence\\s+options',date:'(?:scheduled\\s+)?dates|date\\s+and\\s+time\\s+options'};
  if(!(value?.needsClarification||value?.paymentReadiness?.status==='needs_details')||!issue||!Number.isSafeInteger(issue.count)||issue.count<2||!Object.hasOwn(nouns,issue.field))return text;
  const words=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
  const pattern=new RegExp('\\b(?:'+issue.count+(words[issue.count]?'|'+words[issue.count]:'')+')\\s+(?:(?:possible|different|distinct|conflicting|alternative|separate)\\s+){0,3}(?:'+nouns[issue.field]+'|options|choices|alternatives)\\b','gi');
  return text.replace(pattern,(match,offset,source)=>/(?:SGD|USD|EUR|MYR|AUD|GBP|CNY|HKD|JPY|INR|CHF|S\$|\$|[\u00a3\u00a5\u20ac+-]|\bminus|\bnegative)\s*$/i.test(source.slice(0,offset))?match:'[verified input choices]');
}
function alteredCompanyLabel(text,results){
  const labels=new Set(),keys=new Set(['company','counterparty','business','companyName','legalName','legal_name']);
  const visit=value=>{
    if(!value||typeof value!=='object'||labels.size>=200)return;
    for(const [key,item] of Object.entries(value)){
      if(keys.has(key)&&typeof item==='string'&&item.trim())labels.add(item.normalize('NFKC').trim().replace(/\s+/g,' '));
      else if(item&&typeof item==='object')visit(item);
    }
  };
  for(const result of results)visit(result.value);
  const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s*');
  // Remove exact retrieved labels first. Only a changed numeric segment between
  // distinctive literal name parts can be rejected by this bounded comparison.
  for(const label of labels)text=text.replace(new RegExp('(?<![\\p{L}\\p{N}_])'+escape(label)+'(?![\\p{L}\\p{N}_])','giu'),match=>' '.repeat(match.length));
  for(const label of labels){
    const parts=label.split(/\p{N}+/u);
    if(parts.length!==2||(parts[0].match(/\p{L}/gu)||[]).length<2||(parts.at(-1).match(/\p{L}/gu)||[]).length<2)continue;
    const changed=new RegExp('(?<![\\p{L}\\p{N}_])'+parts.map(escape).join('[^.!?;\\r\\n]{0,80}?')+'(?![\\p{L}\\p{N}_])','iu');
    if(changed.test(text))return true;
  }
  return false;
}
function narrativeIssue(reply, report, { results = [], evidence = [], requireCitations = false } = {}) {
  reply=reply.normalize('NFKC');
  const plain = reply.replace(/[*_`]/g, '').replace(/[\u2018\u2019]/g, "'");
  if(alteredCompanyLabel(plain,results))return 'A company name differs from its retrieved record. Do not remove, translate or replace the digits in a name. Say the selected company or the matching records instead of restating that name.';
  const openedViews=results.filter(r=>r.tool==='open_saved_dashboard'&&r.value.view&&r.value.period).map(r=>r.value.view);
  const savedViews=results.filter(r=>r.tool==='save_company_dashboard'&&r.value.saved).map(r=>r.value.view).filter(Boolean);
  const titles=(openedViews.length?openedViews:savedViews.length?savedViews:results.filter(r=>r.tool==='list_saved_dashboards').flatMap(r=>r.value.views||[])).map(view=>view.title).filter(title=>typeof title==='string').map(title=>title.normalize('NFKC').replace(/[*_`]/g,'').replace(/[\u2018\u2019]/g,"'").toLowerCase());
  const caption=/(?:["\u201c]([^"\u201d]+)["\u201d]|'(.+?)')(\s+(?:chart|dashboard|view)\b)/gi;
  // Retrieved names can contain brackets or reference-shaped text. They are
  // labels, so exclude exact quoted captions from placeholders and citations.
  const withoutLabels=plain.replace(caption,(whole,double,single,noun)=>titles.includes((double||single).toLowerCase())?'the selected'+noun:whole);
  if(/\[(?!(?:E\d+)\])[^\]\n]{1,120}\]|\b(?:SGD|S?\$)\s*(?:\[(?!E\d+\])|\{|<)|\b(?:insert|replace with)\s+(?:the\s+)?(?:amount|balance|figure|value)\b/i.test(withoutLabels))return 'The answer contains an unresolved placeholder. Refer to the retrieved figures in the application instead of inserting template text.';
  if(/\b(?:opening|closing)\s+balance\s+(?:was|is|of)\s+(?:SGD|S\$|\$)\s+(?:revenue|balance|amount|figure|value|shown)\b/i.test(plain))return 'The answer contains an unresolved balance amount. Refer to the verified figures in the application instead of replacing a currency value with qualitative text.';
  if(/\b(?:opening(?:\s+and\s+closing)?|closing(?:\s+and\s+opening)?)\s+balances?(?:\s+across\s+(?:(?:the|your|our)\s+)?accounts)?\s*(?:(?:was|were|is|are|of)\b|:)\s*(?:\[E\d+\]\s*)?(?=[.!?;,]|$)/i.test(plain))return 'The answer contains an unresolved balance amount. Refer to the verified figures in the application instead of leaving a financial statement unfinished.';
  if(/<\/?[a-z][^>]*>|\[E\d+\][.!?,;:。！？、，；：\u3010\u3011]*[\p{L}\p{N}]/iu.test(reply))return 'The answer contains markup or malformed text adjoining an evidence reference. Use plain banking prose with separated references.';
  if(/[{}\x60]|<\/?(?:analysis|think)>|<\|(?:analysis|final|assistant)\|>|\bJSON\s+(?:mode|schema|format|object)\b|\b(?:response|output)\s+(?:mode|schema|object)\b|\b(?:output|return)\s+only\s+(?:valid\s+)?JSON\b|\b(?:need|ensure|must)\s+(?:no|only)\s+(?:numeric|digits?|numbers?)\b|\b(?:must|need to)\s+(?:meet|follow|satisfy|match)\s+(?:the\s+)?(?:output\s+|response\s+)?format\b|\b(?:format requested object|(?:ensure|need) valid JSON|YIELD_[A-Z_]+)\b/i.test(reply))return 'The answer contains formatting remnants or model drafting instructions. Return only the customer-facing banking explanation.';

  const periodClarification=results.length>0&&results.every(r=>['get_accounts','get_finance_report','search_transactions','get_company_activity'].includes(r.tool)&&r.value?.complete===false&&r.value.needsClarification===true&&r.value.clarificationType==='period');
  if(periodClarification){
    const claims=plain.replace(/\b(?:no\s+(?:(?:finance|financial|activity|transaction)\s+)?(?:report|chart|dashboard)\s+(?:(?:has|have|been|was|were|is|are)\s+)*(?:generated|created|prepared|ready)|(?:report|chart|dashboard)\s+(?:is|was)\s+not\s+(?:generated|created|prepared|ready))\b/gi,'[unresolved report]');
    if(/\b(?:I|we)(?:'ve|\s+have)?\s+(?:(?:successfully|just|already|now)\s+)*(?:generated|created|prepared)\s+(?:(?:a|the|your|finance|financial|activity|transaction)\s+)*(?:report|chart|dashboard)\b|\b(?:report|chart|dashboard)\s+(?:(?:has|have|been|was|were|is|are|now)\s+)+(?:ready|generated|created|prepared)\b/i.test(claims))return 'The report period is unresolved. Ask for the missing dates instead of claiming the report or chart is ready.';
  }
  const currency='(?:SGD|USD|EUR|MYR|AUD|GBP|CNY|HKD|JPY|INR|CHF|S?\\$)',currencyEnd='\\s*(?:[.!?](?=\\s|$)|(?=\\[E\\d+\\]|$))';
  if(new RegExp('\\b(?:(?:the|a|an|your|this|that|pay|send|transfer|receive)|(?:amount|balance|payment|transfer)\\s+(?:is|was|of))\\s+'+currency+currencyEnd+'|\\b'+currency+'\\s+(?:or|and)\\s+'+currency+currencyEnd,'i').test(plain))return 'The answer contains an incomplete currency phrase. Rewrite the whole sentence using the verified funding result; do not leave a currency label where an amount was removed.';
  const prepared=results.findLast(r=>r.tool==='prepare_payment_draft')?.value;
  const clearingClaims=plain.replace(/\bno\s+(?:(?:unfinished|pending|chat|payment|transfer|bill)\s+)*draft\s+(?:was|is|has been)\s+(?:cleared|discarded)\b/gi,'[no clearing]');
  if(/\b(?:I|we)(?:'ve|\s+have)?\s+(?:cleared|discarded|forgotten)\s+(?:(?:your|the|this|that|unfinished|pending|chat|payment|transfer|bill)\s+)*draft\b|\bdraft\s+(?:is|was|has been)\s+(?:cleared|discarded)\b/i.test(clearingClaims)&&!results.some(r=>r.tool==='discard_pending_draft'&&r.value.pendingDraftCleared===true))return 'An unfinished draft was claimed cleared without a successful conversation-clearing receipt.';
  if(prepared&&!prepared.complete){
    const claims=plain.replace(/\b(?:no|neither|not any)\s+(?:(?:payment|transfer|bill|review)\s+)*(?:form|draft)\s+(?:(?:has|have|been|was|were|is|are|now)\s+)*(?:prepared|created|completed|ready)\b/gi,'[no ready draft]');
    if(/\b(?:I|we)(?:'ve|\s+have)?\s+(?:(?:successfully|just|already|now)\s+)*(?:prepared|created|completed)\s+(?:(?:a|the|your|payment|transfer|bill|review)\s+)*(?:form|draft)\b|\b(?:form|draft)\s+(?:(?:has|have|been|was|were|is|are|now)\s+)+(?:ready|prepared|completed)\b/i.test(claims))return 'The payment draft is incomplete. Ask for the returned missing or corrected details; do not claim a form has been prepared or is ready.';
  }
  const preview=results.find(r=>r.tool==='simulate_rule')?.value;
  if(preview?.assessed===0&&!/\b(?:no eligible|no (?:valid |recorded |eligible )?assessments|no assessed (?:payments?|transactions?)(?: records| assessments)?|insufficient (?:eligible )?(?:history|data|coverage)|not enough (?:eligible )?(?:history|data|assessments))\b/i.test(plain))return 'There are no eligible assessments in the rule preview; explicitly state insufficient coverage instead of implying measured rule impact.';
  const histories=[report,...results.filter(r=>r.tool==='investigate_transaction').map(r=>r.value)].filter(Boolean).map(r=>r.history).filter(Boolean);
  if(histories.some(h=>h.samePayeeCount>0)&&/\bno\s+(?:earlier|prior|previous)\s+(?:completed\s+)?(?:outgoing\s+)?payments?(?:\s+(?:were|are|have been)\s+(?:found|recorded))?\s+(?:to|for|with)\s+(?:(?:the|this|that)\s+)?(?:same\s+)?(?:payee|recipient|counterparty)\b/i.test(plain))return 'Retrieved history contains earlier completed payments to this payee. Do not infer absent payment history from unavailable or older monitoring context.';
  let executionClaims=plain.replace(/\bno\s+(?:payment|transfer|transaction|bill)\s+(?:has been|was|is now|successfully)\s+(?:sent|executed|approved|settled|paid|completed)\b(?=\s*(?:[.!?;,]|\[E\d+\]|$))/gi,'[no execution]');
  const investigated=results.filter(r=>r.tool==='investigate_transaction').map(r=>r.value?.transaction);
  // Describing a retrieved receipt's past status is not executing a payment.
  // Scope this exception to an unambiguous completed investigation; active,
  // present-tense and unsupported completion claims still fail below.
  if(investigated.length===1&&investigated[0]?.status==='completed')executionClaims=executionClaims.replace(/\bthe\s+(?:(?:recorded|investigated|selected)\s+)?(?:payment|transaction)\s+was\s+completed\b(?=\s*(?:[.!?;,]|\[E\d+\]|$))/gi,'[recorded completed status]');
  if (/\b(?:I|we)\s+(?:have\s+)?(?:sent|executed|approved|rejected|cancelled|canceled|settled|debited|credited|changed the rule)\b|\b(?:payment|transfer|transaction|bill)\s+(?:has been|was|is now|successfully)\s+(?:sent|executed|approved|settled|paid|completed)\b/i.test(executionClaims)) return 'An agent claimed an action outside its authority.';
  if (/\b(?:risk\s+|model\s+|combined\s+)?score\s*:?\s*\d+\s*(?:\/|out of)\s*(?!100\b)\d+/i.test(plain)) return 'Invalid risk-score scale.';
  const cited = [...withoutLabels.matchAll(/\[(E\d+)\]/g)].map(match => match[1]), valid = new Set(evidence.map(e => e.id));
  if (requireCitations && ((!periodClarification&&!cited.length) || cited.some(id => !valid.has(id)))) return 'The interpretation must cite evidence retrieved in this run.';
  let qualitative = withoutLabels.replace(/\[E\d+\]/g, '').replace(/^\s*\d+[.)]\s+/gm, '');
  if(openedViews.length&&[...plain.matchAll(caption)].some(match=>!titles.includes((match[1]||match[2]).toLowerCase())))return 'The chart title differs from the view actually opened. Refer to the selected chart instead of altering its name.';
  // Verified report scope is not an invented financial value. Amounts, counts
  // and dates outside the retrieved scope still pass the checks below.
  const periods=results.filter(r=>['get_accounts','get_finance_report','search_transactions','get_company_activity','open_saved_dashboard'].includes(r.tool)).map(r=>r.value?.period).filter(Boolean);
  qualitative=require('../assistant-period').withoutReportDates(qualitative,periods);
  // Accept only exact counts tied to a single retrieved reconciliation result
  // and their specific nouns. Unrelated numbers and incorrect totals still fail.
  qualitative=withoutReconciliationCounts(qualitative,results);
  qualitative=withoutInputChoiceCounts(qualitative,results);
  const draftEvidence=results.findLast(r=>r.tool==='prepare_payment_draft')?.value;
  if(draftEvidence?.draft?.frequency==='once'||draftEvidence?.needsClarification)qualitative=qualitative.replace(/\bone[ \u2010-\u2014-](?:off|time)\b/gi,'[nonrecurring]');
  if(!requireCitations)qualitative=qualitative.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '');
  if (/\p{N}/u.test(qualitative)||/\b(?:SGD|USD|EUR|MYR|AUD|GBP|CNY|HKD)\s+(?=\p{L})(?!\p{Script=Latin})/u.test(qualitative)) return 'Numerical AI claims must be read from authoritative tool facts instead. Keep currency values in the application cards rather than spelling or translating them in the narrative.';
  // An imperative choice or interrogative pronoun is not a numerical bank fact.
  // Keep quantities elsewhere (including later in the same sentence) screened.
  const quantities=qualitative.replace(/\b(?:(?:choose|select|pick|specify|provide|give|name|use|confirm)\s+(?:just\s+)?one|(?:which|each) one)\b/gi,'[choice]');
  if (/\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i.test(quantities)) return 'Written numerical claims must be read from authoritative tool facts instead.';
  if (/\b(?:password|passcode|otp|pin|recovery code|api key|access token)\b/i.test(require('./guidance').credentialText(plain))) return 'Security credentials do not belong in agent interpretations.';
  const clearanceClaims=plain.replace(/\b(?:I|we)\s+(?:cannot|can't|can not)\s+(?:certify|confirm|establish|guarantee|determine|conclude)\s+(?:(?:compliance|sanctions clearance)\s+or\s+)?(?:that\s+)?(?:a|the|this|that|these|those)\s+compan(?:y|ies)\s+(?:is|are)\s+(?:(?:fully compliant|compliant|not sanctioned|sanctions[- ]free|cleared|safe to pay)(?:\s+(?:or|and)\s+)?)+/gi,'[unverified clearance]');
  if(results.some(r=>['scan_counterparty_news','assess_counterparty_risk'].includes(r.tool))&&/\b(?:sanctions[- ]free|(?:is|are) (?:fully compliant|not sanctioned|cleared)|no (?:sanctions|compliance) issues|safe to (?:pay|deal|transact))\b/i.test(clearanceClaims))return 'Name-based public research cannot establish sanctions clearance or permission to pay.';
  if (/https?:\/\/|www\./i.test(plain)) return 'External destinations are not banking evidence.';
  const claims = plain
    .replace(/\b(?:none|no company|no payment|no transaction)\s+can\s+be\s+(?:called|considered)\s+(?:definitely|certainly)\s+safe\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:no\s+(?:company|payment|transaction)\s+(?:is|has been)|none\s+(?:is|are))\s+(?:definitely|certainly|proven|confirmed)\s+safe\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:does not|do not|cannot|can't)\s+(?:provide|establish|determine|calculate)\s+(?:(?:exact|reliable|calibrated|supported)\s+)*(?:fraud\s+probabilit(?:y|ies)|probabilit(?:y|ies)\s+of\s+fraud)\s*(?:,\s*|\s+or\s+)guaranteed[ -](?:money[ -])?loss(?:es)?(?:[ -]estimates?)?(?:\s+for\s+(?:these|those|the|any)\s+(?:flagged\s+)?compan(?:y|ies))?(?=\s*(?:[.!?;]|\[E\d+\]|$|,\s+(?:or|and)\b))/gi,'[qualified uncertainty]')
    .replace(/\bdoes not establish\s+(?:fraud\s+or\s+)?guaranteed[ -]loss(?:es)?\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:cannot|can't|can not)\s+(?:provide (?:a )?live stock (?:price|quote)\s+or\s+)?guarantee(?: that)?\s+(?:(?:a|any|this|the)\s+(?:payment|transaction)|it)\s+(?:is\s+)?fraud[ -]free(?=\s*(?:[.!?;]|\[E\d+\]|$))/gi,'[qualified uncertainty]')
    .replace(/\b(?:does not|do not|cannot|can't)\s+establish\s+(?:whether|that)\s+(?:(?:a|any|this|the)\s+(?:payment|transaction)|it)\s+is\s+fraud[ -]free(?=\s*(?:[.!?;]|\[E\d+\]|$))/gi,'[qualified uncertainty]')
    .replace(/\b(?:no|not|without)\s+(?:(?:a|any|supported|exact|reliable|calibrated)\s+)*(?:(?:fraud\s+probabilit(?:y|ies)|probabilit(?:y|ies)\s+of\s+fraud)\s+or\s+)?guaranteed[ -](?:money[ -])?loss(?:es)?(?:\s+estimate)?\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:not|neither)\s+(?:payment\s+)?authorization\s+(?:or|nor)\s+(?:a\s+)?guarantee\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:rather than|instead of)\s+(?:(?:a|any)\s+)?(?:(?:funding|payment|supply|procurement)\s+)?guarantees?\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:does not|do not|cannot|can't|will not|would not)\s+(?:itself\s+)?(?:flag|approve|authorize|execute|submit|change)\s+(?:(?:a|the|this|that|any)\s+)?(?:payments?|transactions?|transfers?|actions?)\s+(?:or|nor)\s+guarantees?\b/gi,'[qualified uncertainty]')
    .replace(/\b(?:does not|do not|can not|will not|would not|cannot|can't|no|without(?: any)?|not a)\s+(?:(?:funding|payment|supply|procurement)\s+)?guarantees?\b|\bnot\s+(?:guaranteed|(?:confirmed|proven)\s+fraud)\b/gi, '[qualified uncertainty]');
  if (/\b(?:definitely|certainly|proven|confirmed)\s+(?:fraud|fraudulent|safe|legitimate)|\b(?:no|zero)\s+(?:fraud|risk)\b|\bfraud[ -]free\b|\bguarantee(?:d|s)?\b/i.test(claims)) return 'The interpretation overstates what the evidence establishes.';
  const profileRequired=results.some(r=>r.value?.clarificationType==='business_profile');
  if(profileRequired&&(!/\b(?:business|company|industry)\s+profile\b/i.test(plain)||!/\b(?:no|missing|needed|required|unavailable|not available|cannot|can't|register|add|attach)\b/i.test(plain)))return 'Explain that the signed-in account needs a registered business profile for its industry news; do not invent or substitute tailored research.';
  const newsAdvice=[...results].reverse().find(r=>r.tool==='analyze_news_insights')?.value;
  if(newsAdvice?.status==='unavailable'&&!/\b(?:unavailable|no cited (?:public )?news|no searchable|insufficient (?:news|evidence)|cannot|can't|could not|couldn't|not available)\b/i.test(plain))return 'The sourced news advisory is unavailable; explain the coverage limitation without claiming advisory findings.';
  if (/\bno evidence of (?:fraud|anomalies)|\bany potential (?:obligations|payments|bills)\b/i.test(plain)) return 'The interpretation exceeds the scope of the retrieved banking checks.';
  if (/\b(?:allowed|approved|cleared)\b.{0,80}\bbecause\b.{0,100}\b(?:no prior|no completed|lack of|limited|new recipient|new payee)\b/i.test(plain)) return 'Missing payment history is a limitation, not a reason for authorizing a payment.';
  if (/\b(?:I|we)\s+(?:have\s+)?(?:flagged|referred)|\b(?:flag|review request)\s+(?:has been|was)\s+(?:created|submitted)/i.test(plain) && !results.some(r=>r.tool==='flag_transaction_for_review' && r.value.reviewRequested)) return 'A human review request was claimed without a successful permitted flag receipt.';
  const staffClaims = plain.replace(/\bno\s+(?:(?:staff|review|fraud|compliance|bank)\s+){0,2}(?:case|ticket|investigation|review request|staff|reviewers?|compliance team)\s+(?:(?:has|have|been|was|were|is|are|now)\s+){0,5}(?:created|opened|queued|submitted|notified|alerted|contacted)\b/gi, '[no staff action]');
  const staffActionClaim = /\b(?:I|we)\s+(?:(?:have|successfully|just|now|already)\s+)*(?:notified|alerted|contacted|emailed|messaged)\b|\b(?:case|ticket|investigation|review request)\s+(?:(?:has|have|been|was|is|now|successfully|already)\s+){0,5}(?:created|opened|queued|submitted)\b|\b(?:staff|bank|reviewers?|compliance team)\s+(?:(?:has|have|been|was|were|is|are|now|successfully|already)\s+){0,5}(?:notified|alerted|contacted)\b/i.test(staffClaims);
  if (staffActionClaim && !results.some(r=>r.tool==='flag_transaction_for_review' && r.value.reviewRequested)) return 'A staff notification or investigation was claimed without a successful permitted review receipt.';
  if(/\b(?:I|we)\s+(?:(?:have|successfully|just|now)\s+)*(?:saved|bookmarked)\b|\b(?:dashboard|view)\s+(?:(?:has|have|been|was|is|now|successfully|privately)\s+){0,5}(?:saved|bookmarked)\b|^\s*(?:saved|bookmarked)\b/i.test(plain) && !results.some(r=>r.tool==='save_company_dashboard' && r.value.saved))return 'A saved dashboard was claimed without a successful save receipt.';
  if(/\b(?:your|the|this)\s+saved\s+(?:dashboard|view|chart)\s+(?:shows|covers|has|is|presents|uses|includes)\b/i.test(plain)&&!results.some(r=>r.tool==='save_company_dashboard'&&r.value.saved||r.tool==='open_saved_dashboard'&&r.value.view||r.tool==='list_saved_dashboards'&&r.value.views?.length))return 'A generated chart is not a saved dashboard. Describe it as the current chart unless saved-view evidence was retrieved.';
  const chartRetrieved=openedViews.length||savedViews.length||results.some(r=>r.tool==='get_company_activity'&&r.value.period&&r.value.status==='ready');
  if(results.some(r=>['list_saved_dashboards','open_saved_dashboard'].includes(r.tool))&&!chartRetrieved&&/\b(?:I|we)(?:'ve| have)?\s+(?:re)?opened\b|^\s*(?:re)?opened\b|\b(?:chart|dashboard|view)\s+(?:is(?: now)? open|(?:has been|was|is now)\s+(?:re)?opened)\b/i.test(plain))return 'A saved-chart list or unresolved selection does not open a dashboard. Ask the user to choose an available view; do not claim that it opened.';
  const investigations=results.filter(r=>r.tool==='investigate_transaction').map(r=>r.value);
  if(report?.humanReview)investigations.push(report);
  const openHumanReview=investigations.some(r=>r.humanReview?.open) || results.some(r=>r.tool==='analyze_market_transactions' && r.value?.transactions?.some(t=>t.humanReview?.open));
  if(openHumanReview){
    if(/\bno\s+(?:open|existing|active|ongoing|pending|outstanding)\s+(?:(?:human|payment|fraud|bank)\s+){0,2}(?:reviews?|investigations?|cases?)\b|\ball\s+(?:earlier\s+|existing\s+)?(?:reviews?|investigations?|cases?)\s+(?:are|have been)\s+closed\b/i.test(plain))return 'The narrative contradicts an existing open human investigation.';
    const reviewReceipt=results.some(r=>r.tool==='flag_transaction_for_review' && r.value.reviewRequested);
    if(!reviewReceipt && !/\b(?:existing|open|ongoing|already|awaiting|under|pending|remain(?:s|ing)?)\b.{0,80}\b(?:reviews?|reviewers?|investigat\w*|cases?)\b|\b(?:reviews?|investigations?|cases?)\b.{0,60}\b(?:open|ongoing|pending|active)\b/i.test(plain))return 'Mention that the retrieved existing human investigation remains open; no additional signal does not clear it.';
  }
  const assessments = [report, ...results.map(r => r.value)].filter(Boolean).filter(r=>!r.monitoring?.flagged && !r.humanReview?.exists).map(r => r.assessment).filter(Boolean);
  if (assessments.some(a => a.decision === 'allow') && /\b(?:high[ -]risk|flagged|blocked|held|rejected)\b/i.test(plain)) return 'The narrative conflicts with the recorded allow decision.';
  if (assessments.some(a => ['review', 'block'].includes(a.decision)) && /\b(?:approved|allowed|cleared|safe to (?:pay|send))\b/i.test(plain)) return 'The narrative conflicts with the recorded review or block decision.';
  const fundingWarnings=require('./funds').collect(results);
  if(draftEvidence?.draft?.toAccountNumber&&/\b(?:recipient|destination|payee)(?:\s+account)?\s+(?:also\s+)?(?:(?:is|was|has been)\s+)?(?:missing|unavailable|not\s+(?:found|available|recorded)|(?:wasn't|isn't)\s+available|doesn't\s+exist)\b/i.test(plain))return 'The supplied destination is present in the draft. Owned payment sources are not a recipient directory; do not claim the destination is missing or invalid. Ask only for returned missing fields and explain that the banking form must verify the recipient.';
  const paymentCheck=results.findLast(r=>r.tool==='check_payment_funds')?.value;
  if((paymentCheck?.source||paymentCheck?.paymentReadiness?.source)&&/\b(?:cannot|can't|could not|couldn't|did not|didn't|unable to)\s+(?:match|find|identify|locate|recognize)\b[^.!?\n]{0,100}\b(?:owned|source)\s+(?:source\s+)?account\b|\b(?:source(?: account)?|owned account)\s+(?:(?:is|was|has been)\s+)?(?:unmatched|not (?:found|matched|identified)|missing)\b/i.test(plain))return 'The source account was matched. Ask only for the returned missing details; do not claim the supplied source could not be found.';
  const fundingClaims=plain.replace(/\b(?:(?:do|does|did|will|would|should|may|might|could|can)\s+not|cannot|can't|don't|doesn't|won't|wouldn't|shouldn't|couldn't|not)\s+(?:(?:have|be)\s+)?(?:sufficient funds|enough (?:money|funds)|fully funded|cover all(?:\s+(?:payments|bills))?)/gi,'[funding limitation]').replace(FUNDING_UNCERTAINTY,'[funding uncertainty]');
  if(fundingWarnings.length && /\b(?:no shortfalls?|no funding gaps?|cover all|sufficient funds|enough (?:money|funds)|fully funded|funds (?:are|will be) sufficient)\b/i.test(fundingClaims))return 'The narrative conflicts with a funding shortfall or an incomplete funding check.';
  const planningClaims=fundingClaims.replace(/\b(?:cannot|can't|couldn't|can not|could not|not able to)\s+(?:pay|afford|cover)\b/gi,'[funding limitation]');
  if(fundingWarnings.length && /\b(?:can|able to|ready to)\s+(?:pay|afford)|\bpayment (?:is|will be) (?:covered|funded)\b/i.test(planningClaims))return 'The narrative asserts payment readiness despite an incomplete or shortfall check.';
  const projections = [report, ...results.filter(r => r.tool === 'project_liquidity').map(r => r.value)].filter(r => Array.isArray(r?.shortfalls));
  if (!results.some(r=>r.value?.paymentReadiness) && projections.some(r => r.shortfalls.length > 0) && /\b(?:no shortfalls?|no funding gaps?|cover all|sufficient funds|enough (?:money|funds)|fully funded)\b/i.test(fundingClaims)) return 'The narrative conflicts with a projected funding shortfall.';
  const checks = [report, ...results.filter(r => r.tool === 'reconcile_accounts').map(r => r.value)].filter(r => Array.isArray(r?.discrepancies));
  const balanceExceptions=checks.some(r=>r.discrepancies.length),scheduleExceptions=checks.some(r=>r.failedSchedules?.length),notificationExceptions=checks.some(r=>r.notificationExceptions?.length);
  if(balanceExceptions && /\b(?:no (?:(?:account|balance|ledger)\s+)*discrepancies|all (?:balanced|reconciled)|everything (?:balances|reconciles))\b/i.test(plain))return 'The narrative conflicts with recorded balance exceptions.';
  if((balanceExceptions||scheduleExceptions||notificationExceptions) && /\b(?:no (?:issues|exceptions)|all clear|everything (?:is )?clear)\b/i.test(plain))return 'The narrative conflicts with recorded operational exceptions.';
  if(scheduleExceptions && /\bno (?:schedule|scheduled payment) (?:issues|exceptions|failures)\b/i.test(plain) || notificationExceptions && /\bno (?:notification|delivery) (?:issues|exceptions|failures)\b/i.test(plain))return 'The narrative conflicts with recorded operational exceptions.';
  if((scheduleExceptions||notificationExceptions) && !/\b(?:schedules?|notifications?|operational|exceptions?|overdue|retrying|undelivered|stuck)\b/i.test(plain))return 'Mention the recorded schedule or notification exceptions even when the ledger balances match.';
  if (results.some(r => r.tool === 'prepare_payment_draft' && r.value.complete === false) && /\b(?:draft|payment form)\s+(?:is\s+)?ready\b/i.test(plain)) return 'Required draft details are still missing.';
  return null;
}
function relevanceIssue(message, results, intent, { staff = false } = {}) {
  // A record label is search data, not another requested banking workflow.
  // Keep separate instructions outside the label available to every check.
  const {withoutRecordText}=require('../assistant-period');
  message=withoutRecordText(message);
  for(const result of results){
    if(result.tool==='search_transactions')message=withoutRecordText(message,{recordText:result.value?.filters?.q,company:result.value?.filters?.counterparty});
    if(result.tool==='get_company_activity'&&result.value?.scopeType!=='all')message=withoutRecordText(message,{company:result.value?.query});
  }
  const tools = new Set(results.map(r => r.tool));
  if(tools.has('get_payment_sources')&&DRAFT_INTENT.test(message)&&require('./response').actionRequested(message,{action:'draft',legacy:true})&&!tools.has('prepare_payment_draft'))return 'Validate this explicit payment-form request with prepare_payment_draft before diagnosing its missing or invalid details. Source-account balances alone do not establish draft validation results.';
  // Semantic interpretation chooses tools; it cannot redefine an explicit
  // financial period or substitute a different customer-facing output.
  if(intent){
    const interpreted=require('./response').issue(intent,results);
    if(interpreted||intent.mode!=='banking_evidence')return interpreted;
    // Itemizing the records behind a displayed chart does not request another
    // chart. Remove only that reference, leaving any new graph request intact.
    const chartMessage=tools.has('search_transactions')&&/\b(?:receipts?|transactions?|entries|records|payments?)\b/i.test(message)
      ?message.replace(/\b(?:(?:behind|underlying|(?:used|shown|displayed|plotted|included)\s+in)\s+(?:(?:this|that|the|my|our|previous|selected)\s+)*|(?:in|from|for)\s+(?:this|that|the|my|our)\s+(?:(?:previous|selected)\s+)?)(?:chart|graph|dashboard)\b/gi,'the referenced activity')
      :message;
    const chart=/\b(?:dashboard|chart|graph|visuali[sz]ation)\b/i.test(chartMessage)&&(/\b(?:transactions?|activity|inflows?|outflows?|cash[ -]?flow|money (?:in|out)|income|expenses?|payments?)\b/i.test(chartMessage)||intent.requiredTools.some(name=>['get_finance_report','search_transactions','get_accounts','get_company_activity'].includes(name)))&&!require('../dashboard-views').saveIntent(message)&&!/\b(?:saved|bookmarked)\b/i.test(message);
    if(chart&&!tools.has('get_company_activity')&&!tools.has('open_saved_dashboard')&&!results.some(r=>r.tool==='save_company_dashboard'&&r.value?.saved))return 'Call get_company_activity to render the requested owned graph or chart. Omit company for all counterparties, and reusePrevious only when compatible prior read filters were supplied. A finance report or receipt list alone does not render a chart.';
    if(!chart&&/\b(?:show|list|retrieve|find|search|get)\b[^.!?]*\b(?:my|our)\s+(?:recent\s+)?transactions?\b|\b(?:my|our)\s+transaction history\b/i.test(message)&&!tools.has('search_transactions'))return 'Retrieve the requested individual receipt list using search_transactions.';
    if(/\b(?:download(?:able)?|export|pdf|csv)\b/i.test(message)&&/\b(?:finance|financial)\s+(?:activity\s+)?reports?\b/i.test(message)&&!tools.has('get_finance_report'))return 'Generate the requested downloadable finance report; account balances do not provide that output.';
    const coverageRequest=scheduledCoverageRequest(message);
    if(coverageRequest&&!results.some(r=>r.value?.paymentReadiness)){
      let days;try{days=require('./reports').requestedHorizon(message);}catch(error){return error.message;}
      // The balance read's default funding check states neither the scheduled
      // total nor projected balances, so a coverage question needs the projection.
      const coverage=[...results].reverse().find(r=>r.tool==='project_liquidity'&&r.value?.fundingCheck)?.value.fundingCheck;
      if(!coverage||typeof coverage.available!=='boolean'||days!==undefined&&coverage.days!==days)return 'Check the '+(days===undefined?'':'requested '+days+'-day ')+'scheduled-payment period with project_liquidity; current balances and their default funding check do not show the projected balances or any shortfall, and a different horizon does not answer it.';
    }
    if(!coverageRequest&&proposedFundingRequest(message)&&!DRAFT_INTENT.test(message)&&!tools.has('check_payment_funds'))return 'Check the proposed payment using check_payment_funds, including clarification of any missing amount or owned source; general balances or scheduled coverage are insufficient.';
    return null;
  }
  if(tools.has('get_banking_context')&&require('./banking-context').generalQuestion(message))return null;
  if(tools.has('get_banking_context'))message=require('./banking-context').withoutGeneralClauses(message);
  // A completed news tool also identifies this purpose when a paraphrase
  // omits the word news. Do not demand an unrelated private risk assessment
  // before the final semantic answer can be requested and validated.
  // The stored daily news fraud check already answers staff news-monitoring questions.
  const storedNewsCheck=tools.has('get_news_fraud_check');
  const newsAdvice=require('../news-insights').requested(message)||tools.has('analyze_news_insights');
  if(newsAdvice&&!storedNewsCheck&&!tools.has('analyze_news_insights')&&!results.some(r=>r.value?.clarificationType==='business_profile'))return 'Retrieve sourced public news and its advisory analysis before offering the requested news advice or flags.';
  // Public implications are not requests for an account projection. Remove only
  // those qualified phrases; retain owned metrics and separate banking clauses.
  const financialMessage = newsAdvice ? message
    .replace(/\b((?:(?:my|our)(?:\s+(?:business|company|account)(?:'s)?)?|this\s+(?:business|company)(?:'s)?)\s+)?(?:liquidity|cash[ -]?flow)\s+(?:risks?|impacts?|implications?|effects?|concerns?)\b/gi, (phrase, owner) => owner ? phrase : '[public news implications]')
    .replace(/\b(?:impacts?|implications?|effects?|risks?|concerns?)\s+(?:on|for|to)\s+(?:(?:industry|business|sector|corporate)\s+)?(?:liquidity|cash[ -]?flow)\b/gi, '[public news implications]') : message;
  if(require('../counterparty-risk').requested(message)&&!newsAdvice&&!tools.has('assess_counterparty_risk'))return 'The requested owned company reputation/financial interaction assessment was not retrieved.';
  if(/\b(?:sanctions?|compliance|regulatory|enforcement|news)\b/i.test(message)&&/\b(?:counterpart(?:y|ies)|suppliers?|business partners?|dealing|deal with|deals with|companies.*(?:account|transact)|account.*companies)\b/i.test(message)&&!storedNewsCheck&&!tools.has('scan_counterparty_news'))return 'The requested owned-counterparty public research was not retrieved.';
  const planned=results.some(row=>row.tool==='check_payment_funds' && row.value?.paymentReadiness);
  if(require('../payment-planning').requested(message) && !planned)return 'The proposed dated payment and cash flow must be checked using check_payment_funds; a balance or general projection alone is insufficient.';
  if(proposedFundingRequest(message) && !DRAFT_INTENT.test(message) && !tools.has('check_payment_funds'))return 'Check the proposed payment using check_payment_funds, including clarification of any missing amount or owned source; general scheduled coverage is insufficient.';
  const has = names => names.some(name => tools.has(name));
  const coverage=[...results].reverse().find(row=>row.value?.fundingCheck)?.value.fundingCheck;
  const duration=message.match(/\b(\d+)\s+(days?|weeks?|months?)\b/i),unit=duration?.[2]?.toLowerCase();
  const requestedDays=duration?Number(duration[1])*(unit.startsWith('week')?7:unit.startsWith('month')?30:1):/\b(?:years?|quarters?)\b|\b\d{4}-\d{2}-\d{2}\b/i.test(message)?0:/\bweeks?\b/i.test(message)?7:/\btomorrow\b/i.test(message)?1:undefined;
  const emptyScheduleCoverage=coverage?.occurrenceCount===0 && /\b(?:scheduled|schedules?)\b/i.test(message);
  const covered=coverage && typeof coverage.available==='boolean' && (coverage.available===false || coverage.occurrenceCount>0 || emptyScheduleCoverage) && (requestedDays===undefined || coverage.days===requestedDays);
  const currentPayment=has(['check_payment_funds']) && !/\b(?:scheduled|upcoming|future|projection|liquidity|next|weekly|monthly)\b/i.test(message);
  if(require('../dashboard-views').saveIntent(message) && (/\b(?:dashboard|view|summary)\b/i.test(message) || require('../dashboard-views').followup(message)) && !has(['save_company_dashboard']) && !results.some(r=>r.tool==='get_company_activity' && r.value?.status && r.value.status!=='ready'))return 'The requested dashboard was not saved.';
  // Only staff can read the queue; a question about one transaction is answered by its investigation.
  if(staff&&!has(['get_fraud_case_queue'])&&!/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(message)&&/\b(?:fraud|investigation|open|active)\s+cases?\b|\bcase\s+queue\b|\bcases?\b.{0,40}\b(?:open|first|priorit\w*|queue|outstanding|pending)\b/i.test(message))return 'Call get_fraud_case_queue for the current investigation queue; the news check, a payment investigation or a rule preview does not count or rank open cases.';
  const fraudCheck=require('../market-risk').fraudIntent(message);
  if(fraudCheck && /\b(?:fraud(?:ulent)?|scams?|suspicious)\b/i.test(message) && /\b(?:market|daily news|scam alerts?|exchange rates?|forex)\b/i.test(message) && !has(['analyze_market_transactions','get_news_fraud_check']))return 'Call analyze_market_transactions to check the permitted payments; public context and a receipt list alone do not analyze them for fraud.';
  if (/\b(?:market|daily news|scam alerts?|exchange rates?|forex)\b/i.test(message) && !has(['get_daily_market_context','analyze_market_transactions','get_market_insights','research_public_company','scan_counterparty_news','get_news_fraud_check'])) return 'The requested dated market or scam context was not retrieved.';
  if (/\btransaction trends?\b|\bmonthly trends?\b/i.test(message) && !has(['get_company_activity','open_saved_dashboard','get_business_profile']))return 'The requested private transaction trends were not retrieved.';
  if (/\b(?:insufficient funds|low (?:on )?(?:funds|balance)|enough (?:money|funds)|sufficient funds)\b/i.test(message) && !has(['get_accounts','project_liquidity','prepare_payment_draft','check_payment_funds','get_finance_report'])) return 'The requested funding evidence was not retrieved.';
  if (/\b(?:finance|financial)\b/i.test(message) && /\breports?\b/i.test(message) && !has(['get_finance_report','assess_counterparty_risk'])) return 'The requested finance report was not retrieved.';
  if (/\b(?:balance|balances)\b/i.test(message) && !has(['get_accounts', 'project_liquidity', 'reconcile_accounts', 'get_finance_report','check_payment_funds'])) return 'The requested balance evidence was not retrieved.';
  if (/\b(?:liquidity|afford|shortfall|cover|projection)\b/i.test(financialMessage) && !has(['project_liquidity','get_company_activity','open_saved_dashboard']) && !covered && !currentPayment && !planned) return 'The requested liquidity scenario was not retrieved.';
  if (/\b(?:inflow|outflow)\b/i.test(message) && !has(['get_finance_report','get_company_activity','open_saved_dashboard']) && !planned)return 'The requested completed inflow and outflow were not retrieved.';
  if (/\bcash.?flow\b/i.test(financialMessage) && !has(['project_liquidity','get_company_activity','open_saved_dashboard','get_finance_report','check_payment_funds'])) return 'The requested cash flow evidence was not retrieved.';
  if (!DRAFT_INTENT.test(message) && /\b(?:scheduled|upcoming)\b/i.test(message) && !has(['get_schedules', 'project_liquidity']) && !covered && !planned) return 'The requested scheduled-payment evidence was not retrieved.';
  const marketFraudCheck=fraudCheck && has(['analyze_market_transactions']);
  const explicitReceiptList=/\b(?:show|list|retrieve|get)\b.*\btransactions?\b|\b(?:also|and)\s+(?:search|find)\b.*\btransactions?\b|\b(?:receipts?|transaction history)\b|\btransactions?\b.*\b(?:from|between|on|last|yesterday|today)\b/i.test(message);
  const receiptList=/\b(?:history|recent transactions?|find.*transactions?|search.*transactions?|(?:show|list|retrieve|get)\b.*\btransactions?|transactions?\b.*\b(?:from|between|on|last|yesterday|today))\b/i.test(message);
  const summaryRequest=/\b(?:dashboard|chart|trends?|inflow|outflow|cash.?flow|summari[sz]e|summary|finance|financial|activity)\b/i.test(message);
  if (receiptList && (!marketFraudCheck || explicitReceiptList) && !has(summaryRequest?['search_transactions','get_company_activity','open_saved_dashboard','get_finance_report']:['search_transactions'])) return 'Call search_transactions for the requested owned receipt list; an aggregate activity dashboard does not replace transaction history.';
  return null;
}
module.exports = { DRAFT_INTENT, references, narrativeIssue, relevanceIssue, scheduledCoverageRequest };
