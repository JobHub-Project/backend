const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config/env');

const validEnvironment = {
  PORT: '5000',
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_NAME: 'jobhub',
  DB_USER: 'postgres',
  DB_PASSWORD: 'test-password',
  JWT_SECRET: 'a-test-jwt-secret-that-is-at-least-32-bytes',
  CORS_ORIGINS: 'http://localhost:5500,http://127.0.0.1:5500',
};

test('loads validated PostgreSQL, JWT, port, and CORS configuration', () => {
  const config = loadConfig(validEnvironment);

  assert.equal(config.port, 5000);
  assert.equal(config.database.host, '127.0.0.1');
  assert.equal(config.database.port, 5432);
  assert.equal(config.jwtSecret, validEnvironment.JWT_SECRET);
  assert.equal(config.googleClientId, null);
  assert.equal(config.trustProxy, false);
  assert.deepEqual(config.corsOrigins, [
    'http://localhost:5500',
    'http://127.0.0.1:5500',
  ]);
});

test('trusts only explicitly configured proxy IP addresses', () => {
  const config = loadConfig({
    ...validEnvironment,
    TRUST_PROXY: '172.31.46.70,127.0.0.1',
  });

  assert.deepEqual(config.trustProxy, ['172.31.46.70', '127.0.0.1']);
  assert.throws(
    () => loadConfig({ ...validEnvironment, TRUST_PROXY: '*' }),
    /TRUST_PROXY must be a comma-separated list of IP addresses/,
  );
});

test('loads an optional Google OAuth client ID', () => {
  const config = loadConfig({ ...validEnvironment, GOOGLE_CLIENT_ID: '  public-client-id  ' });
  assert.equal(config.googleClientId, 'public-client-id');
});

test('accepts a PostgreSQL connection URL without exposing it in other config fields', () => {
  const { DB_HOST: _host, DB_PORT: _port, DB_NAME: _name, DB_USER: _user, DB_PASSWORD: _password, ...environment } = validEnvironment;
  const config = loadConfig({
    ...environment,
    DATABASE_URL: 'postgresql://user:password@localhost:5432/jobhub',
  });

  assert.equal(config.database.connectionString, 'postgresql://user:password@localhost:5432/jobhub');
});

test('rejects invalid required configuration', () => {
  assert.throws(
    () => loadConfig({ ...validEnvironment, JWT_SECRET: 'short' }),
    /JWT_SECRET must be at least 32 bytes long/,
  );
  assert.throws(
    () => loadConfig({ ...validEnvironment, DB_PORT: '70000' }),
    /DB_PORT must be an integer between 1 and 65535/,
  );
  assert.throws(
    () => loadConfig({ ...validEnvironment, CORS_ORIGINS: 'http://localhost:5500/path' }),
    /CORS_ORIGINS entries must be HTTP or HTTPS origins without paths/,
  );
});
