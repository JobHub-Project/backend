require('dotenv').config();

const { loadConfig } = require('./config/env');
const { createPool } = require('./config/db');
const { createMailer } = require('./services/mailer');
const { createApp } = require('./app');

const config = loadConfig();
const database = createPool(config.database);
const mailer = createMailer({
  resendApiKey: config.resendApiKey,
  emailFrom: config.emailFrom,
  appBaseUrl: config.appBaseUrl,
});
const app = createApp({
  database,
  jwtSecret: config.jwtSecret,
  googleClientId: config.googleClientId,
  mailer,
  appBaseUrl: config.appBaseUrl,
  stripeSecretKey: config.stripeSecretKey,
  stripeWebhookSecret: config.stripeWebhookSecret,
  stripePriceIds: config.stripePriceIds,
  corsOrigins: config.corsOrigins,
  trustProxy: config.trustProxy,
});
const server = app.listen(config.port, () => {
  console.log(`JobHub API listening on http://localhost:${config.port}`);
});

database.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error:', error);
});

let isShuttingDown = false;

function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`${signal} received; shutting down JobHub API`);

  server.close(async (error) => {
    if (error) {
      console.error('Failed to close the HTTP server cleanly:', error);
      process.exitCode = 1;
    }

    try {
      await database.end();
    } catch (databaseError) {
      console.error('Failed to close the PostgreSQL pool cleanly:', databaseError);
      process.exitCode = 1;
    }
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

server.on('error', async (error) => {
  console.error('JobHub API server failed:', error);
  process.exitCode = 1;
  try {
    await database.end();
  } catch (databaseError) {
    console.error('Failed to close the PostgreSQL pool after server failure:', databaseError);
  }
});
