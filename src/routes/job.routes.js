const express = require('express');
const { createJobController } = require('../controllers/job.controller');

function createJobRouter(database, { authenticate, requireRoles, promoteJob }) {
  const router = express.Router();
  const controller = createJobController(database);
  const employer = [authenticate, requireRoles('employer')];
  const student = [authenticate, requireRoles('student')];

  router.get('/', controller.listPublic);
  router.get('/recommended', ...student, controller.listRecommended);
  router.get('/mine', ...employer, controller.listMine);
  router.get('/mine/:id', ...employer, controller.getMine);
  router.post('/starter', ...employer, controller.createStarterJobs);
  if (promoteJob) router.post('/:id/promote', ...employer, promoteJob);
  router.get('/:id', controller.getPublic);
  router.post('/', ...employer, controller.create);
  router.put('/:id', ...employer, controller.update);
  router.delete('/:id', ...employer, controller.remove);

  return router;
}

module.exports = { createJobRouter };
