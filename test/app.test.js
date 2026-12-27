const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { errorMiddleware } = require('../src/middleware/error.middleware');

const JWT_SECRET = 'backend-app-test-jwt-secret-with-32-bytes';

async function withServer(t, database) {
  const app = createApp({
    database,
    jwtSecret: JWT_SECRET,
    corsOrigins: ['http://localhost:5500'],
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

test('health endpoint reports a reachable database and permits configured CORS origins', async (t) => {
  const calls = [];
  const baseUrl = await withServer(t, {
    async query(sql) {
      calls.push(sql);
      return { rows: [{ '?column?': 1 }] };
    },
  });

  const response = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'http://localhost:5500' },
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5500');
  assert.deepEqual(await response.json(), {
    success: true,
    status: 'ok',
    database: 'connected',
  });
  assert.deepEqual(calls, ['SELECT 1']);
});

test('health endpoint returns a non-sensitive unavailable response when PostgreSQL fails', async (t) => {
  const baseUrl = await withServer(t, {
    async query() {
      throw new Error('private database diagnostic');
    },
  });

  const response = await fetch(`${baseUrl}/api/health`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    success: false,
    status: 'unavailable',
    error: { message: 'Database unavailable' },
  });
});

test('unknown routes return a centralized JSON 404 response', async (t) => {
  const baseUrl = await withServer(t, { async query() { return { rows: [] }; } });
  const response = await fetch(`${baseUrl}/api/not-found`);

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    success: false,
    error: { message: 'Route not found' },
  });
});

test('malformed JSON requests use the centralized client-error response', async (t) => {
  const baseUrl = await withServer(t, { async query() { return { rows: [] }; } });
  const response = await fetch(`${baseUrl}/api/health`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"invalid":',
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.success, false);
  assert.equal(typeof body.error.message, 'string');
});

test('central error middleware hides internal server error details', () => {
  const originalConsoleError = console.error;
  const response = {
    statusCode: null,
    body: null,
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };

  try {
    console.error = () => {};
    errorMiddleware(new Error('sensitive internal detail'), {}, response, () => {});
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.body, {
    success: false,
    error: { message: 'Internal server error' },
  });
});
