const { createHttpError } = require('../errors/http-error');
const { text, url } = require('../utils/api-validation');

function hasPrefix(buffer, hex) {
  const signature = Buffer.from(hex, 'hex');
  return buffer.subarray(0, signature.length).equals(signature);
}

function sanitizeFileName(originalName) {
  return String(originalName || '')
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 255);
}

function isValidCvFile(file) {
  if (!file || !file.buffer || !file.originalname || file.size > 5 * 1024 * 1024) {
    return false;
  }
  const extension = file.originalname.toLowerCase().split('.').pop();
  const checks = {
    pdf: { mimeType: 'application/pdf', valid: (buf) => buf.subarray(0, 5).toString() === '%PDF-' },
    doc: { mimeType: 'application/msword', valid: (buf) => hasPrefix(buf, 'd0cf11e0a1b11ae1') },
    docx: {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      valid: (buf) => hasPrefix(buf, '504b0304'),
    },
  };
  const definition = checks[extension];
  return Boolean(definition && file.mimetype === definition.mimeType && definition.valid(file.buffer));
}

function isValidProfilePhotoFile(file) {
  if (!file || !file.buffer || !file.originalname || file.size > 5 * 1024 * 1024) {
    return false;
  }
  const extension = file.originalname.toLowerCase().split('.').pop();
  const checks = {
    jpg: { mimeType: 'image/jpeg', valid: (buf) => hasPrefix(buf, 'ffd8ff') },
    jpeg: { mimeType: 'image/jpeg', valid: (buf) => hasPrefix(buf, 'ffd8ff') },
    png: { mimeType: 'image/png', valid: (buf) => hasPrefix(buf, '89504e470d0a1a0a') },
    webp: {
      mimeType: 'image/webp',
      valid: (buf) => buf.length >= 12 &&
        buf.subarray(0, 4).toString() === 'RIFF' &&
        buf.subarray(8, 12).toString() === 'WEBP',
    },
  };
  const definition = checks[extension];
  return Boolean(definition && file.mimetype === definition.mimeType && definition.valid(file.buffer));
}

function toPhotoDataUrl(mimeType, data) {
  if (!mimeType || !data) return null;
  return `data:${mimeType};base64,${Buffer.from(data).toString('base64')}`;
}

function createProfileController(database) {
  async function getProfile(req, res) {
    const result = await database.query(
      `SELECT u.id, u.full_name AS name, u.email, sp.phone, sp.location,
              sp.school, sp.major, sp.graduation_year, sp.bio, sp.portfolio_url,
              sp.cv_url, sp.cv_data IS NOT NULL AS cv_file_available,
              sp.education, sp.skills, sp.experience,
              u.profile_photo_mime_type, u.profile_photo_data
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active'`,
      [Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Student profile not found');
    const {
      profile_photo_mime_type: photoMimeType,
      profile_photo_data: photoData,
      ...profile
    } = result.rows[0];
    return res.status(200).json({
      ...profile,
      profile_photo_url: toPhotoDataUrl(photoMimeType, photoData),
    });
  }

  async function getPhoto(req, res) {
    const result = await database.query(
      `SELECT profile_photo_mime_type, profile_photo_data
       FROM users
       WHERE id = $1 AND status = 'active'`,
      [Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Account not found');
    return res.status(200).json({
      profile_photo_url: toPhotoDataUrl(
        result.rows[0].profile_photo_mime_type,
        result.rows[0].profile_photo_data,
      ),
    });
  }

  async function uploadPhoto(req, res) {
    const file = req.file;
    if (!isValidProfilePhotoFile(file)) {
      throw createHttpError(400, 'Choose a valid JPG, PNG, or WEBP image no larger than 5 MB');
    }
    const result = await database.query(
      `UPDATE users
       SET profile_photo_mime_type = $1,
           profile_photo_data = $2
       WHERE id = $3 AND status = 'active'
       RETURNING id`,
      [file.mimetype, file.buffer, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Account not found');
    return res.status(200).json({
      success: true,
      profile_photo_url: toPhotoDataUrl(file.mimetype, file.buffer),
    });
  }

  async function uploadCv(req, res) {
    const file = req.file;
    if (!isValidCvFile(file)) {
      throw createHttpError(400, 'Upload a valid PDF, DOC, or DOCX file no larger than 5 MB');
    }
    const fileName = sanitizeFileName(file.originalname);
    if (!fileName) {
      throw createHttpError(400, 'Uploaded file must have a valid filename');
    }
    const result = await database.query(
      `UPDATE student_profiles
       SET cv_file_name = $1,
           cv_mime_type = $2,
           cv_data = $3,
           updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $4
       RETURNING user_id, cv_file_name`,
      [fileName, file.mimetype, file.buffer, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Student profile not found');
    return res.status(200).json({
      success: true,
      cv_file_available: true,
      cv_file_name: result.rows[0].cv_file_name,
    });
  }

  async function updateProfile(req, res) {
    const values = {
      name: text(req.body?.name, 'Full name', { maxLength: 150 }),
      phone: text(req.body?.phone, 'Phone number', { required: false, maxLength: 50 }),
      location: text(req.body?.location, 'Location', { required: false, maxLength: 255 }),
      school: text(req.body?.school, 'School', { required: false, maxLength: 200 }),
      major: text(req.body?.major, 'Major', { required: false, maxLength: 200 }),
      graduationYear:
        req.body?.graduation_year === undefined ||
        req.body?.graduation_year === '' ||
        req.body?.graduation_year === null
          ? null
          : Number(req.body?.graduation_year),
      bio: text(req.body?.bio, 'Bio', { required: false, maxLength: 2000 }),
      portfolioUrl: url(req.body?.portfolio_url, 'Portfolio URL', { maxLength: 255 }),
      cvUrl: url(req.body?.cv_url, 'CV URL', { maxLength: 255 }),
      education: text(req.body?.education, 'Education', { required: false, maxLength: 5000 }),
      skills: text(req.body?.skills, 'Skills', { required: false, maxLength: 2000 }),
      experience: text(req.body?.experience, 'Experience', { required: false, maxLength: 5000 }),
    };
    if (values.graduationYear !== null &&
        (!Number.isInteger(values.graduationYear) || values.graduationYear < 1950 || values.graduationYear > 2040)) {
      throw createHttpError(400, 'Graduation year must be between 1950 and 2040');
    }

    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const updatedUser = await client.query(
        `UPDATE users SET full_name = $1
         WHERE id = $2 AND role = 'job_seeker' AND status = 'active'
         RETURNING id`,
        [values.name, Number(req.user.sub)],
      );
      if (!updatedUser.rows.length) throw createHttpError(404, 'Student account not found');

      const updatedProfile = await client.query(
        `UPDATE student_profiles
         SET phone = COALESCE($1, phone),
             location = $2,
             school = $3,
             major = $4,
             graduation_year = $5,
             bio = $6,
             portfolio_url = $7,
             cv_url = $8,
             education = $9,
             skills = $10,
             experience = $11,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $12
         RETURNING user_id`,
        [
          values.phone,
          values.location,
          values.school,
          values.major,
          values.graduationYear,
          values.bio,
          values.portfolioUrl,
          values.cvUrl,
          values.education,
          values.skills,
          values.experience,
          Number(req.user.sub),
        ],
      );
      if (!updatedProfile.rows.length) throw createHttpError(404, 'Student profile not found');
      await client.query('COMMIT');
      return res.status(200).json({ success: true, message: 'Profile updated' });
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Failed to roll back student profile update:', rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { getProfile, updateProfile, getPhoto, uploadPhoto, uploadCv };
}

module.exports = { createProfileController };
