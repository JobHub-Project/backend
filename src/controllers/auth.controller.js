const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { createHttpError } = require('../errors/http-error');
const { toDatabaseRole, toFrontendRole } = require('../auth/roles');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_BYTES = 72;

function firstValue(body, ...names) {
  for (const name of names) {
    if (body[name] !== undefined) return body[name];
  }
  return undefined;
}

function requiredText(body, names, label, maxLength) {
  const value = firstValue(body, ...names);
  if (typeof value !== 'string' || !value.trim()) {
    throw createHttpError(400, `${label} is required`);
  }

  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw createHttpError(400, `${label} must be no longer than ${maxLength} characters`);
  }
  return normalized;
}

function optionalText(body, names, label, maxLength) {
  const value = firstValue(body, ...names);
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw createHttpError(400, `${label} must be text`);

  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw createHttpError(400, `${label} must be no longer than ${maxLength} characters`);
  }
  return normalized || null;
}

function isAccepted(value) {
  return value === true || value === 'true';
}

function validateConsent(body, field, label) {
  if (!isAccepted(body[field])) {
    throw createHttpError(400, `${label} must be accepted`);
  }
}

function sanitizeFileName(originalName) {
  return originalName
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 255);
}

function hasPrefix(buffer, hex) {
  return buffer.subarray(0, Buffer.from(hex, 'hex').length).equals(Buffer.from(hex, 'hex'));
}

function isValidRegistrationFile(file, fieldName) {
  const extension = file.originalname.toLowerCase().split('.').pop();
  const checks = {
    cv: {
      pdf: {
        mimeType: 'application/pdf',
        valid: (buffer) => buffer.subarray(0, 5).toString() === '%PDF-',
      },
      doc: {
        mimeType: 'application/msword',
        valid: (buffer) => hasPrefix(buffer, 'd0cf11e0a1b11ae1'),
      },
      docx: {
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        valid: (buffer) => hasPrefix(buffer, '504b0304'),
      },
    },
    logo: {
      jpg: {
        mimeType: 'image/jpeg',
        valid: (buffer) => hasPrefix(buffer, 'ffd8ff'),
      },
      jpeg: {
        mimeType: 'image/jpeg',
        valid: (buffer) => hasPrefix(buffer, 'ffd8ff'),
      },
      png: {
        mimeType: 'image/png',
        valid: (buffer) => hasPrefix(buffer, '89504e470d0a1a0a'),
      },
      webp: {
        mimeType: 'image/webp',
        valid: (buffer) => buffer.length >= 12 &&
          buffer.subarray(0, 4).toString() === 'RIFF' &&
          buffer.subarray(8, 12).toString() === 'WEBP',
      },
    },
  };
  const definition = checks[fieldName][extension];
  return Boolean(
    definition &&
    file.mimetype === definition.mimeType &&
    definition.valid(file.buffer)
  );
}

function getRegistrationFile(role, files = {}) {
  const cv = files.cv?.[0];
  const logo = files.logo?.[0];
  const hasCv = cv && (cv.originalname || cv.size > 0);
  const hasLogo = logo && (logo.originalname || logo.size > 0);

  if (hasCv && hasLogo) {
    throw createHttpError(400, 'Upload only the file for your selected account type');
  }
  if (role === 'student' && hasLogo) {
    throw createHttpError(400, 'Company logos can only be uploaded for employer accounts');
  }
  if (role === 'employer' && hasCv) {
    throw createHttpError(400, 'CVs can only be uploaded for student accounts');
  }

  const file = role === 'student' ? (hasCv ? cv : null) : (hasLogo ? logo : null);
  if (!file) return null;

  const fieldName = role === 'student' ? 'cv' : 'logo';
  if (file.size > 5 * 1024 * 1024 || !isValidRegistrationFile(file, fieldName)) {
    const label = fieldName === 'cv' ? 'CV' : 'Company logo';
    throw createHttpError(400, `${label} must be a valid supported file no larger than 5 MB`);
  }

  const fileName = sanitizeFileName(file.originalname);
  if (!fileName) throw createHttpError(400, 'Uploaded file must have a valid filename');

  return {
    fileName,
    mimeType: file.mimetype,
    data: file.buffer,
  };
}

function validateRegistration(body, files) {
  const frontendRole = body.role === 'job_seeker' ? 'student' : body.role;
  if (!['student', 'employer'].includes(frontendRole)) {
    throw createHttpError(400, 'Role must be student or employer');
  }

  const databaseRole = toDatabaseRole(frontendRole);
  const name = requiredText(
    body,
    frontendRole === 'employer' ? ['contactName', 'name', 'full_name'] : ['name', 'full_name'],
    frontendRole === 'employer' ? 'Contact name' : 'Full name',
    150,
  );
  const email = requiredText(body, ['email'], 'Email', 150).toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw createHttpError(400, 'Enter a valid email address');

  const phone = requiredText(body, ['phone'], 'Phone number', 50);
  const password = requiredText(body, ['password'], 'Password', PASSWORD_MAX_BYTES);
  if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
    throw createHttpError(400, 'Password must be no longer than 72 bytes');
  }
  if (password.length < PASSWORD_MIN_LENGTH || !/\d/.test(password)) {
    throw createHttpError(400, 'Password must be at least 8 characters and include a number');
  }

  const confirmPassword = requiredText(body, ['confirmPassword'], 'Password confirmation', 256);
  if (password !== confirmPassword) throw createHttpError(400, 'Passwords do not match');
  validateConsent(body, 'termsAccepted', 'Terms of Service');
  validateConsent(body, 'privacyAccepted', 'Privacy Policy');

  const user = { name, email, phone, password, frontendRole, databaseRole };
  if (frontendRole === 'student') {
    user.studentProfile = {
      educationLevel: requiredText(body, ['educationLevel'], 'Education level', 100),
      school: requiredText(body, ['school'], 'School', 200),
      major: requiredText(body, ['major'], 'Major', 200),
      location: optionalText(body, ['location'], 'Location', 255),
      education: optionalText(body, ['education'], 'Education', 5000),
      skills: optionalText(body, ['skills'], 'Skills', 2000),
      file: getRegistrationFile(frontendRole, files),
    };
  } else {
    const website = optionalText(body, ['website'], 'Website', 255);
    if (website) {
      let parsedWebsite;
      try {
        parsedWebsite = new URL(website);
      } catch {
        throw createHttpError(400, 'Enter a valid http or https company website');
      }
      if (!['http:', 'https:'].includes(parsedWebsite.protocol) || !parsedWebsite.hostname) {
        throw createHttpError(400, 'Enter a valid http or https company website');
      }
    }
    user.companyName = requiredText(body, ['companyName', 'company_name'], 'Company name', 150);
    user.employerProfile = {
      phone,
      website,
      industry: requiredText(body, ['industry'], 'Industry', 150),
      location: requiredText(body, ['address', 'companyLocation'], 'Company address', 255),
      description: requiredText(body, ['description'], 'Company description', 5000),
      file: getRegistrationFile(frontendRole, files),
    };
  }

  return user;
}

function publicUser(row) {
  const role = toFrontendRole(row.role);
  if (!role) throw new Error('User record has an unsupported role');

  const user = {
    id: row.id,
    name: row.full_name,
    email: row.email,
    role,
  };
  if (row.phone) user.phone = row.phone;
  if (row.company_name) user.company_name = row.company_name;
  return user;
}

function createToken(row, jwtSecret) {
  const user = publicUser(row);
  const token = jwt.sign(
    { role: user.role },
    jwtSecret,
    {
      algorithm: 'HS256',
      subject: String(user.id),
      jwtid: crypto.randomUUID(),
      expiresIn: '8h',
    },
  );
  return { token, user };
}

function createAuthController({
  database,
  jwtSecret,
  googleClientId,
  googleTokenVerifier,
  logger = console,
}) {
  const googleClient = googleClientId ? new OAuth2Client(googleClientId) : null;
  const verifyGoogleToken = googleTokenVerifier || (googleClient
    ? async (credential) => {
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: googleClientId,
      });
      return ticket.getPayload();
    }
    : null);

  function googleConfig(_req, res) {
    return res.status(200).json({
      success: true,
      enabled: Boolean(googleClientId),
      clientId: googleClientId || null,
    });
  }

  async function findUserByEmail(email) {
    const result = await database.query(
      `SELECT u.id, u.full_name, u.email, u.role, u.status, u.company_name,
              COALESCE(sp.phone, ep.contact_phone) AS phone
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN employer_profiles ep ON ep.user_id = u.id
       WHERE LOWER(u.email) = $1
       LIMIT 1`,
      [email],
    );
    return result.rows[0];
  }

  async function googleLogin(req, res) {
    if (!googleClientId || !verifyGoogleToken) {
      return res.status(503).json({
        success: false,
        error: { message: 'Google sign-in is not configured' },
      });
    }

    const credential = requiredText(req.body || {}, ['credential'], 'Google credential', 8192);
    let claims;
    try {
      claims = await verifyGoogleToken(credential);
    } catch (error) {
      logger.error('Google ID token verification failed:', error);
      throw createHttpError(401, 'Google sign-in could not be verified');
    }

    if (
      !claims ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      typeof claims.email !== 'string' ||
      claims.email_verified !== true
    ) {
      throw createHttpError(401, 'Google sign-in requires a verified Google email');
    }

    const email = claims.email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 150) {
      throw createHttpError(401, 'Google sign-in returned an invalid email address');
    }

    const existingUser = await findUserByEmail(email);
    if (existingUser) {
      if (existingUser.status && existingUser.status !== 'active') {
        throw createHttpError(403, 'Account is inactive');
      }
      return res.status(200).json({ success: true, ...createToken(existingUser, jwtSecret) });
    }

    const body = req.body || {};
    const hasProfileDetails = ['phone', 'educationLevel', 'school', 'major'].some(
      (field) => typeof body[field] === 'string' && body[field].trim(),
    );
    if (!hasProfileDetails) {
      const profileName = typeof claims.name === 'string' && claims.name.trim()
        ? claims.name.trim().slice(0, 150)
        : email.slice(0, email.indexOf('@')).slice(0, 150);
      return res.status(200).json({
        success: true,
        registrationRequired: true,
        profile: { name: profileName, email },
      });
    }

    const phone = requiredText(body, ['phone'], 'Phone number', 50);
    const educationLevel = requiredText(body, ['educationLevel'], 'Education level', 100);
    const school = requiredText(body, ['school'], 'School', 200);
    const major = requiredText(body, ['major'], 'Major', 200);
    const location = optionalText(body, ['location'], 'Location', 255);
    const education = optionalText(body, ['education'], 'Education', 5000);
    const skills = optionalText(body, ['skills'], 'Skills', 2000);
    validateConsent(body, 'termsAccepted', 'Terms of Service');
    validateConsent(body, 'privacyAccepted', 'Privacy Policy');

    const name = typeof claims.name === 'string' && claims.name.trim()
      ? claims.name.trim().slice(0, 150)
      : email.slice(0, email.indexOf('@')).slice(0, 150);
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
    const client = await database.connect();
    let transactionStarted = false;

    try {
      await client.query('BEGIN');
      transactionStarted = true;
      const userResult = await client.query(
        `INSERT INTO users (full_name, email, password_hash, role, company_name)
         VALUES ($1, $2, $3, $4, NULL)
         ON CONFLICT (email) DO NOTHING
         RETURNING id, full_name, email, role, company_name`,
        [name, email, passwordHash, toDatabaseRole('student')],
      );
      const user = userResult.rows[0];
      if (!user) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        const concurrentUser = await findUserByEmail(email);
        if (!concurrentUser) throw new Error('Google account could not be found after a registration conflict');
        return res.status(200).json({ success: true, ...createToken(concurrentUser, jwtSecret) });
      }

      const consentedAt = new Date();
      await client.query(
        `INSERT INTO student_profiles
          (user_id, phone, education_level, school, major, location, education, skills,
           terms_accepted_at, privacy_accepted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [user.id, phone, educationLevel, school, major, location, education, skills, consentedAt, consentedAt],
      );
      await client.query('COMMIT');
      transactionStarted = false;
      return res.status(201).json({
        success: true,
        ...createToken({ ...user, phone }, jwtSecret),
      });
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          logger.error('Failed to roll back Google account registration:', rollbackError);
        }
      }
      if (error.code === '23505') {
        const concurrentUser = await findUserByEmail(email);
        if (concurrentUser) {
          return res.status(200).json({ success: true, ...createToken(concurrentUser, jwtSecret) });
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function register(req, res) {
    const registration = validateRegistration(req.body || {}, req.files);
    const passwordHash = await bcrypt.hash(registration.password, 12);
    const client = await database.connect();
    let transactionStarted = false;

    try {
      await client.query('BEGIN');
      transactionStarted = true;
      const duplicate = await client.query(
        'SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1',
        [registration.email],
      );
      if (duplicate.rows.length) throw createHttpError(409, 'Email already registered');

      const userResult = await client.query(
        `INSERT INTO users (full_name, email, password_hash, role, company_name)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, full_name, email, role, company_name`,
        [
          registration.name,
          registration.email,
          passwordHash,
          registration.databaseRole,
          registration.companyName || null,
        ],
      );
      const user = userResult.rows[0];
      if (!user) throw new Error('User insert did not return the created account');

      const consentedAt = new Date();
      if (registration.frontendRole === 'student') {
        const profile = registration.studentProfile;
        await client.query(
          `INSERT INTO student_profiles
            (user_id, phone, education_level, school, major, location, education, skills,
             terms_accepted_at, privacy_accepted_at, cv_file_name, cv_mime_type, cv_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            user.id,
            registration.phone,
            profile.educationLevel,
            profile.school,
            profile.major,
            profile.location,
            profile.education,
            profile.skills,
            consentedAt,
            consentedAt,
            profile.file?.fileName || null,
            profile.file?.mimeType || null,
            profile.file?.data || null,
          ],
        );
      } else {
        const profile = registration.employerProfile;
        await client.query(
          `INSERT INTO employer_profiles
            (user_id, contact_phone, company_name, website, industry, company_location,
             description, terms_accepted_at, privacy_accepted_at,
             logo_file_name, logo_mime_type, logo_data)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            user.id,
            profile.phone,
            registration.companyName,
            profile.website,
            profile.industry,
            profile.location,
            profile.description,
            consentedAt,
            consentedAt,
            profile.file?.fileName || null,
            profile.file?.mimeType || null,
            profile.file?.data || null,
          ],
        );
        await client.query(
          `INSERT INTO companies
            (owner_user_id, name, description, website, industry, location, phone)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            user.id,
            registration.companyName,
            profile.description,
            profile.website,
            profile.industry,
            profile.location,
            profile.phone,
          ],
        );
      }

      await client.query('COMMIT');
      transactionStarted = false;
      const tokenResult = createToken({ ...user, phone: registration.phone }, jwtSecret);
      return res.status(201).json({ success: true, ...tokenResult });
    } catch (error) {
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          logger.error('Failed to roll back account registration:', rollbackError);
        }
      }
      if (error.code === '23505') {
        throw createHttpError(409, 'Email already registered');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function login(req, res) {
    const email = requiredText(req.body || {}, ['email'], 'Email', 150).toLowerCase();
    if (!EMAIL_PATTERN.test(email)) throw createHttpError(400, 'Enter a valid email address');
    const password = requiredText(req.body || {}, ['password'], 'Password', 256);
    if (Buffer.byteLength(password, 'utf8') > PASSWORD_MAX_BYTES) {
      throw createHttpError(401, 'Invalid email or password');
    }

    const result = await database.query(
      `SELECT u.id, u.full_name, u.email, u.password_hash, u.role, u.status, u.company_name,
              COALESCE(sp.phone, ep.contact_phone) AS phone
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN employer_profiles ep ON ep.user_id = u.id
       WHERE LOWER(u.email) = $1
       LIMIT 1`,
      [email],
    );
    const row = result.rows[0];
    if (!row || !toFrontendRole(row.role) || !(await bcrypt.compare(password, row.password_hash))) {
      throw createHttpError(401, 'Invalid email or password');
    }
    if (row.status && row.status !== 'active') {
      throw createHttpError(403, 'Account is inactive');
    }

    return res.status(200).json({ success: true, ...createToken(row, jwtSecret) });
  }

  async function currentUser(req, res) {
    const result = await database.query(
      `SELECT u.id, u.full_name, u.email, u.role, u.company_name,
              COALESCE(sp.phone, ep.contact_phone) AS phone
       FROM users u
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       LEFT JOIN employer_profiles ep ON ep.user_id = u.id
       WHERE u.id = $1
       LIMIT 1`,
      [Number(req.user.sub)],
    );
    const row = result.rows[0];
    if (!row) throw createHttpError(404, 'Account not found');
    return res.status(200).json({ success: true, user: publicUser(row) });
  }

  async function logout(req, res) {
    await database.query(
      `INSERT INTO revoked_tokens (jti, expires_at)
       VALUES ($1, to_timestamp($2))
       ON CONFLICT (jti) DO NOTHING`,
      [req.user.jti, req.user.exp],
    );
    return res.status(200).json({ success: true, message: 'Logged out' });
  }

  return { register, login, googleConfig, googleLogin, currentUser, logout };
}

module.exports = {
  createAuthController,
  getRegistrationFile,
  validateRegistration,
};
