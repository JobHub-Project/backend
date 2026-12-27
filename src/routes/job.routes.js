const express = require('express');
const { createJobController } = require('../controllers/job.controller');

function createJobRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createJobController(database);
  const employer = [authenticate, requireRoles('employer')];

  router.get('/', controller.listPublic);
  router.get('/mine', ...employer, controller.listMine);
  router.get('/mine/:id', ...employer, controller.getMine);
  router.post('/starter', ...employer, controller.createStarterJobs);
  router.get('/:id', controller.getPublic);
  router.post('/', ...employer, controller.create);
  router.put('/:id', ...employer, controller.update);
  router.delete('/:id', ...employer, controller.remove);

  return router;
}

module.exports = { createJobRouter };
