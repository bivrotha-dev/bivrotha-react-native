// CS-27 / CS-14: the consentSelf section of the one conformance file (sdk/conformance.d/cs-p6.json).
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type ConsentAnswer, type Storage, type WireEvent } from "../src/index";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

interface Step {
  do: "setConsent" | "track" | "flush" | "reset";
  name?: string;
  answer?: ConsentAnswer;
  options?: { noticeVersion?: string };
}
interface Case {
  name: string;
  steps: Step[];
  event?: string;
  expect: {
    self?: {
      method: string;
      body?: { purposes?: Record<string, boolean>; noticeVersion?: string };
    }[];
    beforeFirstBatch?: boolean;
    purposes?: string[];
    noEvent?: string;
    consentAfter?: string;
    sentAfterReset?: number;
    storageEmpty?: boolean;
  };
}

describe("shared conformance suite: consent self", () => {
  for (const c of (whole as unknown as { consentSelf: { cases: Case[] } }).consentSelf.cases) {
    it(c.name, async () => {
      const m = new Map<string, string>();
      const storage: Storage = {
        getItem: async (k) => m.get(k) ?? null,
        setItem: async (k, v) => void m.set(k, v),
        removeItem: async (k) => void m.delete(k),
      };
      const log: { method: string; path: string; body: Json }[] = [];
      const f: typeof fetch = async (u, init) => {
        const path = new URL(String(u)).pathname;
        log.push({
          method: init?.method ?? "GET",
          path,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response("{}", { status: 202 });
      };
      const bv = new Bivrotha({
        propertyKey: "pk",
        storage,
        fetch: f,
        endpoint: "https://e",
        remoteConfig: false,
      });
      let resetAt = 0;
      for (const s of c.steps) {
        if (s.do === "setConsent") await bv.setConsent(s.answer ?? {}, s.options);
        else if (s.do === "track") await bv.track(s.name ?? "e");
        else if (s.do === "flush") await bv.flush();
        else {
          await bv.reset();
          resetAt = log.length;
        }
      }
      const self = log.filter((r) => r.path === "/v1/consent/self");
      const batches = log.filter((r) => r.path === "/v1/batch");
      const x = c.expect;
      if (x.self) {
        expect(self.map((r) => r.method)).toEqual(x.self.map((r) => r.method));
        x.self.forEach((want, i) => {
          if (want.body?.purposes) expect(self[i]?.body.purposes).toEqual(want.body.purposes);
          if (want.body?.noticeVersion)
            expect(self[i]?.body.noticeVersion).toBe(want.body.noticeVersion);
        });
      }
      if (x.beforeFirstBatch)
        expect(log.findIndex((r) => r.path === "/v1/consent/self")).toBeLessThan(
          log.findIndex((r) => r.path === "/v1/batch"),
        );
      const events = batches.flatMap((b) => b.body.events as WireEvent[]);
      if (x.purposes)
        expect(events.find((e) => e.eventName === c.event)?.purposes).toEqual(x.purposes);
      if (x.noEvent) expect(events.map((e) => e.eventName)).not.toContain(x.noEvent);
      if (x.consentAfter) expect(bv.consent).toBe(x.consentAfter);
      if (x.sentAfterReset !== undefined)
        expect(log.slice(resetAt).filter((r) => r.path === "/v1/batch")).toHaveLength(
          x.sentAfterReset,
        );
      if (x.storageEmpty) expect([...m.keys()]).toEqual([]);
      bv.destroy();
    });
  }
});
