import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/aj-p21.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Case = {
  name: string;
  call: { method: "count" | "track"; ids?: string[]; outcome?: "shown" | "clicked" | "dismissed" };
  request: { method: string; path: string; body?: unknown } | null;
  answer?: unknown;
  returns: number;
};
const cases = (whole as unknown as { inAppOutcomes: { cases: Case[] } }).inAppOutcomes.cases;

describe("in-app message count and outcomes (AJ-54, conformance inAppOutcomes)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const seen: { url: URL; init?: RequestInit | undefined }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        if (url.pathname.includes("/messages")) seen.push({ url, init });
        return new Response(JSON.stringify(c.answer ?? {}), { status: 200 });
      };
      const client = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        remoteConfig: false,
      });
      await client.setConsent("granted");
      const got =
        c.call.method === "count"
          ? await client.messages.count()
          : await client.messages.track(c.call.ids ?? [], c.call.outcome ?? "shown");
      expect(got).toBe(c.returns);
      if (!c.request) return expect(seen).toEqual([]);
      expect(seen).toHaveLength(1);
      // the cases name the subject "a1"; the client's own id stands in for it
      expect(seen[0]?.url.pathname).toBe(
        c.request.path.replace("/a1/", `/${encodeURIComponent(client.subjectId())}/`),
      );
      expect(seen[0]?.url.searchParams.get("k")).toBe("pk");
      expect(seen[0]?.init?.method ?? "GET").toBe(c.request.method);
      if (c.request.body) expect(JSON.parse(String(seen[0]?.init?.body))).toEqual(c.request.body);
    });

  it("without consent nothing is asked", async () => {
    const seen: string[] = [];
    const f: typeof fetch = async (u) => {
      seen.push(String(u));
      return new Response("{}", { status: 200 });
    };
    const client = new Bivrotha({
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      remoteConfig: false,
    });
    expect(await client.messages.count()).toBe(0);
    expect(await client.messages.track(["m1"], "clicked")).toBe(0);
    expect(seen).toEqual([]);
  });
});
