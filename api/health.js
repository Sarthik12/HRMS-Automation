// api/health.js — lightweight health/status endpoint (publicly callable).

export default async function handler(req, res) {
  const checks = {
    timestamp: new Date().toISOString(),
    env: {
      HRMS_BASE_URL: !!process.env.HRMS_BASE_URL,
      EMAIL_USER: !!process.env.EMAIL_USER,
      SMTP_HOST: !!process.env.SMTP_HOST,
      SLACK_BOT_TOKEN: !!process.env.SLACK_BOT_TOKEN,
      OLLAMA_BASE_URL: !!process.env.OLLAMA_BASE_URL,
      OLLAMA_API_KEY: !!process.env.OLLAMA_API_KEY,
      OLLAMA_MODEL: process.env.OLLAMA_MODEL || 'deepseek-v4-flash',
      KV_REST_API_URL: !!process.env.KV_REST_API_URL,
      CRON_SECRET: !!process.env.CRON_SECRET,
    },
  };

  // KV reachability check (non-fatal: report but don't 500).
  try {
    const { kv } = await import('@vercel/kv');
    await kv.set('hrms:health:ping', Date.now(), { ex: 60 });
    checks.kv = 'ok';
  } catch (err) {
    checks.kv = `error: ${err.message}`;
  }

  return res.status(200).json({ status: 'ok', checks });
}
