const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

const JWT_SECRET = 'jobhub-company-test-secret-at-least-32-bytes';
const REQUEST = {
  name: 'Example Company',
  khmer_name: '',
  phone: '',
  location: 'Phnom Penh',
  website: 'https://example.com',
  industry: 'Technology',
  description: 'A company description.',
};

async function withServer(t, companyRow) {
  const clientCalls = [];
  const database = {
    async query(sql, values = []) {
      if (sql.includes('FROM revoked_tokens')) return { rows: [] };
      if (sql.includes('SELECT role, status FROM users')) {
        return { rows: [{ role: 'employer', status: 'active' }] };
      }
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, values = []) {
          clientCalls.push({ sql, values });
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('SELECT id, name, khmer_name')) {
            return { rows: companyRow ? [companyRow] : [] };
          }
          return { rows: [] };
        },
        release() {},
      };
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
  const token = jwt.sign({ sub: '8', role: 'employer', jti: 'employer-8' }, JWT_SECRET, {
    algorithm: 'HS256',
  });
  return {
    url: `http://127.0.0.1:${server.address().port}/api/companies/me`,
    clientCalls,
    token,
  };
}

test('legacy employers can create a company profile without fabricated consent timestamps', async (t) => {
  const { url, token, clientCalls } = await withServer(t, null);
  const response = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(REQUEST),
  });

  assert.equal(response.status, 200);
  assert.ok(clientCalls.some((call) => call.sql.includes('INSERT INTO companies')));
  assert.ok(clientCalls.some((call) => call.sql.includes('INSERT INTO employer_profiles')));
  assert.equal(clientCalls.at(-1).sql, 'COMMIT');
});

test('unchanged verified company details do not restart verification', async (t) => {
  const { url, token, clientCalls } = await withServer(t, {
    id: 12,
    name: 'Example Company',
    khmer_name: null,
    website: 'https://example.com/',
    industry: 'Technology',
    location: 'Phnom Penh',
    description: 'A company description.',
    phone: '012345678',
    verification_status: 'verified',
  });
  const response = await fetch(url, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(REQUEST),
  });

  assert.equal(response.status, 200);
  const update = clientCalls.find((call) => call.sql.includes('UPDATE companies'));
  assert.equal(update.values[8], false);
});
