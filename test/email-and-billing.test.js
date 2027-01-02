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

test('billing plans allow cancellation for a past-due Stripe subscription without a stored period end', async (t) => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) return { rows: [{ role: 'job_seeker', status: 'active' }] };
      if (sql.includes('FROM subscription_plans')) {
        return { rows: [{ code: 'premium', name: 'Pro', price_cents: 299 }] };
      }
      if (sql.includes('FROM user_subscriptions')) {
        return {
          rows: [{
            plan_code: 'premium',
            status: 'past_due',
            provider: 'stripe',
            has_provider_subscription: true,
            current_period_end: null,
            cancel_at_period_end: false,
            price_cents: 299,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/billing/plans`, {
    headers: { Authorization: `Bearer ${token('student', '8')}` },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.currentPlan, 'premium');
  assert.equal(body.canCancelSubscription, true);
});

test('past-due subscribers can schedule cancellation through the payment provider', async (t) => {
  let requestOptions;
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).startsWith('https://api.stripe.com/')) return originalFetch(url, options);
    requestOptions = options;
    return new Response(JSON.stringify({
      id: 'sub_123',
      status: 'past_due',
      current_period_end: 1_900_000_000,
      cancel_at_period_end: true,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  const database = {
    async query(sql) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) return { rows: [{ role: 'job_seeker', status: 'active' }] };
      if (sql.includes('SELECT provider_subscription_id, provider, status')) {
        return {
          rows: [{
            provider_subscription_id: 'sub_123',
            provider: 'stripe',
            status: 'past_due',
          }],
        };
      }
      if (sql.includes('UPDATE user_subscriptions')) {
        return {
          rows: [{
            plan_code: 'premium',
            status: 'past_due',
            cancel_at_period_end: true,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database, {
    stripeSecretKey: 'sk_test_billing',
    stripeWebhookSecret: 'whsec_test_secret',
  });
  const response = await fetch(`${baseUrl}/api/billing/subscriptions/cancel`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token('student', '8')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  assert.equal(response.status, 200);
  assert.equal(requestOptions.method, 'POST');
  assert.equal(requestOptions.body, 'cancel_at_period_end=true');
});

test('checkout rejects a duplicate subscription even when it is the same plan', async (t) => {
  let insertedPayment = false;
  const database = {
    async query(sql) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) return { rows: [{ role: 'job_seeker', status: 'active' }] };
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('SELECT id, role, status FROM users')) {
            return { rows: [{ id: 8, role: 'job_seeker', status: 'active' }] };
          }
          if (sql.includes('FROM subscription_plans')) {
            return { rows: [{ code: 'premium', name: 'Pro', price_cents: 299, billing_interval: 'monthly' }] };
          }
          if (sql.includes('FROM user_subscriptions us')) return { rows: [{ plan_code: 'premium' }] };
          if (sql.includes('INSERT INTO payments')) insertedPayment = true;
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database, {
    stripeSecretKey: 'sk_test_billing',
    stripeWebhookSecret: 'whsec_test_secret',
  });
  const response = await fetch(`${baseUrl}/api/billing/subscriptions/checkout`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token('student', '8')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ plan_code: 'premium' }),
  });
  assert.equal(response.status, 409);
  assert.equal(insertedPayment, false);
});

test('only admins can grant the allowlisted demo membership and no payment is recorded', async (t) => {
  let transactionQueries = [];
  let grantValues;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: values[0] === 1 ? 'admin' : 'employer', status: 'active' }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          transactionQueries.push({ sql, values });
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('LOWER(u.email) = $1')) {
            return {
              rows: [{
                id: 41,
                email: 'chansetha2005@gmail.com',
                full_name: 'SETHA CHAN',
                role: 'job_seeker',
                status: 'active',
              }],
            };
          }
          if (sql.includes('FROM subscription_plans') && sql.includes('FOR SHARE')) {
            return {
              rows: [{
                code: 'premium-yearly',
                name: 'Pro (Yearly)',
                role: 'job_seeker',
                price_cents: 2499,
                features: ['Skill-based job recommendations', 'Unlimited saved jobs'],
              }],
            };
          }
          if (sql.includes('SELECT us.plan_code, us.status')) return { rows: [] };
          if (sql.includes('SELECT id FROM payments')) return { rows: [] };
          if (sql.includes('INSERT INTO user_subscriptions')) {
            grantValues = values;
            return {
              rows: [{
                user_id: 41,
                plan_code: 'premium-yearly',
                status: 'active',
                activation_source: 'admin_demo_grant',
                current_period_start: '2027-01-02T09:00:00.000Z',
                current_period_end: '2028-01-02T09:00:00.000Z',
              }],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database);
  const denied = await fetch(`${baseUrl}/api/admin/demo-memberships`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token('employer', '8')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: 'chansetha2005@gmail.com' }),
  });
  assert.equal(denied.status, 403);
  assert.equal(transactionQueries.length, 0);

  const response = await fetch(`${baseUrl}/api/admin/demo-memberships`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token('admin', '1')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email: 'chansetha2005@gmail.com' }),
  });
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.membership.activation_source, 'admin_demo_grant');
  assert.equal(body.membership.plan_code, 'premium-yearly');
  assert.equal(body.membership.status, 'active');
  assert.deepEqual(grantValues, [41, 'premium-yearly', 1]);
  assert.ok(transactionQueries.some(({ sql }) => sql.includes("INTERVAL '1 year'")));
  assert.ok(transactionQueries.some(({ sql }) => sql.includes('INSERT INTO subscription_admin_events')));
  assert.equal(transactionQueries.some(({ sql }) => sql.includes('INSERT INTO payments')), false);
});

test('admin revocation is limited to an active demo-granted membership', async (t) => {
  const transactionQueries = [];
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) return { rows: [{ role: 'admin', status: 'active' }] };
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          transactionQueries.push({ sql, values });
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('FROM users u') && sql.includes('WHERE u.id = $1')) {
            return { rows: [{ id: 41, email: 'chansetha2005@gmail.com' }] };
          }
          if (sql.includes("SET status = 'cancelled'")) {
            return {
              rows: [{
                plan_code: 'premium-yearly',
                current_period_start: '2027-01-02T09:00:00.000Z',
                current_period_end: '2028-01-02T09:00:00.000Z',
              }],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/admin/demo-memberships/41`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token('admin', '1')}` },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, user_id: 41, status: 'cancelled' });
  assert.ok(transactionQueries.some(({ sql }) => sql.includes("activation_source = 'admin_demo_grant'")));
  assert.ok(transactionQueries.some(({ sql }) => sql.includes("INSERT INTO subscription_admin_events")));
  assert.equal(transactionQueries.some(({ sql }) => sql.includes('INSERT INTO payments')), false);
});

test('Stripe webhook verifies payment before activation and ignores duplicate events', async (t) => {
  const webhookSecret = 'whsec_test_secret_123';
  let upserted = null;
  let upsertSql = '';
  let fulfilledPayments = 0;
  const seenEvents = new Set();
  const database = {
    async query(sql, values = []) {
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('INSERT INTO billing_webhook_events')) {
            if (seenEvents.has(values[0])) return { rows: [] };
            seenEvents.add(values[0]);
            return { rows: [{ event_id: values[0] }] };
          }
          if (sql.includes('FROM payments WHERE id = $1 AND provider =')) {
            return {
              rows: [{
                id: 22,
                user_id: 8,
                payment_type: 'subscription',
                subscription_plan_code: 'business',
                job_id: null,
                promotion_days: null,
                amount_cents: 1999,
                currency: 'USD',
                status: 'pending',
              }],
            };
          }
          if (sql.includes('UPDATE payments') && sql.includes("SET status = 'succeeded'")) {
            fulfilledPayments += 1;
            return { rows: [{ id: 22 }] };
          }
          if (sql.includes('SELECT sp.billing_interval')) {
            return {
              rows: [{
                billing_interval: 'monthly',
                role: 'employer',
                user_role: 'employer',
                user_status: 'active',
              }],
            };
          }
          if (sql.includes('INSERT INTO user_subscriptions')) {
            upserted = values;
            upsertSql = sql;
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database, { stripeWebhookSecret: webhookSecret });
  const payload = JSON.stringify({
    id: 'evt_checkout_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_123',
        mode: 'subscription',
        payment_status: 'paid',
        amount_total: 1999,
        currency: 'usd',
        customer: 'cus_123',
        subscription: 'sub_456',
        client_reference_id: '8',
        metadata: { payment_id: '22', user_id: '8', plan_code: 'business', payment_type: 'subscription' },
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
  assert.deepEqual(upserted, [8, 'business', 'cus_123', 'sub_456', 'monthly']);
  assert.match(upsertSql, /user_subscriptions\.plan_code IN \('free', 'basic'\)/);
  assert.equal(fulfilledPayments, 1);

  const duplicateTs = Math.floor(Date.now() / 1000);
  const duplicateSig = crypto.createHmac('sha256', webhookSecret)
    .update(`${duplicateTs}.${payload}`).digest('hex');
  const duplicateRes = await fetch(`${baseUrl}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${duplicateTs},v1=${duplicateSig}` },
    body: payload,
  });
  assert.equal(duplicateRes.status, 200);
  assert.deepEqual(await duplicateRes.json(), { received: true, duplicate: true });
  assert.equal(fulfilledPayments, 1);
});

test('Stripe webhook rejects amount mismatches without activating a subscription', async (t) => {
  const webhookSecret = 'whsec_test_secret_123';
  let failedPayment = false;
  let activatedSubscription = false;
  const database = {
    async query() { return { rows: [] }; },
    async connect() {
      return {
        async query(sql, values = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('INSERT INTO billing_webhook_events')) return { rows: [{ event_id: values[0] }] };
          if (sql.includes('FROM payments WHERE id = $1 AND provider =')) {
            return {
              rows: [{
                id: 31,
                user_id: 8,
                payment_type: 'subscription',
                subscription_plan_code: 'premium',
                amount_cents: 299,
                currency: 'USD',
                status: 'pending',
              }],
            };
          }
          if (sql.includes('UPDATE payments') && sql.includes("SET status = 'failed'")) {
            failedPayment = true;
          }
          if (sql.includes('INSERT INTO user_subscriptions')) activatedSubscription = true;
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database, { stripeWebhookSecret: webhookSecret });
  const payload = JSON.stringify({
    id: 'evt_wrong_amount',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_wrong_amount',
        mode: 'subscription',
        payment_status: 'paid',
        amount_total: 300,
        currency: 'usd',
        subscription: 'sub_unverified',
        metadata: { payment_id: '31', user_id: '8', payment_type: 'subscription' },
      },
    },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${payload}`).digest('hex');
  const response = await fetch(`${baseUrl}/api/billing/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${timestamp},v1=${signature}` },
    body: payload,
  });
  assert.equal(response.status, 200);
  assert.equal(failedPayment, true);
  assert.equal(activatedSubscription, false);
});

test('payment status lookup is scoped to the authenticated user', async (t) => {
  const database = {
    async query(sql) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) return { rows: [{ role: 'job_seeker', status: 'active' }] };
      if (sql.includes('FROM payments WHERE id = $1 AND user_id = $2')) return { rows: [] };
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/billing/payments/44`, {
    headers: { Authorization: `Bearer ${token('student', '8')}` },
  });
  assert.equal(response.status, 404);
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
