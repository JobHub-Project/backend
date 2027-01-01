const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const { createHttpError } = require('../errors/http-error');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_BYTES = 72;
const EMAIL_NOT_CONFIGURED_MESSAGE = 'Email delivery is currently unavailable. Please contact the site administrator.';

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function createAuthEmailController({ database, mailer, logger = console }) {
  function emailNotConfigured(res) {
    return res.status(503).json({
      success: false,
      error: { message: EMAIL_NOT_CONFIGURED_MESSAGE },
    });
  }

  function emailConfig(_req, res) {
    return res.status(200).json({
      success: true,
      enabled: Boolean(mailer && mailer.isConfigured()),
    });
  }

  async function issueToken(userId, purpose, ttlMs, rawToken = crypto.randomBytes(32).toString('hex')) {
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + ttlMs);
    await database.query(
      `INSERT INTO email_action_tokens (user_id, purpose, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [userId, purpose, tokenHash, expiresAt],
    );
    return rawToken;
  }

  async function forgotPassword(req, res) {
    const rawEmail = req.body?.email;
    if (typeof rawEmail !== 'string' || !EMAIL_PATTERN.test(rawEmail.trim())) {
      throw createHttpError(400, 'Enter a valid email address');
    }
    if (!mailer || !mailer.isConfigured()) {
      return emailNotConfigured(res);
    }

    const email = rawEmail.trim().toLowerCase();
    const userResult = await database.query(
      `SELECT id, full_name, email, status
       FROM users
       WHERE LOWER(email) = $1
       LIMIT 1`,
      [email],
    );
    const user = userResult.rows[0];
    if (user && user.status === 'active') {
      const token = await issueToken(user.id, 'password_reset', 60 * 60 * 1000);
      const code = crypto.randomInt(10_000_000, 100_000_000).toString();
      await issueToken(user.id, 'password_reset', 60 * 60 * 1000, code);
      const resetUrl = `${mailer.appBaseUrl}/pages/reset-password.html?token=${encodeURIComponent(token)}`;
      try {
        await mailer.sendEmail({
          to: user.email,
          subject: 'Reset your JobHub password',
          text: `Hello ${user.full_name},\n\nReset your JobHub password using this link (expires in 1 hour):\n${resetUrl}\n\nOr enter this one-time reset code on the reset page (expires in 1 hour): ${code}\n\nIf you did not request this, you can ignore this email.`,
          html: `<p>Hello ${user.full_name},</p><p>Reset your JobHub password using the link below (expires in 1 hour):</p><p><a href="${resetUrl}">Reset Password</a></p><p>Or enter this one-time reset code on the reset page (expires in 1 hour): <strong>${code}</strong></p><p>If you did not request this, you can ignore this email.</p>`,
        });
      } catch (error) {
        logger.error('Failed to send password reset email:', error);
      }
    }

    return res.status(200).json({
      success: true,
      message: 'If that account exists, a password reset link and one-time code have been sent.',
    });
  }

  async function resetPassword(req, res) {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

    const hasToken = token.length > 0;
    const hasCode = code.length > 0;
    if (
      hasToken === hasCode ||
      (hasToken && (token.length < 32 || token.length > 256)) ||
      (hasCode && !/^\d{8}$/.test(code))
    ) {
      throw createHttpError(400, 'Invalid or expired reset token');
    }
    if (
      password.length < PASSWORD_MIN_LENGTH ||
      Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES ||
      !/\d/.test(password)
    ) {
      throw createHttpError(400, 'Password must be 8–72 characters and include a number');
    }
    if (password !== confirmPassword) {
      throw createHttpError(400, 'Passwords do not match');
    }

    const tokenHash = hashToken(hasToken ? token : code);
    const passwordHash = await bcrypt.hash(password, 12);
    const client = await database.connect();
    let transactionStarted = false;
    try {
      await client.query('BEGIN');
      transactionStarted = true;
      const consumed = await client.query(
        `UPDATE email_action_tokens
         SET used_at = CURRENT_TIMESTAMP
         WHERE token_hash = $1
           AND purpose = 'password_reset'
           AND used_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP
         RETURNING user_id`,
        [tokenHash],
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        throw createHttpError(400, 'Invalid or expired reset token');
      }

      await client.query(
        `UPDATE email_action_tokens
         SET used_at = CURRENT_TIMESTAMP
         WHERE user_id = $1
           AND purpose = 'password_reset'
           AND used_at IS NULL`,
        [consumed.rows[0].user_id],
      );
      await client.query(
        `UPDATE users
         SET password_hash = $1
         WHERE id = $2 AND status = 'active'`,
        [passwordHash, consumed.rows[0].user_id],
      );
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(200).json({
        success: true,
        message: 'Your password has been reset. You can now sign in.',
      });
    } catch (error) {
      if (transactionStarted) {
        try { await client.query('ROLLBACK'); } catch (_e) {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function requestEmailVerification(req, res) {
    if (!mailer || !mailer.isConfigured()) {
      return emailNotConfigured(res);
    }

    const result = await database.query(
      `SELECT id, full_name, email, email_verified_at
       FROM users
       WHERE id = $1 AND status = 'active'
       LIMIT 1`,
      [Number(req.user.sub)],
    );
    const user = result.rows[0];
    if (!user) throw createHttpError(404, 'Account not found');
    if (user.email_verified_at) {
      return res.status(200).json({
        success: true,
        alreadyVerified: true,
        message: 'Your email address is already verified.',
      });
    }

    const token = await issueToken(user.id, 'email_verify', 24 * 60 * 60 * 1000);
    const verifyUrl = `${mailer.appBaseUrl}/pages/verify-email.html?token=${encodeURIComponent(token)}`;
    await mailer.sendEmail({
      to: user.email,
      subject: 'Verify your JobHub email',
      text: `Hello ${user.full_name},\n\nVerify your JobHub email address using this link (expires in 24 hours):\n${verifyUrl}`,
      html: `<p>Hello ${user.full_name},</p><p>Verify your JobHub email address using the link below (expires in 24 hours):</p><p><a href="${verifyUrl}">Verify Email</a></p>`,
    });

    return res.status(200).json({
      success: true,
      message: 'Verification email sent. Check your inbox.',
    });
  }

  async function verifyEmail(req, res) {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token || token.length < 32 || token.length > 256) {
      throw createHttpError(400, 'Invalid or expired verification token');
    }

    const tokenHash = hashToken(token);
    const client = await database.connect();
    let transactionStarted = false;
    try {
      await client.query('BEGIN');
      transactionStarted = true;
      const consumed = await client.query(
        `UPDATE email_action_tokens
         SET used_at = CURRENT_TIMESTAMP
         WHERE token_hash = $1
           AND purpose = 'email_verify'
           AND used_at IS NULL
           AND expires_at > CURRENT_TIMESTAMP
         RETURNING user_id`,
        [tokenHash],
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        throw createHttpError(400, 'Invalid or expired verification token');
      }

      await client.query(
        `UPDATE users
         SET email_verified_at = CURRENT_TIMESTAMP
         WHERE id = $1`,
        [consumed.rows[0].user_id],
      );
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(200).json({
        success: true,
        message: 'Email verified successfully.',
      });
    } catch (error) {
      if (transactionStarted) {
        try { await client.query('ROLLBACK'); } catch (_e) {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    emailConfig,
    forgotPassword,
    resetPassword,
    requestEmailVerification,
    verifyEmail,
  };
}

module.exports = { createAuthEmailController, hashToken };
