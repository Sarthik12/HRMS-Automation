// api/cron/interview-email-sender.js
// Every 5 min: fetch Accepted applicants with a scheduled interview date/time whose
// confirmation email hasn't been sent, send it, then set custom_interview_email_sent = 1.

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
      fields: [
        'name',
        'applicant_name',
        'email_id',
        'job_title',
        'custom_availability_date',
        'custom_availability_time',
        'custom_interview_mode',
        'custom_interview_link',
      ],
      filters: [
        ['status', '=', 'Accepted'],
        ['custom_interview_email_sent', '!=', 1],
        ['custom_availability_date', 'is', 'set'],
      ],
      limit: 50,
    });

    for (const a of applicants) {
      try {
        // KV race guard on top of the Frappe flag.
        if (!(await markSent('interview', a.name))) continue;

        const { text, subject } = buildInterviewEmail(a);
        await sendMail({ to: a.email_id, subject, text });
        await updateResource('Job Applicant', a.name, { custom_interview_email_sent: 1 });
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

function buildInterviewEmail(a) {
  const date = a.custom_availability_date || '(to be confirmed)';
  const time = a.custom_availability_time || '(to be confirmed)';
  const mode = a.custom_interview_mode || 'an interview';
  const subject = `Interview Confirmation — ${a.job_title || 'Matlab Infotech'}`;

  const lines = [
    `Hi ${a.applicant_name || 'there'},`,
    '',
    `Congratulations! Your application for ${a.job_title || 'the role'} has been shortlisted.`,
    `We'd like to schedule ${mode} as below:`,
    '',
    `  Date: ${date}`,
    `  Time: ${time}`,
  ];
  if (a.custom_interview_link) {
    lines.push(`  Link: ${a.custom_interview_link}`);
  }
  lines.push('', 'Please reply to this email to confirm or request a reschedule.', '', 'Regards,', 'HR Team, Matlab Infotech');

  return { subject, text: lines.join('\n') };
}
