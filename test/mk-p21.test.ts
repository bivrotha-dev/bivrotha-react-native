import { describe, expect, it } from "vitest";
import { Bivrotha, type Storage } from "../src/index";
import { unwire } from "./wire";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

describe("context.timezone (MK-27, conformance contextTimezone)", () => {
  it("a tracked event carries the device time zone", async () => {
    const sent: { events: { context: { timezone?: string } }[] }[] = [];
    const f: typeof fetch = async (_u, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.events) sent.push(unwire(body)); // the consent write has no events
      return new Response("{}", { status: 202 });
    };
    const client = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      remoteConfig: false,
    });
    await client.setConsent("granted");
    await client.track("a");
    await client.flush();
    expect(sent[0]?.events[0]?.context.timezone).toBe(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  });
});
