const express = require('express');
const { createProfileController } = require('../controllers/profile.controller');

function createProfileRouter(database) {
  const router = express.Router();
  const controller = createProfileController(database);
  router.get('/', controller.getProfile);
  router.put('/', controller.updateProfile);
  return router;
}

module.exports = { createProfileRouter };
