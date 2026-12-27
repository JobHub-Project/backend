const { createHttpError } = require('../errors/http-error');
const { id, pagination, text, url } = require('../utils/api-validation');

function createCompanyController(database) {
  async function list(req, res) {
    const { page, limit, offset } = pagination(req.query);
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const result = await database.query(
      `SELECT c.id, c.name, c.khmer_name, c.description, c.website, c.industry,
              c.location, c.verification_status,
              COUNT(j.id) FILTER (
                WHERE j.status IN ('open', 'active')
                  AND j.deleted_at IS NULL
                  AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
              )::INTEGER AS open_jobs
       FROM companies c
       JOIN users u ON u.id = c.owner_user_id AND u.status = 'active'
       LEFT JOIN jobs j ON j.company_id = c.id
       WHERE c.verification_status = 'verified'
         AND ($1 = '' OR c.name ILIKE $2 OR c.industry ILIKE $2)
       GROUP BY c.id
       ORDER BY c.name
       LIMIT $3 OFFSET $4`,
      [search, `%${search}%`, limit, offset],
    );
    return res.status(200).json(result.rows);
  }

  async function getById(req, res) {
    const companyId = id(req.params.id, 'Company ID');
    const result = await database.query(
      `SELECT c.id, c.name, c.khmer_name, c.description, c.website, c.industry,
              c.location, c.verification_status,
              COUNT(j.id) FILTER (
                WHERE j.status IN ('open', 'active')
                  AND j.deleted_at IS NULL
                  AND (j.deadline IS NULL OR j.deadline >= CURRENT_DATE)
              )::INTEGER AS open_jobs
       FROM companies c
       JOIN users u ON u.id = c.owner_user_id AND u.status = 'active'
       LEFT JOIN jobs j ON j.company_id = c.id
       WHERE c.id = $1 AND c.verification_status = 'verified'
       GROUP BY c.id`,
      [companyId],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Company not found');
    return res.status(200).json(result.rows[0]);
  }

  async function getLogo(req, res) {
    const companyId = id(req.params.id, 'Company ID');
    const result = await database.query(
      `SELECT ep.logo_mime_type, ep.logo_data
       FROM companies c
       JOIN users u ON u.id = c.owner_user_id AND u.status = 'active'
       JOIN employer_profiles ep ON ep.user_id = c.owner_user_id
       WHERE c.id = $1 AND c.verification_status = 'verified'`,
      [companyId],
    );
    const logo = result.rows[0];
    if (!logo?.logo_data || !logo.logo_mime_type) throw createHttpError(404, 'Company logo not found');
    res.set('Content-Type', logo.logo_mime_type);
    res.set('Cache-Control', 'public, max-age=3600');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(logo.logo_data);
  }

  async function getMine(req, res) {
    const result = await database.query(
      `SELECT c.id, c.name, c.khmer_name, c.description, c.website, c.industry,
              c.location, c.phone, c.verification_status, c.verification_reason,
              u.email
       FROM companies c
       JOIN users u ON u.id = c.owner_user_id
       WHERE c.owner_user_id = $1 AND u.status = 'active'`,
      [Number(req.user.sub)],
    );
    if (!result.rows[0]) throw createHttpError(404, 'Company profile not found');
    return res.status(200).json(result.rows[0]);
  }

  async function updateMine(req, res) {
    const values = {
      name: text(req.body?.name, 'Company name', { maxLength: 150 }),
      khmerName: text(req.body?.khmer_name, 'Khmer company name', { required: false, maxLength: 150 }),
      phone: text(req.body?.phone, 'Phone number', { required: false, maxLength: 50 }),
      location: text(req.body?.location, 'Location', { required: false, maxLength: 255 }),
      website: url(req.body?.website, 'Website', { maxLength: 255 }),
      industry: text(req.body?.industry, 'Industry', { required: false, maxLength: 150 }),
      description: text(req.body?.description, 'Description', { required: false, maxLength: 5000 }),
    };
    const userId = Number(req.user.sub);
    const client = await database.connect();

    try {
      await client.query('BEGIN');
      const company = await client.query(
        `SELECT id, name, khmer_name, website, industry, location, description, phone,
                verification_status
         FROM companies WHERE owner_user_id = $1 FOR UPDATE`,
        [userId],
      );
      const current = company.rows[0];
      const identityChanged = !current ||
        values.name !== current.name ||
        (values.khmerName || '') !== (current.khmer_name || '') ||
        (values.website || '') !== (current.website || '') ||
        (values.industry || '') !== (current.industry || '') ||
        (values.location || '') !== (current.location || '') ||
        (values.description || '') !== (current.description || '');

      if (current) {
        await client.query(
          `UPDATE companies
           SET name = $1, khmer_name = $2, phone = $3,
               location = $4, website = $5,
               industry = $6, description = $7,
               verification_status = CASE WHEN $9 THEN 'pending' ELSE verification_status END,
               verification_reason = CASE WHEN $9 THEN NULL ELSE verification_reason END,
               verified_at = CASE WHEN $9 THEN NULL ELSE verified_at END,
               updated_at = CURRENT_TIMESTAMP
           WHERE owner_user_id = $8`,
          [
            values.name,
            values.khmerName,
            values.phone || current.phone,
            values.location || '',
            values.website,
            values.industry || '',
            values.description || '',
            userId,
            identityChanged,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO companies
            (owner_user_id, name, khmer_name, phone, location, website, industry, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            userId,
            values.name,
            values.khmerName,
            values.phone || '',
            values.location || '',
            values.website,
            values.industry || '',
            values.description || '',
          ],
        );
      }
      await client.query(
        `INSERT INTO employer_profiles
          (user_id, contact_phone, company_name, website, industry, company_location, description)
         VALUES ($7, COALESCE($2, ''), $1, $3, COALESCE($4, ''), COALESCE($5, ''), COALESCE($6, ''))
         ON CONFLICT (user_id) DO UPDATE
         SET company_name = EXCLUDED.company_name,
             contact_phone = CASE WHEN $2 IS NULL THEN employer_profiles.contact_phone ELSE $2 END,
             website = EXCLUDED.website,
             industry = EXCLUDED.industry,
             company_location = EXCLUDED.company_location,
             description = EXCLUDED.description`,
        [
          values.name,
          values.phone,
          values.website,
          values.industry,
          values.location,
          values.description,
          userId,
        ],
      );
      await client.query(
        'UPDATE users SET company_name = $1 WHERE id = $2 AND role = $3',
        [values.name, userId, 'employer'],
      );
      await client.query('COMMIT');
      return res.status(200).json({ success: true, message: 'Company profile updated' });
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('Failed to roll back company profile update:', rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { list, getById, getLogo, getMine, updateMine };
}

module.exports = { createCompanyController };
