// Fixed mobile setup control plane. Native task inspection and queue are
// separate adapters. Never accept caller paths, commands or credentials.
import { randomBytes } from "node:crypto";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
const id = v => typeof v === "string" && /^[a-f0-9]{32}$/.test(v);
const ACTIONS = Object.freeze(["inspect_key", "provision_key", "start_listener", "pairing_prepare", "pairing_import"]);
const validEnvelope = v => v != null && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).sort().join() === "ciphertext,pairing_id" &&
  typeof v.pairing_id === "string" && /^[a-f0-9]{48}$/.test(v.pairing_id) &&
  typeof v.ciphertext === "string" && /^[A-Za-z0-9_-]{512}$/.test(v.ciphertext);
const validPublicPair = v => v != null && typeof v === "object" && !Array.isArray(v) &&
  Object.keys(v).sort().join() === "e,n,pairing_id" &&
  typeof v.pairing_id === "string" && /^[a-f0-9]{48}$/.test(v.pairing_id) &&
  typeof v.n === "string" && /^[A-Za-z0-9_-]{512}$/.test(v.n) && v.e === "AQAB";
const PLAN_MS = 300000, JOB_MS = 120000;
const STATES = ["Ready", "Running", "Queued", "Disabled"];
const confirmation = plan => "CONFIRM KTK MOBILE SETUP " + plan;

export function validateMobileSetupPreview(args) {
  if (!record(args) || !ACTIONS.includes(args.operation) ||
      Object.keys(args).sort().join() !== (args.operation === "pairing_import" ? "operation,pairing" : "operation") ||
      (args.operation === "pairing_import" && !validEnvelope(args.pairing)))
    fail("mobile_setup_invalid_operation");
  return { operation: args.operation, ...(args.operation === "pairing_import" ? { pairing: { ...args.pairing } } : {}) };
}
export function validateMobileSetupConfirmation(args) {
  if (!record(args) || Object.keys(args).sort().join() !== "confirmation,plan_id" ||
      !id(args.plan_id) || args.confirmation !== confirmation(args.plan_id))
    fail("mobile_setup_owner_confirmation_required");
  return { plan_id: args.plan_id, confirmation: args.confirmation };
}
export function validMobileSetupJobShape(job) {
  return record(job) && Object.keys(job).sort().join() === (job.action === "pairing_import" ? "action,attempt,created_at,expires_at,pairing,schema" : "action,attempt,created_at,expires_at,schema") &&
    (job.action !== "pairing_import" || validEnvelope(job.pairing)) &&
    job.schema === 1 && ACTIONS.includes(job.action) && id(job.attempt) &&
    Number.isSafeInteger(job.created_at) && Number.isSafeInteger(job.expires_at) &&
    job.created_at >= 0 && job.expires_at > job.created_at && job.expires_at - job.created_at <= JOB_MS;
}
export function validateQueuedMobileSetupJob(job, now = Date.now()) {
  if (!validMobileSetupJobShape(job) || job.created_at > now || job.expires_at <= now)
    fail("mobile_setup_job_invalid_or_expired");
  return { schema: 1, action: job.action, attempt: job.attempt, created_at: job.created_at, expires_at: job.expires_at,
    ...(job.action === "pairing_import" ? { pairing: { ...job.pairing } } : {}) };
}

function parseReceipt(value, job, now) {
  if (!record(value) || !job || value.schema !== 1 || value.source !== "KTK_user_mobile_setup" ||
      value.attempt !== job.attempt || value.action !== job.action || value.status !== "completed" ||
      value.model_started !== false || value.inference_tested !== false || value.key_sync !== "not_checked" ||
      !["absent", "verified"].includes(value.key_state) ||
      (job.action === "pairing_prepare" ? value.key_state !== "absent" || !validPublicPair(value.pairing) : job.action !== "inspect_key" && value.key_state !== "verified") ||
      (job.action === "pairing_import" && value.pairing_imported !== true) ||
      value.listener_state !== (job.action === "start_listener" ? "start_requested" : "not_checked") ||
      typeof value.at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.at))
    return null;
  const at = Date.parse(value.at);
  if (!Number.isFinite(at) || at < job.created_at || at > now || at > job.expires_at + 180000) return null;
  return { attempt: job.attempt, action: job.action, reported_at: value.at,
    key_state: value.key_state, listener_state: value.listener_state,
    ...(job.action === "pairing_prepare" ? { pairing: { ...value.pairing } } : job.action === "pairing_import" ? { pairing_imported: true } : {}) };
}
// Native adapter must verify task identity, protected job path and bounded
// report. Null means confirmed absence, not an unreadable file.
export function normalizeMobileSetupEvidence(raw, now = Date.now()) {
  const unknown = { status: "unknown", task_trusted: false, task_state: "unknown",
    pending: null, result: null, key_sync: "not_checked", listener_identity: "not_checked",
    inference: "not_checked", independent_verification: false };
  if (!record(raw) || raw.task_trusted !== true || !STATES.includes(raw.task_state) ||
      !Object.hasOwn(raw, "job") || !Object.hasOwn(raw, "report")) return unknown;
  const job = raw.job;
  if (job !== null && (!validMobileSetupJobShape(job) || job.created_at > now)) return unknown;
  const active = ["Running", "Queued"].includes(raw.task_state);
  const base = { ...unknown, task_trusted: true, task_state: raw.task_state,
    pending: active, status: active ? "running" : "not_reported" };
  if (Number.isSafeInteger(raw.task_last_result) && raw.task_last_result >= 0 && raw.task_last_result <= 0xffffffff &&
      typeof raw.task_last_run_utc === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw.task_last_run_utc)) {
    const lastRun = Date.parse(raw.task_last_run_utc);
    if (Number.isFinite(lastRun) && lastRun <= now) {
      base.task_execution = {
        last_result: raw.task_last_result, last_run_utc: raw.task_last_run_utc,
        last_run_matches_attempt_window: !!job && lastRun >= job.created_at - 1000 && lastRun <= job.expires_at,
      };
    }
  }
  if (!job) return raw.report === null ? base : unknown;
  const correlated = parseReceipt(raw.report, job, now);
  if (correlated) return { ...base, status: active ? "running" : "reported",
    result: correlated, attempt: job.attempt, action: job.action,
    report_source: "original_user_mobile_setup_task" };
  // A stale receipt can coexist with a new request, but malformed evidence
  // claiming this exact attempt cannot be used as readiness.
  if (raw.report !== null && (!record(raw.report) || !id(raw.report.attempt) || raw.report.attempt === job.attempt))
    return unknown;
  const pending = active || job.expires_at > now;
  return { ...base, status: pending ? (active ? "running" : "queued_or_awaiting_start") : "expired_without_report",
    pending, attempt: job.attempt, action: job.action };
}

export function createMobileSetupController({
  inspect = async () => null,
  queue = async () => fail("mobile_setup_queue_not_configured"),
  now = Date.now, newId = () => randomBytes(16).toString("hex"),
} = {}) {
  let plan = null, busy = false;
  const status = async () => {
    try { return normalizeMobileSetupEvidence(await inspect(), now()); }
    catch { return normalizeMobileSetupEvidence(null, now()); }
  };
  const requireReady = async () => {
    const state = await status();
    if (!state.task_trusted || state.task_state !== "Ready" || state.pending !== false)
      fail("mobile_setup_task_untrusted_or_busy");
  };
  const nonce = () => {
    const value = newId();
    if (!id(value)) fail("mobile_setup_nonce_unavailable");
    return value;
  };
  const guarded = async fn => {
    if (busy) fail("mobile_setup_busy");
    busy = true;
    try { return await fn(); }
    finally { busy = false; }
  };
  return {
    status, isBusy: () => busy,
    async preview(args) {
      const { operation, pairing } = validateMobileSetupPreview(args);
      return guarded(async () => {
        plan = null;
        await requireReady();
        const plan_id = nonce();
        plan = { id: plan_id, operation, pairing, expires: now() + PLAN_MS };
        return { status: "ready_for_owner_confirmation", operation, plan_id, expires_in_seconds: PLAN_MS / 1000,
          owner_chat_confirmation: confirmation(plan_id), requires_owner_chat_confirmation: true,
          creates_key_if_absent: ["provision_key", "pairing_import"].includes(operation),
          creates_pairing_key: operation === "pairing_prepare", requests_listener_start: operation === "start_listener",
          overwrites_key: false, changes_cloudflare: false, starts_model: false,
          execution: "KTKQwenMobileSetup (fixed original-user demand-only task)" };
      });
    },
    async run(args) {
      const { plan_id } = validateMobileSetupConfirmation(args);
      return guarded(async () => {
        const current = plan;
        plan = null;
        if (!current || current.id !== plan_id || current.expires <= now())
          fail("mobile_setup_plan_expired_or_mismatch");
        await requireReady();
        if (current.expires <= now()) fail("mobile_setup_plan_expired_or_mismatch");
        const created_at = now(), attempt = nonce();
        if (attempt === current.id) fail("mobile_setup_nonce_unavailable");
        const job = validateQueuedMobileSetupJob({ schema: 1, action: current.operation, attempt,
          created_at, expires_at: created_at + JOB_MS, ...(current.pairing ? { pairing: current.pairing } : {}) }, now());
        const response = await queue(job);
        if (!record(response) || response.status !== "queued") fail("mobile_setup_queue_unconfirmed");
        return { status: "queued", attempt: job.attempt, action: job.action, completion_verified: false,
          starts_model: false, key_sync: "not_checked", listener_identity: "not_checked" };
      });
    },
  };
}
