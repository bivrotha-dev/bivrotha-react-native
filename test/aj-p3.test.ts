import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage, setPushToken, type WireEvent } from "../src/index";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Case = {
  name: string;
  consent: "granted" | "unknown";
  calls: [string | null, "apns" | "fcm" | "expo"][];
  expect: { events: [string, Record<string, unknown>][] };
};
const cases = (whole as unknown as { pushReachable: { cases: Case[] } }).pushReachable.cases;

describe("setPushToken marks the install reachable by push (AJ-9, conformance pushReachable)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const sent: WireEvent[] = [];
      const f: typeof fetch = async (_u, init) => {
        if (String(_u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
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
      for (const [token, provider] of c.calls) await setPushToken(client, token, provider);
      await client.flush();
      expect(
        sent.map((e) => [
          e.eventName,
          Object.fromEntries(
            Object.entries(e.attributes).filter(
              ([k]) => k === "provider" || k === "token" || k.startsWith("contact."),
            ),
          ),
        ]),
      ).toEqual(c.expect.events);
    });
});
