const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

const JWT_SECRET = 'jobhub-platform-test-secret-at-least-32-bytes';

async function withServer(t, handler) {
  const calls = [];
  const database = {
    calls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        const roles = { 1: 'admin', 5: 'job_seeker', 8: 'employer' };
        return { rows: roles[values[0]] ? [{ role: roles[values[0]], status: 'active' }] : [] };
      }
      return handler(sql, values, calls);
    },
  };
  const app = createApp({ database, jwtSecret: JWT_SECRET, logger: { error() {} } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, database };
}

function auth(role, sub) {
  return `Bearer ${jwt.sign({ sub: String(sub), role, jti: `${role}-${sub}` }, JWT_SECRET, {
    algorithm: 'HS256',
  })}`;
}

test('students can apply to eligible jobs and duplicate applications return a conflict', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => {
    if (sql.includes('INSERT INTO applications')) {
      return {
        rows: [{
          id: 33,
          job_id: 12,
          applicant_id: 5,
          cover_letter: 'I am interested.',
          cv_url: 'https://example.com/cv.pdf',
          status: 'pending',
        }],
      };
    }
    return { rows: [] };
  });
  const response = await fetch(`${baseUrl}/api/applications/job/12`, {
    method: 'POST',
    headers: { Authorization: auth('student', 5), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cv_url: 'https://example.com/cv.pdf',
      cover_letter: 'I am interested.',
    }),
  });

  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, 'pending');
  const insert = database.calls.find((call) => call.sql.includes('INSERT INTO applications'));
  assert.match(insert.sql, /j\.status IN \('open', 'active'\)/);
  assert.match(insert.sql, /j\.deadline >= CURRENT_DATE/);
  assert.deepEqual(insert.values, [12, 5, 'I am interested.', 'https://example.com/cv.pdf']);

  const duplicate = await withServer(t, async () => {
    const error = new Error('unique constraint');
    error.code = '23505';
    throw error;
  });
  const duplicateResponse = await fetch(`${duplicate.baseUrl}/api/applications/job/12`, {
    method: 'POST',
    headers: { Authorization: auth('student', 5), 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(duplicateResponse.status, 409);
  assert.equal((await duplicateResponse.json()).error.message, 'You have already applied to this job');
});

test('only employers may list applicants and the query is scoped to their own job', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => (
    sql.includes('JOIN applications a') ? { rows: [] } : { rows: [] }
  ));
  const studentResponse = await fetch(`${baseUrl}/api/applications/job/12`, {
    headers: { Authorization: auth('student', 5) },
  });
  assert.equal(studentResponse.status, 403);

  const employerResponse = await fetch(`${baseUrl}/api/applications/job/12`, {
    headers: { Authorization: auth('employer', 8) },
  });
  assert.equal(employerResponse.status, 200);
  const applicantsQuery = database.calls.find((call) => call.sql.includes('JOIN applications a'));
  assert.deepEqual(applicantsQuery.values, [12, 8]);
  assert.match(applicantsQuery.sql, /j\.employer_id = \$2/);
});

test('candidate skill filtering requires an active employer premium subscription', async (t) => {
  const free = await withServer(t, async (sql) => (
    sql.includes('FROM user_subscriptions us') ? { rows: [] } : { rows: [] }
  ));
  const denied = await fetch(`${free.baseUrl}/api/applications/job/12?skill=Python`, {
    headers: { Authorization: auth('employer', 8) },
  });
  assert.equal(denied.status, 403);
  assert.match((await denied.json()).error.message, /Employer Premium/);
  assert.equal(free.database.calls.some((call) => call.sql.includes('JOIN applications a')), false);

  const premium = await withServer(t, async (sql) => (
    sql.includes('FROM user_subscriptions us')
      ? { rows: [{ 1: 1 }] }
      : sql.includes('JOIN applications a') ? { rows: [] } : { rows: [] }
  ));
  const allowed = await fetch(`${premium.baseUrl}/api/applications/job/12?skill=Python`, {
    headers: { Authorization: auth('employer', 8) },
  });
  assert.equal(allowed.status, 200);
  const query = premium.database.calls.find((call) => call.sql.includes('JOIN applications a'));
  assert.deepEqual(query.values, [12, 8, '%Python%']);
  assert.match(query.sql, /COALESCE\(sp\.skills, ''\) ILIKE \$3/);
});

test('message access requires conversation participation and admin status changes cannot disable self', async (t) => {
  const { baseUrl, database } = await withServer(t, async () => ({ rows: [] }));
  const outsiderResponse = await fetch(`${baseUrl}/api/messages?application_id=33`, {
    headers: { Authorization: auth('student', 5) },
  });
  assert.equal(outsiderResponse.status, 404);
  const conversationQuery = database.calls.find((call) => call.sql.includes('other_participant'));
  assert.deepEqual(conversationQuery.values, [33, 5]);
  assert.match(conversationQuery.sql, /a\.applicant_id = \$2 OR j\.employer_id = \$2/);

  const selfDisableResponse = await fetch(`${baseUrl}/api/admin/users/1/status`, {
    method: 'PATCH',
    headers: { Authorization: auth('admin', 1), 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'inactive' }),
  });
  assert.equal(selfDisableResponse.status, 400);
  assert.equal((await selfDisableResponse.json()).error.message, 'You cannot change your own account status');
});

test('students save only eligible jobs and saved-job queries are scoped to their account', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => {
    if (sql.includes('WITH eligible AS')) return { rows: [{ job_id: 12 }] };
    if (sql.includes('FROM saved_jobs sj')) return { rows: [{ id: 12, title: 'Developer' }] };
    if (sql.includes('DELETE FROM saved_jobs')) return { rows: [{ id: 4 }] };
    return { rows: [] };
  });
  const headers = { Authorization: auth('student', 5), 'Content-Type': 'application/json' };

  const saved = await fetch(`${baseUrl}/api/saved/12`, { method: 'POST', headers });
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { success: true, job_id: 12 });

  const list = await fetch(`${baseUrl}/api/saved`, { headers });
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), [{ id: 12, title: 'Developer' }]);

  const remove = await fetch(`${baseUrl}/api/saved/12`, { method: 'DELETE', headers });
  assert.equal(remove.status, 200);
  const saveQuery = database.calls.find((call) => call.sql.includes('WITH eligible AS'));
  const listQuery = database.calls.find((call) => call.sql.includes('SELECT j.id, j.title, c.name AS company'));
  const removeQuery = database.calls.find((call) => call.sql.includes('DELETE FROM saved_jobs'));
  assert.deepEqual(saveQuery.values, [12, 5]);
  assert.deepEqual(listQuery.values, [5]);
  assert.deepEqual(removeQuery.values, [5, 12]);
  assert.match(saveQuery.sql, /c\.verification_status = 'verified'/);
  assert.match(listQuery.sql, /sj\.user_id = \$1/);
});

test('free students are blocked when saving more than the configured limit', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => (
    sql.includes('AS saved_job_limit')
      ? { rows: [{ saved_job_limit: 20, already_saved: false, saved_count: 20 }] }
      : { rows: [] }
  ));
  const response = await fetch(`${baseUrl}/api/saved/13`, {
    method: 'POST',
    headers: { Authorization: auth('student', 5), 'Content-Type': 'application/json' },
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /up to 20 jobs/);
  assert.equal(database.calls.some((call) => call.sql.includes('WITH eligible AS')), false);
});

test('skill-based recommendations are unavailable to free students', async (t) => {
  const { baseUrl, database } = await withServer(t, async () => ({ rows: [] }));
  const response = await fetch(`${baseUrl}/api/jobs/recommended`, {
    headers: { Authorization: auth('student', 5) },
  });
  assert.equal(response.status, 403);
  assert.match((await response.json()).error.message, /Student Pro feature/);
  assert.equal(database.calls.some((call) => call.sql.includes('FROM jobs j')), false);
});

test('employers can schedule only future, valid-format interviews for their applications', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => (
    sql.includes('INSERT INTO interview_schedules')
      ? { rows: [{ id: 9, application_id: 33, status: 'scheduled' }] }
      : { rows: [] }
  ));
  const headers = { Authorization: auth('employer', 8), 'Content-Type': 'application/json' };
  const invalid = await fetch(`${baseUrl}/api/interviews`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      application_id: 33,
      scheduled_at: '2030-01-01T10:00:00',
      interview_type: 'Video interview',
    }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(database.calls.some((call) => call.sql.includes('INSERT INTO interview_schedules')), false);

  const valid = await fetch(`${baseUrl}/api/interviews`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      application_id: 33,
      scheduled_at: new Date(Date.now() + 60_000).toISOString(),
      interview_type: 'Video interview',
      location_or_link: 'https://meet.example.com/interview',
    }),
  });
  assert.equal(valid.status, 201);
  assert.equal((await valid.json()).application_id, 33);
  const insert = database.calls.find((call) => call.sql.includes('INSERT INTO interview_schedules'));
  assert.match(insert.sql, /j\.employer_id = \$2/);
  assert.match(insert.sql, /a\.status NOT IN \('withdrawn', 'rejected'\)/);
  assert.equal(insert.values[1], 8);
});

test('job reports validate their reason before inserting and do not require a session', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => (
    sql.includes('INSERT INTO job_reports') ? { rows: [{ id: 7 }] } : { rows: [] }
  ));
  const invalid = await fetch(`${baseUrl}/api/reports/jobs/12`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'not a supported reason' }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(database.calls.some((call) => call.sql.includes('INSERT INTO job_reports')), false);

  const report = await fetch(`${baseUrl}/api/reports/jobs/12`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Suspicious or misleading', note: 'The details do not match.' }),
  });
  assert.equal(report.status, 201);
  const insert = database.calls.find((call) => call.sql.includes('INSERT INTO job_reports'));
  assert.deepEqual(insert.values, [12, 'Suspicious or misleading', 'The details do not match.']);
  assert.match(insert.sql, /deleted_at IS NULL/);
});

test('admin lists and moderation actions are role-gated and use validated parameterized updates', async (t) => {
  const { baseUrl, database } = await withServer(t, async (sql) => {
    if (sql.includes('SELECT id, full_name AS name, email')) {
      return { rows: [{ id: 5, name: 'Sam Student', role: 'student', status: 'active' }] };
    }
    if (sql.includes('UPDATE companies')) return { rows: [{ id: 4, verification_status: 'verified' }] };
    if (sql.includes('UPDATE jobs j')) return { rows: [{ id: 12, status: 'closed', deleted_at: 'now' }] };
    if (sql.includes('UPDATE job_reports')) return { rows: [{ id: 7, status: 'resolved' }] };
    return { rows: [] };
  });
  const studentHeaders = { Authorization: auth('student', 5) };
  const denied = await fetch(`${baseUrl}/api/admin/users`, { headers: studentHeaders });
  assert.equal(denied.status, 403);

  const adminHeaders = { Authorization: auth('admin', 1), 'Content-Type': 'application/json' };
  const employerDenied = await fetch(`${baseUrl}/api/admin/users`, {
    headers: { Authorization: auth('employer', 8) },
  });
  assert.equal(employerDenied.status, 403);

  const studentDashboard = await fetch(`${baseUrl}/api/admin/dashboard`, {
    headers: studentHeaders,
  });
  assert.equal(studentDashboard.status, 403);
  const employerDashboard = await fetch(`${baseUrl}/api/admin/dashboard`, {
    headers: { Authorization: auth('employer', 8) },
  });
  assert.equal(employerDashboard.status, 403);
  const adminDashboard = await fetch(`${baseUrl}/api/admin/dashboard`, {
    headers: adminHeaders,
  });
  assert.equal(adminDashboard.status, 200);

  const users = await fetch(`${baseUrl}/api/admin/users?q=Sam&role=student&status=active`, {
    headers: adminHeaders,
  });
  assert.equal(users.status, 200);
  assert.deepEqual((await users.json()).users[0], {
    id: 5,
    name: 'Sam Student',
    role: 'student',
    status: 'active',
  });
  const listQuery = database.calls.find((call) => call.sql.includes('SELECT id, full_name AS name, email'));
  assert.deepEqual(listQuery.values, ['%Sam%', 'job_seeker', 'active', 50, 0]);

  const verification = await fetch(`${baseUrl}/api/admin/companies/4/verification`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'verified' }),
  });
  assert.equal(verification.status, 200);
  assert.deepEqual(database.calls.find((call) => call.sql.includes('UPDATE companies')).values, [
    'verified', null, 4,
  ]);

  const moderation = await fetch(`${baseUrl}/api/admin/jobs/12/status`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'removed', reason: 'Duplicate listing' }),
  });
  assert.equal(moderation.status, 200);
  assert.deepEqual(database.calls.find((call) => call.sql.includes('UPDATE jobs j')).values, [
    'removed', 'Duplicate listing', 12,
  ]);
  assert.match(database.calls.find((call) => call.sql.includes('UPDATE jobs j')).sql, /deleted_at = CASE/);

  const reportStatus = await fetch(`${baseUrl}/api/admin/reports/7/status`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({ status: 'resolved' }),
  });
  assert.equal(reportStatus.status, 200);
});
