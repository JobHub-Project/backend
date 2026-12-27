const { createHttpError } = require('../errors/http-error');

function text(value, label, { required = true, maxLength = 4000 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw createHttpError(400, `${label} is required`);
    return null;
  }
  if (typeof value !== 'string') throw createHttpError(400, `${label} must be text`);

  const normalized = value.trim();
  if (!normalized && required) throw createHttpError(400, `${label} is required`);
  if (normalized.length > maxLength) {
    throw createHttpError(400, `${label} must be no longer than ${maxLength} characters`);
  }
  return normalized || null;
}

function id(value, label = 'ID') {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw createHttpError(400, `${label} must be a positive integer`);
  }
  return parsed;
}

function pagination(query = {}) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(page) || page < 1) throw createHttpError(400, 'Page must be a positive integer');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw createHttpError(400, 'Limit must be an integer between 1 and 100');
  }
  return { page, limit, offset: (page - 1) * limit };
}

function url(value, label, { required = false, maxLength = 1000 } = {}) {
  const normalized = text(value, label, { required, maxLength });
  if (!normalized) return null;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw createHttpError(400, `${label} must be a valid http or https URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname) {
    throw createHttpError(400, `${label} must be a valid http or https URL`);
  }
  return parsed.href;
}

module.exports = { id, pagination, text, url };
