# Database Design — Job Board

## 1. Database Information

- Project: Job Board
- Database: PostgreSQL
- Backend: Node.js + Express.js
- Developer: SETHA

## 2. Database Tables

### Table 1: users

Stores user account information.

| Column | Data Type | Description |
|---|---|---|
| id | SERIAL PRIMARY KEY | Unique user ID |
| full_name | VARCHAR(100) | User's full name |
| email | VARCHAR(150) UNIQUE | User's email |
| password | VARCHAR(255) | Hashed password |
| role | VARCHAR(20) | student, company, or admin |
| created_at | TIMESTAMP | Account creation date |

### Table 2: companies

Stores company profile information.

| Column | Data Type | Description |
|---|---|---|
| id | SERIAL PRIMARY KEY | Company ID |
| user_id | INTEGER REFERENCES users(id) | Account owner |
| company_name | VARCHAR(150) | Company name |
| description | TEXT | Company description |
| website | VARCHAR(255) | Company website |

### Table 3: jobs

Stores job opportunities.

| Column | Data Type | Description |
|---|---|---|
| id | SERIAL PRIMARY KEY | Job ID |
| company_id | INTEGER REFERENCES companies(id) | Job owner |
| title | VARCHAR(150) | Job title |
| description | TEXT | Job description |
| location | VARCHAR(150) | Job location |
| salary | VARCHAR(100) | Salary information |
| job_type | VARCHAR(50) | Full-time, Part-time, Internship |
| created_at | TIMESTAMP | Posting date |

### Table 4: applications

Stores student applications.

| Column | Data Type | Description |
|---|---|---|
| id | SERIAL PRIMARY KEY | Application ID |
| job_id | INTEGER REFERENCES jobs(id) | Applied job |
| user_id | INTEGER REFERENCES users(id) | Applicant |
| cv_url | VARCHAR(255) | CV file location |
| status | VARCHAR(30) | pending, accepted, rejected |
| applied_at | TIMESTAMP | Application date |

### Table 5: saved_jobs

Stores jobs saved by students.

| Column | Data Type | Description |
|---|---|---|
| id | SERIAL PRIMARY KEY | Saved job ID |
| user_id | INTEGER REFERENCES users(id) | Student |
| job_id | INTEGER REFERENCES jobs(id) | Saved job |
| saved_at | TIMESTAMP | Save date |

## 3. Table Relationships

- One user can have one company profile.
- One company can create many jobs.
- One student can submit many applications.
- One job can receive many applications.
- One student can save many jobs.

## 4. Important Notes

- Each table has a primary key.
- Foreign keys connect related tables.
- User passwords must be hashed before storage.
- A student should not apply to the same job more than once.
- Only authorized company users should manage their own job posts.
