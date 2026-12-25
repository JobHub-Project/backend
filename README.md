# JobHub Backend

Backend API for **JobHub**, a student-focused job board platform that helps students and fresh graduates find jobs, internships, and entry-level opportunities in Cambodia.

Built with Node.js, Express.js, and PostgreSQL.

---

## 1. Project Overview

JobHub is a job board platform designed to connect job seekers with employers.

The backend provides RESTful APIs to manage user authentication, job listings, and job applications.

### Main Features

- User Registration
- User Login
- Password Hashing with bcrypt
- JWT Authentication
- Protected API Routes
- PostgreSQL Database Connection
- Job Management API
- Job Application API

---

## 2. Technologies Used

| Technology | Purpose |
|---|---|
| JavaScript | Backend programming language |
| Node.js | JavaScript runtime |
| Express.js | Backend web framework |
| PostgreSQL | Relational database |
| bcryptjs | Password hashing |
| jsonwebtoken | JWT authentication |
| pg | PostgreSQL connection |
| dotenv | Environment variable management |
| cors | Cross-Origin Resource Sharing |
| nodemon | Automatic server restart during development |

---

## 3. Project Structure

```text
backend/
│
├── src/
│   ├── config/
│   │   ├── db.js
│   │   ├── test-db.js
│   │   └── schema.sql
│   │
│   ├── controllers/
│   │   └── auth.controller.js
│   │
│   ├── middleware/
│   │   └── auth.middleware.js
│   │
│   ├── routes/
│   │   ├── auth.routes.js
│   │   ├── job.routes.js
│   │   └── application.routes.js
│   │
│   ├── app.js
│   └── server.js
│
├── .env
├── .gitignore
├── package.json
├── package-lock.json
└── README.md
```

---

## 4. Installation

### Prerequisites

Install or prepare the following:

- Node.js
- npm
- PostgreSQL
- Git
- Postman (for API testing)

### Step 1: Clone the Repository

```bash
git clone YOUR_GITHUB_REPOSITORY_URL
```

### Step 2: Navigate to Backend Folder

```bash
cd backend
```

### Step 3: Install Dependencies

```bash
npm install
```

For Windows PowerShell, if `npm.ps1` is blocked, use:

```powershell
npm.cmd install
```

---

## 5. Environment Configuration

Create a `.env` file in the backend root directory.

Add the following configuration:

```env
PORT=5000

DB_HOST=127.0.0.1
DB_PORT=5433
DB_NAME=jobhub
DB_USER=postgres
DB_PASSWORD=YOUR_DATABASE_PASSWORD

JWT_SECRET=YOUR_LONG_RANDOM_SECRET
```

**Important:**

- Replace the placeholder values with your own local configuration.
- Never upload `.env` to GitHub.
- Never share your database password or JWT secret.
- Each developer should configure their own local environment.

---

## 6. Database Setup

JobHub uses PostgreSQL as its relational database.

### Database Name

```text
jobhub
```

### Database Tables

| Table | Description |
|---|---|
| users | Stores user account information |
| jobs | Stores job listings |
| applications | Stores job applications |

### Database Schema

The SQL schema is located at:

```text
src/config/schema.sql
```

Run the schema using PostgreSQL:

```sql
CREATE TABLE IF NOT EXISTS users (...);
CREATE TABLE IF NOT EXISTS jobs (...);
CREATE TABLE IF NOT EXISTS applications (...);
```

For the complete table definitions, execute the SQL statements in `src/config/schema.sql`.

---

## 7. Running the Backend Server

### Development Mode

```bash
npm run dev
```

Windows PowerShell:

```powershell
npm.cmd run dev
```

### Production Mode

```bash
npm start
```

Expected output:

```text
JobHub Backend running on http://localhost:5000
```

### Test Backend

Open your browser:

```text
http://localhost:5000/
```

Expected response:

```json
{
  "success": true,
  "message": "JobHub Backend is running!"
}
```

Health Check:

```text
GET http://localhost:5000/api/health
```

---

## 8. API Endpoints

Base URL:

```text
http://localhost:5000
```

### Authentication APIs

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/auth` | Test authentication API |
| POST | `/api/auth/register` | Register a new user |
| POST | `/api/auth/login` | Login user |
| GET | `/api/auth/profile` | Access protected user profile |

### Job APIs

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/jobs` | Test Job API |

### Application APIs

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/applications` | Test Application API |

*Note: Job and Application endpoints are currently test routes. Full CRUD functionality is planned for future development.*

---

## 9. Authentication

JobHub uses JWT (JSON Web Token) to authenticate users.

### Registration

Endpoint:

```text
POST /api/auth/register
```

Request Body:

```json
{
  "full_name": "John Doe",
  "email": "john@example.com",
  "password": "Password123",
  "role": "job_seeker"
}
```

Supported roles:

- `job_seeker`
- `employer`

### Login

Endpoint:

```text
POST /api/auth/login
```

Request Body:

```json
{
  "email": "john@example.com",
  "password": "Password123"
}
```

A successful login returns a JWT token and user information.

### Protected Routes

To access protected APIs, include the JWT token in the request header:

```text
Authorization: Bearer YOUR_JWT_TOKEN
```

The authentication middleware verifies the token before allowing access.

---

## 10. Error Handling

The backend uses HTTP status codes to indicate request results.

| Status Code | Description |
|---|---|
| 200 | Request successful |
| 201 | Resource created |
| 400 | Bad request |
| 401 | Unauthorized |
| 403 | Forbidden / Invalid token |
| 404 | Resource not found |
| 409 | Conflict |
| 500 | Internal server error |

---

## 11. Testing

Use Postman to test the backend APIs.

Recommended testing sequence:

1. Start PostgreSQL.
2. Start the JobHub backend server.
3. Test the health check endpoint.
4. Test user registration.
5. Test user login.
6. Test protected profile API without a token.
7. Test protected profile API with a valid token.

---

## 12. Security Practices

- Hash passwords using bcryptjs.
- Never store plain-text passwords.
- Use JWT for authentication.
- Keep database credentials in `.env`.
- Never commit `.env` or expose JWT secrets.
- Validate user input before database operations.
- Use parameterized SQL queries to help prevent SQL injection.

---

## 13. Development Team

**Project:** JobHub

**Team Members and Responsibilities**

| Member | Role |
|---|---|
| META | Team Leader |
| LEU | Frontend Developer |
| CHAN SETHA | Backend Developer |
| LEAP | DevOps Engineer |

---

## 14. Development Status

### Completed

- [x] Node.js and Express.js setup
- [x] PostgreSQL database connection
- [x] Database schema creation
- [x] User Registration API
- [x] Password Hashing
- [x] User Login API
- [x] JWT Token Generation
- [x] JWT Authentication Middleware
- [x] Protected Profile API route

### In Progress / Upcoming

- [ ] Complete JWT Middleware testing
- [ ] Job CRUD APIs
- [ ] Job Application APIs
- [ ] Role-based Authorization
- [ ] Input Validation Improvements
- [ ] Frontend Integration
- [ ] Production Deployment

---

## 15. License

This project is developed for educational purposes as part of the Passerelles Numériques Cambodia (PNC) team project.

---

**JobHub Backend — Connecting Students with Opportunities.**
