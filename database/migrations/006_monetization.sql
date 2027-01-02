BEGIN;

ALTER TABLE subscription_plans
    ADD COLUMN IF NOT EXISTS billing_interval VARCHAR(10),
    ADD COLUMN IF NOT EXISTS saved_job_limit INTEGER;

ALTER TABLE subscription_plans
    ADD CONSTRAINT subscription_plans_billing_interval_check
        CHECK (billing_interval IS NULL OR billing_interval IN ('monthly', 'yearly')),
    ADD CONSTRAINT subscription_plans_saved_job_limit_check
        CHECK (saved_job_limit IS NULL OR saved_job_limit >= 0);

UPDATE subscription_plans
SET name = 'Pro',
    price_cents = 299,
    billing_interval = 'monthly',
    saved_job_limit = NULL,
    features = '["Skill-based job recommendations","Profile-skill matching","Unlimited saved jobs","Pro badge on your profile"]'::jsonb
WHERE code = 'premium' AND role = 'job_seeker';

UPDATE subscription_plans
SET saved_job_limit = 20,
    features = '["Search and view jobs","Apply for jobs","Save up to 20 jobs","Basic student profile","Basic career tools"]'::jsonb
WHERE code = 'free' AND role = 'job_seeker';

INSERT INTO subscription_plans
    (code, role, name, price_cents, active_job_limit, features, billing_interval, saved_job_limit)
VALUES
    ('premium-yearly', 'job_seeker', 'Pro (Yearly)', 2499, NULL,
     '["Skill-based job recommendations","Profile-skill matching","Unlimited saved jobs","Pro badge on your profile"]'::jsonb,
     'yearly', NULL)
ON CONFLICT (code) DO UPDATE
SET role = EXCLUDED.role,
    name = EXCLUDED.name,
    price_cents = EXCLUDED.price_cents,
    features = EXCLUDED.features,
    billing_interval = EXCLUDED.billing_interval,
    saved_job_limit = EXCLUDED.saved_job_limit;

UPDATE subscription_plans
SET name = 'Free Employer',
    price_cents = 0,
    billing_interval = NULL,
    active_job_limit = 2,
    features = '["Company profile","Up to 2 active job posts","View applications"]'::jsonb
WHERE code = 'basic' AND role = 'employer';

UPDATE subscription_plans
SET name = 'Employer Premium',
    price_cents = 1999,
    billing_interval = 'monthly',
    active_job_limit = 10,
    features = '["Up to 10 active job posts","Recruitment analytics","Candidate skill filtering for applicants","Featured job promotions available as a paid add-on"]'::jsonb
WHERE code = 'business' AND role = 'employer';

ALTER TABLE user_subscriptions
    ADD COLUMN IF NOT EXISTS current_period_start TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

ALTER TABLE user_subscriptions
    DROP CONSTRAINT IF EXISTS user_subscriptions_status_check;
ALTER TABLE user_subscriptions
    ADD CONSTRAINT user_subscriptions_status_check
        CHECK (status IN ('active', 'past_due', 'cancelled', 'expired'));

CREATE INDEX IF NOT EXISTS user_subscriptions_provider_subscription_idx
    ON user_subscriptions (provider, provider_subscription_id)
    WHERE provider_subscription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payments (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    payment_type VARCHAR(20) NOT NULL CHECK (payment_type IN ('subscription', 'promotion')),
    subscription_plan_code VARCHAR(30) REFERENCES subscription_plans(code),
    job_id INTEGER REFERENCES jobs(id) ON DELETE RESTRICT,
    promotion_days INTEGER CHECK (promotion_days IS NULL OR promotion_days IN (7, 30)),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    currency CHAR(3) NOT NULL DEFAULT 'USD',
    provider VARCHAR(30) NOT NULL,
    provider_session_id VARCHAR(150) UNIQUE,
    provider_transaction_id VARCHAR(150) UNIQUE,
    provider_subscription_id VARCHAR(150),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled', 'refunded')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    paid_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT payments_item_check CHECK (
        (payment_type = 'subscription' AND subscription_plan_code IS NOT NULL AND job_id IS NULL AND promotion_days IS NULL)
        OR
        (payment_type = 'promotion' AND subscription_plan_code IS NULL AND job_id IS NOT NULL AND promotion_days IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS payments_user_created_idx
    ON payments (user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS payments_status_created_idx
    ON payments (status, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_paid_created_idx
    ON payments (paid_at DESC) WHERE status = 'succeeded';

CREATE TABLE IF NOT EXISTS job_promotion_prices (
    duration_days INTEGER PRIMARY KEY CHECK (duration_days IN (7, 30)),
    price_cents INTEGER NOT NULL CHECK (price_cents > 0),
    currency CHAR(3) NOT NULL DEFAULT 'USD',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO job_promotion_prices (duration_days, price_cents, currency)
VALUES (7, 500, 'USD'), (30, 1500, 'USD')
ON CONFLICT (duration_days) DO UPDATE
SET price_cents = EXCLUDED.price_cents,
    currency = EXCLUDED.currency,
    is_active = TRUE,
    updated_at = CURRENT_TIMESTAMP;

CREATE TABLE IF NOT EXISTS billing_webhook_events (
    provider VARCHAR(30) NOT NULL,
    event_id VARCHAR(150) NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (provider, event_id)
);

CREATE TABLE IF NOT EXISTS job_promotions (
    id BIGSERIAL PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
    employer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    payment_id BIGINT NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
    duration_days INTEGER NOT NULL CHECK (duration_days IN (7, 30)),
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'active', 'expired', 'cancelled')),
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT job_promotions_dates_check CHECK (
        (status = 'pending' AND starts_at IS NULL AND ends_at IS NULL)
        OR (status IN ('active', 'expired') AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at)
        OR status = 'cancelled'
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS job_promotions_one_current_per_job_idx
    ON job_promotions (job_id)
    WHERE status IN ('pending', 'active');
CREATE INDEX IF NOT EXISTS job_promotions_employer_idx
    ON job_promotions (employer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS job_promotions_active_expiry_idx
    ON job_promotions (ends_at)
    WHERE status = 'active';

COMMIT;
