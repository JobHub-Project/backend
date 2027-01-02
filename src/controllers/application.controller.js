const { createHttpError } = require('../errors/http-error');
const { APPLICATION_STATUSES, publicApplicationStatus } = require('../domain/status');
const { id, text, url } = require('../utils/api-validation');

const EMPLOYER_STATUSES = APPLICATION_STATUSES.filter((status) => status !== 'withdrawn');
const WITHDRAWABLE_STATUSES = ['pending', 'reviewing', 'reviewed', 'shortlisted', 'interview'];

function createApplicationController(database) {
  async function apply(req, res) {
    const jobId = id(req.params.jobId, 'Job ID');
    const coverLetter = text(req.body?.cover_letter, 'Cover letter', { required: false, maxLength: 5000 });
    const cvUrl = url(req.body?.cv_url, 'CV URL', { maxLength: 255 });
    try {
      const result = await database.query(
        `INSERT INTO applications (job_id, applicant_id, cover_letter, status, cv_url)
         SELECT j.id, $2, $3, 'pending', COALESCE($4, sp.cv_url)
         FROM jobs j
         JOIN companies c ON c.id = j.company_id
         JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
         JOIN users student ON student.id = $2 AND student.status = 'active'
         LEFT JOIN student_profiles sp ON sp.user_id = student.id
         WHERE j.id = $1 AND j.status IN ('open', 'active') AND j.deleted_at IS NULL
           AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
           AND c.verification_status = 'verified'
         RETURNING id, job_id, applicant_id, cover_letter, cv_url, status, created_at`,
        [jobId, Number(req.user.sub), coverLetter, cvUrl],
      );
      if (!result.rows[0]) throw createHttpError(409, 'This job is not accepting applications');
      return res.status(201).json(result.rows[0]);
    } catch (error) {
      if (error.code === '23505') throw createHttpError(409, 'You have already applied to this job');
      throw error;
    }
  }

  async function downloadCv(req, res) {
    const applicationId = id(req.params.id, 'Application ID');
    const result = await database.query(
      `SELECT sp.cv_file_name, sp.cv_mime_type, sp.cv_data
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN student_profiles sp ON sp.user_id = a.applicant_id
       WHERE a.id = $1 AND (a.applicant_id = $2 OR j.employer_id = $2)
         AND sp.cv_data IS NOT NULL`,
      [applicationId, Number(req.user.sub)],
    );
    const file = result.rows[0];
    if (!file) throw createHttpError(404, 'CV file not found');
    const fileName = String(file.cv_file_name || 'resume')
      .split(/[\\/]/)
      .pop()
      .replace(/[^a-zA-Z0-9._-]/g, '_') || 'resume';
    res.set('Content-Type', file.cv_mime_type);
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.attachment(fileName);
    return res.status(200).send(file.cv_data);
  }

  async function listMine(req, res) {
    const result = await database.query(
      `SELECT a.id, a.job_id, j.title, COALESCE(c.name, j.company_name) AS company,
              c.khmer_name AS company_khmer_name,
              a.cover_letter, a.cv_url, a.status, a.created_at, a.updated_at,
              interview.scheduled_at, interview.interview_type, interview.location_or_link
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN companies c ON c.id = j.company_id
       LEFT JOIN LATERAL (
         SELECT scheduled_at, interview_type, location_or_link
         FROM interview_schedules
         WHERE application_id = a.id AND status = 'scheduled'
         ORDER BY scheduled_at DESC, id DESC LIMIT 1
       ) interview ON TRUE
       WHERE a.applicant_id = $1
       ORDER BY a.created_at DESC, a.id DESC`,
      [Number(req.user.sub)],
    );
    return res.status(200).json(result.rows.map((row) => ({
      ...row,
      status: publicApplicationStatus(row.status),
    })));
  }

  async function listForJob(req, res) {
    const jobId = id(req.params.jobId, 'Job ID');
    const userId = Number(req.user.sub);
    const skill = req.query.skill === undefined
      ? ''
      : text(req.query.skill, 'Skill filter', { required: false, maxLength: 80 });
    const values = [jobId, userId];
    let skillFilter = '';
    if (skill) {
      const premium = await database.query(
        `SELECT 1
         FROM user_subscriptions us
         JOIN subscription_plans sp ON sp.code = us.plan_code
         WHERE us.user_id = $1 AND sp.role = 'employer'
           AND sp.billing_interval IS NOT NULL AND us.status = 'active'
           AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
         LIMIT 1`,
        [userId],
      );
      if (!premium.rows.length) {
        throw createHttpError(403, 'Candidate skill filtering is an Employer Premium feature');
      }
      values.push(`%${skill}%`);
      skillFilter = `AND COALESCE(sp.skills, '') ILIKE $${values.length}`;
    }
    const result = await database.query(
      `SELECT a.id, a.job_id, a.applicant_id, u.full_name AS name, u.email,
              sp.phone, sp.skills, sp.education, sp.experience,
              COALESCE(a.cv_url, sp.cv_url) AS cv_url,
              sp.cv_data IS NOT NULL AS cv_file_available, sp.cv_file_name,
              a.cover_letter, a.status,
              a.interview_notes, a.created_at, a.updated_at
       FROM jobs j
       JOIN applications a ON a.job_id = j.id
       JOIN users u ON u.id = a.applicant_id AND u.status = 'active'
       LEFT JOIN student_profiles sp ON sp.user_id = u.id
       WHERE j.id = $1 AND j.employer_id = $2 AND j.deleted_at IS NULL
         ${skillFilter}
       ORDER BY a.created_at DESC, a.id DESC`,
      values,
    );
    return res.status(200).json(result.rows.map((row) => ({
      ...row,
      status: publicApplicationStatus(row.status),
    })));
  }

  async function updateStatus(req, res) {
    const applicationId = id(req.params.id, 'Application ID');
    const hasStatus = Object.hasOwn(req.body || {}, 'status');
    const hasNotes = Object.hasOwn(req.body || {}, 'interview_notes');
    if (!hasStatus && !hasNotes) throw createHttpError(400, 'Provide a status or interview notes');
    let status;
    if (hasStatus) {
      status = req.body.status;
      if (!EMPLOYER_STATUSES.includes(status)) throw createHttpError(400, 'Select a valid application status');
    }
    const notes = hasNotes
      ? text(req.body.interview_notes, 'Interview notes', { required: false, maxLength: 4000 })
      : undefined;
    const result = await database.query(
      `UPDATE applications a
       SET status = COALESCE($1, a.status),
           interview_notes = CASE WHEN $2::BOOLEAN THEN $3 ELSE a.interview_notes END,
           updated_at = CURRENT_TIMESTAMP
       FROM jobs j
       WHERE a.id = $4 AND j.id = a.job_id AND j.employer_id = $5
         AND j.deleted_at IS NULL AND a.status <> 'withdrawn'
       RETURNING a.id, a.job_id, a.applicant_id, a.status, a.interview_notes, a.updated_at`,
      [status || null, hasNotes, notes ?? null, applicationId, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Application not found');
    return res.status(200).json({
      ...result.rows[0],
      status: publicApplicationStatus(result.rows[0].status),
    });
  }

  async function withdraw(req, res) {
    const applicationId = id(req.params.id, 'Application ID');
    const result = await database.query(
      `UPDATE applications
       SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND applicant_id = $2 AND status = ANY($3::VARCHAR[])
       RETURNING id, job_id, status, updated_at`,
      [applicationId, Number(req.user.sub), WITHDRAWABLE_STATUSES],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Application not found or can no longer be withdrawn');
    return res.status(200).json(result.rows[0]);
  }

  return { apply, listMine, listForJob, downloadCv, updateStatus, withdraw };
}

module.exports = { createApplicationController };
