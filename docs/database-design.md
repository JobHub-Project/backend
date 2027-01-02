# JobHub Database Design

JobHub uses PostgreSQL. The base schema is `database/schema.sql`; additive schema changes are stored in `database/migrations/`.

## Existing base tables

### `users`

Stores account identity and password hashes. Roles currently allowed by the base schema are `job_seeker`, `employer`, and `admin`. The API maps the frontend's `student` role to/from `job_seeker`.

### `jobs`

Stores job listings owned by an employer user. The base schema allows `active` and `closed`; migration 002 adds frontend statuses `draft` and `open`, preserving legacy values. The API normalizes `active` to `open`.

### `applications`

Stores applications with one application per `(job_id, applicant_id)`. Existing statuses are `pending`, `reviewing`, `accepted`, and `rejected`.

## Migration 001: authentication profiles

Apply `database/migrations/001_auth_profiles.sql` after the base schema. It is additive and safe to rerun:

### `student_profiles`

- `user_id` is the account primary key and cascades on account deletion.
- Stores phone, education level, school, major, and required terms/privacy consent timestamps.
- Optional CV filename, MIME type, and bytes are stored together; file size is constrained to 5 MB.

### `employer_profiles`

- `user_id` is the account primary key and cascades on account deletion.
- Stores contact phone, company name, website, industry, address, description, and required consent timestamps.
- Optional logo filename, MIME type, and bytes are stored together; file size is constrained to 5 MB.

CV/logo bytes are private data. No public/static route exposes them. A later authorized profile/document API must enforce account ownership before providing access.

### `revoked_tokens`

Stores the unique JWT ID and expiry of logged-out tokens. Authenticated requests check the denylist and verify the user's current role/status. Expired entries may be removed safely; no cleanup scheduler is included.

## Migration 002: platform features

- Adds `users.status` for active/inactive accounts.
- Adds `companies`, with one owner per company, verification status/reason, Khmer name and profile fields. Existing employer profiles and legacy job company names are backfilled without replacing existing companies.
- Adds student profile fields for location, bio, portfolio, CV link, education, skills, experience, graduation year, and update time.
- Adds company ownership, moderation reason, soft-delete timestamp and frontend job-listing fields to `jobs`. Legacy `active` jobs remain allowed for compatibility; the API normalizes them to `open`.
- Adds CV links, interview notes, and update time to `applications`; preserves legacy statuses while allowing frontend statuses.
- Creates `saved_jobs`, `messages`, `interview_schedules`, and `job_reports`, with foreign keys, uniqueness and lookup indexes.

## Migrations 005–007: billing and monetization

- Migration 005 creates `subscription_plans` and the existing one-current-subscription-per-user table, `user_subscriptions`.
- Migration 006 adds billing intervals and save limits to plans, paid-period/cancellation fields to subscriptions, and the `payments` ledger. Payment rows reference the user and either a plan or a job promotion and store amounts in integer minor units, currency, provider IDs, status, and timestamps. Provider events are deduplicated by `billing_webhook_events`' `(provider, event_id)` primary key.
- `job_promotion_prices` is the server-controlled price catalog. `job_promotions` links a paid promotion to the employer-owned job and payment, stores its effective dates, and uses a partial unique index to prevent overlapping pending/active promotions for a job.
- The unique `user_subscriptions.user_id` key permits one current subscription per account; payment rows preserve transaction history. No card number, security code, or payment credential is stored.
- Promotion visibility is based on the promotion's active status and `ends_at`; public job results exclude expired promotions by date even before their stored status is updated by a later promotion request.
- Migration 007 adds `user_subscriptions.activation_source` and `granted_by`; demo grants are distinguishable from provider payments and keep the same subscription row. `subscription_admin_events` records each admin grant and revocation with actor, plan, and membership dates. Demo grants do not create payment rows.

## Relationships and access boundaries

- One `student_profiles` or `employer_profiles` row belongs to one `users` row.
- One `companies` row belongs to one employer; its jobs are linked using `jobs.company_id`.
- Each application belongs to one job and one applicant; the base unique constraint prevents a second application to the same job.
- Saved jobs are unique per user/job pair.
- Messages and interview schedules belong to an application. The API checks that the requester is either the applicant or the job owner before returning conversation/schedule data.
- Job reports can be anonymous (`reporter_id` is nullable) and are moderated by admins.
- CV/logo uploads are stored as `BYTEA`; application CV downloads are restricted to the applicant and the owning employer.

## Applying the schema

For a new database, run `database/schema.sql` first, then all migrations `001` through `007` in numeric order. For an existing database, back up the database and run only migrations that have not already been applied. The migrations add tables/columns and do not delete existing records. Migration 002 replaces the named job/application status check constraints to add compatible values.

Migrations are not tracked by a runner; record applied migration versions in the deployment process. No live PostgreSQL integration test is currently configured in this environment.
