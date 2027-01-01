const express = require('express');
const multer = require('multer');
const { createProfileController } = require('../controllers/profile.controller');
const { createHttpError } = require('../errors/http-error');

const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },
});

function photoUploadErrorMiddleware(error, _req, _res, next) {
  if (!(error instanceof multer.MulterError)) return next(error);
  const message = error.code === 'LIMIT_FILE_SIZE'
    ? 'Profile photo must be no larger than 5 MB'
    : 'Invalid profile photo upload';
  return next(createHttpError(400, message));
}

function createProfilePhotoRouter(database) {
  const router = express.Router();
  const controller = createProfileController(database);
  router.get('/', controller.getPhoto);
  router.post('/', photoUpload.single('profilePicture'), photoUploadErrorMiddleware, controller.uploadPhoto);
  return router;
}

module.exports = { createProfilePhotoRouter };
