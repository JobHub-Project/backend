const express = require('express');
const { createSavedController } = require('../controllers/saved.controller');

function createSavedRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createSavedController(database);
  const student = [authenticate, requireRoles('student')];

  router.get('/', ...student, controller.list);
  router.post('/:jobId', ...student, controller.save);
  router.delete('/:jobId', ...student, controller.remove);

  return router;
}

module.exports = { createSavedRouter };
