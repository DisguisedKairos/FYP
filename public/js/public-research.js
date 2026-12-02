import {esc,fullDate} from './core.js';
function safeUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}}
const sourceLink=(url,title)=>'<a class="public-research-citation" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">'+esc(title||new URL(url).hostname)+'</a>';
// Sources stay collapsed under the answer, like the assistant's Evidence list.
function sourcesHtml(message,key,body){
 if(!body)return '';
 return '<details class="assistant-sources" data-sources-key="'+esc(key)+'"'+(message?.sourcesExpanded?.[key]?' open':'')+'><summary>Sources</summary>'+body+'</details>';
}
function addSource(sources,value,title){const url=safeUrl(value);if(url&&!sources.has(url))sources.set(url,title);}
// A citation marker such as "([csa.gov.sg](https://...))" is removed from the text; its link is listed under Sources.
function partHtml(part,sources){
 let at=0,html='';
 for(const a of part.annotations||[]){
  const url=safeUrl(a.url);if(!url||!Number.isInteger(a.start)||!Number.isInteger(a.end)||a.start<at||a.end<=a.start||a.end>part.text.length)continue;
  addSource(sources,url,a.title);
  const cited=part.text.slice(a.start,a.end),marker=/^\s*\(?\s*\[[^\]]*\]\(\S*\)\s*\)?\s*$/.test(cited);
  html+=marker?esc(part.text.slice(at,a.start).replace(/[ \t]+$/,'')):esc(part.text.slice(at,a.end));at=a.end;
 }
 return html+esc(part.text.slice(at));
}
// Research text arrives as markdown; show headings and **bold** as emphasis instead of raw symbols. Input is already escaped.
const markdownLite=html=>html.replace(/^[ \t]*#{1,6}[ \t]+(.+)$/gm,'<strong>$1</strong>').replace(/\*\*([^*\n]+?)\*\*/g,'<strong>$1</strong>');
function counterpartyHtml(scan,message){
 if(!scan)return '';
 const labels={completed:'Research completed; identity review required',partial:'Partial research; some checks unavailable',unavailable:'Public research unavailable',no_counterparties:'No searchable recent counterparties'};
 const links=(scan.officialSources||[]).map(source=>{const url=safeUrl(source.url);return url?'<li><a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">'+esc(source.title)+'</a></li>':'';}).join('');
 return '<section class="public-research-card counterparty-scan" aria-label="Counterparty news and compliance research"><h3>Counterparty news and compliance research</h3><p role="status">'+esc(labels[scan.status]||'Review the research coverage')+'</p><p class="chart-note">Selected '+esc(scan.companies.length)+' of '+esc(scan.totalCompanyCount)+' recorded names from completed external receipts over the last '+esc(scan.period.days)+' days. '+esc(scan.omittedCompanyCount)+' names were omitted. Public searches use only selected names and a generic industry topic.</p>'+(scan.companies.length?'<p>Names selected: '+scan.companies.map(esc).join('; ')+'. Industry context: '+esc(scan.industryTopic)+'.</p>':'<p>No company names were sent for public research. Use a business account with completed external receipts or open the official sources below.</p>')+(scan.failures||[]).map(f=>'<p class="notice">'+esc(f.message)+'</p>').join('')+'<p class="chart-note">'+esc(scan.scope)+'</p><p class="notice">Name-based web research cannot establish sanctions clearance, full compliance or permission to pay. Review source dates, legal entity identifiers and applicable jurisdictions with a human reviewer. A missing search result is inconclusive.</p>'+(links?'<details class="assistant-sources" data-sources-key="counterparty"'+(message?.sourcesExpanded?.counterparty?' open':'')+'><summary>Official sources for manual checks</summary><ul>'+links+'</ul></details>':'')+'</section>';
}
function newsInsightsHtml(report,message){
 if(!report)return '';
 const open=message.newsExpanded?' open':'';
 if(report.status==='unavailable')return '<details class="public-research-card news-insights news-insights-unavailable" aria-label="News advice coverage"'+open+'><summary><strong>News advice unavailable</strong><span class="news-advice-status">No verified advice or advisory flags</span></summary><h3>No sourced news advice available</h3><p role="status">'+esc(report.summary)+'</p><p class="chart-note">Coverage checked '+esc(fullDate(report.checkedAt))+'.</p><p class="notice">'+esc(report.scope)+'</p></details>';
 const flags={watch:'Watch this development',human_review:'Consider human review',insufficient_evidence:'Insufficient evidence'},categories={compliance:'Compliance',reputation:'Reputation',cybersecurity:'Cybersecurity',liquidity:'Funding and liquidity',supply_chain:'Supply chain',market:'Market conditions'};
 const counts=[['human_review','Human review'],['watch','Watch'],['insufficient_evidence','Uncertain']].map(([flag,label])=>{const count=(report.insights||[]).filter(item=>item.flag===flag).length;return count?'<span data-news-count="'+flag+'">'+label+': '+count+'</span>':'';}).filter(Boolean).join(' &middot; ');
 const coverage=report.coverageGaps?.length||report.omittedParts;
 const context=report.businessContext;
 const company=context?'<details class="news-business-context"><summary>For '+esc(context.companyName)+'</summary><p>'+esc(context.planningProfile)+' &middot; '+context.markets.map(esc).join(', ')+'</p><p>Activities: '+context.operations.map(esc).join('; ')+'. Priorities: '+context.priorities.map(esc).join('; ')+'.</p><p class="chart-note">'+esc(context.configuration)+'</p></details>':'';
 return '<details class="public-research-card news-insights" aria-label="News advice and advisory flags"'+open+'><summary><strong>News advice and advisory flags</strong><span class="news-advice-status">'+counts+(coverage?' &middot; Limited coverage':'')+'</span></summary><p>'+esc(report.summary)+'</p><p class="chart-note">Checked '+esc(fullDate(report.checkedAt))+'. Verify source dates and legal identity independently.</p>'+(coverage?'<p class="notice">Some research is missing or omitted. This does not establish safety or misconduct.</p>':'')+(report.insights||[]).map((item,index)=>'<details class="news-insight" data-news-flag="'+esc(item.flag)+'" data-news-index="'+index+'"'+(message.newsFlagsExpanded?.[index]?' open':'')+'><summary><span class="news-insight-label">'+esc(flags[item.flag]||'Review the evidence')+' &middot; '+esc(categories[item.category]||'Business context')+'</span><strong>'+esc(item.headline)+'</strong></summary><p>'+esc(item.why)+'</p><ul>'+item.recommendations.map(value=>'<li>'+esc(value)+'</li>').join('')+'</ul>'+sourcesHtml(message,'news-'+index,item.evidence.map(e=>'<blockquote>'+esc(e.quote)+'</blockquote><p class="news-insight-source">'+e.sources.map(source=>{const url=safeUrl(source.url);return url?sourceLink(url,source.title):'';}).filter(Boolean).join(' &middot; ')+'</p>').join(''))+'</details>').join('')+company+'<p class="notice">Chat-only advisory flags; news is not proof of fraud. No banking action was taken.</p><p class="chart-note">'+esc(report.scope)+'</p></details>';
}
export function publicResearchHtml(message){
 return newsInsightsHtml(message.newsInsights,message)+counterpartyHtml(message.counterpartyScan,message)+(Array.isArray(message.publicResearch)?message.publicResearch:[]).slice(0,2).map((result,index)=>{
  const sources=new Map(),text=(result.parts||[]).map(p=>'<p>'+markdownLite(partHtml(p,sources))+'</p>').join('');
  for(const source of Array.isArray(result.sources)?result.sources:[])addSource(sources,source?.url,source?.title);
  const list=[...sources].map(([url,title])=>'<li>'+sourceLink(url,title)+'</li>').join('');
  return '<section class="public-research-card" aria-label="Sourced public research"><h3>'+esc(result.title)+'</h3><p class="chart-note">Public sources checked '+fullDate(result.checkedAt)+'. Publication dates appear in the report where available.</p><div class="public-research-text">'+text+'</div><p class="chart-note">'+esc(result.scope)+'</p>'+sourcesHtml(message,'research-'+index,list&&'<ul>'+list+'</ul>')+'</section>';
 }).join('');
}
