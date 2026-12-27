BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'active';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'users_status_check'
          AND conrelid = 'users'::regclass
    ) THEN
        ALTER TABLE users
            ADD CONSTRAINT users_status_check CHECK (status IN ('active', 'inactive'));
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS users_role_status_idx ON users (role, status);

CREATE TABLE IF NOT EXISTS companies (
    id SERIAL PRIMARY KEY,
    owner_user_id INTEGER NOT NULL UNIQUE
        REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(150) NOT NULL,
    khmer_name VARCHAR(150),
    description VARCHAR(5000) NOT NULL DEFAULT '',
    website VARCHAR(255),
    industry VARCHAR(150) NOT NULL DEFAULT '',
    location VARCHAR(255) NOT NULL DEFAULT '',
    phone VARCHAR(50) NOT NULL DEFAULT '',
    verification_status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (verification_status IN ('pending', 'verified', 'rejected')),
    verification_reason TEXT,
    verified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE companies ADD COLUMN IF NOT EXISTS khmer_name VARCHAR(150);

ALTER TABLE student_profiles
    ALTER COLUMN terms_accepted_at DROP NOT NULL,
    ALTER COLUMN privacy_accepted_at DROP NOT NULL;
ALTER TABLE employer_profiles
    ALTER COLUMN terms_accepted_at DROP NOT NULL,
    ALTER COLUMN privacy_accepted_at DROP NOT NULL;

CREATE INDEX IF NOT EXISTS companies_name_lower_idx ON companies (LOWER(name));
CREATE INDEX IF NOT EXISTS companies_verification_status_idx ON companies (verification_status);

INSERT INTO companies (owner_user_id, name, description, website, industry, location, phone)
SELECT u.id, COALESCE(NULLIF(u.company_name, ''), NULLIF(ep.company_name, '')),
       COALESCE(ep.description, ''), ep.website,
       COALESCE(ep.industry, ''), COALESCE(ep.company_location, ''),
       COALESCE(ep.contact_phone, '')
FROM users u
LEFT JOIN employer_profiles ep ON ep.user_id = u.id
WHERE u.role = 'employer'
  AND COALESCE(NULLIF(u.company_name, ''), NULLIF(ep.company_name, '')) IS NOT NULL
ON CONFLICT (owner_user_id) DO NOTHING;

INSERT INTO companies (owner_user_id, name)
SELECT u.id, MIN(NULLIF(j.company_name, ''))
FROM users u
JOIN jobs j ON j.employer_id = u.id
WHERE u.role = 'employer'
  AND NOT EXISTS (SELECT 1 FROM companies c WHERE c.owner_user_id = u.id)
GROUP BY u.id
HAVING MIN(NULLIF(j.company_name, '')) IS NOT NULL
ON CONFLICT (owner_user_id) DO NOTHING;

INSERT INTO employer_profiles
    (user_id, contact_phone, company_name, website, industry, company_location, description)
SELECT c.owner_user_id, c.phone, c.name, c.website, c.industry, c.location, c.description
FROM companies c
ON CONFLICT (user_id) DO NOTHING;

UPDATE users u
SET company_name = c.name
FROM companies c
WHERE c.owner_user_id = u.id
  AND u.company_name IS NULL;

ALTER TABLE student_profiles
    ADD COLUMN IF NOT EXISTS location VARCHAR(255),
    ADD COLUMN IF NOT EXISTS bio TEXT,
    ADD COLUMN IF NOT EXISTS portfolio_url VARCHAR(255),
    ADD COLUMN IF NOT EXISTS cv_url VARCHAR(255),
    ADD COLUMN IF NOT EXISTS education TEXT,
    ADD COLUMN IF NOT EXISTS skills TEXT,
    ADD COLUMN IF NOT EXISTS experience TEXT,
    ADD COLUMN IF NOT EXISTS graduation_year INTEGER,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

INSERT INTO student_profiles (user_id, phone, education_level, school, major)
SELECT u.id, '', '', '', ''
FROM users u
WHERE u.role = 'job_seeker'
ON CONFLICT (user_id) DO NOTHING;

ALTER TABLE jobs
    ADD COLUMN IF NOT EXISTS company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS category VARCHAR(100),
    ADD COLUMN IF NOT EXISTS work_arrangement VARCHAR(50),
    ADD COLUMN IF NOT EXISTS experience_level VARCHAR(50),
    ADD COLUMN IF NOT EXISTS salary_note TEXT,
    ADD COLUMN IF NOT EXISTS responsibilities TEXT,
    ADD COLUMN IF NOT EXISTS requirements TEXT,
    ADD COLUMN IF NOT EXISTS required_skills TEXT,
    ADD COLUMN IF NOT EXISTS deadline DATE,
    ADD COLUMN IF NOT EXISTS salary_max_open_ended BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS salary_period VARCHAR(20) NOT NULL DEFAULT 'month',
    ADD COLUMN IF NOT EXISTS moderation_reason VARCHAR(4000),
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE jobs j
SET company_id = c.id
FROM companies c
WHERE j.company_id IS NULL
  AND j.employer_id = c.owner_user_id;

ALTER TABLE jobs ALTER COLUMN status SET DEFAULT 'draft';
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
ALTER TABLE jobs
    ADD CONSTRAINT jobs_status_check CHECK (status IN ('draft', 'open', 'closed', 'active'));

CREATE INDEX IF NOT EXISTS jobs_public_status_created_idx
    ON jobs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_employer_status_created_idx
    ON jobs (employer_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_company_idx ON jobs (company_id);

ALTER TABLE applications
    ADD COLUMN IF NOT EXISTS cv_url VARCHAR(255),
    ADD COLUMN IF NOT EXISTS interview_notes VARCHAR(4000),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE applications DROP CONSTRAINT IF EXISTS applications_status_check;
ALTER TABLE applications
    ADD CONSTRAINT applications_status_check
        CHECK (status IN ('pending', 'reviewing', 'reviewed', 'shortlisted', 'interview', 'accepted', 'hired', 'rejected', 'withdrawn'));

CREATE INDEX IF NOT EXISTS applications_applicant_created_idx
    ON applications (applicant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS applications_job_status_created_idx
    ON applications (job_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS saved_jobs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, job_id)
);

CREATE INDEX IF NOT EXISTS saved_jobs_user_saved_idx ON saved_jobs (user_id, saved_at DESC);

CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content VARCHAR(4000) NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 4000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS messages_application_created_idx
    ON messages (application_id, created_at, id);

CREATE TABLE IF NOT EXISTS interview_schedules (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    scheduled_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scheduled_at TIMESTAMPTZ NOT NULL,
    interview_type VARCHAR(50) NOT NULL,
    location_or_link VARCHAR(1000),
    status VARCHAR(20) NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'cancelled', 'completed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS interview_schedules_application_time_idx
    ON interview_schedules (application_id, scheduled_at);

CREATE TABLE IF NOT EXISTS job_reports (
    id SERIAL PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reason VARCHAR(150) NOT NULL,
    note VARCHAR(4000) NOT NULL DEFAULT '',
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'resolved', 'dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS job_reports_status_created_idx
    ON job_reports (status, created_at DESC);

COMMIT;
