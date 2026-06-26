// lib/frappe.js — Frappe HRMS REST API client.
// All methods throw on non-2xx so callers can decide how to handle failures.

const BASE = () => process.env.HRMS_BASE_URL?.replace(/\/$/, '');
const AUTH = () => `token ${process.env.HRMS_API_KEY}:${process.env.HRMS_API_SECRET}`;

const JSON_HEADERS = () => ({
  Authorization: AUTH(),
  Accept: 'application/json',
  'Content-Type': 'application/json',
});

async function checkOk(res, context) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Frappe ${context} failed: ${res.status} ${res.statusText} — ${body.slice(0, 500)}`);
  }
  return res;
}

/**
 * Fetch a single document by name, or list documents when name is null.
 * @param {string} doctype
 * @param {string|null} name — document name, or null to list
 * @param {object} [opts] — { fields?: string[], filters?: array|object, limit?: number }
 */
export async function getResource(doctype, name = null, opts = {}) {
  const { fields, filters, limit } = opts;
  const params = new URLSearchParams();
  if (fields?.length) params.set('fields', JSON.stringify(fields));
  if (filters) params.set('filters', JSON.stringify(filters));
  if (limit) params.set('limit_page_length', String(limit));

  const qs = params.toString();
  const url = name
    ? `${BASE()}/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}${qs ? `?${qs}` : ''}`
    : `${BASE()}/api/resource/${encodeURIComponent(doctype)}${qs ? `?${qs}` : ''}`;

  const res = await checkOk(await fetch(url, { headers: JSON_HEADERS() }), `GET ${doctype}`);
  return res.json();
}

/** Convenience wrapper for listing with filters. */
export async function getList(doctype, { fields, filters, limit } = {}) {
  const data = await getResource(doctype, null, { fields, filters, limit });
  return data.data ?? [];
}

export async function createResource(doctype, data) {
  const url = `${BASE()}/api/resource/${encodeURIComponent(doctype)}`;
  const res = await checkOk(
    await fetch(url, { method: 'POST', headers: JSON_HEADERS(), body: JSON.stringify(data) }),
    `POST ${doctype}`,
  );
  return res.json();
}

export async function updateResource(doctype, name, data) {
  const url = `${BASE()}/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`;
  const res = await checkOk(
    await fetch(url, { method: 'PUT', headers: JSON_HEADERS(), body: JSON.stringify(data) }),
    `PUT ${doctype}`,
  );
  return res.json();
}

/**
 * Upload a file attachment to a Frappe document.
 * Accepts a Buffer (serverless-safe; no filesystem access required).
 */
export async function uploadFile(buffer, filename, doctype, docname) {
  const form = new FormData();
  // Wrap Buffer in a Blob so Node's undici FormData handles it correctly.
  form.append('file', new Blob([buffer]), filename);
  form.append('doctype', doctype);
  form.append('docname', docname);
  form.append('is_private', '1');

  const url = `${BASE()}/api/method/upload_file`;
  const res = await checkOk(
    await fetch(url, {
      method: 'POST',
      headers: { Authorization: AUTH() },
      body: form,
    }),
    'upload_file',
  );
  return res.json();
}

/**
 * Match a candidate's target job title against existing Job Openings.
 * Case-insensitive substring match; falls back to null if no match.
 * Returns { name, job_title } or null.
 */
export async function matchJobOpening(rawTitle) {
  if (!rawTitle || !rawTitle.trim()) return null;
  const target = rawTitle.toLowerCase();

  let openings = [];
  try {
    openings = await getList('Job Opening', { fields: ['name', 'job_title', 'status'] });
  } catch {
    return null;
  }

  // Prefer status=Open, but don't hard-filter (some installs use Published/Closed).
  // Exact-ish match first, then substring, then contains.
  const ranked = openings
    .map((o) => ({ ...o, _score: scoreTitle(o.job_title, target) }))
    .filter((o) => o._score > 0)
    .sort((a, b) => b._score - a._score);

  const best = ranked[0];
  return best ? { name: best.name, job_title: best.job_title } : null;
}

function scoreTitle(title, target) {
  if (!title) return 0;
  const t = title.toLowerCase();
  if (t === target) return 3;
  if (t.includes(target) || target.includes(t)) return 2;
  // Token overlap (handles "Mern Stack Developer" vs "MERN Developer")
  const tt = new Set(t.split(/\W+/).filter(Boolean));
  const tg = new Set(target.split(/\W+/).filter(Boolean));
  let overlap = 0;
  for (const tok of tg) if (tok.length > 2 && tt.has(tok)) overlap++;
  return overlap >= 2 ? 1 : 0;
}
