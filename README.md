# JobHub Backend

REST API foundation for JobHub, a bilingual job board connecting students, job seekers, and employers in Cambodia. The backend uses Node.js, Express, and PostgreSQL.

## Current implementation

- Validated environment configuration and PostgreSQL connection-pool creation.
- Express application with JSON request parsing, configurable CORS, and centralized JSON 404/error handling.
- `GET /api/health` checks the database connection and reports unavailable status without returning database diagnostics.
- Student/employer registration, login, current-user lookup, bcrypt password hashing, and HS256 JWT authentication.
- Optional Google sign-in for existing accounts and Google-based student registration with profile and consent collection.
- `POST /api/auth/logout` revokes the current token; protected requests check the PostgreSQL token denylist and current account status/role.
- Frontend `student` role is stored as database `job_seeker`; API responses and tokens normalize it back to `student`.
- Registration persists the frontend's profile fields, consent timestamps, and optional CV/logo files.
- Student profile and employer/company profile APIs, including company verification and authorized CV downloads.
- Public job search/details; employer-owned job creation, editing, status changes, and soft removal.
- Applications, saved jobs, participant-only messaging, interviews, and job reports.
- Employer dashboard/analytics and admin dashboards, user/company/job moderation, and report resolution.
- Login, registration, and public job-report rate limits.

## Project structure

```text
backend/
├── database/
│   ├── migrations/
│   │   ├── 001_auth_profiles.sql
│   │   └── 002_platform_features.sql
│   └── schema.sql
├── docs/
│   ├── api-documentation.md
│   └── database-design.md
├── src/
│   ├── config/
│   │   ├── db.js
│   │   └── env.js
│   ├── auth/
│   │   └── roles.js
│   ├── controllers/
│   │   ├── auth.controller.js
│   │   ├── application.controller.js
│   │   ├── admin.controller.js
│   │   ├── company.controller.js
│   │   ├── dashboard.controller.js
│   │   ├── health.controller.js
│   │   ├── interview.controller.js
│   │   ├── job.controller.js
│   │   ├── message.controller.js
│   │   ├── profile.controller.js
│   │   ├── report.controller.js
│   │   └── saved.controller.js
│   ├── errors/
│   │   └── http-error.js
│   ├── middleware/
│   │   ├── auth.middleware.js
│   │   └── error.middleware.js
│   ├── routes/
│   │   ├── auth.routes.js
│   │   ├── application.routes.js
│   │   ├── admin.routes.js
│   │   ├── company.routes.js
│   │   ├── dashboard.routes.js
│   │   ├── health.routes.js
│   │   ├── interview.routes.js
│   │   ├── job.routes.js
│   │   ├── message.routes.js
│   │   ├── profile.routes.js
│   │   ├── report.routes.js
│   │   └── saved.routes.js
│   ├── domain/
│   ├── utils/
│   ├── app.js
│   └── server.js
└── test/
```

## Requirements and setup

- Node.js 18 or later and npm.
- PostgreSQL.

From the backend repository root:

```powershell
npm.cmd ci
Copy-Item .env.example .env
```

Edit `.env` with your local PostgreSQL credentials and a private JWT secret of at least 32 bytes. Never commit `.env` or share its values. Google sign-in is optional; configure `GOOGLE_CLIENT_ID` with a Google OAuth Web Client ID to enable it. In Google Cloud Console, add the exact frontend origin to the OAuth client's authorized JavaScript origins. Do not put a client secret in the frontend or share it. You can configure PostgreSQL with either:

- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`; or
- `DATABASE_URL` using the `postgres://` or `postgresql://` scheme.

`PORT` defaults to `5000`. `CORS_ORIGINS` is a comma-separated list of complete browser origins (scheme, host, and optional port, with no path). Its default allows localhost ports 5500 and 5501.
When the API is behind a reverse proxy, set `TRUST_PROXY` to the proxy's exact IP address or comma-separated IP addresses. Do not use `*`; requests from untrusted addresses must not be able to spoof forwarded client IPs.

Create the local database only if it does not exist, then apply the base schema followed by the additive migrations in order:

```powershell
createdb -U postgres jobhub
psql -U postgres -d jobhub -f database/schema.sql
psql -U postgres -d jobhub -f database/migrations/001_auth_profiles.sql
psql -U postgres -d jobhub -f database/migrations/002_platform_features.sql
psql -U postgres -d jobhub -f database/migrations/003_case_insensitive_user_email.sql
```

The migrations are additive and do not drop existing records. Migration 002 widens legacy job/application status constraints while retaining their prior values, backfills missing student profiles, and creates company records from existing employer profiles or jobs. Migration 003 adds case-insensitive email uniqueness; it stops safely if pre-existing accounts have emails that differ only by case, so those records can be reviewed before applying it. Historical consent remains unknown rather than being fabricated. There is no migration runner yet. Apply each migration once to the configured database.

## Run and verify

```powershell
npm.cmd run dev
```

Production start command:

```powershell
npm.cmd start
```

Health check:

```text
GET http://localhost:5000/api/health
```

The route returns `200` with `database: "connected"` when PostgreSQL responds to `SELECT 1`, or `503` with a generic unavailable message if the database cannot be reached.

Run the automated API and authentication tests:

```powershell
npm.cmd test
```

The automated tests exercise registration, password hashing, JWT and role checks, rate limits, job search/posting, application ownership, file validation, error handling, and parameterized SQL through database stubs. They do not replace live PostgreSQL integration or end-to-end tests.

## Authentication API

- `POST /api/auth/register` accepts JSON or multipart form data. Student fields: `role=student`, `name`, `email`, `phone`, `password`, `confirmPassword`, `educationLevel`, `school`, `major`, `termsAccepted`, and `privacyAccepted`; optional file field `cv`.
- Employer fields: `role=employer`, `companyName`, `contactName`, `email`, `phone`, `password`, `confirmPassword`, `website`, `industry`, `address`, `description`, `termsAccepted`, and `privacyAccepted`; optional file field `logo`.
- `POST /api/auth/login` accepts JSON `{ "email": "...", "password": "..." }`.
- `GET /api/auth/google/config` reports whether Google sign-in is configured and returns its public client ID.
- `POST /api/auth/google` accepts a Google Identity Services ID token as `credential`. Existing users sign in with their current role. New Google users complete student profile fields and accept the Terms of Service and Privacy Policy before their student account is created.
- `GET /api/auth/me` requires `Authorization: Bearer <JWT>`.
- `POST /api/auth/logout` revokes the authenticated token.

Successful registration and login return `{ "success": true, "token": "...", "user": { "id": 1, "name": "...", "email": "...", "role": "student|employer|admin" } }`. Password hashes and upload bytes are never returned. Tokens expire after eight hours. Logout revokes the token server-side and clears the client session.

Optional CV/logo files are validated, limited to 5 MB, and stored as PostgreSQL `BYTEA` with metadata in the matching profile table. An employer can download a CV only for an application to a job owned by that employer; a student can download their own application CV. Company logos are served only for verified public companies.

## Application API

All protected routes require a bearer token. Role requirements are enforced by the backend, and ownership is checked in SQL for every employer/student resource.

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET/PUT | `/api/profile` | Student | Read/update student profile |
| GET | `/api/companies` | Public | List verified company profiles |
| GET | `/api/companies/:id` | Public | Read a verified company profile |
| GET | `/api/companies/:id/logo` | Public | Read a verified company logo |
| GET/PUT | `/api/companies/me` | Employer | Read/update owned company profile |
| GET | `/api/jobs`, `/api/jobs/:id` | Public | Search/open job details |
| GET | `/api/jobs/mine`, `/api/jobs/mine/:id` | Employer | List/read owned jobs |
| POST | `/api/jobs`, `/api/jobs/starter` | Employer | Create a job or starter set |
| PUT/DELETE | `/api/jobs/:id` | Employer | Update or soft-remove owned job |
| POST | `/api/applications/job/:jobId` | Student | Apply to an open, eligible job |
| GET | `/api/applications/me` | Student | List own applications and interview info |
| GET | `/api/applications/job/:jobId` | Employer | List applicants for an owned job |
| PATCH | `/api/applications/:id/status` | Employer | Update status/private interview notes |
| POST | `/api/applications/:id/withdraw` | Student | Withdraw an eligible own application |
| GET | `/api/applications/:id/cv` | Student/employer participant | Download an uploaded CV |
| GET/POST/DELETE | `/api/saved`, `/api/saved/:jobId` | Student | List/save/remove saved jobs |
| GET/POST | `/api/messages` | Student/employer participant | Read/send application messages |
| GET/POST | `/api/interviews` | Student/employer | List own interviews / schedule as employer |
| PATCH | `/api/interviews/:id/cancel` | Employer | Cancel an owned interview |
| POST | `/api/reports/jobs/:jobId` | Public | Report a job |
| GET/PATCH | `/api/admin/*` | Admin | Dashboard, management, verification, moderation, reports |
| GET | `/api/dashboard` | Employer | Employer job/application analytics |

The exact request and response behavior is documented in [docs/api-documentation.md](./docs/api-documentation.md).

## Product limitations

- The two SQL migrations are additive and must be applied in order; there is no migration runner.
- No live PostgreSQL integration test has been run from this environment because database credentials are not configured.
- Subscription plans are informational only. Billing and plan enforcement are not implemented.
- File uploads are stored in PostgreSQL `BYTEA`; use an appropriately sized database and backups.

## Team

| Member | Role |
|---|---|
| META | Team Leader |
| LEU | Frontend Developer |
| CHAN SETHA | Backend Developer |
| LEAP | DevOps Engineer |

This project is developed for educational purposes as part of the Passerelles Numériques Cambodia (PNC) team project.
