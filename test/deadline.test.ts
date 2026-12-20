import { expect, it } from "vitest";
import { Bivrotha, type ReadMeta, type Storage } from "../src/index";

const mem = (): Storage => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

const timing = { "server-timing": "edge;dur=3.2, engine;dur=11.8" };
async function client(body: unknown, headers: Record<string, string> = {}) {
  const urls: string[] = [];
  const bodies: unknown[] = [];
  const f: typeof fetch = async (u, init) => {
    urls.push(String(u));
    bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
    return new Response(JSON.stringify(body), { status: 200, headers });
  };
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: f, endpoint: "https://e" });
  await c.setConsent("granted");
  await c.setPersonalization(true);
  await c.identify("acct-1");
  return { c, urls, bodies };
}

it("features sends timeoutMs and reports the deadline fallback through onMeta", async () => {
  const m = await client(
    { features: [], fallback: "deadline", personalized: false },
    { ...timing, "x-bivrotha-fallback": "deadline" },
  );
  let meta: ReadMeta = {};
  const out = await m.c.features(["*"], { timeoutMs: 150, onMeta: (x) => (meta = x) });
  expect(m.urls.at(-1)).toContain("&timeoutMs=150");
  expect(out).toEqual({});
  expect(meta).toEqual({ fallback: "deadline", serverTiming: { edgeMs: 3.2, engineMs: 11.8 } });
});

it("recommendations sends timeoutMs less 50 ms in the body and carries serverTiming", async () => {
  const m = await client(
    { recId: "r1", fallback: "deadline", personalized: false, items: [] },
    timing,
  );
  const r = await m.c.recommendations({ timeoutMs: 120 });
  expect((m.bodies.at(-1) as { timeoutMs: number }).timeoutMs).toBe(70);
  expect(r.fallback).toBe("deadline");
  expect(r.serverTiming).toEqual({ edgeMs: 3.2, engineMs: 11.8 });
});

it("refuses a timeoutMs the edge would refuse, before any call", async () => {
  const m = await client({});
  const before = m.urls.length;
  await expect(m.c.features(["*"], { timeoutMs: 10 })).rejects.toThrow(/timeoutMs/);
  await expect(m.c.recommendations({ timeoutMs: 60001 })).rejects.toThrow(/timeoutMs/);
  expect(m.urls.length).toBe(before);
});

it("profile at the deadline is an unknown person, marked", async () => {
  const m = await client(
    { profile: null, fallback: "deadline" },
    { "x-bivrotha-fallback": "deadline" },
  );
  expect(await m.c.profile({ timeoutMs: 100 })).toEqual({ known: false, fallback: "deadline" });
});
