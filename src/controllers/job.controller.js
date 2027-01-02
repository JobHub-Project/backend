const { createHttpError } = require('../errors/http-error');
const { JOB_STATUSES, publicJobStatus } = require('../domain/status');
const { id, pagination, text } = require('../utils/api-validation');

const JOB_TYPES = ['full-time', 'part-time', 'internship', 'contract'];
const ARRANGEMENTS = new Map([
  ['remote', 'Remote'],
  ['on-site', 'On-site'],
  ['onsite', 'On-site'],
  ['hybrid', 'Hybrid'],
]);
const EXPERIENCE_LEVELS = new Map([
  ['entry-level', 'Entry-level'],
  ['junior', 'Junior'],
  ['mid-level', 'Mid-level'],
  ['senior', 'Senior'],
]);

function optionalNumber(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 99999999.99) {
    throw createHttpError(400, `${label} must be a non-negative number`);
  }
  return parsed;
}

function optionalDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw createHttpError(400, 'Deadline must be a valid date');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw createHttpError(400, 'Deadline must be a valid date');
  }
  return value;
}

function validateJobFields(body, { partial = false } = {}) {
  const has = (name) => Object.hasOwn(body, name);
  const fields = {};
  const required = (name, label, maxLength) => {
    if (partial && !has(name)) return;
    fields[name] = text(body[name], label, { maxLength });
  };
  const optional = (name, label, maxLength) => {
    if (!has(name)) return;
    fields[name] = text(body[name], label, { required: false, maxLength });
  };

  required('title', 'Job title', 200);
  required('description', 'Job description', 50000);
  optional('category', 'Category', 100);
  optional('location', 'Location', 255);
  optional('responsibilities', 'Responsibilities', 10000);
  optional('requirements', 'Requirements', 10000);
  optional('required_skills', 'Required skills', 2000);

  if (has('job_type')) {
    if (!JOB_TYPES.includes(body.job_type)) throw createHttpError(400, 'Select a valid job type');
    fields.job_type = body.job_type;
  }
  if (has('work_arrangement')) {
    const arrangement = ARRANGEMENTS.get(String(body.work_arrangement).trim().toLowerCase());
    if (!arrangement) throw createHttpError(400, 'Select a valid work arrangement');
    fields.work_arrangement = arrangement;
  }
  if (has('experience_level')) {
    const experienceLevel = EXPERIENCE_LEVELS.get(String(body.experience_level).trim().toLowerCase());
    if (!experienceLevel) throw createHttpError(400, 'Select a valid experience level');
    fields.experience_level = experienceLevel;
  }
  if (has('salary_min')) fields.salary_min = optionalNumber(body.salary_min, 'Minimum salary');
  if (has('salary_max')) fields.salary_max = optionalNumber(body.salary_max, 'Maximum salary');
  if (has('deadline')) fields.deadline = optionalDate(body.deadline);
  if (has('salary_max_open_ended')) {
    if (typeof body.salary_max_open_ended !== 'boolean') {
      throw createHttpError(400, 'salary_max_open_ended must be a boolean');
    }
    fields.salary_max_open_ended = body.salary_max_open_ended;
  }
  if (has('salary_period')) {
    if (!['hour', 'month', 'year'].includes(body.salary_period)) {
      throw createHttpError(400, 'Salary period must be hour, month, or year');
    }
    fields.salary_period = body.salary_period;
  }
  if (has('salary_note')) fields.salary_note = text(body.salary_note, 'Salary note', { required: false, maxLength: 1000 });

  const minSalary = fields.salary_min;
  const maxSalary = fields.salary_max;
  if (minSalary !== undefined && maxSalary !== undefined && minSalary !== null && maxSalary !== null &&
      minSalary > maxSalary) {
    throw createHttpError(400, 'Maximum salary must be greater than or equal to minimum salary');
  }
  return fields;
}

function mapJob(row) {
  if (!row) return row;
  return { ...row, status: publicJobStatus(row.status) };
}

function createJobController(database) {
  async function listPublic(req, res) {
    const { page, limit, offset } = pagination(req.query);
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const location = typeof req.query.location === 'string' ? req.query.location.trim() : '';
    const type = req.query.type;
    const conditions = [
      "j.status IN ('open', 'active')",
      'j.deleted_at IS NULL',
      '(j.deadline IS NULL OR j.deadline >= CURRENT_DATE)',
      "c.verification_status = 'verified'",
      "u.status = 'active'",
    ];
    const values = [];
    const addFilter = (condition, value) => {
      values.push(value);
      conditions.push(condition.replace('?', `$${values.length}`));
    };
    if (search) {
      values.push(`%${search}%`);
      const parameter = `$${values.length}`;
      conditions.push(`(j.title ILIKE ${parameter} OR c.name ILIKE ${parameter}
        OR j.description ILIKE ${parameter} OR COALESCE(j.required_skills, '') ILIKE ${parameter})`);
    }
    if (location) addFilter('j.location ILIKE ?', `%${location}%`);
    const types = Array.isArray(type) ? type : type ? [type] : [];
    if (types.length) {
      if (types.some((item) => !JOB_TYPES.includes(item))) throw createHttpError(400, 'Select a valid job type');
      values.push(types);
      conditions.push(`j.job_type = ANY($${values.length})`);
    }
    const arrangement = req.query.arrangement;
    if (arrangement) {
      const requested = Array.isArray(arrangement) ? arrangement : [arrangement];
      const normalized = requested.map((item) => ARRANGEMENTS.get(String(item).trim().toLowerCase()));
      if (normalized.some((item) => !item)) throw createHttpError(400, 'Select a valid work arrangement');
      values.push(normalized);
      conditions.push(`j.work_arrangement = ANY($${values.length})`);
    }
    const experience = req.query.experience;
    if (experience) {
      const requested = Array.isArray(experience) ? experience : [experience];
      const normalized = requested.map((item) => EXPERIENCE_LEVELS.get(String(item).trim().toLowerCase()));
      if (normalized.some((item) => !item)) throw createHttpError(400, 'Select a valid experience level');
      values.push(normalized);
      conditions.push(`j.experience_level = ANY($${values.length})`);
    }
    if (req.query.salary_min !== undefined) {
      const minimum = optionalNumber(req.query.salary_min, 'Minimum salary');
      values.push(minimum);
      conditions.push(`COALESCE(j.salary_max, j.salary_min, 0) >= $${values.length}`);
    }
    if (req.query.salary_max !== undefined) {
      const maximum = optionalNumber(req.query.salary_max, 'Maximum salary');
      values.push(maximum);
      conditions.push(`COALESCE(j.salary_min, j.salary_max, 0) <= $${values.length}`);
    }
    const where = conditions.join(' AND ');
    const count = await database.query(
      `SELECT COUNT(*)::INTEGER AS total
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       JOIN users u ON u.id = c.owner_user_id
       WHERE ${where}`,
      values,
    );
    const result = await database.query(
      `SELECT j.id, j.employer_id, j.company_id, j.title, c.name AS company,
              c.khmer_name AS company_khmer_name, j.location, j.job_type, j.category,
              j.work_arrangement, j.experience_level, j.description, j.responsibilities,
              j.requirements, j.required_skills, j.salary_min, j.salary_max,
              j.salary_max_open_ended, j.salary_period, j.salary_note, j.deadline,
              j.status, j.created_at, COALESCE(promotion.is_featured, FALSE) AS is_featured,
              promotion.ends_at AS featured_until
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       JOIN users u ON u.id = c.owner_user_id
       LEFT JOIN LATERAL (
         SELECT TRUE AS is_featured, jp.ends_at
         FROM job_promotions jp
         WHERE jp.job_id = j.id AND jp.status = 'active'
           AND jp.starts_at <= CURRENT_TIMESTAMP AND jp.ends_at > CURRENT_TIMESTAMP
         ORDER BY jp.ends_at DESC
         LIMIT 1
       ) promotion ON TRUE
       WHERE ${where}
       ORDER BY promotion.is_featured DESC NULLS LAST, j.created_at DESC, j.id DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, limit, offset],
    );
    return res.status(200).json({
      jobs: result.rows.map(mapJob),
      page,
      limit,
      total: count.rows[0].total,
    });
  }

  async function listRecommended(req, res) {
    const userId = Number(req.user.sub);
    const premium = await database.query(
      `SELECT 1
       FROM user_subscriptions us
       JOIN subscription_plans sp ON sp.code = us.plan_code
       WHERE us.user_id = $1 AND sp.role = 'job_seeker'
         AND sp.billing_interval IS NOT NULL AND us.status = 'active'
         AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
       LIMIT 1`,
      [userId],
    );
    if (!premium.rows.length) {
      throw createHttpError(403, 'Skill-based job recommendations are a Student Pro feature');
    }
    const result = await database.query(
      `SELECT j.id, j.employer_id, j.company_id, j.title, c.name AS company,
              c.khmer_name AS company_khmer_name, j.location, j.job_type, j.category,
              j.work_arrangement, j.experience_level, j.description, j.required_skills,
              j.salary_min, j.salary_max, j.salary_period, j.deadline, j.status,
              j.created_at,
              (SELECT COUNT(*)::INTEGER
               FROM regexp_split_to_table(COALESCE(j.required_skills, ''), '[,;[:space:]/|]+') required(skill)
               WHERE trim(required.skill) <> ''
                 AND EXISTS (
                   SELECT 1
                   FROM regexp_split_to_table(COALESCE(profile.skills, ''), '[,;[:space:]/|]+') candidate(skill)
                   WHERE lower(trim(candidate.skill)) = lower(trim(required.skill))
                 )) AS matching_skills
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       JOIN users employer ON employer.id = j.employer_id AND employer.status = 'active'
       LEFT JOIN student_profiles profile ON profile.user_id = $1
       WHERE j.status IN ('open', 'active') AND j.deleted_at IS NULL
         AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
         AND c.verification_status = 'verified'
       ORDER BY matching_skills DESC, j.created_at DESC, j.id DESC
       LIMIT 50`,
      [userId],
    );
    return res.status(200).json({
      jobs: result.rows.map(mapJob),
      matchingProfileSkills: true,
    });
  }

  async function getPublic(req, res) {
    const jobId = id(req.params.id, 'Job ID');
    const result = await database.query(
      `SELECT j.id, j.employer_id, j.company_id, j.title, c.name AS company,
              c.khmer_name AS company_khmer_name, j.location, j.job_type, j.category,
              j.work_arrangement, j.experience_level, j.description, j.responsibilities,
              j.requirements, j.required_skills, j.salary_min, j.salary_max,
              j.salary_max_open_ended, j.salary_period, j.salary_note, j.deadline,
              j.status, j.created_at, COALESCE(promotion.is_featured, FALSE) AS is_featured,
              promotion.ends_at AS featured_until
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       JOIN users u ON u.id = c.owner_user_id
       LEFT JOIN LATERAL (
         SELECT TRUE AS is_featured, jp.ends_at
         FROM job_promotions jp
         WHERE jp.job_id = j.id AND jp.status = 'active'
           AND jp.starts_at <= CURRENT_TIMESTAMP AND jp.ends_at > CURRENT_TIMESTAMP
         ORDER BY jp.ends_at DESC
         LIMIT 1
       ) promotion ON TRUE
       WHERE j.id = $1 AND j.deleted_at IS NULL
         AND j.status IN ('open', 'active')
         AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
         AND c.verification_status = 'verified' AND u.status = 'active'`,
      [jobId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Job not found or no longer open');
    return res.status(200).json(mapJob(result.rows[0]));
  }

  async function listMine(req, res) {
    const result = await database.query(
      `SELECT j.id, j.employer_id, j.company_id, j.title, c.name AS company,
              c.khmer_name AS company_khmer_name, j.location, j.job_type, j.category,
              j.work_arrangement, j.experience_level, j.description, j.responsibilities,
              j.requirements, j.required_skills, j.salary_min, j.salary_max,
              j.salary_max_open_ended, j.salary_period, j.salary_note, j.deadline,
              j.status, j.created_at, COUNT(a.id)::INTEGER AS applicants,
              COALESCE(promotion.is_featured, FALSE) AS is_featured,
              promotion.status AS promotion_status, promotion.ends_at AS featured_until
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       LEFT JOIN LATERAL (
         SELECT jp.status, (jp.status = 'active' AND jp.starts_at <= CURRENT_TIMESTAMP
           AND jp.ends_at > CURRENT_TIMESTAMP) AS is_featured, jp.ends_at
        FROM job_promotions jp
         WHERE jp.job_id = j.id AND jp.status IN ('pending', 'active')
         ORDER BY jp.created_at DESC, jp.id DESC
        LIMIT 1
       ) promotion ON TRUE
       LEFT JOIN applications a ON a.job_id = j.id
       WHERE j.employer_id = $1 AND j.deleted_at IS NULL
       GROUP BY j.id, c.id, promotion.is_featured, promotion.status, promotion.ends_at
       ORDER BY j.created_at DESC, j.id DESC`,
      [Number(req.user.sub)],
    );
    return res.status(200).json(result.rows.map(mapJob));
  }

  async function getMine(req, res) {
    const jobId = id(req.params.id, 'Job ID');
    const result = await database.query(
      `SELECT j.*, c.name AS company, c.khmer_name AS company_khmer_name,
              COALESCE(promotion.is_featured, FALSE) AS is_featured,
              promotion.status AS promotion_status,
              promotion.ends_at AS featured_until
       FROM jobs j
       JOIN companies c ON c.id = j.company_id
       LEFT JOIN LATERAL (
         SELECT jp.status, (jp.status = 'active' AND jp.starts_at <= CURRENT_TIMESTAMP
           AND jp.ends_at > CURRENT_TIMESTAMP) AS is_featured, jp.ends_at
         FROM job_promotions jp
         WHERE jp.job_id = j.id AND jp.status IN ('pending', 'active')
         ORDER BY jp.created_at DESC, jp.id DESC
         LIMIT 1
       ) promotion ON TRUE
       WHERE j.id = $1 AND j.employer_id = $2 AND j.deleted_at IS NULL`,
      [jobId, Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Job not found');
    return res.status(200).json(mapJob(result.rows[0]));
  }

  async function employerCompany(userId) {
    const result = await database.query(
      `SELECT id, name, verification_status
       FROM companies WHERE owner_user_id = $1`,
      [userId],
    );
    if (!result.rows[0]) throw createHttpError(403, 'Complete your company profile before posting jobs');
    return result.rows[0];
  }

  async function notifyStudentsForJob(job) {
    if (!job || job.status !== 'open') return;
    await database.query(
      `INSERT INTO notifications (user_id, job_id, title, company)
       SELECT u.id, $1, $2, $3
       FROM users u
       WHERE u.role = 'job_seeker' AND u.status = 'active'`,
      [job.id, job.title, job.company || job.company_name || 'Employer'],
    );
  }

  async function enforceActiveJobLimit(employerId, excludeJobId = null) {
    const planResult = await database.query(
      `SELECT sp.code, sp.name, sp.active_job_limit
       FROM subscription_plans sp
       WHERE sp.code = COALESCE((
         SELECT us.plan_code
         FROM user_subscriptions us
         WHERE us.user_id = $1 AND us.status = 'active'
           AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)
         LIMIT 1
       ), 'basic')`,
      [employerId],
    );
    const plan = planResult.rows[0];
    if (!plan || plan.active_job_limit === null || plan.active_job_limit === undefined) return;
    const countResult = await database.query(
      `SELECT COUNT(*)::INTEGER AS count
       FROM jobs
       WHERE employer_id = $1
         AND deleted_at IS NULL
         AND status IN ('open', 'active')
         AND ($2::INTEGER IS NULL OR id <> $2::INTEGER)`,
      [employerId, excludeJobId],
    );
    const activeCount = countResult.rows[0]?.count || 0;
    if (activeCount >= Number(plan.active_job_limit)) {
      throw createHttpError(
        403,
        `Your ${plan.name} plan allows up to ${plan.active_job_limit} active jobs. Close an existing job or upgrade your plan.`,
      );
    }
  }

  async function create(req, res) {
    const fields = validateJobFields(req.body || {});
    const status = req.body.status || 'open';
    if (!['draft', 'open'].includes(status)) throw createHttpError(400, 'Job status must be draft or open');
    const userId = Number(req.user.sub);
    const company = await employerCompany(userId);
    const publishedStatus = company.verification_status === 'verified' ? status : 'draft';
    if (publishedStatus === 'open') {
      if (fields.deadline && fields.deadline < new Date().toISOString().slice(0, 10)) {
        throw createHttpError(400, 'An open job must have a deadline in the future');
      }
      await enforceActiveJobLimit(userId);
    }
    const values = {
      ...fields,
      job_type: fields.job_type || 'full-time',
      work_arrangement: fields.work_arrangement || 'On-site',
      experience_level: fields.experience_level || 'Entry-level',
      salary_period: fields.salary_period || 'month',
    };
    const created = await database.query(
      `INSERT INTO jobs
        (employer_id, company_id, title, company_name, location, job_type, description,
         salary_min, salary_max, status, category, work_arrangement, experience_level,
         salary_note, responsibilities, requirements, required_skills, deadline,
         salary_max_open_ended, salary_period)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       RETURNING id`,
      [
        userId,
        company.id,
        values.title,
        company.name,
        values.location || null,
        values.job_type,
        values.description,
        values.salary_min ?? null,
        values.salary_max ?? null,
        publishedStatus,
        values.category || null,
        values.work_arrangement,
        values.experience_level,
        values.salary_note || null,
        values.responsibilities || null,
        values.requirements || null,
        values.required_skills || null,
        values.deadline || null,
        values.salary_max_open_ended || false,
        values.salary_period,
      ],
    );
    const result = await database.query(
      `SELECT j.*, c.name AS company, c.khmer_name AS company_khmer_name
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE j.id = $1`,
      [created.rows[0].id],
    );
    const createdJob = mapJob(result.rows[0]);
    if (createdJob?.status === 'open') {
      await notifyStudentsForJob(createdJob);
    }
    return res.status(201).json(createdJob);
  }

  async function update(req, res) {
    const jobId = id(req.params.id, 'Job ID');
    const fields = validateJobFields(req.body || {}, { partial: true });
    const requestedStatus = req.body.status;
    if (requestedStatus !== undefined && !JOB_STATUSES.includes(requestedStatus)) {
      throw createHttpError(400, 'Job status must be draft, open, or closed');
    }
    const userId = Number(req.user.sub);
    const currentResult = await database.query(
      `SELECT j.*, c.name AS company, c.verification_status
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE j.id = $1 AND j.employer_id = $2 AND j.deleted_at IS NULL`,
      [jobId, userId],
    );
    const current = currentResult.rows[0];
    if (!current) throw createHttpError(404, 'Job not found');

    const company = await employerCompany(userId);
    const values = {
      title: fields.title ?? current.title,
      location: fields.location === undefined ? current.location : fields.location,
      job_type: fields.job_type ?? current.job_type,
      description: fields.description ?? current.description,
      salary_min: fields.salary_min === undefined ? current.salary_min : fields.salary_min,
      salary_max: fields.salary_max === undefined ? current.salary_max : fields.salary_max,
      status: requestedStatus || publicJobStatus(current.status),
      category: fields.category === undefined ? current.category : fields.category,
      work_arrangement: fields.work_arrangement ?? current.work_arrangement,
      experience_level: fields.experience_level ?? current.experience_level,
      salary_note: fields.salary_note === undefined ? current.salary_note : fields.salary_note,
      responsibilities: fields.responsibilities === undefined ? current.responsibilities : fields.responsibilities,
      requirements: fields.requirements === undefined ? current.requirements : fields.requirements,
      required_skills: fields.required_skills === undefined ? current.required_skills : fields.required_skills,
      deadline: fields.deadline === undefined ? current.deadline : fields.deadline,
      salary_max_open_ended: fields.salary_max_open_ended ?? current.salary_max_open_ended,
      salary_period: fields.salary_period ?? current.salary_period,
    };
    if (values.status === 'open' && company.verification_status !== 'verified') values.status = 'draft';
    if (values.status === 'open') {
      if (values.deadline &&
          String(values.deadline).slice(0, 10) < new Date().toISOString().slice(0, 10)) {
        throw createHttpError(400, 'An open job must have a deadline in the future');
      }
      if (publicJobStatus(current.status) !== 'open') {
        await enforceActiveJobLimit(userId, jobId);
      }
    }
    if (values.salary_min !== null && values.salary_max !== null &&
        Number(values.salary_min) > Number(values.salary_max)) {
      throw createHttpError(400, 'Maximum salary must be greater than or equal to minimum salary');
    }

    const updated = await database.query(
      `UPDATE jobs
       SET title = $1, company_name = $2, location = $3, job_type = $4, description = $5,
           salary_min = $6, salary_max = $7, status = $8, category = $9,
           work_arrangement = $10, experience_level = $11, salary_note = $12,
           responsibilities = $13, requirements = $14, required_skills = $15,
           deadline = $16, salary_max_open_ended = $17, salary_period = $18,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $19 AND employer_id = $20 AND deleted_at IS NULL
       RETURNING id`,
      [
        values.title, company.name, values.location, values.job_type, values.description,
        values.salary_min, values.salary_max, values.status, values.category,
        values.work_arrangement, values.experience_level, values.salary_note,
        values.responsibilities, values.requirements, values.required_skills,
        values.deadline, values.salary_max_open_ended, values.salary_period, jobId, userId,
      ],
    );
    if (!updated.rows.length) throw createHttpError(404, 'Job not found');
    const result = await database.query(
      `SELECT j.*, c.name AS company, c.khmer_name AS company_khmer_name
       FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = $1`,
      [jobId],
    );
    const updatedJob = mapJob(result.rows[0]);
    if (publicJobStatus(current.status) !== 'open' && updatedJob?.status === 'open') {
      await notifyStudentsForJob(updatedJob);
    }
    return res.status(200).json(updatedJob);
  }

  async function remove(req, res) {
    const jobId = id(req.params.id, 'Job ID');
    const result = await database.query(
      `UPDATE jobs
       SET status = 'closed', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND employer_id = $2 AND deleted_at IS NULL
       RETURNING id`,
      [jobId, Number(req.user.sub)],
    );
    if (!result.rows.length) throw createHttpError(404, 'Job not found');
    return res.status(200).json({ success: true, message: 'Job removed' });
  }

  async function createStarterJobs(req, res) {
    const company = await employerCompany(Number(req.user.sub));
    const status = 'draft';
    const templates = [
      ['Customer Service Assistant', 'Support customers and help resolve service requests.', 'Customer Service'],
      ['Junior IT Support Officer', 'Provide first-line technical support and maintain workplace devices.', 'IT Support'],
      ['Digital Marketing Assistant', 'Assist with campaign planning, content, and performance reporting.', 'Digital Marketing'],
    ];
    const client = await database.connect();
    let created = 0;
    try {
      await client.query('BEGIN');
      for (const [title, description, requiredSkills] of templates) {
        await client.query(
          `INSERT INTO jobs
            (employer_id, company_id, title, company_name, job_type, description, status,
             category, work_arrangement, experience_level, required_skills, salary_period)
           VALUES ($1, $2, $3, $4, 'full-time', $5, $6, 'General', 'On-site',
                   'Entry-level', $7, 'month')`,
          [Number(req.user.sub), company.id, title, company.name, description, status, requiredSkills],
        );
        created += 1;
      }
      await client.query('COMMIT');
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) {
        console.error('Failed to roll back starter jobs:', rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
    return res.status(201).json({ success: true, created, status });
  }

  return {
    listPublic,
    listRecommended,
    getPublic,
    listMine,
    getMine,
    create,
    update,
    remove,
    createStarterJobs,
  };
}

module.exports = { createJobController, validateJobFields };
