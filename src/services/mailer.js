const { createHttpError } = require('../errors/http-error');

function createMailer({ resendApiKey = null, emailFrom = null, appBaseUrl = 'http://localhost:5500' } = {}) {
  const normalizedKey = typeof resendApiKey === 'string' && resendApiKey.trim() ? resendApiKey.trim() : null;
  const normalizedFrom = typeof emailFrom === 'string' && emailFrom.trim() ? emailFrom.trim() : null;
  const normalizedBaseUrl = String(appBaseUrl || 'http://localhost:5500').replace(/\/+$/, '');

  function isConfigured() {
    return Boolean(normalizedKey && normalizedFrom);
  }

  async function sendEmail({ to, subject, text, html }) {
    if (!isConfigured()) {
      throw createHttpError(503, 'Email delivery is not configured on this server');
    }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalizedKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: normalizedFrom,
        to: [to],
        subject,
        text,
        html,
      }),
    });
    if (!response.ok) {
      throw createHttpError(502, 'Failed to send email');
    }
    return response.json().catch(() => ({}));
  }

  return {
    isConfigured,
    appBaseUrl: normalizedBaseUrl,
    sendEmail,
  };
}

module.exports = { createMailer };
