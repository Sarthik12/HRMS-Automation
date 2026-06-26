// lib/ai-extract.js — Ollama (hosted cloud API) calls for email classification
// and structured candidate extraction. Ports the logic from email-processor.py:
//   - classifyEmail()        → { is_relevant, reason }
//   - extractCandidateInfo() → candidate object (detailed field-level prompt)
//   - keywordFallback()      → boolean relevance when AI is unavailable

const OLLAMA_BASE = () => (process.env.OLLAMA_BASE_URL || 'https://ollama.com').replace(/\/$/, '');
const OLLAMA_MODEL = () => process.env.OLLAMA_MODEL || 'deepseek-v4-flash';

// Keywords ported from email-processor.py
const JOB_KEYWORDS = [
  'resume', 'cv', 'apply', 'job',
  'hiring', 'career', 'opportunity',
  'opening', 'position', 'mern', 'developer',
  'intern', 'fresher', 'node', 'react', 'full stack',
  'frontend', 'backend', 'devops', 'engineer',
  'software', 'recruitment',
];

// High-confidence keywords — presence in subject alone is enough.
const HIGH_CONFIDENCE_KW = ['resume', 'cv', 'apply', 'application', 'applicant', 'hiring'];

/**
 * Low-level Ollama chat call. Mirrors the Python curl shape:
 *   POST {OLLAMA_BASE_URL}/api/chat
 *   Authorization: Bearer {OLLAMA_API_KEY}
 *   body: { model, messages, stream:false, options:{ temperature, num_predict } }
 *
 * @param {string} prompt
 * @param {{ numPredict?: number, timeoutMs?: number }} [opts]
 * @returns {Promise<string>} raw model content string
 */
export async function ollamaCall(prompt, { numPredict = 4096, timeoutMs = 60_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${OLLAMA_BASE()}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OLLAMA_API_KEY}`,
      },
      body: JSON.stringify({
        model: OLLAMA_MODEL(),
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        options: { temperature: 0.1, num_predict: numPredict },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Ollama HTTP ${res.status}: ${text.slice(0, 300)}`);
    }

    const data = await res.json();
    const content = data?.message?.content ?? data?.response ?? '';
    return typeof content === 'string' ? content : '';
  } finally {
    clearTimeout(timer);
  }
}

/** Strip ```json / ``` fences and surrounding whitespace, then JSON.parse. Returns null on failure. */
function parseJsonLoose(raw) {
  if (!raw) return null;
  let text = raw.trim();

  // Remove markdown code fences (```json ... ``` or ``` ... ```)
  if (text.startsWith('```')) {
    text = text.split('\n').slice(1).join('\n');
    if (text.endsWith('```')) text = text.slice(0, -3);
    text = text.trim();
  }

  // Fallback: extract first {...} block if extra prose leaked in.
  let candidate = text;
  if (!(candidate.trim().startsWith('{') || candidate.trim().startsWith('['))) {
    const m = text.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (m) candidate = m[0];
  }

  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

/**
 * Classify whether an email is relevant to the recruitment pipeline.
 * @returns {Promise<{ is_relevant: boolean, reason: string, source: 'ai'|'fallback' }>}
 */
export async function classifyEmail(subject, body) {
  const prompt = `You are an email classifier for a recruitment HR system.
Analyze the following email and determine if it is relevant to our recruitment pipeline.

Relevant emails include:
1. Job applications - candidate sending resume/CV, applying for a position
2. Task submissions - candidate replying with completed assignment/task files
3. Follow-ups related to an ongoing application

NOT relevant:
- Spam, newsletters, promotions
- Personal emails, general inquiries
- Internal company emails not related to hiring

Email Subject: ${subject || '(none)'}

Email Body (first 1500 chars):
${(body || 'N/A').slice(0, 1500)}

Respond with ONLY valid JSON in this exact format (no markdown, no code blocks, no extra text):
{
  "is_relevant": true_or_false,
  "reason": "Brief one-line reason"
}`;

  try {
    const content = await ollamaCall(prompt, { numPredict: 200, timeoutMs: 20_000 });
    const parsed = parseJsonLoose(content);
    if (parsed && typeof parsed.is_relevant === 'boolean') {
      return {
        is_relevant: parsed.is_relevant,
        reason: parsed.reason || 'No reason given',
        source: 'ai',
      };
    }
    // AI responded but JSON unparseable → fallback
    return { ...keywordFallback(subject, body), reason: 'AI response unparseable, keyword fallback', source: 'fallback' };
  } catch (err) {
    // AI unavailable → fallback
    return { ...keywordFallback(subject, body), reason: `AI error: ${err.message}`, source: 'fallback' };
  }
}

/**
 * Keyword-based fallback relevance check, ported verbatim from email-processor.py.
 * @returns {{ is_relevant: boolean }}
 */
export function keywordFallback(subject, body = '') {
  const subjectLower = (subject || '').toLowerCase();
  const bodyLower = (body || '').toLowerCase().slice(0, 1000);

  const subjectMatches = JOB_KEYWORDS.filter((kw) => subjectLower.includes(kw));
  const highConfSubject = HIGH_CONFIDENCE_KW.filter((kw) => subjectLower.includes(kw));
  const bodyMatches = JOB_KEYWORDS.filter((kw) => bodyLower.includes(kw));

  let is_relevant = false;
  if (highConfSubject.length > 0) is_relevant = true;
  else if (subjectMatches.length >= 2) is_relevant = true;
  else if (subjectMatches.length >= 1 && bodyMatches.length >= 2) is_relevant = true;
  else if (bodyMatches.length >= 3) is_relevant = true;

  return { is_relevant };
}

/**
 * Extract a structured candidate object from email body + resume text using the
 * detailed field-level prompt from email-processor.py (CTC preserved raw,
 * experience_years summed from date ranges, year_of_passout = education end-year, etc.).
 *
 * @returns {Promise<object>} candidate fields (may be partial; never throws — returns {} on failure)
 */
export async function extractCandidateInfo(emailBody, resumeText) {
  // Build combined text — only include sections with meaningful content.
  let combined = '';
  if (emailBody && emailBody.trim().length >= 20) {
    combined += '--- EMAIL BODY ---\n' + emailBody.slice(0, 3000) + '\n';
  }
  if (resumeText && resumeText.trim().length >= 50) {
    combined += '--- RESUME / CV ---\n' + resumeText.slice(0, 10000) + '\n';
  }
  combined = combined.slice(0, 5000);

  if (!combined) return {};

  const prompt = `You are a precise resume parser. Extract structured candidate data from the text below. Return ONLY valid JSON with no markdown formatting.

FIELD INSTRUCTIONS (follow strictly):
- name (string): Extract the candidate's full human name (first + last) from RESUME text ONLY. Set to null if no valid name found.
- email (string): Extract email address from either email body or resume text.
- phone (string): Extract phone/mobile number.
- job_title (string): Extract the job title the candidate is APPLYING FOR — check email subject or body first.
- skills (array): Technical and professional skills. Empty array [] if none.
- experience_years (number): Total experience in YEARS as decimal. FIRST look for explicit statements like 'X years', 'X+ years', 'X.Y years'. If NOT found, CALCULATE from date ranges in the resume (e.g. '07/2023 - Present', 'Dec 2024 - May 2025', 'March 2023 - Feb 2024', '01/04/2024 - Current'). Add up all past employment periods. For 'Present'/'Current', calculate up to now (~May 2026).
- highest_qualification (string): Highest degree found.
- year_of_passout (number): Extract graduation/completion year from the EDUCATION section only (not from work experience dates). Look for patterns like 'Duration: 2022 - 2026', '2020-2024', 'Expected 2025', 'Pursuing (2026)'. Take the END year of the education duration. If the degree says 'Pursuing' and has a range like '2022 - 2026', use 2026. Set to null if not found in education context.
- current_location (string): Current city/location.
- current_ctc (string): Extract the current CTC value exactly as written in the email body. If the text says '₹4,00,000 per annum', extract '400000'. If the text says '₹5,40,000 – ₹6,00,000 per annum', extract '540000-600000'. If the text says '3.6 LPA', extract '3.6 LPA'. Do NOT convert LPA to annual value — preserve the raw text as-is. Set to null if not found.
- expected_ctc (string): Extract the expected CTC value exactly as written in the email body. Same rules as current_ctc — preserve the raw text, do NOT convert. Set to null if not found.
- notice_period_days (number): Notice period in days.
- serving_notice_period (string): 'Yes' or 'No' or null.
- reason_for_job_change (string): Reason for leaving.
- last_working_day (string): YYYY-MM-DD or null.
- willing_relocate_surat (string): 'Yes' or 'No' or null.
- availability_date (string): YYYY-MM-DD or null.
- availability_time (string): HH:MM:SS or null.

ALL FIELDS: Set to null (or [] for arrays) if not found. Do NOT fabricate data.


${combined}`;

  try {
    const content = await ollamaCall(prompt, { numPredict: 4096, timeoutMs: 60_000 });
    const parsed = parseJsonLoose(content);
    return parsed || {};
  } catch {
    return {};
  }
}

/**
 * Best-effort job-title detection from subject/body via regex (ported from
 * email-processor.py detect_job_title). Used as a secondary hint; the primary
 * job_title comes from extractCandidateInfo().
 */
export function detectJobTitle(subject, body = '') {
  const text = `${subject || ''} ${body || ''}`;
  const patterns = [
    /(?:for\s+)?(Node\.?js|React|MERN|Full\s*Stack|Frontend|Backend|DevOps|Python|Java)\s*(?:Developer|Engineer|Intern)?/i,
    /(?:for\s+)?(?:the\s+)?(Developer|Engineer|Intern)\s+(?:position|role)/i,
    /(Node\.?js|React|MERN|Full\s*Stack)\s*(?:Development)?/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[0].trim();
  }
  return null;
}
