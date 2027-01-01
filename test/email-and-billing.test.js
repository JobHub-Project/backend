const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');
const { hashToken } = require('../src/controllers/auth-email.controller');

const JWT_SECRET = 'jobhub-email-billing-test-secret-at-least-32-bytes';

function token(role, sub = '7') {
  return jwt.sign({ sub, role, jti: `${role}-${sub}` }, JWT_SECRET, { algorithm: 'HS256' });
}

async function withServer(t, database, extraOptions = {}) {
  const app = createApp({
    database,
    jwtSecret: JWT_SECRET,
    logger: { error() {} },
    ...extraOptions,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('forgot-password returns 503 when email delivery is not configured', async (t) => {
  const baseUrl = await withServer(t, { async query() { return { rows: [] }; } });
  const cfg = await (await fetch(`${baseUrl}/api/auth/email/config`)).json();
  assert.equal(cfg.enabled, false);

  const res = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@example.com' }),
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.success, false);
  assert.equal(body.error.message, 'Email delivery is currently unavailable. Please contact the site administrator.');
});

test('forgot-password sends email and reset-password consumes token hash', async (t) => {
  const sent = [];
  const storedTokens = new Map();
  let updatedPasswordHash = null;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM users') && sql.includes('LOWER(email) = $1')) {
        return { rows: [{ id: 7, full_name: 'Test Student', email: 'student@example.com', status: 'active' }] };
      }
      if (sql.includes('INSERT INTO email_action_tokens')) {
        storedTokens.set(values[2], { user_id: values[0], purpose: values[1], used_at: null });
        return { rows: [] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('UPDATE email_action_tokens') && sql.includes('WHERE token_hash = $1')) {
            const entry = storedTokens.get(values[0]);
            if (!entry || entry.used_at || entry.purpose !== 'password_reset') return { rows: [] };
            entry.used_at = new Date();
            return { rows: [{ user_id: entry.user_id }] };
          }
          if (sql.includes('UPDATE email_action_tokens') && sql.includes('WHERE user_id = $1')) {
            for (const entry of storedTokens.values()) {
              if (entry.user_id === values[0] && entry.purpose === 'password_reset') {
                entry.used_at = entry.used_at || new Date();
              }
            }
            return { rows: [] };
          }
          if (sql.includes('UPDATE users') && sql.includes('password_hash = $1')) {
            updatedPasswordHash = values[0];
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const mailer = {
    isConfigured: () => true,
    appBaseUrl: 'http://localhost:5500/frontend',
    async sendEmail(payload) { sent.push(payload); },
  };
  const baseUrl = await withServer(t, database, { mailer });

  const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@example.com' }),
  });
  assert.equal(forgotRes.status, 200);
  const forgotBody = await forgotRes.json();
  assert.equal(forgotBody.message, 'If that account exists, a password reset link and one-time code have been sent.');
  assert.equal(Object.hasOwn(forgotBody, 'token'), false);
  assert.equal(Object.hasOwn(forgotBody, 'code'), false);
  assert.equal(sent.length, 1);

  const match = sent[0].text.match(/token=([a-f0-9]+)/);
  assert.ok(match);
  const rawToken = match[1];
  assert.equal(storedTokens.has(hashToken(rawToken)), true);

  const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: rawToken,
      password: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    }),
  });
  assert.equal(resetRes.status, 200);
  assert.ok(updatedPasswordHash && updatedPasswordHash !== 'NewPassword123');

  const reuseRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: rawToken,
      password: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    }),
  });
  assert.equal(reuseRes.status, 400);
});

test('reset-password accepts the emailed code and invalidates its matching reset link', async (t) => {
  const sent = [];
  const storedTokens = new Map();
  let updatedPasswordHash = null;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM users') && sql.includes('LOWER(email) = $1')) {
        return { rows: [{ id: 7, full_name: 'Test Student', email: 'student@example.com', status: 'active' }] };
      }
      if (sql.includes('INSERT INTO email_action_tokens')) {
        storedTokens.set(values[2], { user_id: values[0], purpose: values[1], used_at: null });
        return { rows: [] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('UPDATE email_action_tokens') && sql.includes('WHERE token_hash = $1')) {
            const entry = storedTokens.get(values[0]);
            if (!entry || entry.used_at || entry.purpose !== 'password_reset') return { rows: [] };
            entry.used_at = new Date();
            return { rows: [{ user_id: entry.user_id }] };
          }
          if (sql.includes('UPDATE email_action_tokens') && sql.includes('WHERE user_id = $1')) {
            for (const entry of storedTokens.values()) {
              if (entry.user_id === values[0] && entry.purpose === 'password_reset') {
                entry.used_at = entry.used_at || new Date();
              }
            }
            return { rows: [] };
          }
          if (sql.includes('UPDATE users') && sql.includes('password_hash = $1')) {
            updatedPasswordHash = values[0];
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const mailer = {
    isConfigured: () => true,
    appBaseUrl: 'http://localhost:5500/frontend',
    async sendEmail(payload) { sent.push(payload); },
  };
  const baseUrl = await withServer(t, database, { mailer });

  const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'student@example.com' }),
  });
  assert.equal(forgotRes.status, 200);

  const codeMatch = sent[0].text.match(/one-time reset code .*?: (\d{8})/i);
  const linkMatch = sent[0].text.match(/token=([a-f0-9]+)/);
  assert.ok(codeMatch);
  assert.ok(linkMatch);

  const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: codeMatch[1],
      password: 'NewPassword123',
      confirmPassword: 'NewPassword123',
    }),
  });
  assert.equal(resetRes.status, 200);
  assert.ok(updatedPasswordHash && updatedPasswordHash !== 'NewPassword123');
  assert.ok([...storedTokens.values()].every((entry) => entry.used_at));

  const reusedLinkRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: linkMatch[1],
      password: 'AnotherPassword123',
      confirmPassword: 'AnotherPassword123',
    }),
  });
  assert.equal(reusedLinkRes.status, 400);
});

test('verify-email marks user email_verified_at using one-time token', async (t) => {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  let verifiedUserId = null;
  let used = false;
  const database = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('UPDATE email_action_tokens') && sql.includes('email_verify')) {
            if (values[0] !== tokenHash || used) return { rows: [] };
            used = true;
            return { rows: [{ user_id: 7 }] };
          }
          if (sql.includes('SET email_verified_at')) {
            verifiedUserId = values[0];
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database);
  const res = await fetch(`${baseUrl}/api/auth/verify-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: rawToken }),
  });
  assert.equal(res.status, 200);
  assert.equal(verifiedUserId, 7);
});

test('billing plans endpoint returns plans and checkout requires Stripe configuration', async (t) => {
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'employer', status: 'active' }] };
      }
      if (sql.includes('FROM subscription_plans')) {
        return {
          rows: [
            { code: 'basic', name: 'Basic', price_cents: 0, active_job_limit: 2, features: ['Up to 2 active jobs'] },
            { code: 'business', name: 'Business', price_cents: 1199, active_job_limit: 10, features: ['Up to 10 active jobs'] },
          ],
        };
      }
      if (sql.includes('FROM user_subscriptions')) return { rows: [] };
      if (sql.includes('COUNT(*)::INTEGER AS count')) return { rows: [{ count: 1 }] };
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const headers = { Authorization: `Bearer ${token('employer', '8')}` };

  const plansRes = await fetch(`${baseUrl}/api/billing/plans`, { headers });
  assert.equal(plansRes.status, 200);
  const plansBody = await plansRes.json();
  assert.equal(plansBody.billingEnabled, false);
  assert.equal(plansBody.currentPlan, 'basic');
  assert.equal(plansBody.activeJobsCount, 1);

  const checkoutRes = await fetch(`${baseUrl}/api/billing/checkout`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ plan_code: 'business' }),
  });
  assert.equal(checkoutRes.status, 503);
});

test('Stripe webhook verifies signature and activates user subscription', async (t) => {
  const webhookSecret = 'whsec_test_secret_123';
  let upserted = null;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('INSERT INTO user_subscriptions')) {
        upserted = values;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database, { stripeWebhookSecret: webhookSecret });
  const payload = JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: 'cus_123',
        subscription: 'sub_456',
        client_reference_id: '8',
        metadata: { user_id: '8', plan_code: 'business' },
      },
    },
  });
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', webhookSecret).update(`${ts}.${payload}`).digest('hex');

  const badRes = await fetch(`${baseUrl}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${ts},v1=${'0'.repeat(64)}` },
    body: payload,
  });
  assert.equal(badRes.status, 400);

  const okRes = await fetch(`${baseUrl}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${ts},v1=${sig}` },
    body: payload,
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(upserted, [8, 'business', 'cus_123', 'sub_456']);
});

test('job publishing enforces active_job_limit for employer plans', async (t) => {
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'employer', status: 'active' }] };
      }
      if (sql.includes('FROM companies WHERE owner_user_id')) {
        return { rows: [{ id: 12, name: 'Example Co', verification_status: 'verified' }] };
      }
      if (sql.includes('FROM subscription_plans sp')) {
        return { rows: [{ code: 'basic', name: 'Basic', active_job_limit: 2 }] };
      }
      if (sql.includes('COUNT(*)::INTEGER AS count')) {
        return { rows: [{ count: 2 }] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const res = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token('employer', '8')}`,
    },
    body: JSON.stringify({ title: 'Third Job', description: 'Should hit plan limit.' }),
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error.message, /Basic plan allows up to 2 active jobs/);
});
