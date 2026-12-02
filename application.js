'use strict';

const express = require('express');
const http = require('node:http');
const path = require('node:path');
const { createDatabase } = require('./database');
const { createAuth, assertCurrentUser } = require('./banking/auth');
const security = require('./banking/security');
const ledger = require('./banking/ledger');
const history = require('./banking/history');
const companyActivity = require('./banking/company-activity');
const financeReports = require('./banking/finance-reports');
const { fundingCoverage } = require('./banking/agents/reports');
const dashboardViews = require('./banking/dashboard-views');
const assistantPreferences=require('./banking/assistant-preferences');
const workflows = require('./banking/workflows');
const businesses = require('./banking/business');
const businessAdvisory = require('./banking/business-advisory');
const { createAgents } = require('./banking/agents');
const { createRiskClient } = require('./banking/risk');
const fraudCases = require('./banking/fraud-cases');
const newsMonitoring = require('./banking/news-monitoring');
const adminCustomers = require('./banking/admin-customers');
const { createOpenAIModel } = require('./banking/agents/openai');
const { createMarketContext } = require('./banking/market-context');
const { seedDemo } = require('./scripts/seed-demo');
const { HttpError } = require('./models/errors');

function headers(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
}
function trustProxy(value) {
  if (!value) return false;
  if (typeof value !== 'string' || /^(true|\*|\d+)$/i.test(value.trim())) throw new Error('TRUST_PROXY must name exact trusted proxy IP addresses or CIDR ranges.');
  const entries = value.split(',').map(value => value.trim()).filter(Boolean);
  if (!entries.length || entries.some(value => !/^[a-fA-F0-9:.]+(?:\/\d{1,3})?$/.test(value) || /\/0$/.test(value))) throw new Error('TRUST_PROXY must name exact trusted proxy IP addresses or narrow CIDR ranges.');
  return entries;
}
const send = (res, value, status = 200) => res.status(status).json({ ok: true, ...value });
const query = req => new URL(req.originalUrl, 'http://banking.local').searchParams;
function accountName(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Enter an account name.');
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 40) throw new HttpError(400, 'Account names must contain 2–40 characters.');
  return name;
}

// Browsers that open an unknown address get a page with a way back; API clients and assets keep the JSON error.
const NOT_FOUND_PAGE='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found · Green Link Digital Bank</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/styles.css"></head><body><main class="not-found-page"><section class="panel"><h1>Page not found</h1><p>This address does not match a page in Green Link Digital Bank.</p><a class="button" href="/dashboard">Go to your dashboard</a></section></main></body></html>';
function notFound(req, res) {
  if (['GET', 'HEAD'].includes(req.method) && !req.path.startsWith('/api/') && req.accepts(['json', 'html']) === 'html') return res.status(404).type('html').send(NOT_FOUND_PAGE);
  return res.status(404).json({ error: 'Endpoint not found.' });
}

function serveFrontend(app) {
  app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'deny', index: false, redirect: false }));
  app.get(['/assistant','/company-activity','/saved-dashboards'], (_req, res) => res.redirect(302, '/dashboard?chat=open'));
  app.get(['/banking-insights','/business-onboarding'], (_req, res) => res.redirect(302, '/dashboard'));
  const pages = new Set(['/', '/login', '/register', '/dashboard', '/business', '/accounts', '/transfers', '/payments', '/activity', '/scheduled-payments', '/notifications', '/fraud-monitoring', '/fraud-rules', '/ai-audit', '/custom-dashboard', '/transaction-dashboard', '/customer-accounts']);
  app.use((req, res, next) => { if (['GET', 'HEAD'].includes(req.method) && pages.has(req.path)) return res.sendFile(path.join(__dirname, 'views', 'index.html')); next(); });
}

async function createApplication(options = {}) {
  const originValue = options.publicOrigin ?? process.env.PUBLIC_ORIGIN;
  const publicOrigin = originValue ? security.normalizeOrigin(originValue) : null;
  const configuredProxy = trustProxy(options.trustProxy ?? process.env.TRUST_PROXY);
  const db = options.db || createDatabase({ connectionString: options.connectionString });
  if (options.migrate !== false) await db.migrate();
  const now = options.now || Date.now;
  if (options.seed ?? process.env.SEED_DEMO === 'true') await seedDemo(db, { now });
  const auth = createAuth({ db, now, publicOrigin, secureCookies: publicOrigin?.startsWith('https://'), authEncryptionKey: options.authEncryptionKey ?? process.env.AUTH_ENCRYPTION_KEY });
  const riskClient = options.riskClient || createRiskClient({ db });
  const agentModel = options.agentModel || createOpenAIModel();
  const marketContext = options.marketContext || createMarketContext({ now });
  const agents = createAgents({ db, now, model: agentModel, marketContext });
  // Injected test models opt in explicitly; the configured provider runs daily.
  const dailyNewsChecks = options.newsMonitoring ?? !options.agentModel;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', configuredProxy);
  app.use((req, res, next) => {
    headers(res);
    try {
      if (!req.url.startsWith('/') || req.url.startsWith('//')) throw new Error();
      new URL(req.url, 'http://banking.local');
    } catch { return res.status(400).json({ error: 'Invalid request URL.' }); }
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/health', async (_req, res) => { await db.query('SELECT 1'); send(res, { service: 'banking', database: 'postgresql', status: 'ready' }); });
  app.use('/internal', (_req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD'].includes(req.method) && (Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding']) && !req.is('application/json')) throw new HttpError(415, 'Send application/json.');
    next();
  });
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use('/api', async (req, _res, next) => {
    const current = await auth.load(req);
    req.banking = { ...current, db, now, riskClient };
    const publicPath = ['/session', '/auth/login', '/auth/register'].includes(req.path);
    if (!publicPath && !current.user) throw new HttpError(401, 'Sign in to continue.');
    if (!['GET', 'HEAD'].includes(req.method)) auth.assertWrite(req, current.session, { csrf: !['/auth/login', '/auth/register'].includes(req.path) });
    next();
  });
  const route = (method, url, work, status = 200) => app[method](url, async (req, res) => {
    const value = await work(req, res);
    if (!res.headersSent) send(res, value, status);
  });
  const authorizeFor = req => (_db, user, password, _clock) => auth.authorize(user, password, { ip: req.ip, purpose: 'payment' });
  const financialOptions = req => ({ riskClient, now, authorize: authorizeFor(req) });
  const validateSessionFor = req => executor => auth.validateSession(req,req.banking.user,executor);
  route('get','/api/business',async req=>({business:await businesses.own(db,req.banking.user)}));
  route('get','/api/business/advisory-profile',async req=>businessAdvisory.read(db,req.banking.user));
  route('post','/api/business/advisory-profile',async req=>businessAdvisory.save(db,req.banking.user,req.body,{now}));
  route('get', '/api/session', async (req, res) => {
    const session = await auth.bootstrap(req, res, req.banking);
    const demo = (await db.query("SELECT EXISTS(SELECT 1 FROM users u JOIN accounts a ON a.user_id=u.id WHERE u.email='alex@greenlink.demo' AND u.role='admin' AND u.auth_version=1 AND a.opening_provenance='seed') AS available")).rows[0];
    return { ...session, demoAvailable: demo.available };
  });
  route('post', '/api/auth/register', (req, res) => auth.register(req, res, req.body), 201);
  route('post', '/api/auth/login', (req, res) => auth.login(req, res, req.body));
  route('post', '/api/auth/logout', (req, res) => auth.logout(req, res));
  route('post', '/api/auth/password', (req, res) => auth.changePassword(req, res, req.body, req.banking));
  route('post', '/api/auth/revoke-sessions', (req, res) => auth.revokeAll(req, res, req.body, req.banking));
  for (const [endpoint, method] of [['setup', 'mfaSetup'], ['confirm', 'mfaConfirm'], ['disable', 'mfaDisable']]) {
    route('post', `/api/auth/mfa/${endpoint}`, (req, res) => {
      if (!auth[method]) throw new HttpError(503, 'Authenticator management is unavailable.');
      return auth[method](req, res, req.body, req.banking);
    });
  }
  route('get', '/api/auth/security', async req => {
    const events = (await db.query('SELECT id,event_type,created_at FROM audit_log WHERE target_user_id=$1 OR actor_id=$1 ORDER BY id DESC LIMIT 25', [req.banking.user.id])).rows;
    const mfa = (await db.query('SELECT enabled_at FROM user_mfa WHERE user_id=$1', [req.banking.user.id])).rows[0];
    return { security: { mfaEnabled: Boolean(mfa?.enabled_at), events: events.map(row => ({ id: String(row.id), type: row.event_type, createdAt: new Date(row.created_at).toISOString() })) } };
  });
  route('get', '/api/funding-check', async req => ({ fundingCheck: await fundingCoverage(db, req.banking.user, { now }) }));
  route('get', '/api/dashboard', async req => ({ ...await history.dashboard(db, req.banking.user.id, { now }), user: security.publicUser(req.banking.user) }));
  route('get','/api/assistant-preferences',async req=>({preferences:await assistantPreferences.read(db,req.banking.user)}));
  route('patch','/api/assistant-preferences',async req=>({preferences:await assistantPreferences.update(db,req.banking.user,req.body,{now,validateSession:validateSessionFor(req)})}));
  route('patch','/api/dashboard-views/:id',req=>dashboardViews.configure(db,req.banking.user,req.params.id,req.body,{now,validateSession:validateSessionFor(req)}));
  route('post','/api/dashboard-views/:id/refresh',req=>{if(Object.keys(req.body||{}).length)throw new HttpError(400,'No refresh arguments are required.');return dashboardViews.refresh(db,req.banking.user,req.params.id,{now,validateSession:validateSessionFor(req)});});
  route('get', '/api/dashboard-views', async req => ({ views: await dashboardViews.list(db,req.banking.user) }));
  route('get', '/api/dashboard-views/:id', req => { const params=query(req); for(const key of params.keys())if(key!=='page')throw new HttpError(400,'Unsupported saved dashboard filter.'); history.pagination(params); return dashboardViews.detail(db,req.banking.user,req.params.id,{now,page:params.get('page')||1}); });
  route('post', '/api/dashboard-views', req => dashboardViews.save(db,req.banking.user,req.body,{now,validateSession:validateSessionFor(req)}));
  route('delete', '/api/dashboard-views/:id', req => dashboardViews.remove(db,req.banking.user,req.params.id));
  route('get', '/api/company-activity', async req => ({ dashboard: await companyActivity.dashboard(db, req.banking.user, query(req), { now }) }));
  route('get', '/api/transactions', req => history.list(db, req.banking.user, query(req)));
  route('get', '/api/transactions/export', async (req, res) => {
    const result = await history.exportCsv(db, req.banking.user, query(req), now);
    res.type('text/csv').set('Content-Disposition', `attachment; filename="${result.filename}"`).send(result.csv);
  });
  route('get', '/api/reports/finance', async (req,res) => {
    const params=query(req),format=params.get('format')||'csv';
    if(params.getAll('format').length>1 || !['csv','pdf'].includes(format))throw new HttpError(400,'Choose CSV or PDF for the finance report.');
    const report=await financeReports.create(db,req.banking.user,params,{now});
    const result=format==='pdf'?await require('./banking/finance-pdf').pdf(report):financeReports.csv(report);
    res.type(format==='pdf'?'application/pdf':'text/csv').set('Content-Disposition',`attachment; filename="${result.filename}"`).send(result.content);
  });
  route('get', '/api/transactions/:id', async req => ({ transaction: await history.detail(db, req.banking.user, req.params.id) }));
  route('get', '/api/statements', async req => ({ statement: await history.statement(db, req.banking.user, query(req), now) }));
  route('post', '/api/accounts', async req => db.transaction(async client => {
    const name = accountName(req.body?.name), user = req.banking.user;
    await assertCurrentUser(client,user,{lock:true});
    await businesses.assertApproved(client,user);
    if (Number((await client.query("SELECT count(*) AS count FROM accounts WHERE user_id=$1 AND status='active'", [user.id])).rows[0].count) >= 8) throw new HttpError(409, 'You can have up to eight active savings accounts.');
    let account;
    for (let attempt = 0; attempt < 10 && !account; attempt++) account = (await client.query('INSERT INTO accounts(user_id,name,number) VALUES($1,$2,$3) ON CONFLICT(number) DO NOTHING RETURNING *', [user.id, name, security.accountNumber()])).rows[0];
    if (!account) throw new HttpError(503, 'Account number allocation is temporarily unavailable.');
    await client.query("INSERT INTO audit_log(actor_id,target_user_id,event_type,metadata) VALUES($1,$1,'account.opened',$2)", [user.id, { accountId: String(account.id) }]);
    return { account: ledger.accountView(account) };
  }), 201);
  for (const method of ['patch', 'delete']) route(method, '/api/accounts/:id', async req => db.transaction(async client => {
    const user = req.banking.user, id = ledger.accountId(req.params.id);
    await assertCurrentUser(client,user,{lock:true});
    const account = (await client.query('SELECT * FROM accounts WHERE id=$1 AND user_id=$2 FOR UPDATE', [id, user.id])).rows[0];
    if (!account) throw new HttpError(404, 'Savings account not found.');
    await businesses.assertApproved(client,user,{accountId:account.id});
    if (account.status !== 'active') throw new HttpError(409, 'This savings account is closed.');
    let updated;
    if (method === 'delete') {
      if (Number(account.balance_cents) !== 0) throw new HttpError(409, 'Transfer the remaining balance before closing this account.');
      if (Number((await client.query("SELECT count(*) AS count FROM accounts WHERE user_id=$1 AND status='active'", [user.id])).rows[0].count) <= 1) throw new HttpError(409, 'Keep at least one savings account open.');
      if ((await client.query("SELECT id FROM scheduled_payments WHERE user_id=$1 AND status='active' AND (payload_json->>'fromId'=$2 OR (type='transfer' AND payload_json->>'number'=$3)) LIMIT 1", [user.id, String(account.id),account.number])).rowCount) throw new HttpError(409, 'Cancel active instructions before closing this account.');
      updated = (await client.query("UPDATE accounts SET status='closed' WHERE id=$1 RETURNING *", [id])).rows[0];
    } else updated = (await client.query('UPDATE accounts SET name=$2 WHERE id=$1 RETURNING *', [id, accountName(req.body?.name)])).rows[0];
    await client.query('INSERT INTO audit_log(actor_id,target_user_id,event_type,metadata) VALUES($1,$1,$2,$3)', [user.id, method === 'delete' ? 'account.closed' : 'account.renamed', { accountId: String(id) }]);
    return { account: ledger.accountView(updated) };
  }));
  route('post', '/api/transfers', async req => ({ transaction: await ledger.submit(db, req.banking.user, 'transfer', req.body, financialOptions(req)) }));
  route('post', '/api/payments', async req => ({ transaction: await ledger.submit(db, req.banking.user, 'bill', req.body, financialOptions(req)) }));
  route('get', '/api/scheduled-payments', async req => ({ schedules: await workflows.listSchedules(db, req.banking.user) }));
  route('post', '/api/scheduled-payments', async req => ({ schedule: await workflows.createSchedule(db, req.banking.user, req.body, financialOptions(req)) }), 201);
  route('delete', '/api/scheduled-payments/:id', async req => ({ schedule: await workflows.cancelSchedule(db, req.banking.user, req.params.id, { now }) }));
  route('get', '/api/notifications', async req => { await workflows.dispatch(db, { now }); return workflows.notifications(db, req.banking.user, { unreadOnly: req.query.unreadOnly === 'true' }); });
  route('patch', '/api/notifications/:id', req => {
    if (req.body?.read !== undefined && req.body.read !== true) throw new HttpError(400, 'Notifications can only be marked read.');
    return workflows.markRead(db, req.banking.user, req.params.id, { now });
  });
  route('get', '/api/fraud/rules', req => { ledger.requireAdmin(req.banking.user); return riskClient.getRules(); });
  route('get', '/api/fraud/rules/audit', req => { ledger.requireAdmin(req.banking.user); return riskClient.getAudit(Object.fromEntries(query(req))); });
  route('patch', '/api/fraud/rules/:id', async req => {
    ledger.requireAdmin(req.banking.user);
    await auth.authorize(req.banking.user, req.body.authorizationPassword, { ip: req.ip, purpose: 'rule_change' });
    const { authorizationPassword, ...patch } = req.body;
    return riskClient.updateRule(req.params.id, patch, req.banking.user);
  });
  route('get', '/api/fraud/model', async req => { ledger.requireAdmin(req.banking.user); return { model: await riskClient.getModelInfo() }; });
  route('get', '/api/fraud/model-activity', async req => {
    ledger.requireAdmin(req.banking.user);
    return { activity: await require('./banking/fraud-monitoring').modelActivity(db, req.banking.user, { days: query(req).get('days') ?? '30', now, activeModel: await riskClient.getModelInfo() }) };
  });
  route('get', '/api/fraud/reviews', async req => ({ reviews: await ledger.reviews(db, req.banking.user) }));
  route('get', '/api/fraud/cases', req => fraudCases.list(db, req.banking.user, Object.fromEntries(query(req))));
  route('get', '/api/fraud/cases/:id', async req => ({ case: await fraudCases.detail(db, req.banking.user, req.params.id) }));
  route('get', '/api/fraud/analysis/:id', async req => ({ analysis: await fraudCases.analysis(db, req.banking.user, req.params.id) }));
  route('post', '/api/fraud/scan', async req => {
    ledger.requireAdmin(req.banking.user);
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).some(k => !['limit','transactionId'].includes(k))) throw new HttpError(400, 'Only a batch limit and optional outgoing transaction ID may be supplied.');
    return { scan: await fraudCases.scan(db, riskClient, { actor: req.banking.user, now, force: true, limit: req.body.limit ?? 25, transactionId:req.body.transactionId ?? null, validateSession: validateSessionFor(req) }) };
  });
  route('get', '/api/fraud/news-checks', req => newsMonitoring.latest(db, req.banking.user));
  route('post', '/api/fraud/news-checks', async req => {
    ledger.requireAdmin(req.banking.user);
    if (req.body !== undefined && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length)) throw new HttpError(400, 'No news check arguments are required.');
    return { run: await newsMonitoring.run(db, { model: agentModel, marketContext, now, actor: req.banking.user, trigger: 'manual', validateSession: validateSessionFor(req) }) };
  });
  route('get', '/api/admin/customers', req => adminCustomers.list(db, req.banking.user, query(req), { now }));
  route('get', '/api/admin/customers/:id', req => adminCustomers.detail(db, req.banking.user, req.params.id, { now, ip: req.ip }));
  route('post', '/api/fraud/cases/:id/review', async req => {
    ledger.requireAdmin(req.banking.user);
    const { authorizationPassword, ...body } = req.body || {};
    const authorization = body.action === 'close' ? await auth.authorize(req.banking.user, authorizationPassword, { ip: req.ip, purpose: 'fraud_case_review' }) : null;
    return { case: await fraudCases.decide(db, req.banking.user, req.params.id, body, { now, authorization }) };
  });
  route('post', '/api/fraud/reviews/:id', async req => ({ transaction: await ledger.review(db, req.banking.user, req.params.id, req.body, financialOptions(req)) }));
  const runAgent = (req, kind) => agents.execute(req.banking.user, kind, req.body, { ip: req.ip, validateSession: validateSessionFor(req) });
  // Compatibility endpoint uses the same OpenAI model and security boundaries.
  route('post', '/api/assistant/messages', req => runAgent(req, 'assistant'));
  route('get','/api/ai-audit',req=>{ledger.requireAdmin(req.banking.user);return require('./banking/ai-audit').list(db,req.banking.user,query(req),{now});});
  route('get','/api/ai-audit/:kind/:id',async req=>{ledger.requireAdmin(req.banking.user);return {record:await require('./banking/ai-audit').detail(db,req.banking.user,req.params.kind,req.params.id)};});
  route('post', '/api/agents/assistant', req => runAgent(req, 'assistant'));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  serveFrontend(app);
  app.use(notFound);
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end();
    const status = error instanceof HttpError ? error.status : error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError && error.status === 400 ? 400 : 500;
    if (status === 429) res.setHeader('Retry-After', String(error.retryAfter || 900));
    if (status === 500) console.error('Banking request failed:', error.code || error.name);
    res.status(status).json({ error: status === 500 ? 'Something went wrong. Please try again.' : status === 413 ? 'The request is too large.' : error.message, ...(error.code && error instanceof HttpError ? { code: error.code, mfaRequired: error.code === 'MFA_REQUIRED' } : {}) });
  });
  const server = http.createServer(app);
  server.requestTimeout = 30000; server.headersTimeout = 15000;
  let activeJobs = null, timer, stopped = false;
  server.runJobs = () => activeJobs || (activeJobs = (async () => {
    const schedules = await workflows.runDue(db, { riskClient, now });
    // Surveillance outages must not stop durable notification delivery or schedules.
    // The once-daily news check runs alongside payment monitoring; either may fail alone.
    const newsCheck = dailyNewsChecks ? newsMonitoring.daily(db, { model: agentModel, marketContext, now }).catch(() => ({ unavailable: true })) : Promise.resolve({ skipped: 'disabled' });
    let monitoring;
    try { monitoring = await fraudCases.scan(db, riskClient, { now }); }
    catch { monitoring = { unavailable: true }; }
    let dashboardRefresh;
    try{dashboardRefresh=await dashboardViews.refreshDue(db,{now});}catch{dashboardRefresh={unavailable:true};}
    return { ...schedules, fraudMonitoring: monitoring, newsMonitoring: await newsCheck, dashboardRefresh, ...await workflows.dispatch(db, { now }) };
  })().finally(() => { activeJobs = null; }));
  server.db = db; server.auth = auth; server.riskClient = riskClient; server.app = app;
  server.closeResources = async () => { stopped = true; clearInterval(timer); if (activeJobs) await activeJobs.catch(() => {}); await riskClient.close?.(); if (!options.db) await db.close(); };
  server.once('listening', () => {
    if (options.backgroundJobs !== false) {
      const tick = () => { if (!stopped) server.runJobs().catch(error => console.error('Banking jobs failed:', error.code || error.name)); };
      timer = setInterval(tick, Math.max(1000, Number(process.env.JOB_INTERVAL_MS) || 2000)); timer.unref(); tick();
    }
  });
  server.once('close', () => { stopped = true; clearInterval(timer); });
  return server;
}
module.exports = { createApplication, trustProxy, serveFrontend, headers, notFound };
