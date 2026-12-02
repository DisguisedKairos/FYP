'use strict';
const { createOperatorDatabase: createDatabase } = require('../database');

const RETIRED_PREFIX = '!retired!';
function normalizedEmail(email) {
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new Error('Provide the email of an existing registered user.');
  return email.trim().toLowerCase();
}

// Local database operator only; creates no user, password, or HTTP endpoint.
async function grant({ db: suppliedDatabase, email, connectionString } = {}) {
  email = normalizedEmail(email);
  const db = suppliedDatabase || createDatabase({ connectionString });
  try {
    return await db.transaction(async client => {
      const user = (await client.query('SELECT id,email,role FROM users WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0];
      if (!user) throw new Error('Registered user not found. No account or password was created.');
      if (user.role === 'admin') return { email: user.email, role: 'admin', changed: false };
      await client.query("UPDATE users SET role='admin',auth_version=auth_version+1 WHERE id=$1", [user.id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id]);
      await client.query("INSERT INTO audit_log(actor_id,target_user_id,event_type,metadata) VALUES(NULL,$1,'operator.role_granted',$2)", [user.id, { email: user.email, previousRole: user.role, role: 'admin', method: 'local-operator' }]);
      return { email: user.email, role: 'admin', changed: true };
    });
  } finally { if (!suppliedDatabase) await db.close(); }
}

// Returns an administrator to the customer role. Banking records, reviews and
// audit history stay attributed to the user. Another administrator who can
// still sign in must remain, and no claimed fraud case may be left stranded.
async function revoke({ db: suppliedDatabase, email, connectionString } = {}) {
  email = normalizedEmail(email);
  const db = suppliedDatabase || createDatabase({ connectionString });
  try {
    return await db.transaction(async client => {
      // Lock administrators in a stable order, as account retirement does, so
      // two operators cannot each remove a different remaining administrator.
      const admins = (await client.query("SELECT id::text,password_hash FROM users WHERE role='admin' ORDER BY id FOR UPDATE")).rows;
      const user = (await client.query('SELECT id::text,email,role FROM users WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0];
      if (!user) throw new Error('Registered user not found. No role was changed.');
      if (user.role !== 'admin') return { email: user.email, role: user.role, changed: false };
      if (!admins.some(admin => admin.id !== user.id && !String(admin.password_hash).startsWith(RETIRED_PREFIX))) throw new Error('Keep another administrator who can sign in. No role was changed.');
      const claimed = Number((await client.query("SELECT count(*) FROM fraud_cases WHERE assigned_to=$1 AND status='in_review'", [user.id])).rows[0].count);
      if (claimed) throw new Error('Close the fraud cases this administrator has claimed first. No role was changed.');
      await client.query("UPDATE users SET role='customer',auth_version=auth_version+1 WHERE id=$1", [user.id]);
      await client.query('UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id]);
      await client.query("INSERT INTO audit_log(actor_id,target_user_id,event_type,metadata) VALUES(NULL,$1,'operator.role_revoked',$2)", [user.id, { email: user.email, previousRole: 'admin', role: 'customer', method: 'local-operator' }]);
      return { email: user.email, role: 'customer', changed: true };
    });
  } finally { if (!suppliedDatabase) await db.close(); }
}

if (require.main === module) {
  const args = process.argv.slice(2), remove = args[0] === '--revoke';
  if (remove) args.shift();
  if (args.length !== 2 || args[0] !== '--email') { console.error(`Usage: npm run admin:${remove ? 'revoke' : 'grant'} -- --email registered@example.com`); process.exitCode = 1; }
  else (remove ? revoke : grant)({ email: args[1] }).then(result => console.log(remove
    ? `${result.email} ${result.changed ? 'no longer has' : 'already does not have'} the administrator role.`
    : `${result.email} ${result.changed ? 'granted' : 'already has'} the administrator role. Sign in again.`)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { grant, revoke };
