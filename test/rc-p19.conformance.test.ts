// The recommendBatch section of the one conformance file (RC-48): sdk/conformance.d/rc-p19.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

interface Case {
  name: string;
  call: { body: Record<string, unknown> };
  request: unknown;
  response: unknown;
  result: { personalized: boolean; rails: Array<Record<string, unknown>> };
}

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

describe("shared conformance suite: recommendBatch", () => {
  for (const c of (whole as unknown as { recommendBatch: { cases: Case[] } }).recommendBatch
    .cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({
        recordConsent: false, // this test does not read the consent write (CS-27)
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        endpoint: "https://e",
        remoteConfig: false,
      });
      await bv.setConsent("granted");
      const r = await bv.recommendBatch(c.call.body as never);
      expect(r.personalized).toBe(c.result.personalized);
      expect(
        r.results.map((x) =>
          "error" in x
            ? { error: x.error }
            : {
                ids: x.items.map((i) => i.id),
                ...(x.fallback === undefined ? {} : { fallback: x.fallback }),
                ...(x.toppedUp === undefined ? {} : { toppedUp: x.toppedUp }),
                ...(x.available === undefined ? {} : { available: x.available }),
              },
        ),
      ).toEqual(c.result.rails);
      expect(seen).toEqual([c.request]);
    });
  }
});
