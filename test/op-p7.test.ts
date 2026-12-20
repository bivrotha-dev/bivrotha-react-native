import { describe, expect, it } from "vitest";
import {
  MAX_QUOTA_REST_MS,
  MIN_QUOTA_REST_MS,
  quotaLine,
  quotaRestMs,
  quotaStopOf,
} from "../src/quota";

const body = {
  error: "quota_exceeded",
  meter: "accepted_events",
  scope: "plan",
  limit: 100000,
  used: 100000,
  resetsAt: "2027-01-01T00:00:00Z",
  upgradeUrl: "https://app.example/billing?orgId=o1",
  retryable: false,
};

// OP-45: a quota stop is not a rate limit
describe("quota_exceeded", () => {
  it("is read from the body of a 429 with that code only", () => {
    expect(quotaStopOf({ status: 429, code: "quota_exceeded", body })).toEqual({
      meter: "accepted_events",
      scope: "plan",
      limit: 100000,
      used: 100000,
      resetsAt: "2027-01-01T00:00:00Z",
      upgradeUrl: "https://app.example/billing?orgId=o1",
    });
    expect(quotaStopOf({ status: 429, code: "rate_limited", body })).toBeUndefined();
    expect(quotaStopOf({ status: 402, code: "quota_exceeded", body })).toBeUndefined();
    expect(quotaStopOf({ status: 429, code: "quota_exceeded" })).toEqual({});
  });

  it("rests until resetsAt, within what a timer holds", () => {
    const stop = quotaStopOf({ status: 429, code: "quota_exceeded", body }) ?? {};
    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(quotaRestMs(stop, now)).toBe(
      Math.min(Date.parse("2027-01-01T00:00:00Z") - now, MAX_QUOTA_REST_MS),
    );
    expect(quotaRestMs(stop, Date.parse("2026-12-31T23:59:59Z"))).toBe(MIN_QUOTA_REST_MS);
    expect(quotaRestMs({}, now)).toBe(MIN_QUOTA_REST_MS);
    expect(quotaRestMs({ resetsAt: "2099-01-01T00:00:00Z" }, now)).toBe(MAX_QUOTA_REST_MS);
  });

  it("says what ran out, how much and until when", () => {
    expect(quotaLine(quotaStopOf({ status: 429, code: "quota_exceeded", body }) ?? {})).toBe(
      "quota used up for accepted_events (100000 of 100000); resets 2027-01-01T00:00:00Z",
    );
  });
});
