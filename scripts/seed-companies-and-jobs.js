require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { loadConfig } = require('../src/config/env');
const { createPool } = require('../src/config/db');
const sampleCompanies = require('../../frontend/js/company-samples');

const LOGO_FILES = {
  'aba bank': ['ABA.png', 'image/png'],
  'acleda bank': ['AC.png', 'image/png'],
  'canadia bank': ['canadai.png', 'image/png'],
  'chip mong group': ['chip mong.png', 'image/png'],
  'wing bank': ['Wing .png', 'image/png'],
  'sathapana bank': ['sathapana-bank.png', 'image/png'],
  'prince bank': ['prince-bank.png', 'image/png'],
  'phillip bank': ['phillip-bank.png', 'image/png'],
  'ftb bank': ['ftb-bank.png', 'image/png'],
  'smart axiata': ['smart-axiata.png', 'image/png'],
  'cellcard': ['cellcard.png', 'image/png'],
  'metfone': ['metfone.png', 'image/png'],
  'khmer beverages': ['khmer-beverages.png', 'image/png'],
  'royal group': ['royal-group.png', 'image/png'],
  'amret': ['amret.png', 'image/png'],
  'lucky supermarket': ['lucky-supermarket.png', 'image/png'],
  'kfc': ['kfc.png', 'image/png'],
  'techo international airport': ['techo-airport-logo.png', 'image/png'],
  'siem reap angkor international airport': ['siem-reap-angkor-airport-logo.png', 'image/png'],
  'sihanoukville international airport': ['sihanoukville-airport-logo.png', 'image/png'],
};

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function salaryForRole(role) {
  const normalized = String(role || '').toLowerCase();
  if (/developer|engineer|it |software|network|data/.test(normalized)) return [500, 900];
  if (/account|finance|credit|loan|quality|management/.test(normalized)) return [400, 700];
  if (/marketing|sales|digital|property|supply/.test(normalized)) return [350, 650];
  return [300, 550];
}

function loadLogo(companyName) {
  const entry = LOGO_FILES[String(companyName || '').trim().toLowerCase()];
  if (!entry) return null;
  const [fileName, mimeType] = entry;
  const fullPath = path.join(__dirname, '..', '..', 'frontend', 'img', fileName);
  if (!fs.existsSync(fullPath)) return null;
  const data = fs.readFileSync(fullPath);
  if (data.length > 5 * 1024 * 1024) return null;
  return { fileName, mimeType, data };
}

async function main() {
  const rawPassword = process.env.SEED_PASSWORD || crypto.randomBytes(12).toString('base64url') + '1';
  if (rawPassword.length < 8 || !/\d/.test(rawPassword)) {
    throw new Error('SEED_PASSWORD must be at least 8 characters and include a number.');
  }
  const passwordHash = await bcrypt.hash(rawPassword, 12);
  const deadline = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const companies = sampleCompanies.filter((company) => !company.is_former);

  const pool = createPool(loadConfig().database);
  const client = await pool.connect();
  let createdAccounts = 0;
  let createdJobs = 0;
  const accounts = [];

  try {
    await client.query('BEGIN');
    for (const company of companies) {
      const slug = slugify(company.name);
      const email = `hr@${slug}.jobhub.demo`;
      const phone = '+855 23 000 000';
      const logo = loadLogo(company.name);

      let userRow = (await client.query(
        'SELECT id, email FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1',
        [email],
      )).rows[0];

      if (!userRow) {
        userRow = (await client.query(
          `INSERT INTO users (full_name, email, password_hash, role, company_name, status)
           VALUES ($1, $2, $3, 'employer', $4, 'active')
           RETURNING id, email`,
          [`${company.name} HR`, email, passwordHash, company.name],
        )).rows[0];
        createdAccounts += 1;
      }

      await client.query(
        `INSERT INTO employer_profiles
          (user_id, contact_phone, company_name, website, industry, company_location, description,
           terms_accepted_at, privacy_accepted_at, logo_file_name, logo_mime_type, logo_data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, $8, $9, $10)
         ON CONFLICT (user_id) DO UPDATE
         SET logo_file_name = COALESCE(employer_profiles.logo_file_name, EXCLUDED.logo_file_name),
             logo_mime_type = COALESCE(employer_profiles.logo_mime_type, EXCLUDED.logo_mime_type),
             logo_data = COALESCE(employer_profiles.logo_data, EXCLUDED.logo_data)`,
        [
          userRow.id,
          phone,
          company.name,
          company.website || null,
          company.industry || '',
          company.location || 'Cambodia',
          company.description || '',
          logo?.fileName || null,
          logo?.mimeType || null,
          logo?.data || null,
        ],
      );

      let companyRow = (await client.query(
        'SELECT id FROM companies WHERE owner_user_id = $1 LIMIT 1',
        [userRow.id],
      )).rows[0];

      if (!companyRow) {
        companyRow = (await client.query(
          `INSERT INTO companies
            (owner_user_id, name, khmer_name, description, website, industry, location, phone,
             verification_status, verified_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'verified', CURRENT_TIMESTAMP)
           RETURNING id`,
          [
            userRow.id,
            company.name,
            company.khmer_name || null,
            company.description || '',
            company.website || null,
            company.industry || '',
            company.location || 'Cambodia',
            phone,
          ],
        )).rows[0];
      } else {
        await client.query(
          `UPDATE companies
           SET verification_status = 'verified',
               verified_at = COALESCE(verified_at, CURRENT_TIMESTAMP),
               khmer_name = COALESCE(khmer_name, $1)
           WHERE id = $2`,
          [company.khmer_name || null, companyRow.id],
        );
      }

      const roles = (company.example_roles_en || []).slice(0, 2);
      for (let i = 0; i < roles.length; i += 1) {
        const roleEn = roles[i];
        const roleKm = company.example_roles_km?.[i] || roleEn;
        const title = `${roleKm} (${roleEn})`;
        const exists = await client.query(
          `SELECT id FROM jobs
           WHERE employer_id = $1 AND title = $2 AND deleted_at IS NULL
           LIMIT 1`,
          [userRow.id, title],
        );
        if (exists.rows.length) continue;

        const [salaryMin, salaryMax] = salaryForRole(roleEn);
        const description = `${roleEn} opportunity at ${company.name}. ${company.description || ''}`.trim();
        const responsibilities = `Support daily ${roleEn.toLowerCase()} operations, collaborate with the team, maintain accurate records, and deliver reliable service.`;
        const requirements = 'Relevant studies or entry-level experience, good communication skills, teamwork, and willingness to learn.';
        const requiredSkills = `${roleEn}, Communication, Teamwork, Time Management`;

        const insertedJob = (await client.query(
          `INSERT INTO jobs
            (employer_id, company_id, title, company_name, location, job_type, description,
             salary_min, salary_max, status, category, work_arrangement, experience_level,
             responsibilities, requirements, required_skills, deadline, salary_period)
           VALUES ($1, $2, $3, $4, $5, 'full-time', $6, $7, $8, 'open', $9, 'On-site',
                   'Entry-level', $10, $11, $12, $13, 'month')
           RETURNING id`,
          [
            userRow.id,
            companyRow.id,
            title,
            company.name,
            company.location || 'Phnom Penh',
            description,
            salaryMin,
            salaryMax,
            company.industry || 'General',
            responsibilities,
            requirements,
            requiredSkills,
            deadline,
          ],
        )).rows[0];
        createdJobs += 1;

        await client.query(
          `INSERT INTO notifications (user_id, job_id, title, company)
           SELECT u.id, $1, $2, $3
           FROM users u
           WHERE u.role = 'job_seeker' AND u.status = 'active'`,
          [insertedJob.id, title, company.name],
        );
      }

      accounts.push({ company: company.name, email, jobsCount: roles.length });
    }

    await client.query('COMMIT');
    console.log('SEED_COMPLETE');
    console.log('CREATED_ACCOUNTS:', createdAccounts);
    console.log('CREATED_JOBS:', createdJobs);
    console.log('TOTAL_COMPANIES:', accounts.length);
    console.log('SAMPLE_EMAILS:', accounts.slice(0, 5).map((a) => `${a.company} -> ${a.email}`));
    if (!process.env.SEED_PASSWORD) {
      console.log('GENERATED_SEED_PASSWORD:', rawPassword);
    }
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('SEED_FAILED:', error.message);
  process.exitCode = 1;
});
