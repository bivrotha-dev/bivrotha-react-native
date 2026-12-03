import { expect, it } from "vitest";
import { Bivrotha, type Storage } from "../src/index";

const mem = (m = new Map<string, string>()): Storage & { m: Map<string, string> } => ({
  m,
  getItem: async (k) => m.get(k) ?? null,
  setItem: async (k, v) => void m.set(k, v),
  removeItem: async (k) => void m.delete(k),
});

function edge(status = 200) {
  const got: { url: string; body: { events: Record<string, unknown>[] } }[] = [];
  const f: typeof fetch = async (u, init) => {
    got.push({ url: String(u), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status });
  };
  return { got, f };
}

it("sends nothing before consent is set, then flushes with wire shape", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f, endpoint: "https://e/" });
  await c.track("a");
  await c.flush();
  expect(e.got).toHaveLength(0);
  expect(s.m.size).toBe(0);
  await c.setConsent("granted");
  expect(e.got).toHaveLength(1);
  expect(e.got[0]?.url).toBe("https://e/v1/batch?k=pk");
  const ev = e.got[0]?.body.events[0] as Record<string, never>;
  expect(ev.eventName).toBe("a");
  expect(ev.provenance).toMatchObject({ sdk: "bivrotha-react-native" });
});

it("denied drops events", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c.setConsent("denied");
  await c.track("a");
  await c.setConsent("granted");
  expect(e.got).toHaveLength(0);
});

it("disk queue survives restart", async () => {
  const s = mem();
  const down: typeof fetch = async () => {
    throw new Error("offline");
  };
  const c1 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: down });
  await c1.setConsent("granted");
  await c1.track("a");
  await c1.track("b");
  const e = edge();
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  expect(e.got[0]?.body.events.map((x) => x.eventName)).toEqual(["a", "b"]);
  expect(JSON.parse(s.m.get("bvr_q") ?? "x")).toEqual([]);
});

it("keeps queue on 5xx, drops on 4xx", async () => {
  const s = mem();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f });
  await c.setConsent("granted");
  await c.track("a");
  await c.flush();
  expect(JSON.parse(s.m.get("bvr_q") ?? "[]")).toHaveLength(1);
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(400).f });
  await c2.setConsent("granted");
  expect(JSON.parse(s.m.get("bvr_q") ?? "[]")).toHaveLength(0);
});

it("revoke purges storage and notifies", async () => {
  const s = mem();
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: s, fetch: edge(503).f });
  await c.setConsent("granted");
  await c.track("a");
  const c2 = new Bivrotha({ propertyKey: "pk", storage: s, fetch: e.f });
  await c2.setConsent("granted");
  await c2.track("b");
  await c2.setConsent("denied");
  expect(s.m.has("bvr_q")).toBe(false);
  expect(s.m.has("bvr_aid")).toBe(false);
  expect(e.got.at(-1)?.body.events[0]?.eventName).toBe("consent.revoke");
});

it("identify scopes later events to the account", async () => {
  const e = edge();
  const c = new Bivrotha({ propertyKey: "pk", storage: mem(), fetch: e.f });
  await c.setConsent("granted");
  await c.identify("acct-1");
  await c.flush();
  const ev = e.got[0]?.body.events[0] as Record<string, Record<string, string>>;
  expect(ev?.subject?.accountId).toBe("acct-1");
  expect(ev?.subject?.propertyIdScoped).toMatch(/^[0-9a-f-]{36}$/);
});
