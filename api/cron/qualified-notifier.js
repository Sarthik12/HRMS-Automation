// api/cron/qualified-notifier.js
// Every 30 min: fetch Qualified applicants not yet notified, post to Slack #hrms-pipeline,
// then set custom_qualified_notified = 1 on the applicant.

import { getList, updateResource } from '../../lib/frappe.js';
import { postMessage } from '../../lib/slack.js';
import { isCronAuthorized, unauthorized } from '../_lib/cron-auth.js';

const PIPELINE_CHANNEL = () => process.env.SLACK_PIPELINE_CHANNEL;

export default async function handler(req, res) {
  if (!isCronAuthorized(req)) return unauthorized(res);

  let notified = 0;
  const errors = [];

  try {
    const applicants = await getList('Job Applicant', {
      fields: ['name', 'applicant_name', 'email_id', 'job_title', 'primary_skills', 'total_experience_years'],
      filters: [
        ['status', '=', 'Qualified'],
        ['custom_qualified_notified', '!=', 1],
      ],
      limit: 50,
    });

    for (const a of applicants) {
      try {
        const text = `✅ *New Qualified Candidate*\n*Name:* ${a.applicant_name}\n*Email:* ${a.email_id || 'N/A'}\n*Role:* ${a.job_title || 'N/A'}\n*Skills:* ${a.primary_skills || 'N/A'}\n*Experience:* ${a.total_experience_years ?? 'N/A'} yrs\n\n_Reply in this thread with_\n\`\`\`\nstatus: accept/reject\ncandidate_email: ${a.email_id || ''}\n\`\`\``;

        await postMessage(PIPELINE_CHANNEL(), text);
        await updateResource('Job Applicant', a.name, { custom_qualified_notified: 1 });
        notified++;
      } catch (err) {
        errors.push({ name: a.name, error: err.message });
      }
    }

    return res.status(200).json({ success: true, candidates: applicants.length, notified, errors: errors.slice(0, 10) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message, notified });
  }
}
