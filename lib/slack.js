// lib/slack.js — Slack Web API client + request-signature verification.

import { createHmac } from 'node:crypto';

const SLACK_API = 'https://slack.com/api';

function token() {
  return process.env.SLACK_BOT_TOKEN;
}

/** Post a message to a channel (optionally as a thread reply via thread_ts). */
export async function postMessage(channel, text, { threadTs, blocks, unfurlLinks = false } = {}) {
  const res = await fetch(`${SLACK_API}/chat.postMessage`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      channel,
      text,
      thread_ts: threadTs,
      blocks,
      unfurl_links: unfurlLinks,
    }),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Slack chat.postMessage failed: ${data.error || 'unknown'} — ${data.response_metadata?.messages?.join('; ') || ''}`);
  }
  return data;
}

/** Convenience wrapper for posting a reply in a thread. */
export function postReply(channel, threadTs, text, opts = {}) {
  return postMessage(channel, text, { threadTs, ...opts });
}

/**
 * Verify a Slack request signature (HMAC-SHA256 of the raw timestamped body).
 * Also enforces a 5-minute replay window to prevent reused requests.
 *
 * @param {string} signingSecret
 * @param {object} headers — lowercased header map (e.g. from req.headers)
 * @param {string} rawBody — exact request body string Slack signed
 * @returns {{ valid: boolean, reason?: string }}
 */
export function verifySlackSignature(signingSecret, headers, rawBody) {
  const timestamp = headers['x-slack-request-timestamp'];
  const signature = headers['x-slack-signature'];

  if (!timestamp || !signature) {
    return { valid: false, reason: 'missing signature headers' };
  }

  // 5-minute replay window
  const ageSec = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (Number.isNaN(ageSec) || ageSec > 60 * 5) {
    return { valid: false, reason: 'timestamp outside replay window' };
  }

  const sigBase = `v0:${timestamp}:${rawBody}`;
  const computed = 'v0=' + createHmac('sha256', signingSecret).update(sigBase).digest('hex');

  // Constant-time comparison
  const a = Buffer.from(computed);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return { valid: false, reason: 'signature length mismatch' };
  if (a.length === 0) return { valid: false, reason: 'empty signature' };
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0 ? { valid: true } : { valid: false, reason: 'signature mismatch' };
}
