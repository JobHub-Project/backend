const { createHttpError } = require('../errors/http-error');
const { id, text } = require('../utils/api-validation');
const { publicApplicationStatus } = require('../domain/status');

function createMessageController(database) {
  async function listThreads(req, res) {
    const userId = Number(req.user.sub);
    const result = await database.query(
      `SELECT a.id AS application_id, a.status, j.title AS job_title,
              COALESCE(c.name, j.company_name) AS company,
              CASE WHEN a.applicant_id = $1 THEN employer.full_name ELSE student.full_name END AS other_participant,
              latest.content AS last_message,
              latest.created_at AS last_message_at,
              COALESCE(counts.message_count, 0)::INTEGER AS message_count
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       LEFT JOIN companies c ON c.id = j.company_id
       JOIN users student ON student.id = a.applicant_id AND student.status = 'active'
       JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
       LEFT JOIN LATERAL (
         SELECT m.content, m.created_at
         FROM messages m
         WHERE m.application_id = a.id
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 1
       ) latest ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS message_count
         FROM messages m
         WHERE m.application_id = a.id
       ) counts ON TRUE
       WHERE a.applicant_id = $1 OR j.employer_id = $1
       ORDER BY COALESCE(latest.created_at, a.updated_at, a.created_at) DESC, a.id DESC
       LIMIT 100`,
      [userId],
    );
    return res.status(200).json({
      threads: result.rows.map((row) => ({
        ...row,
        status: publicApplicationStatus(row.status),
      })),
    });
  }

  async function getConversation(req, res) {
    const applicationId = id(req.query.application_id, 'Application ID');
    const userId = Number(req.user.sub);
    const application = await database.query(
      `SELECT a.id, a.status, j.title AS job_title, c.name AS company,
              CASE WHEN a.applicant_id = $2 THEN employer.full_name ELSE student.full_name END AS other_participant
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN companies c ON c.id = j.company_id
       JOIN users student ON student.id = a.applicant_id AND student.status = 'active'
       JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
       WHERE a.id = $1 AND (a.applicant_id = $2 OR j.employer_id = $2)`,
      [applicationId, userId],
    );
    if (!application.rows[0]) throw createHttpError(404, 'Conversation not found');

    const messages = await database.query(
      `SELECT m.id, m.application_id, m.sender_id, u.full_name AS sender_name,
              m.content, m.created_at
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.application_id = $1
       ORDER BY m.created_at, m.id`,
      [applicationId],
    );
    const { status, ...conversation } = application.rows[0];
    return res.status(200).json({
      application: { ...conversation, status: publicApplicationStatus(status) },
      messages: messages.rows,
    });
  }

  async function create(req, res) {
    const applicationId = id(req.body?.application_id, 'Application ID');
    const content = text(req.body?.content, 'Message', { maxLength: 4000 });
    const result = await database.query(
      `INSERT INTO messages (application_id, sender_id, content)
       SELECT a.id, $2, $3
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN users student ON student.id = a.applicant_id AND student.status = 'active'
       JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
       WHERE a.id = $1 AND (a.applicant_id = $2 OR j.employer_id = $2)
       RETURNING id, application_id, sender_id, content, created_at`,
      [applicationId, Number(req.user.sub), content],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Conversation not found');
    return res.status(201).json(result.rows[0]);
  }

  return { listThreads, getConversation, create };
}

module.exports = { createMessageController };
