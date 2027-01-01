const express = require('express');
const { createBillingController } = require('../controllers/billing.controller');

function createBillingRouter(options, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createBillingController(options);
  const member = [authenticate, requireRoles('student', 'employer')];

  router.get('/plans', ...member, controller.listPlans);
  router.post('/checkout', ...member, controller.createCheckoutSession);

  return { router, handleWebhook: controller.handleWebhook };
}

module.exports = { createBillingRouter };
