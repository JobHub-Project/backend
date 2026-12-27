const express = require('express');
const { createDashboardController } = require('../controllers/dashboard.controller');

function createDashboardRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createDashboardController(database);

  router.get('/', authenticate, requireRoles('employer'), controller.employerDashboard);

  return router;
}

module.exports = { createDashboardRouter };
