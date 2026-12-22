// The recommendPages section of the one conformance file (RC-50): sdk/conformance.d/rc-p21.json.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

interface Case {
  name: string;
  call: { body: Record<string, unknown> };
  requestsClient: unknown[];
  responses: unknown[];
  result: { pages: Array<Record<string, unknown>> };
}

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

describe("shared conformance suite: recommendationPages", () => {
  for (const c of (whole as unknown as { recommendPages: { cases: Case[] } }).recommendPages
    .cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      let n = 0;
      const f: typeof fetch = async (u, init) => {
        if (String(u).includes("/v1/consent/self")) return new Response("{}", { status: 202 });
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.responses[n++]));
      };
      const bv = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        endpoint: "https://e",
        remoteConfig: false,
      });
      await bv.setConsent(["analytics", "personalization"]); // the subject rides only with personalization
      const { subject: _s, ...opts } = c.call.body;
      const pages: Array<Record<string, unknown>> = [];
      for await (const p of bv.recommendationPages(opts as never)) {
        pages.push({
          ids: p.items.map((i) => i.id),
          ...(p.nextCursor === undefined ? {} : { nextCursor: p.nextCursor }),
          strategies: p.items.map((i) => i.strategy),
        });
      }
      expect(pages).toEqual(c.result.pages);
      // the RN SDK sends the subject its own id: the case's anon-1 stands for it
      // every request carries the SDK's default read deadline (250 ms), which the shared case leaves out
      const norm = (seen as Array<{ body: Record<string, unknown> }>).map((r) => {
        const { timeoutMs, ...body } = r.body;
        expect(timeoutMs).toBe(250);
        return { ...r, body: "subject" in body ? { ...body, subject: "anon-1" } : body };
      });
      expect(norm).toEqual(c.requestsClient);
    });
  }
});
