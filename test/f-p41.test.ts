import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage, type WireEvent } from "../src/index";
import {
  type PushPayload,
  type PushProvider,
  type PushTokenOptions,
  setPushSubscribed,
  setPushToken,
  trackPushOpened,
} from "../src/lifecycle";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Step =
  | { do: "setPushToken"; token: string | null; provider: PushProvider; options?: PushTokenOptions }
  | { do: "setPushSubscribed"; subscribed: boolean }
  | { do: "trackPushOpened"; payload: PushPayload };
type Case = {
  name: string;
  consent: "granted" | "unknown";
  steps: Step[];
  expect: { events: [string, Record<string, unknown>][] };
};
const cases = (whole as unknown as { pushRegistration: { cases: Case[] } }).pushRegistration.cases;

const KEPT = new Set([
  "provider",
  "token",
  "relay",
  "device_id",
  "platform",
  "app_id",
  "subscribed",
  "message_id",
  "journey_id",
  "step",
]);

describe("push token registration (IN-31, conformance pushRegistration)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const sent: WireEvent[] = [];
      const f: typeof fetch = async (_u, init) => {
        sent.push(...JSON.parse(String(init?.body)).events);
        return new Response("{}", { status: 202 });
      };
      const client = new Bivrotha({
        recordConsent: false, // this test does not read the consent write (CS-27)
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        remoteConfig: false,
      });
      if (c.consent === "granted") await client.setConsent("granted");
      for (const s of c.steps) {
        if (s.do === "setPushToken") await setPushToken(client, s.token, s.provider, s.options);
        else if (s.do === "setPushSubscribed") await setPushSubscribed(client, s.subscribed);
        else await trackPushOpened(client, s.payload);
      }
      await client.flush();
      expect(
        sent.map((e) => [
          e.eventName,
          Object.fromEntries(
            Object.entries(e.attributes).filter(([k]) => KEPT.has(k) || k.startsWith("contact.")),
          ),
        ]),
      ).toEqual(c.expect.events);
    });

  it("trackPushOpened tells whether it sent anything", async () => {
    const client = new Bivrotha({
      recordConsent: false, // this test does not read the consent write (CS-27)
      propertyKey: "pk",
      storage: mem(),
      fetch: async () => new Response("{}", { status: 202 }),
      remoteConfig: false,
    });
    await client.setConsent("granted");
    expect(await trackPushOpened(client, { bivrotha_message_id: "m-1" })).toBe(true);
    expect(await trackPushOpened(client, { aps: { alert: "x" } })).toBe(false);
    expect(await trackPushOpened(client, null)).toBe(false);
  });
});
