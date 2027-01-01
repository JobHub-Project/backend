# JobHub API Documentation

Base URL: `http://localhost:5000/api`

Protected requests use `Authorization: Bearer <JWT>`. All API errors use `{ "success": false, "error": { "message": "..." } }`.

## Authentication

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/health` | Public | Check API and PostgreSQL availability |
| POST | `/auth/register` | Public | Register a student/employer |
| POST | `/auth/login` | Public | Authenticate with email/password |
| GET | `/auth/me` | Authenticated | Return the current safe user object |
| POST | `/auth/logout` | Authenticated | Revoke the current JWT |

Registration accepts JSON or `multipart/form-data`. Student fields are `role=student` (or `job_seeker`), `name`, `email`, `phone`, `password`, `confirmPassword`, `educationLevel`, `school`, `major`, `termsAccepted`, and `privacyAccepted`; optional student profile fields are `location`, `education`, `skills`, and `cv`. Employer fields are `role=employer`, `companyName`, `contactName`, `email`, `phone`, `password`, `confirmPassword`, `website`, `industry`, `address`, `description`, `termsAccepted`, and `privacyAccepted`, with optional `logo`. Uploads are limited to 5 MB and signature-checked before storage in PostgreSQL.

The API maps frontend role `student` to database role `job_seeker`; employer/admin are unchanged. Public registration cannot create admins. Passwords require at least eight characters, a number, and no more than 72 UTF-8 bytes. Email is normalized and unique. Terms/privacy acceptance is required. Login and registration are rate limited.

JWTs use HS256, expire after eight hours, and have a unique token ID. Each protected request checks the revocation table and the user's current active status and role in PostgreSQL. Logout records the token ID/expiry. Expired revocation rows may be removed safely; no cleanup job is included.

## Student profile

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/profile` | Student | Read profile and CV availability |
| PUT | `/profile` | Student | Update name, contact, education, skills, experience, CV/portfolio links |

## Companies and jobs

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/companies?q=&page=&limit=` | Public | Search verified companies |
| GET | `/companies/:id` | Public | Read verified company details |
| GET | `/companies/:id/logo` | Public | Read logo for a verified company |
| GET/PUT | `/companies/me` | Employer | Read/update the employer's company profile |
| GET | `/jobs?q=&location=&type=&arrangement=&experience=&salary_min=&salary_max=&page=&limit=` | Public | Search open, verified-company jobs |
| GET | `/jobs/:id` | Public | Read an open job |
| GET | `/jobs/mine` | Employer | List own jobs and applicant counts |
| GET | `/jobs/mine/:id` | Employer | Read an owned job |
| POST | `/jobs` | Employer | Create a job; unverified employers get a draft |
| POST | `/jobs/starter` | Employer | Create three starter jobs |
| PUT | `/jobs/:id` | Employer | Update own job/status |
| DELETE | `/jobs/:id` | Employer | Soft-remove own job |

Job status values exposed by the API are `draft`, `open`, and `closed`; legacy database `active` is exposed as `open`. Public listings require an active employer, verified company, open status, and a non-expired deadline.

## Applications, saved jobs, messages, interviews

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/applications/job/:jobId` | Student | Apply to an eligible job with optional `cv_url` and `cover_letter` |
| GET | `/applications/me` | Student | List own applications and latest scheduled interview |
| GET | `/applications/job/:jobId` | Employer | List applicants for an owned job |
| PATCH | `/applications/:id/status` | Employer | Set status and/or private `interview_notes` |
| POST | `/applications/:id/withdraw` | Student | Withdraw an eligible own application |
| GET | `/applications/:id/cv` | Student/employer participant | Download a stored CV after ownership checks |
| GET | `/saved` | Student | List saved, currently open jobs |
| POST | `/saved/:jobId` | Student | Save an open job (idempotent) |
| DELETE | `/saved/:jobId` | Student | Remove a saved job |
| GET | `/messages?application_id=:id` | Student/employer participant | Read conversation and application summary |
| POST | `/messages` | Student/employer participant | Send `{ "application_id": 1, "content": "..." }` |
| GET | `/interviews?application_id=:id` | Student/employer | List own scheduled interviews; query parameter optional |
| POST | `/interviews` | Employer | Schedule with `application_id`, timezone-qualified `scheduled_at`, `interview_type`, optional `location_or_link` |
| PATCH | `/interviews/:id/cancel` | Employer | Cancel an owned interview |

Application statuses include `pending`, `reviewed`, `shortlisted`, `interview`, `accepted`, `rejected`, and `withdrawn`. Legacy `reviewing` and `hired` are normalized to `reviewed` and `accepted`. Duplicate applications are rejected.

## Reports, dashboards, administration

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/reports/jobs/:jobId` | Public | Submit a report with an allowed reason and optional note |
| GET | `/dashboard` | Employer | Job counts and application status/month analytics |
| GET | `/admin/dashboard` | Admin | Platform counts, recent registrations/jobs, pending reports |
| GET | `/admin/users?q=&role=&status=&page=&limit=` | Admin | Search users |
| PATCH | `/admin/users/:id/status` | Admin | Activate/deactivate a non-admin user |
| GET | `/admin/companies?q=&status=&page=&limit=` | Admin | Review companies |
| PATCH | `/admin/companies/:id/verification` | Admin | Verify or reject a company |
| GET | `/admin/jobs?q=&status=&page=&limit=` | Admin | Review/moderate jobs |
| PATCH | `/admin/jobs/:id/status` | Admin | Open/close/soft-remove a job |
| GET | `/admin/reports` | Admin | List pending job reports |
| PATCH | `/admin/reports/:id/status` | Admin | Resolve or dismiss a report |

Admin routes require the `admin` role. Account status changes are enforced on the next request. An admin cannot deactivate their own account, and admins are not deactivated through the user-management endpoint.

## Security and current limits

- SQL values are parameterized; role and ownership are checked server-side.
- Login, registration, and public reporting use in-memory rate limits. For multi-instance deployments, configure a shared rate-limit store.
- CV/logo bytes remain private except for the authenticated/verified endpoints described above.
- Subscription plans are informational only; billing and plan enforcement are not implemented.
- Database migrations are manual and no live PostgreSQL integration test is configured in this environment.

