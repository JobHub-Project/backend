const DATABASE_ROLES = Object.freeze({
  student: 'job_seeker',
  job_seeker: 'job_seeker',
  employer: 'employer',
  admin: 'admin',
});

const FRONTEND_ROLES = Object.freeze({
  job_seeker: 'student',
  student: 'student',
  employer: 'employer',
  admin: 'admin',
});

function toDatabaseRole(role) {
  return DATABASE_ROLES[role] || null;
}

function toFrontendRole(role) {
  return FRONTEND_ROLES[role] || null;
}

module.exports = { toDatabaseRole, toFrontendRole };
