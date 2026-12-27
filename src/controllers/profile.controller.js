const { createHttpError } = require('../errors/http-error');
const { text, url } = require('../utils/api-validation');

function createProfileController(database) {
  async function getProfile(req, res) {
    const result = await database.query(
      `SELECT u.id, u.full_name AS name, u.email, sp.phone, sp.location,
              sp.school, sp.major, sp.graduation_year, sp.bio, sp.portfolio_url,
              sp.cv_url, sp.cv_data IS NOT NULL AS cv_file_available,
              sp.education, sp.skills, sp.experience
       FROM users u
       JOIN student_profiles sp ON sp.user_id = u.id
       WHERE u.id = $1 AND u.status = 'active'`,
      [Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Student profile not found');
    return res.status(200).json(result.rows[0]);
  }

  async function updateProfile(req, res) {
    const values = {
      name: text(req.body?.name, 'Full name', { maxLength: 150 }),
      phone: text(req.body?.phone, 'Phone number', { required: false, maxLength: 50 }),
      location: text(req.body?.location, 'Location', { required: false, maxLength: 255 }),
      school: text(req.body?.school, 'School', { required: false, maxLength: 200 }),
      major: text(req.body?.major, 'Major', { required: false, maxLength: 200 }),
      graduationYear: req.body?.graduation_year === '' || req.body?.graduation_year === null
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

  return { getProfile, updateProfile };
}

module.exports = { createProfileController };
