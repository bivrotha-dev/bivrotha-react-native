import { describe, expect, it } from "vitest";
import conformance from "../testdata/conformance.d/ev-p17.json" with { type: "json" };
import {
  hostFrom,
  loadNative,
  startAutoLifecycle,
  trackInstallOrUpdate,
  VERSION_KEYS,
} from "../src/auto-lifecycle";
import { Bivrotha, type Storage, type WireEvent } from "../src/index";
import { attachLifecycle, pushOpened, pushReceived } from "../src/lifecycle";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

/** A client whose events are collected; flush() delivers them. */
const client = (storage: Storage, consent: "granted" | "unknown") => {
  const sent: WireEvent[] = [];
  const f: typeof fetch = async (_u, init) => {
    // the consent write (PUT /v1/consent/self) goes first and has no events
    sent.push(...((JSON.parse(String(init?.body)).events as WireEvent[] | undefined) ?? []));
    return new Response("{}", { status: 202 });
  };
  const c = new Bivrotha({ propertyKey: "pk", storage, fetch: f, remoteConfig: false });
  return { c, sent, ready: consent === "granted" ? c.setConsent("granted") : Promise.resolve() };
};

/** AppState and Linking stand-ins that let the test fire what the OS would. */
const fakeRn = () => {
  const state: { change?: (s: string) => void; url?: (e: { url: string }) => void } = {};
  return {
    state,
    rn: {
      AppState: {
        currentState: "active",
        addEventListener: (_t: "change", fn: (s: string) => void) => {
          state.change = fn;
          return {
            remove: () => {
              delete state.change;
            },
          };
        },
      },
      Linking: {
        getInitialURL: async () => null,
        addEventListener: (_t: "url", fn: (e: { url: string }) => void) => {
          state.url = fn;
          return {
            remove: () => {
              delete state.url;
            },
          };
        },
      },
    },
  };
};

const KEPT = new Set([
  "cold",
  "from",
  "previous_version",
  "previous_build",
  "link",
  "utm_source",
  "utm_medium",
  "message_id",
  "campaign_id",
  "journey_id",
  "channel",
  "action",
]);
const shape = (sent: WireEvent[]) =>
  sent.map((e) => [
    e.eventName,
    Object.fromEntries(Object.entries(e.attributes).filter(([k]) => KEPT.has(k))),
  ]);
const tick = () => new Promise((r) => setTimeout(r, 0));

type LifeCase = {
  name: string;
  consent: "granted" | "unknown";
  autoLifecycle?: boolean;
  app: { version: string; build: string };
  stored?: { version: string; build: string };
  steps: { do: "start" | "foreground" | "background" | "link"; url?: string }[];
  expect: {
    events: [string, Record<string, unknown>][];
    stored?: { version: string; build: string };
  };
};
const life = (conformance as unknown as { appLifecycle: { cases: LifeCase[] } }).appLifecycle.cases;
type PushCase = {
  name: string;
  consent: "granted" | "unknown";
  steps: { do: "pushReceived" | "pushOpened"; payload: Record<string, unknown>; action?: string }[];
  expect: { events: [string, Record<string, unknown>][] };
};
const pushes = (conformance as unknown as { pushReceipts: { cases: PushCase[] } }).pushReceipts
  .cases;

describe("app life-cycle events (EV-48, conformance appLifecycle)", () => {
  for (const c of life)
    it(c.name, async () => {
      const m = new Map<string, string>();
      if (c.stored) {
        m.set(VERSION_KEYS.version, c.stored.version);
        m.set(VERSION_KEYS.build, c.stored.build);
      }
      const { c: bv, sent, ready } = client(mem(m), c.consent);
      await ready;
      const { rn, state } = fakeRn();
      for (const s of c.steps) {
        if (s.do === "start") {
          if (c.autoLifecycle !== false) await startAutoLifecycle(bv, mem(m), rn, c.app);
        } else if (s.do === "foreground") {
          state.change?.("background");
          state.change?.("active");
        } else if (s.do === "background") state.change?.("background");
        else state.url?.({ url: s.url ?? "" });
        await tick();
      }
      await bv.flush();
      expect(shape(sent)).toEqual(c.expect.events);
      const stored = m.has(VERSION_KEYS.version)
        ? { version: m.get(VERSION_KEYS.version), build: m.get(VERSION_KEYS.build) }
        : undefined;
      expect(stored).toEqual(c.expect.stored ?? c.stored);
    });

  it("a version seen before consent is written on the first return to the foreground after it", async () => {
    const m = new Map<string, string>();
    const { c, sent, ready } = client(mem(m), "unknown");
    await ready;
    const { rn, state } = fakeRn();
    await startAutoLifecycle(c, mem(m), rn, { version: "2.4.1", build: "311" });
    expect(m.size).toBe(0);
    await c.setConsent("granted");
    state.change?.("background");
    state.change?.("active");
    await tick();
    expect(m.get(VERSION_KEYS.version)).toBe("2.4.1");
    await c.flush();
    expect(sent.map((e) => e.eventName)).toContain("app_installed");
  });

  it("an app without a version says nothing about installs", async () => {
    const { c, sent, ready } = client(mem(), "granted");
    await ready;
    expect(await trackInstallOrUpdate(c, mem(), {})).toBeUndefined();
    await c.flush();
    expect(sent).toEqual([]);
  });

  it("the app's own attachLifecycle replaces the automatic wiring, with one cold open", async () => {
    const { c, sent, ready } = client(mem(), "granted");
    await ready;
    const auto = fakeRn();
    await startAutoLifecycle(c, mem(), auto.rn, {});
    const own = fakeRn();
    attachLifecycle(c, own.rn);
    expect(auto.state.change).toBeUndefined(); // the automatic listeners are gone
    own.state.change?.("background");
    own.state.change?.("active");
    await tick();
    await c.flush();
    const cold = shape(sent).filter(
      ([n, a]) => n === "app_opened" && (a as { cold?: boolean }).cold,
    );
    expect(cold).toHaveLength(1);
    expect(sent.filter((e) => e.eventName === "app_backgrounded")).toHaveLength(1);
  });

  it("the host info comes from the platform and the bundle, the app's own members winning", () => {
    const bundle = { name: "Shop", version: "2.4.1", build: "311", namespace: "com.example.shop" };
    expect(hostFrom(undefined, bundle, { OS: "ios", Version: "18.1", isPad: false })).toEqual({
      os: "ios",
      osVersion: "18.1",
      appName: "Shop",
      appVersion: "2.4.1",
      appBuild: "311",
      appNamespace: "com.example.shop",
    });
    expect(
      hostFrom(
        { os: "android", appVersion: "9.9.9" },
        { version: "2.4.1", build: "311" },
        { OS: "ios" },
      ),
    ).toEqual({ os: "android", appVersion: "9.9.9", appBuild: "311" });
    expect(hostFrom(undefined, { version: "1" }, undefined)).toBeUndefined();
  });

  it("outside React Native there is nothing to wire", () => {
    expect(loadNative()).toBeUndefined();
  });
});

describe("push received and opened (EV-48, conformance pushReceipts)", () => {
  for (const c of pushes)
    it(c.name, async () => {
      const { c: bv, sent, ready } = client(mem(), c.consent);
      await ready;
      for (const s of c.steps) {
        if (s.do === "pushReceived") await pushReceived(bv, s.payload);
        else await pushOpened(bv, s.payload, s.action);
      }
      await bv.flush();
      expect(shape(sent)).toEqual(c.expect.events);
    });

  it("each helper tells whether it sent anything", async () => {
    const { c, ready } = client(mem(), "granted");
    await ready;
    expect(await pushReceived(c, { bivrotha_message_id: "m" })).toBe(true);
    expect(await pushReceived(c, { aps: {} })).toBe(false);
    expect(await pushOpened(c, null)).toBe(false);
  });
});
