# Job Board — API Documentation

## 1. API Information

- Project: Job Board
- Backend: Node.js + Express.js
- Database: PostgreSQL
- API Style: REST API
- Base URL (Development): http://localhost:5000/api

## 2. Authentication Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | /auth/register | Register a new account |
| POST | /auth/login | Login to an account |

## 3. Job Endpoints

| Method | Endpoint | Description |
|---|---|---|
| GET | /jobs | Get all jobs |
| GET | /jobs/:id | Get job details |
| POST | /jobs | Create a job |
| PUT | /jobs/:id | Update a job |
| DELETE | /jobs/:id | Delete a job |

## 4. Application Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | /applications | Apply for a job |
| GET | /applications/my | Get my applications |
| GET | /company/applications | Get applications received by my company |
| PATCH | /applications/:id/status | Update application status |

## 5. Saved Job Endpoints

| Method | Endpoint | Description |
|---|---|---|
| POST | /saved-jobs | Save a job |
| GET | /saved-jobs | Get saved jobs |
| DELETE | /saved-jobs/:jobId | Remove a saved job |

## 6. User Roles and Permissions

### Student / Job Seeker
- View jobs.
- Apply for jobs.
- View personal applications.
- Save jobs.

### Company / Recruiter
- Create job posts.
- Edit and delete their own job posts.
- View applications for their own jobs.
- Update application status.

### Admin
- Manage users.
- Manage companies.
- Review and manage job posts.

## 7. Important Notes

- Protected endpoints require user authentication.
- Only authorized users can access restricted features.
- Companies can only manage their own job posts.
- Students can only view their own applications.
- All API responses should use JSON.

