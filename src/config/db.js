const { Pool } = require('pg');

function createPool(databaseConfig) {
  return new Pool(databaseConfig);
}

module.exports = { createPool };
