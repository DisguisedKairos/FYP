import {state,ui,api,esc,icon,money,emptyFilters,navigate,captureSession,recoverSession} from './core.js';
import {heading,transactionTable} from './views.js';
import {companyCharts} from './company-charts.js';

// A standing transaction dashboard built from the same owned, read-only
// company-activity and history reads that the assistant charts use.
const DAY=86400000,MAX_DAYS=366,COMPANY_ROWS=8,RECENT_ROWS=8;
const PERIODS=[['last30','Last 30 days'],['last90','Last 90 days'],['months6','Past 6 months'],['months12','Past 12 months'],['custom','Custom dates']];
const CHARTS=[['bar','Bar graph'],['line','Line graph'],['table','Table only']];
let controller,generation=0;

const sgToday=(now=Date.now())=>new Date(now+8*3600000).toISOString().slice(0,10);
const shift=(date,days)=>new Date(Date.parse(date+'T00:00:00Z')+days*DAY).toISOString().slice(0,10);
function monthStart(date,back){const d=new Date(date+'T00:00:00Z');d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-back);return d.toISOString().slice(0,10);}
export function periodRange(period,{from='',to='',now=Date.now()}={}){
 const today=sgToday(now);
 if(period==='last30')return {from:shift(today,-29),to:today};
 if(period==='months6')return {from:monthStart(today,5),to:today};
 if(period==='months12')return {from:monthStart(today,11),to:today};
 if(period==='custom'){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to))throw new Error('Choose both a start and an end date.');
  if(from>to)throw new Error('The start date must be on or before the end date.');
  if(to>today)throw new Error('Choose dates up to today. Future activity is not recorded yet.');
  if((Date.parse(to)-Date.parse(from))/DAY+1>MAX_DAYS)throw new Error('Choose a period of at most 366 days.');
  return {from,to};
 }
 return {from:shift(today,-89),to:today};
}
function current(){
 return state.remote.transactionDashboard||(state.remote.transactionDashboard={filters:{period:'last90',chartType:'bar',...periodRange('last90')},loading:false,error:'',activity:null,recent:null});
}
export function cancelTransactionDashboard(){generation++;controller?.abort();}

const options=(values,selected)=>values.map(([value,label])=>'<option value="'+esc(value)+'"'+(value===selected?' selected':'')+'>'+esc(label)+'</option>').join('');
function filtersHtml(w){
 const f=w.filters,custom=f.period==='custom',today=sgToday();
 return '<form id="txn-dashboard-filters" class="panel txn-dash-filters" aria-label="Dashboard period"><div class="field"><label for="txn-dash-period">Period</label><select id="txn-dash-period" name="period">'+options(PERIODS,f.period)+'</select></div>'+
  (custom?'<div class="field"><label for="txn-dash-from">From</label><input id="txn-dash-from" name="from" type="date" required max="'+today+'" value="'+esc(f.from)+'"></div><div class="field"><label for="txn-dash-to">To</label><input id="txn-dash-to" name="to" type="date" required max="'+today+'" value="'+esc(f.to)+'"></div>':'')+
  '<div class="field"><label for="txn-dash-chart">Chart</label><select id="txn-dash-chart" name="chartType">'+options(CHARTS,f.chartType)+'</select></div>'+
  '<div class="txn-dash-apply"><button type="submit" class="button"'+(w.loading?' disabled':'')+'>'+(custom?'Apply dates':'Refresh')+'</button></div></form>';
}
function stat(label,value,detail,kind=''){
 return '<div class="txn-dash-stat '+kind+'"><span class="txn-dash-stat-label">'+esc(label)+'</span><strong>'+value+'</strong>'+(detail?'<span class="txn-dash-stat-detail">'+esc(detail)+'</span>':'')+'</div>';
}
function statsHtml(data){
 const t=data.totals;
 return '<section class="txn-dash-stats" aria-label="Period totals">'+
  stat('Money received',money(t.incomeCents),'Completed external receipts','received')+
  stat('Money paid',money(t.outgoingCents),'Completed external payments','paid')+
  stat('Net movement',money(t.netCents),t.netCents>=0?'More received than paid':'More paid than received',t.netCents>=0?'positive':'negative')+
  stat('Transactions',String(t.transactionCount),t.companyCount+' compan'+(t.companyCount===1?'y':'ies')+' or billers')+
  stat('Awaiting review',String(t.pendingCount),'Funds are not reserved','pending')+
  stat('Rejected',String(t.rejectedCount),'No funds moved','rejected')+
 '</section>';
}
function recentHtml(w){
 const r=w.recent;
 const body=!r?'<p role="status">Loading transactions…</p>':r.error?'<p class="error-message" role="alert">'+esc(r.error)+'</p>':transactionTable(r.transactions,{compact:true})+(r.transactions.length?'<div class="table-footer"><span>Latest '+r.transactions.length+' of '+r.pagination.total+' in this period, including own-account transfers</span><span>Dates in SGT · SGD</span></div>':'');
 return '<section class="panel transactions-panel" aria-labelledby="txn-dash-recent-title"><div class="section-heading"><h2 id="txn-dash-recent-title">Latest transactions in this period</h2><button type="button" class="text-button" data-txn-dash="activity">Open in Activity '+icon('arrow')+'</button></div>'+body+'</section>';
}
export function transactionDashboardPage(){
 const w=current(),f=w.filters,data=w.activity;
 const head=heading('Transaction dashboard','Money in, money out, counterparties and payment status for your business accounts.','<button type="button" class="button secondary" data-txn-dash="ask">'+icon('chat')+'<span>Ask GLDB</span></button><a class="button" href="/activity" data-nav="activity">'+icon('activity')+'<span>All activity</span></a>');
 const period='<p class="muted txn-dash-period" data-txn-dash-period>'+esc(f.from)+' to '+esc(f.to)+' (inclusive, Singapore time). '+esc(data?.scope||'Only transactions on your accounts.')+'</p>';
 let content;
 if(w.loading&&!data)content='<div class="panel loading-state" role="status">Loading your transaction dashboard…</div>';
 else if(w.error)content='<div class="panel error-message" role="alert"><p>'+esc(w.error)+'</p><button type="button" class="text-button" data-txn-dash="retry">Try again</button></div>';
 else if(data)content=statsHtml(data)+companyCharts(data,'txn-dash',{chartType:f.chartType})+'<p class="chart-note txn-dash-hint">Select a company bar to open its transactions in Activity.</p>'+recentHtml(w);
 else content='';
 return head+filtersHtml(w)+period+'<div class="txn-dash-body" aria-busy="'+(w.loading?'true':'false')+'">'+content+'</div>';
}

export async function loadTransactionDashboard({form}={}){
 if(!state.user||state.signingOut)return;
 const w=current();
 if(form){
  const values=Object.fromEntries(new FormData(form)),period=PERIODS.some(([key])=>key===values.period)?values.period:'last90';
  const chartType=CHARTS.some(([key])=>key===values.chartType)?values.chartType:'bar';
  try{w.filters={period,chartType,...periodRange(period,{from:values.from,to:values.to})};}
  catch(error){w.filters={...w.filters,period,chartType};w.error=error.message;w.activity=null;w.recent=null;ui.render();return;}
 }else if(w.filters.period!=='custom')w.filters={...w.filters,...periodRange(w.filters.period)};
 controller?.abort();controller=new AbortController();
 const request=++generation,valid=captureSession(),signal=controller.signal,active=()=>valid()&&request===generation&&state.remote.transactionDashboard===w;
 const {from,to}=w.filters;
 w.loading=true;w.error='';w.recent=null;
 if(state.route.page==='transactionDashboard')ui.render();
 try{
  const [activity,recent]=await Promise.all([
   api('/company-activity?'+new URLSearchParams({scope:'all',from,to,page:'1',pageSize:String(COMPANY_ROWS)}),undefined,'GET',{signal}),
   api('/transactions?'+new URLSearchParams({from,to,page:'1',pageSize:String(RECENT_ROWS)}),undefined,'GET',{signal}).catch(error=>{if(error.status===-1)throw error;return {error:error.message};}),
  ]);
  if(!active())return;
  w.activity=activity.dashboard;w.recent=recent.error?{error:recent.error}:{transactions:recent.transactions,pagination:recent.pagination};
 }catch(error){
  if(!active()||error.status===-1)return;
  if(await recoverSession(error)||!active())return;
  w.activity=null;w.error=error.message;
 }finally{
  if(active()){w.loading=false;if(state.route.page==='transactionDashboard')ui.render();}
 }
}

function openActivity(filters){
 state.filters={...emptyFilters(),...filters};state.historyPage=1;
 navigate('activity');
}
export async function transactionDashboardControl(control){
 const command=control.dataset.txnDash;
 if(command==='ask'){ui.composeAssistant?.('Summarize my inflow and outflow over the last 90 days.');return true;}
 if(command==='retry'){await loadTransactionDashboard();return true;}
 const w=state.remote.transactionDashboard;
 if(command==='activity'&&w){openActivity({from:w.filters.from,to:w.filters.to});return true;}
 if(control.dataset.companyChoice&&state.route.page==='transactionDashboard'&&control.closest('.txn-dash-body')&&w){
  openActivity({from:w.filters.from,to:w.filters.to,counterparty:control.dataset.companyChoice,externalOnly:'true',dateBasis:'activity'});
  return true;
 }
 return false;
}
export function transactionDashboardChange(target){
 const form=target.closest?.('#txn-dashboard-filters');
 if(!form)return false;
 const w=current();
 if(target.name==='chartType'){w.filters={...w.filters,chartType:target.value};ui.render();return true;}
 if(target.name==='period'){
  if(target.value==='custom'){w.filters={...w.filters,period:'custom'};ui.render();document.querySelector('#txn-dash-from')?.focus();return true;}
  loadTransactionDashboard({form});return true;
 }
 return true;
}
