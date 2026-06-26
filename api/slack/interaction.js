// api/slack/interaction.js
// Receives Slack events/interactive payloads in #hrms-pipeline and #hrms-interview,
// parses structured CASE 1-8 replies, and updates the matching Frappe Job Applicant.
//
// Implemented: CASE 1 (accept), CASE 2 (reject).
// CASE 3-8: clearly marked stubs that reply "not yet implemented".

import { verifySlackSignature, postReply } from '../../lib/slack.js';
import { getList, updateResource } from '../../lib/frappe.js';

const PIPELINE_CHANNEL = process.env.SLACK_PIPELINE_CHANNEL;
const INTERVIEW_CHANNEL = process.env.SLACK_INTERVIEW_CHANNEL;
const WATCHED_CHANNELS = new Set([PIPELINE_CHANNEL, INTERVIEW_CHANNEL].filter(Boolean));

export default async function handler(req, res) {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  const rawBody = typeof req.body === 'string' ? req.body : '';

  // Slack verification (only when signing secret is configured).
  if (signingSecret) {
    const { valid, reason } = verifySlackSignature(signingSecret, req.headers, rawBody);
    if (!valid) return res.status(401).json({ error: `Invalid signature: ${reason}` });
  }

  // Slack URL verification handshake.
  if (typeof req.body === 'object' && req.body?.type === 'url_verification') {
    return res.status(200).json({ challenge: req.body.challenge });
  }

  // Parse the payload. Slack sends `application/x-www-form-urlencoded` with a `payload` field
  // for interactions, and JSON for Events API. Handle both, defensively.
  let payload = req.body;
  if (typeof req.body === 'object' && typeof req.body.payload === 'string') {
    try {
      payload = JSON.parse(req.body.payload);
    } catch {
      return res.status(200).send(''); // acknowledge malformed, ignore
    }
  }

  const { channel, event, thread_ts, ts } = payload?.event ? payload : (payload || {});
  const channelId = channel?.id || payload?.channel_id;
  const text = (payload?.event?.text || payload?.message?.text || payload?.actions?.[0]?.value || '').trim();
  const threadTs = thread_ts || ts || payload?.message_ts;

  // Acknowledge immediately — Slack requires a fast 200.
  res.status(200).send('');

  // Only act on messages in our watched channels.
  if (!channelId || !WATCHED_CHANNELS.has(channelId)) return;
  // Ignore bot messages to avoid loops.
  if (event?.subtype || payload?.bot_id || event?.bot_id) return;
  if (!text) return;

  try {
    await handleStructuredReply(channelId, threadTs, text);
  } catch (err) {
    try {
      await postReply(channelId, threadTs, `❌ Error processing reply: ${err.message}`);
    } catch {
      // best-effort
    }
  }
}

/**
 * Parse + dispatch a CASE 1-8 structured reply. Format (key:value lines):
 *
 *   status: accept
 *   candidate_email: foo@bar.com
 *
 * CASE 1 (accept) and CASE 2 (reject) are implemented; CASE 3-8 reply "not implemented".
 */
async function handleStructuredReply(channelId, threadTs, text) {
  const parsed = parseStructuredReply(text);

  if (!parsed) {
    await postReply(
      channelId,
      threadTs,
      '❌ Invalid format. Use:\n```\nstatus: accept/reject\ncandidate_email: ...\n```',
    );
    return;
  }

  const match = await findApplicantByEmail(parsed.candidate_email);
  if (!match) {
    await postReply(channelId, threadTs, `❌ No applicant found with email: ${parsed.candidate_email}`);
    return;
  }

  switch (parsed.case) {
    case 1: {
      // CASE 1 — ACCEPT
      await updateResource('Job Applicant', match.name, { status: 'Accepted', custom_interview_email_sent: 0 });
      await postReply(channelId, threadTs, `✅ *${match.name}* → Accepted. Interview email will be sent.`);
      return;
    }
    case 2: {
      // CASE 2 — REJECT
      await updateResource('Job Applicant', match.name, {
        status: 'Rejected',
        custom_rejection_reason: parsed.rejection_reason || '',
        custom_rejection_email_sent: 0,
      });
      await postReply(
        channelId,
        threadTs,
        `🚫 *${match.name}* → Rejected. Reason stored. Rejection email will be sent.`,
      );
      return;
    }
    case 3:
    case 4:
    case 5:
    case 6:
    case 7:
    case 8: {
      // CASE 3-8 — stubs. Wire these up when the full case definitions are available.
      await postReply(
        channelId,
        threadTs,
        `⚠️ CASE ${parsed.case} is not implemented yet (parsed: \`${parsed.action}\`). Coming soon.`,
      );
      return;
    }
    default: {
      await postReply(channelId, threadTs, '❌ Unknown command. Use `status: accept` or `status: reject`.');
    }
  }
}

/** Parse a structured reply into { case, action, candidate_email, rejection_reason, ... }. */
function parseStructuredReply(text) {
  // Read `key: value` lines into a map (case-insensitive keys).
  const map = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([a-zA-Z_]+)\s*:\s*(.*?)\s*$/);
    if (m) map[m[1].toLowerCase()] = m[2];
  }

  const action = (map.status || map.action || '').toLowerCase().trim();
  const candidateEmail = (map.candidate_email || map.email || '').trim().toLowerCase();
  if (!action || !candidateEmail) return null;

  let c = 0;
  if (action === 'accept' || action === 'accepted' || action === 'approve') c = 1;
  else if (action === 'reject' || action === 'rejected') c = 2;
  else if (action === 'qualify') c = 3;
  else if (action === 'schedule' || action === 'interview') c = 4;
  else if (action === 'reschedule') c = 5;
  else if (action === 'cancel') c = 6;
  else if (action === 'update') c = 7;
  else if (action === 'hold') c = 8;

  return {
    case: c,
    action,
    candidate_email: candidateEmail,
    rejection_reason: map.rejection_reason || map.reason || '',
    raw: map,
  };
}

async function findApplicantByEmail(email) {
  if (!email) return null;
  const rows = await getList('Job Applicant', {
    fields: ['name', 'status', 'email_id'],
    filters: [['email_id', '=', email]],
    limit: 1,
  });
  return rows[0] || null;
}
