import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.d/aj-p24.json" with { type: "json" };
import { Bivrotha, type Storage } from "../src/index";

const mem = (m = new Map<string, string>()): Storage => ({
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

type Case = { name: string; answer: unknown; returns: (boolean | null)[] };
const cases = (whole as unknown as { inAppTestFlag: { cases: Case[] } }).inAppTestFlag.cases;

describe("in-app test flag (AJ-59, conformance inAppTestFlag)", () => {
  for (const c of cases)
    it(c.name, async () => {
      const f: typeof fetch = async () => new Response(JSON.stringify(c.answer), { status: 200 });
      const client = new Bivrotha({
        propertyKey: "pk",
        storage: mem(),
        fetch: f,
        remoteConfig: false,
      });
      await client.setConsent("granted");
      const got = await client.messages.list();
      expect(got.map((m) => m.test ?? null)).toEqual(c.returns);
    });
});
