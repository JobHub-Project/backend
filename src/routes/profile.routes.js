const express = require('express');
const multer = require('multer');
const { createProfileController } = require('../controllers/profile.controller');
const { createHttpError } = require('../errors/http-error');

const cvUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
});

function cvUploadErrorMiddleware(error, _req, _res, next) {
  if (!(error instanceof multer.MulterError)) return next(error);
  const message = error.code === 'LIMIT_FILE_SIZE'
    ? 'CV file must be no larger than 5 MB'
    : 'Invalid CV file upload';
  return next(createHttpError(400, message));
}

function createProfileRouter(database) {
  const router = express.Router();
  const controller = createProfileController(database);
  router.get('/', controller.getProfile);
  router.put('/', controller.updateProfile);
  router.post('/cv', cvUpload.single('cv'), cvUploadErrorMiddleware, controller.uploadCv);
  return router;
}

module.exports = { createProfileRouter };
