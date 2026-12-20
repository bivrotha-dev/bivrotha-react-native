import { describe, expect, it } from "vitest";
import { Bivrotha, type Storage, type WireEvent } from "../src/index";
import { unwire } from "./wire";

const DAY = 24 * 60 * 60 * 1000;
const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});
const quiet = { error() {}, warn() {}, info() {}, debug() {} };
type Batch = { events: WireEvent[]; sentAt?: string };

describe("sentAt on every attempt (EV-28, EV-Q18)", () => {
  it("a batch that fails once and succeeds carries two different sentAt and the queue holds none", async () => {
    let t = Date.parse("2026-12-01T00:00:00Z");
    const attempts: Batch[] = [];
    let failures = 1; // the first attempt fails as if offline
    const s = mem();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: s,
      remoteConfig: false,
      logger: quiet,
      now: () => t,
      fetch: async (_u, i) => {
        if (String(_u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        attempts.push(unwire(JSON.parse(String(i?.body))));
        if (failures-- > 0) throw new Error("offline");
        return new Response("{}", { status: 202 });
      },
    });
    await c.setConsent("granted");
    await c.track("queued");
    await c.flush(); // attempt 1: offline, the batch stays queued
    t += 60 * 60 * 1000;
    await c.flush(); // attempt 2
    const batches = attempts.filter((b) => b.events.some((e) => e.eventName === "queued"));
    expect(batches.length).toBeGreaterThanOrEqual(2);
    const stamps = batches.map((b) => b.sentAt);
    expect(stamps[0]).toBeDefined();
    expect(stamps[1]).toBeDefined();
    expect(stamps[0]).not.toBe(stamps[1]);
    // occurredAt stays the track time on both attempts
    expect(new Set(batches.map((b) => b.events[0]?.occurredAt)).size).toBe(1);
    // nothing stored with the queue says sentAt
    for (const v of s.m.values()) expect(v).not.toContain("sentAt");
    c.destroy();
  });
});

describe("old queues (EV-27)", () => {
  it("sends an event older than 30 days by default, and drops one older than 395 days", async () => {
    let t = Date.parse("2026-01-01T00:00:00Z");
    const sent: string[] = [];
    let down = true;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      remoteConfig: false,
      logger: quiet,
      now: () => t,
      fetch: async (_u, i) => {
        if (String(_u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        if (down) throw new Error("offline");
        for (const e of (JSON.parse(String(i?.body)) as Batch).events) sent.push(e.eventName);
        return new Response("{}", { status: 202 });
      },
    });
    await c.setConsent("granted");
    await c.track("year_old");
    t += 300 * DAY;
    await c.track("forty_five_days");
    t += 45 * DAY;
    await c.track("fresh");
    await c.flush(); // offline: all three stay queued
    t += 60 * DAY; // year_old is now 405 days old, forty_five_days 105
    down = false;
    await c.flush();
    expect(sent).toEqual(expect.arrayContaining(["forty_five_days", "fresh"]));
    expect(sent).not.toContain("year_old");
    expect(c.droppedExpired).toBe(1);
    c.destroy();
  });
});

describe("account cap while consent is unknown (EV-Q18)", () => {
  it("the fourth account on one device rotates the anonymous id even before consent", async () => {
    const s = mem();
    const c = new Bivrotha({ propertyKey: "pk", storage: s, remoteConfig: false, logger: quiet });
    const first = c.anonymousId;
    await c.identify("a1");
    await c.identify("a2");
    await c.identify("a3");
    expect(c.anonymousId).toBe(first);
    await c.identify("a4");
    expect(c.anonymousId).not.toBe(first);
    // nothing was stored while consent was unknown
    expect([...s.m.keys()].filter((k) => k.startsWith("bvr_acc"))).toEqual([]);
    // an account the device already had does not rotate it again
    const second = c.anonymousId;
    await c.identify("a3");
    await c.identify("a4");
    expect(c.anonymousId).toBe(second);
    c.destroy();
  });

  it("with the cap off (0) nothing rotates", async () => {
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      remoteConfig: false,
      logger: quiet,
      maxAccountsPerDevice: 0,
    });
    const first = c.anonymousId;
    for (const a of ["a1", "a2", "a3", "a4", "a5"]) await c.identify(a);
    expect(c.anonymousId).toBe(first);
    c.destroy();
  });
});
