const JOB_STATUSES = Object.freeze(['draft', 'open', 'closed']);
const APPLICATION_STATUSES = Object.freeze([
  'pending',
  'reviewed',
  'shortlisted',
  'interview',
  'accepted',
  'rejected',
  'withdrawn',
]);

function publicJobStatus(status) {
  return status === 'active' ? 'open' : status;
}

function publicApplicationStatus(status) {
  if (status === 'reviewing') return 'reviewed';
  if (status === 'hired') return 'accepted';
  return status;
}

module.exports = {
  APPLICATION_STATUSES,
  JOB_STATUSES,
  publicApplicationStatus,
  publicJobStatus,
};
