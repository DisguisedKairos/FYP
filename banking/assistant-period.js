'use strict';

const {HttpError}=require('../models/errors');
const {dateRange}=require('./history');
const DAY=86400000;
const MONTHS='jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const names=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const QUARTERS=/\b(?:Q([1-4])\s*(?:of\s+)?(\d{4})?|(?:the\s+)?(first|second|third|fourth|[1-4](?:st|nd|rd|th)?)\s+quarter(?:\s+(?:of\s+)?(\d{4}))?)\b/gi;
const CURRENCY_PREFIX=/(?:\b(?:SGD|USD|EUR|MYR|AUD|GBP|CNY|HKD|JPY|INR|CHF)|US\$|S?\$|[\u00a3\u00a5\u20ac])\s*(?:["'\u201c\u2018(]\s*)?$/i;
const day=value=>new Date(value+8*3600000).toISOString().slice(0,10);
const fail=()=>new HttpError(400,'Specify a valid start date and end date, for example 1 November 2026 to 19 November 2026 or 01/11/2026 to 19/11/2026 (DD/MM/YYYY). Dates are inclusive in Singapore time.');
const format=(year,month,date)=>String(year).padStart(4,'0')+'-'+String(month).padStart(2,'0')+'-'+String(date).padStart(2,'0');
const SMALL=Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((word,index)=>[word,index]));
const TENS={twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90};
function writtenCount(text){
  const parts=text.toLowerCase().split(/[ -]+/);
  if(parts.length===1&&['a','an'].includes(parts[0]))return 1;
  const small=words=>words.length===1?(SMALL[words[0]]??TENS[words[0]]):words.length===2&&TENS[words[0]]&&SMALL[words[1]]>0&&SMALL[words[1]]<10?TENS[words[0]]+SMALL[words[1]]:undefined;
  const hundred=parts.indexOf('hundred');
  if(hundred===-1)return small(parts);
  const head=hundred===1?(SMALL[parts[0]]??(['a','an'].includes(parts[0])?1:undefined)):undefined;
  if(!head||head>9)return undefined;
  const rest=parts.slice(2);if(rest[0]==='and')rest.shift();
  const tail=rest.length?small(rest):0;
  return tail===undefined?undefined:head*100+tail;
}
function normalizeDurations(message){
  const words=[...Object.keys(SMALL),...Object.keys(TENS),'a','an','hundred','and'].join('|');
  return message.replace(new RegExp('\\b((?:'+words+')(?:[ -]+(?:'+words+')){0,5})\\s+(days?|weeks?|months?)\\b','gi'),(whole,count,unit)=>{const number=writtenCount(count);return number===undefined?whole:number+' '+unit;})
    .replace(/\bprevious(?=\s+\d+\s+(?:days?|weeks?|months?)\b)/gi,'last');
}
function expandNamedRanges(message){
  const date='(\\d{1,2})(?:st|nd|rd|th)?',join='\\s*(?:to|through|until|and|[-\u2013\u2014])\\s*',year='(?:\\s*,?\\s*(\\d{4}))?',end='\\b(?!\\s*(?:'+MONTHS+')\\b)';
  const stamp=(date,month,year)=>date+' '+month+(year?' '+year:'');
  return message.replace(new RegExp('\\b'+date+join+date+'\\s+('+MONTHS+')'+year+'\\b','gi'),(_all,first,last,month,y)=>stamp(first,month,y)+' to '+stamp(last,month,y))
    .replace(new RegExp('\\b('+MONTHS+')\\s+'+date+year+join+date+year+end,'gi'),(_all,month,first,y1,last,y2)=>stamp(first,month,y1||y2)+' to '+stamp(last,month,y2||y1))
    .replace(new RegExp('\\b'+date+'\\s+('+MONTHS+')'+year+join+date+year+end,'gi'),(_all,first,month,y1,last,y2)=>stamp(first,month,y1||y2)+' to '+stamp(last,month,y2||y1));
}
function explicitDates(message,year){
  const pattern=new RegExp('\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[-/\\.]\\d{1,2}[-/\\.]\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:'+MONTHS+')(?:\\s*,?\\s*\\d{4})?|(?:'+MONTHS+')\\s+\\d{1,2}(?:st|nd|rd|th)?(?:\\s*,?\\s*\\d{4})?)\\b','gi');
  const dates=[...message.matchAll(pattern)].map(match=>{
    const raw=match[0];let parts;
    if(/^\d{4}-/.test(raw))return {value:raw,index:match.index,end:match.index+raw.length};
    if((parts=/^(\d{1,2})[-/\.](\d{1,2})[-/\.](\d{4})$/.exec(raw)))return {value:format(+parts[3],+parts[2],+parts[1]),index:match.index,end:match.index+raw.length};
    parts=new RegExp('^(\\d{1,2})(?:st|nd|rd|th)?\\s+('+MONTHS+')(?:\\s*,?\\s*(\\d{4}))?$','i').exec(raw);
    if(parts)return {year:parts[3]?+parts[3]:null,month:names.indexOf(parts[2].slice(0,3).toLowerCase())+1,date:+parts[1],index:match.index,end:match.index+raw.length};
    parts=new RegExp('^('+MONTHS+')\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?$','i').exec(raw);
    return {year:parts[3]?+parts[3]:null,month:names.indexOf(parts[1].slice(0,3).toLowerCase())+1,date:+parts[2],index:match.index,end:match.index+raw.length};
  });
  // A year written on either endpoint applies to an adjacent named date too.
  const stated=dates.map(d=>d.year || (d.value?Number(d.value.slice(0,4)):null)).filter(Boolean);
  for(const d of dates)if(!d.value)d.value=format(d.year||stated[0]||year,d.month,d.date);
  return dates;
}
function withoutRecordText(message,{recordText,company}={}){
  const erase=match=>' '.repeat(match.length);
  const patternFor=value=>value.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+');
  const prefix='\\b(?:containing|matching|mentioning|reference|ref|description|memo)\\b(?:[ \\t]+(?:is|was|reads?|says?|equals?|contains?)|[ \\t]*[:=])?[ \\t]*';
  const quoted=/(?:"[^"\r\n]*"|'[^\r\n]*?'(?=\s|[.!?,;:]|$)|\u201c[^\u201d\r\n]*\u201d|\u2018[^\r\n]*?\u2019(?=\s|[.!?,;:]|$))/;
  let text=message.replace(new RegExp(prefix+quoted.source,'gi'),erase);
  if(typeof recordText==='string'&&recordText.trim()){
    const term=patternFor(recordText);
    text=text.replace(new RegExp(prefix+term+'(?=$|\\s|[.!?,;:])','gi'),erase);
  }
  if(typeof company==='string'&&/[\p{L}\p{N}]/u.test(company)){
    // One bounded quantifier per dot run avoids exponential backtracking when
    // an untrusted label contains many full stops followed by a different word.
    const companyPattern=patternFor(company).replace(/(?:\\\.)+/g,dots=>'\\.{0,'+dots.length/2+'}');
    text=text.replace(new RegExp('(?<![\\p{L}\\p{N}_])'+companyPattern+'(?![\\p{L}\\p{N}_])','giu'),erase);
  }
  return text;
}
function requestedPeriod(message,{now=Date.now,recordText,company,allowUnbounded=false}={}){
  // Literal search terms and record descriptions may themselves contain dates.
  // Reporting dates outside these explicitly labelled strings still apply.
  message=withoutRecordText(message,{recordText,company});
  const unbounded=/\b(?:all(?:\s+(?:the|recorded|available))*\s+dates|all[ -]time|(?:full|entire)(?:\s+transaction)?\s+history)\b/gi;
  let allDates=false,negatedAllDates=false;
  message=message.replace(unbounded,(match,offset)=>{
    const prefix=message.slice(Math.max(0,offset-100),offset);
    if(/\b(?:not|never|avoid|without|excluding|don['\u2019]t)(?:\s+(?:use|using|show|include|search|across|over|the|my|return))*\s*$/i.test(prefix))negatedAllDates=true;
    else allDates=true;
    return ' '.repeat(match.length);
  });
  message=expandNamedRanges(normalizeDurations(message));
  // Currency values and ten-digit account numbers are financial identifiers,
  // not shorthand calendar dates or the endpoints of a date range.
  message=message.replace(/(?:\bSGD\s*|S\$\s*|\$\s*)[-+]?\d[\d,.]*/gi,'[amount]').replace(/\b\d{10}\b/g,'[account]');
  const today=day(now()),year=Number(today.slice(0,4)),dates=explicitDates(message,year);
  const relatives=[...message.matchAll(/\b(?:today|yesterday|tomorrow|year[ -]to[ -]date|ytd|(?:this|current|last|previous|next)\s+(?:(?:calendar\s+)?year|week|month|quarter)|(?:last|past)\s+\d+\s+(?:days?|weeks?|months?))\b/gi)];
  if(relatives.length){
    const endpoints=[...dates.map(date=>({...date,kind:'date'})),...relatives.map(match=>({kind:'relative',index:match.index,end:match.index+match[0].length,text:match[0]}))].sort((a,b)=>a.index-b.index);
    const joins=endpoints.slice(1).map((last,index)=>message.slice(endpoints[index].end,last.index).trim());
    if(joins.some(join=>/^or$/i.test(join)))throw fail();
    if(joins.some(join=>/^(?:to|through|until|and|[-\u2013\u2014])$/i.test(join))){
      if(endpoints.length!==2)throw fail();
      const [first,last]=endpoints;
      const from=first.kind==='date'?first.value:requestedPeriod(first.text,{now}).from;
      const to=last.kind==='date'?last.value:requestedPeriod(last.text,{now}).to;
      dateRange(new URLSearchParams({from,to}));return {from,to};
    }
  }
  if(dates.length){
    if(dates.length>2)throw fail();
    if(dates.length===2&&/^\s*or\s*$/i.test(message.slice(dates[0].end,dates[1].index)))throw fail();
    let from=dates[0].value,to=dates[1]?.value;
    if(!to){
      const before=message.slice(0,dates[0].index),after=message.slice(dates[0].end);
      if(/\bbetween\s*$/i.test(before)||/^\s*(?:to|until|through|and)\b/i.test(after))throw fail();
      to=/\b(?:since|from)\s*$/i.test(before)?today:from;
    }
    dateRange(new URLSearchParams({from,to}));
    return {from,to};
  }
  const candidates=[...message.matchAll(new RegExp('\\b('+MONTHS+')(?:\\s+(\\d{4}))?\\b','gi'))];
  if(candidates.slice(1).some((last,index)=>/^\s*or\s*$/i.test(message.slice(candidates[index].index+candidates[index][0].length,last.index))))throw fail();
  const monthRanges=candidates.slice(1).map((last,index)=>({first:candidates[index],last})).filter(({first,last})=>/^\s*(?:and|to|through|until|[-\u2013\u2014])\s*$/i.test(message.slice(first.index+first[0].length,last.index)));
  if(monthRanges.length===1){
    const {first,last}=monthRanges[0];
    const firstYear=Number(first[2]||last[2]||year),lastYear=Number(last[2]||first[2]||year);
    const firstMonth=names.indexOf(first[1].slice(0,3).toLowerCase())+1,lastMonth=names.indexOf(last[1].slice(0,3).toLowerCase())+1;
    const from=format(firstYear,firstMonth,1),end=new Date(Date.UTC(lastYear,lastMonth,0)).toISOString().slice(0,10);
    const to=end.slice(0,7)===today.slice(0,7)?today:end;
    dateRange(new URLSearchParams({from,to}));return {from,to};
  }
  if(monthRanges.length>1)throw fail();
  // Never turn an incomplete or misspelled explicit range into a default month.
  if(/\b(?:from|between)\b[\s\S]*\b(?:to|and|until|through)\b[\s\S]*(?:\bdate\b|\d)|\b(?:start|end)\s*date\b|\b\d{1,4}[-/\.]\d{1,2}(?:[-/\.]\d{1,4})?\b/i.test(message))throw fail();
  const relative=/\b(?:last|past)\s+(\d+)\s+(days?|weeks?|months?)\b/i.exec(message);
  if(!relative&&/\b(?:last|past|previous)\s+[-+]?\d\S*\s+(?:days?|weeks?|months?)\b/i.test(message))throw fail();
  if(relative){
    const count=Number(relative[1]),unit=relative[2].toLowerCase();
    if(unit.startsWith('month')){
      if(count<1||count>12)throw new HttpError(400,'Choose between 1 and 12 calendar months.');
      const start=new Date(today.slice(0,7)+'-01T00:00:00Z');start.setUTCMonth(start.getUTCMonth()-(count-1));
      return {from:start.toISOString().slice(0,10),to:today};
    }
    const days=count*(unit.startsWith('week')?7:1);
    if(days<1||days>366)throw new HttpError(400,'Choose a period of between 1 and 366 days.');
    return {from:day(now()-(days-1)*DAY),to:today};
  }
  if(/\byesterday\b/i.test(message))return {from:day(now()-DAY),to:day(now()-DAY)};
  if(/\b(?:(?:this|current|last|previous)\s+week)\b/i.test(message)){
    const weekday=new Date(today+'T00:00:00Z').getUTCDay(),monday=Date.parse(today+'T00:00:00+08:00')-((weekday+6)%7)*DAY;
    return /\b(?:last|previous) week\b/i.test(message)?{from:day(monday-7*DAY),to:day(monday-DAY)}:{from:day(monday),to:today};
  }
  if(/\b(?:this|current) month\b/i.test(message))return {from:today.slice(0,7)+'-01',to:today};
  if(/\b(?:last|previous) month\b/i.test(message)){
    const to=day(Date.parse(today.slice(0,7)+'-01T00:00:00+08:00')-DAY);return {from:to.slice(0,7)+'-01',to};
  }
  const quarter=/\b(this|current|last|previous)\s+quarter\b/i.exec(message);
  if(quarter){
    const start=new Date(Date.UTC(year,Math.floor((Number(today.slice(5,7))-1)/3)*3,1));
    if(/last|previous/i.test(quarter[1]))start.setUTCMonth(start.getUTCMonth()-3);
    const end=new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+3,0)).toISOString().slice(0,10);
    return {from:start.toISOString().slice(0,10),to:quarter[1].match(/this|current/i)?today:end};
  }
  const quarterContext=match=>/\b(?:in|for|during|from)\s*$/i.test(message.slice(0,match.index))||/^\s*(?:instead(?:\s*,?\s*please)?|please)?[\s.!?]*$/i.test(message.slice(match.index+match[0].length));
  const quarters=[...message.matchAll(QUARTERS)].filter(match=>match[2]||match[4]||quarterContext(match));
  if(quarters.length>1)throw fail();
  if(quarters.length){
    const match=quarters[0],number=Number(match[1]||match[3]?.[0])||(['first','second','third','fourth'].indexOf(match[3]?.toLowerCase())+1);
    const y=Number(match[2]||match[4]||year),from=format(y,(number-1)*3+1,1),end=new Date(Date.UTC(y,number*3,0)).toISOString().slice(0,10);
    return {from,to:from<=today&&today<=end?today:end};
  }
  if([...message.matchAll(/\bQ\d+(?:\s+(\d{4}))?\b/gi)].some(match=>match[1]||quarterContext(match)))throw fail();
  const month=candidates.find(m=>m[2]||/\b(?:in|for|during|month of)\s*$/i.test(message.slice(0,m.index))||/^\s*(?:instead(?:\s*,?\s*please)?|please)?[\s.!?]*$/i.test(message.slice(m.index+m[0].length)));
  if(month){
    if(/\b(?:last|previous|next)\s*$/i.test(message.slice(0,month.index))||new RegExp('\\b(?:from|between)\\s+(?:'+MONTHS+')\\b','i').test(message))throw fail();
    const y=Number(month[2]||year),m=names.indexOf(month[1].slice(0,3).toLowerCase())+1;
    const from=format(y,m,1),end=new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
    return {from,to:from.slice(0,7)===today.slice(0,7)?today:end};
  }
  const relativeYear=/\b(this|current|last|previous|next)\s+(?:calendar\s+)?year\b|\byear[ -]to[ -]date\b|\bytd\b/i.exec(message);
  const statedYears=[...message.matchAll(/\b(\d{4})\b/g)].filter(match=>/\b(?:(?:in|for|during)(?:\s+(?:the\s+)?(?:calendar\s+)?year(?:\s+of)?)?|(?:calendar\s+)?year(?:\s+of)?)\s*$/i.test(message.slice(0,match.index))||/^\s*\d{4}[\s.!?]*$/.test(message));
  if(statedYears.length>1||statedYears.length&&/\b\d{4}\s+(?:or|and|to|through|until|[-\u2013\u2014])\s+\d{4}\b/i.test(message))throw fail();
  if(relativeYear||statedYears.length){
    const relative=relativeYear?year+(/last|previous/i.test(relativeYear[1]||'')?-1:/next/i.test(relativeYear[1]||'')?1:0):null;
    const selected=statedYears.length?Number(statedYears[0][1]):relative;
    if(selected>year||relative!==null&&selected!==relative)throw fail();
    const from=format(selected,1,1),to=selected===year?today:format(selected,12,31);
    dateRange(new URLSearchParams({from,to}));return {from,to};
  }
  if(/\btoday\b/i.test(message))return {from:today,to:today};
  if(negatedAllDates){const error=fail();error.code='ASSISTANT_UNBOUNDED_NEGATED';throw error;}
  if(allDates&&!allowUnbounded)throw new HttpError(400,'Choose a past or current reporting period of at most 366 days. An all-date report is not available.');
  if(/\b(?:dates?|yesterday|tomorrow|weeks?|years?|quarters?|hours?)\b|\b(?:last|past|this|previous|current|next)\s+(?:\w+\s+)?(?:days?|months?)\b|\b(?:since|until|before|after)\s+(?:\d|today|a date|date)\b/i.test(message))throw fail();
  return allDates?{unbounded:true}:{};
}
function isDateReply(message){
  message=normalizeDurations(message);
  const remaining=message.replace(QUARTERS,'').replace(/\b\d+(?:st|nd|rd|th)\b/gi,'').replace(new RegExp('\\b(?:'+MONTHS+'|from|to|and|between|on|for|the|since|until|through|today|yesterday|this|last|past|current|previous|days?|weeks?|months?|quarters?|calendar|years?|ytd|dates?|please|yes)\\b','gi'),'').replace(/[\d\s,./!?-]/g,'');
  return !remaining&&new RegExp('\\d|today|yesterday|this|last|past|current|previous|date|quarter|year|ytd|\\b(?:'+MONTHS+')\\b','i').test(message);
}
function clarification(error){
  if(!(error instanceof HttpError)||error.status!==400)throw error;
  return {complete:false,needsClarification:true,clarificationType:'period',items:[{title:'Please clarify the report period',detail:error.message}],actions:[]};
}
function withoutReportDates(text,periods){
  const valid=periods.filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p?.from)&&/^\d{4}-\d{2}-\d{2}$/.test(p?.to));
  if(!valid.length)return text;
  const expanded=expandNamedRanges(text),years=[...new Set(valid.flatMap(p=>[p.from.slice(0,4),p.to.slice(0,4)]))];
  let result=expanded;
  // Reuse the request parser's named, ISO and Singapore date interpretation.
  // Only returned period endpoints and exact full-quarter labels are exempt
  // from numerical-claim screening. Currency values remain financial claims.
  for(const date of explicitDates(expanded,years.length===1?Number(years[0]):0).reverse()){
    if(valid.some(p=>date.value===p.from||date.value===p.to)&&!CURRENCY_PREFIX.test(expanded.slice(0,date.index)))result=result.slice(0,date.index)+'[retrieved report date]'+result.slice(date.end);
  }
  result=result.replace(QUARTERS,(label,digit,year,word,wordYear,offset,source)=>{
    const quarter=Number(digit||({first:1,second:2,third:3,fourth:4}[word?.toLowerCase()]||parseInt(word,10)));
    const selectedYear=Number(year||wordYear||(years.length===1?years[0]:0)),start=(quarter-1)*3+1;
    if(!selectedYear||CURRENCY_PREFIX.test(source.slice(0,offset)))return label;
    const from=format(selectedYear,start,1),to=new Date(Date.UTC(selectedYear,start+2,0)).toISOString().slice(0,10);
    return valid.some(p=>p.from===from&&p.to===to)?'[retrieved report quarter]':label;
  });
  return result.replace(new RegExp('\\b('+MONTHS+')\\s+(\\d{4})\\b','gi'),(label,month,year,offset,source)=>{
    if(CURRENCY_PREFIX.test(source.slice(0,offset)))return label;
    const prefix=year+'-'+String(names.indexOf(month.slice(0,3).toLowerCase())+1).padStart(2,'0');
    return valid.some(p=>p.from.slice(0,7)<=prefix&&prefix<=p.to.slice(0,7))?'[retrieved report month]':label;
  });
}
module.exports={requestedPeriod,isDateReply,clarification,normalizeDurations,withoutReportDates,withoutRecordText};
