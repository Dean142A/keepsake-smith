// The Contact page's form. The old Elementor form posted through WordPress;
// Workers cannot send mail directly, so the message is stored in D1 first and
// forwarded through Brevo only if BREVO_API_KEY is set. Storing first means a
// missing or failing mail provider never loses a reader's message.

import { json, bad, sameOrigin } from '../lib/respond.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { send } from '../lib/mail.js';

const clean = (s, max) => String(s ?? '').replace(/<[^>]*>/g, '').trim().slice(0, max);

export async function handleContact(request, env) {
  if (!sameOrigin(request)) return bad('bad origin', 403);

  const form = await request.formData().catch(() => null);
  if (!form) return bad('expected form data');

  const name = clean(form.get('name'), 120);
  const email = clean(form.get('email'), 160);
  const message = clean(form.get('message'), 4000);
  const website = clean(form.get('website'), 200);   // honeypot

  if (website) return json({ message: 'Thanks — we have got it.' });
  if (name.length < 2) return bad('Please give your name.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('Please give a valid email address.');
  if (message.length < 5) return bad('Please write a message.');

  const turnstile = await verifyTurnstile(env, form.get('cf-turnstile-response'), request);
  if (!turnstile.ok) return bad('Could not verify you are human. Please try again.', 403);

  const ip = request.headers.get('cf-connecting-ip') || '';
  const since = new Date(Date.now() - 10 * 60000).toISOString();
  const recent = await env.DB.prepare(
    'SELECT count(*) AS n FROM contact_messages WHERE ip = ? AND created_at > ?',
  ).bind(ip, since).first();
  if ((recent?.n ?? 0) >= 3) return bad('That is a lot of messages at once. Try again shortly.', 429);

  const row = await env.DB.prepare(
    `INSERT INTO contact_messages (name, email, message, created_at, ip)
     VALUES (?, ?, ?, ?, ?) RETURNING id`,
  ).bind(name, email, message, new Date().toISOString(), ip).first();

  const sent = await forward(env, { name, email, message });
  if (sent) {
    await env.DB.prepare('UPDATE contact_messages SET emailed = 1 WHERE id = ?').bind(row?.id).run();
  }

  return json({ message: 'Thanks — your message is with us. We reply to most within a few days.' }, { status: 201 });
}

/**
 * Forward to the site's admin address. Returns false when mail is not
 * configured or the provider refused; the message is already in D1 either
 * way, so a failure here costs visibility, not the reader's words.
 */
async function forward(env, { name, email, message }) {
  const to = await env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_email'").first();
  if (!to?.value) return false;
  const result = await send(env, {
    to: to.value,
    subject: `Contact form: ${name}`,
    text: `${name} <${email}> wrote:\n\n${message}\n\n--\nRead and reply in the admin: ${env.SITE_URL}/login-access/#/messages`,
    // So hitting reply in a mail client answers the reader, not the site.
    replyTo: email,
    replyToName: name,
  });
  return result.ok;
}
