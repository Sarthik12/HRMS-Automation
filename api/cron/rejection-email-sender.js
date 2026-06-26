// api/cron/rejection-email-sender.js
// Every 15 min: fetch Rejected applicants whose rejection email hasn't been sent,
// send a courteous rejection, then set custom_rejection_email_sent = 1.
//
// NOTE: requires a custom field `custom_rejection_email_sent` (Check) on Job Applicant.
// See DEPLOYMENT.md.

import { getList, updateResource } from '../../lib/frappe.js';
import { sendMail } from '../../lib/email.js';
import { markSent } from '../../lib/state.js';
import { isCronAuthorized, unauthorized } from '../_lib/cron-auth.js';

export default async function handler(req, res) {
  if (!isCronAuthorized(req)) return unauthorized(res);

  let sent = 0;
  const errors = [];

  try {
    const applicants = await getList('Job Applicant', {
      fields: ['name', 'applicant_name', 'email_id', 'job_title', 'custom_rejection_reason'],
      filters: [
        ['status', '=', 'Rejected'],
        ['custom_rejection_email_sent', '!=', 1],
      ],
      limit: 50,
    });

    for (const a of applicants) {
      try {
        if (!(await markSent('rejection', a.name))) continue;

        const { text, subject } = buildRejectionEmail(a);
        await sendMail({ to: a.email_id, subject, text });
        await updateResource('Job Applicant', a.name, { custom_rejection_email_sent: 1 });
        sent++;
      } catch (err) {
        errors.push({ name: a.name, error: err.message });
      }
    }

    return res.status(200).json({ success: true, candidates: applicants.length, sent, errors: errors.slice(0, 10) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message, sent });
  }
}

function buildRejectionEmail(a) {
  const subject = `Update on your application — ${a.job_title || 'Matlab Infotech'}`;
  const lines = [
    `Hi ${a.applicant_name || 'there'},`,
    '',
    `Thank you for taking the time to apply for ${a.job_title || 'the role'} at Matlab Infotech and for sharing your background with us.`,
    '',
    "After careful review, we've decided not to move forward with your application at this time. This wasn't an easy decision, and we genuinely appreciate the interest you showed in joining our team.",
    '',
    'We wish you the very best in your job search and future career.',
    '',
    'Regards,',
    'HR Team, Matlab Infotech',
  ];
  return { subject, text: lines.join('\n') };
}
