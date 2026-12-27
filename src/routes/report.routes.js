const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { createReportController } = require('../controllers/report.controller');

function createReportRouter(database) {
  const router = express.Router();
  const controller = createReportController(database);
  const reportLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { message: 'Too many job reports. Try again later.' } },
  });

  router.post('/jobs/:jobId', reportLimiter, controller.create);

  return router;
}

module.exports = { createReportRouter };
