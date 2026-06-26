// api/_lib/cron-auth.js — shared guard for Vercel cron endpoints.
// Vercel Cron sends the configured CRON_SECRET in the `x-cron-secret` header.

/**
 * Returns true if the request is authorized to invoke a cron endpoint.
 * Also allows a local dev override via `?secret=` so `vercel dev` is testable.
 */
export function isCronAuthorized(req) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false; // refuse to run unconfigured
  const header = req.headers['x-cron-secret'];
  const query = req.query?.secret;
  const provided = header || query;
  // Constant-time-ish comparison
  if (typeof provided !== 'string' || provided.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** Standard 401 JSON response for unauthorized cron calls. */
export function unauthorized(res) {
  return res.status(401).json({ error: 'Unauthorized' });
}
