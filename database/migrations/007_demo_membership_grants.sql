BEGIN;

ALTER TABLE user_subscriptions
    ADD COLUMN activation_source VARCHAR(30) NOT NULL DEFAULT 'legacy',
    ADD COLUMN granted_by INTEGER REFERENCES users(id) ON DELETE RESTRICT;

UPDATE user_subscriptions
SET activation_source = 'payment'
WHERE provider IS NOT NULL;

ALTER TABLE user_subscriptions
    ADD CONSTRAINT user_subscriptions_activation_source_check
        CHECK (activation_source IN ('legacy', 'payment', 'admin_demo_grant')),
    ADD CONSTRAINT user_subscriptions_grant_actor_check
        CHECK (
            (activation_source = 'admin_demo_grant' AND granted_by IS NOT NULL)
            OR (activation_source <> 'admin_demo_grant' AND granted_by IS NULL)
        );

CREATE TABLE subscription_admin_events (
    id BIGSERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    admin_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    action VARCHAR(10) NOT NULL CHECK (action IN ('grant', 'revoke')),
    plan_code VARCHAR(30) NOT NULL REFERENCES subscription_plans(code),
    activation_source VARCHAR(30) NOT NULL
        CHECK (activation_source = 'admin_demo_grant'),
    period_start TIMESTAMPTZ NOT NULL,
    period_end TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX subscription_admin_events_user_created_idx
    ON subscription_admin_events (user_id, created_at DESC, id DESC);

COMMIT;
