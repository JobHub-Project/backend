const express = require('express');
const { createApplicationController } = require('../controllers/application.controller');

function createApplicationRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createApplicationController(database);

  router.get('/me', authenticate, requireRoles('student'), controller.listMine);
  router.post('/job/:jobId', authenticate, requireRoles('student'), controller.apply);
  router.get('/job/:jobId', authenticate, requireRoles('employer'), controller.listForJob);
  router.get('/:id/cv', authenticate, requireRoles('student', 'employer'), controller.downloadCv);
  router.post('/:id/withdraw', authenticate, requireRoles('student'), controller.withdraw);
  router.patch('/:id/status', authenticate, requireRoles('employer'), controller.updateStatus);

  return router;
}

module.exports = { createApplicationRouter };
