// PF-36: the profile network recency section of the one conformance file (sdk/conformance.d/pf-p17.json).
// The mobile client reads its own anonymous id, so the case's subject, method and path do not
// apply; the query and the failure before the call do.
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

interface Case {
  name: string;
  call: { opts: { networkRecency?: string; include?: string[] } };
  expect?: { query?: Record<string, string>; queryAbsent?: string[] };
  error?: string;
}

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

describe("shared conformance suite: profile network recency", () => {
  for (const c of (whole as unknown as { profileNetworkRecency: { cases: Case[] } })
    .profileNetworkRecency.cases) {
    it(c.name, async () => {
      const seen: URL[] = [];
      const f: typeof fetch = async (u) => {
        const url = new URL(String(u));
        if (url.pathname.startsWith("/v1/profiles/")) seen.push(url);
        return new Response("{}");
      };
      const bv = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        endpoint: "https://e",
      });
      await bv.setConsent("granted");
      await bv.setPersonalization(true);
      if (c.error) {
        await expect(bv.profile(c.call.opts as Parameters<typeof bv.profile>[0])).rejects.toThrow(
          c.error,
        );
        expect(seen).toHaveLength(0);
        return;
      }
      await bv.profile(c.call.opts as Parameters<typeof bv.profile>[0]);
      expect(seen).toHaveLength(1);
      for (const [k, v] of Object.entries(c.expect?.query ?? {}))
        expect(seen[0]?.searchParams.get(k)).toBe(v);
      for (const k of c.expect?.queryAbsent ?? []) expect(seen[0]?.searchParams.has(k)).toBe(false);
    });
  }
});
