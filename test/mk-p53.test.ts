import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage, type WireEvent } from "../src/index";

// MK-92, MK-93: suggestion feedback (conformance suggestionFeedback) and the profile `set` option.
const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});
type Case = {
  name: string;
  consent: "granted" | "unknown";
  calls: [string, Record<string, unknown>][];
  expect: { events: [string, Record<string, unknown>][] };
};
const cases = (whole as unknown as { suggestionFeedback: { cases: Case[] } }).suggestionFeedback
  .cases;

describe("suggestions feedback (MK-93, conformance suggestionFeedback)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const sent: WireEvent[] = [];
      const f: typeof fetch = async (u, init) => {
        if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        sent.push(...JSON.parse(String(init?.body)).events);
        return new Response("{}", { status: 202 });
      };
      const client = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        remoteConfig: false,
      });
      if (c.consent === "granted") await client.setConsent("granted");
      for (const [method, props] of c.calls)
        await (client.suggestions as unknown as Record<string, (p: unknown) => Promise<void>>)[
          method
        ]?.(props);
      await client.flush();
      expect(
        sent.map((e) => [
          e.eventName,
          Object.fromEntries(
            Object.entries(e.attributes).filter(
              ([k]) =>
                k.startsWith("suggestion_") ||
                [
                  "feature",
                  "model",
                  "variant",
                  "flag_key",
                  "fields",
                  "edit_distance",
                  "reason",
                  "revenue",
                ].includes(k),
            ),
          ),
        ]),
      ).toEqual(c.expect.events);
    });
});

describe("profile set option (MK-92)", () => {
  it("is sent as ?set= and refused when it is not a set name", async () => {
    const urls: string[] = [];
    const f: typeof fetch = async (u) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ known: true }), { status: 200 });
    };
    const client = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      remoteConfig: false,
    });
    await client.setConsent(["analytics", "personalization"]); // profile reads need the personalization purpose
    await client.profile({ set: "listing_priors" });
    expect(urls.some((u) => new URL(u).searchParams.get("set") === "listing_priors")).toBe(true);
    await expect(client.profile({ set: "No Way" })).rejects.toThrow(RangeError);
  });
});
