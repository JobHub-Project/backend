BEGIN;

CREATE TABLE IF NOT EXISTS student_profiles (
    user_id INTEGER PRIMARY KEY
        REFERENCES users(id) ON DELETE CASCADE,
    phone VARCHAR(50) NOT NULL,
    education_level VARCHAR(100) NOT NULL,
    school VARCHAR(200) NOT NULL,
    major VARCHAR(200) NOT NULL,
    terms_accepted_at TIMESTAMPTZ NOT NULL,
    privacy_accepted_at TIMESTAMPTZ NOT NULL,
    cv_file_name VARCHAR(255),
    cv_mime_type VARCHAR(127),
    cv_data BYTEA,
    CHECK (
        (cv_file_name IS NULL AND cv_mime_type IS NULL AND cv_data IS NULL) OR
        (cv_file_name IS NOT NULL AND cv_mime_type IS NOT NULL AND cv_data IS NOT NULL)
    ),
    CHECK (cv_data IS NULL OR octet_length(cv_data) <= 5242880)
);

CREATE TABLE IF NOT EXISTS employer_profiles (
    user_id INTEGER PRIMARY KEY
        REFERENCES users(id) ON DELETE CASCADE,
    contact_phone VARCHAR(50) NOT NULL,
    company_name VARCHAR(150) NOT NULL,
    website VARCHAR(255),
    industry VARCHAR(150) NOT NULL,
    company_location VARCHAR(255) NOT NULL,
    description VARCHAR(5000) NOT NULL,
    terms_accepted_at TIMESTAMPTZ NOT NULL,
    privacy_accepted_at TIMESTAMPTZ NOT NULL,
    logo_file_name VARCHAR(255),
    logo_mime_type VARCHAR(127),
    logo_data BYTEA,
    CHECK (
        (logo_file_name IS NULL AND logo_mime_type IS NULL AND logo_data IS NULL) OR
        (logo_file_name IS NOT NULL AND logo_mime_type IS NOT NULL AND logo_data IS NOT NULL)
    ),
    CHECK (logo_data IS NULL OR octet_length(logo_data) <= 5242880)
);

COMMIT;

BEGIN;

CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti UUID PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS revoked_tokens_expires_at_idx
    ON revoked_tokens (expires_at);

COMMIT;
