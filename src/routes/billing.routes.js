const express = require('express');
const { createBillingController } = require('../controllers/billing.controller');

function createBillingRouter(options, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createBillingController(options);
  const member = [authenticate, requireRoles('student', 'employer')];

  router.get('/plans', ...member, controller.listPlans);
  router.get('/subscriptions/me', ...member, controller.getMySubscription);
  router.post('/subscriptions/checkout', ...member, controller.createCheckoutSession);
  router.post('/subscriptions/cancel', ...member, controller.cancelSubscription);
  router.get('/payments/history', ...member, controller.listPaymentHistory);
  router.get('/payments/:id', ...member, controller.getPayment);
  router.post('/checkout', ...member, controller.createCheckoutSession);

  return { router, handleWebhook: controller.handleWebhook, controller };
}

module.exports = { createBillingRouter };
