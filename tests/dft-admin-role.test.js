'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fixture, modelStub } = require('./dft-helpers');
const cases = require('../banking/fraud-cases');
const { staffRecipients } = require('../banking/ledger');
const { grant, revoke } = require('../scripts/manage-admin');
const { retireAccounts } = require('../scripts/retire-accounts');
const pg = (name, work) => test(name, { skip: !process.env.TEST_DATABASE_URL }, work);
const PASSWORD = 'Greenlink123!';

async function actor(db, email = 'reviewer@greenlink.demo') { return (await db.query('SELECT id::text,role,auth_version FROM users WHERE email=$1', [email])).rows[0]; }
async function payment(f) {
  const client = f.client(); await client.login(); const source = (await client.dashboard()).accounts[0];
  const r = await client.request('/api/payments', { method: 'POST', body: { fromAccountId: source.id, billerId: 'pub', reference: 'ADMIN-ROLE', amount: '100', requestId: randomUUID() } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.transaction;
}
async function caseFor(f, transactionId, email) { return (await cases.list(f.db, await actor(f.db, email), { status: 'all' })).cases.find(c => c.transactionId === transactionId); }
const recipients = async (f, userId) => (await f.db.transaction(client => staffRecipients(client, userId))).map(row => String(row.id)).sort();

pg('Staff alerts reach only administrators who can still sign in', async t => {
  const f = await fixture(t, { assessModel: modelStub(80) });
  const alex = await actor(f.db, 'alex@greenlink.demo'), jamie = await actor(f.db, 'jamie@greenlink.demo'), reviewer = await actor(f.db);
  assert.deepEqual(await recipients(f, jamie.id), [alex.id, reviewer.id].sort());
  assert.deepEqual(await recipients(f, alex.id), [reviewer.id], 'the payment owner is never alerted about their own payment');
  await retireAccounts(f.db, [reviewer.id], { apply: true });
  assert.deepEqual(await recipients(f, jamie.id), [alex.id], 'a retired login keeps its role but receives no staff alerts');
  const transaction = await payment(f);
  await cases.scan(f.db, f.riskClient, { force: true });
  assert.ok(await caseFor(f, transaction.id, 'alex@greenlink.demo'), 'the payment is still flagged for review');
  const alerts = (await f.db.query("SELECT user_id::text FROM notification_outbox WHERE payload_json->>'type'='fraud.flagged'")).rows;
  assert.deepEqual(alerts, [], 'the owner is excluded and the only other administrator is retired');
});

pg('Revoking an administrator keeps a usable administrator, never strands a claimed case and preserves history', async t => {
  const f = await fixture(t, { assessModel: modelStub(80) });
  assert.deepEqual(await revoke({ db: f.db, email: 'jamie@greenlink.demo' }), { email: 'jamie@greenlink.demo', role: 'customer', changed: false });
  await assert.rejects(revoke({ db: f.db, email: 'nobody@greenlink.demo' }), /not found/);
  await assert.rejects(revoke({ db: f.db, email: 'not-an-email' }), /Provide the email/);

  const transaction = await payment(f);
  await cases.scan(f.db, f.riskClient, { force: true });
  let c = await caseFor(f, transaction.id);
  const staff = f.client(); await staff.login('reviewer@greenlink.demo');
  const path = '/api/fraud/cases/' + c.id + '/review';
  let result = await staff.request(path, { method: 'POST', body: { action: 'claim', version: c.version } });
  assert.equal(result.status, 200, JSON.stringify(result.data)); c = result.data.case;
  const claimed = await actor(f.db);
  await assert.rejects(revoke({ db: f.db, email: 'reviewer@greenlink.demo' }), /claimed/);
  assert.deepEqual(await actor(f.db), claimed, 'a refused revocation changes nothing');
  result = await staff.request(path, { method: 'POST', body: { action: 'close', version: c.version, outcome: 'legitimate', reason: 'Verified supporting invoice independently.', authorizationPassword: PASSWORD } });
  assert.equal(result.status, 200, JSON.stringify(result.data));

  assert.deepEqual(await revoke({ db: f.db, email: ' Reviewer@greenlink.demo ' }), { email: 'reviewer@greenlink.demo', role: 'customer', changed: true });
  const after = await actor(f.db);
  assert.equal(after.role, 'customer');
  assert.equal(after.auth_version, claimed.auth_version + 1);
  assert.equal(Number((await f.db.query('SELECT count(*) FROM sessions WHERE user_id=$1 AND revoked_at IS NULL', [after.id])).rows[0].count), 0);
  assert.equal((await staff.request('/api/fraud/cases')).status, 401, 'the old staff session no longer works');
  const event = (await f.db.query("SELECT actor_id,metadata FROM audit_log WHERE event_type='operator.role_revoked' AND target_user_id=$1", [after.id])).rows;
  assert.equal(event.length, 1);
  assert.equal(event[0].actor_id, null);
  assert.deepEqual(event[0].metadata, { email: 'reviewer@greenlink.demo', previousRole: 'admin', role: 'customer', method: 'local-operator' });
  assert.equal(String((await f.db.query('SELECT assigned_to FROM fraud_cases WHERE id=$1', [c.id])).rows[0].assigned_to), after.id, 'the closed review stays attributed');
  const customer = f.client(); await customer.login('reviewer@greenlink.demo');
  assert.equal((await customer.request('/api/fraud/cases')).status, 403, 'the login keeps working as a customer only');

  await assert.rejects(revoke({ db: f.db, email: 'alex@greenlink.demo' }), /Keep another administrator/);
  assert.equal((await actor(f.db, 'alex@greenlink.demo')).role, 'admin');
  await grant({ db: f.db, email: 'reviewer@greenlink.demo' });
  await retireAccounts(f.db, [after.id], { apply: true });
  await assert.rejects(revoke({ db: f.db, email: 'alex@greenlink.demo' }), /Keep another administrator/, 'a retired administrator cannot be the remaining one');
  assert.equal((await revoke({ db: f.db, email: 'reviewer@greenlink.demo' })).changed, true, 'a retired administrator can be returned to customer');
  assert.deepEqual(await recipients(f, after.id), [(await actor(f.db, 'alex@greenlink.demo')).id]);
});
