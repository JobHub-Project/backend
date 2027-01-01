const { isIP } = require('node:net');

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5500',
  'http://127.0.0.1:5500',
  'http://localhost:5501',
  'http://127.0.0.1:5501',
];

function requiredValue(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

function parsePort(value, name) {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be an integer between 1 and 65535`);
  }

  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535`);
  }

  return port;
}

function parseCorsOrigins(value) {
  const origins = value === undefined
    ? DEFAULT_CORS_ORIGINS
    : value.split(',').map((origin) => origin.trim()).filter(Boolean);

  for (const origin of origins) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS contains an invalid origin: ${origin}`);
    }

    if (!['http:', 'https:'].includes(parsedOrigin.protocol) || parsedOrigin.origin !== origin) {
      throw new Error(`CORS_ORIGINS entries must be HTTP or HTTPS origins without paths: ${origin}`);
    }
  }

  return [...new Set(origins)];
}

function parseTrustedProxies(value) {
  if (value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return false;
  }
  if (typeof value !== 'string') {
    throw new Error('TRUST_PROXY must be a comma-separated list of IP addresses');
  }

  const addresses = value.split(',').map((address) => address.trim());
  if (addresses.some((address) => isIP(address) === 0)) {
    throw new Error('TRUST_PROXY must be a comma-separated list of IP addresses');
  }

  return Object.freeze(addresses);
}

function loadConfig(env = process.env) {
  const port = parsePort(env.PORT || '5000', 'PORT');
  const jwtSecret = requiredValue(env, 'JWT_SECRET');
  if (Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new Error('JWT_SECRET must be at least 32 bytes long');
  }

  let database;
  if (env.DATABASE_URL && env.DATABASE_URL.trim()) {
    let databaseUrl;
    try {
      databaseUrl = new URL(env.DATABASE_URL);
    } catch {
      throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL');
    }

    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol)) {
      throw new Error('DATABASE_URL must use the postgres or postgresql protocol');
    }
    if (!databaseUrl.hostname || databaseUrl.pathname.length < 2) {
      throw new Error('DATABASE_URL must include a PostgreSQL host and database name');
    }
    database = { connectionString: env.DATABASE_URL.trim() };
  } else {
    database = {
      host: requiredValue(env, 'DB_HOST'),
      port: parsePort(requiredValue(env, 'DB_PORT'), 'DB_PORT'),
      database: requiredValue(env, 'DB_NAME'),
      user: requiredValue(env, 'DB_USER'),
      password: requiredValue(env, 'DB_PASSWORD'),
    };
  }

  return Object.freeze({
    port,
    jwtSecret,
    googleClientId: typeof env.GOOGLE_CLIENT_ID === 'string' && env.GOOGLE_CLIENT_ID.trim()
      ? env.GOOGLE_CLIENT_ID.trim()
      : null,
    appBaseUrl: typeof env.APP_BASE_URL === 'string' && env.APP_BASE_URL.trim()
      ? env.APP_BASE_URL.trim()
      : 'http://localhost:5500',
    resendApiKey: typeof env.RESEND_API_KEY === 'string' && env.RESEND_API_KEY.trim()
      ? env.RESEND_API_KEY.trim()
      : null,
    emailFrom: typeof env.EMAIL_FROM === 'string' && env.EMAIL_FROM.trim()
      ? env.EMAIL_FROM.trim()
      : null,
    stripeSecretKey: typeof env.STRIPE_SECRET_KEY === 'string' && env.STRIPE_SECRET_KEY.trim()
      ? env.STRIPE_SECRET_KEY.trim()
      : null,
    stripeWebhookSecret: typeof env.STRIPE_WEBHOOK_SECRET === 'string' && env.STRIPE_WEBHOOK_SECRET.trim()
      ? env.STRIPE_WEBHOOK_SECRET.trim()
      : null,
    stripePriceIds: Object.freeze({
      premium: typeof env.STRIPE_PRICE_PREMIUM === 'string' && env.STRIPE_PRICE_PREMIUM.trim()
        ? env.STRIPE_PRICE_PREMIUM.trim()
        : null,
      business: typeof env.STRIPE_PRICE_BUSINESS === 'string' && env.STRIPE_PRICE_BUSINESS.trim()
        ? env.STRIPE_PRICE_BUSINESS.trim()
        : null,
    }),
    database: Object.freeze(database),
    corsOrigins: Object.freeze(parseCorsOrigins(env.CORS_ORIGINS)),
    trustProxy: parseTrustedProxies(env.TRUST_PROXY),
  });
}

module.exports = { loadConfig };
