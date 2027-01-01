require('dotenv').config();

const bcrypt = require('bcryptjs');
const { loadConfig } = require('../src/config/env');
const { createPool } = require('../src/config/db');

async function main() {
  const password = process.env.ADMIN_PASSWORD;

  if (!password || password.length < 12 ||
      Buffer.byteLength(password, 'utf8') > 72 ||
      !/\d/.test(password)) {
    throw new Error(
      'Password must be at least 12 characters, include a number, and be no longer than 72 bytes.'
    );
  }

  const database = createPool(loadConfig().database);

  try {
    const hash = await bcrypt.hash(password, 12);

    const result = await database.query(
      `UPDATE users
       SET password_hash = $1
       WHERE LOWER(email) = LOWER($2)
         AND role = 'admin'
       RETURNING id, email, role`,
      [hash, 'setha.chan@fellow.passerellesnumeriques.org']
    );

    if (result.rowCount !== 1) {
      throw new Error('Expected exactly one Admin account.');
    }

    console.log('Admin password updated successfully.');
    console.log('Admin ID:', result.rows[0].id);
    console.log('Role:', result.rows[0].role);
  } finally {
    await database.end();
  }
}

main().catch(error => {
  console.error('Password reset failed:', error.message);
  process.exitCode = 1;
});
