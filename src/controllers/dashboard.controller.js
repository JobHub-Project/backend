const { publicApplicationStatus } = require('../domain/status');

function createDashboardController(database) {
  async function employerDashboard(req, res) {
    const employerId = Number(req.user.sub);
    const entitlement = await database.query(
      `SELECT EXISTS (
         SELECT 1
         FROM user_subscriptions us
         JOIN subscription_plans sp ON sp.code = us.plan_code
         WHERE us.user_id = $1 AND sp.role = 'employer'
           AND sp.billing_interval IS NOT NULL AND us.status = 'active'
           AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
       ) AS premium`,
      [employerId],
    );
    const advancedAnalyticsAvailable = Boolean(entitlement.rows[0]?.premium);
    const [jobStats, totalApplications, statusStats, monthlyStats] = await Promise.all([
      database.query(
        `SELECT COUNT(*) FILTER (WHERE status IN ('open', 'active'))::INTEGER AS open,
                COUNT(*) FILTER (WHERE status = 'closed')::INTEGER AS closed,
                COUNT(*) FILTER (WHERE status = 'draft')::INTEGER AS draft
         FROM jobs WHERE employer_id = $1 AND deleted_at IS NULL`,
        [employerId],
      ),
      database.query(
        `SELECT COUNT(*)::INTEGER AS count
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE j.employer_id = $1 AND j.deleted_at IS NULL`,
        [employerId],
      ),
      advancedAnalyticsAvailable ? database.query(
        `SELECT a.status, COUNT(*)::INTEGER AS count
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE j.employer_id = $1 AND j.deleted_at IS NULL
         GROUP BY a.status`,
        [employerId],
      ) : Promise.resolve({ rows: [] }),
      advancedAnalyticsAvailable ? database.query(
        `SELECT TO_CHAR(DATE_TRUNC('month', a.created_at), 'YYYY-MM') AS month,
                COUNT(*)::INTEGER AS count
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE j.employer_id = $1
           AND a.created_at >= DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '5 months'
         GROUP BY DATE_TRUNC('month', a.created_at)
         ORDER BY DATE_TRUNC('month', a.created_at)`,
        [employerId],
      ) : Promise.resolve({ rows: [] }),
    ]);
    const applicationsByStatus = new Map();
    for (const row of statusStats.rows) {
      const status = publicApplicationStatus(row.status);
      applicationsByStatus.set(status, (applicationsByStatus.get(status) || 0) + Number(row.count));
    }
    return res.status(200).json({
      jobs: jobStats.rows[0],
      applicationsByStatus: advancedAnalyticsAvailable
        ? [...applicationsByStatus].map(([status, count]) => ({ status, count }))
        : [{ status: 'total', count: Number(totalApplications.rows[0]?.count) || 0 }],
      applicationsByMonth: monthlyStats.rows,
      advancedAnalyticsAvailable,
    });
  }

  return { employerDashboard };
}

module.exports = { createDashboardController };
