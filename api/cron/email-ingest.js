// api/cron/email-ingest.js
// Main email pipeline — runs every 5 min via Vercel Cron.
//   IMAP fetch (UID > last) → classify → extract → create Job Applicant in Frappe
//   → upload resume → send confirmation email. Advances maxUid after each email.

import { fetchNewEmails, sendMail } from '../../lib/email.js';
import { classifyEmail, extractCandidateInfo, detectJobTitle } from '../../lib/ai-extract.js';
import { getList, createResource, updateResource, uploadFile, matchJobOpening } from '../../lib/frappe.js';
import { getMaxUid, setMaxUid } from '../../lib/state.js';
import { isCronAuthorized, unauthorized } from '../_lib/cron-auth.js';

const MAX_EMAILS_PER_RUN = Number(process.env.MAX_EMAILS_PER_RUN || 20);
const TIME_BUDGET_S = Number(process.env.EMAIL_INGEST_TIME_BUDGET_S || 50); // leave buffer under Vercel's 60s

const start = Date.now();
const timeLeftS = () => Math.max(0, TIME_BUDGET_S - (Date.now() - start) / 1000);

export default async function handler(req, res) {
  if (!isCronAuthorized(req)) return unauthorized(res);

  let processed = 0;
  let created = 0;
  let skipped = 0;
  let stoppedEarly = false;
  const errors = [];

  try {
    const sinceUid = await getMaxUid();
    const emails = await fetchNewEmails(sinceUid, { limit: MAX_EMAILS_PER_RUN });

    for (const email of emails) {
      if (timeLeftS() < 8) {
        stoppedEarly = true;
        break;
      }

      try {
        const outcome = await processOne(email);
        if (outcome === 'created') created++;
        else if (outcome === 'skipped') skipped++;
        processed++;
      } catch (err) {
        errors.push({ uid: email.uid, error: err.message });
        // Still advance the cursor so a poison email doesn't block the queue.
      }

      // Persist progress after EACH email so the next cron run resumes cleanly.
      await setMaxUid(email.uid);
    }

    return res.status(200).json({
      success: true,
      sinceUid,
      processed,
      created,
      skipped,
      stoppedEarly,
      timeLeftS: Math.round(timeLeftS()),
      errors: errors.slice(0, 10),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message, processed, created });
  }
}

/**
 * Process a single email through the layered gate (ported from email-processor.py).
 * @returns {'created'|'skipped'}
 */
async function processOne(email) {
  const hasResume = email.attachments.some((a) => a.text && !a.text.startsWith('[Extraction error'));
  const subjectEmpty = !email.subject?.trim();
  const bodyEmpty = !email.body?.trim();
  const isEmptyEmail = subjectEmpty && bodyEmpty;

  // ── Layer: empty subject + body ──
  if (isEmptyEmail && hasResume) {
    // Resume present → skip AI classify, proceed to extraction.
  } else if (isEmptyEmail && !hasResume) {
    return 'skipped'; // empty + no resume → drop
  } else {
    // ── Layer: AI classification ──
    const { is_relevant } = await classifyEmail(email.subject, email.body);
    if (!is_relevant && !hasResume) {
      return 'skipped'; // not relevant + no resume → drop
    }
  }

  // ── Duplicate check via Frappe filter on email_id ──
  if (email.fromEmail) {
    const existing = await getList('Job Applicant', {
      fields: ['name'],
      filters: [['email_id', '=', email.fromEmail]],
      limit: 1,
    });
    if (existing.length > 0) {
      // Update existing applicant with any freshly-parsed fields from this reply.
      await updateReply(existing[0].name, email);
      return 'skipped';
    }
  }

  // ── Extract candidate via AI ──
  const resumeText = bestResumeText(email);
  const candidate = await extractCandidateInfo(email.body, resumeText);

  // ── Match job opening (AI title → detected title → open application) ──
  const wantedTitle = candidate.job_title || detectJobTitle(email.subject, email.body) || 'Open Application';
  const jobMatch = await matchJobOpening(wantedTitle);

  // ── Create Job Applicant ──
  const applicantName = candidate.name || email.fromName || email.fromEmail || 'Unknown Applicant';
  const applicant = await createResource('Job Applicant', {
    applicant_name: applicantName,
    email_id: email.fromEmail,
    phone_number: candidate.phone || '',
    job_title: jobMatch?.job_title || wantedTitle,
    job_opening: jobMatch?.name || '',
    status: 'Open',
    source: 'Email',
    primary_skills: Array.isArray(candidate.skills) ? candidate.skills.join(', ') : candidate.skills || '',
    total_experience_years: candidate.experience_years ?? null,
    current_location: candidate.current_location ?? null,
    current_ctc: candidate.current_ctc ?? null,
    expected_ctc: candidate.expected_ctc ?? null,
    notice_period_days: candidate.notice_period_days ?? null,
    highest_qualification: candidate.highest_qualification ?? null,
    year_of_passout: candidate.year_of_passout ?? null,
    serving_notice_period: candidate.serving_notice_period ?? null,
    willing_relocate_surat: candidate.willing_relocate_surat ?? null,
    reason_for_job_change: candidate.reason_for_job_change ?? null,
    last_working_day: candidate.last_working_day ?? null,
    custom_availability_date: candidate.availability_date ?? null,
    custom_availability_time: candidate.availability_time ?? null,
    notes: `Applied via Email. Skills: ${Array.isArray(candidate.skills) ? candidate.skills.join(', ') : 'N/A'}. Experience: ${candidate.experience_years ?? 'N/A'} years.`,
  });

  // ── Upload resume attachment (first parseable one) ──
  const applicantName2 = applicant?.data?.name || applicant?.name;
  if (applicantName2 && hasResume) {
    const att = email.attachments.find((a) => a.text && !a.text.startsWith('[Extraction error'));
    if (att) {
      try {
        await uploadFile(att.buffer, att.filename, 'Job Applicant', applicantName2);
      } catch {
        // Non-fatal: applicant is created; attachment can be retried.
      }
    }
  }

  // ── Send confirmation email ──
  if (email.fromEmail) {
    await sendConfirmationEmail(email.fromEmail, applicantName);
  }

  return 'created';
}

/** Pick the longest extracted resume text (heuristic: more text = better signal). */
function bestResumeText(email) {
  const texts = email.attachments
    .map((a) => a.text)
    .filter((t) => t && !t.startsWith('[Extraction error'));
  if (texts.length === 0) return null;
  texts.sort((a, b) => b.length - a.length);
  return texts[0];
}

/** If an applicant already exists, merge any new structured info parsed from a reply. */
async function updateReply(applicantName, email) {
  try {
    const candidate = await extractCandidateInfo(email.body, bestResumeText(email));
    const patch = Object.fromEntries(
      Object.entries(candidate).filter(([, v]) => v !== null && v !== undefined && v !== ''),
    );
    if (Object.keys(patch).length > 0) {
      await updateResource('Job Applicant', applicantName, patch);
    }
  } catch {
    // Non-fatal: reply update is best-effort.
  }
}

async function sendConfirmationEmail(to, name) {
  const subject = 'We received your application — Matlab Infotech';
  const text = `Hi ${name || 'there'},\n\nThank you for applying to Matlab Infotech. We've received your application and our team will review it shortly. If your profile matches an open role, we'll reach out with next steps.\n\nRegards,\nHR Team, Matlab Infotech`;
  try {
    await sendMail({ to, subject, text });
  } catch {
    // Non-fatal.
  }
}
