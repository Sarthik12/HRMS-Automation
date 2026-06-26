// lib/email.js — IMAP receive (imapflow + mailparser) + SMTP send (nodemailer).

import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { extractResumeText } from './resume-parser.js';

// Lowercased MIME types we treat as resumes / parseable attachments.
const PARSEABLE_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/msword', // .doc
  'text/plain',
]);

function isResumeFilename(name) {
  if (!name) return false;
  const lower = name.toLowerCase();
  return lower.endsWith('.pdf') || lower.endsWith('.docx') || lower.endsWith('.doc') || lower.endsWith('.txt');
}

/**
 * Connect to IMAP and fetch all messages with UID strictly greater than `sinceUid`.
 * Parses each message and its attachments, extracting resume text inline.
 *
 * @param {number} sinceUid — only fetch UIDs > this
 * @param {object} [opts] — { limit?: number }
 * @returns {Promise<Array<{uid, from, fromName, fromEmail, subject, body, date, attachments }>>}
 */
export async function fetchNewEmails(sinceUid = 0, { limit = 50 } = {}) {
  const client = new ImapFlow({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT || 993),
    secure: true,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
    logger: false,
  });

  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  const messages = [];

  try {
    const fetchRange = { uid: { gt: sinceUid } };
    const fetchOptions = { uid: true, envelope: true, source: true };

    for await (const msg of client.fetch(fetchRange, fetchOptions)) {
      if (messages.length >= limit) break;

      const parsed = await simpleParser(msg.source);
      const attachments = [];

      for (const attach of parsed.attachments || []) {
        const ct = (attach.contentType || '').toLowerCase().split(';')[0].trim();
        const looksLikeResume = isResumeFilename(attach.filename) || PARSEABLE_TYPES.has(ct);
        if (!looksLikeResume) continue;

        const buffer = attach.content; // Buffer
        let resumeText = null;
        try {
          resumeText = await extractResumeText(buffer, attach.filename, ct);
        } catch (err) {
          resumeText = `[Extraction error: ${err.message}]`;
        }

        attachments.push({
          filename: attach.filename || 'attachment',
          contentType: ct,
          buffer,
          text: resumeText,
        });
      }

      messages.push({
        uid: msg.uid,
        from: parsed.from?.text || '',
        fromName: parsed.from?.value?.[0]?.name || parsed.from?.text || '',
        fromEmail: parsed.from?.value?.[0]?.address || '',
        subject: parsed.subject || '',
        body: parsed.text || '',
        html: parsed.html || '',
        date: parsed.date || null,
        attachments,
      });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }

  // Process oldest first (lowest UID) so progress is monotonic and resumable.
  messages.sort((a, b) => a.uid - b.uid);
  return messages;
}

/** Lazily-created SMTP transporter (reused across sends within a function invocation). */
let _transporter = null;
function transporter() {
  if (!_transporter) {
    _transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return _transporter;
}

/** Send a plain-text (optionally HTML) email from the configured SMTP identity. */
export async function sendMail({ to, subject, text, html, attachments }) {
  const info = await transporter().sendMail({
    from: process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
    attachments,
  });
  return info;
}
