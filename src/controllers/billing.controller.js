const crypto = require('node:crypto');
const { createHttpError } = require('../errors/http-error');
const { toDatabaseRole } = require('../auth/roles');
const { id } = require('../utils/api-validation');

function verifyStripeSignature(rawBody, signatureHeader, webhookSecret) {
  if (!rawBody || !signatureHeader || !webhookSecret) return false;
  const signatures = [];
  let timestamp;
  for (const part of String(signatureHeader).split(',')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1') signatures.push(value);
  }
  if (!timestamp || !signatures.length) return false;

  const timestampNumber = Number(timestamp);
  if (!Number.isSafeInteger(timestampNumber) ||
      Math.abs(Math.floor(Date.now() / 1000) - timestampNumber) > 300) {
    return false;
  }

  const payload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expected = crypto.createHmac('sha256', webhookSecret).update(payload).digest();
  return signatures.some((signature) => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const actual = Buffer.from(signature, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(expected, actual);
  });
}

function createBillingController({
  database,
  stripeSecretKey = null,
  stripeWebhookSecret = null,
  appBaseUrl = 'http://localhost:5500',
}) {
  const normalizedBaseUrl = String(appBaseUrl || 'http://localhost:5500').replace(/\/+$/, '');
  const frontendPage = (name) => `${normalizedBaseUrl}/pages/${name}`;

  function isBillingConfigured() {
    return Boolean(stripeSecretKey && stripeWebhookSecret);
  }

  function billingMode() {
    if (!isBillingConfigured()) return 'disabled';
    return stripeSecretKey.startsWith('sk_test_') ? 'sandbox' : 'live';
  }

  async function listPlans(req, res) {
    const dbRole = toDatabaseRole(req.user.role);
    if (!['job_seeker', 'employer'].includes(dbRole)) {
      throw createHttpError(403, 'Plans are available for students and employers only');
    }
    const userId = Number(req.user.sub);
    await database.query(
      `UPDATE user_subscriptions
       SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND status = 'active'
         AND current_period_end IS NOT NULL AND current_period_end <= CURRENT_TIMESTAMP`,
      [userId],
    );
    const [plansResult, subResult, activeJobsResult] = await Promise.all([
      database.query(
        `SELECT code, name, price_cents, active_job_limit, saved_job_limit,
                billing_interval, features
         FROM subscription_plans
         WHERE role = $1
         ORDER BY price_cents ASC, code ASC`,
        [dbRole],
      ),
      database.query(
        `SELECT us.plan_code, us.status, us.provider,
                us.provider_subscription_id IS NOT NULL AS has_provider_subscription,
                us.current_period_start,
                us.current_period_end, us.cancel_at_period_end, sp.price_cents
         FROM user_subscriptions us
         JOIN subscription_plans sp ON sp.code = us.plan_code
         WHERE us.user_id = $1`,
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
    const storedSubscription = subResult.rows[0];
    const subscriptionIsCurrent = ['active', 'past_due'].includes(storedSubscription?.status);
    const currentSubscription = subscriptionIsCurrent
      ? storedSubscription
      : {
        plan_code: defaultPlan,
        status: storedSubscription?.status || 'active',
        current_period_start: storedSubscription?.current_period_start || null,
        current_period_end: storedSubscription?.current_period_end || null,
        cancel_at_period_end: false,
        price_cents: 0,
      };

    return res.status(200).json({
      billingEnabled: isBillingConfigured(),
      billingMode: billingMode(),
      currentPlan: currentSubscription.plan_code,
      subscriptionStatus: currentSubscription.status,
      currentPeriodStart: currentSubscription.current_period_start,
      currentPeriodEnd: currentSubscription.current_period_end,
      cancelAtPeriodEnd: currentSubscription.cancel_at_period_end,
      canCancelSubscription: Boolean(
        currentSubscription.price_cents > 0 &&
        ['active', 'past_due'].includes(currentSubscription.status) &&
        currentSubscription.provider === 'stripe' &&
        currentSubscription.has_provider_subscription &&
        !currentSubscription.cancel_at_period_end
      ),
      activeJobsCount: activeJobsResult.rows[0]?.count || 0,
      plans: plansResult.rows.map((plan) => ({
        ...plan,
        checkoutAvailable: Boolean(isBillingConfigured() && plan.price_cents > 0),
      })),
    });
  }

  async function getMySubscription(req, res) {
    const dbRole = toDatabaseRole(req.user.role);
    const userId = Number(req.user.sub);
    await database.query(
      `UPDATE user_subscriptions
       SET status = 'expired', updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND status = 'active'
         AND current_period_end IS NOT NULL AND current_period_end <= CURRENT_TIMESTAMP`,
      [userId],
    );
    const result = await database.query(
      `SELECT us.plan_code, us.status, us.provider, us.activation_source,
              us.current_period_start,
              us.current_period_end, us.cancel_at_period_end, sp.name AS plan_name,
              sp.price_cents, sp.billing_interval, sp.features
       FROM user_subscriptions us
       JOIN subscription_plans sp ON sp.code = us.plan_code
       WHERE us.user_id = $1`,
      [userId],
    );
    const subscription = result.rows[0] || {
      plan_code: dbRole === 'employer' ? 'basic' : 'free',
      status: 'active',
      current_period_start: null,
      current_period_end: null,
      cancel_at_period_end: false,
      plan_name: dbRole === 'employer' ? 'Free Employer' : 'Free',
      price_cents: 0,
      billing_interval: null,
      features: [],
    };
    return res.status(200).json({
      subscription,
      billingEnabled: isBillingConfigured(),
      billingMode: billingMode(),
    });
  }

  async function insertSubscriptionPayment(req, planCode, dbRole) {
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const userResult = await client.query(
        `SELECT id, role, status FROM users WHERE id = $1 FOR UPDATE`,
        [Number(req.user.sub)],
      );
      const user = userResult.rows[0];
      if (!user || user.status !== 'active' || user.role !== dbRole) {
        throw createHttpError(403, 'Your account is not eligible to purchase this plan');
      }
      const planResult = await client.query(
        `SELECT code, name, price_cents, billing_interval
         FROM subscription_plans
         WHERE code = $1 AND role = $2 AND price_cents > 0
           AND billing_interval IN ('monthly', 'yearly')
         FOR SHARE`,
        [planCode, dbRole],
      );
      const plan = planResult.rows[0];
      if (!plan) throw createHttpError(400, 'Select a valid paid plan for your account type');
      await client.query(
        `UPDATE user_subscriptions
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND status = 'active'
           AND current_period_end IS NOT NULL AND current_period_end <= CURRENT_TIMESTAMP`,
        [Number(req.user.sub)],
      );
      const activeResult = await client.query(
        `SELECT us.plan_code
         FROM user_subscriptions us
         WHERE us.user_id = $1 AND us.status IN ('active', 'past_due')
           AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
           AND us.plan_code NOT IN ('basic', 'free')`,
        [user.id],
      );
      if (activeResult.rows.length) {
        throw createHttpError(409, 'An active paid subscription is already linked to your account');
      }
      const pendingResult = await client.query(
        `SELECT id FROM payments
         WHERE user_id = $1 AND payment_type = 'subscription'
           AND status = 'pending'
           AND created_at > CURRENT_TIMESTAMP - INTERVAL '4 days'
         LIMIT 1`,
        [user.id],
      );
      if (pendingResult.rows.length) {
        throw createHttpError(409, 'A subscription checkout is already pending for your account');
      }
      const paymentResult = await client.query(
        `INSERT INTO payments
           (user_id, payment_type, subscription_plan_code, amount_cents, currency, provider)
         VALUES ($1, 'subscription', $2, $3, 'USD', 'stripe')
         RETURNING id, user_id, payment_type, subscription_plan_code, amount_cents, currency`,
        [user.id, plan.code, plan.price_cents],
      );
      await client.query('COMMIT');
      return {
        ...paymentResult.rows[0],
        plan_name: plan.name,
        billing_interval: plan.billing_interval,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function createStripeCheckout(payment, {
    title,
    interval = null,
    jobTitle = null,
    promotionDays = null,
  }) {
    const successUrl = `${frontendPage('payment-success.html')}?payment_id=${encodeURIComponent(payment.id)}`;
    const cancelUrl = `${frontendPage('payment-cancel.html')}?payment_id=${encodeURIComponent(payment.id)}`;
    const params = new URLSearchParams({
      mode: interval ? 'subscription' : 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': String(payment.currency || 'USD').toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(payment.amount_cents),
      'line_items[0][price_data][product_data][name]': title,
      success_url: successUrl,
      cancel_url: cancelUrl,
      expires_at: String(Math.floor(Date.now() / 1000) + 35 * 60),
      client_reference_id: String(payment.user_id),
      'metadata[payment_id]': String(payment.id),
      'metadata[user_id]': String(payment.user_id),
      'metadata[payment_type]': payment.payment_type,
    });
    if (interval) {
      params.set('line_items[0][price_data][recurring][interval]', interval === 'yearly' ? 'year' : 'month');
      params.set('subscription_data[metadata][payment_id]', String(payment.id));
      params.set('subscription_data[metadata][user_id]', String(payment.user_id));
      params.set('subscription_data[metadata][plan_code]', payment.subscription_plan_code);
      params.set('metadata[plan_code]', payment.subscription_plan_code);
    } else {
      params.set('metadata[job_id]', String(payment.job_id));
      params.set('metadata[promotion_days]', String(promotionDays));
      params.set('metadata[job_title]', jobTitle || '');
    }

    let response;
    try {
      response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeSecretKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Idempotency-Key': `jobhub-payment-${payment.id}`,
        },
        body: params.toString(),
      });
    } catch {
      await markPaymentFailed(payment.id);
      throw createHttpError(502, 'Could not connect to the configured payment provider');
    }
    const session = await response.json().catch(() => null);
    if (!response.ok || !session?.url || typeof session.id !== 'string') {
      await markPaymentFailed(payment.id);
      throw createHttpError(502, 'Could not start checkout with the configured payment provider');
    }
    await database.query(
      `UPDATE payments SET provider_session_id = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND status = 'pending'`,
      [session.id, payment.id],
    );
    return { success: true, checkoutUrl: session.url, paymentId: payment.id };
  }

  async function markPaymentFailed(paymentId) {
    await database.query(
      `UPDATE payments SET status = 'failed', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'`,
      [paymentId],
    );
    await database.query(
      `UPDATE job_promotions SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       WHERE payment_id = $1 AND status = 'pending'`,
      [paymentId],
    );
  }

  async function createCheckoutSession(req, res) {
    if (!isBillingConfigured()) {
      throw createHttpError(503, 'Subscription checkout is unavailable. Configure the server-side Stripe gateway first.');
    }
    const planCode = typeof req.body?.plan_code === 'string' ? req.body.plan_code.trim().toLowerCase() : '';
    if (!/^[a-z0-9-]{1,30}$/.test(planCode)) throw createHttpError(400, 'Select a valid plan');
    const dbRole = toDatabaseRole(req.user.role);
    if (!['job_seeker', 'employer'].includes(dbRole)) {
      throw createHttpError(403, 'Your account cannot purchase a subscription');
    }
    const payment = await insertSubscriptionPayment(req, planCode, dbRole);
    return res.status(200).json(await createStripeCheckout(payment, {
      title: `JobHub ${payment.plan_name}`,
      interval: payment.billing_interval,
    }));
  }

  async function createPromotionCheckout(req, res) {
    if (!isBillingConfigured()) {
      throw createHttpError(503, 'Job promotion checkout is unavailable. Configure the server-side payment gateway first.');
    }
    const jobId = id(req.params.id, 'Job ID');
    const durationDays = Number(req.body?.duration_days);
    if (![7, 30].includes(durationDays)) throw createHttpError(400, 'Promotion duration must be 7 or 30 days');
    const client = await database.connect();
    let payment;
    let job;
    try {
      await client.query('BEGIN');
      const jobResult = await client.query(
        `SELECT id, title, status FROM jobs
         WHERE id = $1 AND employer_id = $2 AND deleted_at IS NULL
         FOR UPDATE`,
        [jobId, Number(req.user.sub)],
      );
      job = jobResult.rows[0];
      if (!job) throw createHttpError(404, 'Job not found');
      if (!['open', 'active'].includes(job.status)) {
        throw createHttpError(400, 'Only a published job can be promoted');
      }
      const pricingResult = await client.query(
        `SELECT price_cents, currency
         FROM job_promotion_prices
         WHERE duration_days = $1 AND is_active = TRUE`,
        [durationDays],
      );
      const pricing = pricingResult.rows[0];
      if (!pricing) throw createHttpError(400, 'This job promotion duration is not currently available');
      const staleResult = await client.query(
        `UPDATE job_promotions
         SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1 AND status = 'pending'
           AND created_at <= CURRENT_TIMESTAMP - INTERVAL '4 days'
         RETURNING payment_id`,
        [jobId],
      );
      if (staleResult.rows.length) {
        await client.query(
          `UPDATE payments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($1::BIGINT[]) AND status = 'pending'`,
          [staleResult.rows.map((row) => row.payment_id)],
        );
      }
      await client.query(
        `UPDATE job_promotions
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE job_id = $1 AND status = 'active' AND ends_at <= CURRENT_TIMESTAMP`,
        [jobId],
      );
      const existingResult = await client.query(
        `SELECT id FROM job_promotions
         WHERE job_id = $1 AND status IN ('pending', 'active')
         LIMIT 1`,
        [jobId],
      );
      if (existingResult.rows.length) {
        throw createHttpError(409, 'This job already has an active or pending promotion');
      }
      const paymentResult = await client.query(
        `INSERT INTO payments
           (user_id, payment_type, job_id, promotion_days, amount_cents, currency, provider)
           VALUES ($1, 'promotion', $2, $3, $4, $5, 'stripe')
         RETURNING id, user_id, payment_type, job_id, promotion_days, amount_cents, currency`,
        [Number(req.user.sub), jobId, durationDays, pricing.price_cents, pricing.currency],
      );
      payment = paymentResult.rows[0];
      await client.query(
        `INSERT INTO job_promotions
           (job_id, employer_id, payment_id, duration_days, status)
         VALUES ($1, $2, $3, $4, 'pending')`,
        [jobId, Number(req.user.sub), payment.id, durationDays],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const result = await createStripeCheckout(payment, {
      title: `Promoted job: ${job.title} (${durationDays} days)`,
      jobTitle: job.title,
      promotionDays: durationDays,
    });
    return res.status(200).json(result);
  }

  async function cancelSubscription(req, res) {
    if (!isBillingConfigured()) {
      throw createHttpError(503, 'Subscription cancellation is unavailable because billing is not configured');
    }
    const dbRole = toDatabaseRole(req.user.role);
    if (!['job_seeker', 'employer'].includes(dbRole)) {
      throw createHttpError(403, 'Your account cannot manage a subscription');
    }
    const result = await database.query(
      `SELECT provider_subscription_id, provider, status, current_period_end, plan_code
       FROM user_subscriptions
       WHERE user_id = $1`,
      [Number(req.user.sub)],
    );
    const subscription = result.rows[0];
    if (!subscription || !['active', 'past_due'].includes(subscription.status) ||
        !subscription.provider_subscription_id) {
      throw createHttpError(409, 'There is no active paid subscription to cancel');
    }
    if (subscription.provider !== 'stripe') {
      throw createHttpError(409, 'This subscription must be cancelled with its payment provider');
    }
    const body = new URLSearchParams({ cancel_at_period_end: 'true' });
    let response;
    try {
      response = await fetch(
        `https://api.stripe.com/v1/subscriptions/${encodeURIComponent(subscription.provider_subscription_id)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeSecretKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
        },
      );
    } catch {
      throw createHttpError(502, 'Could not connect to the configured payment provider');
    }
    const providerSubscription = await response.json().catch(() => null);
    if (!response.ok || !providerSubscription) {
      throw createHttpError(502, 'The payment provider could not cancel this subscription');
    }
    const updated = await database.query(
      `UPDATE user_subscriptions
       SET cancel_at_period_end = TRUE,
           current_period_end = COALESCE(to_timestamp($1), current_period_end),
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $2 AND provider_subscription_id = $3
       RETURNING plan_code, status, current_period_end, cancel_at_period_end`,
      [providerSubscription.current_period_end || null, Number(req.user.sub), subscription.provider_subscription_id],
    );
    return res.status(200).json({ success: true, subscription: updated.rows[0] });
  }

  async function listPaymentHistory(req, res) {
    const limitValue = Number(req.query.limit || 20);
    const pageValue = Number(req.query.page || 1);
    if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 100 ||
        !Number.isInteger(pageValue) || pageValue < 1) {
      throw createHttpError(400, 'Page must be positive and limit must be between 1 and 100');
    }
    const result = await database.query(
      `SELECT p.id, p.payment_type, p.subscription_plan_code, sp.name AS plan_name,
              p.job_id, j.title AS job_title, p.promotion_days, p.amount_cents,
              p.currency, p.status, p.created_at, p.paid_at
       FROM payments p
       LEFT JOIN subscription_plans sp ON sp.code = p.subscription_plan_code
       LEFT JOIN jobs j ON j.id = p.job_id
       WHERE p.user_id = $1
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $2 OFFSET $3`,
      [Number(req.user.sub), limitValue, (pageValue - 1) * limitValue],
    );
    return res.status(200).json({ payments: result.rows, page: pageValue, limit: limitValue });
  }

  async function getPayment(req, res) {
    const paymentId = id(req.params.id, 'Payment ID');
    const result = await database.query(
      `SELECT id, payment_type, subscription_plan_code, job_id, promotion_days,
              amount_cents, currency, status, created_at, paid_at
       FROM payments WHERE id = $1 AND user_id = $2`,
      [paymentId, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Payment not found');
    return res.status(200).json({ payment: result.rows[0] });
  }

  async function fulfillCheckout(client, session) {
    const paymentId = Number(session?.metadata?.payment_id);
    if (!Number.isSafeInteger(paymentId) || paymentId <= 0) return;
    const paymentResult = await client.query(
      `SELECT id, user_id, payment_type, subscription_plan_code, job_id,
              promotion_days, amount_cents, currency, status
       FROM payments WHERE id = $1 AND provider = 'stripe' FOR UPDATE`,
      [paymentId],
    );
    const payment = paymentResult.rows[0];
    if (!payment || payment.status !== 'pending' || session.payment_status !== 'paid') return;
    if (session.metadata?.payment_type !== payment.payment_type ||
        Number(session.metadata?.user_id) !== Number(payment.user_id) ||
        (payment.payment_type === 'subscription' &&
          (session.mode !== 'subscription' || !session.subscription)) ||
        (payment.payment_type === 'promotion' && session.mode !== 'payment')) {
      await client.query(
        `UPDATE payments SET status = 'failed', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'pending'`,
        [payment.id],
      );
      await client.query(
        `UPDATE job_promotions SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE payment_id = $1 AND status = 'pending'`,
        [payment.id],
      );
      return;
    }

    const amountMatches = Number(session.amount_total) === Number(payment.amount_cents);
    const currencyMatches = String(session.currency || '').toUpperCase() === payment.currency;
    if (!amountMatches || !currencyMatches) {
      await client.query(
        `UPDATE payments SET status = 'failed', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'pending'`,
        [payment.id],
      );
      await client.query(
        `UPDATE job_promotions SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE payment_id = $1 AND status = 'pending'`,
        [payment.id],
      );
      return;
    }

    const transactionId = session.invoice || session.payment_intent || session.id;
    const completed = await client.query(
      `UPDATE payments
       SET status = 'succeeded', provider_transaction_id = $1,
           provider_subscription_id = $2,
           paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $3 AND status = 'pending'
       RETURNING id`,
      [transactionId, session.subscription || null, payment.id],
    );
    if (!completed.rows.length) return;

    if (payment.payment_type === 'subscription') {
      const planResult = await client.query(
        `SELECT sp.billing_interval, sp.role, u.role AS user_role, u.status AS user_status
         FROM subscription_plans sp
         JOIN users u ON u.id = $2
         WHERE sp.code = $1`,
        [payment.subscription_plan_code, payment.user_id],
      );
      const plan = planResult.rows[0];
      if (!plan || plan.role !== plan.user_role || plan.user_status !== 'active') return;
      await client.query(
        `INSERT INTO user_subscriptions
           (user_id, plan_code, status, provider, provider_customer_id,
            provider_subscription_id, current_period_start, current_period_end,
              cancel_at_period_end, cancelled_at, activation_source, granted_by, updated_at)
         VALUES ($1, $2, 'active', 'stripe', $3, $4, CURRENT_TIMESTAMP,
             CURRENT_TIMESTAMP + CASE WHEN $5 = 'yearly' THEN INTERVAL '1 year' ELSE INTERVAL '1 month' END,
             FALSE, NULL, 'payment', NULL, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id) DO UPDATE
         SET plan_code = EXCLUDED.plan_code,
             status = 'active',
             provider = 'stripe',
             provider_customer_id = EXCLUDED.provider_customer_id,
             provider_subscription_id = EXCLUDED.provider_subscription_id,
             current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end,
             cancel_at_period_end = FALSE,
             cancelled_at = NULL,
             activation_source = 'payment',
             granted_by = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_subscriptions.status IN ('cancelled', 'expired')
            OR user_subscriptions.plan_code IN ('free', 'basic')
            OR (user_subscriptions.current_period_end IS NOT NULL
                AND user_subscriptions.current_period_end <= CURRENT_TIMESTAMP)`,
        [payment.user_id, payment.subscription_plan_code, session.customer || null, session.subscription, plan.billing_interval],
      );
    } else {
      await client.query(
        `UPDATE job_promotions
         SET status = 'active',
             starts_at = CURRENT_TIMESTAMP,
             ends_at = CURRENT_TIMESTAMP + make_interval(days => duration_days),
             updated_at = CURRENT_TIMESTAMP
         WHERE payment_id = $1 AND status = 'pending' AND employer_id = $2`,
        [payment.id, payment.user_id],
      );
    }
  }

  async function processWebhookEvent(client, event) {
    const object = event.data?.object || {};
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      await fulfillCheckout(client, object);
    } else if (event.type === 'checkout.session.expired' ||
               event.type === 'checkout.session.async_payment_failed') {
      const paymentId = Number(object.metadata?.payment_id);
      if (Number.isSafeInteger(paymentId) && paymentId > 0) {
        await client.query(
          `UPDATE payments SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND status = 'pending'`,
          [paymentId],
        );
        await client.query(
          `UPDATE job_promotions SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
           WHERE payment_id = $1 AND status = 'pending'`,
          [paymentId],
        );
      }
    } else if (event.type === 'customer.subscription.updated' ||
               event.type === 'customer.subscription.deleted') {
      const providerStatus = object.status === 'active' ? 'active'
        : object.status === 'past_due' || object.status === 'unpaid' ? 'past_due'
          : 'cancelled';
      await client.query(
        `UPDATE user_subscriptions
         SET status = $1,
             cancel_at_period_end = COALESCE($2, FALSE),
             current_period_end = COALESCE(to_timestamp($3), current_period_end),
             cancelled_at = CASE WHEN $1 = 'cancelled' THEN CURRENT_TIMESTAMP ELSE NULL END,
             updated_at = CURRENT_TIMESTAMP
         WHERE provider = 'stripe' AND provider_subscription_id = $4`,
        [
          event.type === 'customer.subscription.deleted' ? 'cancelled' : providerStatus,
          object.cancel_at_period_end,
          object.current_period_end || null,
          object.id,
        ],
      );
    } else if (event.type === 'invoice.payment_failed') {
      const subscriptionId = object.subscription || object.parent?.subscription_details?.subscription;
      if (subscriptionId) {
        await client.query(
          `UPDATE user_subscriptions SET status = 'past_due', updated_at = CURRENT_TIMESTAMP
           WHERE provider = 'stripe' AND provider_subscription_id = $1
             AND status <> 'cancelled'`,
          [subscriptionId],
        );
      }
    } else if (event.type === 'invoice.paid') {
      await fulfillInvoice(client, object);
    }
  }

  async function fulfillInvoice(client, invoice) {
    const subscriptionId = invoice.subscription || invoice.parent?.subscription_details?.subscription;
    if (!subscriptionId || !invoice.id || Number(invoice.amount_paid) <= 0) return;
    const subscriptionResult = await client.query(
      `SELECT us.user_id, us.plan_code
       FROM user_subscriptions us
       WHERE us.provider = 'stripe' AND us.provider_subscription_id = $1
       FOR UPDATE`,
      [subscriptionId],
    );
    const subscription = subscriptionResult.rows[0];
    if (!subscription) return;

    const metadataPaymentId = Number(
      invoice.subscription_details?.metadata?.payment_id ||
      invoice.parent?.subscription_details?.metadata?.payment_id,
    );
    if (Number.isSafeInteger(metadataPaymentId) && metadataPaymentId > 0) {
      const original = await client.query(
        `SELECT id, status FROM payments WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [metadataPaymentId, subscription.user_id],
      );
      if (original.rows[0]?.status === 'pending') {
        await client.query(
          `UPDATE payments
           SET status = 'succeeded', provider_transaction_id = $1,
               paid_at = COALESCE(to_timestamp($2), CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $3 AND status = 'pending'`,
          [invoice.id, invoice.status_transitions?.paid_at || null, metadataPaymentId],
        );
      } else if (original.rows[0]?.status === 'succeeded' && invoice.billing_reason === 'subscription_create') {
        await client.query(
          `UPDATE payments SET provider_transaction_id = $1,
             paid_at = COALESCE(to_timestamp($2), paid_at),
             updated_at = CURRENT_TIMESTAMP
           WHERE id = $3 AND status = 'succeeded'`,
          [invoice.id, invoice.status_transitions?.paid_at || null, metadataPaymentId],
        );
      }
    }

    await client.query(
      `INSERT INTO payments
         (user_id, payment_type, subscription_plan_code, amount_cents, currency,
          provider, provider_transaction_id, status, paid_at)
       SELECT $1, 'subscription', $2, $3, $4, 'stripe', $5, 'succeeded',
              COALESCE(to_timestamp($6), CURRENT_TIMESTAMP)
       WHERE NOT EXISTS (
         SELECT 1 FROM payments
         WHERE provider = 'stripe' AND provider_transaction_id = $5
       )
       ON CONFLICT (provider_transaction_id) DO NOTHING`,
      [
        subscription.user_id,
        subscription.plan_code,
        Number(invoice.amount_paid),
        String(invoice.currency || 'usd').toUpperCase(),
        invoice.id,
        invoice.status_transitions?.paid_at || null,
      ],
    );
    const periodEnd = invoice.lines?.data?.[0]?.period?.end;
    await client.query(
      `UPDATE user_subscriptions
       SET status = 'active',
           current_period_start = COALESCE(to_timestamp($1), current_period_start),
           current_period_end = COALESCE(to_timestamp($2), current_period_end),
           updated_at = CURRENT_TIMESTAMP
       WHERE provider = 'stripe' AND provider_subscription_id = $3
         AND status <> 'cancelled'`,
      [invoice.period_start || null, periodEnd || null, subscriptionId],
    );
  }

  async function handleWebhook(req, res) {
    if (!stripeWebhookSecret) throw createHttpError(503, 'Stripe webhook secret is not configured');
    if (!verifyStripeSignature(req.body, req.get('stripe-signature'), stripeWebhookSecret)) {
      throw createHttpError(400, 'Invalid Stripe webhook signature');
    }
    let event;
    try {
      event = JSON.parse(req.body.toString('utf8'));
    } catch {
      throw createHttpError(400, 'Invalid webhook payload');
    }
    if (typeof event.id !== 'string' || !event.id || typeof event.type !== 'string') {
      throw createHttpError(400, 'Invalid webhook event');
    }

    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const recorded = await client.query(
        `INSERT INTO billing_webhook_events (provider, event_id)
         VALUES ('stripe', $1)
         ON CONFLICT (provider, event_id) DO NOTHING
         RETURNING event_id`,
        [event.id],
      );
      if (recorded.rows.length) await processWebhookEvent(client, event);
      await client.query('COMMIT');
      return res.status(200).json({ received: true, duplicate: !recorded.rows.length });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    listPlans,
    getMySubscription,
    createCheckoutSession,
    createPromotionCheckout,
    cancelSubscription,
    listPaymentHistory,
    getPayment,
    handleWebhook,
  };
}

module.exports = { createBillingController, verifyStripeSignature };
