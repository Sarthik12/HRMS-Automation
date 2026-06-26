// lib/state.js — Vercel KV-backed state for the pipeline.
// Tracks the last-processed IMAP UID and short idempotency flags so the
// serverless cron runs are resumable and don't double-process.

import { kv } from '@vercel/kv';

const STATE_KEY = 'hrms:pipeline-state';
const FLAG_PREFIX = 'hrms:sent:'; // e.g. hrms:sent:interview:<applicantName>

const DEFAULT_STATE = { maxUid: 0 };

/** Load the full pipeline state object (currently just { maxUid }). */
export async function loadState() {
  const state = await kv.get(STATE_KEY);
  return { ...DEFAULT_STATE, ...(state || {}) };
}

/** Merge-and-save state. Pass the fields you want to update. */
export async function saveState(patch) {
  const current = await loadState();
  const next = { ...current, ...patch };
  await kv.set(STATE_KEY, next);
  return next;
}

export async function getMaxUid() {
  return (await loadState()).maxUid || 0;
}

/** Persist the high-water mark so subsequent runs skip already-seen messages. */
export async function setMaxUid(uid) {
  await saveState({ maxUid: Math.max(uid, (await loadState()).maxUid || 0) });
}

/**
 * Short-TTL idempotency guard for side-effect senders (interview/rejection
 * emails, slack notifications) that already gate on Frappe custom fields.
 * Belt-and-suspenders against race conditions between concurrent cron runs.
 *
 * @param {string} scope — e.g. 'interview' | 'rejection' | 'qualified'
 * @param {string} key — unique id (e.g. applicant name)
 * @param {number} ttlSeconds — how long to dedupe (default 1 hour)
 * @returns {Promise<boolean>} true if this caller "wins" (first to mark), false if already done
 */
export async function markSent(scope, key, ttlSeconds = 3600) {
  const k = `${FLAG_PREFIX}${scope}:${key}`;
  // nx: only set if not exists. Returns 1 if set, 0 if already existed.
  const result = await kv.set(k, Date.now(), { nx: true, ex: ttlSeconds });
  return result === 1 || result === 'OK';
}
