import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/mk-p21.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";
import { unwire } from "./wire";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Case = { name: string; answer: unknown; returns: unknown[] };
const cases = (whole as unknown as { inAppRecommendations: { cases: Case[] } }).inAppRecommendations
  .cases;

describe("in-app recommendations (MK-88, conformance inAppRecommendations)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const f: typeof fetch = async () => new Response(JSON.stringify(c.answer), { status: 200 });
      const client = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        remoteConfig: false,
      });
      await client.setConsent("granted");
      const got = await client.messages.list();
      expect(got.map((m) => m.recommendations ?? null)).toEqual(c.returns);
    });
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
