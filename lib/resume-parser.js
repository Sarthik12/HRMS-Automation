// lib/resume-parser.js — extract plain text from a resume Buffer (PDF / DOCX / TXT).

/**
 * @param {Buffer} buffer — raw attachment bytes
 * @param {string} filename — used to infer format when contentType is ambiguous
 * @param {string} [contentType] — MIME type
 * @returns {Promise<string>} extracted plain text
 */
export async function extractResumeText(buffer, filename, contentType = '') {
  const ct = contentType.toLowerCase();
  const lower = (filename || '').toLowerCase();

  const isPdf = ct === 'application/pdf' || lower.endsWith('.pdf');
  const isDocx =
    ct === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || lower.endsWith('.docx');
  const isDoc = ct === 'application/msword' || lower.endsWith('.doc');
  const isText = ct === 'text/plain' || lower.endsWith('.txt');

  if (isPdf) {
    const pdf = await import('pdf-parse');
    const fn = pdf.default || pdf;
    const data = await fn(buffer);
    return data.text || '';
  }

  if (isDocx) {
    const mammoth = await import('mammoth');
    const mod = mammoth.default || mammoth;
    const result = await mod.extractRawText({ buffer });
    return result.value || '';
  }

  if (isText) {
    return buffer.toString('utf-8');
  }

  if (isDoc) {
    // Legacy .doc (binary) — not natively parseable without external tooling.
    // Best-effort: return empty so callers can still proceed from the email body.
    return '';
  }

  return '';
}
