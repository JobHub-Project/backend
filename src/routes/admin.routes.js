const express = require('express');
const { createAdminController } = require('../controllers/admin.controller');

function createAdminRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createAdminController(database);
  const admin = [authenticate, requireRoles('admin')];

  router.get('/dashboard', ...admin, controller.dashboard);
  router.get('/users', ...admin, controller.listUsers);
  router.patch('/users/:id/status', ...admin, controller.updateUserStatus);
  router.get('/companies', ...admin, controller.listCompanies);
  router.patch('/companies/:id/verification', ...admin, controller.updateCompanyVerification);
  router.get('/jobs', ...admin, controller.listJobs);
  router.patch('/jobs/:id/status', ...admin, controller.updateJobStatus);
  router.get('/reports', ...admin, controller.listReports);
  router.patch('/reports/:id/status', ...admin, controller.updateReportStatus);

  return router;
}

module.exports = { createAdminRouter };
