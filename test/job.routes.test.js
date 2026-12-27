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

test('job search rejects unsupported job types before querying PostgreSQL', async (t) => {
  const database = databaseWithQuery(() => ({ rows: [] }));
  const baseUrl = await withServer(t, database);
  const response = await fetch(`${baseUrl}/api/jobs?type=volunteer`);

  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.message, 'Select a valid job type');
  assert.equal(database.calls.length, 0);
});
