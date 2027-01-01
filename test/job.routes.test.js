const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

const JWT_SECRET = 'job-routes-test-jwt-secret-with-at-least-32-bytes';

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

function token(role, sub = '7') {
  return jwt.sign({ sub, role, jti: `${role}-${sub}` }, JWT_SECRET, { algorithm: 'HS256' });
}

function databaseWithQuery(handler) {
  return {
    calls: [],
    async query(sql, values = []) {
      this.calls.push({ sql, values });
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return {
          rows: [{
            role: Number(values[0]) === 7 ? 'job_seeker' : 'employer',
            status: 'active',
          }],
        };
      }
      return handler(sql, values, this.calls);
    },
  };
}

test('job search uses valid parameterized SQL for multi-value filters', async (t) => {
  const database = databaseWithQuery((sql) => (
    sql.includes('COUNT(*)') ? { rows: [{ total: 0 }] } : { rows: [] }
  ));
  const baseUrl = await withServer(t, database);
  const response = await fetch(
    `${baseUrl}/api/jobs?q=engineer&type=full-time&type=internship&arrangement=remote&experience=junior&salary_min=1000&salary_max=5000`,
  );

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).jobs, []);
  const [count, list] = database.calls;
  assert.match(count.sql, /j\.title ILIKE \$1 OR c\.name ILIKE \$1/);
  assert.match(count.sql, /j\.job_type = ANY\(\$2\)/);
  assert.match(count.sql, /j\.work_arrangement = ANY\(\$3\)/);
  assert.match(count.sql, /j\.experience_level = ANY\(\$4\)/);
  assert.deepEqual(count.values, [
    '%engineer%',
    ['full-time', 'internship'],
    ['Remote'],
    ['Junior'],
    1000,
    5000,
  ]);
  assert.match(list.sql, /LIMIT \$7 OFFSET \$8/);
});

test('job posting requires an employer and leaves an unverified company post as a draft', async (t) => {
  const database = databaseWithQuery((sql, values) => {
    if (sql.includes('FROM companies WHERE owner_user_id')) {
      return { rows: [{ id: 12, name: 'Example Co', verification_status: 'pending' }] };
    }
    if (sql.includes('INSERT INTO jobs')) return { rows: [{ id: 55 }] };
    if (sql.includes('FROM jobs j JOIN companies c')) {
      return { rows: [{ id: 55, title: 'Support Engineer', company: 'Example Co', status: 'draft' }] };
    }
    return { rows: [] };
  });
  const baseUrl = await withServer(t, database);
  const body = { title: 'Support Engineer', description: 'Help customers with technical issues.' };

  const unauthorized = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token('student', '7')}` },
    body: JSON.stringify(body),
  });
  assert.equal(unauthorized.status, 403);

  const response = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token('employer', '8')}` },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, 'draft');
  const insert = database.calls.find((call) => call.sql.includes('INSERT INTO jobs'));
  assert.equal(insert.values[9], 'draft');
});

test('verified employers can publish a valid job post', async (t) => {
  const deadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const database = databaseWithQuery((sql) => {
    if (sql.includes('FROM companies WHERE owner_user_id')) {
      return { rows: [{ id: 12, name: 'Example Co', verification_status: 'verified' }] };
    }
    if (sql.includes('INSERT INTO jobs')) return { rows: [{ id: 55 }] };
    if (sql.includes('FROM jobs j JOIN companies c')) {
      return {
        rows: [{
          id: 55,
          title: 'Support Engineer',
          company: 'Example Co',
          status: 'open',
          requirements: 'Customer support experience',
          salary_min: 1000,
          salary_max: 2000,
          deadline,
        }],
      };
    }
    return { rows: [] };
  });
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/jobs`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token('employer', '8')}`,
    },
    body: JSON.stringify({
      title: 'Support Engineer',
      description: 'Help customers resolve technical issues.',
      requirements: 'Customer support experience',
      salary_min: 1000,
      salary_max: 2000,
      deadline,
    }),
  });

  assert.equal(response.status, 201);
  const job = await response.json();
  assert.equal(job.status, 'open');
  assert.equal(job.requirements, 'Customer support experience');
});

test('job search rejects unsupported job types before querying PostgreSQL', async (t) => {
  const database = databaseWithQuery(() => ({ rows: [] }));
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/jobs?type=volunteer`);

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.message, 'Select a valid job type');
  assert.equal(database.calls.length, 0);
});

test('public job search shows only verified active listings', async (t) => {
  const database = databaseWithQuery((sql) => (
    sql.includes('COUNT(*)') ? { rows: [{ total: 0 }] } : { rows: [] }
  ));
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/jobs`);

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).jobs, []);
  const [count, list] = database.calls;
  for (const query of [count, list]) {
    assert.match(query.sql, /j\.status IN \('open', 'active'\)/);
    assert.match(query.sql, /c\.verification_status = 'verified'/);
    assert.match(query.sql, /j\.deleted_at IS NULL/);
    assert.match(query.sql, /u\.status = 'active'/);
  }
});

test('employers can update and close only their own jobs; delete soft-closes the listing', async (t) => {
  let job = {
    id: 55,
    employer_id: 8,
    company_id: 12,
    title: 'Support Engineer',
    company: 'Example Co',
    verification_status: 'verified',
    status: 'open',
    deleted_at: null,
  };
  const database = databaseWithQuery((sql, values) => {
    if (sql.includes('FROM jobs j JOIN companies c') && sql.includes('j.employer_id = $2')) {
      return { rows: job && job.id === values[0] && job.employer_id === values[1] ? [{ ...job }] : [] };
    }
    if (sql.includes('FROM companies WHERE owner_user_id')) {
      return { rows: [{ id: 12, name: 'Example Co', verification_status: 'verified' }] };
    }
    if (sql.includes('UPDATE jobs') && sql.includes('SET title =')) {
      if (!job || job.id !== values[18] || job.employer_id !== values[19]) return { rows: [] };
      job = { ...job, title: values[0], status: values[7] };
      return { rows: [{ id: job.id }] };
    }
    if (sql.includes('SELECT j.*, c.name AS company') && sql.includes('WHERE j.id = $1')) {
      return { rows: job ? [{ ...job }] : [] };
    }
    if (sql.includes("SET status = 'closed', deleted_at = CURRENT_TIMESTAMP")) {
      if (!job || job.id !== values[0] || job.employer_id !== values[1]) return { rows: [] };
      job = { ...job, status: 'closed', deleted_at: 'now' };
      return { rows: [{ id: job.id }] };
    }
    return { rows: [] };
  });
  const baseUrl = await withServer(t, database);

  const headers = {
    Authorization: `Bearer ${token('employer', '8')}`,
    'Content-Type': 'application/json',
  };
  const update = await fetch(`${baseUrl}/api/jobs/55`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ title: 'Senior Support Engineer' }),
  });
  assert.equal(update.status, 200);
  assert.equal((await update.json()).title, 'Senior Support Engineer');

  const outsiderUpdate = await fetch(`${baseUrl}/api/jobs/55`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token('employer', '9')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ title: 'Unauthorized change' }),
  });
  assert.equal(outsiderUpdate.status, 404);
  assert.equal(job.title, 'Senior Support Engineer');
  const ownershipQuery = database.calls.find((call) =>
    call.sql.includes('FROM jobs j JOIN companies c') && call.sql.includes('j.employer_id = $2')
      && call.values[1] === 9
  );
  assert.ok(ownershipQuery);

  const close = await fetch(`${baseUrl}/api/jobs/55`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ status: 'closed' }),
  });
  assert.equal(close.status, 200);
  assert.equal((await close.json()).status, 'closed');

  const remove = await fetch(`${baseUrl}/api/jobs/55`, { method: 'DELETE', headers });
  assert.equal(remove.status, 200);
  assert.equal(job.status, 'closed');
  assert.ok(job.deleted_at);

  const outsiderRemove = await fetch(`${baseUrl}/api/jobs/55`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token('employer', '9')}` },
  });
  assert.equal(outsiderRemove.status, 404);
});
