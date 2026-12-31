const cors = require('cors');
const express = require('express');
const { createApplicationRouter } = require('./routes/application.routes');
const { createAdminRouter } = require('./routes/admin.routes');
const { createCompanyRouter } = require('./routes/company.routes');
const { createAuthRouter } = require('./routes/auth.routes');
const { createDashboardRouter } = require('./routes/dashboard.routes');
const { createHealthRouter } = require('./routes/health.routes');
const { createInterviewRouter } = require('./routes/interview.routes');
const { createJobRouter } = require('./routes/job.routes');
const { createMessageRouter } = require('./routes/message.routes');
const { createProfileRouter } = require('./routes/profile.routes');
const { createReportRouter } = require('./routes/report.routes');
const { createSavedRouter } = require('./routes/saved.routes');
const { createAuthMiddleware, requireRoles } = require('./middleware/auth.middleware');
const { errorMiddleware, notFoundMiddleware } = require('./middleware/error.middleware');

function createApp({
  database,
  jwtSecret,
  googleClientId,
  googleTokenVerifier,
  corsOrigins = [],
  trustProxy = false,
  logger = console,
}) {
  if (!database || typeof database.query !== 'function') {
    throw new TypeError('A PostgreSQL-compatible database pool is required');
  }

  const allowedOrigins = new Set(corsOrigins);
  const app = express();
  const authenticate = createAuthMiddleware(jwtSecret, database);
  const authorizeRoles = (...roles) => requireRoles(...roles);
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  app.use(cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.has(origin));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '1mb' }));

  app.use('/api/health', createHealthRouter(database, logger));
  app.use('/api/auth', createAuthRouter({
    database,
    jwtSecret,
    googleClientId,
    googleTokenVerifier,
    logger,
  }));
  app.use('/api/profile', authenticate, authorizeRoles('student'), createProfileRouter(database));
  app.use('/api/companies', createCompanyRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/jobs', createJobRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/applications', createApplicationRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/saved', createSavedRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/messages', createMessageRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/interviews', createInterviewRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/admin', createAdminRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use('/api/reports', createReportRouter(database));
  app.use('/api/dashboard', createDashboardRouter(database, {
    authenticate,
    requireRoles: authorizeRoles,
  }));
  app.use(notFoundMiddleware);
  app.use(errorMiddleware);

  return app;
}

module.exports = { createApp };
