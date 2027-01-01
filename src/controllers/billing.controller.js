const crypto = require('node:crypto');
const { createHttpError } = require('../errors/http-error');
const { toDatabaseRole } = require('../auth/roles');

function verifyStripeSignature(rawBody, signatureHeader, webhookSecret) {
  if (!rawBody || !signatureHeader || !webhookSecret) return false;
  const parts = String(signatureHeader).split(',').reduce((acc, part) => {
    const [key, value] = part.split('=');
    if (key && value) acc[key.trim()] = value.trim();
    return acc;
  }, {});
  if (!parts.t || !parts.v1) return false;

  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
    return false;
  }

  const payload = `${parts.t}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(payload).digest('hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  const actualBuf = Buffer.from(parts.v1, 'hex');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function createBillingController({
  database,
  stripeSecretKey = null,
  stripeWebhookSecret = null,
  stripePriceIds = {},
  appBaseUrl = 'http://localhost:5500',
}) {
  const normalizedBaseUrl = String(appBaseUrl || 'http://localhost:5500').replace(/\/+$/, '');

  function isBillingConfigured() {
    return Boolean(stripeSecretKey);
  }

  async function listPlans(req, res) {
    const dbRole = toDatabaseRole(req.user.role);
    if (!['job_seeker', 'employer'].includes(dbRole)) {
      throw createHttpError(403, 'Plans are available for students and employers only');
    }
    const userId = Number(req.user.sub);
    const [plansResult, subResult, activeJobsResult] = await Promise.all([
      database.query(
        `SELECT code, name, price_cents, active_job_limit, features
         FROM subscription_plans
         WHERE role = $1
         ORDER BY price_cents ASC`,
        [dbRole],
      ),
      database.query(
        `SELECT plan_code, status, current_period_end
         FROM user_subscriptions
         WHERE user_id = $1`,
        [userId],
      ),
      dbRole === 'employer'
        ? database.query(
          `SELECT COUNT(*)::INTEGER AS count
           FROM jobs
           WHERE employer_id = $1
             AND deleted_at IS NULL
             AND status IN ('open', 'active')`,
          [userId],
        )
        : Promise.resolve({ rows: [{ count: 0 }] }),
    ]);

    const defaultPlan = dbRole === 'employer' ? 'basic' : 'free';
    const currentSubscription = subResult.rows[0] && subResult.rows[0].status === 'active'
      ? subResult.rows[0]
      : { plan_code: defaultPlan, status: 'active', current_period_end: null };

    return res.status(200).json({
      billingEnabled: isBillingConfigured(),
      currentPlan: currentSubscription.plan_code,
      subscriptionStatus: currentSubscription.status,
      currentPeriodEnd: currentSubscription.current_period_end,
      activeJobsCount: activeJobsResult.rows[0]?.count || 0,
      plans: plansResult.rows.map((plan) => ({
        ...plan,
        checkoutAvailable: Boolean(
          isBillingConfigured() && plan.price_cents > 0 && stripePriceIds[plan.code]
        ),
      })),
    });
  }

  async function createCheckoutSession(req, res) {
    if (!isBillingConfigured()) {
      throw createHttpError(503, 'Subscription billing is not configured. Set STRIPE_SECRET_KEY and price IDs.');
    }
    const planCode = typeof req.body?.plan_code === 'string' ? req.body.plan_code.trim().toLowerCase() : '';
    const dbRole = toDatabaseRole(req.user.role);
    const planResult = await database.query(
      `SELECT code, name, price_cents
       FROM subscription_plans
       WHERE code = $1 AND role = $2`,
      [planCode, dbRole],
    );
    const plan = planResult.rows[0];
    if (!plan || plan.price_cents <= 0) {
      throw createHttpError(400, 'Select a valid paid plan for your account type');
    }
    const priceId = stripePriceIds[plan.code];
    if (!priceId) {
      throw createHttpError(503, `Stripe price ID is not configured for plan "${plan.code}"`);
    }

    const params = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      success_url: `${normalizedBaseUrl}/pages/plans.html?checkout=success`,
      cancel_url: `${normalizedBaseUrl}/pages/plans.html?checkout=cancelled`,
      client_reference_id: String(req.user.sub),
      'metadata[user_id]': String(req.user.sub),
      'metadata[plan_code]': plan.code,
    });

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeSecretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });
    const session = await response.json().catch(() => ({}));
    if (!response.ok || !session.url) {
      throw createHttpError(502, 'Could not start checkout session with Stripe');
    }
    return res.status(200).json({ success: true, checkoutUrl: session.url });
  }

  async function handleWebhook(req, res) {
    if (!stripeWebhookSecret) {
      throw createHttpError(503, 'Stripe webhook secret is not configured');
    }
    const signature = req.get('stripe-signature');
    if (!verifyStripeSignature(req.body, signature, stripeWebhookSecret)) {
      throw createHttpError(400, 'Invalid Stripe webhook signature');
    }

    let event;
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw createHttpError(400, 'Invalid webhook payload');
    }

    if (event.type === 'checkout.session.completed') {
      const obj = event.data?.object || {};
      const userId = Number(obj.metadata?.user_id || obj.client_reference_id);
      const planCode = typeof obj.metadata?.plan_code === 'string' ? obj.metadata.plan_code : '';
      if (Number.isSafeInteger(userId) && userId > 0 && planCode) {
        await database.query(
          `INSERT INTO user_subscriptions
            (user_id, plan_code, status, provider, provider_customer_id, provider_subscription_id, updated_at)
           VALUES ($1, $2, 'active', 'stripe', $3, $4, CURRENT_TIMESTAMP)
           ON CONFLICT (user_id) DO UPDATE
           SET plan_code = EXCLUDED.plan_code,
               status = 'active',
               provider = 'stripe',
               provider_customer_id = EXCLUDED.provider_customer_id,
               provider_subscription_id = EXCLUDED.provider_subscription_id,
               updated_at = CURRENT_TIMESTAMP`,
          [userId, planCode, obj.customer || null, obj.subscription || null],
        );
      }
    } else if (event.type === 'customer.subscription.deleted') {
      const subscriptionId = event.data?.object?.id;
      if (subscriptionId) {
        await database.query(
          `UPDATE user_subscriptions
           SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
           WHERE provider = 'stripe' AND provider_subscription_id = $1`,
          [subscriptionId],
        );
      }
    }

    return res.status(200).json({ received: true });
  }

  return { listPlans, createCheckoutSession, handleWebhook };
}

module.exports = { createBillingController, verifyStripeSignature };
