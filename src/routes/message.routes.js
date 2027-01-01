const express = require('express');
const { createMessageController } = require('../controllers/message.controller');

function createMessageRouter(database, { authenticate, requireRoles }) {
  const router = express.Router();
  const controller = createMessageController(database);
  const participant = [authenticate, requireRoles('student', 'employer')];

  router.get('/threads', ...participant, controller.listThreads);
  router.get('/', ...participant, controller.getConversation);
  router.post('/', ...participant, controller.create);

  return router;
}

module.exports = { createMessageRouter };
