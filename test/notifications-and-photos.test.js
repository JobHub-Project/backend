const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

const JWT_SECRET = 'jobhub-improvements-test-secret-at-least-32-bytes';

function token(role, sub = '7') {
  return jwt.sign({ sub, role, jti: `${role}-${sub}` }, JWT_SECRET, { algorithm: 'HS256' });
}

async function withServer(t, database) {
  const app = createApp({
    database,
    jwtSecret: JWT_SECRET,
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

test('login rejects inactive accounts', async (t) => {
  const passwordHash = await bcrypt.hash('Student123', 4);
  const database = {
    async query(sql) {
      if (sql.includes('WHERE LOWER(u.email) = $1')) {
        return {
          rows: [{
            id: 10,
            full_name: 'Inactive User',
            email: 'inactive@example.com',
            password_hash: passwordHash,
            role: 'job_seeker',
            status: 'inactive',
          }],
        };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'inactive@example.com', password: 'Student123' }),
  });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.message, 'Account is inactive');
});

test('PUT /api/profile allows omitting graduation_year', async (t) => {
  const calls = [];
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'job_seeker', status: 'active' }] };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('UPDATE users SET full_name')) return { rows: [{ id: 7 }] };
          if (sql.includes('UPDATE student_profiles')) return { rows: [{ user_id: 7 }] };
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token('student', '7')}`,
    },
    body: JSON.stringify({ name: 'Student Name' }),
  });

  assert.equal(response.status, 200);
  const profileUpdate = calls.find((call) => call.sql.includes('UPDATE student_profiles'));
  assert.equal(profileUpdate.values[4], null);
});

test('notifications endpoints list and mark student notifications read', async (t) => {
  const notifications = [
    { id: 1, user_id: 7, job_id: 99, title: 'Junior Dev', company: 'ABA Bank', created_at: '2027-01-01T00:00:00.000Z', read_at: null },
  ];
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: Number(values[0]) === 7 ? 'job_seeker' : 'employer', status: 'active' }] };
      }
      if (sql.includes('FROM notifications') && sql.includes('ORDER BY')) {
        return { rows: notifications.filter((n) => n.user_id === values[0]) };
      }
      if (sql.includes('COUNT(*)::INTEGER AS unread_count')) {
        return { rows: [{ unread_count: notifications.filter((n) => n.user_id === values[0] && !n.read_at).length }] };
      }
      if (sql.includes('UPDATE notifications')) {
        for (const n of notifications) {
          if (n.user_id === values[0] && !n.read_at) n.read_at = '2027-01-01T01:00:00.000Z';
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);

  const employerDenied = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${token('employer', '8')}` },
  });
  assert.equal(employerDenied.status, 403);

  const list = await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${token('student', '7')}` },
  });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.equal(body.unreadCount, 1);
  assert.equal(body.notifications.length, 1);

  const markRead = await fetch(`${baseUrl}/api/notifications/read-all`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token('student', '7')}` },
  });
  assert.equal(markRead.status, 200);

  const after = await (await fetch(`${baseUrl}/api/notifications`, {
    headers: { Authorization: `Bearer ${token('student', '7')}` },
  })).json();
  assert.equal(after.unreadCount, 0);
});

test('profile photo endpoints support both students and employers and validate image bytes', async (t) => {
  const photos = new Map();
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: Number(values[0]) === 7 ? 'job_seeker' : 'employer', status: 'active' }] };
      }
      if (sql.includes('SELECT profile_photo_mime_type, profile_photo_data')) {
        return { rows: [photos.get(values[0]) || { profile_photo_mime_type: null, profile_photo_data: null }] };
      }
      if (sql.includes('SET profile_photo_mime_type')) {
        photos.set(values[2], { profile_photo_mime_type: values[0], profile_photo_data: values[1] });
        return { rows: [{ id: values[2] }] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const pngBytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');

  const badForm = new FormData();
  badForm.append('profilePicture', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'fake.png');
  const badRes = await fetch(`${baseUrl}/api/profile/photo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token('student', '7')}` },
    body: badForm,
  });
  assert.equal(badRes.status, 400);

  const employerForm = new FormData();
  employerForm.append('profilePicture', new Blob([pngBytes], { type: 'image/png' }), 'avatar.png');
  const uploadRes = await fetch(`${baseUrl}/api/profile/photo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token('employer', '8')}` },
    body: employerForm,
  });
  assert.equal(uploadRes.status, 200);
  const uploaded = await uploadRes.json();
  assert.match(uploaded.profile_photo_url, /^data:image\/png;base64,/);

  const getRes = await fetch(`${baseUrl}/api/profile/photo`, {
    headers: { Authorization: `Bearer ${token('employer', '8')}` },
  });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).profile_photo_url, uploaded.profile_photo_url);
});

test('POST /api/profile/cv validates and stores student CV uploads', async (t) => {
  let savedCv = null;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'job_seeker', status: 'active' }] };
      }
      if (sql.includes('UPDATE student_profiles') && sql.includes('cv_data = $3')) {
        savedCv = { name: values[0], mime: values[1], data: values[2], userId: values[3] };
        return { rows: [{ user_id: values[3], cv_file_name: values[0] }] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);

  const badForm = new FormData();
  badForm.append('cv', new Blob([Buffer.from('not-a-pdf')], { type: 'application/pdf' }), 'fake.pdf');
  const badRes = await fetch(`${baseUrl}/api/profile/cv`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token('student', '7')}` },
    body: badForm,
  });
  assert.equal(badRes.status, 400);

  const pdfBytes = Buffer.from('%PDF-1.7 valid resume');
  const goodForm = new FormData();
  goodForm.append('cv', new Blob([pdfBytes], { type: 'application/pdf' }), 'my-cv.pdf');
  const okRes = await fetch(`${baseUrl}/api/profile/cv`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token('student', '7')}` },
    body: goodForm,
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.cv_file_available, true);
  assert.equal(body.cv_file_name, 'my-cv.pdf');
  assert.deepEqual(savedCv.data, pdfBytes);
});

test('POST /api/companies/me/logo validates and stores employer logo uploads', async (t) => {
  let savedLogo = null;
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'employer', status: 'active' }] };
      }
      if (sql.includes('UPDATE employer_profiles') && sql.includes('logo_data = $3')) {
        savedLogo = { name: values[0], mime: values[1], data: values[2], userId: values[3] };
        return { rows: [{ user_id: values[3] }] };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const pngBytes = Buffer.from('89504e470d0a1a0a00000000', 'hex');

  const form = new FormData();
  form.append('logo', new Blob([pngBytes], { type: 'image/png' }), 'logo.png');
  const res = await fetch(`${baseUrl}/api/companies/me/logo`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token('employer', '8')}` },
    body: form,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.logo_url, /^data:image\/png;base64,/);
  assert.equal(savedLogo.name, 'logo.png');
});

test('GET /api/messages/threads returns participant conversations', async (t) => {
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'job_seeker', status: 'active' }] };
      }
      if (sql.includes('AS message_count')) {
        return {
          rows: [{
            application_id: 12,
            status: 'reviewing',
            job_title: 'Junior Developer',
            company: 'ABA Bank',
            other_participant: 'HR Manager',
            last_message: 'Hello!',
            last_message_at: '2027-01-01T02:00:00.000Z',
            message_count: 2,
          }],
        };
      }
      return { rows: [] };
    },
  };
  const baseUrl = await withServer(t, database);
  const res = await fetch(`${baseUrl}/api/messages/threads`, {
    headers: { Authorization: `Bearer ${token('student', '7')}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.threads.length, 1);
  assert.equal(body.threads[0].application_id, 12);
  assert.equal(body.threads[0].last_message, 'Hello!');
});
