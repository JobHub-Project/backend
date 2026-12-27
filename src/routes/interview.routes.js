const express = require('express');
const { createInterviewController } = require('../controllers/interview.controller');

function createInterviewRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createInterviewController(database);

  router.get('/', authenticate, requireRoles('student', 'employer'), controller.list);
  router.post('/', authenticate, requireRoles('employer'), controller.create);
  router.patch('/:id/cancel', authenticate, requireRoles('employer'), controller.cancel);

  return router;
}

module.exports = { createInterviewRouter };
