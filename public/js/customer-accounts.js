import {state,ui,api,esc,icon,money,fullDate,shortDate,statusPill,captureSession,recoverSession} from './core.js';
import {heading} from './views.js';

// Read-only bank staff review of customer businesses and accounts.
const STATUSES=[['all','All customers'],['approved','Approved businesses'],['pending_review','Business review pending'],['rejected','Business rejected'],['none','No business profile']];
const BUSINESS={approved:'Approved',pending_review:'Pending review',rejected:'Rejected'};
const CASE={open:'Unclaimed',in_review:'Being reviewed',closed:'Resolved'};
let controller,generation=0,detailController,detailGeneration=0;

function current(){
  return state.remote.customerAccounts||(state.remote.customerAccounts={filters:{q:'',status:'all',page:1},loading:false,error:'',data:null,selected:null,detail:null,detailError:'',detailLoading:false});
}
export function cancelCustomerAccounts(){generation++;detailGeneration++;controller?.abort();detailController?.abort();}
const tag=(text,kind='')=>'<span class="tag '+kind+'">'+esc(text)+'</span>';
const businessTag=status=>status?tag(BUSINESS[status]||status,status==='approved'?'':'tag-muted'):tag('No business','tag-muted');
function tile(label,value,detail=''){return '<div class="txn-dash-stat"><span class="txn-dash-stat-label">'+esc(label)+'</span><strong>'+value+'</strong>'+(detail?'<span class="txn-dash-stat-detail">'+esc(detail)+'</span>':'')+'</div>';}
const row=(label,value)=>'<div><dt>'+esc(label)+'</dt><dd>'+(value===undefined||value===null||value===''?'Not recorded':esc(value))+'</dd></div>';

function listHtml(w){
  const d=w.data;
  if(w.loading&&!d)return '<div class="panel loading-state" role="status">Loading customer accounts…</div>';
  if(w.error)return '<div class="panel error-message" role="alert"><p>'+esc(w.error)+'</p><button type="button" class="text-button" data-customers="refresh">Try again</button></div>';
  if(!d)return '';
  const t=d.totals,p=d.pagination;
  return '<section class="txn-dash-stats customer-totals" aria-label="Customer totals">'+
    tile('Customers',String(t.customers),t.approved+' approved businesses')+tile('Business review pending',String(t.pending),t.rejected+' rejected')+
    tile('Active accounts',String(t.activeAccounts),'Across all customers')+tile('Total balances',money(t.balanceCents),'Active accounts')+
    tile('Open investigation cases',String(t.openCases),'Customer payments under review')+tile('Shown',String(p.total),'Matching this search')+'</section>'+
    '<section class="panel transactions-panel" aria-labelledby="customer-list-title"><div class="section-heading"><h2 id="customer-list-title">Customers</h2><span class="tag">'+esc(p.total)+' matching</span></div>'+
    (d.customers.length?'<div class="table-scroll"><table class="customer-table"><thead><tr><th>Business / operator</th><th>Industry</th><th>Business status</th><th>Accounts</th><th>Balance</th><th>Last activity</th><th>Open cases</th><th><span class="sr-only">Review</span></th></tr></thead><tbody>'+
      d.customers.map(c=>'<tr><td><strong>'+esc(c.business?.legalName||c.name)+'</strong><small>'+esc(c.name)+' · '+esc(c.email)+'</small>'+(c.business?.registrationNumber?'<small>UEN '+esc(c.business.registrationNumber)+'</small>':'')+'</td>'+
        '<td>'+esc(c.business?.industry||'—')+'</td><td>'+businessTag(c.business?.status)+'</td><td>'+esc(c.activeAccountCount)+(c.accountCount>c.activeAccountCount?'<small>'+esc(c.accountCount-c.activeAccountCount)+' closed</small>':'')+'</td>'+
        '<td>'+money(c.balanceCents)+'</td><td>'+(c.lastActivityAt?shortDate(c.lastActivityAt):'None')+'</td>'+
        '<td>'+(c.openCaseCount?'<strong class="customer-alert">'+esc(c.openCaseCount)+'</strong>':'0')+(c.pendingReviewCount?'<small>'+esc(c.pendingReviewCount)+' awaiting review</small>':'')+'</td>'+
        '<td><button type="button" class="button secondary" data-customer-id="'+esc(c.id)+'" aria-label="Review '+esc(c.business?.legalName||c.name)+'">Review '+icon('arrow')+'</button></td></tr>').join('')+'</tbody></table></div>'
      :'<div class="empty-state">'+icon('search')+'<h3>No customers match this search.</h3><p>Try a business name, operator email, UEN or account number.</p></div>')+
    '<div class="pagination"><button type="button" class="button secondary" data-customers="prev" '+(p.page<=1||w.loading?'disabled':'')+'>Previous</button><span>Page '+p.page+' of '+p.totalPages+'</span><button type="button" class="button secondary" data-customers="next" '+(p.page>=p.totalPages||w.loading?'disabled':'')+'>Next</button></div></section>';
}

function detailHtml(w){
  const d=w.detail,back='<button type="button" class="button secondary" data-customers="back">All customers</button>';
  if(w.detailLoading&&!d)return heading('Customer record','Loading the read-only customer record…',back)+'<div class="panel loading-state" role="status">Loading customer record…</div>';
  if(w.detailError)return heading('Customer record','The customer record could not be loaded.',back)+'<div class="panel error-message" role="alert"><p>'+esc(w.detailError)+'</p><button type="button" class="text-button" data-customers="retry-detail">Try again</button></div>';
  if(!d)return heading('Customer record','',back);
  const b=d.business,a=d.activity30,total=d.accounts.filter(x=>x.status==='active').reduce((s,x)=>s+x.balanceCents,0);
  return heading(b?.legalName||d.customer.name,'Read-only customer record. Opening it was written to the audit log.',back)+
    '<div class="notice">'+esc(d.scope)+'</div>'+
    '<div class="customer-detail-grid"><section class="panel"><h2>Business</h2>'+(b?'<dl class="review-list">'+row('Legal name',b.legalName)+row('UEN',b.registrationNumber)+row('Legal form',b.legalForm)+row('Country',b.country)+row('Industry',b.industry)+row('Registered address',b.registeredAddress)+'<div><dt>Status</dt><dd>'+businessTag(b.status)+'</dd></div>'+row('Registered',shortDate(b.createdAt))+'</dl>':'<p>No business profile is registered for this customer.</p>')+'</section>'+
    '<section class="panel"><h2>Authorized operator</h2><dl class="review-list">'+row('Name',d.customer.name)+row('Email',d.customer.email)+row('Authenticator',d.customer.mfaEnabled?'Enabled':'Not enabled')+row('Customer since',shortDate(d.customer.createdAt))+'</dl></section></div>'+
    '<section class="txn-dash-stats" aria-label="Last 30 days">'+tile('Total active balance',money(total),d.accounts.filter(x=>x.status==='active').length+' active accounts')+tile('Received, last 30 days',money(a.receivedCents),'Completed external receipts')+tile('Paid, last 30 days',money(a.paidCents),'Completed external payments')+tile('Completed',String(a.completedCount),'Last 30 days')+tile('Awaiting review',String(a.pendingCount),'Funds are not reserved')+tile('Rejected',String(a.rejectedCount),'No funds moved')+'</section>'+
    '<section class="panel"><h2>Accounts</h2><div class="table-scroll"><table><thead><tr><th>Account</th><th>Number</th><th>Product</th><th>Status</th><th>Balance</th><th>Opened</th></tr></thead><tbody>'+d.accounts.map(x=>'<tr><td><strong>'+esc(x.name)+'</strong></td><td>'+esc(x.number)+'</td><td>'+esc((x.productType||'').replaceAll('_',' ')||'—')+'</td><td>'+esc(x.status)+'</td><td>'+money(x.balanceCents)+'</td><td>'+shortDate(x.createdAt)+'</td></tr>').join('')+'</tbody></table></div></section>'+
    '<section class="panel"><h2>Latest transactions</h2>'+(d.recentTransactions.length?'<div class="table-scroll"><table><thead><tr><th>Date</th><th>Description</th><th>Account</th><th>Amount</th><th>Status</th><th>Investigation</th></tr></thead><tbody>'+d.recentTransactions.map(t=>'<tr><td>'+fullDate(t.requestedAt)+'</td><td><strong>'+esc(t.description)+'</strong><small>'+esc(t.internal?'Own-account transfer':t.counterparty||'')+'</small></td><td>'+esc(t.accountNumber)+'</td><td><span class="transaction-amount '+(t.amountCents>0?'incoming':'')+'">'+(t.amountCents>0?'+':'')+money(t.amountCents)+'</span></td><td>'+statusPill(t.status)+'</td><td>'+(t.caseId?'<button type="button" class="text-button" data-customer-case="'+esc(t.caseId)+'">'+esc(CASE[t.caseStatus]||t.caseStatus)+' '+icon('arrow')+'</button>':'—')+'</td></tr>').join('')+'</tbody></table></div><p class="muted">Latest ten entries. Times in SGT.</p>':'<p>No transactions recorded.</p>')+'</section>'+
    '<div class="customer-detail-grid"><section class="panel"><h2>Active scheduled payments</h2>'+(d.schedules.items.length?'<div class="table-scroll"><table><thead><tr><th>Next run</th><th>Payee</th><th>Frequency</th><th>Amount</th></tr></thead><tbody>'+d.schedules.items.map(s=>'<tr><td>'+(s.nextRunAt?fullDate(s.nextRunAt):'—')+'</td><td>'+esc(s.payee||'—')+(s.reference?'<small>Ref '+esc(s.reference)+'</small>':'')+'</td><td>'+esc(s.frequency)+'</td><td>'+money(s.amountCents)+'</td></tr>').join('')+'</tbody></table></div>'+(d.schedules.activeCount>d.schedules.items.length?'<p class="muted">Showing '+d.schedules.items.length+' of '+d.schedules.activeCount+'.</p>':''):'<p>No active scheduled payments.</p>')+'</section>'+
    '<section class="panel"><h2>Investigation cases</h2>'+(d.cases.length?'<ul class="customer-cases">'+d.cases.map(c=>'<li><div><strong>'+money(c.amountCents)+' to '+esc(c.counterparty||'payee')+'</strong><small>'+esc(CASE[c.status]||c.status)+(c.outcome?' · '+esc(c.outcome.replaceAll('_',' ')):'')+(c.score!==null?' · score '+esc(c.score)+' / 100':'')+' · updated '+shortDate(c.updatedAt)+'</small>'+c.reasons.map(r=>'<small>'+esc(r)+'</small>').join('')+'</div><button type="button" class="text-button" data-customer-case="'+esc(c.id)+'">Open '+icon('arrow')+'</button></li>').join('')+'</ul>':'<p>No investigation cases for this customer.</p>')+'</section></div>';
}

export function customerAccountsPage(){
  if(state.user?.role!=='admin')return '';
  const w=current();
  if(w.selected)return detailHtml(w);
  const options=STATUSES.map(([value,label])=>'<option value="'+value+'"'+(w.filters.status===value?' selected':'')+'>'+esc(label)+'</option>').join('');
  return heading('Customer accounts','Review customer businesses, accounts, balances and open investigations. This view is read-only.','<button type="button" class="button secondary" data-customers="refresh" '+(w.loading?'disabled':'')+'>'+icon('activity')+'<span>Refresh</span></button>')+
    '<form id="customer-filters" class="panel customer-filters" role="search" aria-label="Find customers"><div class="field"><label for="customer-search">Search</label><input id="customer-search" name="q" maxlength="100" value="'+esc(w.filters.q)+'" placeholder="Business, operator, email, UEN or account number"></div>'+
    '<div class="field"><label for="customer-status">Business status</label><select id="customer-status" name="status">'+options+'</select></div><div class="customer-filter-actions"><button type="submit" class="button" '+(w.loading?'disabled':'')+'>'+icon('search')+'<span>Search</span></button></div></form>'+
    '<div class="customer-body" aria-busy="'+(w.loading?'true':'false')+'">'+listHtml(w)+'</div>';
}

export async function loadCustomerAccounts({form,page}={}){
  if(state.user?.role!=='admin'||state.signingOut)return;
  const w=current();
  if(form){const values=Object.fromEntries(new FormData(form));w.filters={q:String(values.q||'').trim().slice(0,100),status:STATUSES.some(([key])=>key===values.status)?values.status:'all',page:1};}
  if(page)w.filters={...w.filters,page};
  controller?.abort();controller=new AbortController();
  const request=++generation,valid=captureSession(),signal=controller.signal,active=()=>valid()&&request===generation&&state.remote.customerAccounts===w;
  w.loading=true;w.error='';
  if(state.route.page==='customers')ui.render();
  try{
    const query=new URLSearchParams({...(w.filters.q?{q:w.filters.q}:{}),status:w.filters.status,page:String(w.filters.page)});
    const data=await api('/admin/customers?'+query,undefined,'GET',{signal});
    if(!active())return;
    w.data=data;w.filters={...w.filters,page:data.pagination.page};
  }catch(error){
    if(!active()||error.status===-1)return;
    if(await recoverSession(error)||!active())return;
    w.error=error.message;
  }finally{
    if(active()){w.loading=false;if(state.route.page==='customers')ui.render();}
  }
}

export async function openCustomer(id){
  if(state.user?.role!=='admin'||state.signingOut||!id)return;
  const w=current();
  detailController?.abort();detailController=new AbortController();
  const request=++detailGeneration,valid=captureSession(),signal=detailController.signal,active=()=>valid()&&request===detailGeneration&&state.remote.customerAccounts===w&&w.selected===id;
  w.selected=id;w.detail=null;w.detailError='';w.detailLoading=true;
  ui.render();window.scrollTo?.(0,0);
  try{
    const detail=await api('/admin/customers/'+encodeURIComponent(id),undefined,'GET',{signal});
    if(!active())return;
    w.detail=detail;
  }catch(error){
    if(!active()||error.status===-1)return;
    if(await recoverSession(error)||!active())return;
    w.detailError=error.message;
  }finally{
    if(active()){w.detailLoading=false;if(state.route.page==='customers')ui.render();}
  }
}

export async function customerAccountsControl(control){
  if(state.route.page!=='customers')return false;
  if(control.dataset.customerId){await openCustomer(control.dataset.customerId);return true;}
  const command=control.dataset.customers,w=current();
  if(command==='back'){detailGeneration++;detailController?.abort();w.selected=null;w.detail=null;w.detailError='';w.detailLoading=false;ui.render();if(!w.data)await loadCustomerAccounts();return true;}
  if(command==='refresh'){await loadCustomerAccounts();return true;}
  if(command==='prev'||command==='next'){await loadCustomerAccounts({page:Math.max(1,w.filters.page+(command==='next'?1:-1))});return true;}
  if(command==='retry-detail'){await openCustomer(w.selected);return true;}
  return false;
}
