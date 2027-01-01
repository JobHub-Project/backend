BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS email_action_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    purpose VARCHAR(30) NOT NULL
        CHECK (purpose IN ('password_reset', 'email_verify')),
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS email_action_tokens_user_purpose_idx
    ON email_action_tokens (user_id, purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_plans (
    code VARCHAR(30) PRIMARY KEY,
    role VARCHAR(20) NOT NULL CHECK (role IN ('job_seeker', 'employer')),
    name VARCHAR(80) NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    active_job_limit INTEGER CHECK (active_job_limit IS NULL OR active_job_limit >= 0),
    features JSONB NOT NULL DEFAULT '[]'::jsonb
);

INSERT INTO subscription_plans (code, role, name, price_cents, active_job_limit, features)
VALUES
    ('free', 'job_seeker', 'Free', 0, NULL, '["Search and view jobs","Apply for jobs","Save jobs","Basic application tracking"]'::jsonb),
    ('premium', 'job_seeker', 'Premium', 299, NULL, '["Detailed Career Readiness Score","Skill Gap Detector","Learning recommendations","Advanced interview practice"]'::jsonb),
    ('basic', 'employer', 'Basic', 0, 2, '["Company profile","Up to 2 active jobs","View applicants"]'::jsonb),
    ('business', 'employer', 'Business', 1199, 10, '["Up to 10 active jobs","Smart Candidate Matching","Advanced applicant management","Interview scheduling"]'::jsonb)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS user_subscriptions (
    user_id INTEGER PRIMARY KEY
        REFERENCES users(id) ON DELETE CASCADE,
    plan_code VARCHAR(30) NOT NULL
        REFERENCES subscription_plans(code),
    status VARCHAR(30) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'past_due', 'cancelled')),
    provider VARCHAR(30),
    provider_customer_id VARCHAR(120),
    provider_subscription_id VARCHAR(120),
    current_period_end TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMIT;
