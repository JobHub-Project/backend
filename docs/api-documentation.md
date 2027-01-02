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
| GET | `/jobs/recommended` | Student Pro | Rank public jobs by profile-skill overlap |
| GET | `/jobs/mine` | Employer | List own jobs and applicant counts |
| GET | `/jobs/mine/:id` | Employer | Read an owned job |
| POST | `/jobs` | Employer | Create a job; unverified employers get a draft |
| POST | `/jobs/starter` | Employer | Create three starter jobs |
| POST | `/jobs/:id/promote` | Owning employer | Start a 7- or 30-day featured-job checkout |
| PUT | `/jobs/:id` | Employer | Update own job/status |
| DELETE | `/jobs/:id` | Employer | Soft-remove own job |

Job status values exposed by the API are `draft`, `open`, and `closed`; legacy database `active` is exposed as `open`. Public listings require an active employer, verified company, open status, and a non-expired deadline.

## Applications, saved jobs, messages, interviews

| Method | Endpoint | Access | Description |
|---|---|---|---|
| POST | `/applications/job/:jobId` | Student | Apply to an eligible job with optional `cv_url` and `cover_letter` |
| GET | `/applications/me` | Student | List own applications and latest scheduled interview |
| GET | `/applications/job/:jobId` | Employer | List applicants for an owned job |
| GET | `/applications/job/:jobId?skill=` | Employer Premium | Filter owned-job applicants by profile skill |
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
| GET | `/dashboard` | Employer | Basic counts; detailed analytics are included only for an active Employer Premium subscription |
| GET | `/admin/dashboard` | Admin | Platform counts, recent registrations/jobs, pending reports |
| GET | `/admin/monetization` | Admin | Revenue totals, subscription counts, payment states, recent transactions, and active promotions |
| GET | `/admin/demo-memberships` | Admin | List active admin-demo memberships |
| POST | `/admin/demo-memberships` | Admin | Grant the approved one-year demo membership for a target email |
| DELETE | `/admin/demo-memberships/:userId` | Admin | Revoke an active admin-demo membership immediately |
| GET | `/admin/users?q=&role=&status=&page=&limit=` | Admin | Search users |
| PATCH | `/admin/users/:id/status` | Admin | Activate/deactivate a non-admin user |
| GET | `/admin/companies?q=&status=&page=&limit=` | Admin | Review companies |
| PATCH | `/admin/companies/:id/verification` | Admin | Verify or reject a company |
| GET | `/admin/jobs?q=&status=&page=&limit=` | Admin | Review/moderate jobs |
| PATCH | `/admin/jobs/:id/status` | Admin | Open/close/soft-remove a job |
| GET | `/admin/reports` | Admin | List pending job reports |
| PATCH | `/admin/reports/:id/status` | Admin | Resolve or dismiss a report |

Admin routes require the `admin` role. Account status changes are enforced on the next request. An admin cannot deactivate their own account, and admins are not deactivated through the user-management endpoint.

Demo grants are restricted to the two configured school-demo identities and their role-appropriate plans. The grant endpoint validates account email, role, student name or employer company, and active account status in a transaction. It records `activation_source = 'admin_demo_grant'`, the granting administrator, a one-year period, and an audit event; it does not insert a payment. Revocation only affects an active demo grant and is also audited.

## Memberships, payments, and promotions

All endpoints below use bearer authentication. Students can manage only their own membership and payments; employers can manage only their own membership and promote their own published jobs.

| Method | Endpoint | Access | Description |
|---|---|---|---|
| GET | `/billing/plans` | Student/employer | Read role-specific plans, prices, current plan, and checkout availability |
| GET | `/billing/subscriptions/me` | Student/employer | Read server-controlled plan, status, feature list, grant source, and period |
| POST | `/billing/subscriptions/checkout` | Student/employer | Start checkout with `{ "plan_code": "premium" }` or a role-appropriate plan code |
| POST | `/billing/subscriptions/cancel` | Student/employer | Schedule cancellation at the end of the current provider period |
| GET | `/billing/payments/history` | Student/employer | List the authenticated user's payment records |
| GET | `/billing/payments/:id` | Payment owner | Read a payment status; other users receive 404 |
| POST | `/billing/webhook` | Stripe signature | Verify a raw-body signature, deduplicate event IDs, and update payments/entitlements transactionally |

Student Pro is priced at USD 2.99/month or USD 24.99/year. Employer Premium is USD 19.99/month. The initial promotion products are USD 5/7 days and USD 15/30 days. Plan and promotion amounts are read from the database; request bodies never accept amounts or currency. Free students can save 20 jobs and continue to search, view, and apply without a Pro subscription. Free employers can publish up to two active jobs.

Checkout creates a pending payment record. A browser return URL never activates access. A signed webhook must confirm paid status, exact amount, currency, payment type, and ownership before a subscription or promotion is activated. Stripe event IDs and provider transaction references are unique, and checkout completion/cancellation is idempotent. Card numbers and CVVs are never stored.

Use the Stripe test API key and a test webhook signing secret to exercise sandbox flows. Do not manually mark payments successful. The current Stripe adapter is not a Cambodian merchant solution: Cambodia is not listed in Stripe's supported merchant countries. ABA PayWay is a relevant local option, but its public developer page redirects to its merchant site and the complete integration/webhook contract is not accessible without provider onboarding. A live Cambodian gateway cannot be enabled until the merchant's official credentials and verification contract are available.

## Security and current limits

- SQL values are parameterized; role and ownership are checked server-side.
- Login, registration, and public reporting use in-memory rate limits. For multi-instance deployments, configure a shared rate-limit store.
- CV/logo bytes remain private except for the authenticated/verified endpoints described above.
- Database migrations 006 and 007 must be applied in order after migration 005 before billing or demo-grant endpoints can run. The repository has no automatic migration runner.
- Paid-feature gates currently cover skill-ranked student recommendations, unlimited saves, employer analytics, and applicant skill filtering. Early alerts, CV improvement suggestions, and the complete advanced career-readiness/applicant-management set are not yet implemented.
- Database migrations are manual and no live PostgreSQL integration test is configured in this environment.

