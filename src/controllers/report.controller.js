const { createHttpError } = require('../errors/http-error');
const { id, text } = require('../utils/api-validation');

const REPORT_REASONS = new Set([
  'Suspicious or misleading',
  'Expired or duplicate',
  'Missing or false salary',
  'Scam or payment request',
]);

function createReportController(database) {
  async function create(req, res) {
    const jobId = id(req.params.jobId, 'Job ID');
    const reason = text(req.body?.reason, 'Report reason', { maxLength: 150 });
    if (!REPORT_REASONS.has(reason)) throw createHttpError(400, 'Select a valid report reason');
    const note = text(req.body?.note, 'Additional details', { required: false, maxLength: 4000 }) || '';
    const result = await database.query(
      `INSERT INTO job_reports (job_id, reason, note)
       SELECT id, $2, $3 FROM jobs
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, job_id, reason, status, created_at`,
      [jobId, reason, note],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Job not found');
    return res.status(201).json({ success: true, message: 'Job report submitted' });
  }

  return { create };
}

module.exports = { createReportController };
