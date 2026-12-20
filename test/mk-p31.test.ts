import { describe, expect, it } from "vitest";
import { Bivrotha, type Storage } from "../src/index";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});
const quiet = { error() {}, warn() {}, info() {}, debug() {} };

describe("saved searches (MK-43)", () => {
  it("list, save and remove use the standing-queries routes, and need consent", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const f: typeof fetch = async (u, init) => {
      const url = String(u);
      if (url.includes("/v1/events") || url.includes("/v1/batch"))
        return new Response("{}", { status: 202 });
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ queries: [{ id: "s1", alerts: "daily" }] }));
    };
    const bv = new Bivrotha({
      recordConsent: false,
      propertyKey: "pk",
      storage: mem(),
      fetch: f,
      batchSize: 1,
      remoteConfig: false,
      logger: quiet,
    });
    expect(await bv.searches.list()).toEqual([]);
    expect(calls).toHaveLength(0);
    await bv.setConsent("granted");
    expect((await bv.searches.list()).map((s) => s.id)).toEqual(["s1"]);
    await bv.searches.save("s1", { query: "red coat", alerts: "daily" });
    await bv.searches.remove("s1");
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT", "DELETE"]);
    expect(calls[1]?.url).toContain("/standing-queries/s1?k=pk");
    expect(calls[1]?.body).toEqual({ query: "red coat", alerts: "daily" });
  });
});
