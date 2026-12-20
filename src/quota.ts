// 429 quota_exceeded (OP-45): the plan's monthly quota is used up until `resetsAt`. The answer is not a
// rate limit: sending the batch again before then cannot succeed, and dropping it loses the events.
// This reads the body's fields and says how long the queue should rest, so the sender keeps the batch
// on disk and tries again at the reset instead of every backoff interval.

/** What the edge said about a quota stop. */
export interface QuotaStop {
  /** accepted_events, activation_calls, dev_activation_calls or dev_accepted_events. */
  meter?: string;
  /** plan or dev_allowance (spend_cap, property_budget, key_budget or org_sub_limit for a cap the org set). */
  scope?: string;
  limit?: number;
  used?: number;
  /** RFC 3339: when the meter starts again (the first instant of the next UTC month). */
  resetsAt?: string;
  /** The org's billing page in the dashboard. */
  upgradeUrl?: string;
}

/** The longest a timer is armed for: platform timers overflow past 2^31 ms (about 25 days). */
export const MAX_QUOTA_REST_MS = 2 ** 31 - 1;
/** The shortest rest, when the answer names no usable time. */
export const MIN_QUOTA_REST_MS = 60_000;

/** The quota stop an error carries, or undefined when it is not a `429 quota_exceeded`. */
export function quotaStopOf(err: {
  status?: number | undefined;
  code?: string | undefined;
  body?: unknown;
}): QuotaStop | undefined {
  if (err.status !== 429 || err.code !== "quota_exceeded") return undefined;
  const b = (err.body && typeof err.body === "object" ? err.body : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const stop: QuotaStop = {};
  const meter = str(b.meter);
  const scope = str(b.scope);
  const limit = num(b.limit);
  const used = num(b.used);
  const resetsAt = str(b.resetsAt);
  const upgradeUrl = str(b.upgradeUrl);
  if (meter) stop.meter = meter;
  if (scope) stop.scope = scope;
  if (limit !== undefined) stop.limit = limit;
  if (used !== undefined) stop.used = used;
  if (resetsAt) stop.resetsAt = resetsAt;
  if (upgradeUrl) stop.upgradeUrl = upgradeUrl;
  return stop;
}

/**
 * How long the queue rests after a quota stop: until `resetsAt`, at least a minute and at most what a
 * timer can hold (the sender asks again then, and rests again if the quota is still used up).
 */
export function quotaRestMs(stop: QuotaStop, now = Date.now()): number {
  const at = Date.parse(stop.resetsAt ?? "");
  const ms = Number.isNaN(at) ? MIN_QUOTA_REST_MS : at - now;
  return Math.min(Math.max(ms, MIN_QUOTA_REST_MS), MAX_QUOTA_REST_MS);
}

/** One line for a log: what ran out, how much and until when. */
export function quotaLine(stop: QuotaStop): string {
  const of = stop.limit !== undefined ? ` (${stop.used ?? stop.limit} of ${stop.limit})` : "";
  return `quota used up for ${stop.meter ?? "a meter"}${of}${stop.resetsAt ? `; resets ${stop.resetsAt}` : ""}`;
}
