import { expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

type Case = {
  name: string;
  scope: string;
  option: boolean | null;
  expect: { marker: boolean };
};
const cases = (whole as unknown as { testMode: { cases: Case[] } }).testMode.cases.filter(
  (c) => c.scope === "mobile",
);

const storage = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

for (const c of cases) {
  it(`testMode: ${c.name}`, async () => {
    const headers: Record<string, string>[] = [];
    const f: typeof fetch = async (_u, init) => {
      headers.push((init?.headers ?? {}) as Record<string, string>);
      return new Response("{}", { status: 200 });
    };
    const bv = new Bivrotha({
      propertyKey: "pk",
      storage: storage(),
      fetch: f,
      endpoint: "https://e/",
      ...(c.option === null ? {} : { test: c.option }),
    });
    await bv.setConsent("granted");
    await bv.track("a");
    await bv.flush();
    expect(headers.length).toBeGreaterThan(0);
    for (const h of headers) expect(h["x-bivrotha-test"] === "1").toBe(c.expect.marker);
  });
}
