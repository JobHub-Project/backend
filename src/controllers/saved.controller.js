const { createHttpError } = require('../errors/http-error');
const { id } = require('../utils/api-validation');

function createSavedController(database) {
  async function list(req, res) {
    const result = await database.query(
      `SELECT j.id, j.title, c.name AS company, c.khmer_name AS company_khmer_name,
              j.location, j.job_type, j.status, j.deadline, sj.saved_at
       FROM saved_jobs sj
       JOIN jobs j ON j.id = sj.job_id
       JOIN companies c ON c.id = j.company_id
       JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
       WHERE sj.user_id = $1 AND j.deleted_at IS NULL
         AND j.status IN ('open', 'active')
         AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
         AND c.verification_status = 'verified'
       ORDER BY sj.saved_at DESC, sj.id DESC`,
      [Number(req.user.sub)],
    );
    return res.status(200).json(result.rows);
  }

  async function save(req, res) {
    const jobId = id(req.params.jobId, 'Job ID');
    const userId = Number(req.user.sub);
    const limitsResult = await database.query(
      `SELECT
         CASE
           WHEN EXISTS (
             SELECT 1
             FROM user_subscriptions us
             JOIN subscription_plans sp ON sp.code = us.plan_code
             WHERE us.user_id = $1 AND us.status = 'active'
               AND sp.role = 'job_seeker' AND sp.saved_job_limit IS NULL
               AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
           ) THEN NULL
           ELSE COALESCE(
             (SELECT sp.saved_job_limit
              FROM user_subscriptions us
              JOIN subscription_plans sp ON sp.code = us.plan_code
              WHERE us.user_id = $1 AND us.status = 'active'
                AND sp.role = 'job_seeker'
                AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
              LIMIT 1),
             (SELECT saved_job_limit FROM subscription_plans WHERE code = 'free')
           )
         END AS saved_job_limit,
         EXISTS (SELECT 1 FROM saved_jobs WHERE user_id = $1 AND job_id = $2) AS already_saved,
         (SELECT COUNT(*)::INTEGER FROM saved_jobs WHERE user_id = $1) AS saved_count`,
      [userId, jobId],
    );
    const limits = limitsResult.rows[0];
    if (limits && !limits.already_saved && limits.saved_job_limit !== null &&
        limits.saved_job_limit !== undefined &&
        Number(limits.saved_count) >= Number(limits.saved_job_limit)) {
      throw createHttpError(403, 'Free accounts can save up to 20 jobs. Upgrade to Pro for unlimited saved jobs.');
    }
    const result = await database.query(
      `WITH eligible AS (
         SELECT j.id
         FROM jobs j
         JOIN companies c ON c.id = j.company_id
         JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
         WHERE j.id = $1 AND j.status IN ('open', 'active') AND j.deleted_at IS NULL
           AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
           AND c.verification_status = 'verified'
       ), saved AS (
         INSERT INTO saved_jobs (user_id, job_id)
         SELECT $2, eligible.id FROM eligible
         ON CONFLICT (user_id, job_id) DO NOTHING
         RETURNING job_id
       )
       SELECT job_id FROM saved
       UNION ALL
       SELECT sj.job_id
       FROM saved_jobs sj JOIN eligible e ON e.id = sj.job_id
       WHERE sj.user_id = $2
       LIMIT 1`,
      [jobId, userId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Job not found or no longer open');
    return res.status(200).json({ success: true, job_id: jobId });
  }

  async function remove(req, res) {
    const jobId = id(req.params.jobId, 'Job ID');
    const result = await database.query(
      'DELETE FROM saved_jobs WHERE user_id = $1 AND job_id = $2 RETURNING id',
      [Number(req.user.sub), jobId],
    );
    if (!result.rows.length) throw createHttpError(404, 'Saved job not found');
    return res.status(200).json({ success: true, message: 'Job removed from saved jobs' });
  }

  return { list, save, remove };
}

module.exports = { createSavedController };
