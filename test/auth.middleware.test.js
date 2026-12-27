const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createAuthMiddleware, requireRoles } = require('../src/middleware/auth.middleware');

const secret = 'a-test-jwt-secret-that-is-at-least-32-bytes';

function responseRecorder() {
  return {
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
}

test('authentication middleware verifies a bearer token and exposes normalized claims', async () => {
  const token = jwt.sign({ sub: '42', role: 'student' }, secret, {
    algorithm: 'HS256',
    jwtid: '8d8f0d1e-0c70-47bb-9220-97a4a351b378',
  });
  const req = { get: () => `Bearer ${token}` };
  const res = responseRecorder();
  let nextCalled = false;

  const middleware = createAuthMiddleware(secret, {
    async query(sql) {
      return sql.includes('SELECT role, status FROM users')
        ? { rows: [{ role: 'job_seeker', status: 'active' }] }
        : { rows: [] };
    },
  });
  await middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.user.sub, '42');
  assert.equal(req.user.role, 'student');
});

test('authentication middleware rejects inactive accounts and changed database roles', async () => {
  const token = jwt.sign({ sub: '42', role: 'student' }, secret, {
    algorithm: 'HS256',
    jwtid: 'active-session',
  });
  for (const currentUser of [
    { role: 'job_seeker', status: 'inactive' },
    { role: 'employer', status: 'active' },
    null,
  ]) {
    const middleware = createAuthMiddleware(secret, {
      async query(sql) {
        if (sql.includes('SELECT role, status FROM users')) {
          return { rows: currentUser ? [currentUser] : [] };
        }
        return { rows: [] };
      },
    });
    const req = { get: () => `Bearer ${token}` };
    const res = responseRecorder();
    let nextCalled = false;

    await middleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  }
});

test('authentication middleware rejects missing and invalid tokens', async () => {
  const middleware = createAuthMiddleware(secret, { async query() { return { rows: [] }; } });

  for (const authorization of ['', 'Bearer invalid-token']) {
    const req = { get: () => authorization };
    const res = responseRecorder();
    let nextCalled = false;

    await middleware(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
  }
});

test('role middleware only allows a user with an explicitly permitted role', () => {
  const middleware = requireRoles('employer', 'admin');
  const allowedResponse = responseRecorder();
  const deniedResponse = responseRecorder();
  let nextCalled = false;

  middleware({ user: { role: 'employer' } }, allowedResponse, () => { nextCalled = true; });
  middleware({ user: { role: 'student' } }, deniedResponse, () => {});

  assert.equal(nextCalled, true);
  assert.equal(deniedResponse.statusCode, 403);
  assert.equal(deniedResponse.body.success, false);
});
