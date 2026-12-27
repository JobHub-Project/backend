const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { createPool } = require('../src/config/db');

test('creates a node-postgres pool from validated database settings', async () => {
  const pool = createPool({
    host: '127.0.0.1',
    port: 5432,
    database: 'jobhub',
    user: 'test-user',
    password: 'test-password',
  });

  try {
    assert.ok(pool instanceof Pool);
    assert.equal(pool.options.host, '127.0.0.1');
    assert.equal(pool.options.port, 5432);
    assert.equal(typeof pool.query, 'function');
  } finally {
    await pool.end();
  }
});
