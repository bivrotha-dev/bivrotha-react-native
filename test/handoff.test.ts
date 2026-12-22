import { describe, expect, it } from "vitest";
import suite from "../testdata/conformance.d/in-p42.json" with { type: "json" };
import { createHandoff } from "../src/handoff";

type Case = {
  name: string;
  subject: string | null;
  call: { op: "handoffToken" | "redeemHandoff"; url: string };
  answer: { status: number; body: unknown };
  expect: {
    request: { method: string; path: string; body?: Record<string, unknown> } | null;
    result: unknown;
    stored?: Record<string, string>;
  };
};

describe("handoff conformance (IN-91)", () => {
  for (const c of (suite as unknown as { handoff: { cases: Case[] } }).handoff.cases) {
    it(c.name, async () => {
      const seen: { method: string; url: URL; body: Record<string, unknown> }[] = [];
      const kv = new Map<string, string>();
      const h = createHandoff({
        base: "https://edge.example",
        propertyKey: "bvp_k",
        subject: () => c.subject ?? undefined,
        headers: () => ({ "X-Bivrotha-App": "com.example.app" }),
        fetch: async (u, init) => {
          seen.push({
            method: String(init?.method),
            url: new URL(String(u)),
            body: JSON.parse(String(init?.body ?? "{}")),
          });
          return new Response(JSON.stringify(c.answer.body), { status: c.answer.status });
        },
        storage: {
          getItem: async (k) => kv.get(k) ?? null,
          setItem: async (k, v) => void kv.set(k, v),
          removeItem: async (k) => void kv.delete(k),
        },
      });
      const result = await h[c.call.op](c.call.url);
      expect(result).toEqual(c.expect.result);
      if (c.expect.request === null) expect(seen).toEqual([]);
      else {
        expect(seen).toHaveLength(1);
        expect(seen[0]?.method).toBe(c.expect.request.method);
        expect(seen[0]?.url.pathname).toBe(c.expect.request.path);
        expect(seen[0]?.url.searchParams.get("k")).toBe("bvp_k");
        expect(seen[0]?.body).toMatchObject(c.expect.request.body ?? {});
      }
      if (c.expect.stored) expect(Object.fromEntries(kv)).toEqual(c.expect.stored);
    });
  }
});
