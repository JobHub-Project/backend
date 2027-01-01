BEGIN;

CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    job_id INTEGER
        REFERENCES jobs(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    company VARCHAR(150) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
    ON notifications (user_id, created_at DESC, id DESC);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS profile_photo_mime_type VARCHAR(127),
    ADD COLUMN IF NOT EXISTS profile_photo_data BYTEA;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_profile_photo_pair_check'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users
            ADD CONSTRAINT users_profile_photo_pair_check CHECK (
                (profile_photo_mime_type IS NULL AND profile_photo_data IS NULL) OR
                (profile_photo_mime_type IS NOT NULL AND profile_photo_data IS NOT NULL)
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_profile_photo_size_check'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users
            ADD CONSTRAINT users_profile_photo_size_check CHECK (
                profile_photo_data IS NULL OR octet_length(profile_photo_data) <= 5242880
            );
    END IF;
END
$$;

COMMIT;
