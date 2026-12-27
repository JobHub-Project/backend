const express = require('express');
const { createHealthController } = require('../controllers/health.controller');

function createHealthRouter(database, logger) {
  const router = express.Router();
  router.get('/', createHealthController(database, logger));
  return router;
}

module.exports = { createHealthRouter };
