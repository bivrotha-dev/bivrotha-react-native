// PF-71: a preferences read can ask for entries by key, a short name or an aspect key.
import { expect, it } from "vitest";
import suite from "../testdata/conformance.json" with { type: "json" };
import { Bivrotha } from "../src/index";

type Case = {
  name: string;
  call: { keys?: string[] };
  query?: Record<string, string>;
  error?: string;
};
const cases = (suite as unknown as { preferenceKeys: { cases: Case[] } }).preferenceKeys.cases;

const client = async () => {
  const urls: string[] = [];
  const f: typeof fetch = async (u) => {
    urls.push(String(u));
    return new Response('{"subject":"s","preferences":{}}');
  };
  const store = new Map<string, string>();
  const c = new Bivrotha({
    propertyKey: "pk",
    storage: {
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => void store.set(k, v),
      removeItem: async (k) => void store.delete(k),
    },
    fetch: f,
    endpoint: "https://e",
  });
  await c.setConsent("granted");
  return { c, urls };
};

for (const c of cases) {
  it(`preference keys: ${c.name}`, async () => {
    const { c: sdk, urls } = await client();
    const run = () =>
      c.call.keys === undefined
        ? sdk.preferences.get()
        : sdk.preferences.get({ keys: c.call.keys });
    if (c.error) {
      await expect(run()).rejects.toThrow(c.error);
      return;
    }
    await run();
    const url = new URL(urls.at(-1) ?? "");
    expect(url.searchParams.get("keys") ?? undefined).toBe(c.query?.keys);
  });
}
