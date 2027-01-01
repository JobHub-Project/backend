require('dotenv').config();

const bcrypt = require('bcryptjs');
const { loadConfig } = require('../src/config/env');
const { createPool } = require('../src/config/db');

const ADMIN = {
  fullName: (process.env.ADMIN_NAME || 'Administrator').trim(),
  email: (process.env.ADMIN_EMAIL || '').trim(),
};

async function main() {
  const password = process.env.ADMIN_PASSWORD;

  if (!ADMIN.email) {
    throw new Error('ADMIN_EMAIL is required.');
  }

  if (!password) {
    throw new Error('ADMIN_PASSWORD is required.');
  }

  if (
    password.length < 8 ||
    Buffer.byteLength(password, 'utf8') > 72 ||
    !/\d/.test(password)
  ) {
    throw new Error(
      'Password must be at least 8 characters, include a number, and be no longer than 72 bytes.',
    );
  }

  const config = loadConfig();
  const database = createPool(config.database);
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [ADMIN.email],
    );

    if (existing.rows.length > 0) {
      throw new Error(
        'This email already exists. No account was changed.',
      );
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const result = await client.query(
      `INSERT INTO users (full_name, email, password_hash, role)
       VALUES ($1, $2, $3, 'admin')
       RETURNING id, full_name, email, role, status`,
      [ADMIN.fullName, ADMIN.email, passwordHash],
    );

    await client.query('COMMIT');

    const admin = result.rows[0];

    console.log('Admin account created successfully.');
    console.log(`ID: ${admin.id}`);
    console.log(`Name: ${admin.full_name}`);
    console.log(`Email: ${admin.email}`);
    console.log(`Role: ${admin.role}`);
    console.log(`Status: ${admin.status}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await database.end();
  }
}

main().catch((error) => {
  console.error('Admin creation failed:', error.message);
  process.exitCode = 1;
});
