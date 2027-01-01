const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

const JWT_SECRET = 'jobhub-auth-test-secret-with-at-least-32-bytes';

function createMemoryDatabase() {
  const users = [];
  const studentProfiles = new Map();
  const employerProfiles = new Map();
  const companies = new Map();
  const revokedTokens = new Set();
  let nextId = 1;

  function joinedUser(user) {
    if (!user) return null;
    const student = studentProfiles.get(user.id);
    const employer = employerProfiles.get(user.id);
    return {
      ...user,
      phone: student?.phone || employer?.contact_phone || null,
    };
  }

  async function query(sql, values = []) {
    if (sql.includes('FROM revoked_tokens')) {
      return { rows: revokedTokens.has(values[0]) ? [{ '?column?': 1 }] : [] };
    }
    if (sql.includes('INSERT INTO revoked_tokens')) {
      revokedTokens.add(values[0]);
      return { rows: [] };
    }
    if (sql.includes('SELECT role, status FROM users')) {
      const user = users.find((candidate) => candidate.id === Number(values[0]));
      return { rows: user ? [{ role: user.role, status: user.status || 'active' }] : [] };
    }
    let user;
    if (sql.includes('WHERE LOWER(u.email) = $1')) {
      user = users.find((candidate) => candidate.email.toLowerCase() === values[0]);
    } else if (sql.includes('WHERE u.id = $1')) {
      user = users.find((candidate) => candidate.id === Number(values[0]));
    } else {
      throw new Error(`Unexpected pool query: ${sql}`);
    }

    const row = joinedUser(user);
    return { rows: row ? [row] : [] };
  }

  async function connect() {
    return {
      async query(sql, values = []) {
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
        if (sql.includes('SELECT id FROM users WHERE LOWER(email) = $1')) {
          const user = users.find((candidate) => candidate.email === values[0]);
          return { rows: user ? [{ id: user.id }] : [] };
        }
        if (sql.includes('INSERT INTO users')) {
          const user = {
            id: nextId++,
            full_name: values[0],
            email: values[1],
            password_hash: values[2],
            role: values[3],
            company_name: values[4],
            status: 'active',
          };
          users.push(user);
          return { rows: [user] };
        }
        if (sql.includes('INSERT INTO student_profiles')) {
          studentProfiles.set(values[0], {
            phone: values[1],
            education_level: values[2],
            school: values[3],
            major: values[4],
            location: values[5],
            education: values[6],
            skills: values[7],
            terms_accepted_at: values[8],
            privacy_accepted_at: values[9],
            cv_file_name: values[10],
            cv_mime_type: values[11],
            cv_data: values[12],
          });
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO employer_profiles')) {
          employerProfiles.set(values[0], {
            contact_phone: values[1],
            company_name: values[2],
            website: values[3],
            industry: values[4],
            company_location: values[5],
            description: values[6],
            terms_accepted_at: values[7],
            privacy_accepted_at: values[8],
            logo_file_name: values[9],
            logo_mime_type: values[10],
            logo_data: values[11],
          });
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO companies')) {
          companies.set(values[0], {
            name: values[1],
            description: values[2],
            website: values[3],
            industry: values[4],
            location: values[5],
            phone: values[6],
            verification_status: 'pending',
          });
          return { rows: [] };
        }
        throw new Error(`Unexpected client query: ${sql}`);
      },
      release() {},
    };
  }

  return {
    users,
    studentProfiles,
    employerProfiles,
    companies,
    revokedTokens,
    query,
    connect,
  };
}

async function withServer(t, database, authOptions = {}) {
  const app = createApp({
    database,
    jwtSecret: JWT_SECRET,
    corsOrigins: [],
    ...authOptions,
    logger: { error() {} },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function studentForm(email = 'student@example.com') {
  const form = new FormData();
  form.set('role', 'student');
  form.set('name', 'Student Test');
  form.set('email', email);
  form.set('phone', '+85512345678');
  form.set('password', 'Student123');
  form.set('confirmPassword', 'Student123');
  form.set('educationLevel', "Bachelor's Degree");
  form.set('school', 'PNC');
  form.set('major', 'Software Development');
  form.set('location', 'Phnom Penh');
  form.set('education', 'Bachelor of Science');
  form.set('skills', 'JavaScript, PostgreSQL');
  form.set('termsAccepted', 'true');
  form.set('privacyAccepted', 'true');
  return form;
}

function employerForm(email = 'employer@example.com') {
  const form = new FormData();
  form.set('role', 'employer');
  form.set('companyName', 'Example Company');
  form.set('contactName', 'Employer Test');
  form.set('email', email);
  form.set('phone', '+85598765432');
  form.set('password', 'Employer123');
  form.set('confirmPassword', 'Employer123');
  form.set('website', 'https://example.com');
  form.set('industry', 'Technology');
  form.set('address', 'Phnom Penh');
  form.set('description', 'A company description.');
  form.set('termsAccepted', 'true');
  form.set('privacyAccepted', 'true');
  return form;
}

async function postForm(baseUrl, form) {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    body: form,
  });
  return { response, body: await response.json() };
}

test('registers students, hashes passwords, maps roles, and stores optional CV data', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const form = studentForm('Student@Example.com');
  const cvData = Buffer.from('%PDF-1.7 sample resume');
  form.append('cv', new Blob([cvData], { type: 'application/pdf' }), 'resume.pdf');

  const { response, body } = await postForm(baseUrl, form);

  assert.equal(response.status, 201);
  assert.equal(body.success, true);
  assert.equal(body.user.role, 'student');
  assert.equal(body.user.email, 'student@example.com');
  assert.equal(body.user.phone, '+85512345678');
  assert.equal(Object.hasOwn(body.user, 'password_hash'), false);
  assert.equal(database.users[0].role, 'job_seeker');
  assert.notEqual(database.users[0].password_hash, 'Student123');
  assert.equal(await bcrypt.compare('Student123', database.users[0].password_hash), true);
  assert.equal(database.studentProfiles.get(body.user.id).school, 'PNC');
  assert.equal(database.studentProfiles.get(body.user.id).location, 'Phnom Penh');
  assert.equal(database.studentProfiles.get(body.user.id).education, 'Bachelor of Science');
  assert.equal(database.studentProfiles.get(body.user.id).skills, 'JavaScript, PostgreSQL');
  assert.equal(database.studentProfiles.get(body.user.id).cv_file_name, 'resume.pdf');
  assert.deepEqual(database.studentProfiles.get(body.user.id).cv_data, cvData);
  assert.equal(jwt.verify(body.token, JWT_SECRET).role, 'student');
});

test('registers employers and stores all company details and optional logo data', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const form = employerForm();
  const logoData = Buffer.from('89504e470d0a1a0a', 'hex');
  form.append('logo', new Blob([logoData], { type: 'image/png' }), 'logo.png');

  const { response, body } = await postForm(baseUrl, form);

  assert.equal(response.status, 201);
  assert.equal(body.user.role, 'employer');
  assert.equal(body.user.company_name, 'Example Company');
  assert.equal(database.users[0].role, 'employer');
  assert.equal(database.employerProfiles.get(body.user.id).company_location, 'Phnom Penh');
  assert.equal(database.employerProfiles.get(body.user.id).website, 'https://example.com');
  assert.equal(database.employerProfiles.get(body.user.id).logo_file_name, 'logo.png');
  assert.deepEqual(database.employerProfiles.get(body.user.id).logo_data, logoData);
  assert.equal(database.companies.get(body.user.id).verification_status, 'pending');
  assert.equal(database.companies.get(body.user.id).description, 'A company description.');

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'employer@example.com', password: 'Employer123' }),
  });
  const loginBody = await login.json();
  assert.equal(login.status, 200);
  assert.equal(loginBody.user.role, 'employer');
  assert.equal(jwt.verify(loginBody.token, JWT_SECRET).role, 'employer');
});

test('rejects duplicate email addresses without creating a second account', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  assert.equal((await postForm(baseUrl, studentForm())).response.status, 201);

  const { response, body } = await postForm(baseUrl, studentForm('STUDENT@example.com'));
  assert.equal(response.status, 409);
  assert.equal(body.error.message, 'Email already registered');

  const crossRoleDuplicate = await postForm(baseUrl, employerForm('STUDENT@example.com'));
  assert.equal(crossRoleDuplicate.response.status, 409);
  assert.equal(crossRoleDuplicate.body.error.message, 'Email already registered');
  assert.equal(database.users.length, 1);
});

test('accepts the job_seeker role alias and persists it as the existing student role', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const form = studentForm('job-seeker@example.com');
  form.set('role', 'job_seeker');

  const { response, body } = await postForm(baseUrl, form);

  assert.equal(response.status, 201);
  assert.equal(body.user.role, 'student');
  assert.equal(database.users[0].role, 'job_seeker');
  assert.equal(jwt.verify(body.token, JWT_SECRET).role, 'student');
});

test('rejects invalid email, weak password, and missing required fields', async (t) => {
  const baseUrl = await withServer(t, createMemoryDatabase());
  const cases = [
    { ...Object.fromEntries(studentForm()), email: 'not-an-email' },
    { ...Object.fromEntries(studentForm()), password: 'weak', confirmPassword: 'weak' },
    { role: 'student', email: 'missing@example.com' },
  ];

  const responses = await Promise.all(cases.map(async (body) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { response, body: await response.json() };
  }));

  assert.equal(responses[0].response.status, 400);
  assert.match(responses[0].body.error.message, /valid email/i);
  assert.equal(responses[1].response.status, 400);
  assert.match(responses[1].body.error.message, /at least 8 characters/i);
  assert.equal(responses[2].response.status, 400);
  assert.match(responses[2].body.error.message, /full name is required/i);
});

test('rejects invalid upload contents rather than discarding the file', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const form = studentForm();
  form.append('cv', new Blob(['not a PDF'], { type: 'application/pdf' }), 'resume.pdf');

  const { response, body } = await postForm(baseUrl, form);
  assert.equal(response.status, 400);
  assert.match(body.error.message, /valid supported file/i);
  assert.equal(database.users.length, 0);
});

test('login issues a normalized-role JWT and rejects incorrect credentials', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  await postForm(baseUrl, studentForm());

  const login = async (password) => {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'STUDENT@example.com', password }),
    });
    return { response, body: await response.json() };
  };

  const success = await login('Student123');
  assert.equal(success.response.status, 200);
  assert.equal(success.body.user.role, 'student');
  assert.equal(jwt.verify(success.body.token, JWT_SECRET).sub, String(database.users[0].id));
  assert.equal(Object.hasOwn(success.body.user, 'password_hash'), false);

  const failure = await login('Incorrect123');
  assert.equal(failure.response.status, 401);
  assert.equal(failure.body.error.message, 'Invalid email or password');
});

test('login rate limits use client IPs only behind the configured proxy', async (t) => {
  const baseUrl = await withServer(t, createMemoryDatabase(), {
    trustProxy: ['127.0.0.1'],
  });
  const login = async (clientIp) => fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': clientIp,
    },
    body: JSON.stringify({ email: 'unknown@example.com', password: 'WrongPassword1' }),
  });

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await login('198.51.100.10')).status, 401);
  }
  assert.equal((await login('198.51.100.10')).status, 429);
  assert.equal((await login('198.51.100.11')).status, 401);
});

test('registers a Google student after collecting the required profile and consent', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database, {
    googleClientId: 'google-client-id',
    googleTokenVerifier: async (credential) => {
      assert.equal(credential, 'google-id-token');
      return {
        sub: 'google-subject-1',
        email: 'new.student@gmail.com',
        email_verified: true,
        name: 'Google Student',
      };
    },
  });

  const config = await fetch(`${baseUrl}/api/auth/google/config`);
  assert.deepEqual(await config.json(), {
    success: true,
    enabled: true,
    clientId: 'google-client-id',
  });

  const start = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: 'google-id-token' }),
  });
  const startBody = await start.json();
  assert.equal(start.status, 200);
  assert.equal(startBody.registrationRequired, true);
  assert.deepEqual(startBody.profile, {
    name: 'Google Student',
    email: 'new.student@gmail.com',
  });
  assert.equal(database.users.length, 0);

  const incomplete = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      credential: 'google-id-token',
      phone: '+85512345678',
      educationLevel: "Bachelor's Degree",
      school: 'PNC',
      major: 'Software Development',
    }),
  });
  assert.equal(incomplete.status, 400);
  assert.match((await incomplete.json()).error.message, /Terms of Service must be accepted/);
  assert.equal(database.users.length, 0);

  const complete = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      credential: 'google-id-token',
      phone: '+85512345678',
      educationLevel: "Bachelor's Degree",
      school: 'PNC',
      major: 'Software Development',
      location: 'Phnom Penh',
      education: 'Bachelor of Science',
      skills: 'JavaScript',
      termsAccepted: true,
      privacyAccepted: true,
    }),
  });
  const completeBody = await complete.json();
  assert.equal(complete.status, 201);
  assert.equal(completeBody.user.name, 'Google Student');
  assert.equal(completeBody.user.email, 'new.student@gmail.com');
  assert.equal(completeBody.user.role, 'student');
  assert.equal(completeBody.user.phone, '+85512345678');
  assert.equal(database.users[0].role, 'job_seeker');
  assert.equal(database.studentProfiles.get(completeBody.user.id).school, 'PNC');
  assert.equal(database.studentProfiles.get(completeBody.user.id).location, 'Phnom Penh');
  assert.equal(database.studentProfiles.get(completeBody.user.id).education, 'Bachelor of Science');
  assert.equal(database.studentProfiles.get(completeBody.user.id).skills, 'JavaScript');
  assert.equal(jwt.verify(completeBody.token, JWT_SECRET).role, 'student');
});

test('Google sign-in reuses existing accounts and rejects unverified email claims', async (t) => {
  const database = createMemoryDatabase();
  let claims = {
    sub: 'google-subject-2',
    email: 'student@example.com',
    email_verified: true,
    name: 'Student Test',
  };
  const baseUrl = await withServer(t, database, {
    googleClientId: 'google-client-id',
    googleTokenVerifier: async () => claims,
  });
  await postForm(baseUrl, studentForm());

  const response = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: 'google-id-token' }),
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.user.role, 'student');
  assert.equal(database.users.length, 1);

  claims = { ...claims, email_verified: false };
  const rejected = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: 'google-id-token' }),
  });
  assert.equal(rejected.status, 401);
  assert.match((await rejected.json()).error.message, /verified Google email/);
  assert.equal(database.users.length, 1);
});

test('reports Google sign-in as unavailable until a client ID is configured', async (t) => {
  const baseUrl = await withServer(t, createMemoryDatabase());

  const config = await fetch(`${baseUrl}/api/auth/google/config`);
  assert.deepEqual(await config.json(), {
    success: true,
    enabled: false,
    clientId: null,
  });

  const response = await fetch(`${baseUrl}/api/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential: 'google-id-token' }),
  });
  assert.equal(response.status, 503);
  assert.match((await response.json()).error.message, /not configured/);
});

test('protects the current-user endpoint and rejects invalid JWTs', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const registration = await postForm(baseUrl, studentForm());
  const url = `${baseUrl}/api/auth/me`;

  const anonymous = await fetch(url);
  assert.equal(anonymous.status, 401);

  const invalid = await fetch(url, { headers: { Authorization: 'Bearer invalid.jwt.token' } });
  assert.equal(invalid.status, 401);

  const current = await fetch(url, {
    headers: { Authorization: `Bearer ${registration.body.token}` },
  });
  const body = await current.json();
  assert.equal(current.status, 200);
  assert.equal(body.user.role, 'student');
  assert.equal(body.user.email, 'student@example.com');
  assert.equal(Object.hasOwn(body.user, 'password_hash'), false);
});

test('logout revokes the JWT so it cannot access protected routes again', async (t) => {
  const database = createMemoryDatabase();
  const baseUrl = await withServer(t, database);
  const registration = await postForm(baseUrl, studentForm());
  const token = registration.body.token;
  const headers = { Authorization: `Bearer ${token}` };

  const logout = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers });
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).message, 'Logged out');

  const current = await fetch(`${baseUrl}/api/auth/me`, { headers });
  assert.equal(current.status, 401);
});
