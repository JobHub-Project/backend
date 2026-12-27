const jwt = require('jsonwebtoken');
const { toFrontendRole } = require('../auth/roles');

function createAuthMiddleware(jwtSecret, database) {
  if (typeof jwtSecret !== 'string' || Buffer.byteLength(jwtSecret, 'utf8') < 32) {
    throw new Error('A JWT secret of at least 32 bytes is required');
  }
  if (!database || typeof database.query !== 'function') {
    throw new TypeError('A database pool is required to validate authenticated sessions');
  }

  return async function authMiddleware(req, res, next) {
    const authorization = req.get('authorization') || '';
    const [scheme, token, ...extra] = authorization.split(' ');

    if (scheme !== 'Bearer' || !token || extra.length > 0) {
      return res.status(401).json({
        success: false,
        error: { message: 'A valid bearer token is required' },
      });
    }

    let payload;
    try {
      payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    } catch (_error) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid or expired token' },
      });
    }

    const role = toFrontendRole(payload.role);
    if (!/^[1-9]\d*$/.test(String(payload.sub || '')) || !role || !payload.jti) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid or expired token' },
      });
    }

    const revoked = await database.query(
      'SELECT 1 FROM revoked_tokens WHERE jti = $1 AND expires_at > CURRENT_TIMESTAMP',
      [payload.jti],
    );
    if (revoked.rows.length) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid or expired token' },
      });
    }

    const currentUser = await database.query(
      'SELECT role, status FROM users WHERE id = $1',
      [Number(payload.sub)],
    );
    const currentRole = toFrontendRole(currentUser.rows[0]?.role);
    if (!currentUser.rows[0] || currentUser.rows[0].status !== 'active' || currentRole !== role) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid or expired token' },
      });
    }

    req.user = { ...payload, sub: String(payload.sub), role: currentRole };
    return next();
  };
}

function requireRoles(...allowedRoles) {
  const normalizedRoles = allowedRoles.map(toFrontendRole);
  if (normalizedRoles.length === 0 || normalizedRoles.some((role) => !role)) {
    throw new Error('At least one valid role is required');
  }
  const roleSet = new Set(normalizedRoles);

  return function roleMiddleware(req, res, next) {
    if (!req.user || !roleSet.has(toFrontendRole(req.user.role))) {
      return res.status(403).json({
        success: false,
        error: { message: 'You do not have permission to access this resource' },
      });
    }

    return next();
  };
}

module.exports = { createAuthMiddleware, requireRoles };
