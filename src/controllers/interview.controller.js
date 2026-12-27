const { createHttpError } = require('../errors/http-error');
const { id, text, url } = require('../utils/api-validation');

const INTERVIEW_TYPES = new Map([
  ['on-site', 'On-site'],
  ['video interview', 'Video interview'],
  ['phone interview', 'Phone interview'],
]);

function createInterviewController(database) {
  async function list(req, res) {
    const conditions = ['(a.applicant_id = $1 OR j.employer_id = $1)'];
    const values = [Number(req.user.sub)];
    if (req.query.application_id !== undefined) {
      values.push(id(req.query.application_id, 'Application ID'));
      conditions.push(`a.id = $${values.length}`);
    }
    const result = await database.query(
      `SELECT i.id, i.application_id, i.scheduled_by, i.scheduled_at, i.interview_type,
              i.location_or_link, i.status, i.created_at, a.status AS application_status,
              student.full_name AS applicant_name, j.title AS job_title, c.name AS company
       FROM interview_schedules i
       JOIN applications a ON a.id = i.application_id
       JOIN jobs j ON j.id = a.job_id
       JOIN companies c ON c.id = j.company_id
       JOIN users student ON student.id = a.applicant_id AND student.status = 'active'
       WHERE ${conditions.join(' AND ')} AND i.status = 'scheduled'
       ORDER BY i.scheduled_at, i.id`,
      values,
    );
    return res.status(200).json(result.rows);
  }

  async function create(req, res) {
    const applicationId = id(req.body?.application_id, 'Application ID');
    const scheduledAtValue = req.body?.scheduled_at;
    if (typeof scheduledAtValue !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(scheduledAtValue)) {
      throw createHttpError(400, 'Interview date and time must include a timezone');
    }
    const scheduledAt = new Date(scheduledAtValue);
    if (Number.isNaN(scheduledAt.getTime())) throw createHttpError(400, 'Interview date and time must be valid');
    if (scheduledAt.getTime() <= Date.now()) throw createHttpError(400, 'Interview must be scheduled in the future');

    const type = typeof req.body?.interview_type === 'string'
      ? INTERVIEW_TYPES.get(req.body.interview_type.trim().toLowerCase())
      : null;
    if (!type) throw createHttpError(400, 'Select a valid interview format');
    const locationOrLinkValue = req.body?.location_or_link;
    let locationOrLink;
    if (type === 'Video interview' && locationOrLinkValue) {
      locationOrLink = url(locationOrLinkValue, 'Interview link', { maxLength: 1000 });
    } else {
      locationOrLink = text(locationOrLinkValue, 'Interview location', { required: false, maxLength: 1000 });
    }

    const result = await database.query(
      `INSERT INTO interview_schedules
        (application_id, scheduled_by, scheduled_at, interview_type, location_or_link)
       SELECT a.id, $2, $3, $4, $5
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE a.id = $1 AND j.employer_id = $2 AND j.deleted_at IS NULL
         AND a.status NOT IN ('withdrawn', 'rejected')
       RETURNING id, application_id, scheduled_by, scheduled_at, interview_type,
                 location_or_link, status, created_at`,
      [applicationId, Number(req.user.sub), scheduledAt.toISOString(), type, locationOrLink],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Application not found or cannot be scheduled');
    return res.status(201).json(result.rows[0]);
  }

  async function cancel(req, res) {
    const interviewId = id(req.params.id, 'Interview ID');
    const result = await database.query(
      `UPDATE interview_schedules i
       SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       WHERE i.id = $1 AND a.id = i.application_id
         AND j.employer_id = $2 AND i.status = 'scheduled'
       RETURNING i.id, i.application_id, i.status`,
      [interviewId, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Interview not found');
    return res.status(200).json(result.rows[0]);
  }

  return { list, create, cancel };
}

module.exports = { createInterviewController };
