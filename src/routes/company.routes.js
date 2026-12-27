const express = require('express');
const { createCompanyController } = require('../controllers/company.controller');

function createCompanyRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createCompanyController(database);

  router.get('/', controller.list);
  router.get('/me', authenticate, requireRoles('employer'), controller.getMine);
  router.put('/me', authenticate, requireRoles('employer'), controller.updateMine);
  router.get('/:id/logo', controller.getLogo);
  router.get('/:id', controller.getById);

  return router;
}

module.exports = { createCompanyRouter };
