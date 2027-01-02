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
const DEMO_MEMBERSHIP_TARGETS = new Map([
  ['chansetha2005@gmail.com', { role: 'job_seeker', planCode: 'premium-yearly', name: 'CHAN SETHA' }],
  ['hr@chip-mong-group.jobhub.demo', { role: 'employer', planCode: 'business', companyName: 'CHIP MONG GROUP' }],
]);

function normalizedWords(value) {
  return String(value || '').trim().toLocaleLowerCase('en').split(/\s+/).filter(Boolean).sort().join(' ');
}

function createAdminController(database) {
  async function listDemoMemberships(_req, res) {
    const result = await database.query(
      `SELECT us.user_id, u.email, u.full_name, u.role, c.name AS company_name,
              us.plan_code, sp.name AS plan_name, us.status,
              us.current_period_start, us.current_period_end
       FROM user_subscriptions us
       JOIN users u ON u.id = us.user_id
       JOIN subscription_plans sp ON sp.code = us.plan_code
       LEFT JOIN companies c ON c.owner_user_id = u.id
       WHERE us.activation_source = 'admin_demo_grant'
         AND us.status = 'active'
         AND us.current_period_end > CURRENT_TIMESTAMP
       ORDER BY us.current_period_end ASC, us.user_id`,
    );
    return res.status(200).json({ memberships: result.rows });
  }

  async function grantDemoMembership(req, res) {
    const email = text(req.body?.email, 'Email', { maxLength: 254 }).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw createHttpError(400, 'Enter a valid account email');
    }
    const target = DEMO_MEMBERSHIP_TARGETS.get(email);
    if (!target) throw createHttpError(400, 'This account is not an approved demo membership target');

    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const userResult = await client.query(
        `SELECT u.id, u.email, u.full_name, u.role, u.status, c.name AS company_name
         FROM users u
         LEFT JOIN companies c ON c.owner_user_id = u.id
         WHERE LOWER(u.email) = $1
         FOR UPDATE OF u`,
        [email],
      );
      const user = userResult.rows[0];
      if (!user) throw createHttpError(404, 'The requested demo account does not exist');
      if (user.status !== 'active' || user.role !== target.role ||
          (target.name && normalizedWords(user.full_name) !== normalizedWords(target.name)) ||
          (target.companyName && normalizedWords(user.company_name) !== normalizedWords(target.companyName))) {
        throw createHttpError(409, 'The account identity or role does not match the approved demo target');
      }

      const planResult = await client.query(
        `SELECT code, name, role, price_cents, features
         FROM subscription_plans
         WHERE code = $1 AND role = $2 AND price_cents > 0
         FOR SHARE`,
        [target.planCode, target.role],
      );
      const plan = planResult.rows[0];
      if (!plan) throw createHttpError(503, 'Apply monetization migrations 006 and 007 before granting demo memberships');

      await client.query(
        `UPDATE user_subscriptions
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND status = 'active'
           AND provider_subscription_id IS NULL
           AND current_period_end IS NOT NULL AND current_period_end <= CURRENT_TIMESTAMP`,
        [user.id],
      );
      const existingResult = await client.query(
        `SELECT us.plan_code, us.status, us.provider_subscription_id,
                us.activation_source, sp.price_cents
         FROM user_subscriptions us
         JOIN subscription_plans sp ON sp.code = us.plan_code
         WHERE us.user_id = $1
         FOR UPDATE OF us`,
        [user.id],
      );
      const existing = existingResult.rows[0];
      if (existing && ['active', 'past_due'].includes(existing.status) &&
          (Number(existing.price_cents) > 0 || existing.provider_subscription_id)) {
        throw createHttpError(409, 'This account already has an active paid or demo membership');
      }

      const pendingPayment = await client.query(
        `SELECT id FROM payments
         WHERE user_id = $1 AND payment_type = 'subscription' AND status = 'pending'
         LIMIT 1`,
        [user.id],
      );
      if (pendingPayment.rows.length) {
        throw createHttpError(409, 'Resolve the pending subscription checkout before granting a demo membership');
      }

      const subscriptionResult = await client.query(
        `INSERT INTO user_subscriptions
           (user_id, plan_code, status, provider, provider_customer_id,
            provider_subscription_id, current_period_start, current_period_end,
            cancel_at_period_end, cancelled_at, activation_source, granted_by, updated_at)
         VALUES ($1, $2, 'active', NULL, NULL, NULL, CURRENT_TIMESTAMP,
           CURRENT_TIMESTAMP + INTERVAL '1 year', FALSE, NULL, 'admin_demo_grant', $3, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id) DO UPDATE
         SET plan_code = EXCLUDED.plan_code,
             status = 'active',
             provider = NULL,
             provider_customer_id = NULL,
             provider_subscription_id = NULL,
             current_period_start = EXCLUDED.current_period_start,
             current_period_end = EXCLUDED.current_period_end,
             cancel_at_period_end = FALSE,
             cancelled_at = NULL,
             activation_source = 'admin_demo_grant',
             granted_by = EXCLUDED.granted_by,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_subscriptions.status IN ('cancelled', 'expired')
            OR user_subscriptions.plan_code IN ('free', 'basic')
         RETURNING user_id, plan_code, status, activation_source,
                   current_period_start, current_period_end`,
        [user.id, plan.code, id(req.user.sub, 'Administrator ID')],
      );
      const subscription = subscriptionResult.rows[0];
      if (!subscription) throw createHttpError(409, 'An active membership changed before the demo grant could be applied');

      await client.query(
        `INSERT INTO subscription_admin_events
           (user_id, admin_user_id, action, plan_code, activation_source, period_start, period_end)
         VALUES ($1, $2, 'grant', $3, 'admin_demo_grant', $4, $5)`,
        [
          user.id,
          id(req.user.sub, 'Administrator ID'),
          plan.code,
          subscription.current_period_start,
          subscription.current_period_end,
        ],
      );
      await client.query('COMMIT');
      return res.status(201).json({
        success: true,
        membership: {
          ...subscription,
          email: user.email,
          full_name: user.full_name,
          company_name: user.company_name || null,
          plan_name: plan.name,
          features: plan.features,
        },
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function revokeDemoMembership(req, res) {
    const userId = id(req.params.userId, 'User ID');
    const adminId = id(req.user.sub, 'Administrator ID');
    const client = await database.connect();
    try {
      await client.query('BEGIN');
      const userResult = await client.query(
        `SELECT u.id, u.email
         FROM users u
         WHERE u.id = $1
         FOR UPDATE`,
        [userId],
      );
      const user = userResult.rows[0];
      if (!user || !DEMO_MEMBERSHIP_TARGETS.has(String(user.email).toLowerCase())) {
        throw createHttpError(404, 'Demo membership not found');
      }
      await client.query(
        `UPDATE user_subscriptions
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND activation_source = 'admin_demo_grant'
           AND status = 'active' AND current_period_end <= CURRENT_TIMESTAMP`,
        [userId],
      );
      const revoked = await client.query(
        `UPDATE user_subscriptions
         SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP,
             cancel_at_period_end = FALSE, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND activation_source = 'admin_demo_grant'
           AND status = 'active' AND current_period_end > CURRENT_TIMESTAMP
         RETURNING plan_code, current_period_start, current_period_end`,
        [userId],
      );
      if (!revoked.rows[0]) throw createHttpError(409, 'This account has no active demo membership to revoke');
      const membership = revoked.rows[0];
      await client.query(
        `INSERT INTO subscription_admin_events
           (user_id, admin_user_id, action, plan_code, activation_source, period_start, period_end)
         VALUES ($1, $2, 'revoke', $3, 'admin_demo_grant', $4, $5)`,
        [userId, adminId, membership.plan_code, membership.current_period_start, membership.current_period_end],
      );
      await client.query('COMMIT');
      return res.status(200).json({ success: true, user_id: userId, status: 'cancelled' });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function monetization(_req, res) {
    const [totals, recentPayments, featuredJobs] = await Promise.all([
      database.query(
        `SELECT
           COALESCE(SUM(amount_cents) FILTER (WHERE status = 'succeeded' AND currency = 'USD'), 0)::BIGINT AS revenue_cents,
           COUNT(*) FILTER (WHERE status = 'succeeded')::INTEGER AS successful_payments,
           COUNT(*) FILTER (WHERE status = 'pending')::INTEGER AS pending_payments,
           COUNT(*) FILTER (WHERE status = 'failed')::INTEGER AS failed_payments,
           (SELECT COUNT(*)::INTEGER
            FROM user_subscriptions us
            JOIN subscription_plans sp ON sp.code = us.plan_code
            JOIN users u ON u.id = us.user_id
            WHERE u.role = 'job_seeker' AND sp.billing_interval IS NOT NULL
              AND us.status = 'active'
              AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)) AS active_student_pro,
           (SELECT COUNT(*)::INTEGER
            FROM user_subscriptions us
            JOIN subscription_plans sp ON sp.code = us.plan_code
            JOIN users u ON u.id = us.user_id
            WHERE u.role = 'employer' AND sp.billing_interval IS NOT NULL
              AND us.status = 'active'
              AND (us.current_period_end IS NULL OR us.current_period_end > CURRENT_TIMESTAMP)) AS active_employer_premium
         FROM payments`,
      ),
      database.query(
        `SELECT p.id, p.payment_type, p.amount_cents, p.currency, p.status,
                p.created_at, p.paid_at, u.full_name AS customer_name,
                u.email AS customer_email, sp.name AS plan_name, j.title AS job_title
         FROM payments p
         JOIN users u ON u.id = p.user_id
         LEFT JOIN subscription_plans sp ON sp.code = p.subscription_plan_code
         LEFT JOIN jobs j ON j.id = p.job_id
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT 20`,
      ),
      database.query(
        `SELECT jp.id, jp.job_id, j.title AS job_title, c.name AS company_name,
                jp.employer_id, u.full_name AS employer_name, jp.starts_at, jp.ends_at
         FROM job_promotions jp
         JOIN jobs j ON j.id = jp.job_id
         LEFT JOIN companies c ON c.id = j.company_id
         JOIN users u ON u.id = jp.employer_id
         WHERE jp.status = 'active' AND jp.ends_at > CURRENT_TIMESTAMP
         ORDER BY jp.ends_at ASC, jp.id DESC
         LIMIT 100`,
      ),
    ]);
    return res.status(200).json({
      totals: totals.rows[0],
      recentPayments: recentPayments.rows,
      featuredJobs: featuredJobs.rows,
    });
  }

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
    monetization,
    listDemoMemberships,
    grantDemoMembership,
    revokeDemoMembership,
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
