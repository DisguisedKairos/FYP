'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixture, modelStub } = require('./dft-helpers');
const cases = require('../banking/fraud-cases');
const response = require('../banking/agents/response');
const { createAgents } = require('../banking/agents');
const pg = (name, work) => test(name, { skip: !process.env.TEST_DATABASE_URL }, work);
const user = async (db, email) => (await db.query('SELECT * FROM users WHERE email=$1', [email])).rows[0];
const snapshot = async db => (await db.query('SELECT id,status,version,assigned_to,updated_at FROM fraud_cases ORDER BY id')).rows;
const toolNames = tools => (tools || []).map(tool => tool.function?.name || tool.name);
const provider = chat => ({ mode: 'openai', model: 'controlled-case-queue-test', inspect: async () => ({ available: true }), chat });

async function pay(client, source, amount) {
  const r = await client.request('/api/payments', { method: 'POST', body: { fromAccountId: source.id, billerId: 'pub', reference: 'QUEUE-' + amount, amount, requestId: randomUUID() } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.transaction;
}
// Claimed by this reviewer first, then recorded score, payment amount and age.
function assertRanked(list, reviewerId) {
  const key = c => [c.claimedByYou ? 1 : 0, c.score ?? -1, c.amountCents];
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [key(list[i - 1]), key(list[i])], first = a.findIndex((value, at) => value !== b[at]);
    assert.ok(first === -1 || a[first] > b[first], 'case ' + i + ' is out of order for reviewer ' + reviewerId);
  }
}

pg('Staff read a ranked fraud case queue that never changes a case, and customers cannot', async t => {
  const f = await fixture(t, { assessModel: modelStub(80) });
  const client = f.client(); await client.login(); const source = (await client.dashboard()).accounts[0];
  const small = await pay(client, source, '100'), large = await pay(client, source, '300'), middle = await pay(client, source, '200');
  await cases.scan(f.db, f.riskClient, { force: true });
  const reviewer = await user(f.db, 'reviewer@greenlink.demo'), alex = await user(f.db, 'alex@greenlink.demo'), jamie = await user(f.db, 'jamie@greenlink.demo');
  const claimable = (await cases.list(f.db, reviewer, { status: 'all' })).cases.find(c => c.transactionId === small.id);
  const staff = f.client(); await staff.login('reviewer@greenlink.demo');
  const claimed = await staff.request('/api/fraud/cases/' + claimable.id + '/review', { method: 'POST', body: { action: 'claim', version: claimable.version } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.data));

  const before = await snapshot(f.db);
  const mine = await cases.queue(f.db, reviewer, { limit: 25 }), theirs = await cases.queue(f.db, alex, { limit: 25 });
  const active = before.filter(c => c.status !== 'closed').length;
  assert.deepEqual(mine.counts, { active, open: active - 1, inReview: 1, claimedByYou: 1 });
  assert.equal(theirs.counts.claimedByYou, 0);
  assert.equal(mine.cases.length, Math.min(25, active));
  assert.equal(mine.cases[0].transactionId, small.id, 'the reviewer sees their claimed case first');
  assert.equal(mine.cases[0].claimedByYou, true);
  const elsewhere = theirs.cases.find(c => c.transactionId === small.id);
  assert.equal(elsewhere.claimedByYou, false); assert.equal(elsewhere.caseStatus, 'in_review');
  assertRanked(mine.cases, reviewer.id); assertRanked(theirs.cases, alex.id);
  const order = theirs.cases.map(c => c.transactionId).filter(id => [large.id, middle.id].includes(id));
  assert.deepEqual(order, [large.id, middle.id], 'with equal scores the larger payment comes first');
  const first = mine.items[1];
  assert.match(first.title, /^1\. /); assert.match(first.detail, new RegExp('Transaction ' + small.id + '; case claimed by you'));
  assert.equal(first.amountCents, 10000); assert.ok(Array.isArray(first.reasons) && first.reasons.length > 0);
  assert.match(mine.items[0].detail, /1 in review \(1 claimed by you\)/);
  assert.deepEqual(mine.actions, [{ type: 'navigate', page: 'fraud', label: 'Open fraud monitoring' }]);
  assert.equal((await cases.queue(f.db, reviewer)).cases.length, Math.min(5, active), 'the assistant reads the first five');
  await assert.rejects(cases.queue(f.db, jamie), e => e.status === 403);
  assert.deepEqual(await snapshot(f.db), before, 'reading the queue claims, closes and changes nothing');

  const offered = [];
  const agents = createAgents({ db: f.db, model: provider(async (messages, tools) => {
    offered.push(toolNames(tools));
    if (!messages.some(m => m.role === 'tool')) return { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_fraud_case_queue', arguments: {} } }] };
    return response.parse(JSON.stringify({ mode: 'banking_evidence', reply: 'Start with the case you have claimed, then the larger open payments shown below; the order is a triage aid, not a fraud finding [E1].', requiredTools: ['get_fraud_case_queue'], requiresResearch: false }), toolNames(tools));
  }) });
  const answer = await agents.execute(reviewer, 'assistant', { message: 'How many fraud cases are open and which ones should I look at first?' });
  assert.deepEqual(answer.steps.map(s => s.tool), ['get_fraud_case_queue']);
  assert.equal(answer.narrativeWithheld, undefined, answer.narrativeIssue);
  assert.match(answer.reply, /triage aid/);
  assert.equal(answer.items[0].title, 'Active fraud investigation cases');
  assert.ok(answer.actions.some(a => a.page === 'fraud'));
  assert.ok(offered[0].includes('get_fraud_case_queue'));

  offered.length = 0;
  const customer = createAgents({ db: f.db, model: provider(async (_messages, tools) => {
    offered.push(toolNames(tools));
    return response.parse(JSON.stringify({ mode: 'general_banking', reply: 'Bank staff review fraud cases.', requiredTools: [], requiresResearch: false }), toolNames(tools));
  }) });
  await customer.execute(jamie, 'assistant', { message: 'How many fraud cases are open?' });
  assert.ok(offered.length > 0 && offered.every(names => !names.includes('get_fraud_case_queue')), 'customers are never offered the staff queue');
  assert.deepEqual(await snapshot(f.db), before);
});

test('Staff case questions are sent to the queue, customers never are, and staff industry news keeps its clarification', () => {
  const { relevanceIssue } = require('../banking/agents/evidence');
  const staff = { staff: true }, result = tool => ({ tool, value: { status: 'completed', items: [] } });
  const queueQuestion = 'How many fraud cases are open and which ones should I look at first?';
  assert.match(relevanceIssue(queueQuestion, [result('get_news_fraud_check')], null, staff), /get_fraud_case_queue/);
  assert.match(relevanceIssue('Which case should I review first?', [result('get_application_help')], null, staff), /get_fraud_case_queue/);
  assert.equal(relevanceIssue(queueQuestion, [result('get_fraud_case_queue')], null, staff), null);
  assert.equal(relevanceIssue(queueQuestion, [result('get_application_help')], null), null, 'customers have no queue to read');
  assert.equal(relevanceIssue('Is there an open case for f2ba1123-8511-5f8f-a13d-b274940c89b3?', [result('investigate_transaction')], null, staff), null, 'one named payment is answered by its investigation');
  const industry = 'Show current news for my industry and advise what to flag.', profile = { tool: 'get_market_insights', value: { status: 'unavailable', clarificationType: 'business_profile' } };
  assert.equal(relevanceIssue(industry, [profile], null, staff), null, 'staff without a profile keep the clarification; nothing is substituted');
  assert.equal(relevanceIssue(industry, [profile], null), null);
  const { profileRequired } = require('../banking/news-insights');
  const forStaff = profileRequired({ staff: true }), forCustomer = profileRequired();
  assert.match(forStaff.reason, /bank staff login has no business profile.*daily news fraud check already covers each customer industry/);
  assert.deepEqual(forStaff.actions, [{ type: 'navigate', page: 'fraud', label: 'Open fraud monitoring' }]);
  assert.deepEqual([forStaff.insights, forStaff.parts, forStaff.sources], [[], [], []], 'no research or flags are substituted');
  assert.match(forCustomer.reason, /^Your signed-in account has no registered business profile/); assert.deepEqual(forCustomer.actions, []);
  assert.equal(relevanceIssue('Give me current FX market insights.', [{ tool: 'get_market_insights', value: { status: 'ready' } }], null, staff), null);
  assert.equal(relevanceIssue('What did the daily news fraud check find, and which payments were referred for review?', [result('get_news_fraud_check')], null, staff), null);
});

pg('A staff login without deposit accounts is told so and pointed to Customer accounts', async t => {
  const f = await fixture(t, { http: false }), reviewer = await user(f.db, 'reviewer@greenlink.demo'), jamie = await user(f.db, 'jamie@greenlink.demo');
  const staff = (await f.db.query("INSERT INTO users(name,email,password_hash,role) VALUES('Staff Only','staff-only@greenlink.demo',$1,'admin') RETURNING *", [reviewer.password_hash])).rows[0];
  const replies = [];
  const agents = createAgents({ db: f.db, model: provider(async (messages, tools) => {
    const tool = messages.find(m => m.role === 'tool');
    if (!tool) return { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_accounts', arguments: {} } }] };
    replies.push(JSON.parse(tool.content).data);
    return response.parse(JSON.stringify({ mode: 'banking_evidence', reply: 'This staff login holds no deposit accounts of its own; customer balances are in Customer accounts [E1].', requiredTools: ['get_accounts'], requiresResearch: false }), toolNames(tools));
  }) });
  const answer = await agents.execute(staff, 'assistant', { message: 'Show my savings balances.' });
  assert.match(replies[0].staffNote, /holds no deposit accounts.*not a retrieval failure/);
  assert.deepEqual(answer.items.map(i => i.title), ['No accounts held by this staff login']);
  assert.deepEqual(answer.actions, [{ type: 'navigate', page: 'customers', label: 'Open Customer accounts' }]);
  const customer = await agents.execute(jamie, 'assistant', { message: 'Show my savings balances.' });
  assert.equal(replies[1].staffNote, undefined, 'a customer read is unchanged');
  assert.ok(customer.items.length > 0 && !customer.actions.some(a => a.page === 'customers'));
});
