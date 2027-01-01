const express = require('express');
const multer = require('multer');
const { createCompanyController } = require('../controllers/company.controller');
const { createHttpError } = require('../errors/http-error');

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
});

function logoUploadErrorMiddleware(error, _req, _res, next) {
  if (!(error instanceof multer.MulterError)) return next(error);
  const message = error.code === 'LIMIT_FILE_SIZE'
    ? 'Company logo must be no larger than 5 MB'
    : 'Invalid company logo upload';
  return next(createHttpError(400, message));
}

function createCompanyRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createCompanyController(database);

  router.get('/', controller.list);
  router.get('/me', authenticate, requireRoles('employer'), controller.getMine);
  router.put('/me', authenticate, requireRoles('employer'), controller.updateMine);
  router.post(
    '/me/logo',
    authenticate,
    requireRoles('employer'),
    logoUpload.single('logo'),
    logoUploadErrorMiddleware,
    controller.uploadMyLogo,
  );
  router.get('/:id/logo', controller.getLogo);
  router.get('/:id', controller.getById);

  return router;
}

module.exports = { createCompanyRouter };
