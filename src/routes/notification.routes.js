const express = require('express');
const { createNotificationController } = require('../controllers/notification.controller');

function createNotificationRouter(database) {
  const router = express.Router();
  const controller = createNotificationController(database);
  router.get('/', controller.listMine);
  router.put('/read-all', controller.markAllRead);
  return router;
}

module.exports = { createNotificationRouter };
