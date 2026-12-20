import { describe, expect, it, vi } from "vitest";
import {
  type AppStateLike,
  attachLifecycle,
  Bivrotha,
  parseConfig,
  type RemoteConfig,
  routeTemplate,
  type Storage,
  segmentScreenTracker,
  setPushToken,
  type WireEvent,
} from "../src/index";
import { unwire } from "./wire";

const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

const quiet = { error() {}, warn() {}, info() {}, debug() {} };
type Batch = { events: WireEvent[]; sentAt?: string };

/** A recording edge: the remote config is `cfg`; batches answer 202. */
function edge(cfg: RemoteConfig = {}) {
  const batches: Batch[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    if (String(u).includes("/v1/sdk-config")) return new Response(JSON.stringify(cfg));
    batches.push(unwire(JSON.parse(String(init?.body))));
    return new Response("{}", { status: 202 });
  };
  return { batches, f };
}
const names = (b: Batch[]) => b.flatMap((x) => x.events.map((e) => e.eventName));

describe("route templates (MK-79)", () => {
  it("drops group segments and joins the rest", () => {
    expect(routeTemplate(["(tabs)", "listing", "[id]"])).toBe("/listing/[id]");
    expect(routeTemplate(["(auth)", "(onboarding)", "welcome"])).toBe("/welcome");
    expect(routeTemplate(["settings", "[...rest]"])).toBe("/settings/[...rest]");
    expect(routeTemplate([])).toBe("/");
    expect(routeTemplate(["(tabs)"])).toBe("/");
  });

  it("segmentScreenTracker emits one screen_view per change", async () => {
    const screen = vi.fn(async () => {});
    const track = segmentScreenTracker({ screen } as never);
    track(["(tabs)", "listing", "[id]"]);
    track(["(tabs)", "listing", "[id]"]);
    track(["(tabs)", "inbox"]);
    expect(screen.mock.calls).toEqual([["/listing/[id]"], ["/inbox"]]);
  });

  it("a resolved path is still sent, marked screen_unresolved, and warned about in dev", async () => {
    const e = edge();
    const warn = vi.fn();
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    try {
      const c = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: e.f,
        batchSize: 1,
        remoteConfig: false,
        logger: { ...quiet, warn },
      });
      warn.mockClear(); // the constructor warns about a key that is not bvp_…
      await c.setConsent("granted");
      await c.screen("/listing/[id]");
      await c.screen("/listing/123456");
      await c.screen("/u/5b0c6f0e-6f0a-4d43-9d55-0d7c2b8d1f10");
      await c.screen("/listing/12345"); // five digits: a plain number, not flagged
      const attrs = e.batches.flatMap((b) => b.events.map((x) => x.attributes));
      expect(attrs.map((a) => a.screen_unresolved)).toEqual([undefined, true, true, undefined]);
      expect(attrs[1]).toMatchObject({ screen: "/listing/123456", from: "/listing/[id]" });
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      delete (globalThis as { __DEV__?: boolean }).__DEV__;
    }
  });
});

describe("sentAt and expiry (MK-82, MK-79)", () => {
  it("sentAt is the flush time, occurredAt stays the track time", async () => {
    let t = Date.parse("2026-12-01T00:00:00Z");
    const e = edge();
    let down = true;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      remoteConfig: false,
      logger: quiet,
      now: () => t,
      fetch: async (u, i) => {
        if (down) throw new Error("offline");
        return e.f(u, i);
      },
    });
    await c.setConsent("granted");
    await c.track("queued_offline");
    await c.flush();
    expect(e.batches).toHaveLength(0);
    t = Date.parse("2026-12-08T00:00:00Z");
    down = false;
    await c.flush();
    expect(e.batches[0]?.sentAt).toBe("2026-12-08T00:00:00.000Z");
    expect(e.batches[0]?.events[0]?.occurredAt).toBe("2026-12-01T00:00:00.000Z");
    c.destroy();
  });

  it("drops events older than maxEventAgeMs at flush and counts them", async () => {
    let t = Date.parse("2026-12-01T00:00:00Z");
    const e = edge();
    let down = true;
    const c = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      remoteConfig: false,
      logger: quiet,
      now: () => t,
      maxEventAgeMs: 30 * 24 * 60 * 60 * 1000, // the default is the edge's 395 days (ev-p10.test.ts)
      fetch: async (u, i) => {
        if (down) throw new Error("offline");
        return e.f(u, i);
      },
    });
    await c.setConsent("granted");
    await c.track("ancient");
    t = Date.parse("2026-12-31T12:00:00Z");
    await c.track("fresh");
    await c.flush(); // still down: the batch stays queued, nothing is counted yet
    expect(c.droppedExpired).toBe(0);
    t = Date.parse("2027-01-02T00:00:00Z");
    down = false;
    await c.flush();
    expect(names(e.batches)).toEqual(["fresh"]);
    expect(c.droppedExpired).toBe(1);
    // a batch that is expired as a whole is dropped without a request
    t = Date.parse("2027-06-01T00:00:00Z");
    await c.track("x");
    t = Date.parse("2027-08-01T00:00:00Z");
    await c.flush();
    expect(c.droppedExpired).toBe(2);
    expect(names(e.batches)).toEqual(["fresh"]);
    c.destroy();
  });
});

describe("initial consent options", () => {
  it("starts granted: a track() right after the constructor is sent, not held", async () => {
    const e = edge();
    const storage = mem();
    const c = new Bivrotha({
      propertyKey: "pk",
      storage,
      fetch: e.f,
      remoteConfig: false,
      consent: "granted",
      personalization: true,
      batchSize: 1,
    });
    expect(c.personalization).toBe(true);
    void c.track("a"); // no await on ready()
    await c.ready();
    await c.flush();
    expect(names(e.batches)).toEqual(["a"]);
    expect(c.consent).toBe("granted");
    // the anonymous id is the stored one, so events of two starts share an install
    expect(e.batches[0]?.events[0]?.subject.propertyIdScoped).toBe(storage.m.get("bvr_aid"));
  });

  it("denied and unknown start with nothing stored or sent", async () => {
    const e = edge();
    const storage = mem();
    const c = new Bivrotha({ propertyKey: "pk", storage, fetch: e.f, consent: "denied" });
    await c.track("a");
    await c.flush();
    expect(e.batches).toHaveLength(0);
    expect(storage.m.size).toBe(0);
  });
});

describe("remote feature switches (MK-79)", () => {
  it("parseConfig keeps boolean switches only", () => {
    expect(
      parseConfig({ features: { pushToken: false, screens: true, x: "no" } }).features,
    ).toEqual({
      pushToken: false,
      screens: true,
    });
    expect(parseConfig({ features: [1] }).features).toBeUndefined();
  });

  it("pushToken false: setPushToken sends nothing; screens false: no screen_view", async () => {
    const e = edge({ features: { pushToken: false, screens: false } });
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, batchSize: 1 });
    await c.setConsent("granted");
    expect(c.feature("pushToken")).toBe(false);
    expect(c.feature("flags")).toBe(true);
    await setPushToken(c, "tok", "expo");
    await c.screen("/home");
    await c.track("other");
    expect(names(e.batches)).toEqual(["other"]);
  });

  it("lifecycle false: no app_opened, but a return to the foreground still resumes", async () => {
    const e = edge({ features: { lifecycle: false, deepLinks: false } });
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f, batchSize: 1 });
    await c.setConsent("granted");
    const resume = vi.spyOn(c, "resume");
    let listener: ((s: string) => void) | undefined;
    const AppState: AppStateLike = {
      currentState: "background",
      addEventListener: (_t, fn) => {
        listener = fn;
        return { remove() {} };
      },
    };
    const Linking = {
      getInitialURL: async () => "app://x?utm_source=a",
      addEventListener: () => ({ remove() {} }),
    };
    attachLifecycle(c, { AppState, Linking });
    listener?.("active");
    await vi.waitFor(() => expect(resume).toHaveBeenCalled());
    expect(names(e.batches)).toEqual([]);
  });

  it("flags, messages and recommendations are switched off without a request", async () => {
    const e = edge({ features: { flags: false, messages: false, recommendations: false } });
    const seen: string[] = [];
    const f: typeof fetch = async (u, i) => {
      seen.push(String(u));
      return e.f(u, i);
    };
    const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: f, endpoint: "https://e" });
    await c.setConsent("granted");
    await c.setPersonalization(true);
    seen.length = 0;
    expect(await c.variant("checkout", { fallback: "off" })).toBe("off");
    expect(await c.recommendations({})).toEqual({
      fallback: "feature_disabled",
      items: [],
      personalized: false,
    });
    expect(await c.messages.list()).toEqual([]);
    expect(await c.messages.markRead(["m1"])).toBe(0);
    expect(seen).toEqual([]);
  });
});
