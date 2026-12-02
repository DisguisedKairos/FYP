const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve, join } = require('node:path');
const { readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { createFixture, accountNamed, totalBalance } = require('./dft-helpers');
const { launchChrome } = require('./chrome');

const routes = { overview:'/dashboard',business:'/business',accounts:'/accounts', transfers:'/transfers', payments:'/payments', activity:'/activity', schedules:'/scheduled-payments', notifications:'/notifications', fraud:'/fraud-monitoring', rules:'/fraud-rules' };
const snapshot = page => page.evaluate("fetch('/api/dashboard').then(response => response.json())");
const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent`);
const exists = selector => `!!document.querySelector(${JSON.stringify(selector)})`;
const submit = (page, form) => page.click(`${form} button[type="submit"]`);

async function bankingPage(t, name, options, flow) {
  const fixture = await createFixture(t, { riskClient: null });
  const downloads = resolve('test-results', name, 'downloads', `${process.pid}-${Date.now()}`);
  const page = await launchChrome(t, { ...options, downloads });
  try {
    await page.navigate(`${fixture.baseUrl}/login`);
    await page.waitFor(exists('#auth-form'), 'sign-in form');
    await flow(page, fixture, downloads);
    const requests = page.events.filter(event => event.method === 'Network.requestWillBeSent').map(event => event.params.request.url).filter(url => /^https?:/.test(url));
    assert.ok(requests.every(url => new URL(url).hostname === '127.0.0.1'), 'banking and assistant traffic stays on the local application');
    const unexpected = page.errors.filter(error => !(error.source === 'network' && error.url?.endsWith('/api/transfers') && /status of 403/.test(error.text)));
    assert.deepEqual([...new Set(unexpected.map(error => error.text ? `${error.url || error.source}: ${error.text}` : JSON.stringify(error)))], [], 'No JavaScript, unexpected network or CSP errors');
  } catch (error) {
    await page.screenshot(resolve('test-results', `${name}-failure.png`)).catch(() => {});
    throw error;
  }
}
async function login(page, email = 'alex@greenlink.demo') {
  await page.fill('#email', email); await page.fill('#password', 'Greenlink123!'); await submit(page, '#auth-form');
  await page.waitFor(exists('.balance-card'), 'authenticated dashboard');
}
async function nav(page, route) {
  if(route==='assistant'){
    if(!await page.evaluate('!!document.querySelector("#assistant-popup:not([hidden])")'))await page.click('[data-action="assistant-toggle"]');
    await page.waitFor('!!document.querySelector("#assistant-popup:not([hidden])")','assistant popup');return;
  }
  if(await page.evaluate('!!document.querySelector("#assistant-popup:not([hidden])")'))await page.click('[data-action="assistant-close"]');
  await page.click(`.nav-items [data-nav="${route}"]`);
  await page.waitFor(`location.pathname === ${JSON.stringify(routes[route])} && !!document.querySelector('#main-content')`, route);
}
async function logout(page) { if(await page.evaluate('!!document.querySelector("#assistant-popup:not([hidden])")'))await page.click('[data-action="assistant-close"]'); await page.click('[data-action="logout"]'); await page.waitFor(exists('#auth-form'), 'signed out'); }
async function layout(page, context) {
  const size = await page.evaluate('({width:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,modal:document.querySelector("dialog[open]")?.getBoundingClientRect().toJSON()})');
  assert.ok(size.document <= size.width + 1 && size.body <= size.width + 1, `${context}: horizontal overflow ${JSON.stringify(size)}`);
  if (size.modal) assert.ok(size.modal.x >= -1 && size.modal.right <= size.width + 1, `${context}: dialog fits viewport`);
}
async function confirm(page, title) {
  await page.fill('#authorizationPassword', 'Greenlink123!'); await submit(page, '#confirm-money-form');
  await page.waitFor(`document.querySelector('#modal[open] h2')?.textContent === ${JSON.stringify(title)}`, title);
}
async function done(page) { await page.click('#modal .modal-actions [data-action="close-dialog"]'); await page.waitFor('!document.querySelector("#modal").open', 'dialog closed'); }
async function recipientTransfer(page, amount, description) {
  await nav(page, 'transfers'); await page.fill('#toAccountNumber', '1020002001'); await page.fill('#amount', amount); await page.fill('#description', description);
  await submit(page, '#money-form'); await page.waitFor(exists('#confirm-money-form'), 'transfer review');
}
async function ask(page, message) {
  const count = await page.evaluate('document.querySelectorAll("#assistant-thread .from-assistant").length');
  await page.fill('#assistant-message', message); await submit(page, '#assistant-form');
  await page.waitFor(`document.querySelectorAll('#assistant-thread .from-assistant').length > ${count} && document.querySelector('#assistant-form').getAttribute('aria-busy') === 'false'`, 'private assistant reply');
  return text(page, '#assistant-thread .from-assistant:last-child');
}

test('wholesale bank staff use an operations workspace without consumer or company deposit navigation',async t=>{
  await bankingPage(t,'bank-operations',{width:1280,height:844},async(page,fixture)=>{
    await require('../scripts/create-staff').createStaff({db:fixture.db,email:'staff@bank.example.test',name:'Bank Operations',password:'Greenlink123!'});
    await page.fill('#email','staff@bank.example.test');await page.fill('#password','Greenlink123!');await submit(page,'#auth-form');
    await page.waitFor(exists('[data-bank-operations]'),'bank staff workspace');
    assert.equal(await page.evaluate('!!document.querySelector(".nav-items [data-nav=accounts],.nav-items [data-nav=payments],.balance-card")'),false);
    await layout(page,'wholesale staff desktop workspace');
    assert.equal(await page.evaluate('!!document.querySelector("[data-nav=onboarding],[data-review-business]")'),false);
    await page.click('[data-bank-operations] [data-nav=fraud]');await page.waitFor('location.pathname==="/fraud-monitoring"','bank staff fraud monitoring');
    await layout(page,'wholesale staff desktop fraud monitoring');await page.screenshot(resolve('test-results','wholesale-bank-operations-desktop.png'));
  });
});

test('Desktop transaction statuses and account controls remain visible at laptop widths',async t=>{
  await bankingPage(t,'desktop-status-columns',{width:1100,height:900},async(page,fixture,downloads)=>{
    const account=(await fixture.db.query("SELECT a.id FROM accounts a JOIN users u ON u.id=a.user_id WHERE u.email='jamie@greenlink.demo' ORDER BY a.id LIMIT 1")).rows[0];
    for(const status of ['pending_review','rejected'])await fixture.db.query("INSERT INTO transactions(id,account_id,type,description,amount_cents,counterparty,status,created_at,requested_at) VALUES($1,$2,'bill',$3,-100,'Desktop Status Supplier',$4,now(),now())",[require('node:crypto').randomUUID(),account.id,'Desktop status '+status,status]);
    await login(page,'jamie@greenlink.demo');await nav(page,'activity');
    await page.waitFor('document.querySelector("#history-results")?.textContent.includes("Desktop status pending_review")');
    for(const width of [1100,980]){
      await page.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      assert.equal(await page.evaluate('[...document.querySelectorAll(".transaction-table th,.transaction-table td:nth-child(3)")].every(e=>e.getBoundingClientRect().width>0)'),true,'Every financial column, including payment status, stays visible.');
      assert.equal(await page.evaluate('document.querySelector(".heading-actions [data-action=export]").getBoundingClientRect().width>0'),true);
      assert.equal(await page.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),true);
    }
    await page.click('.heading-actions [data-action=export]');
    let csvPath;for(let attempt=0;attempt<50&&!csvPath;attempt++){const file=readdirSync(downloads).find(name=>name.endsWith('.csv'));if(file)csvPath=join(downloads,file);else await new Promise(resolve=>setTimeout(resolve,100));}
    assert.ok(csvPath,'Activity CSV can be downloaded at a narrower desktop width.');assert.match(readFileSync(csvPath,'utf8'),/pending_review/);
    await page.navigate(fixture.baseUrl+'/accounts?account='+account.id);await page.waitFor('!!document.querySelector(".account-details")');
    await page.click('[data-action=rename-account]');await page.waitFor('!!document.querySelector("#account-form")');await page.press('Escape');
  });
});

test('Account opening dates use Singapore time when the desktop browser is in another timezone',async t=>{
  await bankingPage(t,'account-opening-timezone',{},async(page,fixture)=>{
    const account=(await fixture.db.query("UPDATE accounts SET created_at=$1 WHERE user_id=(SELECT id FROM users WHERE email='jamie@greenlink.demo') RETURNING id",['2026-11-01T00:30:00Z'])).rows[0];
    await page.send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
    await login(page,'jamie@greenlink.demo');await page.navigate(fixture.baseUrl+'/accounts?account='+account.id);await page.waitFor('!!document.querySelector(".account-details")');
    const opened=await page.evaluate('[...document.querySelectorAll(".account-details .review-list>div")].find(e=>e.querySelector("dt").textContent==="Opened").querySelector("dd").textContent');
    assert.equal(opened,'1 November 2026','The account date must agree with Singapore ledger dates.');
  });
});

test('desktop registration, savings management, authorized money movement and activity exports work together', async (t) => {
  await bankingPage(t, 'desktop', {}, async (page, fixture, downloads) => {
    await page.click('[data-action="auth-switch"]'); await page.waitFor(exists('#confirm-password'), 'registration confirmation field');
    await page.fill('#name', 'Browser Customer'); await page.fill('#email', 'browser-customer@example.com');
    await page.fill('#business-legal-name','Browser Trading Pte. Ltd.');await page.fill('#business-registration-number','BROWSERCOMPANY001');
    await page.fill('#business-industry','Wholesale trading');await page.fill('#business-registered-address','1 Browser Business Road, Singapore 000001');
    await page.fill('#password', 'Greenlink123!'); await page.fill('#confirm-password', 'Different123!'); await submit(page, '#auth-form');
    await page.waitFor('document.querySelector("#auth-error").textContent.includes("do not match")', 'password mismatch validation');
    await page.fill('#confirm-password', 'Greenlink123!'); await page.click('[data-input="password"]');
    assert.equal(await page.evaluate('document.querySelector("#password").type'), 'text');
    await page.click('[data-input="password"]'); await submit(page, '#auth-form'); await page.waitFor(exists('.balance-card'), 'registered dashboard');
    assert.equal(totalBalance(await snapshot(page)), 0);
    assert.equal(await page.evaluate('!!document.querySelector("[data-nav=fraud], [data-nav=rules]")'), false);
    assert.equal((await snapshot(page)).business.status,'approved');
    assert.equal(await page.evaluate('!!document.querySelector("[data-nav=onboarding]")'),false);
    await nav(page,'business');assert.match(await text(page,'#main-content'),/Browser Trading Pte\. Ltd\./);
    assert.match(await text(page,'#main-content'),/Banking accessActive/);
    assert.equal(await page.evaluate('!!document.querySelector("#business-profile-form,#business-review-form,[data-review-business]")'),false);
    assert.equal(await page.evaluate('!!document.querySelector("[data-action=business-advisory],[data-action=business-news]")'),true);
    await nav(page, 'accounts'); await page.click('[data-action="new-account"]'); await page.fill('#account-name', 'Browser goal'); await submit(page, '#account-form');
    await page.waitFor('document.querySelector("#main-content h1")?.textContent === "Browser goal"', 'new account details');
    await page.click('[data-action="rename-account"]'); await page.fill('#account-name', 'Browser travel'); await submit(page, '#account-form');
    await page.waitFor('document.querySelector("#main-content h1")?.textContent === "Browser travel"', 'renamed account');
    await page.click('[data-action="close-account-review"]'); await submit(page, '#close-account-form'); await page.waitFor(exists('.closed-accounts'), 'closed account history');
    assert.equal((await snapshot(page)).accounts.length, 1);
    await logout(page); await login(page);
    const before = await snapshot(page), main = accountNamed(before, 'Operating savings'), rainy = accountNamed(before, 'Liquidity reserve');
    await nav(page, 'assistant');
    const balanceReply=await ask(page, 'What is my balance?');
    for(const account of before.accounts)assert.ok(balanceReply.includes((account.balanceCents/100).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2})));
    assert.equal(await page.evaluate('document.querySelector(".assistant-evidence").open'),false);
    assert.doesNotMatch(balanceReply,/\[E\d+\]|Evidence for this response/);
    const privateReply = await ask(page, 'What is the balance of account 1020002001?');
    assert.doesNotMatch(privateReply, /1,200\.00/);assert.match(privateReply,/Operating savings/);
    await page.fill('#assistant-message', 'PrivateDemo123!'); await submit(page, '#assistant-form');
    await page.waitFor('document.querySelector("#assistant-error").textContent.includes("keep passwords")', 'sensitive chat input redacted');
    assert.equal((await text(page, '#assistant-thread')).includes('PrivateDemo123!'), false);
    assert.equal(await page.evaluate('document.querySelector("#assistant-message").value'), '');
    await ask(page, 'Transfer 10 to 1020002001');
    await page.click('#assistant-thread .from-assistant:last-child [data-assistant-action]');
    await page.waitFor('location.pathname === "/transfers" && document.querySelector("#amount")?.value === "10.00"', 'assistant draft opens existing transfer form');
    assert.equal(await page.evaluate('document.querySelector("#toAccountNumber").value'), '1020002001');
    await submit(page, '#money-form'); await page.waitFor(exists('#confirm-money-form'), 'assistant draft still requires review');
    assert.equal(await page.evaluate('document.querySelector("#authorizationPassword").value'), '');
    assert.equal(totalBalance(await snapshot(page)), totalBalance(before));
    await page.press('Escape'); await nav(page, 'assistant');
    await page.click('[data-action="assistant-clear"]'); await page.waitFor(exists('.assistant-welcome'), 'conversation clear');
    await ask(page, 'What is my balance?'); await logout(page); await login(page); await nav(page, 'assistant');
    assert.equal(await page.evaluate('document.querySelectorAll("#assistant-thread .assistant-message").length'), 0, 'chat clears when signing out');
    await nav(page, 'overview');
    await layout(page, 'desktop dashboard'); await page.click('[data-action="balance"]');
    assert.equal((await text(page, '.balance-amount')).trim(), '••••••'); await page.click('[data-action="balance"]');
    assert.match(await text(page, '.balance-amount'), /30,050\.50/); await page.screenshot(resolve('test-results', 'browser-desktop.png'));

    await nav(page, 'transfers'); await page.click('input[name="recipientType"][value="own"]');
    await page.select('#fromAccountId', main.id); await page.select('#toAccountNumber', rainy.number);
    await page.fill('#amount', '12.34'); await page.fill('#description', 'QA own transfer'); await submit(page, '#money-form');
    await page.waitFor(exists('#confirm-money-form'), 'own transfer review'); assert.match(await text(page, '#modal'), /Liquidity reserve/);
    await page.click('#modal [data-action="close-dialog"]'); assert.equal(await page.evaluate('document.querySelector("#amount").value'), '12.34');
    await submit(page, '#money-form'); await page.fill('#authorizationPassword', 'Incorrect123!'); await submit(page, '#confirm-money-form');
    await page.waitFor('document.querySelector("#confirm-money-form .error-message")?.textContent.includes("incorrect")', 'authorization error retains session');
    assert.equal(await page.evaluate('!!document.querySelector(".app-shell") && document.querySelector("#modal").open'), true);
    await confirm(page, 'Transfer complete.'); await layout(page, 'desktop receipt'); await page.screenshot(resolve('test-results', 'desktop-transfer-receipt.png')); await done(page);
    const own = await snapshot(page);
    assert.equal(accountNamed(own, main.name).balanceCents, main.balanceCents - 1234); assert.equal(accountNamed(own, rainy.name).balanceCents, rainy.balanceCents + 1234);
    assert.equal(totalBalance(own), totalBalance(before));
    await recipientTransfer(page, '5.67', 'QA recipient transfer'); await confirm(page, 'Transfer complete.'); await done(page);
    await nav(page, 'payments'); await page.select('#fromAccountId', main.id); await page.select('#billerId', 'sp-services'); await page.fill('#reference', 'QA-BILL-001');
    await page.fill('#amount', '9999999.00'); await submit(page, '#money-form');
    await page.waitFor('document.querySelector("#form-error").textContent.includes("available balance")', 'insufficient funds validation');
    await page.fill('#amount', '-5'); await submit(page, '#money-form');
    await page.waitFor('document.querySelector("#form-error").textContent.includes("positive amount")', 'a negative amount names the actual problem');
    await page.fill('#amount', '86.42'); await submit(page, '#money-form'); await page.waitFor(exists('#confirm-money-form'), 'bill review');
    assert.equal(await text(page, '#form-error'), '', 'a corrected entry clears the earlier error');
    await confirm(page, 'Bill payment complete.');
    assert.match(await text(page, '#modal'), /QA-BILL-001/); await done(page);
    assert.equal(totalBalance(await snapshot(page)), totalBalance(before) - 567 - 8642);

    await nav(page, 'activity'); await page.fill('#transaction-search', 'QA');
    await page.waitFor('document.querySelector(".history-result-summary")?.textContent.includes("4 matching")', 'activity search');
    await page.select('#transaction-type', 'bill'); await page.select('#transaction-status', 'completed');
    await page.waitFor('document.querySelector(".history-result-summary")?.textContent.includes("1 matching")', 'combined filters');
    await page.click('[data-action="export"]');
    let csvPath;
    for (let attempt = 0; attempt < 50 && !csvPath; attempt++) {
      const file = readdirSync(downloads).find(file => file.endsWith('.csv'));
      if (file) csvPath = join(downloads, file); else await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(csvPath, 'filtered CSV downloaded'); const csv = readFileSync(csvPath, 'utf8'); assert.match(csv, /QA-BILL-001/); assert.doesNotMatch(csv, /QA own transfer/);
    await page.click('[data-action="statement"]'); await page.select('#statement-account', main.id); await page.select('#statement-from', '2020-01-01'); await submit(page, '#statement-form');
    await page.waitFor(exists('.print-statement'), 'statement preview'); assert.match(await text(page, '.print-statement'), /Opening balance/);
    const pdf = await page.send('Page.printToPDF', { printBackground:true, preferCSSPageSize:true }), bytes = Buffer.from(pdf.data, 'base64');
    assert.equal(bytes.subarray(0,5).toString(), '%PDF-'); writeFileSync(resolve('test-results', 'desktop-statement.pdf'), bytes); await done(page);
    await page.click('[data-action="clear-filters"]'); await page.waitFor('document.querySelector(".history-pagination")?.textContent.includes("Page 1 of 2")', 'pagination');
    await page.click('[data-action="history-next"]'); await page.waitFor('document.querySelector(".history-pagination")?.textContent.includes("Page 2 of 2")', 'server history second page');
    const archivedId = await page.evaluate('document.querySelector("#history-results [data-transaction]").dataset.transaction');
    assert.equal((await snapshot(page)).transactions.some(transaction => transaction.id === archivedId), false, 'archive record is outside the bounded dashboard');
    await page.click('#history-results [data-transaction]');
    await page.waitFor(`document.querySelector('#modal[open]')?.textContent.includes(${JSON.stringify(archivedId)})`, 'archived transaction loaded by identifier'); await done(page);
    await page.evaluate('history.back()'); await page.waitFor('location.pathname === "/payments"', 'browser back route');
    await page.evaluate('history.forward()'); await page.waitFor('location.pathname === "/activity"', 'browser forward route');
    await page.navigate('about:blank');
    await fixture.stop(); await fixture.start(); await page.navigate(`${fixture.baseUrl}/dashboard`); await page.waitFor(exists('.balance-card'), 'session restored after restart');
    assert.match(await text(page, '.balance-amount'), /29,958\.41/); await logout(page); await page.navigate(`${fixture.baseUrl}/dashboard`); await page.waitFor(exists('#auth-form'), 'protected route after logout');
  });
});

test('Desktop navigation, payment review, schedules and notifications work at laptop widths', async (t) => {
  await bankingPage(t, 'desktop', { width:1280, height:844 }, async (page) => {
    await layout(page, 'desktop sign in'); await page.screenshot(resolve('test-results', 'desktop-login.png'));
    await login(page); await layout(page, 'desktop overview'); await page.screenshot(resolve('test-results', 'browser-desktop.png'));
    await page.send('Emulation.setDeviceMetricsOverride', { width:1024, height:768, deviceScaleFactor:1, mobile:false });
    await layout(page, '1024 pixel overview'); await page.screenshot(resolve('test-results', 'laptop-1024.png'));
    await page.send('Emulation.setDeviceMetricsOverride', { width:1280, height:844, deviceScaleFactor:1, mobile:false });
    await nav(page, 'payments'); assert.equal(await page.evaluate('document.querySelector(".sidebar").inert'), false); assert.equal(await page.evaluate('!!document.querySelector("[data-action=menu-open],.sidebar-overlay")'), false);
    await page.select('#billerId', 'pub'); await page.fill('#reference', 'DESKTOP123'); await page.fill('#amount', '1.23'); await submit(page, '#money-form');
    await layout(page, 'desktop payment review'); await page.screenshot(resolve('test-results', 'desktop-payment-review.png'));
    await page.press('Escape'); await page.waitFor('!document.querySelector("#modal").open', 'escape closes review');
    assert.equal(await page.evaluate('document.querySelector("#amount").value'), '1.23');
    await submit(page, '#money-form'); await confirm(page, 'Bill payment complete.'); await done(page);
    await nav(page, 'schedules'); await page.waitFor(exists('.schedules-panel'), 'scheduled payments loaded');
    await page.click('[data-action="new-schedule"]'); await page.fill('#schedule-recipient', '1020002001');
    await page.fill('#schedule-amount', '2.34'); await page.fill('#schedule-description', 'Desktop scheduled payment'); await layout(page, 'desktop schedule form');
    await submit(page, '#schedule-form'); await page.waitFor(exists('#confirm-schedule-form'), 'schedule review');
    await page.fill('#authorizationPassword', 'Greenlink123!'); await submit(page, '#confirm-schedule-form');
    await page.waitFor(exists('.schedule-card'), 'authorized schedule saved'); await page.click('[data-cancel-schedule]'); await submit(page, '#cancel-schedule-form');
    await page.waitFor('document.querySelector(".schedule-card")?.textContent.toLowerCase().includes("cancelled")', 'schedule cancelled');
    await nav(page, 'notifications'); await page.waitFor(exists('.notification-item.unread'), 'delivered notification'); await layout(page, 'desktop notifications');
    await page.click('[data-action="notifications-read-all"]'); await page.waitFor('!document.querySelector(".notification-item.unread")', 'notifications acknowledged');
    await nav(page, 'activity'); await layout(page, 'desktop activity filters'); await page.select('#transaction-type', 'bill'); await page.fill('#transaction-search', 'DESKTOP123');
    await page.waitFor('document.querySelector(".history-result-summary")?.textContent.includes("1 matching")', 'desktop activity search');
    await page.screenshot(resolve('test-results', 'desktop-activity.png')); assert.equal(totalBalance(await snapshot(page)), 3005050 - 123);
    await nav(page, 'assistant');const balanceReply=await ask(page, 'What is my balance?');for(const account of (await snapshot(page)).accounts)assert.ok(balanceReply.includes((account.balanceCents/100).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2}))); await layout(page, 'desktop private assistant');
    await page.send('Emulation.setDeviceMetricsOverride', { width:1024, height:768, deviceScaleFactor:1, mobile:false });
    await layout(page, '1024 pixel private assistant'); await page.screenshot(resolve('test-results', 'desktop-assistant.png'));
    await page.click('[data-action="assistant-clear"]'); await page.waitFor(exists('.assistant-welcome'), 'desktop chat clear'); await logout(page);
  });
});

test('Background renders retain desktop sidebar scrolling so navigation targets stay in place',async t=>{
  await bankingPage(t,'sidebar-refresh',{},async page=>{
    await login(page);
    const before=await page.evaluate('(()=>{const sidebar=document.querySelector(".sidebar");sidebar.scrollTop=sidebar.scrollHeight;return sidebar.scrollTop;})()');
    assert.ok(before>0,'the administrator navigation needs scrolling at this desktop height');
    await page.evaluate("import('/js/views.js').then(m=>m.render())");
    assert.equal(await page.evaluate('document.querySelector(".sidebar").scrollTop'),before);
    await logout(page);
  });
});

test('administrators configure real risk rules and independently review held payments', async (t) => {
  await bankingPage(t, 'risk', {}, async (page) => {
    await login(page); const before = await snapshot(page);
    await nav(page, 'rules'); await page.waitFor(exists('[data-edit-rule="high_value"]'), 'real fraud rules loaded');
    await page.click('[data-edit-rule="high_value"]'); await page.fill('#rule-threshold', '25'); await page.select('#rule-action', 'block'); await page.fill('#authorizationPassword', 'Greenlink123!'); await submit(page, '#rule-form');
    await page.waitFor('!document.querySelector("#modal").open && !!document.querySelector(".rule-card")', 'rule persisted');
    await recipientTransfer(page, '100.00', 'Browser blocked transfer'); await confirm(page, 'Transfer rejected.');
    assert.match(await text(page, '#modal'), /No funds have moved/); await layout(page, 'blocked receipt'); await done(page);
    assert.equal(totalBalance(await snapshot(page)), totalBalance(before));
    await nav(page, 'rules'); await page.waitFor(exists('[data-edit-rule="high_value"]'), 'rules reload');
    await page.click('[data-edit-rule="high_value"]'); await page.fill('#rule-threshold', '10000'); await page.select('#rule-action', 'review'); await page.fill('#authorizationPassword', 'Greenlink123!'); await submit(page, '#rule-form');
    await page.waitFor('!document.querySelector("#modal").open', 'review policy saved');
    await page.waitFor('document.querySelectorAll("#rule-audit-results .rule-audit-entry").length === 2', 'persisted rule changes shown');
    await page.select('#rule-audit-filter', 'high_value');
    await page.waitFor('document.querySelector("#rule-audit-results").getAttribute("aria-busy") === "false" && document.querySelectorAll(".rule-audit-entry").length === 2', 'audit filtered by rule');
    assert.match(await text(page, '#rule-audit-results'), /Alex Morgan/);
    await page.click('#rule-audit-results details summary');
    assert.match(await text(page, '#rule-audit-results details[open]'), /Before/);
    assert.match(await text(page, '#rule-audit-results details[open]'), /After/);
    await recipientTransfer(page, '10000.00', 'Browser independent review'); await confirm(page, 'Transfer awaiting review.');
    const held = (await snapshot(page)).transactions.find(transaction => transaction.description === 'Browser independent review');
    assert.equal(held.status, 'pending_review'); assert.equal(totalBalance(await snapshot(page)), totalBalance(before));
    await page.screenshot(resolve('test-results', 'risk-review-receipt.png')); await done(page);
    await nav(page, 'fraud'); await page.waitFor(exists('.review-queue'), 'maker review queue');
    assert.equal(await page.evaluate(`!!document.querySelector('[data-review-transaction="${held.id}"]')`), false);
    await logout(page); await login(page, 'reviewer@greenlink.demo'); await nav(page, 'notifications');
    await page.waitFor(exists('.notification-actions [data-nav="fraud"]'), 'review notification action');
    await page.click('.notification-actions [data-nav="fraud"]');
    await page.waitFor('location.pathname === "/fraud-monitoring"', 'notification opens independent review queue');
    await page.waitFor(exists(`[data-review-transaction="${held.id}"]`), 'independent reviewer queue'); await page.click(`[data-review-transaction="${held.id}"]`);
    await page.select('#review-decision', 'approve'); await page.fill('#review-reason', 'Independently verified during browser QA.');
    await page.fill('#authorizationPassword', 'Greenlink123!'); await submit(page, '#review-form');
    await page.waitFor('document.querySelector("#modal[open]")?.textContent.includes("Review decision")', 'approval receipt');
    assert.match(await text(page, '#modal'), /approve/); await done(page); await logout(page); await login(page);
    assert.equal(totalBalance(await snapshot(page)), totalBalance(before) - 1000000);
    await nav(page, 'activity'); await page.select('#transaction-status', 'completed'); await page.fill('#transaction-search', 'Browser independent review');
    await page.waitFor('document.querySelector(".history-result-summary")?.textContent.includes("1 matching")', 'approved lifecycle');
    await page.click(`[data-transaction="${held.id}"]`); await page.waitFor('document.querySelector("#modal[open]")?.textContent.includes("Independently verified during browser QA")', 'approved transaction loaded from ledger API');
    await layout(page, 'review decision receipt'); await done(page);
  });
});

test('Frontend startup shows a recoverable error for missing modules and unavailable APIs',async t=>{
 const express=require('express'),http=require('node:http');const {createHostedApplication}=require('../deploy/vercel');
 let failModule=true,recovered=false,starts=0;const wrapper=express();
 wrapper.get('/js/core.js',(req,res,next)=>failModule?res.status(503).json({error:'Controlled unavailable asset'}):next());
 wrapper.get('/api/session',(req,res,next)=>recovered?res.json({ok:true,user:null,csrfToken:'controlled-startup-csrf'}):next());
 const hosted=createHostedApplication({environment:{},databaseFactory(){starts++;throw Error('No database access expected.');}});wrapper.use(hosted);
 const server=http.createServer(wrapper);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
 const page=await launchChrome(t,{width:1280,height:844}),base='http://127.0.0.1:'+server.address().port;
 await page.navigate(base+'/');await page.waitFor('!!document.querySelector(".connection-error")','module error recovery');
 assert.equal(await page.evaluate('!!document.querySelector(".initial-loading")'),false);assert.match(await text(page,'.connection-error'),/could not finish loading/);assert.equal(starts,0);
 failModule=false;await page.click('.connection-error button');await page.waitFor('document.querySelector(".connection-error")?.textContent.includes("temporarily unavailable")','API error recovery');
 recovered=true;await page.click('[data-action="reload"]');await page.waitFor('!!document.querySelector("#auth-form")','retry reaches sign-in');
 assert.equal(await page.evaluate('!!document.querySelector(".initial-loading,.connection-error")'),false);assert.equal(starts,0);
 assert.deepEqual(page.errors.filter(e=>e.source!=='network'),[]);
});
