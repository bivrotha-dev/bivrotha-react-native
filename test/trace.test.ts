import { describe, expect, it } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage, type WireEvent } from "../src/index";
import { eventTraceparent, validTraceparent } from "../src/trace";

interface Case {
  name: string;
  sdks?: string[];
  traceparent: string | null;
  expect: { traceparent: string | null };
}

const cases = (suite as unknown as { trace: { cases: Case[] } }).trace.cases;

const memory = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

/** Tracks one event "e" and returns what the edge received for it. */
async function send(traceparent: (() => string | undefined) | undefined): Promise<WireEvent> {
  const got: WireEvent[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    if (String(u).includes("/v1/sdk-config")) return new Response("{}");
    got.push(...(JSON.parse(String(init?.body)) as { events: WireEvent[] }).events);
    return new Response("{}", { status: 200 });
  };
  const c = new Bivrotha({
    propertyKey: "pk",
    storage: memory(),
    fetch: f,
    endpoint: "https://e/",
    remoteConfig: false,
    ...(traceparent ? { traceparent } : {}),
  });
  await c.setConsent("granted");
  await c.track("e");
  await c.flush();
  const e = got.find((x) => x.eventName === "e");
  if (!e) throw new Error("event not sent");
  return e;
}

describe("trace conformance", () => {
  for (const c of cases.filter((x) => !x.sdks || x.sdks.includes("react-native"))) {
    it(c.name, async () => {
      const e = await send(() => c.traceparent ?? undefined);
      expect(e.traceparent ?? null).toBe(c.expect.traceparent);
    });
  }

  it("a throwing option sends the event without a traceparent", async () => {
    const e = await send(() => {
      throw new Error("tracer down");
    });
    expect(e.traceparent).toBeUndefined();
  });

  it("the option is called once per event", async () => {
    let n = 0;
    expect(
      eventTraceparent({
        traceparent: () => {
          n++;
          return "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
        },
      }),
    ).toMatch(/^00-4bf9/);
    expect(n).toBe(1);
    expect(validTraceparent(undefined)).toBeUndefined();
  });
});
