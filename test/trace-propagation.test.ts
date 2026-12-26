import { afterEach, describe, expect, it } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage, type WireEvent } from "../src/index";

interface Case {
  name: string;
  sdks?: string[];
  activeSpan: string | null;
  propagateTrace: boolean | null;
  traceparent: string | null;
  expect: { traceparent: string | null };
}

const cases = (suite as unknown as { "trace-propagation": { cases: Case[] } })["trace-propagation"]
  .cases;
const OTEL = Symbol.for("opentelemetry.js.api.1");

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[OTEL];
});

/** What the OpenTelemetry API registers, with an active span of this traceparent. */
const activeSpan = (tp: string) => {
  const [, traceId, spanId, flags] = tp.split("-");
  (globalThis as Record<symbol, unknown>)[OTEL] = {
    context: {
      active: () => ({
        getValue: (k: symbol) =>
          k === Symbol.for("OpenTelemetry Context Key SPAN")
            ? {
                spanContext: () => ({
                  traceId,
                  spanId,
                  traceFlags: Number.parseInt(flags ?? "00", 16),
                }),
              }
            : undefined,
      }),
    },
  };
};

const memory = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

/** Tracks one event "e" and returns what the edge received for it. */
async function send(c: Case): Promise<WireEvent> {
  const got: WireEvent[] = [];
  const f: typeof fetch = async (u, init) => {
    if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
    if (String(u).includes("/v1/sdk-config")) return new Response("{}");
    got.push(...(JSON.parse(String(init?.body)) as { events: WireEvent[] }).events);
    return new Response("{}", { status: 200 });
  };
  const tp = c.traceparent;
  const client = new Bivrotha({
    propertyKey: "pk",
    storage: memory(),
    fetch: f,
    endpoint: "https://e/",
    remoteConfig: false,
    ...(c.propagateTrace ? { propagateTrace: true } : {}),
    ...(tp ? { traceparent: () => tp } : {}),
  });
  await client.setConsent("granted");
  await client.track("e");
  await client.flush();
  const e = got.find((x) => x.eventName === "e");
  if (!e) throw new Error("event not sent");
  return e;
}

describe("trace-propagation conformance", () => {
  for (const c of cases.filter((x) => !x.sdks || x.sdks.includes("react-native"))) {
    it(c.name, async () => {
      if (c.activeSpan) activeSpan(c.activeSpan);
      const e = await send(c);
      expect(e.traceparent ?? null).toBe(c.expect.traceparent);
    });
  }
});
