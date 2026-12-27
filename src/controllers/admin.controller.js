const { createHttpError } = require('../errors/http-error');
const { publicJobStatus } = require('../domain/status');
const { id, pagination, text } = require('../utils/api-validation');

const USER_ROLES = new Map([
  ['student', 'job_seeker'],
  ['employer', 'employer'],
  ['admin', 'admin'],
]);
const USER_STATUSES = ['active', 'inactive'];
const COMPANY_STATUSES = ['pending', 'verified', 'rejected'];
const MODERATION_STATUSES = ['open', 'closed', 'removed'];

function createAdminController(database) {
  async function dashboard(_req, res) {
    const [counts, registrations, jobs, reports] = await Promise.all([
      database.query(
        `SELECT
           (SELECT COUNT(*) FROM users WHERE role = 'job_seeker' AND status = 'active')::INTEGER AS students,
           (SELECT COUNT(*) FROM companies)::INTEGER AS companies,
           (SELECT COUNT(*) FROM jobs WHERE deleted_at IS NULL)::INTEGER AS jobs,
           (SELECT COUNT(*) FROM applications)::INTEGER AS applications,
           (SELECT COUNT(*) FROM companies WHERE verification_status = 'pending')::INTEGER AS pending_companies,
           (SELECT COUNT(*) FROM jobs WHERE status IN ('open', 'active')
             AND deleted_at IS NULL AND deadline < CURRENT_DATE)::INTEGER AS expired_jobs,
           (SELECT COUNT(*) FROM job_reports WHERE status = 'pending')::INTEGER AS pending_reports`,
      ),
      database.query(
        `SELECT id, full_name AS name, role, status, created_at
         FROM users ORDER BY created_at DESC, id DESC LIMIT 5`,
      ),
      database.query(
        `SELECT j.id, j.title, c.name AS company, j.status, j.deleted_at, j.created_at
         FROM jobs j LEFT JOIN companies c ON c.id = j.company_id
         ORDER BY j.created_at DESC, j.id DESC LIMIT 5`,
      ),
      database.query(
        `SELECT r.id, r.job_id, j.title AS job_title, r.reason, r.note, r.status,
                r.created_at, u.full_name AS reporter_name
         FROM job_reports r
         LEFT JOIN jobs j ON j.id = r.job_id
         LEFT JOIN users u ON u.id = r.reporter_id
         WHERE r.status = 'pending'
         ORDER BY r.created_at DESC, r.id DESC LIMIT 20`,
      ),
    ]);
    return res.status(200).json({
      counts: counts.rows[0],
      registrations: registrations.rows.map((user) => ({
        ...user,
        role: user.role === 'job_seeker' ? 'student' : user.role,
      })),
      jobs: jobs.rows.map((job) => ({
        ...job,
        status: job.deleted_at ? 'removed' : publicJobStatus(job.status),
      })),
      reports: reports.rows,
    });
  }

  async function listUsers(req, res) {
    const { page, limit, offset } = pagination(req.query);
    const conditions = ['TRUE'];
    const values = [];
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`(full_name ILIKE $${values.length} OR email ILIKE $${values.length})`);
    }
    if (req.query.role) {
      const role = USER_ROLES.get(req.query.role);
      if (!role) throw createHttpError(400, 'Select a valid user role');
      values.push(role);
      conditions.push(`role = $${values.length}`);
    }
    if (req.query.status) {
      if (!USER_STATUSES.includes(req.query.status)) throw createHttpError(400, 'Select a valid user status');
      values.push(req.query.status);
      conditions.push(`status = $${values.length}`);
    }
    const result = await database.query(
      `SELECT id, full_name AS name, email,
              CASE WHEN role = 'job_seeker' THEN 'student' ELSE role END AS role,
              status, created_at
       FROM users WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.status(200).json({ users: result.rows, page, limit });
  }

  async function updateUserStatus(req, res) {
    const userId = id(req.params.id, 'User ID');
    const status = req.body?.status;
    if (!USER_STATUSES.includes(status)) throw createHttpError(400, 'User status must be active or inactive');
    if (userId === Number(req.user.sub)) throw createHttpError(400, 'You cannot change your own account status');
    const result = await database.query(
      `UPDATE users SET status = $1
       WHERE id = $2 AND role <> 'admin'
       RETURNING id, status`,
      [status, userId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'User not found or cannot be modified');
    return res.status(200).json({ success: true, message: 'User status updated', user: result.rows[0] });
  }

  async function listCompanies(req, res) {
    const { page, limit, offset } = pagination(req.query);
    const conditions = ['TRUE'];
    const values = [];
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`(c.name ILIKE $${values.length} OR u.email ILIKE $${values.length} OR c.industry ILIKE $${values.length})`);
    }
    if (req.query.status) {
      if (!COMPANY_STATUSES.includes(req.query.status)) throw createHttpError(400, 'Select a valid company status');
      values.push(req.query.status);
      conditions.push(`c.verification_status = $${values.length}`);
    }
    const result = await database.query(
      `SELECT c.id, c.owner_user_id, c.name, c.description, c.website, c.industry,
              c.location, c.phone, c.verification_status, c.verification_reason,
              c.created_at, u.email
       FROM companies c JOIN users u ON u.id = c.owner_user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY CASE c.verification_status WHEN 'pending' THEN 0 ELSE 1 END,
                c.created_at DESC, c.id DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.status(200).json({ companies: result.rows, page, limit });
  }

  async function updateCompanyVerification(req, res) {
    const companyId = id(req.params.id, 'Company ID');
    const status = req.body?.status;
    if (!['verified', 'rejected'].includes(status)) {
      throw createHttpError(400, 'Company status must be verified or rejected');
    }
    const reason = status === 'rejected'
      ? text(req.body?.reason, 'Rejection reason', { maxLength: 4000 })
      : null;
    const result = await database.query(
      `UPDATE companies
       SET verification_status = $1,
           verification_reason = $2,
           verified_at = CASE WHEN $1 = 'verified' THEN CURRENT_TIMESTAMP ELSE NULL END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3
       RETURNING id, verification_status`,
      [status, reason, companyId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Company not found');
    return res.status(200).json({ success: true, message: 'Company verification updated' });
  }

  async function listJobs(req, res) {
    const { page, limit, offset } = pagination(req.query);
    const conditions = ['TRUE'];
    const values = [];
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (search) {
      values.push(`%${search}%`);
      conditions.push(`(j.title ILIKE $${values.length} OR c.name ILIKE $${values.length})`);
    }
    if (req.query.status) {
      const status = req.query.status;
      if (status === 'removed') {
        conditions.push('j.deleted_at IS NOT NULL');
      } else if (['open', 'closed', 'draft'].includes(status)) {
        values.push(status === 'open' ? ['open', 'active'] : [status]);
        conditions.push(`j.status = ANY($${values.length}) AND j.deleted_at IS NULL`);
      } else {
        throw createHttpError(400, 'Select a valid job status');
      }
    }
    const result = await database.query(
      `SELECT j.id, j.title, j.company_name AS company, j.status, j.deleted_at,
              j.deadline, j.moderation_reason, j.created_at,
              COUNT(a.id)::INTEGER AS applicants
       FROM jobs j
       LEFT JOIN companies c ON c.id = j.company_id
       LEFT JOIN applications a ON a.job_id = j.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY j.id
       ORDER BY j.created_at DESC, j.id DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.status(200).json({
      jobs: result.rows.map((job) => ({
        ...job,
        status: job.deleted_at ? 'removed' : publicJobStatus(job.status),
      })),
      page,
      limit,
    });
  }

  async function updateJobStatus(req, res) {
    const jobId = id(req.params.id, 'Job ID');
    const status = req.body?.status;
    if (!MODERATION_STATUSES.includes(status)) throw createHttpError(400, 'Select a valid job status');
    const reason = status === 'removed'
      ? text(req.body?.reason, 'Removal reason', { maxLength: 4000 })
      : null;
    const result = await database.query(
      `UPDATE jobs j
       SET status = CASE WHEN $1 = 'removed' THEN 'closed' ELSE $1 END,
           deleted_at = CASE WHEN $1 = 'removed' THEN CURRENT_TIMESTAMP ELSE NULL END,
           moderation_reason = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE j.id = $3
         AND ($1 <> 'open' OR (
           j.deadline IS NULL OR j.deadline >= CURRENT_DATE
         ) AND EXISTS (
           SELECT 1 FROM companies c
           JOIN users u ON u.id = c.owner_user_id AND u.status = 'active'
           WHERE c.id = j.company_id AND c.verification_status = 'verified'
         ))
       RETURNING j.id, j.status, j.deleted_at`,
      [status, reason, jobId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Job not found or cannot be reopened');
    return res.status(200).json({ success: true, message: 'Job moderation status updated' });
  }

  async function listReports(_req, res) {
    const result = await database.query(
      `SELECT r.id, r.job_id, j.title AS job_title, r.reason, r.note, r.status,
              r.created_at, u.full_name AS reporter_name
       FROM job_reports r
       LEFT JOIN jobs j ON j.id = r.job_id
       LEFT JOIN users u ON u.id = r.reporter_id
       WHERE r.status = 'pending'
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 100`,
    );
    return res.status(200).json(result.rows);
  }

  async function updateReportStatus(req, res) {
    const reportId = id(req.params.id, 'Report ID');
    const status = req.body?.status;
    if (!['resolved', 'dismissed'].includes(status)) {
      throw createHttpError(400, 'Report status must be resolved or dismissed');
    }
    const result = await database.query(
      `UPDATE job_reports SET status = $1, updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 AND status = 'pending' RETURNING id, status`,
      [status, reportId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Report not found');
    return res.status(200).json({ success: true, message: 'Job report updated' });
  }

  return {
    dashboard,
    listUsers,
    updateUserStatus,
    listCompanies,
    updateCompanyVerification,
    listJobs,
    updateJobStatus,
    listReports,
    updateReportStatus,
  };
}

module.exports = { createAdminController };
