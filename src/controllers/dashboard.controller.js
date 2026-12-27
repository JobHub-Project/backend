const { publicApplicationStatus } = require('../domain/status');

function createDashboardController(database) {
  async function employerDashboard(req, res) {
    const employerId = Number(req.user.sub);
    const [jobStats, statusStats, monthlyStats] = await Promise.all([
      database.query(
        `SELECT COUNT(*) FILTER (WHERE status IN ('open', 'active'))::INTEGER AS open,
                COUNT(*) FILTER (WHERE status = 'closed')::INTEGER AS closed,
                COUNT(*) FILTER (WHERE status = 'draft')::INTEGER AS draft
         FROM jobs WHERE employer_id = $1 AND deleted_at IS NULL`,
        [employerId],
      ),
      database.query(
        `SELECT a.status, COUNT(*)::INTEGER AS count
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE j.employer_id = $1 AND j.deleted_at IS NULL
         GROUP BY a.status`,
        [employerId],
      ),
      database.query(
        `SELECT TO_CHAR(DATE_TRUNC('month', a.created_at), 'YYYY-MM') AS month,
                COUNT(*)::INTEGER AS count
         FROM applications a JOIN jobs j ON j.id = a.job_id
         WHERE j.employer_id = $1
           AND a.created_at >= DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '5 months'
         GROUP BY DATE_TRUNC('month', a.created_at)
         ORDER BY DATE_TRUNC('month', a.created_at)`,
        [employerId],
      ),
    ]);
    const applicationsByStatus = new Map();
    for (const row of statusStats.rows) {
      const status = publicApplicationStatus(row.status);
      applicationsByStatus.set(status, (applicationsByStatus.get(status) || 0) + Number(row.count));
    }
    return res.status(200).json({
      jobs: jobStats.rows[0],
      applicationsByStatus: [...applicationsByStatus].map(([status, count]) => ({ status, count })),
      applicationsByMonth: monthlyStats.rows,
    });
  }

  return { employerDashboard };
}

module.exports = { createDashboardController };
