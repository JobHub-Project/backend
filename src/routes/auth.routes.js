const express = require('express');
const { rateLimit } = require('express-rate-limit');
const multer = require('multer');
const { createAuthController } = require('../controllers/auth.controller');
const { createAuthEmailController } = require('../controllers/auth-email.controller');
const { createHttpError } = require('../errors/http-error');
const { createAuthMiddleware } = require('../middleware/auth.middleware');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 2,
    fields: 20,
    fieldSize: 10000,
    parts: 25,
  },
});

function uploadErrorMiddleware(error, _req, _res, next) {
  if (!(error instanceof multer.MulterError)) return next(error);

  const message = error.code === 'LIMIT_FILE_SIZE'
    ? 'Uploaded files must be no larger than 5 MB'
    : 'Invalid registration file upload';
  return next(createHttpError(400, message));
}

function createAuthRouter({
  database,
  jwtSecret,
  googleClientId,
  googleTokenVerifier,
  mailer,
  logger,
}) {
  const router = express.Router();
  const controller = createAuthController({
    database,
    jwtSecret,
    googleClientId,
    googleTokenVerifier,
    logger,
  });
  const emailController = createAuthEmailController({ database, mailer, logger });
  const authenticate = createAuthMiddleware(jwtSecret, database);
  const registrationLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { message: 'Too many registration attempts. Try again later.' } },
  });
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, error: { message: 'Too many login attempts. Try again later.' } },
  });

  router.post(
    '/register',
    registrationLimiter,
    upload.fields([{ name: 'cv', maxCount: 1 }, { name: 'logo', maxCount: 1 }]),
    uploadErrorMiddleware,
    controller.register,
  );
  router.post('/login', loginLimiter, controller.login);
  router.get('/google/config', controller.googleConfig);
  router.post('/google', loginLimiter, controller.googleLogin);
  router.get('/me', authenticate, controller.currentUser);
  router.post('/logout', authenticate, controller.logout);
  router.get('/email/config', emailController.emailConfig);
  router.post('/forgot-password', loginLimiter, emailController.forgotPassword);
  router.post('/reset-password', loginLimiter, emailController.resetPassword);
  router.post('/request-email-verification', authenticate, registrationLimiter, emailController.requestEmailVerification);
  router.post('/verify-email', loginLimiter, emailController.verifyEmail);

  return router;
}

module.exports = { createAuthRouter };
