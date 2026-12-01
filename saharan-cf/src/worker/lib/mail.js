// Transactional email through Brevo.
//
// Workers cannot open an SMTP connection, so mail goes out over HTTPS to a
// provider. BREVO_API_KEY is a wrangler secret; with no key set, send() is a
// no-op that reports why, and every caller is written so that nothing is lost
// when mail is unavailable -- a contact message is stored in D1 first and
// read in the admin whether or not it was ever emailed.
//
// Docs: POST https://api.brevo.com/v3/smtp/email, key in an `api-key` header,
// 201 on success with {messageId}, 400 with {code, message}.

const SEND_URL = 'https://api.brevo.com/v3/smtp/email';

/** Who mail appears to come from. Overridable in settings, so no redeploy. */
async function sender(env) {
  const rows = await env.DB.prepare(
    "SELECT key, value FROM settings WHERE key IN ('mail_from', 'mail_from_name')",
  ).all();
  const s = Object.fromEntries((rows.results || []).map((r) => [r.key, r.value]));
  return {
    email: s.mail_from || 'noreply@saharanstyles.com',
    name: s.mail_from_name || 'Saharan Styles',
  };
}

/** Minimal, safe HTML for a message whose body is plain text. */
const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const textToHtml = (text) =>
  `<div style="font:15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#222">`
  + escapeHtml(text).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('')
  + `</div>`;

/**
 * Send one email.
 *
 * @returns {Promise<{ok: boolean, id?: string, reason?: string}>}
 *   Never throws: a provider outage must not turn into a 500 for a reader who
 *   just filled in the contact form.
 */
export async function send(env, { to, toName, subject, text, html, replyTo, replyToName }) {
  if (!env.BREVO_API_KEY) return { ok: false, reason: 'BREVO_API_KEY is not set' };
  if (!to) return { ok: false, reason: 'no recipient' };

  const from = await sender(env);
  const body = {
    sender: from,
    to: [toName ? { email: to, name: toName } : { email: to }],
    subject,
    // htmlContent is required when there is no templateId, so a text-only
    // send is not an option -- the plain text is wrapped rather than dropped.
    htmlContent: html || textToHtml(text || ''),
    ...(text ? { textContent: text } : {}),
    ...(replyTo ? { replyTo: replyToName ? { email: replyTo, name: replyToName } : { email: replyTo } } : {}),
  };

  try {
    const res = await fetch(SEND_URL, {
      method: 'POST',
      headers: {
        'api-key': env.BREVO_API_KEY,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    const payload = await res.json().catch(() => ({}));
    if (res.status === 201 || res.status === 202) return { ok: true, id: payload.messageId };

    // Brevo answers 400 with {code, message}; other statuses are undocumented,
    // so fall back to whatever came back rather than inventing a reason.
    const reason = payload.message
      ? `${payload.code ? payload.code + ': ' : ''}${payload.message}`
      : `Brevo returned ${res.status}`;
    console.error('brevo send failed', res.status, reason);
    return { ok: false, reason, status: res.status };
  } catch (err) {
    console.error('brevo send threw', err && err.message);
    return { ok: false, reason: `could not reach Brevo: ${err && err.message}` };
  }
}

/** Is mail configured at all? Used by the dashboard, not by senders. */
export const mailConfigured = (env) => !!env.BREVO_API_KEY;
